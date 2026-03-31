import http from 'http';
import fs from 'fs/promises';
import { watch } from 'fs';
import path from 'path';
import yaml from 'js-yaml';
import { loadConfig, resolvePipeline } from './config.js';
import { getDashboardHtml } from './dashboardHtml.js';
import {
  Orchestrator,
  EventBus,
  createLLMRouterFromConfig,
  ContextManager,
} from '@mlc/core';
import type { FileChange, InterruptAdapter } from '@mlc/core';

// ──────────────────────────────────────────────────────────────────
// WebInterruptAdapter
// Implements InterruptAdapter using HTTP+SSE instead of stdin/raw mode
// ──────────────────────────────────────────────────────────────────

class WebInterruptAdapter implements InterruptAdapter {
  private abortController = new AbortController();
  private onInterruptCb: (() => void) | null = null;
  private checkpointResolver:
    | ((r: { decision: 'continue' | 'note' | 'abort'; note?: string }) => void)
    | null = null;
  private noteResolver: ((note: string) => void) | null = null;
  private _broadcast: (data: object) => void;

  constructor(broadcast: (data: object) => void) {
    this._broadcast = broadcast;
  }

  get signal() {
    return this.abortController.signal;
  }

  reset() {
    this.abortController = new AbortController();
  }

  startListening(onInterrupt: () => void) {
    this.onInterruptCb = onInterrupt;
  }

  stopListening() {
    this.onInterruptCb = null;
  }

  async checkpoint(
    _completedStepId: string,
    completedLabel: string,
    _nextStepId: string,
    nextLabel: string
  ): Promise<{ decision: 'continue' | 'note' | 'abort'; note?: string }> {
    this._broadcast({ type: 'checkpoint', completedLabel, nextLabel });
    return new Promise((resolve) => {
      this.checkpointResolver = resolve;
    });
  }

  resolveCheckpoint(decision: 'continue' | 'note' | 'abort', note?: string) {
    this.checkpointResolver?.({ decision, note });
    this.checkpointResolver = null;
  }

  async collectNote(prompt?: string): Promise<string> {
    this._broadcast({ type: 'collect:note', prompt: prompt ?? '지시사항을 입력하세요' });
    return new Promise((resolve) => {
      this.noteResolver = resolve;
    });
  }

  resolveNote(note: string) {
    this.noteResolver?.(note);
    this.noteResolver = null;
  }

  triggerInterrupt() {
    this.abortController.abort();
    this.onInterruptCb?.();
  }

  get isWaitingForNote() {
    return this.noteResolver !== null;
  }
  get isWaitingForCheckpoint() {
    return this.checkpointResolver !== null;
  }
}

// ──────────────────────────────────────────────────────────────────
// Dashboard HTTP Server
// ──────────────────────────────────────────────────────────────────

