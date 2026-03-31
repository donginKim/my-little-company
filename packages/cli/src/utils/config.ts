import fs from 'fs/promises';
import path from 'path';
import yaml from 'js-yaml';
import type { LLMRouterConfig, PipelineStep, ResolvedPipelineStep, RoleName, SourceConfig, UserRole } from '@mlc/core';

// ──────────────────────────────────────────────
// 타입
// ──────────────────────────────────────────────

export interface SpexConfig {
  llm: LLMRouterConfig;
  /** pipeline 배열: 실행 순서와 역할별 설정을 정의 */
  pipeline?: PipelineStep[];
  /** 소스코드 저장소 설정 */
  sources?: SourceConfig[];
  safeMode?: boolean;
}

// ──────────────────────────────────────────────
// 사용자 역할별 기본 파이프라인
// ──────────────────────────────────────────────

const PLANNER_PIPELINE: PipelineStep[] = [
  { role: 'spec-reviewer', temperature: 0.7, maxTokens: 8192 },
];

const DEVELOPER_PIPELINE: PipelineStep[] = [
  { role: 'dev-checklist', temperature: 0.5, maxTokens: 8192 },
];

const DESIGNER_PIPELINE: PipelineStep[] = [
  { role: 'design-advisor', temperature: 0.7, maxTokens: 8192 },
];

/** 사용자 역할에 따른 기본 파이프라인 반환 */
export function getPipelineForRole(userRole: UserRole): PipelineStep[] {
  switch (userRole) {
    case 'planner':   return PLANNER_PIPELINE;
    case 'developer': return DEVELOPER_PIPELINE;
    case 'designer':  return DESIGNER_PIPELINE;
    default:          return PLANNER_PIPELINE;
  }
}

const DEFAULT_PIPELINE = PLANNER_PIPELINE;

const DEFAULT_CONFIG: SpexConfig = {
  llm: {
    defaultProvider: 'anthropic',
    providers: {
      anthropic: { type: 'anthropic' },
      openai:    { type: 'openai' },
      gemini:    { type: 'gemini' },
      ollama:    { type: 'ollama', baseUrl: 'http://localhost:11434' },
    },
  },
  pipeline: DEFAULT_PIPELINE,
  safeMode: false,
};

// ──────────────────────────────────────────────
// 파이프라인 스텝 ID/레이블 자동 부여
// ──────────────────────────────────────────────

/**
 * PipelineStep 배열을 받아 ResolvedPipelineStep 배열로 변환한다.
 * 같은 역할이 여러 번 등장하면 "spec-reviewer-1", "spec-reviewer-2" 형태의 ID를 부여하고,
 * 중복이 있으면 레이블을 "기획서 검토 (1/2)"처럼 표시한다.
 */
export function resolvePipeline(steps: PipelineStep[]): ResolvedPipelineStep[] {
  const totals: Partial<Record<RoleName, number>> = {};
  for (const s of steps) {
    totals[s.role] = (totals[s.role] ?? 0) + 1;
  }

  const counters: Partial<Record<RoleName, number>> = {};
  const roleNameMap: Record<RoleName, string> = {
    'spec-reviewer': '기획서 검토',
    'dev-checklist': '개발 체크리스트',
    'design-advisor': '디자인 조언',
    'code-impact-analyzer': '코드 임팩트 분석',
  };

  return steps.map((step) => {
    counters[step.role] = (counters[step.role] ?? 0) + 1;
    const idx = counters[step.role]!;
    const total = totals[step.role]!;
    const id = `${step.role}-${idx}`;
    const baseName = roleNameMap[step.role];
    const label = total > 1 ? `${baseName} (${idx}/${total})` : baseName;
    return { ...step, id, label, instanceIndex: idx, totalInstances: total };
  });
}

// ──────────────────────────────────────────────
// 로더
// ──────────────────────────────────────────────

export async function loadConfig(projectPath?: string): Promise<SpexConfig> {
  const home = process.env.HOME ?? '~';
  const base = projectPath ?? process.cwd();

  const candidates = [
    path.join(base, 'spex.config.yaml'),
    path.join(base, 'spex.config.yml'),
    path.join(base, 'spex.config.json'),
    path.join(home, '.spex', 'config.yaml'),
    path.join(home, '.spex', 'config.json'),
  ];

  for (const filePath of candidates) {
    const raw = await tryRead(filePath);
    if (raw === null) continue;

    const interpolated = interpolateEnv(raw);
    const parsed = parseFile(filePath, interpolated);
    if (parsed) return mergeConfig(DEFAULT_CONFIG, parsed);
  }

  return autoConfig();
}

