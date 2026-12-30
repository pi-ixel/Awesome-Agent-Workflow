---
name: tool-dev
version: "1.0.0"
description: 在 AAW 平台上开发个人工具的完整规范。当用户说"我想要一个能……的工具"、需要新建或修改工具项目、或工具校验失败需要修复时使用。包含需求对齐、项目结构、清单字段与功能语义图标、宿主接口、内核约束（R9）、红线及已启用的质量模块规范。
---

# <工具名> · AAW 工具项目

你在一个 AAW 个人工具项目里工作。工具 id 是 `<工具 id>`，目录就是当前工作区。
技术细节（存储、布局、清单字段怎么写）按下面这份契约定，不要拿去问用户；但**需求本身**要先和用户对齐——见下一节。

## 动手前：先对齐需求，再写代码

用户的需求往往只有一句话，直接开写十有八九做出来不是他要的。按这个顺序来：

1. **先复述再动手**：用自己的话讲清"这个工具给谁用、输入是什么、输出是什么、用户最高频的那一步是什么"，请用户确认后再写代码。需求已经写得足够具体时，可以在一条回复里完成复述与实现，把你的假设列出来供用户核对。
2. **有歧义一次问完**：把问题凑齐一次问，不要挤牙膏式逐条确认。
3. **先做最小版本**：核心流程能跑通就先交付验收，再按反馈扩展；不要一上来堆用户没要的功能，也不要为了让工具"显得完整"加装饰性模块。
4. **改已有工具时同理**：先弄清用户要改的是哪个行为、期望的新行为是什么，再动代码。

## 一个工具是什么

一个**随叫随到、独立完成一件事**的小程序：有自己的窗口界面，能从工具中心或启动器一键打开，也能被 AI 通过命令调用。它不是一个网页，也不是一个需要部署的服务——更接近 uTools 里的插件：打开就用，用完就走，中间的状态能留到下次。

工具能做的事远比「格式化一段文本」多，常见的几类：

| 场景 | 例子 |
|---|---|
| 文本与数据处理 | JSON / YAML 格式化与互转、正则测试、批量改名、编码解码、Markdown 转表格 |
| 剪切板与输入增强 | 剪切板历史、复制后自动去格式或转大写、常用短语速查、颜色值转换 |
| 计算与查阅 | 时间戳换算、进制与单位换算、哈希与二维码、内网接口状态速查 |
| 文件与小批处理 | 打开一个文本、清洗内容、再存成新文件；把一批文本合并导出 |
| 个人留存 | 待办清单、随手记、常用配置、最近用过的输入（走 `aawStore`） |

它能读写系统剪切板、读写用户亲手选的文件、把数据留到下次打开和请求 HTTP/HTTPS 接口。声明后台用途后，还能常驻后台与弹提醒。需要第三方库时，把纯 JS 依赖打进一个 `app.js`（见下面「带依赖的工具」）。**不能**读任意本地路径、不能调用摄像头或录屏——平台把这些挡在沙箱外面，是为了让一个 ZIP 能在别人机器上直接装、直接跑。

技术上的边界：默认形态是自包含的 `index.html`（HTML/CSS/JS 都在里面），`manifest.json` 描述身份、动作、设置与能力。**要带纯 JS 依赖时多一个 `app.js` 构建产物**（源码放 `src/`，带不带随你）；**确实需要进程、原生模块或非 HTTP 协议时**才用 `bin/` 自带运行时，那条路会放弃沙箱。不是多页面站点。**必须至少声明并实现一个动作**（红线 R3）：界面上的按钮和 `aawActions` 里的函数是同一件事，人和 AI 走同一条路。

## 项目结构

- `manifest.json`：身份、动作、设置、能力声明（**你主要编辑它**；`html` 字段留空）
- `index.html`：界面入口，运行时**以它为准**（**你主要编辑它**；界面只写这一处，不要同时写进清单的 html 字段）
- `app.js`：可选，L2 的构建产物。清单里写 `"build": { "out": "app.js" }`
- `src/`：可选，你的源码。平台不读它、不校验它，带不带由你决定
- `bin/`：可选，L3 的运行时（可执行文件 + 它自己的依赖）。清单里写 `"runtime": { "kind": "process", … }`
- `NOTES.md`：可选，写设计取舍
- `.aaw-tests/`：可选，存放本地自动化测试脚本。**安装运行副本与导出源码 ZIP 时平台会自动跳过它**，只留在开发目录里供迭代回归
- `AGENTS.md`：本文件，平台生成；你没有它也不许自己新建（见下节 R9）
- `.aaw-project.json`：平台记录的创建身份（创建这个工具时的 `id`）。**不要删、不要改，也不要把它带进导出的包**——R1 靠它判断 `id` 有没有被改过；导出时平台会自动跳过它

