# Desktop Windows CI/CD

工作流：`.github/workflows/desktop.yml`。当前平台为 Windows x64，使用 Node.js 24、Rust stable、`windows-2022`。依赖通过 npm/Cargo 锁文件安装，构建的 UI 使用内置生产资源，不连接 Vite 开发服务器。

## 自动检查与下载

- Windows x64 正式版仅发布内置本地语音模型的 NSIS 安装包，更新器上限 512 MiB。打包作业检查语音运行库、模型、编辑器及嵌入资源。
- 指向 main 的 PR，以及 main 上涉及 `desktop/**` 或该工作流的更新：运行 TypeScript、ESLint、Vitest、Edge 界面回归、生产前端构建和原生 Rust 测试。
- Windows 安装流程检查独立核对 Node 配置类型，并在生产构建中检查应用类型。ESLint 使用 Ubuntu。Vitest 在 Windows 上分 2 片，Edge 分 8 片，每片使用 2 个 worker，单个失败用例可重试一次。完整验收包含 12 个前端作业、3 个 Rust 矩阵作业和 4 个 Windows 原生作业。未签名包可以并行构建，只有完整验收和 Windows 工作台门禁通过后才能成为可信候选包。
- 原生编译机仅检出 Rust 项目、嵌入资源、配置和编译脚本。新增外部编译输入时须同步更新 `native_build` 的检出清单。缓存键覆盖实际检出内容、工作流全局配置、原生构建和 Rust 初始化步骤、工作区路径、工具链及相关环境。普通 PR 只读 main 上唯一匹配的键，恢复后按键中的 SHA256 复核程序。未命中时自行编译，仅在本次运行共享。非主线手动演练另可复用同分支的演练缓存。指定 `release_cache=cold` 跳过测试程序复用。
- 4 台 Windows 机器分别运行 Rust 单测与架构检查、编辑与两次重开、导航、预检与输入框。命中缓存仍运行所有检查。单测先独立验证限时握手，再执行七个独立进程，组内串行。为避免磁盘争用，两项 CodeAgent 历史恢复测试在输入框实机退出后运行，门禁另行检查这一步成功。两台机器共用 `NATIVE_HISTORY_TESTS` 清单，本地独立运行单测仍覆盖这两项。
- 每组都要核对候选提交和测试程序 SHA256。三个实机组的 UI 内容摘要必须一致，且各自的验收记录要对应本次运行的同一次执行。重跑时，失败或跳过的组不能借用旧记录。
- Windows 候选包校验源码版本后，在临时工作区固定 Cargo 内部包版本为 0.1.127，产品版本取自 tauri.conf.json，并核对 desktop.exe 的产品版本。Rust 增量缓存可跨版本恢复。完整包复用压缩组件，组件输入或压缩器变化时重建，完整包上限为 192,000,000 字节（十进制 192 MB）。非 main 分支手动演练使用一次性密钥验证签名，不发布。
- 版本 PR 只允许在五个文件中严格替换版本号并新增本版说明。没有同一份可信候选包时，版本 PR 仍执行原生验收。仅修改根 README 或 docs 的 PR 也执行原生验收。其他 PR 执行完整矩阵。
- Actions 中可手动运行 **Desktop Windows**（首次手动运行需该工作流已合入默认分支）。
- 手动构建会并行运行 Windows 打包、前端检查和 Rust 检查。三项通过后，在对应 Actions 页的 Artifacts 下载 `desktop-windows-x64-<输入摘要>-<run_id>-<attempt>`，普通分支的测试包名为 `desktop-benchmark-<run_id>-<attempt>`，均保留 14 天。`desktop-windows-x64-candidate-*` 是供验证作业读取的中间产物，保留 2 天。
- 使用原有文件名 `AAW-Desktop-<version>-windows-x64-setup.exe` 和签名清单 `desktop-update.json`。不另发便携 ZIP 或离线版。便携版用户需手动安装一次才能使用自动更新。
- Windows 打包从 `ops-sidecar/version.json` 锁定的 OpsCopilot 提交构建运维服务，将远程 PPTX 所需的 SFTP 读取补丁应用于构建副本。产物检查会解包比较安装包、便携包内的运维服务与构建产物的 SHA256。开发时可运行 `npm run ops:fetch` 准备同一版本；已有本地 OpsCopilot Git 检出时可通过 `OPSCOPILOT_REPO` 复用其锁定提交。
- 流水线不需要本机 iCode 或 AAW 配置；原生测试使用测试子进程。安装后的应用需用户自行配置 ACP agent、AAW 工具及 WebView2。

