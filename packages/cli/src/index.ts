#!/usr/bin/env node
import { Command } from 'commander';
import { commandInit } from './commands/init.js';
import { commandPlan } from './commands/plan.js';
import { commandDashboard } from './commands/dashboard.js';
import { printError } from './utils/display.js';

const program = new Command();

program
  .name('spex')
  .description('SPEX - 11번가 기획서 기반 AI 협업 도구 (Spec Expert)')
  .version('0.2.0');

// ── spex init <project-name> ──
program
  .command('init <project-name>')
  .description('새 프로젝트를 초기화합니다 (사용자 역할 선택)')
  .option('-i, --idea <idea>', '프로젝트 설명')
  .option('-r, --role <role>', '사용자 역할 (planner/developer/designer)')
  .action(async (projectName: string, options) => {
    await commandInit(projectName, options).catch(handleError);
  });

// ── spex plan --file <spec> ──
program
  .command('plan [idea]')
  .description('기획서를 분석합니다 (역할에 따라 검토/조언 제공)')
  .option('--apply', '확인 없이 바로 적용')
  .option('--file <path>', '기획서 파일 경로 (콤마로 여러 파일 지정)')
  .action(async (idea: string, options) => {
    await commandPlan(idea ?? '', options).catch(handleError);
  });

// ── spex status ──
program
  .command('status')
  .description('현재 프로젝트 상태를 표시합니다')
  .action(async () => {
    const { createLLMRouterFromConfig, Orchestrator, UserRoleLabel } = await import('@mlc/core');
    const { loadConfig, resolvePipeline, getPipelineForRole } = await import('./utils/config.js');
    const { printInfo, printStep, printError: pe, printSuccess: ps, printWarning: pw } = await import('./utils/display.js');
    const { printTodoList } = await import('./utils/display.js');

    const projectPath = process.cwd();
    const config = await loadConfig(projectPath);

    const router = createLLMRouterFromConfig(config.llm);
    const orchestrator = new Orchestrator(router, { projectPath });

    const state = await orchestrator.getState();
    if (!state) {
      pe('초기화된 프로젝트가 없습니다. spex init <project-name>을 실행하세요.');
      return;
    }

    const userRole = state.userRole ?? 'planner';
    const pipelineSteps = config.pipeline ?? getPipelineForRole(userRole);
    const pipeline = resolvePipeline(pipelineSteps);

    printStep('STATUS', state.projectName);
    printInfo(`사용자 역할: ${UserRoleLabel[userRole]}`);
    printInfo(`설명: ${state.idea || '(없음)'}`);
    printInfo(`완료된 스텝: ${state.completedStepIds.join(' → ') || '없음'}`);

    console.log('\n파이프라인:');
    const completedSet = new Set(state.completedStepIds);
    for (let i = 0; i < pipeline.length; i++) {
      const step = pipeline[i];
      const done = completedSet.has(step.id);
      console.log(`  ${i + 1}. [${done ? '✓' : ' '}] ${step.id}  (${step.role}${step.provider ? ` · ${step.provider}` : ''})`);
    }

    const todoItems = await orchestrator.getTodoItems();
    if (todoItems.length > 0) {
      printTodoList(todoItems);
    }
  });

// ── spex providers ──
program
  .command('providers')
  .description('사용 가능한 LLM 프로바이더를 표시합니다')
  .action(async () => {
    const { createLLMRouterFromConfig } = await import('@mlc/core');
    const { loadConfig } = await import('./utils/config.js');
    const { printInfo, printSuccess, printWarning } = await import('./utils/display.js');

    const config = await loadConfig();
    const router = createLLMRouterFromConfig(config.llm);

    const registered = router.listRegistered();
    const available = await router.listAvailable();

    console.log('\n등록된 프로바이더:');
    for (const name of registered) {
      if (available.includes(name)) {
        printSuccess(`${name} (사용 가능)`);
      } else {
        printWarning(`${name} (사용 불가 - API 키 또는 서버 확인 필요)`);
      }
    }

    printInfo(`\n기본 프로바이더: ${config.llm.defaultProvider}`);
  });

// ── spex dashboard ──
program
  .command('dashboard')
  .description('웹 대시보드를 시작합니다')
  .option('-p, --port <number>', '포트 번호 (기본값: 3000)', '3000')
  .option('--no-open', '브라우저 자동 실행 안 함')
  .action(async (options) => {
    await commandDashboard(options).catch(handleError);
  });

program.parse(process.argv);

function handleError(err: unknown): void {
  printError(String(err));
  process.exit(1);
}