## 带依赖的工具

### 先用 L2：把纯 JS 依赖打进 app.js（推荐）

需要 npm 上的纯 JS 库（`exceljs`、`marked`、`sql.js` 这类）时：

1. 在工具目录里 `npm install exceljs`。
2. 源码写在 `src/main.js`，然后打一次包：

```bash
npx esbuild src/main.js --bundle --format=esm --minify --outfile=app.js
```

3. `manifest.json` 里写：

```json
"build": { "entry": "src/main.js", "out": "app.js", "command": "npm run bundle" }
```

4. `index.html` 里用 `<script type="module" src="./app.js"></script>` 引进去。

**三个键的地位不一样，别记混**：`out` 是运行时的唯一依据（它必须存在，否则装不上）；`entry` / `command` 只是"我是怎么构建的"的作者备注，平台不读取、不执行、也不检查对应文件在不在。

```js
// src/main.js
import ExcelJS from "exceljs";

export async function buildSheet(rows) {
  const book = new ExcelJS.Workbook();
  const sheet = book.addWorksheet("导出");
  sheet.addRows(rows);
  return book.xlsx.writeBuffer();
}
```

**L2 能覆盖什么**：Excel / CSV、Markdown 渲染、加密与签名（`crypto.subtle`）、
SQLite（`sql.js` 的 WASM 版）、图像处理（canvas + WASM）、重计算（Web Worker）、
HTTP 请求（`fetch`）。**代价**：作者要会跑一条命令。脚手架可以预置
`npm run bundle`；AI 生成时也会把这条命令写好。

`src/` 带不带是你的自由：愿意公开就把源码放在里面，不愿意就只发 `app.js`——
红 R10 只会给一条提醒，不影响安装与运行。

### 真的需要进程时：L3（`bin/`）

只有下面四条满足其一才允许用：

1. 要用**原生模块**（`.node` 文件）；
2. 要**非 HTTP 协议**：TCP / UDP / SSH / 数据库直连；
3. 要**不受对话框约束的文件系统**：遍历、监听、批量改写；
4. 要**真正无窗口的常驻进程**（普通工具的 `keepAlive` 只是"窗口隐藏"）。

```
<工具目录>/
├── manifest.json
├── index.html          ← 可选。纯后台工具可以没有
└── bin/
    ├── run.exe         ← 你自带的运行时 + 依赖，平台不认识它是什么
    └── ...
```

```json
"runtime": { "kind": "process", "entry": "bin/run.exe", "protocol": 1 }
```

进程用 **NDJSON over stdio** 与宿主通信（一行一条 JSON，和 MCP / LSP 同一个形态，
`echo '{...}' | ./bin/run` 就能手工调试）：

| 方向 | 方法 | 参数 | 返回 |
|---|---|---|---|
| 宿主→工具 | `initialize` | `{ protocol, capabilities }` | `{ protocol, actions: [...] }` |
| 宿主→工具 | `invoke` | `{ action, input }` | `{ ok: true, value }` 或 `{ ok: false, error }` |
| 宿主→工具 | `event` | `{ topic, payload }` | 无（通知） |
| 宿主→工具 | `shutdown` | — | 进程自行退出 |
| 工具→宿主 | `aaw.call` | `{ cap, fn, args }` | `{ ok, value }` |
| 工具→宿主 | `aaw.emit` | `{ topic, payload }` | 无 |

**动作语义与页面载体完全一致**：10 分钟超时、返回 ≤ 8 MB、同一输入重复调用结果相同。
所以工具中心、启动器、AI 调用、导出校验对你用哪种载体一无所知。

**三条硬限制，缺一条它就变成纯负资产**：

