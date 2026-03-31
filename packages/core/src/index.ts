// Types
export * from './types/index.js';

// Events
export { EventBus, globalBus } from './events/EventBus.js';
export type { SpexEvent, SpexEventType } from './events/EventBus.js';

// LLM
export { LLMRouter, createLLMRouterFromConfig, createAutoLLMRouter } from './llm/LLMRouter.js';
export { OpenAIProvider } from './llm/providers/openai.js';
export { AnthropicProvider } from './llm/providers/anthropic.js';
export { OllamaProvider } from './llm/providers/ollama.js';
export { GeminiProvider } from './llm/providers/gemini.js';

// Roles
export { BaseRole } from './roles/RoleEngine.js';
export { SpecReviewerRole } from './roles/SpecReviewerRole.js';
export { DevChecklistRole } from './roles/DevChecklistRole.js';
export { DesignAdvisorRole } from './roles/DesignAdvisorRole.js';
export { CodeImpactAnalyzerRole } from './roles/CodeImpactAnalyzerRole.js';

// Context
export { ContextManager } from './context/ContextManager.js';
export { SourceLoader } from './context/SourceLoader.js';

// File System
export { FileSystemAdapter } from './fs/FileSystemAdapter.js';

// Git
export { GitAdapter } from './git/GitAdapter.js';

// Orchestrator
export { Orchestrator } from './orchestrator/Orchestrator.js';
export type { OrchestratorConfig, InterruptAdapter } from './orchestrator/Orchestrator.js';
