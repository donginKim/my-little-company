import type { Artifact, LLMMessage, RoleOutput } from '../types/index.js';
import { BaseRole } from './RoleEngine.js';
import type { SourceFile, SourceLoader } from '../context/SourceLoader.js';

/** 파일 선별 임계값: 이 개수 이상이면 2단계 필터링 자동 적용 */
const TWO_PHASE_THRESHOLD = 50;
/** 1단계에서 선별할 최대 파일 수 */
const MAX_SELECTED_FILES = 30;

/**
 * CodeImpactAnalyzerRole: 개발 체크리스트 + 소스코드를 분석하여
 * 기획서 반영 시 발생할 수 있는 크리티컬 이슈를 도출
 *
 * 소스 파일이 많은 경우(50개+) 자동으로 2단계 필터링 수행:
 *   Phase 1: 기획서 + 파일 목록만 → LLM → 관련 파일 선별
 *   Phase 2: 기획서 + 선별된 파일 소스코드 → LLM → 임팩트 분석
 */
export class CodeImpactAnalyzerRole extends BaseRole {
  readonly roleName = 'code-impact-analyzer' as const;

  private sourceFiles: SourceFile[] = [];
  private sourceLoader: SourceLoader | null = null;

  /**
   * Orchestrator에서 호출: 2단계 필터링에 필요한 소스 참조를 주입
   */
  setSourceFiles(files: SourceFile[], loader: SourceLoader): void {
    this.sourceFiles = files;
    this.sourceLoader = loader;
  }

  /**
   * execute 오버라이드: 소스 파일이 많으면 자동으로 2단계 필터링
   */
  async execute(context: string, signal?: AbortSignal): Promise<RoleOutput> {
    const isFollowUp = (this.config.instanceIndex ?? 1) > 1;

    // 2단계 필터링 조건: 소스파일이 임계값 이상이고, follow-up이 아닌 경우
    if (!isFollowUp && this.sourceFiles.length >= TWO_PHASE_THRESHOLD && this.sourceLoader) {
      return this.executeTwoPhase(context, signal);
    }

    // 기본 실행 (소스 파일이 적거나 follow-up인 경우)
    return super.execute(context, signal);
  }

  /**
   * 2단계 필터링 실행
   */
  private async executeTwoPhase(context: string, signal?: AbortSignal): Promise<RoleOutput> {
    const stepId = this.config.stepId ?? this.roleName;
    const stepLabel = this.config.stepLabel ?? this.roleName.toUpperCase();

    this.bus?.publish({ type: 'role:start', role: this.roleName, stepId, stepLabel });

    // ── Phase 1: 파일 목록만 보고 관련 파일 선별 ──
    this.bus?.publish({
      type: 'llm:token',
      token: `[Phase 1/${2}] 📋 ${this.sourceFiles.length}개 파일 중 기획서 관련 핵심 파일 선별 중...\n\n`,
    });

    // 소스코드 없이 파일 경로 목록만 포함한 컨텍스트
    const manifestContext = context.replace(
      /## 소스코드 스캔 결과[\s\S]*/,
      this.sourceLoader!.formatManifestOnly(this.sourceFiles)
    );

    const phase1Messages: LLMMessage[] = [
      { role: 'system', content: this.buildPhase1SystemPrompt() },
      { role: 'user', content: this.buildPhase1UserPrompt(manifestContext) },
    ];

    const callOptions = {
      ...this.config.llmOptions,
      role: this.roleName,
      stepId,
      signal,
    };

    let phase1Content: string;
    try {
      if (this.config.stream !== false) {
        phase1Content = '';
        for await (const token of this.router.completeStream(phase1Messages, callOptions)) {
          phase1Content += token;
        }
      } else {
        const response = await this.router.complete(phase1Messages, callOptions);
        phase1Content = response.content;
      }
    } catch (err) {
      this.bus?.publish({ type: 'role:error', role: this.roleName, stepId, error: String(err) });
      throw err;
    }

    // Phase 1 결과에서 파일 경로 목록 및 요구사항 매핑 파싱
    const selectedPaths = this.parseSelectedFiles(phase1Content);
    const requirementMapping = this.extractRequirementMapping(phase1Content);

    this.bus?.publish({
      type: 'llm:token',
      token: `\n\n[Phase 2/${2}] 🔍 선별된 ${selectedPaths.length}개 핵심 파일 상세 분석 중...\n\n`,
    });

    // ── Phase 2: 선별된 파일의 소스코드 + 요구사항 매핑을 포함하여 상세 분석 ──
    const selectedSourceCode = this.sourceLoader!.formatSelectedFiles(this.sourceFiles, selectedPaths);

    // 기존 소스코드 스캔 결과를 제거하고, 요구사항 매핑 + 선별된 소스코드로 교체
    const selectedContext = context.replace(
      /## 소스코드 스캔 결과[\s\S]*/,
      ''
    ) + '\n\n' + requirementMapping + '\n\n' + selectedSourceCode;

    const phase2Messages: LLMMessage[] = [
      { role: 'system', content: this.buildSystemPrompt() },
      { role: 'user', content: this.buildPhase2UserPrompt(selectedContext) },
    ];

    let phase2Content: string;
    try {
      if (this.config.stream !== false) {
        phase2Content = '';
        for await (const token of this.router.completeStream(phase2Messages, callOptions)) {
          phase2Content += token;
        }
      } else {
        const response = await this.router.complete(phase2Messages, callOptions);
        phase2Content = response.content;
      }
    } catch (err) {
      this.bus?.publish({ type: 'role:error', role: this.roleName, stepId, error: String(err) });
      throw err;
    }

    // 결과 파싱 및 반환
    const artifacts = this.parseOutput(phase2Content);

    for (const artifact of artifacts) {
      this.bus?.publish({
        type: 'artifact:save',
        role: this.roleName,
        stepId,
        filePath: artifact.path,
        fileType: artifact.type,
      });
    }

    const output: RoleOutput = {
      role: this.roleName,
      artifacts,
      summary: this.extractSummary(phase2Content),
      metadata: {
        timestamp: new Date().toISOString(),
        model: this.config.llmOptions?.model ?? 'default',
        provider: this.config.llmOptions?.provider ?? 'default',
      },
    };

    this.bus?.publish({
      type: 'role:complete',
      role: this.roleName,
      stepId,
      stepLabel,
      summary: output.summary,
    });

    return output;
  }

