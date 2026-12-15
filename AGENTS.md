# AGENTS.md — Skill Master

跨 Agent（Claude Code / Codex / Antigravity / Gemini CLI）的技能管家。
纯 Node.js 22+ TypeScript，零运行时外部依赖（原生 `node:sqlite` / `fetch` / `http`），
零常驻后台进程。

## 开发命令

在仓库根执行：

- `pnpm install`
- `pnpm typecheck` — `tsc --noEmit`
- `pnpm test` — `vitest run`
- `pnpm build` — `tsc` + 复制 Web 资源到 `dist/`
- `pnpm dev` — `tsx src/cli/index.ts`
- 单个测试：`pnpm vitest run tests/<file>.test.ts`

## 仓库结构

- `src/cli/`：CLI 入口与命令分发
- `src/core/`：业务逻辑（scanner、installer、updater、stash、snapshots、doctor、telemetry、discovery、diff-preview 等）
- `src/server/`：本地 Web 工作台 API
- `src/types.ts`：共享类型
- `tests/`：vitest 测试
- `docs/assets/`：README 与界面静态资源
- `scripts/copy-web-assets.mjs`：构建时复制静态资源

## 编码约定

- TypeScript `strict`，`module`/`moduleResolution` 为 `NodeNext`
- 不引入运行时 npm 依赖；优先 Node 标准库
- 保持纯函数/模块边界清晰，测试与 `src/core` 行为对应
- 不删除或绕过现有测试来让改动通过

## 安全与边界

- 不修改用户真实技能目录来做测试；测试使用临时目录/夹具
- 不提交 `node_modules/`、`dist/`、日志或本地快照
- 涉及删除/覆盖用户技能、快照、暂存柜的操作必须有明确回滚路径
- 仅在用户明确要求时提交/推送
