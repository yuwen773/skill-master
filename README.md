<p align="center">
  <img src="docs/assets/readme-banner.svg" alt="Skill Master — Cross-Agent Skill Workbench" width="100%" />
</p>

# Skill Master

跨 Agent（Claude Code / Codex / Antigravity / Gemini CLI）的 **AI 技能管家**：统一管理各工具目录中的技能发现、启停（暂存）、升级与回滚、健康体检和调用统计，并提供本地 Web 工作台与全功能 CLI。

- **零运行时外部依赖**：纯 Node.js 22+ TypeScript，仅使用原生 `node:sqlite` / `fetch` / `http`
- **零常驻后台进程**：随开随用，关闭即退出；Web 工作台仅监听 `127.0.0.1`
- **不强抢文件所有权**：尊重 `npx skills`、skills-manager、个人自建 Git 仓与外部软件自带目录
- **安全更新先行**：升级前 Diff 预览与增量风险门禁、逐副本快照、本地私有配置保留、本地修改哈希守卫

## 快速开始

需要 Node.js 22+ 与 pnpm。先克隆仓库并安装/构建：

```bash
git clone https://github.com/yuwen773/skill-master.git
cd skill-master
pnpm install
pnpm build
npm link
```

Windows PowerShell 下同样适用（`git clone`、`pnpm`、`npm link` 命令一致，无需改路径）。

链接完成后，可在**任意终端目录**直接使用正式命令 **`skill-master`** 或短别名 **`sm`**：

```powershell
sm ui        # 启动本地 Web 工作台（自动打开浏览器，Ctrl+C 退出）
sm doctor    # 运行时健康体检
sm check     # 检查上游更新（Release 优先，无 Release 自动回退 main）
```

也可以直接双击项目根目录的 `Skill-Master.cmd` 启动本地工作台。

## 功能一览

| 能力 | 说明 |
|---|---|
| Web 工作台 | 按 Agent 空间/套件浏览技能，启停开关、详情检查器、调用热力图、更新列表、体检与快照历史；6 套主题（含深色），键盘与移动端可用 |
| 技能发现 | 自动扫描本机各 AI 工具的技能目录并识别供应商（目录 + PATH + 自定义配置） |
| 暂存柜（Stash） | 像 `git stash` 一样停用技能但不删文件；Junction 只摘链接、不动目标，恢复时精确还原 |
| 来源查找与关联 | 多源（skills.sh / SkillHub / 本地线索 / GitHub）查找上游仓库，确认后才绑定（纯只读查找） |
| 安全升级 | 先看文件级 Diff 与增量风险，再逐副本快照后真同步（含删除上游已移除文件），保留本地私有配置 |
| 快照回滚 | 每次升级前自动快照；回滚先出恢复/删除计划，确认后执行，并自动再拍一份保护快照 |
| Doctor 体检 | 跨宿主兼容、格式与运行时缺陷诊断；安全问题（BOM、文件名大小写）可一键修复（先快照） |
| 调用统计 | 纯本地扫描近 30 天会话日志生成热力图，零上传，增量缓存 |
| 精准安装 | 默认只读预检（重叠预警 + 风险扫描 + 说明书预览），确认后以“单源 + Junction”分发到所选工具 |

## Agent Skill（可选）

仓库自带一个跨 Agent 的 Skill：`skills/skill-master/`（`SKILL.md` + `references/commands.md`）。安装后，Claude Code、Codex、Antigravity、Gemini CLI 等可以按你的自然语言请求，通过 `sm` CLI 安全地完成技能体检、查更新、看 Diff、升级、暂存/恢复、回滚、调用统计与安装。

- 内置安全协议：任何写操作先预览（`--dry-run` / `sm diff` / preflight），经你明确确认后才执行；不会自行追加 `--yes` / `--force` / `--overwrite`，也不会未经逐个 Diff 确认就跑 `update --all --yes`。
- 首次运行会自检 `sm --version`；若尚未安装，会先征得你同意再引导完成克隆、构建与 `npm link`。

安装方式（任选其一）：

- 把 `skills/skill-master/` 复制到目标 Agent 的技能目录（例如 Claude Code 的 `~/.claude/skills/skill-master`）。
- 使用 Skills CLI：`npx skills add yuwen773/skill-master`。

行为验证场景见 `tests/skill/safety-scenarios.md`。


## 命令行

主要命令一览（细节以 `sm --help` 为准，子命令加 `--help` 查看）：

```powershell
# 发现与列表
sm agents [--all] [--json]                 # 自动发现本机已安装的 Agent 供应商
sm list [--status active|stashed|all] [--agent <id>] [--json]
sm discover [name...] [-i] [--json]        # 查找未关联技能的上游源（默认只读）
sm bind <name> <owner/repo> [--subpath dir] [--branch]
sm unbind <name>                           # 移除手动关联
sm channel <name> <stable|main>            # 切换追踪轨道：正式版 / main 主干

# 暂存 / 恢复（不删文件）
sm stash <name...> [--agent claude,agents] [--dry-run]
sm unstash <name...> [--agent claude,agents] [--dry-run]

# 检查更新与安全升级
sm check [name...] [--json]                # 检查上游更新
sm diff <name> [--json]                    # 只读 Diff 预览 + 增量风险高亮
sm update <name>                           # 升级单个技能（高风险需 --yes 确认）
sm update <owner/repo>                     # 升级整套（按仓库来源展开）
sm update --all                            # 批量升级；无 --yes 时仅预演不写入
sm update <name> --force                   # 覆盖本地修改（仍会先快照）
sm update <name> --dry-run                 # 只报告将写入/删除的文件数

# 快照与回滚
sm snapshots [skill] [--json]              # 查看快照（含副本编号）
sm rollback <snapshot-id> [--dry-run]      # 先看恢复/删除计划，确认后回滚
sm rollback <snapshot-id> --yes            # 非交互确认后回滚（只恢复该副本）

# 体检与统计
sm doctor [--json]                         # 体检报告
sm doctor --fix                            # 预览可自动修复项（BOM / 文件名大小写）
sm doctor --fix --yes                      # 应用修复（先逐目录快照，修复后刷新基线哈希）
sm telemetry [--days 30] [--json]          # 本地调用统计

# 安装
sm install <owner/repo|url> [--name <skill>] [--subpath <dir>] [--agent <id,id>] [--json]
                                            # 默认只预检；加 --yes 才写入
```

