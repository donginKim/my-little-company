import { describe, it, expect, vi } from 'vitest';
import { SpecReviewerRole } from './SpecReviewerRole.js';
import { DevChecklistRole } from './DevChecklistRole.js';
import { DesignAdvisorRole } from './DesignAdvisorRole.js';
import { LLMRouter } from '../llm/LLMRouter.js';
import type { ILLMProvider } from '../types/index.js';

function makeRouter(responseText: string): LLMRouter {
  const provider: ILLMProvider = {
    name: 'mock',
    defaultModel: 'mock-model',
    complete: vi.fn().mockResolvedValue({
      content: responseText,
      model: 'mock-model',
      usage: { promptTokens: 10, completionTokens: 20, totalTokens: 30 },
    }),
    async *completeStream() { yield responseText; },
    isAvailable: vi.fn().mockResolvedValue(true),
  };
  const router = new LLMRouter({ defaultProvider: 'mock', providers: {} });
  router.register('mock', provider);
  return router;
}

// ──────────────────────────────────────────────
// SpecReviewerRole
// ──────────────────────────────────────────────

describe('SpecReviewerRole', () => {
  const REVIEW_RESPONSE = `
기획서 검토 결과입니다.

\`\`\`markdown:docs/spec-review.md
# 기획서 검토 보고서

## 검토 결과
기획서의 완성도가 높습니다.

## 보완 필요 사항
- 예외 케이스 추가 필요
\`\`\`

\`\`\`json:todo-checklist.json
{
  "version": "1.0",
  "projectName": "test-app",
  "items": [
    {
      "id": "todo-001",
      "title": "로그인 화면 구현",
      "description": "기획서 기반 로그인 UI 구현",
      "part": "프론트엔드",
      "priority": "high",
      "status": "pending"
    }
  ]
}
\`\`\`
  `.trim();

  it('spec-review.md와 todo-checklist.json 아티팩트를 생성한다', async () => {
    const role = new SpecReviewerRole(makeRouter(REVIEW_RESPONSE), { stream: false });
    const output = await role.execute('기획서 내용');

    const paths = output.artifacts.map((a) => a.path);
    expect(paths).toContain('docs/spec-review.md');
    expect(paths).toContain('.spex/todo-checklist.json');
  });

  it('todo-checklist.json은 유효한 JSON이다', async () => {
    const role = new SpecReviewerRole(makeRouter(REVIEW_RESPONSE), { stream: false });
    const output = await role.execute('기획서 내용');

    const todoArtifact = output.artifacts.find((a) => a.path === '.spex/todo-checklist.json');
    expect(todoArtifact).toBeDefined();

    const parsed = JSON.parse(todoArtifact!.content);
    expect(parsed.items).toBeInstanceOf(Array);
    expect(parsed.items[0].id).toBe('todo-001');
    expect(parsed.items[0].part).toBe('프론트엔드');
  });

  it('roleName은 spec-reviewer이다', async () => {
    const role = new SpecReviewerRole(makeRouter('테스트'), { stream: false });
    const output = await role.execute('테스트');
    expect(output.role).toBe('spec-reviewer');
  });
});

// ──────────────────────────────────────────────
// DevChecklistRole
// ──────────────────────────────────────────────

describe('DevChecklistRole', () => {
  const CHECKLIST_RESPONSE = `
\`\`\`markdown:docs/dev-checklist.md
# 개발 체크리스트

## 프론트엔드 개발 항목
- 상품 목록 페이지 개발
- 상품 상세 페이지 개발

## 백엔드 개발 항목
- 상품 조회 API 개발
\`\`\`

\`\`\`json:dev-checklist.json
{
  "version": "1.0",
  "projectName": "test",
  "items": [
    { "id": "dev-001", "title": "상품 목록 페이지", "description": "구현", "part": "프론트엔드", "priority": "high", "status": "pending" }
  ]
}
\`\`\`
  `.trim();

  it('dev-checklist.md와 dev-checklist.json 아티팩트를 생성한다', async () => {
    const role = new DevChecklistRole(makeRouter(CHECKLIST_RESPONSE), { stream: false });
    const output = await role.execute('기획서 내용');

    const paths = output.artifacts.map((a) => a.path);
    expect(paths).toContain('docs/dev-checklist.md');
    expect(paths).toContain('.spex/dev-checklist.json');
  });

  it('마크다운 블록이 없으면 전체 응답을 저장한다', async () => {
    const raw = '# 개발 체크리스트\n상품 목록 페이지 구현';
    const role = new DevChecklistRole(makeRouter(raw), { stream: false });
    const output = await role.execute('기획서');
    expect(output.artifacts[0].content).toContain('# 개발 체크리스트');
  });
});

// ──────────────────────────────────────────────
// DesignAdvisorRole
// ──────────────────────────────────────────────

describe('DesignAdvisorRole', () => {
  const DESIGN_RESPONSE = `
\`\`\`markdown:docs/design-advice.md
# 디자인 조언 보고서

## 디자인 방향성
미니멀한 디자인을 추천합니다.

## 참고 레퍼런스
- Material Design
\`\`\`
  `.trim();

  it('design-advice.md 아티팩트를 생성한다', async () => {
    const role = new DesignAdvisorRole(makeRouter(DESIGN_RESPONSE), { stream: false });
    const output = await role.execute('기획서 내용');

    expect(output.artifacts).toHaveLength(1);
    expect(output.artifacts[0].path).toBe('docs/design-advice.md');
    expect(output.artifacts[0].content).toContain('디자인 조언 보고서');
  });

  it('마크다운 블록이 없으면 전체 응답을 저장한다', async () => {
    const raw = '# 디자인\n심플한 UI를 추천합니다';
    const role = new DesignAdvisorRole(makeRouter(raw), { stream: false });
    const output = await role.execute('기획서');
    expect(output.artifacts[0].content).toContain('# 디자인');
  });
});
