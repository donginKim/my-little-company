import fs from 'fs/promises';
import path from 'path';
import type { SourceConfig } from '../types/index.js';

/** 소스 파일 하나의 정보 */
export interface SourceFile {
  /** 소스 이름 (SourceConfig.name) */
  sourceName: string;
  /** 소스 루트 기준 상대 경로 */
  relativePath: string;
  /** 파일 내용 */
  content: string;
}

/**
 * SourceLoader: 로컬 소스코드를 읽어 컨텍스트용 문자열로 변환
 */
export class SourceLoader {
  /**
   * 지정된 소스 설정들에서 파일을 읽어 SourceFile 배열로 반환
   */
  async loadSources(
    configs: SourceConfig[],
    sourceNames?: string[]
  ): Promise<SourceFile[]> {
    const targets = sourceNames
      ? configs.filter((c) => sourceNames.includes(c.name))
      : configs;

    const results: SourceFile[] = [];

    for (const config of targets) {
      const files = await this.loadSource(config);
      results.push(...files);
    }

    return results;
  }

  /**
   * SourceFile 배열을 LLM 컨텍스트 문자열로 변환
   * @param maxChars 최대 문자 수 (기본 200,000 ≈ 50K 토큰)
   */
  formatForContext(files: SourceFile[], maxChars: number = 200_000): string {
    if (files.length === 0) return '';

    const grouped = new Map<string, SourceFile[]>();
    for (const f of files) {
      const list = grouped.get(f.sourceName) ?? [];
      list.push(f);
      grouped.set(f.sourceName, list);
    }

    // ── 1. 스캔 매니페스트 (어떤 파일을 분석했는지 목록) ──
    const parts: string[] = ['## 소스코드 스캔 결과'];
    parts.push('\n### 스캔된 파일 목록');

    let fileIndex = 0;
    const fileManifest: { idx: number; path: string; lines: number; sourceName: string }[] = [];

    for (const [sourceName, sourceFiles] of grouped) {
      for (const f of sourceFiles) {
        fileIndex++;
        const lineCount = f.content.split('\n').length;
        fileManifest.push({ idx: fileIndex, path: f.relativePath, lines: lineCount, sourceName });
      }
    }

    parts.push(`\n총 ${fileManifest.length}개 파일 스캔 완료:\n`);
    parts.push('| # | 파일 경로 | 라인 수 | 소스 |');
    parts.push('|---|----------|--------|------|');
    for (const m of fileManifest) {
      parts.push(`| ${m.idx} | ${m.path} | ${m.lines} | ${m.sourceName} |`);
    }

    // ── 2. 파일별 소스코드 (라인 번호 포함) ──
    parts.push('\n### 소스코드 상세');
    let totalChars = parts.join('\n').length;
    let truncated = false;
    let includedCount = 0;

    for (const [sourceName, sourceFiles] of grouped) {
      for (const f of sourceFiles) {
        // 라인 번호 추가
        const numberedLines = f.content
          .split('\n')
          .map((line, i) => `${String(i + 1).padStart(4, ' ')} | ${line}`)
          .join('\n');

        const ext = path.extname(f.relativePath).slice(1) || 'text';
        const entry = `\n#### [${sourceName}] ${f.relativePath} (${f.content.split('\n').length}행)\n\`\`\`${ext}\n${numberedLines}\n\`\`\``;

        if (totalChars + entry.length > maxChars) {
          truncated = true;
          break;
        }
        parts.push(entry);
        totalChars += entry.length;
        includedCount++;
      }
      if (truncated) break;
    }

    if (truncated) {
      parts.push(`\n> ⚠️ 컨텍스트 크기 제한으로 ${fileManifest.length}개 중 ${includedCount}개 파일의 소스코드만 포함되었습니다. 나머지 파일은 위 스캔 목록에서 확인할 수 있습니다.`);
    }

    return parts.join('\n');
  }

  /**
   * 파일 경로 목록만 반환 (소스코드 없이, 1단계 파일 선별용)
   */
  formatManifestOnly(files: SourceFile[]): string {
    if (files.length === 0) return '';

    const grouped = new Map<string, SourceFile[]>();
    for (const f of files) {
      const list = grouped.get(f.sourceName) ?? [];
      list.push(f);
      grouped.set(f.sourceName, list);
    }

    const parts: string[] = ['## 소스코드 스캔 결과 (파일 목록)'];
    let fileIndex = 0;

    parts.push('\n| # | 파일 경로 | 라인 수 | 소스 |');
    parts.push('|---|----------|--------|------|');

    for (const [sourceName, sourceFiles] of grouped) {
      for (const f of sourceFiles) {
        fileIndex++;
        const lineCount = f.content.split('\n').length;
        parts.push(`| ${fileIndex} | ${f.relativePath} | ${lineCount} | ${sourceName} |`);
      }
    }

    parts.push(`\n총 ${fileIndex}개 파일 스캔 완료`);
    return parts.join('\n');
  }

