// ============================================================
// LLM Provider Types
// ============================================================

export interface LLMMessage {
  role: 'system' | 'user' | 'assistant';
  content: string;
}

export interface LLMOptions {
  model?: string;
  temperature?: number;
  maxTokens?: number;
}

export interface LLMResponse {
  content: string;
  model: string;
  usage?: {
    promptTokens: number;
    completionTokens: number;
    totalTokens: number;
  };
}

/** 모든 LLM 프로바이더가 구현해야 하는 인터페이스 */
export interface ILLMProvider {
  readonly name: string;
  readonly defaultModel: string;
  complete(messages: LLMMessage[], options?: LLMOptions): Promise<LLMResponse>;
  /** 스트리밍 지원 (선택적) - 토큰 단위로 yield */
  completeStream?(messages: LLMMessage[], options?: LLMOptions): AsyncGenerator<string>;
  isAvailable(): Promise<boolean>;
}

export interface LLMRouterConfig {
  defaultProvider: string;
  providers: Record<string, ProviderConfig>;
}

export interface ProviderConfig {
  type: 'openai' | 'anthropic' | 'ollama' | 'gemini' | 'custom';
  apiKey?: string;
  baseUrl?: string;
  defaultModel?: string;
}

// ============================================================
// User Role Types (사용자 역할)
// ============================================================

/** 사용자의 실제 역할 */
export type UserRole = 'planner' | 'developer' | 'designer';

/** 사용자 역할 한글 매핑 */
export const UserRoleLabel: Record<UserRole, string> = {
  planner: '기획자',
  developer: '개발자',
  designer: '디자이너',
};

// ============================================================
// AI Role Types (AI 역할)
// ============================================================

export type RoleName = 'spec-reviewer' | 'dev-checklist' | 'design-advisor' | 'code-impact-analyzer';

/** 역할별 LLM 할당 및 파라미터 설정 */
export interface RoleSettings {
  provider?: string;
  model?: string;
  temperature?: number;
  maxTokens?: number;
}

export type RoleSettingsMap = Partial<Record<RoleName, RoleSettings>>;

// ============================================================
// Source Code Types (소스코드 연동)
// ============================================================

/** 로컬 소스코드 저장소 설정 */
export interface SourceConfig {
  /** 소스 이름 (참조용) */
  name: string;
  /** 로컬 경로 (clone된 repo 경로) */
  path: string;
  /** 포함할 파일 glob 패턴 */
  include?: string[];
  /** 제외할 파일 glob 패턴 */
  exclude?: string[];
}

// ============================================================
// Pipeline Types
// ============================================================

/** YAML pipeline 배열의 항목 하나 */
export interface PipelineStep {
  role: RoleName;
  provider?: string;
  model?: string;
  temperature?: number;
  maxTokens?: number;
  /** 이 스텝에서 참조할 소스 이름 목록 */
  sources?: string[];
}

/** ID와 표시 레이블이 부여된 실행 가능한 스텝 */
export interface ResolvedPipelineStep extends PipelineStep {
  /** 자동 생성: "pm-1", "pm-2", "architect-1" 등 */
  id: string;
  /** 화면 표시용: "PM", "PM (1/2)", "Architect" 등 */
  label: string;
  /** 같은 역할 내 몇 번째 인스턴스인지 (1-based) */
  instanceIndex: number;
  /** 파이프라인에서 같은 역할의 총 인스턴스 수 */
  totalInstances: number;
}

// ============================================================
// Artifact / Role Output
// ============================================================

export interface Artifact {
  type: 'markdown' | 'json' | 'code';
  path: string;
  content: string;
}

export interface RoleOutput {
  role: RoleName;
  artifacts: Artifact[];
  summary: string;
  metadata: {
    timestamp: string;
    model: string;
    provider: string;
  };
}

// ============================================================
// Workflow Types
// ============================================================

export interface WorkflowState {
  projectName: string;
  projectPath: string;
  idea: string;
  /** 사용자 역할 */
  userRole: UserRole;
  /** 사전 로드된 문서 목록 (spex plan --file 로 로드) */
  preloadedDocs?: Array<{ name: string; content: string }>;
  /** 완료된 스텝 ID 목록 (실행 순서 보장) */
  completedStepIds: string[];
  /** stepId → RoleOutput */
  outputs: Record<string, RoleOutput>;
  createdAt: string;
  updatedAt: string;
}

// ============================================================
// File System Types
// ============================================================

export interface FileChange {
  path: string;
  type: 'create' | 'modify' | 'delete';
  content?: string;
  diff?: string;
}

export interface ApplyResult {
  applied: string[];
  skipped: string[];
  errors: Array<{ path: string; error: string }>;
}

// ============================================================
// Task Types (Architect output)
// ============================================================

/** 기획서 기반 TODO 항목 */
export interface TodoItem {
  id: string;
  title: string;
  description: string;
  /** 담당 파트 (예: '프론트엔드', '백엔드', '디자인', 'QA' 등) */
  part: string;
  priority: 'high' | 'medium' | 'low';
  status: 'pending' | 'in_progress' | 'done' | 'skipped';
}

export interface TodoList {
  version: string;
  projectName: string;
  items: TodoItem[];
}