### 安全更新流程

```powershell
sm check                 # 先看谁有新版
sm diff web-access       # 再看改了什么、风险等级如何
sm update web-access     # 低风险直接升级；HIGH 风险/新增脚本会先拦下，确认后加 --yes
sm update --all --yes    # 批量升级（带 --yes 即视为已确认含风险项；建议先 sm diff 逐个核对）
```

升级语义要点：

- **真同步**：上游已删除的文件会同步删除（本地私有配置如 `config/servers.json`、`.env*` 豁免保留）。
- **风险门禁**：增量新增中的 HIGH 风险（远程脚本管道执行、凭据路径引用、混淆载荷等）或新增生产脚本，在 CLI 需 `sm diff` 后加 `--yes`、在 Web 需 Diff 弹窗内勾选确认；未确认绝不写入。
- **本地修改守卫**：检测到本地改动时默认阻断覆盖，加 `--force` 且同样先快照。
- **多副本**：安装为单源 + Junction 时各工具实际指向同一物理目录；多物理副本时每个副本独立快照、独立回滚（回滚一份仅恢复该副本，计划中会标明范围）。

### Doctor 修复

`sm doctor --fix` 默认仅预览可自动修复项；`--fix --yes` 才写入，且每个受影响目录先拍 `pre-doctor-fix` 快照、修复后重算基线哈希，不影响后续正常升级。Web 工作台的一键修复同样需要确认弹窗。

### 退出码与 JSON

CLI 面向脚本/自动化时遵循固定契约：

| 退出码 | 含义 |
|---|---|
| `0` | 成功 |
| `1` | 操作失败（目标不存在、被风险门禁拦下、检查出错、Doctor 检出 HIGH 缺陷等） |
| `2` | 参数/用法错误（未知参数、缺值、取值非法等） |

支持 `--json` 的命令会只向 stdout 输出结构化 JSON（错误也带结构化字段），人读日志走 stderr，可安全重定向。`sm check --json` 输出为 `{ "results": [...], "unknown": [...] }`。

## 数据目录

所有状态都保存在用户目录下的 `.skill-master/`，不写入技能目录本身：

- `registry.json`：手动关联的 GitHub 来源与追踪轨道
- `stash/` + `stash-manifest.json`：暂存柜
- `snapshots/`：升级/回滚/Doctor 修复前的快照（可通过 `sm snapshots` 查看）
- `telemetry-cache.json`：调用统计增量缓存
- `config.json`：自定义 Agent 配置（可选）

注意：产品刻意不提供“永久删除技能”入口——停用一律走暂存（可逆恢复）。快照与暂存柜需要清理时，请到上述目录手动处理。

## 开发

仓库根目录执行：

```powershell
pnpm install
pnpm typecheck   # tsc --noEmit
pnpm test        # vitest run（全部测试）
pnpm build       # tsc + 复制 Web 静态资源到 dist/
pnpm dev         # tsx 直跑 CLI（无需先 build）
```

跑单个测试文件：`pnpm vitest run tests/<file>.test.ts`。

项目结构：

```
src/cli/       CLI 入口与命令分发
src/core/      业务逻辑（扫描、安装、更新、暂存、快照、体检、遥测、发现、Diff 等）
src/server/    本地 Web 工作台 API 与静态页面（src/server/web/）
src/types.ts   共享类型
tests/         Vitest 测试（均使用临时目录，不触碰真实技能目录）
scripts/       构建辅助脚本
docs/assets/   README 与品牌静态资源
```

编码约定：TypeScript `strict` + `NodeNext`，不引入运行时 npm 依赖，优先 Node 标准库。更多开发与安全约定见 [AGENTS.md](AGENTS.md)。

## 平台支持

| 平台 | 状态 |
|---|---|
| Windows | 主要开发与回归平台：安装分发使用目录 Junction，暂存/恢复对链接只摘链不删目标 |
| macOS / Linux | 目录分发改用普通符号链接（Node 在 POSIX 上忽略 `junction` 类型标记）；路径比较仅在 Windows 做大小写不敏感处理；`sm ui` 的自动打开浏览器仅 Windows，其他平台会打印 URL 需手动打开 |

CI（GitHub Actions）在 Windows、Ubuntu、macOS 三个平台上运行类型检查、测试与构建。但请注意：三平台 CI 覆盖自动化测试，不等于已在真实 Mac/Linux 桌面环境做过完整手工回归；跨平台问题欢迎带系统版本与 `sm doctor` 输出反馈。

## 许可证

[MIT](LICENSE)。