export async function startDashboardServer(
  projectPath: string,
  port: number,
  autoOpen: boolean
): Promise<void> {
  // allow port to be reassigned if EADDRINUSE
  let _port = port;
  const mlcDir = path.join(projectPath, '.spex');
  const sseClients = new Set<http.ServerResponse>();

  let isRunning = false;
  let pendingChanges: FileChange[] | null = null;
  let applyResolver: ((d: 'apply' | 'reject') => void) | null = null;

  const bus = new EventBus();
  const webInterrupt = new WebInterruptAdapter(broadcast);

  // Bridge every EventBus event → all SSE clients
  bus.subscribe((event) => broadcast(event));

  function broadcast(data: object) {
    const msg = `data: ${JSON.stringify(data)}\n\n`;
    for (const client of sseClients) {
      try {
        client.write(msg);
      } catch {
        sseClients.delete(client);
      }
    }
  }

  async function createOrchestrator() {
    const cfg = await loadConfig(projectPath);
    const resolved = resolvePipeline(cfg.pipeline ?? []);
    const router = createLLMRouterFromConfig(cfg.llm, bus);
    return new Orchestrator(
      router,
      { projectPath, pipeline: resolved, stream: true, sources: cfg.sources },
      bus,
      webInterrupt
    );
  }

  async function handleChanges(
    orchestrator: Orchestrator,
    changes: FileChange[]
  ): Promise<void> {
    if (!changes.length) return;
    pendingChanges = changes;
    broadcast({
      type: 'changes:pending',
      changes: changes.map((c) => ({
        path: c.path,
        changeType: c.type,
        diff: c.diff ?? null,
        preview: c.content?.slice(0, 3000) ?? null,
      })),
    });
    const decision = await new Promise<'apply' | 'reject'>((resolve) => {
      applyResolver = resolve;
    });
    if (decision === 'apply') {
      await orchestrator.applyChanges(changes);
      broadcast({ type: 'changes:applied', count: changes.length });
    } else {
      broadcast({ type: 'changes:rejected' });
    }
    pendingChanges = null;
    applyResolver = null;
  }

  async function runInBackground(
    mode: 'all' | 'next',
    stepRef?: string
  ): Promise<void> {
    if (isRunning) {
      broadcast({ type: 'error', message: '이미 실행 중입니다' });
      return;
    }
    isRunning = true;
    broadcast({ type: 'run:start', mode });

    try {
      const orchestrator = await createOrchestrator();

      if (mode === 'all') {
        let nextIdx = await orchestrator.getNextStepIndex();
        if (nextIdx < 0) {
          broadcast({ type: 'pipeline:already_complete' });
          return;
        }
        while (nextIdx >= 0) {
          const changes = await orchestrator.runStep(nextIdx);
          await handleChanges(orchestrator, changes);
          broadcast({ type: 'state:refresh' });
          nextIdx = await orchestrator.getNextStepIndex();
        }
      } else {
        let stepIdx: number;
        if (stepRef !== undefined) {
          const cfg = await loadConfig(projectPath);
          const pl = resolvePipeline(cfg.pipeline ?? []);
          const byId = pl.findIndex((s) => s.id === stepRef);
          stepIdx = byId >= 0 ? byId : parseInt(stepRef, 10);
        } else {
          stepIdx = await orchestrator.getNextStepIndex();
        }
        if (stepIdx < 0) {
          broadcast({ type: 'pipeline:already_complete' });
          return;
        }
        const changes = await orchestrator.runStep(stepIdx);
        await handleChanges(orchestrator, changes);
        broadcast({ type: 'state:refresh' });
      }

      broadcast({ type: 'pipeline:complete' });
    } catch (err) {
      const msg = String(err);
      if (msg.includes('중단')) {
        broadcast({ type: 'pipeline:aborted' });
      } else {
        broadcast({ type: 'pipeline:error', message: msg });
      }
    } finally {
      isRunning = false;
      pendingChanges = null;
      applyResolver = null;
    }
  }

  // ── HTTP request handler ──────────────────────────────────────

  const server = http.createServer(async (req, res) => {
    const url = new URL(req.url ?? '/', `http://localhost:${port}`);
    res.setHeader('Access-Control-Allow-Origin', '*');
    res.setHeader('Access-Control-Allow-Methods', 'GET, POST');
    res.setHeader('Access-Control-Allow-Headers', 'Content-Type');

    if (req.method === 'OPTIONS') {
      res.writeHead(204);
      res.end();
      return;
    }

    // ── GET ──────────────────────────────────────────────────────
    if (req.method === 'GET') {
      try {
        if (url.pathname === '/') {
          res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
          res.end(getDashboardHtml(port));
          return;
        }

        if (url.pathname === '/api/state') {
          respondJson(res, await readJson(path.join(mlcDir, 'state.json')));
          return;
        }
        if (url.pathname === '/api/todo') {
          respondJson(res, await readJson(path.join(mlcDir, 'todo-checklist.json')));
          return;
        }
        if (url.pathname === '/api/notes') {
          respondJson(res, (await readJson(path.join(mlcDir, 'ceo-notes.json'))) ?? []);
          return;
        }
        if (url.pathname === '/api/docs') {
          const ctx = new ContextManager(projectPath);
          const state = await ctx.loadState();
          respondJson(res, state?.preloadedDocs ?? []);
          return;
        }
        if (url.pathname === '/api/pipeline') {
          try {
            const cfg = await loadConfig(projectPath);
            respondJson(res, resolvePipeline(cfg.pipeline ?? []));
          } catch {
            respondJson(res, []);
          }
          return;
        }
        if (url.pathname === '/api/status') {
          respondJson(res, {
            isRunning,
            hasPendingChanges: pendingChanges !== null,
            isWaitingCheckpoint: webInterrupt.isWaitingForCheckpoint,
            isWaitingNote: webInterrupt.isWaitingForNote,
          });
          return;
        }
        if (url.pathname === '/api/config/raw') {
          const cfgPath = path.join(projectPath, 'spex.config.yaml');
          try {
            const content = await fs.readFile(cfgPath, 'utf-8');
            respondJson(res, { content, path: cfgPath });
          } catch {
            respondJson(res, { content: '', path: cfgPath });
          }
          return;
        }

        if (url.pathname === '/api/config/parsed') {
          try {
            const cfg = await loadConfig(projectPath);
            respondJson(res, cfg);
          } catch {
            respondJson(res, null);
          }
          return;
        }

        if (url.pathname === '/api/artifact') {
          const filePath = url.searchParams.get('path');
          if (!filePath) {
            res.writeHead(400);
            res.end('missing path');
            return;
          }
          const abs = path.resolve(projectPath, filePath);
          if (!abs.startsWith(path.resolve(projectPath))) {
            res.writeHead(403);
            res.end('forbidden');
            return;
          }
          try {
            const content = await fs.readFile(abs, 'utf-8');
            respondJson(res, { content });
          } catch {
            res.writeHead(404);
            res.end('not found');
          }
          return;
        }

        // SSE stream
        if (url.pathname === '/events') {
          res.writeHead(200, {
            'Content-Type': 'text/event-stream',
            'Cache-Control': 'no-cache',
            Connection: 'keep-alive',
          });
          res.write('data: {"type":"connected"}\n\n');
          sseClients.add(res);

          let debounce: ReturnType<typeof setTimeout> | null = null;
          let watcher: ReturnType<typeof watch> | null = null;
          try {
            watcher = watch(mlcDir, { recursive: true }, (_evt, fname) => {
              if (!fname || fname.includes('events')) return;
              if (isRunning) return; // let EventBus handle it during run
              if (debounce) clearTimeout(debounce);
              debounce = setTimeout(
                () => broadcast({ type: 'state:refresh' }),
                500
              );
            });
          } catch {
            /* .spex not yet created */
          }

          const heartbeat = setInterval(() => {
            try {
              res.write(': ping\n\n');
            } catch {
              /* ignore */
            }
          }, 15000);

          req.on('close', () => {
            sseClients.delete(res);
            clearInterval(heartbeat);
            if (debounce) clearTimeout(debounce);
            watcher?.close();
          });
          return;
        }

        res.writeHead(404);
        res.end('not found');
      } catch (err) {
        res.writeHead(500);
        res.end(String(err));
      }
      return;
    }

    // ── POST ─────────────────────────────────────────────────────
    if (req.method === 'POST') {
      let body = '';
      req.on('data', (chunk) => (body += chunk));
      req.on('end', async () => {
        let payload: Record<string, any> = {};
        try {
          payload = JSON.parse(body || '{}');
        } catch {
          /* ignore */
        }

        try {
          if (url.pathname === '/api/run/start') {
            runInBackground(payload.mode ?? 'all', payload.stepRef); // not awaited
            respondJson(res, { ok: true });
            return;
          }

          if (url.pathname === '/api/run/abort') {
            webInterrupt.triggerInterrupt();
            webInterrupt.resolveCheckpoint('abort');
            applyResolver?.('reject');
            respondJson(res, { ok: true });
            return;
          }

          if (url.pathname === '/api/run/apply') {
            applyResolver?.(payload.decision === 'apply' ? 'apply' : 'reject');
            respondJson(res, { ok: true });
            return;
          }

          if (url.pathname === '/api/run/checkpoint') {
            webInterrupt.resolveCheckpoint(payload.decision ?? 'continue', payload.note);
            respondJson(res, { ok: true });
            return;
          }

          if (url.pathname === '/api/run/interrupt') {
            if (isRunning && !webInterrupt.isWaitingForNote) {
              webInterrupt.triggerInterrupt();
            }
            respondJson(res, { ok: true });
            return;
          }

          if (url.pathname === '/api/run/collect-note') {
            webInterrupt.resolveNote(payload.note ?? '');
            respondJson(res, { ok: true });
            return;
          }

          if (url.pathname === '/api/config/save') {
            const cfgPath = path.join(projectPath, 'spex.config.yaml');
            await fs.writeFile(cfgPath, payload.content ?? '', 'utf-8');
            respondJson(res, { ok: true });
            return;
          }

          if (url.pathname === '/api/config/save-json') {
            const cfgPath = path.join(projectPath, 'spex.config.yaml');
            const yamlStr = yaml.dump(payload, { lineWidth: 120 });
            await fs.writeFile(cfgPath, '# spex.config.yaml\n' + yamlStr, 'utf-8');
            respondJson(res, { ok: true });
            return;
          }

          if (url.pathname === '/api/project/init') {
            const { projectName, idea, docs } = payload;
            if (!projectName || !idea) {
              res.writeHead(400);
              res.end('projectName and idea required');
              return;
            }
            const orch = await createOrchestrator();
            await orch.initProject(String(projectName), String(idea), payload.userRole ?? 'planner');
            // 기획서 문서가 포함된 경우 사전 로드
            if (docs && Array.isArray(docs) && docs.length > 0) {
              const ctx = new ContextManager(projectPath);
              await ctx.setPreloadedDocs(docs);
            }
            broadcast({ type: 'state:refresh' });
            respondJson(res, { ok: true });
            return;
          }

          if (url.pathname === '/api/docs/upload') {
            const docs = payload.docs;
            if (!docs || !Array.isArray(docs) || docs.length === 0) {
              res.writeHead(400);
              res.end('docs array required');
              return;
            }
            const ctx = new ContextManager(projectPath);
            await ctx.setPreloadedDocs(docs);
            broadcast({ type: 'state:refresh' });
            respondJson(res, { ok: true, count: docs.length });
            return;
          }

          if (url.pathname === '/api/docs/fetch-url') {
            const wikiUrl = payload.url;
            if (!wikiUrl) {
              res.writeHead(400);
              res.end('url required');
              return;
            }
            try {
              const parsedUrl = new URL(wikiUrl);
              let content: string;
              let name: string;

              // Confluence 위키 감지: viewpage.action?pageId=...
              const pageIdMatch = wikiUrl.match(/pageId=(\d+)/);
              if (pageIdMatch) {
                const pageId = pageIdMatch[1];
                const baseUrl = `${parsedUrl.protocol}//${parsedUrl.host}`;
                name = `wiki-${pageId}`;

                // 1차 시도: Confluence REST API (깔끔한 HTML)
                let bodyHtml = '';
                try {
                  const apiUrl = `${baseUrl}/rest/api/content/${pageId}?expand=body.storage`;
                  const apiRes = await fetch(apiUrl, {
                    headers: payload.headers ?? {},
                  });
                  if (apiRes.ok) {
                    const apiData = await apiRes.json() as any;
                    bodyHtml = apiData?.body?.storage?.value ?? '';
                    name = apiData?.title ?? name;
                  }
                } catch { /* REST API 실패 시 HTML 폴백 */ }

                // 2차 시도: 페이지 HTML에서 rw_main_column 추출
                if (!bodyHtml) {
                  const pageRes = await fetch(wikiUrl, {
                    headers: payload.headers ?? {},
                  });
                  if (!pageRes.ok) throw new Error(`HTTP ${pageRes.status}`);
                  const fullHtml = await pageRes.text();
                  bodyHtml = extractConfluenceContent(fullHtml);
                }

                content = htmlToText(bodyHtml);
              } else {
                // 일반 URL: HTML 가져와서 body 내용 추출
                const response = await fetch(wikiUrl, {
                  headers: payload.headers ?? {},
                });
                if (!response.ok) throw new Error(`HTTP ${response.status}`);
                const fullHtml = await response.text();
                name = parsedUrl.pathname.split('/').pop() || 'web-doc';

                // <title> 추출
                const titleMatch = fullHtml.match(/<title[^>]*>([^<]+)<\/title>/i);
                if (titleMatch) name = titleMatch[1].trim();

                // <main>, <article>, <body> 순서로 본문 추출
                const mainContent = extractMainContent(fullHtml);
                content = htmlToText(mainContent);
              }

              if (!content.trim()) {
                throw new Error('페이지에서 내용을 추출할 수 없습니다');
              }

              respondJson(res, { ok: true, name, content });
            } catch (err) {
              res.writeHead(500);
              res.end('URL 가져오기 실패: ' + String(err));
            }
            return;
          }

          if (url.pathname === '/api/state/reset') {
            const stateFile = path.join(mlcDir, 'state.json');
            try {
              const raw = await fs.readFile(stateFile, 'utf-8');
              const state = JSON.parse(raw);
              state.completedStepIds = [];
              state.outputs = {};
              await fs.writeFile(stateFile, JSON.stringify(state, null, 2), 'utf-8');
            } catch {
              /* state.json 없으면 무시 */
            }
            broadcast({ type: 'state:refresh' });
            respondJson(res, { ok: true });
            return;
          }

          res.writeHead(404);
          res.end('not found');
        } catch (err) {
          res.writeHead(500);
          res.end(String(err));
        }
      });
      return;
    }

    res.writeHead(405);
    res.end('method not allowed');
  });

  await new Promise<void>((resolve, reject) => {
    function tryListen(p: number) {
      server.once('error', (err: NodeJS.ErrnoException) => {
        if (err.code === 'EADDRINUSE') {
          console.log(`  포트 ${p} 사용 중 → ${p + 1}으로 재시도...`);
          tryListen(p + 1);
        } else {
          reject(err);
        }
      });
      server.listen(p, '127.0.0.1', () => {
        _port = p;
        resolve();
      });
    }
    tryListen(_port);
  });

  const url = `http://localhost:${_port}`;
  console.log('');
  console.log(`  대시보드 실행 중: ${url}`);
  console.log('  종료: Ctrl+C');
  console.log('');
  if (autoOpen) openBrowser(url);
}

