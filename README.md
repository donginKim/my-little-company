# SPEX (Spec Expert)

An AI-powered spec review and collaboration tool. Analyze spec documents through specialized AI roles that provide structured feedback from planning, development, and design perspectives.

English | [한국어](./README.ko.md)

---

## Overview

SPEX takes a spec document and runs it through a configurable role-based pipeline:

```
Spec Document  ->  SpecReviewer / DevChecklist / DesignAdvisor / CodeImpactAnalyzer
```

Each role is backed by an LLM and produces structured artifacts (markdown reports, JSON checklists). The user reviews diffs and approves changes before they are written to disk.

---

## Features

- **Role-based pipeline** - Specialized AI roles analyze specs from different perspectives
- **4 built-in roles** - Spec Reviewer, Dev Checklist, Design Advisor, Code Impact Analyzer
- **Per-role LLM assignment** - assign a different model and provider to each pipeline step via YAML config
- **Provider-agnostic LLM routing** - plug in OpenAI, Anthropic, Ollama, Gemini, or any custom provider
- **Real-time streaming UI** - watch AI roles produce output with live token streaming in the terminal
- **CEO interruption** - press `i` at any time to inject instructions mid-stream or between role transitions
- **Safe file operations** - diff preview before every write; sensitive files are never touched
- **Git integration** - automatically creates a branch before applying changes and commits the result
- **Web dashboard** - browser-based UI for visualizing workflow and reviewing outputs
- **Fully local-capable** - works entirely offline with a local Ollama model

---

## Architecture

```
packages/
  core/       Core library: orchestration, roles, LLM routing, file system
  cli/        Command-line interface (spex)
```

### Core modules

| Module | Responsibility |
|---|---|
| `Orchestrator` | Controls the workflow pipeline and coordinates all modules |
| `LLMRouter` | Routes requests to any registered LLM provider |
| `RoleEngine` | Base class for all AI roles; handles prompt construction and streaming |
| `ContextManager` | Persists workflow state and assembles context for each role |
| `SourceLoader` | Loads source code files for code impact analysis |
| `FileSystemAdapter` | Prepares diffs, applies file changes, enforces safety rules |
| `GitAdapter` | Creates branches and commits before applying changes |
| `EventBus` | Typed event system used by all modules to emit observable events |

### AI Roles

| Role | Target User | Output |
|---|---|---|
| `spec-reviewer` | Planner | Spec review report + TODO checklist |
| `dev-checklist` | Developer | Development task breakdown with implementation guides |
| `design-advisor` | Designer | Design guidance with wireframes and component specs |
| `code-impact-analyzer` | Developer | Impact analysis of spec changes on existing codebase |

### LLM Provider model

The `ILLMProvider` interface is the only contract the router depends on:

```typescript
interface ILLMProvider {
  readonly name: string;
  readonly defaultModel: string;
  complete(messages: LLMMessage[], options?: LLMOptions): Promise<LLMResponse>;
  completeStream?(messages: LLMMessage[], options?: LLMOptions): AsyncGenerator<string>;
  isAvailable(): Promise<boolean>;
}
```

Built-in providers (`openai`, `anthropic`, `ollama`) are loaded dynamically at runtime so their SDKs are optional peer dependencies. You can register a custom provider at any time:

```typescript
router.register('my-provider', myProvider);
```

---

## Installation

**Prerequisites:** Node.js 18 or later.

```bash
git clone https://github.com/donginKim/my-little-company.git
cd my-little-company
npm install
npm run build
npm link --workspaces
```

The `spex` command is now available globally.

---

## Configuration

spex uses a YAML configuration file. On `spex init`, a ready-to-edit `spex.config.yaml` is created in the project root. A full annotated template is also available at `spex.config.example.yaml`.

### Config file search order

spex looks for configuration in the following order and uses the first file it finds:

1. `<project>/spex.config.yaml`
2. `<project>/spex.config.yml`
3. `<project>/spex.config.json`
4. `~/.spex/config.yaml`
5. `~/.spex/config.json`
6. Environment variable auto-detection (fallback)

### Full YAML reference

```yaml
# spex.config.yaml

llm:
  # Used when a pipeline step does not specify its own provider.
  defaultProvider: anthropic

  # Named provider definitions.
  providers:
    anthropic:
      type: anthropic
      apiKey: ${ANTHROPIC_API_KEY}       # environment variable interpolation
      defaultModel: claude-sonnet-4-6

    openai:
      type: openai
      apiKey: ${OPENAI_API_KEY}
      defaultModel: gpt-4o

    ollama:
      type: ollama
      baseUrl: http://localhost:11434
      defaultModel: llama3

# Pipeline configuration.
# Available roles: spec-reviewer, dev-checklist, design-advisor, code-impact-analyzer
pipeline:
  - role: spec-reviewer
    provider: anthropic
    model: claude-sonnet-4-6
    temperature: 0.7
    maxTokens: 8192

# true = never write files, show diffs only
safeMode: false
```

### Provider types

| Type | Description | Required SDK |
|---|---|---|
| `anthropic` | Anthropic Claude models | `npm install @anthropic-ai/sdk` |
| `openai` | OpenAI GPT models | `npm install openai` |
| `ollama` | Local models via Ollama | none (HTTP only) |
| `custom` | Register programmatically via `router.register()` | — |

