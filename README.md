# AAW Desktop

AAW Desktop 是一个面向 AI 编程的桌面工作台。在同一个项目里，可以让不同 Agent 处理任务，查看它们的改动，直接编辑文件、检查 Git 差异并在终端中验证结果。

[下载安装包](https://github.com/pi-ixel/Awesome-Agent-Workflow/releases) · [使用指南](docs/features/ui-reference.md) · [开发文档](docs/README.md) · [版本记录](release-notes/)

## 开始使用

1. 在 Releases 中选择最新的正式 **desktop-v** 版本，下载 `AAW-Desktop-<版本号>-windows-x64-setup.exe`。Windows x64 安装包内置本地语音资源。
2. 安装并打开 AAW Desktop，选择项目文件夹。也可以通过 SSH 打开远程项目。
3. 选择已安装、配置好的 Agent，新建会话并发送任务。可以用 iCode、Codex、Antigravity 等，也可以接入支持 ACP 的 Agent。
4. 在右栏查看文件和变更，在终端执行项目的验证命令。后续可在设置中检查更新。

## 工作台能力

- **会话与任务**　切换 Agent 和模型，管理历史会话、审批和[任务看板](docs/features/task-board.md)，用 [Supervisor](docs/features/supervisor.md) 跟进多个会话。
- **代码与文档**　搜索、编辑、跳转到定义，检查 [Git 工作区](docs/features/git-workspace.md)，在文档中[添加批注](docs/features/document-annotations.md)。
- **自动化**　使用[工作流](docs/workflow/ui-guide.md)串联步骤，通过 MCP、[技能](docs/features/skills.md)和[个人工具](skills/tool-dev/SKILL.md)扩展 Agent 能力。
- **本地与远程操作**　使用内嵌浏览器、桌面操作和远程项目能力。语音输入和演示文稿编辑均有独立的本地组件。

## 本地开发

完整桌面环境以 Windows x64 为主。准备 Git、Node.js 24 和 npm、Rust stable（MSVC）、Visual Studio C++ 构建工具、Windows SDK、WebView2 Runtime，以及 Go 1.25 或支持自动选择 Go 工具链的版本。安装与首次构建需要访问 npm、Cargo、GitHub 和 Go 模块源。

在仓库根目录运行：

```powershell
npm ci
npm run tauri dev
```

完整启动会检查本工作树的进程和端口，准备浏览器、运维组件、工作流引擎及演示编辑器。首次构建可能需要较长时间。只调试界面可运行 `npm run dev`，需要浏览器开发桥时运行 `npm run dev:web`。更多说明见[开发与故障排查](docs/engineering/development.md)。

| 目录                                 | 职责                                                         |
| ------------------------------------ | ------------------------------------------------------------ |
| [src/](src/)                         | React、TypeScript、Cordis 插件、共享控件和协议               |
| [src-tauri/](src-tauri/)             | Rust 原生宿主、Agent 进程、文件系统、窗口和更新              |
| [services/](services/)               | 工作流引擎、问题池、演示文稿、语音、浏览器、运维和 DeskPilot |
| [tools/](tools/)                     | 工具调试、代码导航探针和缓存回放                             |
| [skills/tool-dev/](skills/tool-dev/) | 个人工具开发手册和配套测试脚本                               |
| [scripts/](scripts/)                 | 开发、构建、验证和发布脚本                                   |
| [tests/](tests/)                     | 架构、单元、集成与界面测试                                   |

## 构建与测试

| 命令                                                                      | 用途                                 |
| ------------------------------------------------------------------------- | ------------------------------------ |
| `npm run check`                                                           | 快速检查工作区变更                   |
| `npm run typecheck`、`npm run lint`、`npm run format:check`               | 类型、代码规则和格式                 |
| `npm test`、`npm run test:visual`                                         | Vitest 全量测试、Playwright 界面回归 |
| `npm run build`                                                           | 构建生产前端到 `dist/`               |
| `npm run services:prepare`                                                | 获取浏览器和运维组件，校验已有产物   |
| `npm run workflow:build`、`npm run presentation:build`                    | 分别构建工作流与演示服务             |
| `cargo test --locked --manifest-path src-tauri/Cargo.toml`                | 准备好上述资源后测试桌面宿主         |
| `cargo test --locked --manifest-path services/workflow-engine/Cargo.toml` | 运行工作流引擎测试                   |
| `npm run tauri build`                                                     | 构建本地安装包                       |

正式安装包、签名清单和增量更新由 [Windows CI/CD](docs/engineering/CI-CD.md) 管理。客户端支持 GitHub Releases 和可选的[更新加速服务](docs/desktop-updates.md)。加速服务独立部署。

## 贡献与许可

开发前请阅读 [AGENTS.md](AGENTS.md)、[Cordis 插件架构](docs/architecture/cordis-plugin-architecture.md)和 [Agent 接入指南](docs/architecture/acp-architecture.md)。

[项目许可](LICENSE) · [第三方许可](THIRD_PARTY_NOTICES.md)