function respondJson(res: http.ServerResponse, data: unknown): void {
  res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' });
  res.end(JSON.stringify(data));
}

async function readJson(filePath: string): Promise<unknown> {
  try {
    return JSON.parse(await fs.readFile(filePath, 'utf-8'));
  } catch {
    return null;
  }
}

function openBrowser(url: string): void {
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const { exec } = require('child_process');
  const cmd =
    process.platform === 'darwin'
      ? `open "${url}"`
      : process.platform === 'win32'
      ? `start "${url}"`
      : `xdg-open "${url}"`;
  exec(cmd, () => {
    /* ignore errors */
  });
}

// ──────────────────────────────────────────────────────────────────
// HTML → 텍스트 변환 유틸
// ──────────────────────────────────────────────────────────────────

/**
 * Confluence 위키 HTML에서 본문 콘텐츠를 추출한다.
 * rw_main_column > wiki-content 순서로 탐색.
 */
function extractConfluenceContent(html: string): string {
  // 1순위: id="rw_main_column"
  const mainCol = extractById(html, 'rw_main_column');
  if (mainCol) return mainCol;

  // 2순위: id="main-content"
  const mainContent = extractById(html, 'main-content');
  if (mainContent) return mainContent;

  // 3순위: class="wiki-content"
  const wikiContent = extractByClass(html, 'wiki-content');
  if (wikiContent) return wikiContent;

  // 4순위: id="content"
  const content = extractById(html, 'content');
  if (content) return content;

  // 폴백: body 전체
  return extractMainContent(html);
}

