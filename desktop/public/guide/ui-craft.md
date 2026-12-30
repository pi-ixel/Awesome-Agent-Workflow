# UI 视觉、排版、配色与图标规范

本模块约束工具界面的**布局排版、语义配色、功能图标与交互反馈**，确保工具在**右栏窄窗（360px）**与**独立窗口（880px+）**下均保持纯净、克制、零模板感。

## 1. 反 AI 模板感原则（Anti-Slop）

- **禁止廉价装饰**：严禁大面积蓝紫渐变横幅、发光霓虹边框、无意义悬浮阴影、或在标题/按钮/空状态里堆砌五颜六色 Emoji。
- **克制视觉重心**：每屏最多 **1 个主色实心按钮**（核心动作），其余操作一律退为次级描边或幽灵按钮。
- **工具即界面**：打开即见核心输入与操作区，不写营销式欢迎词或占半屏的说明卡片。

## 2. 图标与功能语义对齐（Icon Semantics）

### 2.1 清单入口图标（`manifest.json` 的 `icon`）

- **硬约束**：仅填 **1–2 个 Unicode 码位**（单枚基础 Emoji、数学/几何符号或 1–2 个汉字/字母）；**严禁**填 URL、文件路径、`<svg>` 或超过 2 码位的复合 ZWJ Emoji（如 `🛠️`、`👨‍💻` 会被宿主校验忽略并退回首字）。
- **必须与核心功能一一对应**，禁止所有工具一律填 `🔧`、`⚡`、`✨`：

| 工具功能域               | 推荐 `icon`（均 ≤ 2 码位） | 典型工具                                       |
| ------------------------ | -------------------------- | ---------------------------------------------- |
| 结构化数据 / 编解码      | `{}`、`<>`、`🧩`           | JSON/YAML 格式化、HTML 转义、Base64/URL 编解码 |
| 搜索 / 正则 / 文本对比   | `🔍`、`⇄`、`≠`             | 正则测试、Diff 对比、日志过滤提取              |
| 表格 / 统计 / 聚合       | `📊`、`∑`、`表`            | CSV/表格转换、字数词频统计、指标汇总           |
| 时间 / 定时 / 提醒       | `⏱`、`📅`、`🔔`            | 时间戳与时区换算、Cron 表达式、后台提醒        |
| 剪贴板 / 速记 / 文本清洗 | `📋`、`📝`、`Aa`           | 剪贴板历史、随手记、命名风格/大小写转换        |
| 加密 / 哈希 / 密钥       | `🔐`、`🔑`、`#`            | SHA/MD5 哈希、JWT 解析、密码/UUID 生成         |
| 网络 / 接口 / 连通性     | `🌐`、`📡`、`↗`            | HTTP 接口调试、状态速查、IP/请求头解析         |
| 文件 / 批量处理          | `📂`、`📦`、`⇩`            | 批量改名、多文件合并切分、清洗导出             |
| 颜色 / 图像 / 视觉       | `🎨`、`◐`、`▣`             | 色值互转、对比度检测、二维码/图片压缩          |
| 计算 / 进制 / 单位换算   | `🧮`、`±`、`%`             | 进制换算、科学/汇率/公式计算                   |

### 2.2 页面内操作图标（In-page SVG）

- 页面内部按钮图标统一使用**单色线性内联 SVG**（`viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"`），自动继承按钮文字色与明暗主题，禁止拿彩色 Emoji 充当操作图标。
- 图形必须贴合动作本意（复制=双叠方框、清空=垃圾桶/叉号、互换=双箭头、导入/导出=箭头与托盘、运行=三角/回车）。
- 纯图标按钮必须同时标注 `aria-label` 与 `title`，点击热区 `≥ 28×28px`。

## 3. 双视口排版与间距节奏（Layout & Typography）

- **流式主容器**：`width: 100%; max-width: 760px; margin: 0 auto; padding: clamp(12px, 2.5vw, 24px); box-sizing: border-box;`，严禁写死 `≥ 800px` 固定像素宽（R7）。
- **窄栏自适应（360px）**：默认单列流式布局；操作栏用 `display: flex; flex-wrap: wrap; gap: 8px;`；`< 560px` 自动纵向堆叠，`≥ 640px` 再按需双栏分屏；宽表格与长代码行独立包裹 `overflow-x: auto`，绝不撑出整页横向滚动条。
- **4px/8px 节奏与圆角**：间距仅取 `4 / 8 / 12 / 16 / 24px`；控件圆角统一 `6px–8px`，容器圆角 `10px–12px`。
- **字体分工**：正文用系统无衬线字体（最多 2 档字重：`400` 正文、`600` 标题/标签）；JSON、代码、哈希、时间戳、统计数字一律用等宽字体配 `font-variant-numeric: tabular-nums;`。

## 4. 语义配色令牌（Color Tokens）

严格限制为「**1 个主强调色 + 1 套中性灰阶 + 3 个语义状态色**」，正文对比度 `≥ 4.5:1`，并通过 `prefers-color-scheme` 自动适配明暗双主题：

```css
:root {
  color-scheme: light dark;
  --bg: #f8fafc;
  --surface: #ffffff;
  --surface-muted: #f1f5f9;
  --line: #e2e8f0;
  --ink: #0f172a;
  --ink-muted: #475569;
  --accent: #2563eb;
  --accent-ink: #ffffff;
  --ok: #15803d;
  --warn: #b45309;
  --err: #b91c1c;
  --r-sm: 6px;
  --r-md: 10px;
}
@media (prefers-color-scheme: dark) {
  :root {
    --bg: #0b0f17;
    --surface: #131924;
    --surface-muted: #1c2433;
    --line: #263042;
    --ink: #f1f5f9;
    --ink-muted: #94a3b8;
    --accent: #3b82f6;
    --accent-ink: #ffffff;
    --ok: #4ade80;
    --warn: #fbbf24;
    --err: #f87171;
  }
}
```

## 5. 交互完备性与克制微动效（Interaction & Motion）

- **七态齐全**：`Hover`（微调底色/描边，不位移周围布局）、`Active`（`scale(0.99)` 或 `translateY(1px)`）、`Focus-visible`（清晰 `2px` 键盘焦点环）、`Loading`（防重复提交 + 状态文案）、`Disabled`（降透明度 + `not-allowed`）、`Empty`（一句操作引导或「填入示例」入口）、`Error`（说清原因并保留用户原输入）。
- **克制过渡**：仅对 `background-color`、`border-color`、`color`、`opacity`、`transform` 做 `140ms–200ms` 过渡，并强制支持减弱动态：

```css
@media (prefers-reduced-motion: reduce) {
  *,
  *::before,
  *::after {
    animation-duration: 0.01ms !important;
    transition-duration: 0.01ms !important;
  }
}
```

- **效率闭环**：复制成功后按钮原地反馈「已复制」（`1.5s` 还原）；高频主动作支持 `Ctrl/Cmd + Enter`，弹层支持 `Esc` 关闭。
