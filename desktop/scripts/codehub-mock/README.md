# CodeHub 代码审查联调

在 `desktop` 目录运行。使用项目已有的 Node、Rust 和 Tauri 开发环境。模拟模式不需要安装 codehub-cli、修改 PATH 或配置真实令牌。

| 命令                         | 用途                                                                 |
| ---------------------------- | -------------------------------------------------------------------- |
| `npm run codehub:demo`       | 在独立的 Tauri 窗口直接打开审查组件，使用 4189 端口，无需选择项目。  |
| `npm run tauri:codehub-mock` | 进入完整工作台，在左侧选择「代码审查」。其他模块仍使用常规开发配置。 |
| `npm run tauri dev`          | 正常启动，使用本机的真实 CLI 读取待办、文件差异与批注。              |

模拟模式仅提供只读数据。独立窗口的分组顺序使用会话存储。样本中的网页地址使用保留域名 `.invalid`，不能打开真实项目。

## 核对结果

1. 首次启动时应有待合并 2 条、待检视 4 条、已创建 2 条。待检视应显示 Yellow MR #7400、Open CR #1832、Yellow CR #723 和 Open MR #1663。拖动分组标题，刷新确认排序保留。
2. #723 只提供网页地址。打开它可检验多层项目路径的推导。重复的 #7400 在待检视只显示一次，另一站点已创建的 #7400 仍保留。关闭、合并和仅待审核的样本均不显示。#1834 虽是开放状态，但带有草稿标记，也应排除。
3. 打开 #1832，切换「摘要」和「更改」。第二个文件演示重命名，第三个文件演示二进制提示。核对两条批注，点击批注中的文件名和行号，确认定位到 review.ts 第 41 行。
4. 点击「隐藏批注」并确认差异区变宽。切换到其他请求后应保持收起。点击「显示批注」或代码行旁的批注图标，确认能重新展开并刷新讨论。
5. 在 PowerShell 中模拟单站点失败，检查警告和另一站点的数据。将 `yellow` 改成 `all` 可以验证失败提示和重试按钮。

```powershell
$env:AAW_CODEHUB_MOCK_FAIL = 'yellow'
try { npm run codehub:demo } finally { Remove-Item Env:AAW_CODEHUB_MOCK_FAIL }
```

开发工作台会保留已注册的 Git 服务。修改服务后，确认没有运行中的任务并保存编辑内容，再按 Ctrl + R 重新加载窗口。

## 自动化回归

```powershell
npx vitest run tests/plugins/git/codehub.test.ts tests/plugins/git/codehubErrors.test.ts
npm run test:visual -- codehubReview
Push-Location src-tauri
try { cargo test codehub } finally { Pop-Location }
```

前端单测覆盖参数、字段解析、站点降级与读取失败。Playwright 通过独立 Node 子进程验证批注的显示、定位、刷新和收起，并检查命令仅用于读取。Rust 测试覆盖原生进程、Windows 启动器、凭据脱敏和写入命令拦截。要串起三层，请使用独立 Tauri 窗口。

模拟样本依据任务文档构造。真实 CLI 可用后，先用只读操作核对用户、项目、个人待办、详情、差异和讨论的 JSON。若格式有差异，在 `src/plugins/git/codehub/parse.ts` 补充映射和脱敏回归样本。