/**
 * 일반 HTML에서 본문을 추출한다.
 * <main>, <article>, <body> 순서로 탐색.
 */
function extractMainContent(html: string): string {
  // <main>
  const mainMatch = html.match(/<main[^>]*>([\s\S]*?)<\/main>/i);
  if (mainMatch) return mainMatch[1];

  // <article>
  const articleMatch = html.match(/<article[^>]*>([\s\S]*?)<\/article>/i);
  if (articleMatch) return articleMatch[1];

  // <body>
  const bodyMatch = html.match(/<body[^>]*>([\s\S]*?)<\/body>/i);
  if (bodyMatch) return bodyMatch[1];

  return html;
}

/** id 속성으로 div/section 블록을 추출 */
function extractById(html: string, id: string): string | null {
  // id="xxx" 가 포함된 태그를 찾고, 그 안의 내용을 중첩 태그를 고려하여 추출
  const startPattern = new RegExp(`<(div|section|td)[^>]*id=["']${id}["'][^>]*>`, 'i');
  const startMatch = startPattern.exec(html);
  if (!startMatch) return null;

  const tagName = startMatch[1];
  return extractTagContent(html, startMatch.index, tagName);
}

/** class 속성으로 div/section 블록을 추출 */
function extractByClass(html: string, className: string): string | null {
  const startPattern = new RegExp(`<(div|section)[^>]*class=["'][^"']*${className}[^"']*["'][^>]*>`, 'i');
  const startMatch = startPattern.exec(html);
  if (!startMatch) return null;

  const tagName = startMatch[1];
  return extractTagContent(html, startMatch.index, tagName);
}