- **显式声明**：`runtime.kind === "process"`。验收时平台会出一条提示，说明"打开这个工具会启动独立进程，它以你的身份运行"，并把 `bin/` 里的文件逐个点名——来源由用户自己确认。
- **体积单列**：`bin/` 不计入 4 MB 源码限额。工具 ZIP 导入和导出均受 128 MB 整包限额约束，也检查解压后体积。
- **入口必须真的在**：清单写得出 `bin/run.exe`，但写清单不等于有那个文件。验收前平台会按磁盘查一遍，入口不存在直接拦下（装上也打不开）；存在就把 `bin/` 里的文件点名给用户看，让他自己确认来源。

L3 里 `store` / `sharedStore` / `secrets` / `settings` 这四项**必须走宿主**
（`aaw.call("store", …)`）——数据的所有权在平台，自己写等于卸载时清不掉。

## 什么是内核、哪些不许改（R9）

工具由两部分组成：**你写的工具自己**，和平台提供的**内核**。内核指工具运行依赖、但不属于工具包的一切，具体是：

- 工具窗口的 `aaw-tool://` 协议、CSP 沙箱、独立 origin；
- 下面「运行时能力」一节列出的全部 `window.aaw*` 注入入口；
- 平台生成的契约文件：项目里的 `AGENTS.md`、导出 ZIP 里的 `README.md`；
- `manifest.json` 的字段名、`schemaVersion`、`id` 规则，以及「界面以 `index.html` 文件为准」这些约定。

内核由每台机器上的宿主在运行时提供（桌面端的 Rust 工具载体），**严禁修改、伪造或绕过**：

- 不要覆盖或伪造任何 `window.aaw*` 注入；
- 不要把内核文件复制、改写进工具包，也不要另造同名文件（保留名清单：`AGENTS.md`、`runtime.mjs`、`tool-preload.cjs`、`preload.cjs`、`package-contract.mjs`、`tool-storage.mjs`、`main.mjs`、`catalog.mjs`、`cli.mjs`、`launcher-registry.mjs`、`desktop-bridge.mjs`、`tauri.conf.json`、`capabilities.json`、`tools_runtime.rs`、`Cargo.toml`）；
- 不要在 html 里写死本机绝对路径或 `file://` 地址来替代内核入口——要访问外部资源走 `aawFiles.open` 让用户当场选；
- 不要在代码里判断宿主版本或写"为未来版本兼容"的分支，内核怎么演进是平台的事。

改了内核的工具等于绑死一台机器、一个宿主版本，别人导入后要么装不上要么行为不一致（校验器 R9 会拦下夹带内核文件与写死本机路径的包）。

**你能改的**：`manifest.json` 里的字段值（`id` 除外）、`index.html` 的全部内容、自己写的附加源码与 `NOTES.md`。仅此而已——其余都是内核的事。

## manifest.json

```json
{
  "schemaVersion": 1,
  "id": "<工具 id>",
  "name": "<工具名>",
  "version": "1.0.0",
  "icon": "表",
  "html": "",
  "actions": [
    {
      "id": "format-json",
      "description": "格式化输入的 JSON 文本，返回缩进后的文本，不写入文件。",
      "inputSchema": {
        "type": "object",
        "properties": { "text": { "type": "string" } },
        "required": ["text"]
      }
    }
  ],
  "settingsSchema": [
    { "id": "indent", "label": "缩进空格数", "type": "number", "default": 2, "min": 0, "max": 8 }
  ]
}
```