export async function writeDefaultYaml(projectPath: string, userRole: UserRole = 'planner'): Promise<void> {
  const filePath = path.join(projectPath, 'spex.config.yaml');
  await fs.writeFile(filePath, getExampleYaml(userRole), 'utf-8');
}

export async function writeDefaultConfig(projectPath: string, userRole: UserRole = 'planner'): Promise<void> {
  await writeDefaultYaml(projectPath, userRole);
}

// ──────────────────────────────────────────────
// 내부 유틸
// ──────────────────────────────────────────────

async function tryRead(filePath: string): Promise<string | null> {
  try {
    return await fs.readFile(filePath, 'utf-8');
  } catch {
    return null;
  }
}

function parseFile(filePath: string, content: string): Partial<SpexConfig> | null {
  try {
    if (filePath.endsWith('.yaml') || filePath.endsWith('.yml')) {
      return yaml.load(content) as Partial<SpexConfig>;
    }
    return JSON.parse(content) as Partial<SpexConfig>;
  } catch (err) {
    console.error(`설정 파일 파싱 오류 (${filePath}): ${err}`);
    return null;
  }
}

function interpolateEnv(content: string): string {
  return content.replace(/\$\{([^}]+)\}|\$([A-Z_][A-Z0-9_]*)/g, (_, braced, bare) => {
    const key = braced ?? bare;
    return process.env[key] ?? '';
  });
}

function autoConfig(): SpexConfig {
  const defaultProvider =
    process.env.SPEX_DEFAULT_PROVIDER ??
    (process.env.ANTHROPIC_API_KEY ? 'anthropic' :
     process.env.OPENAI_API_KEY    ? 'openai'    :
     process.env.GEMINI_API_KEY    ? 'gemini'    : 'ollama');

  return {
    ...DEFAULT_CONFIG,
    llm: { ...DEFAULT_CONFIG.llm, defaultProvider },
  };
}

function mergeConfig(base: SpexConfig, override: Partial<SpexConfig>): SpexConfig {
  const pipeline = override.pipeline ?? base.pipeline ?? DEFAULT_PIPELINE;

  return {
    safeMode: override.safeMode ?? base.safeMode,
    llm: {
      defaultProvider:
        override.llm?.defaultProvider ?? base.llm.defaultProvider,
      providers: {
        ...base.llm.providers,
        ...(override.llm?.providers ?? {}),
      },
    },
    pipeline,
    sources: override.sources ?? base.sources,
  };
}

// ──────────────────────────────────────────────
// 예시 YAML
// ──────────────────────────────────────────────

function getExampleYaml(userRole: UserRole): string {
  const pipelineSection = getPipelineYaml(userRole);

  return `# spex.config.yaml
# SPEX - 11번가 기획서 기반 AI 협업 도구 (Spec Expert)
# 환경변수는 \${VAR_NAME} 형식으로 참조합니다.

llm:
  # 역할에서 provider를 지정하지 않으면 이 프로바이더를 사용합니다.
  defaultProvider: anthropic

  providers:
    anthropic:
      type: anthropic
      apiKey: \${ANTHROPIC_API_KEY}
      defaultModel: claude-sonnet-4-6

    openai:
      type: openai
      apiKey: \${OPENAI_API_KEY}
      defaultModel: gpt-4o

    gemini:
      type: gemini
      apiKey: \${GEMINI_API_KEY}
      defaultModel: gemini-2.5-flash

    ollama:
      type: ollama
      baseUrl: http://localhost:11434
      defaultModel: llama3

# pipeline: 사용자 역할에 맞는 AI 분석 단계를 정의합니다.
# role: spec-reviewer | dev-checklist | design-advisor
# 같은 역할을 여러 번 써서 다중 검토도 가능합니다.
${pipelineSection}

# true로 설정하면 파일을 실제로 쓰지 않습니다 (미리보기만)
safeMode: false
`;
}

function getPipelineYaml(userRole: UserRole): string {
  switch (userRole) {
    case 'planner':
      return `# 기획자용: 기획서 검토 및 TODO/체크리스트 생성
pipeline:
  - role: spec-reviewer
    provider: anthropic
    model: claude-sonnet-4-6
    temperature: 0.7
    maxTokens: 8192`;

    case 'developer':
      return `# 개발자용: 기획서 기반 개발 체크리스트
pipeline:
  - role: dev-checklist
    provider: anthropic
    model: claude-sonnet-4-6
    temperature: 0.5
    maxTokens: 8192`;

    case 'designer':
      return `# 디자이너용: 디자인/템플릿 조언
pipeline:
  - role: design-advisor
    provider: anthropic
    model: claude-sonnet-4-6
    temperature: 0.7
    maxTokens: 8192`;

    default:
      return `# 기획자용 (기본)
pipeline:
  - role: spec-reviewer
    temperature: 0.7
    maxTokens: 8192`;
  }
}
