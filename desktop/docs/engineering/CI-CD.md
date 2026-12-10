# Desktop Windows CI/CD

工作流：`.github/workflows/desktop.yml`。当前平台为 Windows x64，使用 Node.js 24、Rust stable、`windows-2022`。依赖通过 npm/Cargo 锁文件安装，构建的 UI 使用内置生产资源，不连接 Vite 开发服务器。

## 自动检查与下载

- Windows x64 安装包上限为 20 MiB。打包作业在计算校验和之前检查安装包、便携 ZIP 和嵌入的前端资源，发现旧 Office 编辑器或转换运行时即终止。
- 指向 main 的 PR，以及 main 上涉及 `desktop/**` 或该工作流的更新：运行 TypeScript、ESLint、Vitest、Edge 界面回归、生产前端构建和原生 Rust 测试。
- TypeScript 与 ESLint、Vitest、前端生产构建与安装相关脚本各自并行运行。Edge 按测试文件分成 6 片，每片使用 2 个 worker，单个失败用例可重试一次，重试仍失败就终止交付。工作流引擎、Desktop 原生 Rust 和 aaw-slides 测试在同一个矩阵中并行执行，三组结果均纳入发布验证。
- 发版 PR 只改发布说明和五个文件里的版本号行时，只核对版本号一致、新版本高于 main、标签未占用以及发布说明存在。合入后的 main 运行完整检查。
- Actions 中可手动运行 **Desktop Windows**（首次手动运行需该工作流已合入默认分支）。
- 手动构建会并行运行 Windows 打包、前端检查和 Rust 检查。三项通过后，在对应 Actions 页的 Artifacts 下载 `desktop-windows-x64-<run_id>-<attempt>`，保留 14 天。`desktop-windows-x64-candidate-*` 是供验证作业读取的中间产物，保留 2 天。
- 下载包含 `AAW-Desktop-<version>-windows-x64-setup.exe`、`AAW-Desktop-<version>-windows-x64-portable.zip` 和 `SHA256SUMS`。完整解压 ZIP 后运行 `desktop.exe`。同目录的 `workflow-engine/`、`ops-sidecar/` 和 `presentation/` 分别提供工作流、远程项目和 PPTX 编辑器。安装包和便携包都必须包含 `presentation/aaw-slides.exe`。
- Windows 打包从 `ops-sidecar/version.json` 锁定的 OpsCopilot 提交构建运维服务，将远程 PPTX 所需的 SFTP 读取补丁应用于构建副本。产物检查会解包比较安装包、便携包内的运维服务与构建产物的 SHA256。开发时可运行 `npm run ops:fetch` 准备同一版本；已有本地 OpsCopilot Git 检出时可通过 `OPSCOPILOT_REPO` 复用其锁定提交。
- 流水线不需要本机 iCode 或 AAW 配置；原生测试使用测试子进程。安装后的应用需用户自行配置 ACP agent、AAW 工具及 WebView2。

## 正式发布

Desktop 使用独立的 `desktop-vX.Y.Z` 标签；原有 `vX.Y.Z` 标签继续发布 AAW skills/CLI。

1. 同步修改 `desktop/package.json`、`desktop/package-lock.json`、`desktop/src-tauri/tauri.conf.json`、`desktop/src-tauri/Cargo.toml`、`desktop/src-tauri/Cargo.lock` 中的 Desktop 版本，并将版本变更合入 main。
2. main 的版本变更会自动生成并校验 Windows 候选包。该次构建成功后，在同一提交上创建并推送标签，例如 `git tag desktop-v0.1.0 <commit>`、`git push origin desktop-v0.1.0`。
3. 标签复用 main 上同一 SHA 经完整检查且未过期的校验产物，包括 main push 和在 main 上手动运行的构建。修复发版构建后，可在新提交上手动生成候选包，通过后再打标签。查不到匹配产物时，并行运行完整检查和 Windows 打包。版本必须与标签匹配，标签提交必须在 main 的历史中。
4. 验证作业核对安装包及便携包的 SHA256，并从该标签的源码读取发布说明、生成签名更新清单。
5. 独立 publish 作业校验已签名的产物，随后创建正式 GitHub Release。该作业只在 Desktop 标签 push 时执行，并单独持有 `contents: write`。

当前仅支持稳定版三段版本号，不创建草稿，也不自动创建标签。Desktop Release 设置 `latest=false`，避免覆盖仓库 AAW skills/CLI 的 Latest 版本入口；Desktop 用户按 `desktop-v` 标签查找发布。

## 缓存、签名与失败处理

npm 依赖恢复使用 Node.js 缓存。main push 更新 Rust 测试缓存，并在正式 release 依赖缓存没有精确命中时编译 release 可执行文件。正式标签需要打包时从 main 恢复 `desktop-windows-x64-release-local-size` 缓存。比较发布性能时，分别记录从合入版本到候选包可用、从推送标签到正式发布，以及全程耗时。

Windows 桌面程序编译 Rust 库和 `desktop.exe`。打包时同时准备前端资源、ops-sidecar 与工作流服务。工作流服务的可执行文件按其源码树、Rust 工具链和构建配置精确缓存，预置工作流和问题池可执行文件由当前提交暂存。CI 的 TypeScript 检查和生产前端构建仍由并行前端作业验证。

原生单测编译一次，将使用独立进程或临时目录的三个慢用例放在单独进程里，与其余用例并行运行。两组内部各自串行。工作流服务和 ops-sidecar 的实际打包资源由 Windows 打包作业检查。

正式发布和手动打包默认使用 `local-size`，即体积优先优化、crate 内部 LTO 和 16 个代码生成单元。在同一提交手动运行 **Desktop Windows** 可对照其他配置。`standard` 使用原来的 Cargo release 配置，`thin-lto` 使用 Thin LTO 和 8 个代码生成单元，`thin-size` 再启用体积优先优化。配置档只影响桌面程序。`release_cache` 默认 `warm`，`cold` 跳过 Rust 缓存和工作流服务二进制缓存。第一次未命中的 `warm` 运行会在当前分支保存缓存，之后可对同一提交测热缓存。打包摘要显示实际构建耗时与 NSIS 安装包字节数，手动运行还提供 Cargo 计时报告。手动构建会执行安装包校验并交付未签名候选产物。

CI 取消过期分支构建，标签发布不自动取消。正式下载包含安装包、便携 ZIP、SHA256 校验文件、发布说明和签名更新清单。

更新清单使用现有 Ed25519 密钥签名，GitHub Release 使用内置 `GITHUB_TOKEN` 发布。标签与版本不一致，或测试、打包、校验、签名失败时，正式发布会跳过。临时错误可重跑失败作业。若所需产物已经过期，可重跑整次流水线。若同名 Release 已经存在，先核对现有 Release，避免覆盖已经发布的文件。

参考：[Tauri GitHub 构建指南](https://v2.tauri.app/distribute/pipelines/github/)。