## PPTX 历史草稿性能门禁

Windows 的 `Check Rust (presentation)` 在 Rust 用例通过后运行 `npm run test:presentation-perf`。在 `desktop` 目录执行同一命令即可复测。脚本在临时目录生成 83 条和 286 条表格编辑记录，草稿至少为 2.3 MB 和 7.5 MB，首页各有 48 个文本框。它使用独立的配置目录和本机 Edge，无需 Office 或用户文稿。

- 从点击“打开演示文稿”到首页可见、点选文字后编辑命令可用，整段限时 1000 ms。测试浏览器和宿主页预先启动，宿主文件入口使用 Desktop 的界面字体，点击后才启动文稿服务、解析原件并加载编辑器，禁止提前试跑程序、预读文稿或系统字体文件，计时不中断。服务地址就绪、首屏绘制和点选就绪分别记录，空白框架不算首屏。
- 交替操作文字高亮、字体颜色各 7 次。每次选色立即检查选区预览，提交后核对画布、版本和历史，模拟一次延迟后拒绝写入以检查回退。打开色板的中位数上限为 85 ms，选色至画布更新后下一帧的中位数上限为文字高亮 135 ms、字体颜色 200 ms。文字高亮单次上限为 700 ms，字体颜色和打开色板单次上限仍为 500 ms。
- 样本缩水、历史未恢复、画布颜色不符、草稿记录缺失、原件哈希改变或耗时超限，均导致任务失败。
- 原生复测使用 `npm run test:presentation-perf -- <隔离版桌面程序绝对路径> <隔离应用标识> <本机开发站点地址>`，需先启动开发站点并构建带当前 Slides 的隔离版 Desktop。该模式从点击文件树“在演示文稿编辑器打开”开始连续计时，至首屏可见且能编辑同样不得超过 1000 ms，包含宿主挂载时间。

## 测速与按授权合入

- 在独立分支运行 `gh workflow run desktop.yml --ref <分支> -f checks_only=true`，仅运行完整检查矩阵，跳过打包。省略参数可测量含安装包的整个过程。手动运行的耗时不能代替真实 PR 从创建到合入的时间。
- 用户已明确授权合并指定 PR 后，可在可信检出中使用 Node 24.2 以上运行 `node desktop/scripts/merge-desktop-pr.mjs <PR编号> <完整40位提交SHA>`。脚本检查目标分支、提交、审批、Desktop 矩阵和其他检查，通过后用指定 SHA 执行 squash 合并。检查失败或提交变化则停止。该脚本不会启用全仓自动合并。
- 普通 PR 从创建到实际合入的目标为 180 秒，分别记录检查和等待合入时间。发布从收到发版请求到 GitHub Release 的安装包可下载，总目标为 180 秒。计入准备版本、预构建、版本 PR、合入、主线校验、打标签、签名和上传。另报各阶段耗时、排队时间及缓存命中情况。手动构建、演练或仅合入后的耗时均不能作为达标证据。

## 正式发布

为缩短合入后的等待，在最新 main 上用一个提交完成版本替换和发布说明，推送到本仓库的发版分支。**先准备候选包，成功后再创建版本 PR**。从仓库根目录运行下方命令。脚本绑定远程 main、版本提交、工作流运行编号和产物。它只生成未签名的候选包，不创建 PR、标签或 Release。

```powershell
$head = git rev-parse HEAD
python desktop/scripts/prepare_desktop_release.py $head
```

如需演练，可在命令末尾加 `--rehearse`。脚本将分开计时预构建和再次下载校验。演练必须命中同一源码和配置的已验证候选包，未命中时失败。`desktop-rehearsal-*` 不能用于发布。演练不包含标签签名、公开上传和下载，不能把演练时间当作发版总耗时。

预构建只接受直接基于本次 main 的单个纯发版提交。成功后检查产物 `desktop-prepared-<输入摘要>-<run_id>-<attempt>` 和 `desktop-proof-<run_id>-<attempt>-<候选提交>-<产物编号>-<产物摘要>`。后者存放通过校验的 SHA256SUMS。二者须由同一仓库 main 上成功的 Desktop Windows 工作流生成，未到期且身份唯一。输入摘要覆盖完整 Git 树、更新公钥、更新服务地址和构建配置。