### Environment variables

| Variable | Description |
|---|---|
| `ANTHROPIC_API_KEY` | Anthropic API key |
| `OPENAI_API_KEY` | OpenAI API key |

API keys in the YAML file support `${VAR_NAME}` interpolation so secrets stay out of version control.

### Temperature guide

| Range | Recommended for |
|---|---|
| 0.0 – 0.3 | Precise, consistent output |
| 0.4 – 0.7 | Balanced output |
| 0.8 – 1.2 | Creative, diverse output |

---

## Usage

### Initialize a project

```bash
spex init my-app
cd my-app
```

This creates the project directory, a `spex.config.yaml` with all providers pre-configured, and a `.spex/` state directory. You will be prompted to select your role (planner, developer, or designer).

### Set API keys

```bash
export ANTHROPIC_API_KEY=sk-ant-...
export OPENAI_API_KEY=sk-...
# Ollama requires no key; just have it running locally
```

### Analyze a spec document

Runs the configured pipeline roles to produce review reports and checklists.

```bash
spex plan --file docs/spec.md
```

You can also pass an idea directly:

```bash
spex plan "A todo app where users can organize tasks by project and deadline"
```

The terminal shows a live streaming view as each AI role produces its output. Review the diffs and confirm before files are written.

### Check project status

```bash
spex status
```

### Verify available LLM providers

```bash
spex providers
```

### Start web dashboard

```bash
spex dashboard
```

Opens a browser-based UI for visualizing workflow and reviewing outputs. Use `-p <port>` to specify a custom port.

---

## Interrupting the pipeline

You can intervene at any point while roles are running.

### Mid-stream interruption

Press `i` while an AI role is streaming its response. The current response stops, and you are prompted to enter instructions:

```
  SpecReviewer  claude-sonnet-4-6
 --------------------------------
 | Analyzing the spec document...
        < press i >

  CEO intervention
 --------------------------------
  > Focus on edge cases for payment flow.
  > Check accessibility requirements.
  >         < empty line to finish >
```

Your note is saved and injected into the next role's context as a **CEO directive**.

### Checkpoint between roles

Before each role transition, spex pauses and waits for input:

```
  SpecReviewer complete  ->  DevChecklist about to start
  Enter = continue   i = add note   q = abort
```

| Key | Action |
|---|---|
| `Enter` | Continue to the next role |
| `i` | Enter a note, then continue |
| `q` | Abort the pipeline |

CEO notes are stored in `.spex/ceo-notes.json` and automatically included in every subsequent role's context.

---

## CLI reference

| Command | Description |
|---|---|
| `spex init <project-name>` | Initialize a new project with role selection |
| `spex plan [idea]` | Run the configured pipeline on a spec document |
| `spex status` | Show current project state and pipeline progress |
| `spex providers` | List registered and available LLM providers |
| `spex dashboard` | Start web dashboard server |

### Common flags

| Flag | Description |
|---|---|
| `--file <path>` | Specify spec document path(s) to analyze |
| `--apply` | Apply file changes without interactive confirmation |

---

## Safety

- Files are never overwritten without a diff preview
- The following file patterns are permanently blocked: `.env`, `.env.*`, `*.pem`, `*.key`, `secrets.json`, `credentials.json`
- `safeMode: true` in config enables read-only mode globally
- Every apply operation creates a new Git branch and commits the result

---

## Testing

```bash
# Run all tests
npm test

# Watch mode
npm run test:watch

# Coverage report
npm run test:coverage
```

Tests are colocated with source files (`*.test.ts`) and run with [Vitest](https://vitest.dev).

---

## Extending

### Add a custom LLM provider

```typescript
import { LLMRouter } from '@mlc/core';
import type { ILLMProvider } from '@mlc/core';

class MyProvider implements ILLMProvider {
  readonly name = 'my-provider';
  readonly defaultModel = 'my-model';

  async complete(messages, options) {
    // call your API
  }

  async *completeStream(messages, options) {
    // yield tokens
  }

  async isAvailable() {
    return true;
  }
}

router.register('my-provider', new MyProvider());
```

Then reference it in `spex.config.yaml`:

```yaml
llm:
  providers:
    my-provider:
      type: custom

pipeline:
  - role: spec-reviewer
    provider: my-provider
    temperature: 0.7
```

### Subscribe to the event stream

Every LLM call, token, role transition, CEO note, and file write emits a typed event:

```typescript
import { EventBus } from '@mlc/core';

const bus = new EventBus();

bus.subscribe((event) => {
  switch (event.type) {
    case 'llm:token':      process.stdout.write(event.token); break;
    case 'artifact:save':  console.log('Saved:', event.filePath); break;
    case 'ceo:interrupt':  console.log('CEO note:', event.note); break;
    case 'role:complete':  console.log(event.role, 'done'); break;
  }
});
```

Pass the bus to `createLLMRouterFromConfig` and `Orchestrator` to wire everything together.

---

## Contributing

1. Fork the repository
2. Create a feature branch: `git checkout -b feat/your-feature`
3. Make your changes with tests
4. Run `npm test` and `npm run build` to verify
5. Open a pull request

---

## License

MIT

---

## Contact

Dongin Kim (amiroKim) — steve99890@gmail.com
