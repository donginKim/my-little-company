# SPEX (Spec Expert)

AI 기반 기획서 리뷰 및 협업 도구. 기획서를 전문 AI 역할에 맡겨 기획, 개발, 디자인 관점에서 구조화된 피드백을 받을 수 있습니다.

[English](./README.md) | 한국어

---

## 개요

SPEX는 기획서를 입력받아 설정 가능한 역할 기반 파이프라인으로 분석합니다.

```
기획서  ->  SpecReviewer / DevChecklist / DesignAdvisor / CodeImpactAnalyzer
```

각 역할은 LLM이 수행하며, 구조화된 산출물(마크다운 리포트, JSON 체크리스트)을 생성합니다. 사용자는 매 단계마다 diff를 검토하고 파일 적용 여부를 직접 결정합니다.

---

## 주요 기능

- **역할 기반 파이프라인** - 전문 AI 역할이 기획서를 다양한 관점에서 분석
- **4가지 내장 역할** - 기획서 리뷰어, 개발 체크리스트, 디자인 어드바이저, 코드 영향도 분석기
- **역할별 LLM 지정** - YAML 설정으로 각 파이프라인 단계에 다른 모델과 프로바이더를 할당
- **프로바이더 독립적 LLM 라우팅** - OpenAI, Anthropic, Ollama, Gemini, 직접 구현한 프로바이더 모두 지원
- **실시간 스트리밍 UI** - 각 AI 역할이 출력을 생성하는 모습을 터미널에서 실시간 확인
- **CEO 개입** - 스트리밍 중 또는 역할 전환 시 `i` 키로 언제든지 지시사항 주입
- **안전한 파일 처리** - 모든 쓰기 전에 diff 미리보기, 민감 파일은 절대 수정하지 않음
- **Git 연동** - 변경사항 적용 전 자동으로 새 브랜치를 만들고 커밋
- **웹 대시보드** - 브라우저 기반 UI로 워크플로우 시각화 및 결과 검토
- **완전 로컬 지원** - Ollama 로컬 모델만으로 인터넷 없이 동작

---

## 아키텍처

```
packages/
  core/       핵심 라이브러리: 오케스트레이션, 역할, LLM 라우팅, 파일 시스템
  cli/        커맨드라인 인터페이스 (spex)
```

### 핵심 모듈

| 모듈 | 역할 |
|---|---|
| `Orchestrator` | 전체 워크플로우 파이프라인 조율 |
| `LLMRouter` | 등록된 LLM 프로바이더로 요청 라우팅 |
| `RoleEngine` | 모든 AI 역할의 기반 클래스. 프롬프트 구성과 스트리밍 처리 |
| `ContextManager` | 워크플로우 상태를 영속화하고 각 역할에 필요한 컨텍스트 조합 |
| `SourceLoader` | 코드 영향도 분석을 위한 소스 코드 로딩 |
| `FileSystemAdapter` | diff 생성, 파일 변경 적용, 민감 파일 차단 |
| `GitAdapter` | 변경 적용 전 브랜치 생성 및 커밋 |
| `EventBus` | 타입 안전 이벤트 시스템. 모든 LLM 호출과 파일 작업을 관찰 가능하게 만듦 |

### AI 역할

| 역할 | 대상 사용자 | 산출물 |
|---|---|---|
| `spec-reviewer` | 기획자 | 기획서 리뷰 리포트 + TODO 체크리스트 |
| `dev-checklist` | 개발자 | 개발 태스크 분해 및 구현 가이드 |
| `design-advisor` | 디자이너 | 디자인 가이드 (와이어프레임, 컴포넌트 스펙) |
| `code-impact-analyzer` | 개발자 | 기존 코드베이스에 대한 기획 변경 영향도 분석 |

### LLM 프로바이더 모델

라우터가 의존하는 계약은 `ILLMProvider` 인터페이스 하나뿐입니다.

```typescript
interface ILLMProvider {
  readonly name: string;
  readonly defaultModel: string;
  complete(messages: LLMMessage[], options?: LLMOptions): Promise<LLMResponse>;
  completeStream?(messages: LLMMessage[], options?: LLMOptions): AsyncGenerator<string>;
  isAvailable(): Promise<boolean>;
}
```

내장 프로바이더(`openai`, `anthropic`, `ollama`)의 SDK는 런타임에 동적으로 로드되므로 선택적 peer dependency입니다. 커스텀 프로바이더는 언제든 등록할 수 있습니다.

```typescript
router.register('my-provider', myProvider);
```

---

## 설치

**요구사항:** Node.js 18 이상

```bash
git clone https://github.com/donginKim/my-little-company.git
cd my-little-company
npm install
npm run build
npm link --workspaces
```