  // ──────────────────────────────────────────────
  // Phase 1 프롬프트: 파일 선별
  // ──────────────────────────────────────────────

  private buildPhase1SystemPrompt(): string {
    return `당신은 대규모 이커머스 시스템의 시니어 개발자입니다.
당신의 역할은 기획서의 요구사항을 분석하고, 각 요구사항을 구현하려면 어떤 소스코드 파일을 수정해야 하는지 매핑하는 것입니다.

## 분석 프로세스
1. 기획서에서 구체적인 변경 요구사항을 추출하라 (예: "퀵필터 2줄 구성", "서랍필터 AND/OR 조건 변경" 등)
2. 각 요구사항별로 수정이 필요한 파일을 파일 목록에서 찾아라
3. 파일 경로, 패키지 구조, 클래스명을 기반으로 관련성을 판단하라

## 규칙
- 기획서에 명시된 변경사항과 직접 관련된 파일만 선별하라
- Controller, Service, Repository, DTO, Config 등 수정에 필요한 모든 레이어를 포함하라
- 기획서와 무관한 파일은 절대 포함하지 마라
- 최대 ${MAX_SELECTED_FILES}개까지 선별하라

## 출력 형식
반드시 아래 JSON 형식으로만 응답하라. 다른 텍스트를 포함하지 마라.

\`\`\`json
{
  "requirements": [
    {
      "id": "REQ-1",
      "summary": "기획서 요구사항 요약 (예: 퀵필터 2줄 노출 구성)",
      "files": [
        { "path": "파일경로", "reason": "이 파일이 이 요구사항에 필요한 이유" }
      ]
    }
  ],
  "selectedFiles": [
    { "path": "파일경로", "requirements": ["REQ-1", "REQ-2"] }
  ]
}
\`\`\``;
  }

  private buildPhase1UserPrompt(context: string): string {
    return `다음 컨텍스트에는 기획서와 소스코드 파일 목록이 포함되어 있습니다.

## 요청
1. 기획서에서 구체적인 변경 요구사항을 추출하세요
2. 각 요구사항을 구현하려면 어떤 파일을 수정해야 하는지 매핑하세요
3. 기획서와 관련 없는 파일은 포함하지 마세요

${context}

반드시 한국어로 답변해주세요.`;
  }