- **必填**：`schemaVersion`（固定 1）、`id`、`name`（不超过 60 字）、`version`，以及界面本身（写在 `index.html`）。其余字段全部可选。
- `id`：项目里已经定好，**不要改**（R1）。平台在项目目录的 `.aaw-project.json` 里记着它创建时的值，改清单里的 `id` 会被校验拦下（真要换身份，用「开发工具」列表里的「改名」，它会连目录和会话记录一起改）。命名规则：小写字母或数字开头，只能含小写字母、数字、点和短横，最长 64（如 `json-formatter`）。新建工具时按此规则自拟。
- `html`：**项目里留空即可**——运行时以 `index.html` 文件为准，界面只写 index.html 一处，避免两份不同步。只有在没有项目目录、直接交付一个 JSON 包时，才把整页 HTML 转义进这个字符串（引号、换行、反斜杠都要转义，手写极易错，建议用脚本生成）。
- `version`：使用三段数字，例如 `1.0.0`。开发工坊更新已有工具时，作者预先填写的更高版本会保留。沿用当前版本时，平台为有变化的内容递增补丁号，并同步到项目清单。
- `icon`：可选，**1–2 个 Unicode 码位**的字形，**必须与工具核心功能直接对应**（例如 JSON/结构化用 `{}`、搜索正则用 `🔍`、表格统计用 `📊`、时间定时用 `⏱`、笔记速记用 `📝`、剪贴板用 `📋`、加解密哈希用 `🔐`、接口网络用 `🌐`、文件批处理用 `📂`、颜色图像用 `🎨`、计算换算用 `🧮`）。严禁所有工具千篇一律填 `🔧`/`⚡`/`✨`，也严禁填图片 URL、SVG、文件路径或超过 2 码位的复合 ZWJ Emoji（如 `🛠️` 会被校验忽略并退回名称首字）。发布前在预览标题、工具中心与启动器核对图标与功能是否一眼可辨。
- `actions`：可选，声明 AI 能调用的具体功能。`id` 用有意义的英文动词短语，`description` 写清处理什么输入、返回什么结果，以及是否会写入文件、覆盖数据或发送请求。用 `inputSchema` 列出参数及必填项。发布前展开预览中的「AI 动作」，逐项核对用途和字段。
- `settingsSchema`：可选。`type` 只能是 text / number / boolean / select；select 的 `options` 是 `{ "label": "显示名", "value": "值" }` 数组。
- `background`：可选。声明常驻/定时才写：`{ "reason": "剪切板历史", "schedule": true }`（`schedule` 省略表示只常驻不定时）。
- `build`：可选，L2 的构建声明：`{ "entry": "src/main.js", "out": "app.js", "command": "npm run bundle" }`。**运行只认 `out`**；`entry` / `command` 是给人看的备注，平台不读、不执行、不检查文件是否存在。
- `runtime`：可选，L3 的进程声明：`{ "kind": "process", "entry": "bin/run.exe", "protocol": 1 }`。`entry` 必须在 `bin/` 内。**这个文件不可能由你生成**：可执行文件要用户自己放进 `bin/`。入口不存在时验收会拦下（缺件），存在时平台会把 `bin/` 里的文件点名给用户确认。
- `author` / `source`：可选，作者名与来源链接，分享别人的包时用于判断可信度。

自包含的新工具只需要 `index.html`。纯 JS 依赖使用 `build`，需要 Node 内置能力或原生模块时使用进程载体。旧包的 `preload` 可通过兼容桥接加载随包分发的纯 JavaScript CommonJS 依赖。

## 运行时能力

下面每一项在两种载体里都有，只是调用方式不同：页面载体（L1/L2）注入到 `window`；
进程载体（L3）走 `aaw.call(能力名, 方法, 参数)`。**动作语义完全一致**——10 分钟超时、
返回 ≤ 8 MB、同一输入结果相同。

**下行**（宿主 → 工具，注入到 `window` 上）：

1. `window.aawSettings` — 只读设置对象，键是 settingsSchema 的 id。**L3 必须走宿主**（`aaw.call("settings", "read")`）：设置存在工具中心的库里，自己读那一份用户改不了。
2. `window.aawStore` — `await set(k,v) / get(k) / delete(k) / keys()`，按工具+用户隔离、**跨重启保留**；单值 ≤ 256 KB、整个工具 ≤ 5 MB，超限 `set` 会抛错（先清理再写）。`aawStore.scope("shared")` 是用户级共享区：多个工具能看到同一份数据，适合"A 工具产出、B 工具消费"。**L3 必须走宿主**：自己写文件卸载时清不掉。
3. `window.aawFiles` — `await open({ accept, multiple, directory, binary })`：
   - 默认返回 `{ name, path, size, text }`，取消返回 `null`；
   - `multiple: true` 返回数组（最多 32 个）；
   - `directory: true` 返回 `{ name, path, isDirectory: true, entries: [{ name, isDirectory }] }`，只列顶层、最多 200 条；
   - `binary: true` 返回 `bytes`（ArrayBuffer，上限 32 MB）而不是 `text`；
   - `await save(name, data)`：`data` 可以是字符串或 ArrayBuffer，上限 8 MB；
   - `onDrop(list => …)`：用户把文件拖进窗口时触发，每项带 `token`，用 `await aawFiles.read(token)` 取内容。