  /**
   * 지정된 경로와 매칭되는 파일만 소스코드 포함하여 반환 (2단계 상세 분석용)
   */
  formatSelectedFiles(files: SourceFile[], selectedPaths: string[], maxChars: number = 200_000): string {
    const selected = files.filter((f) =>
      selectedPaths.some((p) => f.relativePath.includes(p) || p.includes(f.relativePath))
    );

    if (selected.length === 0) return '';

    return this.formatForContext(selected, maxChars);
  }

  private async loadSource(config: SourceConfig): Promise<SourceFile[]> {
    const rootPath = path.resolve(config.path);

    try {
      await fs.access(rootPath);
    } catch {
      console.warn(`소스 경로를 찾을 수 없습니다: ${rootPath}`);
      return [];
    }

    const allFiles = await this.walkDir(rootPath);

    // '*' 만 있는 패턴은 '**' 로 정규화 (대시보드에서 잘못 입력되는 케이스 대응)
    const include = this.normalizePatterns(config.include);
    const exclude = this.normalizePatterns(config.exclude);

    const filtered = allFiles.filter((filePath) => {
      const rel = path.relative(rootPath, filePath);
      if (this.isExcluded(rel, exclude)) return false;
      if (include.length > 0) {
        return this.isIncluded(rel, include);
      }
      return true;
    });

    const results: SourceFile[] = [];
    for (const filePath of filtered) {
      try {
        const content = await fs.readFile(filePath, 'utf-8');
        // 바이너리 파일 스킵 (null byte 포함 시)
        if (content.includes('\0')) continue;
        // 너무 큰 파일 스킵 (50KB 이상)
        if (content.length > 50_000) continue;

        results.push({
          sourceName: config.name,
          relativePath: path.relative(rootPath, filePath),
          content,
        });
      } catch {
        // 읽기 실패 시 스킵
      }
    }

    return results;
  }

  private async walkDir(dir: string): Promise<string[]> {
    const results: string[] = [];
    const entries = await fs.readdir(dir, { withFileTypes: true });

    for (const entry of entries) {
      const fullPath = path.join(dir, entry.name);

      // 숨김 디렉토리, node_modules, dist 등 스킵
      if (entry.name.startsWith('.') || entry.name === 'node_modules' || entry.name === 'dist' || entry.name === 'build') {
        continue;
      }

      if (entry.isDirectory()) {
        const sub = await this.walkDir(fullPath);
        results.push(...sub);
      } else if (entry.isFile()) {
        results.push(fullPath);
      }
    }

    return results;
  }

  /**
   * 패턴 정규화: '*' → '**', 빈 배열/undefined 처리
   */
  private normalizePatterns(patterns?: string[]): string[] {
    if (!patterns || patterns.length === 0) return [];
    return patterns
      .map((p) => (p === '*' ? '**' : p))
      .filter(Boolean);
  }

  /**
   * 간단한 glob 패턴 매칭 (*, **, ? 지원)
   */
  private isIncluded(relativePath: string, patterns: string[]): boolean {
    return patterns.some((p) => this.matchGlob(relativePath, p));
  }

  private isExcluded(relativePath: string, patterns?: string[]): boolean {
    if (!patterns || patterns.length === 0) return false;
    return patterns.some((p) => this.matchGlob(relativePath, p));
  }

  private matchGlob(filePath: string, pattern: string): boolean {
    // glob 패턴을 세그먼트 단위로 분해하여 정규식으로 변환
    const segments = pattern.split('/');
    const regexParts: string[] = [];

    for (const seg of segments) {
      if (seg === '**') {
        // ** 는 0개 이상의 디렉토리에 매칭
        regexParts.push('(?:[^/]+/)*[^/]+|(?:[^/]+/)*');
      } else {
        // 일반 세그먼트: . 이스케이프, * → [^/]*, ? → [^/]
        const part = seg
          .replace(/\./g, '\\.')
          .replace(/\*/g, '[^/]*')
          .replace(/\?/g, '[^/]');
        regexParts.push(part);
      }
    }

    // ** 세그먼트를 포함한 정규식 조합
    let regexStr = '';
    for (let i = 0; i < regexParts.length; i++) {
      const seg = segments[i];
      if (seg === '**') {
        // ** 앞뒤 슬래시 처리
        regexStr += '(?:.+/)?';
      } else {
        if (i > 0 && segments[i - 1] !== '**') {
          regexStr += '/';
        }
        regexStr += regexParts[i];
      }
    }

    // 패턴이 **로 끝나면 나머지 모든 경로 매칭
    if (segments[segments.length - 1] === '**') {
      regexStr += '.*';
    }

    const regex = new RegExp(`^${regexStr}$`);
    return regex.test(filePath);
  }
}