설치 후 `spex` 명령어를 전역에서 사용할 수 있습니다.

---

## 설정

spex는 YAML 설정 파일을 사용합니다. `spex init` 실행 시 프로젝트 루트에 편집 가능한 `spex.config.yaml`이 자동 생성됩니다. 전체 주석이 달린 템플릿은 `spex.config.example.yaml`을 참고하세요.

### 설정 파일 탐색 순서

아래 순서로 파일을 찾아 처음 발견된 것을 사용합니다.

1. `<프로젝트>/spex.config.yaml`
2. `<프로젝트>/spex.config.yml`
3. `<프로젝트>/spex.config.json`
4. `~/.spex/config.yaml`
5. `~/.spex/config.json`
6. 환경변수 자동 감지 (최종 폴백)

### YAML 전체 레퍼런스

```yaml
# spex.config.yaml

llm:
  # 파이프라인 단계에서 provider를 지정하지 않으면 이 프로바이더를 사용합니다.
  defaultProvider: anthropic

  # 이름을 붙인 프로바이더 정의.
  providers:
    anthropic:
      type: anthropic
      apiKey: ${ANTHROPIC_API_KEY}       # 환경변수 자동 보간
      defaultModel: claude-sonnet-4-6

    openai:
      type: openai
      apiKey: ${OPENAI_API_KEY}
      defaultModel: gpt-4o

    ollama:
      type: ollama
      baseUrl: http://localhost:11434
      defaultModel: llama3

# 파이프라인 설정
# 사용 가능한 역할: spec-reviewer, dev-checklist, design-advisor, code-impact-analyzer
pipeline:
  - role: spec-reviewer
    provider: anthropic
    model: claude-sonnet-4-6
    temperature: 0.7
    maxTokens: 8192

# true로 설정하면 파일을 실제로 쓰지 않습니다 (diff 미리보기만)
safeMode: false
```

### 프로바이더 타입

| 타입 | 설명 | 필요 SDK |
|---|---|---|
| `anthropic` | Anthropic Claude 모델 | `npm install @anthropic-ai/sdk` |
| `openai` | OpenAI GPT 모델 | `npm install openai` |
| `ollama` | Ollama 로컬 모델 | 없음 (HTTP only) |
| `custom` | `router.register()`로 직접 등록 | — |

### 환경변수

| 변수 | 설명 |
|---|---|
| `ANTHROPIC_API_KEY` | Anthropic API 키 |
| `OPENAI_API_KEY` | OpenAI API 키 |

YAML 파일 내 API 키는 `${VAR_NAME}` 형식으로 환경변수를 참조하므로 시크릿을 버전 관리에 포함시키지 않아도 됩니다.

### temperature 가이드

| 범위 | 권장 용도 |
|---|---|
| 0.0 – 0.3 | 정확하고 일관된 출력 |
| 0.4 – 0.7 | 균형 잡힌 출력 |
| 0.8 – 1.2 | 창의적이고 다양한 출력 |

---

## 사용법

### 프로젝트 초기화

```bash
spex init my-app
cd my-app
```

프로젝트 디렉터리, 모든 프로바이더가 미리 설정된 `spex.config.yaml`, `.spex/` 상태 디렉터리가 생성됩니다. 사용자 역할(기획자, 개발자, 디자이너)을 선택하라는 프롬프트가 나타납니다.

### API 키 설정

```bash
export ANTHROPIC_API_KEY=sk-ant-...
export OPENAI_API_KEY=sk-...
# Ollama는 키 불필요, 로컬에서 실행 중이면 됩니다
```

### 기획서 분석

설정된 파이프라인 역할을 실행하여 리뷰 리포트와 체크리스트를 생성합니다.

```bash
spex plan --file docs/spec.md
```

아이디어를 직접 전달할 수도 있습니다:

```bash
spex plan "프로젝트와 마감일별로 할 일을 관리할 수 있는 투두 앱"
```

각 AI 역할이 응답을 생성하는 동안 터미널에 실시간 스트리밍 뷰가 표시됩니다. diff를 검토한 뒤 파일 적용 여부를 확인합니다.

### 프로젝트 상태 확인

```bash
spex status
```

### 사용 가능한 LLM 프로바이더 확인

```bash
spex providers
```

### 웹 대시보드 실행

```bash
spex dashboard
```

브라우저 기반 UI로 워크플로우를 시각화하고 결과를 검토합니다. `-p <포트>`로 포트를 지정할 수 있습니다.

---

## 파이프라인 개입 (CEO 모드)

AI 역할이 실행되는 중에 언제든지 끼어들어 지시사항을 줄 수 있습니다.