纯版本 PR 还要匹配原始候选提交和合入前的 main。压缩合入后提交号会变，主线继续严格匹配基线和完整输入，并重新下载核验包摘要与 SHA256SUMS。通过后才给该提交打标签。标签要求 main 的提交号也一致，重新校验后才签名发布。来源、输入、产物、证明任一不符时不复用，正式构建回到实测流程，指定复用的演练直接失败。普通 PR、其他分支及演练产物不能用于发布。

若预构建已成功、创建版本 PR 前流程中断，可执行 `python desktop/scripts/prepare_desktop_release.py <原版本提交完整SHA> --resume`。脚本只调度一次 main 复用校验，重新下载并验证候选包，不重发验收证明。未命中、验收失败或主线变化时停止，重新准备须用最新基线执行默认命令。恢复耗时仍从原始发版请求计起。演练产物不能发布。

Desktop 使用独立的 `desktop-vX.Y.Z` 标签；原有 `vX.Y.Z` 标签继续发布 AAW skills/CLI。

1. 同步修改 `desktop/package.json`、`desktop/package-lock.json`、`desktop/src-tauri/tauri.conf.json`、`desktop/src-tauri/Cargo.toml`、`desktop/src-tauri/Cargo.lock` 中的 Desktop 版本，并将版本变更合入 main。
2. main 的版本变更会先查找已完整验证的预构建，未命中时自动生成并校验 Windows 候选包。该次构建成功后，在同一提交上创建并推送标签，例如 `git tag desktop-v0.1.0 <commit>`、`git push origin desktop-v0.1.0`。
3. 标签复用 main 上同一 SHA 经完整检查且未过期的校验产物，包括 main push 和在 main 上手动运行的构建。修复发版构建后，可在新提交上手动生成候选包，通过后再打标签。查不到匹配产物时，并行运行完整检查和 Windows 打包。版本必须与标签匹配，标签提交必须在 main 的历史中。
4. 验证作业核对完整安装包及增量包的 SHA256，并从该标签的源码读取发布说明、生成签名更新清单。
5. 独立 publish 作业校验已签名的产物，随后创建正式 GitHub Release。该作业只在 Desktop 标签 push 时执行，并单独持有 `contents: write`。

当前仅支持稳定版三段版本号，不创建草稿，也不自动创建标签。Desktop Release 设置 `latest=false`，避免覆盖仓库 AAW skills/CLI 的 Latest 版本入口；Desktop 用户按 `desktop-v` 标签查找发布。

## 缓存、签名与失败处理

演示文稿测试缓存以 Rust 工具链、平台、路径、编译参数、工作流、测试脚本和整个演示文稿源码树为输入，只保存测试程序和调试程序。命中时仍运行全套测试，重新生成样本并测量首屏、缩放、颜色和分隔栏响应。冷缓存或源码变动仍需编译。

前端按系统、架构、Node.js 和 npm 版本、包清单、锁文件和 npm 配置精确恢复已安装的依赖，计算摘要时忽略应用自身版本号。未命中时执行 `npm ci`。main push 更新 Rust 测试缓存，并在正式 release 依赖缓存没有精确命中时编译 release 可执行文件。正式标签需要打包时从 main 恢复 `desktop-windows-x64-release-local-size` 缓存。比较发布性能时，分别记录从合入版本到候选包可用、从推送标签到正式发布，以及全程耗时。

Windows 桌面程序编译 Rust 库和 `desktop.exe`。打包时同时准备前端资源、ops-sidecar 与工作流服务。PPTX、工作流和运维服务按各自源码树、工具链和构建脚本精确缓存。工作流预热和正式编译使用相同的体积优化，预置工作流和问题池可执行文件由当前提交暂存。CI 的 TypeScript 检查和生产前端构建仍由并行前端作业验证。

原生单测缓存只复用编译出的测试程序，Rust 源码、编译时嵌入资源、工具链、工作流和更新配置均计入缓存键。修改普通前端页面和测试无需重新编译 Rust。新增 `include_str!` 或 `include_bytes!` 引用外部文件时，在 `Fingerprint native test build` 中同步添加对应路径，架构测试会检查遗漏。每次都执行六组测试，Git 操作和 CodeAgent SDK 各自独立，组内串行，最后一组覆盖前五组之外的所有用例，沿用原有的 terminal_pty 排除条件。工作流服务和 ops-sidecar 的实际打包资源由 Windows 打包作业检查。