/** 특정 위치에서 시작하는 태그의 내부 콘텐츠를 중첩 고려하여 추출 */
function extractTagContent(html: string, startIdx: number, tagName: string): string {
  const openTag = new RegExp(`<${tagName}[\\s>]`, 'gi');
  const closeTag = new RegExp(`</${tagName}>`, 'gi');

  // 시작 태그의 > 위치 찾기
  const firstClose = html.indexOf('>', startIdx);
  if (firstClose < 0) return '';

  let depth = 1;
  let pos = firstClose + 1;
  const contentStart = pos;

  while (depth > 0 && pos < html.length) {
    openTag.lastIndex = pos;
    closeTag.lastIndex = pos;

    const nextOpen = openTag.exec(html);
    const nextClose = closeTag.exec(html);

    if (!nextClose) break;

    if (nextOpen && nextOpen.index < nextClose.index) {
      depth++;
      pos = nextOpen.index + nextOpen[0].length;
    } else {
      depth--;
      if (depth === 0) {
        return html.slice(contentStart, nextClose.index);
      }
      pos = nextClose.index + nextClose[0].length;
    }
  }

  // 닫는 태그를 못 찾으면 남은 부분 반환
  return html.slice(contentStart, Math.min(contentStart + 50000, html.length));
}

/**
 * HTML을 읽기 좋은 텍스트(마크다운 유사)로 변환한다.
 * - 테이블 → 마크다운 테이블
 * - 리스트 → 불릿/번호
 * - 헤딩 → # 마크다운
 * - 불필요한 태그 제거
 */
