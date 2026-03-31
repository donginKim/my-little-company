import fs from 'fs/promises';
import path from 'path';
import inquirer from 'inquirer';
import { Orchestrator, EventBus, createLLMRouterFromConfig, UserRoleLabel } from '@mlc/core';
import type { UserRole } from '@mlc/core';
import { printBanner, printSuccess, printError } from '../utils/display.js';
import { loadConfig, writeDefaultConfig } from '../utils/config.js';

export async function commandInit(projectName: string, options: { idea?: string; role?: string }): Promise<void> {
  printBanner();

  const projectPath = path.resolve(process.cwd(), projectName);

  try {
    await fs.mkdir(projectPath, { recursive: true });
    await fs.mkdir(path.join(projectPath, 'docs'), { recursive: true });
    await fs.mkdir(path.join(projectPath, '.spex'), { recursive: true });
  } catch (err) {
    printError(`디렉터리 생성 실패: ${err}`);
    process.exit(1);
  }

  // 사용자 역할 결정
  let userRole: UserRole;
  if (options.role && ['planner', 'developer', 'designer'].includes(options.role)) {
    userRole = options.role as UserRole;
  } else {
    const { selectedRole } = await inquirer.prompt([{
      type: 'list',
      name: 'selectedRole',
      message: '당신의 역할을 선택하세요:',
      choices: [
        { name: `${UserRoleLabel.planner} (기획서 검토 및 TODO/체크리스트 생성)`, value: 'planner' },
        { name: `${UserRoleLabel.developer} (기획서 기반 개발 체크리스트)`, value: 'developer' },
        { name: `${UserRoleLabel.designer} (디자인/템플릿 조언)`, value: 'designer' },
      ],
    }]);
    userRole = selectedRole;
  }

  await writeDefaultConfig(projectPath, userRole);

  const config = await loadConfig(projectPath);
  const bus = new EventBus();
  const router = createLLMRouterFromConfig(config.llm, bus);
  const orchestrator = new Orchestrator(router, { projectPath }, bus);

  await orchestrator.initProject(projectName, options.idea ?? '', userRole);

  await fs.writeFile(
    path.join(projectPath, 'README.md'),
    `# ${projectName}\n\n> ${options.idea || 'SPEX로 관리하는 프로젝트'}\n\n## 시작하기\n\n\`\`\`bash\ncd ${projectName}\nspex plan --file <기획서 경로>\n\`\`\`\n`,
    'utf-8'
  );

  printSuccess(`프로젝트 생성 완료: ${projectPath}`);
  printSuccess(`사용자 역할: ${UserRoleLabel[userRole]}`);
  printSuccess(`설정 파일: ${path.join(projectPath, 'spex.config.yaml')}`);
  console.log(`\n다음 단계:\n  cd ${projectName}\n  spex plan --file <기획서.md>`);
}