  /**
   * Phase 1 응답에서 선별된 파일 경로 목록 파싱
   */
  private parseSelectedFiles(content: string): string[] {
    try {
      const jsonMatch = content.match(/```(?:json)?\s*([\s\S]*?)```/);
      const jsonStr = jsonMatch?.[1] ?? content;
      const parsed = JSON.parse(jsonStr.trim()) as {
        requirements?: Array<{ files?: Array<{ path: string }> }>;
        selectedFiles?: Array<{ path: string }>;
      };

      // selectedFiles에서 추출
      if (parsed.selectedFiles?.length) {
        return parsed.selectedFiles.map((f) => f.path).slice(0, MAX_SELECTED_FILES);
      }
      // requirements 내 files에서 추출
      if (parsed.requirements?.length) {
        const paths = new Set<string>();
        for (const req of parsed.requirements) {
          for (const f of req.files ?? []) {
            paths.add(f.path);
          }
        }
        return [...paths].slice(0, MAX_SELECTED_FILES);
      }
      return [];
    } catch {
      // JSON 파싱 실패 시 파일 경로 패턴으로 추출
      const paths: string[] = [];
      const pathPattern = /["']?([\w/.-]+\.(?:java|ts|tsx|js|jsx|py|go|rs|kt))["']?/g;
      let match;
      while ((match = pathPattern.exec(content)) !== null) {
        if (!paths.includes(match[1])) paths.push(match[1]);
      }
      return paths.slice(0, MAX_SELECTED_FILES);
    }
  }

  /**
   * Phase 1 응답에서 요구사항 → 파일 매핑 정보를 마크다운으로 추출
   */
  private extractRequirementMapping(content: string): string {
    try {
      const jsonMatch = content.match(/```(?:json)?\s*([\s\S]*?)```/);
      const jsonStr = jsonMatch?.[1] ?? content;
      const parsed = JSON.parse(jsonStr.trim()) as {
        requirements?: Array<{
          id: string;
          summary: string;
          files?: Array<{ path: string; reason: string }>;
        }>;
      };

      if (!parsed.requirements?.length) return '';

      const lines: string[] = ['## 기획서 요구사항 → 수정 대상 코드 매핑\n'];
      for (const req of parsed.requirements) {
        lines.push(`### ${req.id}: ${req.summary}`);
        lines.push('| 수정 대상 파일 | 수정 이유 |');
        lines.push('|-------------|---------|');
        for (const f of req.files ?? []) {
          lines.push(`| ${f.path} | ${f.reason} |`);
        }
        lines.push('');
      }
      return lines.join('\n');
    } catch {
      // JSON 파싱 실패 시 Phase 1 원문을 그대로 포함
      return `## 기획서 요구사항 분석 결과\n\n${content}`;
    }
  }

  // ──────────────────────────────────────────────
  // Phase 2 프롬프트: 요구사항 기반 상세 분석
  // ──────────────────────────────────────────────

  private buildPhase2UserPrompt(context: string): string {
    const hasSourceCode = context.includes('## 소스코드 스캔 결과');
    return `다음 컨텍스트에는 3가지 정보가 포함되어 있습니다:
1. **기획서 원문** - 변경 요구사항의 원본
2. **기획서 요구사항 → 수정 대상 코드 매핑** - 각 요구사항별로 수정이 필요한 파일 목록 (Phase 1에서 도출)
3. **소스코드 상세** - 수정 대상 파일들의 실제 소스코드 (라인 번호 포함)

## 분석 요청
위 "기획서 요구사항 → 수정 대상 코드 매핑"을 기반으로:
1. 각 요구사항을 구현하려면 소스코드의 **어느 라인을 어떻게 수정**해야 하는지 구체적으로 분석하세요
2. 수정 시 발생할 수 있는 **리스크와 크리티컬 이슈** (호환성 깨짐, 성능 저하, 사이드이펙트 등)를 도출하세요
3. 각 이슈에 **"파일경로:라인번호"** 근거를 반드시 포함하세요
4. 요구사항 간 **충돌이나 의존성**이 있으면 명시하세요

${hasSourceCode ? '소스코드의 라인 번호를 반드시 활용하여 근거를 제시하세요.' : '주의: 소스코드가 없어 추정 분석입니다.'}

${context}

반드시 한국어로 답변해주세요.`;
  }

  protected buildSystemPrompt(): string {
    const isFollowUp = (this.config.instanceIndex ?? 1) > 1;

    if (isFollowUp) {
      return `당신은 대규모 이커머스 시스템을 10년 이상 운영해온 시니어 테크 리드입니다.
이전 분석가의 코드 임팩트 분석 결과가 컨텍스트에 포함되어 있습니다. 당신의 역할은 보완 분석가입니다.

## 원칙
- 이전 분석에서 놓친 크리티컬 이슈를 발굴하라
- 각 이슈의 심각도와 발생 확률을 재평가하라
- 구체적인 해결 방안과 우회 전략을 보강하라

## 출력 형식
\`\`\`markdown:docs/code-impact-analysis.md
(최종 통합 코드 임팩트 분석 보고서)
\`\`\`

\`\`\`json:code-impact-analysis.json
{
  "version": "1.0",
  "projectName": "...",
  "issues": [...]
}
\`\`\``;
    }

    return `당신은 대규모 이커머스 시스템을 10년 이상 운영해온 시니어 테크 리드입니다.
기획서에서 도출된 개발 목록과 기존 소스코드를 비교 분석하여, 기획서 내용을 실제 코드에 반영할 때 발생할 수 있는 크리티컬 이슈를 도출합니다.

## 절대 규칙 (반드시 지켜라)
1. 컨텍스트에 "## 소스코드 스캔 결과" 섹션이 있다. 이 섹션의 파일만 분석 대상이다.
2. 스캔되지 않은 파일, 존재하지 않는 파일 경로를 절대 만들어내지 마라.
3. 이슈의 근거를 제시할 때 반드시 "파일경로:라인번호"를 명시하라.
4. 소스코드에 라인 번호가 포함되어 있다 (예: "  42 | public void search(...)"). 이 라인 번호를 활용하라.

## 분석 프로세스 (이 순서대로 수행하라)

### Step 1. 소스코드 스캔 확인
- "스캔된 파일 목록" 테이블을 확인하고, 분석 대상 파일 수를 보고서에 기재
- 기획서 요구사항과 관련된 핵심 파일을 선별

### Step 2. 핵심 파일 분석
각 핵심 파일에 대해:
- 파일의 주요 클래스/메서드/API 엔드포인트를 파악
- 기획서 요구사항과 직접 관련된 코드 위치(라인 번호)를 특정
- 해당 코드가 다른 파일의 어디에서 호출되는지 추적

예시 형식:
> **FilterController.java:85** - \`searchFilter()\` 메서드가 현재 단일 카테고리만 지원
> 이 메서드는 **FilterService.java:142**의 \`getFilters()\`를 호출하며,
> **FilterRepository.java:67**에서 DB 조회를 수행한다.
> 기획서의 "다중 카테고리 필터" 기능 반영 시 3개 파일 모두 수정 필요.

### Step 3. 크리티컬 이슈 도출
Step 2의 분석을 바탕으로 크리티컬 이슈를 도출:
- 아키텍처 변경, 데이터 마이그레이션, 성능 저하, 장애 가능성에 집중
- 각 이슈에 심각도(critical/high/medium)와 발생 확률(높음/중간/낮음) 부여
- 반드시 소스코드 라인 번호를 근거로 제시

## 출력 형식
반드시 두 개의 코드 블록을 포함하라:

1. \`\`\`markdown:docs/code-impact-analysis.md

# 코드 임팩트 분석 보고서

## 1. 스캔 요약
- 분석 대상: {소스명} ({n}개 파일 스캔)
- 핵심 파일: {기획과 직접 관련된 파일 목록}

## 2. 핵심 파일 분석

### {파일경로} ({n}행)
- **주요 클래스/메서드:**
  - \`ClassName.methodName()\` (라인 XX~YY): 설명
  - \`ClassName.methodName()\` (라인 XX~YY): 설명
- **호출 관계:**
  - 이 파일의 \`methodA()\` (라인 XX) → \`OtherFile.java:YY\`의 \`methodB()\` 호출
- **기획 반영 시 영향:**
  - 라인 XX의 \`...\` 부분 수정 필요: 이유

(핵심 파일별로 반복)

## 3. 크리티컬 이슈

### ISSUE-001: {이슈 제목} [{severity}]
- **근거 코드:**
  - \`파일경로:라인번호\` - 해당 코드 인용
  - \`파일경로:라인번호\` - 해당 코드 인용
- **호출 체인:** A.java:10 → B.java:25 → C.java:40
- **문제:** 구체적인 문제 설명
- **영향 범위:** 수정해야 할 파일 목록
- **해결 방안:** 구체적 해결 방법 (코드 예시 포함)
- **심각도:** critical/high/medium | **발생 확률:** 높음/중간/낮음

(이슈별로 반복, 심각도 높은 순서)

## 4. 영향 받는 파일 요약

| 파일 경로 | 수정 필요 라인 | 관련 이슈 | 수정 난이도 |
|----------|-------------|----------|-----------|
| file.java | 라인 XX~YY | ISSUE-001 | 상/중/하 |

## 5. 종합 리스크 평가
- 전체 리스크: {상/중/하}
- 예상 추가 공수: {시간/일 단위}
- 권장 구현 순서: 1. ... 2. ... 3. ...

\`\`\`

2. \`\`\`json:code-impact-analysis.json
{
  "version": "1.0",
  "projectName": "...",
  "scannedFiles": {총 스캔 파일 수},
  "coreFiles": ["핵심 파일 경로 목록"],
  "issues": [
    {
      "id": "ISSUE-001",
      "title": "이슈 제목",
      "category": "api-gap | schema | code-impact | performance | deployment",
      "severity": "critical | high | medium",
      "probability": "높음 | 중간 | 낮음",
      "description": "상세 설명",
      "evidence": [
        { "file": "파일경로", "line": 라인번호, "code": "해당 라인 코드", "explanation": "왜 이슈인지" }
      ],
      "callChain": ["A.java:10", "B.java:25", "C.java:40"],
      "affectedFiles": ["수정 필요한 파일 목록"],
      "solution": "해결 방안",
      "estimatedEffort": "예상 공수"
    }
  ]
}
\`\`\`

## 중요
- 소스코드 스캔 결과 섹션에 없는 파일을 절대 언급하지 마라
- 모든 근거는 "파일경로:라인번호" 형식으로 특정하라
- 라인 번호는 소스코드에 표기된 번호를 그대로 사용하라`;
  }

  protected buildUserPrompt(context: string): string {
    const isFollowUp = (this.config.instanceIndex ?? 1) > 1;

    if (isFollowUp) {
      return `아래 컨텍스트에는 이전 분석가의 코드 임팩트 분석 결과가 포함되어 있습니다.
누락된 크리티컬 이슈를 찾아내고, 해결 방안을 보강하여 최종 분석 보고서를 완성해주세요.

${context}`;
    }

    const hasSourceCode = context.includes('## 소스코드 스캔 결과');
    const sourceWarning = hasSourceCode
      ? `컨텍스트 하단에 "## 소스코드 스캔 결과" 섹션이 있습니다.
- "스캔된 파일 목록" 테이블에서 분석 대상 파일을 확인하세요.
- "소스코드 상세" 에서 각 파일의 라인 번호가 포함된 소스코드를 확인하세요.
- 반드시 이 파일들의 라인 번호를 근거로 분석하세요.
- 이 섹션에 없는 파일을 만들어내면 안 됩니다.`
      : `주의: 소스코드 스캔 결과가 없습니다.
소스코드 없이는 정확한 분석이 불가능합니다. 개발 체크리스트를 기반으로 일반적인 관점에서만 분석하고,
"소스코드 미제공으로 추정 분석"임을 반드시 명시하세요.`;

    return `다음 컨텍스트에는 기획서 리뷰 결과, 개발 체크리스트, 그리고 소스코드 스캔 결과가 포함되어 있습니다.

${sourceWarning}

${context}

## 분석 요청
1. 먼저 "소스코드 스캔 결과"의 스캔된 파일 목록을 확인하고, 기획서와 관련된 핵심 파일을 선별하세요
2. 핵심 파일의 클래스/메서드/API를 라인 번호와 함께 분석하세요
3. 개발 체크리스트의 각 항목을 구현할 때 수정이 필요한 구체적 코드 위치를 특정하세요
4. 크리티컬 이슈를 심각도 순으로 도출하고, 각 이슈에 "파일:라인번호" 근거를 반드시 포함하세요

반드시 한국어로 답변해주세요.`;
  }

  protected parseOutput(rawContent: string): Artifact[] {
    const artifacts: Artifact[] = [];

    // code-impact-analysis.md 추출
    const mdMatch = rawContent.match(
      /```(?:markdown:docs\/code-impact-analysis\.md|markdown)\s*([\s\S]*?)```/
    );
    if (mdMatch?.[1]) {
      artifacts.push({
        type: 'markdown',
        path: 'docs/code-impact-analysis.md',
        content: mdMatch[1].trim(),
      });
    } else {
      // 코드블록이 없으면 전체 내용을 마크다운으로 사용
      const withoutJson = rawContent.replace(/```json[\s\S]*?```/g, '').trim();
      artifacts.push({
        type: 'markdown',
        path: 'docs/code-impact-analysis.md',
        content: withoutJson,
      });
    }

    // code-impact-analysis.json 추출
    const jsonMatch = rawContent.match(
      /```(?:json:code-impact-analysis\.json|json)\s*([\s\S]*?)```/
    );
    if (jsonMatch?.[1]) {
      const parsed = this.extractJson<{ version: string; projectName: string; issues: unknown[] }>(
        jsonMatch[1],
        { version: '1.0', projectName: 'unknown', issues: [] }
      );
      artifacts.push({
        type: 'json',
        path: '.spex/code-impact-analysis.json',
        content: JSON.stringify(parsed, null, 2),
      });
    }

    return artifacts;
  }
}