function htmlToText(html: string): string {
  let text = html;

  // script, style, nav, header, footer 제거
  text = text.replace(/<(script|style|nav|header|footer|noscript)[^>]*>[\s\S]*?<\/\1>/gi, '');

  // <!-- 주석 --> 제거
  text = text.replace(/<!--[\s\S]*?-->/g, '');

  // <br> → 줄바꿈
  text = text.replace(/<br\s*\/?>/gi, '\n');

  // 헤딩 변환
  text = text.replace(/<h1[^>]*>([\s\S]*?)<\/h1>/gi, '\n# $1\n');
  text = text.replace(/<h2[^>]*>([\s\S]*?)<\/h2>/gi, '\n## $1\n');
  text = text.replace(/<h3[^>]*>([\s\S]*?)<\/h3>/gi, '\n### $1\n');
  text = text.replace(/<h4[^>]*>([\s\S]*?)<\/h4>/gi, '\n#### $1\n');
  text = text.replace(/<h5[^>]*>([\s\S]*?)<\/h5>/gi, '\n##### $1\n');
  text = text.replace(/<h6[^>]*>([\s\S]*?)<\/h6>/gi, '\n###### $1\n');

  // <p> → 줄바꿈
  text = text.replace(/<p[^>]*>/gi, '\n');
  text = text.replace(/<\/p>/gi, '\n');

  // 리스트
  text = text.replace(/<li[^>]*>/gi, '\n- ');
  text = text.replace(/<\/li>/gi, '');
  text = text.replace(/<\/?[ou]l[^>]*>/gi, '\n');

  // 테이블 → 간단 변환
  text = text.replace(/<tr[^>]*>/gi, '\n| ');
  text = text.replace(/<\/tr>/gi, ' |');
  text = text.replace(/<t[dh][^>]*>/gi, ' ');
  text = text.replace(/<\/t[dh]>/gi, ' | ');

  // <strong>, <b> → **텍스트**
  text = text.replace(/<(strong|b)[^>]*>([\s\S]*?)<\/\1>/gi, '**$2**');

  // <em>, <i> → *텍스트*
  text = text.replace(/<(em|i)[^>]*>([\s\S]*?)<\/\1>/gi, '*$2*');

  // <code> → `텍스트`
  text = text.replace(/<code[^>]*>([\s\S]*?)<\/code>/gi, '`$1`');

  // <pre> → 코드 블록
  text = text.replace(/<pre[^>]*>([\s\S]*?)<\/pre>/gi, '\n```\n$1\n```\n');

  // <a href="...">텍스트</a> → [텍스트](URL)
  text = text.replace(/<a[^>]*href=["']([^"']+)["'][^>]*>([\s\S]*?)<\/a>/gi, '[$2]($1)');

  // <img alt="..."> → [이미지: alt]
  text = text.replace(/<img[^>]*alt=["']([^"']+)["'][^>]*\/?>/gi, '[이미지: $1]');
  text = text.replace(/<img[^>]*\/?>/gi, '');

  // 나머지 모든 태그 제거
  text = text.replace(/<[^>]+>/g, '');

  // HTML 엔티티 디코딩
  text = text.replace(/&amp;/g, '&');
  text = text.replace(/&lt;/g, '<');
  text = text.replace(/&gt;/g, '>');
  text = text.replace(/&quot;/g, '"');
  text = text.replace(/&#39;/g, "'");
  text = text.replace(/&nbsp;/g, ' ');
  text = text.replace(/&#\d+;/g, '');

  // 연속 빈줄 정리 (3줄 이상 → 2줄)
  text = text.replace(/\n{3,}/g, '\n\n');

  // 앞뒤 공백 정리
  text = text.trim();

  return text;
}
