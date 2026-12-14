<p align="center">
  <img src="docs/assets/readme-banner.svg" alt="Skill Master — Cross-Agent Skill Workbench" width="100%" />
</p>

# Skill Master

跨 Agent（Claude Code / Codex / Antigravity / Gemini CLI）的 **AI 技能管家**：Arc 柔和微光本地工作台、暂存柜（Stash）、多源智能查找关联、升级前文件级 Diff 与增量风险门禁、快照回滚、Doctor v2 跨宿主兼容体检、30 天本地调用热力图与精准预检安装。

- **零运行时外部依赖**（纯 Node.js 22+ TypeScript，原生 `node:sqlite` + `fetch` + `http`）
- **零常驻后台进程**：随开随用，关闭即退出
- **不强抢文件所有权**：尊重 `npx skills`、`skills-manager`、个人自建 Git 仓与外部软件自带目录

## 安装与全局命令

```powershell
cd D:\Dev\active\skill-master
pnpm install
pnpm build
npm link
```

链接完成后，可在**任意终端目录**直接使用正式命令 **`skill-master`** 或短别名 **`sm`**：

```powershell
# 启动桌面级本地 Web 工作台（自动打开浏览器）
skill-master ui
# 或更短：
sm ui

# 运行时健康体检
sm doctor

# 全渠道检查上游更新（默认 Release 稳定版优先，无 Release 自动回退 main）
sm check

# 多源智能查找未关联技能的 GitHub 上游源（默认纯只读，不修改配置；加 -i 进入逐项确认）
sm discover
sm discover -i
sm discover pptx

# 安全升级单个技能或整个仓库套件（自动备份快照 + 同步全部物理副本）
sm diff web-access        # 升级前只读预览文件级 Diff 与增量风险高亮
sm update web-access
sm update mattpocock/skills
sm update --all

# 查看回滚快照历史并一键安全回滚（回滚前自动再拍保护快照）
sm snapshots
sm rollback <snapshot-id>

# 纯本地 30 天调用热力统计（Local Zest，增量缓存，零上传）
sm telemetry

# 克制精准安装（默认只读预检：防重叠预警 + 增量风险扫描；加 --yes 确认单源 Junction 安装）
sm install anthropics/skills --name pdf --agent agents,claude
sm install anthropics/skills --name pdf --agent agents,claude --yes

# 暂存 / 取出启用技能（像 git stash 一样不删文件，存于 ~/.skill-master/stash/；兼容 disable/enable/pop 别名）
sm stash archify pptx
sm unstash archify pptx

# 切换单个技能追踪轨道（stable 稳定版 / main 主干尝鲜）
sm channel web-access main
sm channel web-access stable
```

也可以直接双击项目根目录的 `Skill-Master.cmd` 启动本地工作台。