### 스트리밍 중 개입

AI 역할이 응답을 스트리밍하는 도중 `i` 키를 누르면 현재 응답이 중단되고 입력 프롬프트가 나타납니다.

```
  SpecReviewer  claude-sonnet-4-6
 --------------------------------
 | 기획서를 분석하겠습니다...
        < i 키 입력 >

  CEO 개입
 --------------------------------
  > 결제 플로우의 엣지케이스에 집중해 주세요.
  > 접근성 요구사항도 확인해 주세요.
  >         < 빈 줄로 입력 완료 >
```

입력한 내용은 다음 역할의 컨텍스트에 **CEO 지시사항** 섹션으로 자동 포함됩니다.

### 역할 전환 체크포인트

각 역할이 완료되고 다음 역할이 시작되기 전에 spex가 일시 정지하고 입력을 기다립니다.

```
  SpecReviewer 완료  ->  DevChecklist 시작 전
  Enter = 계속   i = 메모 추가   q = 중단
```

| 키 | 동작 |
|---|---|
| `Enter` | 다음 역할로 그냥 진행 |
| `i` | 메모를 입력한 뒤 진행 |
| `q` | 파이프라인 전체 중단 |

CEO 메모는 `.spex/ceo-notes.json`에 저장되고, 이후 모든 역할의 컨텍스트에 자동으로 포함됩니다.

---

## CLI 명령어 참조

| 명령어 | 설명 |
|---|---|
| `spex init <project-name>` | 역할 선택과 함께 새 프로젝트 초기화 |
| `spex plan [idea]` | 기획서에 대해 설정된 파이프라인 실행 |
| `spex status` | 현재 프로젝트 상태 및 파이프라인 진행 상황 표시 |
| `spex providers` | 등록된 LLM 프로바이더 상태 확인 |
| `spex dashboard` | 웹 대시보드 서버 실행 |

### 주요 플래그

| 플래그 | 설명 |
|---|---|
| `--file <path>` | 분석할 기획서 문서 경로 지정 |
| `--apply` | 인터랙티브 확인 없이 파일 변경사항 즉시 적용 |

---

## 안전 규칙

- 파일은 diff 미리보기 없이 절대 덮어쓰지 않습니다
- 다음 패턴의 파일은 수정이 영구 차단됩니다: `.env`, `.env.*`, `*.pem`, `*.key`, `secrets.json`, `credentials.json`
- 설정에서 `safeMode: true`로 전역 읽기 전용 모드를 활성화할 수 있습니다
- 모든 적용 작업은 새 Git 브랜치를 만들고 결과를 커밋합니다

---

## 테스트

```bash
# 전체 테스트 실행
npm test

# 감시 모드
npm run test:watch

# 커버리지 리포트
npm run test:coverage
```

테스트 파일(`*.test.ts`)은 소스 파일과 같은 위치에 있으며 [Vitest](https://vitest.dev)로 실행합니다.

---

## 확장하기

### 커스텀 LLM 프로바이더 추가

```typescript
import { LLMRouter } from '@mlc/core';
import type { ILLMProvider } from '@mlc/core';

class MyProvider implements ILLMProvider {
  readonly name = 'my-provider';
  readonly defaultModel = 'my-model';

  async complete(messages, options) {
    // 직접 구현한 API 호출
  }

  async *completeStream(messages, options) {
    // 토큰 단위로 yield
  }

  async isAvailable() {
    return true;
  }
}

router.register('my-provider', new MyProvider());
```

`spex.config.yaml`에서 참조합니다.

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

### 이벤트 스트림 구독

LLM 호출, 토큰, 역할 전환, CEO 개입, 파일 저장 등 모든 동작이 타입 안전 이벤트로 발행됩니다.

```typescript
import { EventBus } from '@mlc/core';

const bus = new EventBus();

bus.subscribe((event) => {
  switch (event.type) {
    case 'llm:token':     process.stdout.write(event.token); break;
    case 'artifact:save': console.log('저장됨:', event.filePath); break;
    case 'ceo:interrupt': console.log('CEO 지시사항:', event.note); break;
    case 'role:complete': console.log(event.role, '완료'); break;
  }
});
```

`createLLMRouterFromConfig`와 `Orchestrator` 생성 시 버스를 전달해 연결합니다.

---

## 기여하기

1. 저장소를 포크합니다
2. 피처 브랜치를 만듭니다: `git checkout -b feat/your-feature`
3. 테스트와 함께 변경사항을 작성합니다
4. `npm test`와 `npm run build`로 검증합니다
5. Pull Request를 열어주세요

---

## 라이선스

MIT

---

## 연락처

김동인 (amiroKim) — steve99890@gmail.com