正式发布和手动打包默认使用 `local-size`，依赖默认采用体积优先优化、crate 内部 LTO 和 16 个代码生成单元。Desktop 主包在各 release 配置下单独使用 `opt-level = "z"` 和 4 个代码生成单元，应用与安装界面共用同一处前端资源生成代码。在同一提交手动运行 **Desktop Windows** 可对照其他配置。`standard` 使用原来的 Cargo release 配置，`thin-lto` 使用 Thin LTO 和 8 个代码生成单元，`thin-size` 再启用体积优先优化。配置档只影响桌面程序。`release_cache` 默认 `warm`，`cold` 跳过正式打包的 Rust 与独立程序缓存。第一次未命中的 `warm` 运行会在当前分支保存缓存，之后可对同一提交测热缓存。打包摘要显示实际构建耗时与 NSIS 安装包字节数，手动运行还提供 Cargo 计时报告。手动构建会执行安装包校验并交付未签名候选产物。

CI 取消过期分支构建，标签发布不自动取消。正式下载包含内置语音的完整安装包、SHA256 校验文件、发布说明和签名更新清单。

更新清单使用现有 Ed25519 密钥签名，GitHub Release 使用内置 `GITHUB_TOKEN` 发布。标签与版本不一致，或测试、打包、校验、签名失败时，正式发布会跳过。临时错误可重跑失败作业。若所需产物已经过期，可重跑整次流水线。若同名 Release 已经存在，先核对现有 Release，避免覆盖已经发布的文件。

参考：[Tauri GitHub 构建指南](https://v2.tauri.app/distribute/pipelines/github/)。

## 010 增量更新与语音数据

Windows 候选构建使用同一次编译生成的 NSIS 输入。完整包保持固实压缩，增量包使用 8 MiB 字典及逐文件压缩。构建脚本会核对排除的四个语音文件并输出摘要。任一路编译失败、清单不符或增量包超过 40 MiB 时，应检查候选任务，不要绕过校验发布。

正式标签保留 schema 1 的 desktop-update.json。签名任务另生成 desktop-delta.json，绑定同版本完整安装包的 SHA256。desktop-delta-v<版本> 辅助预发布只提供增量安装器和签名清单。发布任务先准备两份草稿，逐项回读校验后再公开辅助版和正式版。正式版发布失败且确认仍是草稿时，尝试撤回本轮公开的辅助版。两次远端操作无法原子提交，任务意外中断后须检查两个标签。已有辅助标签内容不一致时停止并排查，禁止覆盖。

资源维护走 Desktop voice regression 手动工作流。默认 verify 只回归。在 main 上选择 dictionary 或 model 和独立版本才会运行签名与发布任务。语音数据按 desktop-resources-<组件>-v<版本> 标签分发。签名私钥只用于签名步骤。新增内置资源时同步 voice-input/stage.ps1 与 voice-input/bundled.json，并核对真实包摘要。任何本地真人样本都不能进入构建输入。

### 插件及修复路径

updates 插件通过 host 访问原生更新状态。voiceInput 插件通过 VoiceHost.resources 请求原生文件对话框、校验和确认操作。两个插件之间无直接调用。官方容器由 AAWR1、四字节小端清单长度、签名信封数组和依次排列的原始文件组成。每组仅允许字典 JSON 或模型和 tokens。导出只复用已生效资源的原始签名。

安装助手在退出后备份受管文件，检查安装器哈希，等待目标主窗口用事务 ID、版本和进程号确认。发生可捕获的安装或启动失败时恢复备份。如安装中断，下次启动将检查遗留记录。若主程序不能启动，在开始菜单运行“AAW Desktop 恢复更新”及对应事务编号。恢复入口依赖更新缓存内的助手、事务和备份，提交后清理。若恢复失败，请保留更新目录下的 pending 记录、同名备份目录和 last-install.log。不要手动删除资源目录。先核对旧版文件及注册信息，再使用可信完整安装包修复。

发布前核对 [010 集成记录](../需求单/010-Desktop-增量更新与语音资源管理/集成记录.md) 中未通过的场景。


### 离线安装包压缩与语音缓存

完整离线包使用固实 LZMA 和 16 MiB 字典，体积不得超过 192,000,000 字节（十进制 192 MB）。前端字体只打包 woff2（`scripts/woff2Only.ts`）。增量包使用非固实 LZMA 和 8 MiB 字典。打包后分别验证语音文件路径、增量包压缩方式和体积。语音引擎与资源按语音源码、工具链、构建配置和工作流缓存，复用前核对四项资源、许可证和引擎摘要。`release_cache=cold` 跳过成品缓存。