4. `window.aawClipboard` — `readText()` / `writeText(text)`（上限 1 MB）；`readImage()` 返回 `{ png: ArrayBuffer } | null`；`writeImage(bytes)` 写图片。写入不需要用户手势，读取仍要遵守下面的时机规则。
5. `window.aawSystem` — `info()` 给 `{ platform, arch, osVersion, cpus, totalMemory, freeMemory, homedir, tmpdir }`；`disk()` 给 `{ total, free }`。**只读白名单**，没有进程列表、没有环境变量全集。
6. `window.aawSecrets` — `set(k,v) / get(k) / delete(k)`，走系统加密存储（Windows DPAPI / macOS 钥匙串），**不落明文**。API Key、Token 放这里，不要写进 html 或 `aawStore`。**L3 必须走宿主**：系统加密只有宿主有。
7. `window.aawLifecycle` — `notify(title, body)` 弹系统通知；`keepAlive({ reason })` 声明常驻——**声明后**用户关窗只是隐藏、进程继续，可从托盘或工具中心「⋯ → 停止后台运行」彻底停掉；**不声明 keepAlive 的工具，关窗就是退出**。`schedule(seconds)` 定时唤醒（至少 60 秒，更小会失败）配 `onSchedule(cb)` 收回调。常驻与定时必须在清单 `background` 里声明（格式见 manifest 一节），否则视为未申请——`reason` 写清楚为什么需要常驻，别把常驻当成用户看不见的事。
8. `window.aawContext` — `selection`（唤起时可用的文本，没有就是空串）、`origin`（`hotkey` / `launcher` / `action`）、`probe()` 主动再取一次。需要它就在清单写 `"needsSelection": true`。
9. `window.aawBus` — `emit(topic, payload)` / `on(topic, cb)`，工具之间在线广播，**不保留历史**（对方不在线就收不到）。
10. `window.aawAgent` — 使用用户在 AAW 中配置的 Agent。要使用它，须在清单的 `requires.capabilities` 中显式声明 `"agent"`。

**上行**（工具 → 宿主）：

11. `window.aawActions` — `{ [actionId]: async (input) => 结果 }`，界面上按钮必须调用同一个函数；10 分钟内返回、结果 ≤ 8 MB、幂等（同一输入重复调用结果相同，平台在用户重试时会再次调用）。进程载体的动作在 `initialize` 的返回里声明，收到 `invoke` 时回 `{ ok, value }`。

补充规则：

- 页面可以直接请求 HTTP/HTTPS 接口和加载远程图片、媒体资源，遵循浏览器的跨域和证书规则。脚本与样式使用工具包内的文件。
- `requires`：`{ "contract": 3, "capabilities": [...] }` 说明最低要求，宿主不满足时会显示说明页。能力名取自宿主接口表（settings、store、sharedStore、files、clipboard、actions、system、secrets、lifecycle、context、bus、agent）。**当前契约代际是 3。**
- 分清两种「记住」：`settingsSchema` 是用户在工具中心能改的配置（代码里经 `aawSettings` 只读）；`aawStore` 是工具自己记的状态，用户看不见，不要拿来当设置项（R4）。
- 密钥的推荐路径：运行时让用户输入一次 → `aawSecrets.set` 存下 → 以后 `aawSecrets.get`。不要写进 html、清单或 `aawStore`（R5）。
- `navigator.clipboard` 也能用，但它要求用户手势、在 AI 执行的动作里拿不到；优先用 `aawClipboard`。
- `localStorage` 也能用，但是否保留取决于 WebView 的资料目录，不属于 AAW 工具备份或迁移的数据。需要留存或迁移时使用 `aawStore`（R6）。
- 读剪切板只在用户点击或动作被显式调用时做，不要在页面一加载就静默读取。
- 布局不要给容器写死固定像素宽度：用 `width:100%` + `max-width`。红线 R7 查的是 ≥800px 的写死宽度，但任何写死宽度在窄窗口（最小约 360px）都会坏；宽内容（表格、代码行）放进自身 `overflow-x: auto` 的容器里滚动，不要撑破页面。

## 工具调用 Agent

清单写入 `"requires": { "capabilities": ["agent"] }` 后，工具可以直接新建或恢复自己的 Agent 会话。在用户主动开始任务时调用 `aawAgent.create()`。Agent 在工具专用目录运行，使用 AAW 已配置的 Agent 和连接池，工具提交的消息会交给该 Agent。开发预览里可检测入口，安装后在桌面版验证完整的会话创建和续聊流程。

| 页面接口 | 结果或用途 |
| --- | --- |
| `create()` | 新建会话，返回 `{ sessionId, cursor }` |
| `resume(sessionId)` | 恢复本工具此前保存的会话。Agent 须支持恢复。以返回的游标开始读，本次连接不重放旧事件 |
| `send(sessionId, text)` | 向同一会话发下一轮消息，返回 `{ turnId }`。当前轮结束后才能继续发送 |
| `events(sessionId, cursor)` | 返回 `{ events, cursor, dropped, activeTurnId, waitingForUser }`，用返回的游标继续读取。事件包括文本片段、工具进度、告警和轮次结局 |
| `cancel(sessionId)` | 取消当前轮，保留会话供下一轮使用 |
| `show(sessionId)` | 打开 AAW 会话供用户确认权限或回答问题。可在 `waitingForUser` 为真时给用户提供按钮 |
| `close(sessionId)` | 释放连接资源，保存会话的恢复编号 |

进程工具使用同名方法，例如 `aaw.call("agent", "send", { sessionId, text })`。进程应先完成 `initialize`，再创建 Agent 会话。每个事件携带 `cursor` 和 `turnId`。工具应及时保存需要留存的文本，事件缓冲只保留近期数据。遇到 `dropped` 时提醒进度有缺口。短时间内避免并行轮询。

## 红线

| 编号 | 级别 | 规定 | 怎么改 |
|---|---|---|---|
| R1 | block | id 创建后不可改 | 继续原工具就保持原 id；确实另起一个就在回复里说明这是新工具 |
| R2 | block | 不得引用远程 script/style（相对路径可以） | 把依赖源码内联进同一个 <script>/<style>，或把文件放进工具目录用相对路径引用 |
| R3 | block | 清单声明的动作必须都有实现 | 在 <script> 末尾写 window.aawActions = { … }，与界面按钮共用同一函数 |
| R4 | warn | 设置只能经 settingsSchema 声明 | 设置写进清单，代码读只读的 window.aawSettings |
| R5 | warn | 不得把密钥/口令写进 html | 改成设置项由用户填，或运行时让用户输入 |
| R6 | warn | 需要留存的数据走 window.aawStore | 用 await aawStore.set(k, v) / get(k) 保存需要持久化的数据 |
| R7 | warn | 不得写死 ≥800px 的宽度 | 用 width:100% + max-width，避免窄窗口横向溢出 |
| R9 | block | 不得改动或夹带平台框架与关键契约文件 | 工具包只保留 manifest.json、index.html、构建产物 app.js 或 bin/ 里的运行时，以及你自己写的源码；AGENTS.md / README.md / runtime 框架这些平台文件不该出现在包里，出现就删 |
| R10 | warn | 声明了 build 却没带 src/，别人拿到只有产物没法读 | 想让人读懂就把 src/ 一起带上；不想公开实现就不带——这只是提醒，平台不拦。运行只认 build.out |

## 自检（提交前逐条过）

- [ ] 交付的功能范围就是用户确认过的，没有私自加减
- [ ] 清单 `icon` 与工具核心功能语义匹配（1–2 个码位，未使用泛化装饰符号）
- [ ] 没有覆盖或伪造任何 `window.aaw*` 注入，也没有把内核框架文件带进工具包
- [ ] 清单里没有 `preload` 字段；带依赖时 `build.out` 指向的产物确实在目录里
- [ ] 如果声明了 `runtime`：`bin/` 里的可执行文件是用户自己放进去的（你生成不了二进制），并且确认过来源
- [ ] 脚本和样式以相对路径引用包内文件
- [ ] 界面只写在 `index.html`，清单的 `html` 字段留空
- [ ] 每个 action 在 `aawActions` 里都有同名函数，界面按钮复用同一函数
- [ ] 需要留存的数据走 `aawStore`；要跨工具共享才用 `aawStore.scope("shared")`
- [ ] 用到剪切板时是用户主动触发的，不是打开就偷偷读
- [ ] API Key / Token 走 `aawSecrets`，没有硬编码在 html 或 manifest 里
- [ ] 用到的宿主能力写进了 `requires.capabilities`，名称来自上面的宿主接口表
- [ ] 需要常驻或定时的话，在 `background` 里声明了，理由写得让人看得懂
- [ ] 空输入 / 超长输入 / 非法输入都有提示，不会白屏（代码里每个分支都有返回）
- [ ] 容器没有写死像素宽度，宽内容在 `overflow-x: auto` 的容器里滚动（渲染效果让用户在预览里确认）

## UI 视觉、排版、配色与图标规范

本模块约束工具界面的**布局排版、语义配色、功能图标与交互反馈**，确保工具在**右栏窄窗（360px）**与**独立窗口（880px+）**下均保持纯净、克制、零模板感。

### 1. 反 AI 模板感原则（Anti-Slop）

- **禁止廉价装饰**：严禁大面积蓝紫渐变横幅、发光霓虹边框、无意义悬浮阴影、或在标题/按钮/空状态里堆砌五颜六色 Emoji。
- **克制视觉重心**：每屏最多 **1 个主色实心按钮**（核心动作），其余操作一律退为次级描边或幽灵按钮。
- **工具即界面**：打开即见核心输入与操作区，不写营销式欢迎词或占半屏的说明卡片。

### 2. 图标与功能语义对齐（Icon Semantics）

#### 2.1 清单入口图标（`manifest.json` 的 `icon`）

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

#### 2.2 页面内操作图标（In-page SVG）

- 页面内部按钮图标统一使用**单色线性内联 SVG**（`viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"`），自动继承按钮文字色与明暗主题，禁止拿彩色 Emoji 充当操作图标。
- 图形必须贴合动作本意（复制=双叠方框、清空=垃圾桶/叉号、互换=双箭头、导入/导出=箭头与托盘、运行=三角/回车）。
- 纯图标按钮必须同时标注 `aria-label` 与 `title`，点击热区 `≥ 28×28px`。

### 3. 双视口排版与间距节奏（Layout & Typography）

- **流式主容器**：`width: 100%; max-width: 760px; margin: 0 auto; padding: clamp(12px, 2.5vw, 24px); box-sizing: border-box;`，严禁写死 `≥ 800px` 固定像素宽（R7）。
- **窄栏自适应（360px）**：默认单列流式布局；操作栏用 `display: flex; flex-wrap: wrap; gap: 8px;`；`< 560px` 自动纵向堆叠，`≥ 640px` 再按需双栏分屏；宽表格与长代码行独立包裹 `overflow-x: auto`，绝不撑出整页横向滚动条。
- **4px/8px 节奏与圆角**：间距仅取 `4 / 8 / 12 / 16 / 24px`；控件圆角统一 `6px–8px`，容器圆角 `10px–12px`。
- **字体分工**：正文用系统无衬线字体（最多 2 档字重：`400` 正文、`600` 标题/标签）；JSON、代码、哈希、时间戳、统计数字一律用等宽字体配 `font-variant-numeric: tabular-nums;`。

### 4. 语义配色令牌（Color Tokens）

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

### 5. 交互完备性与克制微动效（Interaction & Motion）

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

## 场景与抗压测试规范（Gherkin + 蒙特卡洛）

本模块约束工具交付前的自动化验证。所有测试脚本统一放在项目目录的 **`.aaw-tests/`** 下（平台安装运行快照与导出源码 ZIP 时会自动跳过该目录，不污染交付包）。

### 1. Gherkin 五类必测场景（Given / When / Then）

按工具复杂度编写可断言场景（轻工具覆盖核心与边界；多状态/持久化工具全量覆盖）：

1. **主路径（Happy Path）**：最高频核心输入产出准确结果；
2. **边界与畸形输入**：空串、纯空白、超长文本（`50 KB+`）、非法格式、中英混排 / Emoji / HTML 特殊字符（`<img onerror=...>` 等不得触发脚本执行）；
3. **取消与失败兜底**：`aawFiles.open()` 返回 `null`、接口报错/超时、`aawStore.set()` 超限抛错——均给出中文提示且**保留用户原输入**；
4. **持久化恢复**：写入 `aawStore` / `aawSecrets` 或变更 `aawSettings` 后重新初始化，状态准确还原；
5. **界面与 `aawActions` 同源幂等**：`window.aawActions.<id>(input)` 与界面按钮结果一致，同入参连续调用两次结果相同，且返回 `≤ 8 MB`。

```gherkin
Feature: 核心动作与边界保护
  Scenario: 正常输入产出预期结果且同源幂等
    Given 合法输入样本
    When 调用 window.aawActions.run 两次
    Then 两次输出一致且界面状态同步更新

  Scenario: 非法输入提示原因且不丢失原文
    Given 畸形输入样本
    When 触发执行动作
    Then 显示明确错误提示且输入框原文保留
```

### 2. 用户行为蒙特卡洛抗压（Monte Carlo Fuzzing）

使用**固定随机种子**（保证失败可 100% 复现）执行随机交互序列（轻工具 `60–100` 步，复杂工具 `200–500` 步）：

- **随机动作池**：随机注入边界文本、快速连点同一按钮（验证防重入）、异步执行中途切换模式/清空输入、随机组合 `aawSettings`、模拟重载恢复。
- **每步必检不变量（Invariants）**：
  1. `0` 未捕获同步异常、`0` 未处理 Promise 拒绝；
  2. 可见文本不出现 `undefined`、`NaN`、`[object Object]` 泄漏；
  3. `aawStore` 内数据始终可 JSON 序列化且总体积 `≤ 5 MB`；
  4. 任意 `aawActions` 在 `10 分钟` 内返回且体积 `≤ 8 MB`。

### 3. 执行方式（内置零依赖基座）

可直接使用技能目录的 `scripts/aaw-test-harness.mjs`（自带 `window.aaw*` 内存仿真、`runGherkin` 与固定种子 `runMonteCarlo`），在 `.aaw-tests/run.mjs` 中通过 `node .aaw-tests/run.mjs` 跑通全绿后再交付，并在回复末尾简要列出通过的 Gherkin 场景数、蒙特卡洛步数与随机种子。

## 性能与资源卫生自检

本模块约束工具的响应延迟、事件清理与持久化容量边界，防止高频输入卡顿或长期使用后存储写爆。

### 1. 主线程响应与大输入保护

- **实时计算必防抖**：搜索过滤、正则匹配、JSON/Markdown 实时预览对输入事件加 `120ms–220ms` 防抖。
- **大体量降级**：输入超过 `200 KB` 或列表超过 `500` 项时，切换为显式按钮触发、分页或仅渲染可见切片，禁止一次性拼接上万个 DOM 节点阻塞主线程。
- **动作时限与体积**：`window.aawActions` 必须在 **10 分钟内** 返回，单次返回 JSON **≤ 8 MB**（超大结果改为摘要 + 引导 `aawFiles.save` 导出文件）。

### 2. 定时器、订阅与句柄零泄漏

- **防重复注册**：`aawBus.on`、`aawFiles.onDrop`、`aawLifecycle.onSchedule` 仅在初始化阶段绑定一次，严禁写在渲染函数或点击回调内重复叠加。
- **句柄成对清理**：防抖/提示条 `setTimeout` 重置前先 `clearTimeout`；循环轮询 `setInterval` 切换或停止时必须 `clearInterval`；动态列表优先用父节点事件委托；`URL.createObjectURL` 用完即 `revokeObjectURL`。

### 3. `aawStore` 容量边界（单值 ≤ 256 KB / 总量 ≤ 5 MB）

- **历史条目定上限**：剪贴板历史、最近记录、日志缓存必须限制条数或总字节数（超出自动淘汰最旧项），防止积累后触发容量上限异常。
- **写入必兜底**：所有 `await aawStore.set(k, v)` 包裹 `try/catch`，捕获超限错误时给出清晰中文提示，不静默丢数据、不白屏；纯临时 UI 态放内存变量，不在每次按键时高频刷盘。



## 在普通会话里被要求做工具时

1. 先问一句"要不要在工具中心新建一个项目"——建项目会自带本规范与预览、安装链路，id 也由平台分配。
2. 如果用户只是要一段代码，就把 `manifest.json` 与 `index.html` 一起给出，并在结尾附上红线自检结果。此时 id 没人分配，按 manifest 一节的命名规则自拟，并明确告诉用户把这两个文件放进哪个目录。
3. 默认不要引入构建步骤：单文件 `index.html` 就够了。确实需要第三方库时走 L2：`npx esbuild src/main.js --bundle --format=esm --minify --outfile=app.js`，然后在清单里写 `build.out`。`preload.js` 仅用于旧包兼容。需要进程/原生模块时，明说"这一步要你自己把可执行文件放进 `bin/`"，不要假装能生成它。
