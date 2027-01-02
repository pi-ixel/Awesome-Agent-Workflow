/**
 * 写给 AI 的手册（运行时版本）。
 *
 * 落点是工具项目里的 `AGENTS.md`——ACP agent 每个会话都会读它，所以它比"在
 * 聊天里贴一段提示词"可靠：用户关掉窗口、换台机器、下周再来，契约还在。
 *
 * 完整版在仓库 `skills/tool-dev/SKILL.md`（给人看、给技能安装器用）；这里是
 * 精简版，红线表由 `rules.ts` 生成，保证两边编号永远一致。
 */
import {
  platformFrameworkFiles,
  ruleGuidance,
  ruleIds,
  type RuleId,
} from "./rules.ts";
import { toolCapabilities, toolContractVersion } from "./contract.ts";
import {
  defaultGuideModuleDocs,
  guideModuleIds,
  type GuideModuleId,
} from "./skillAssets.ts";
import type { ToolViolation } from "../types.ts";

export { guideModuleIds, type GuideModuleId };

export interface GuideModulesConfig {
  readonly "ui-craft": boolean;
  readonly testing: boolean;
  readonly perf: boolean;
}

export const defaultGuideModules: GuideModulesConfig = {
  "ui-craft": true,
  testing: true,
  perf: true,
};

export interface GuideComposeOptions {
  readonly modules?: Partial<GuideModulesConfig>;
  readonly moduleDocs?: Partial<Record<GuideModuleId, string>>;
}

export interface ToolGuideContext {
  readonly id: string;
  readonly name: string;
}

function ruleTable(): string {
  return [
    "| 编号 | 级别 | 规定 | 怎么改 |",
    "|---|---|---|---|",
    ...ruleIds.map((id: RuleId) => {
      const entry = ruleGuidance[id];
      return `| ${id} | ${entry.level} | ${entry.rule} | ${entry.fix} |`;
    }),
  ].join("\n");
}

/**
 * 「平台框架」保留文件名清单，直接读校验器 R9 用的同一份常量。
 * 手册与代码共用一份数据，就不会出现"手册说不能改、校验器却不认"的漂移。
 */
function frameworkFileList(): string {
  return platformFrameworkFiles.map((name) => `\`${name}\``).join("、");
}

/**
 * 将独立模块文档拼进 `AGENTS.md` 时把标题降一级（`#` → `##`），代码块内部保持原样。
 */
function demoteModuleHeadings(markdown: string): string {
  const lines = markdown.trim().replace(/\r\n/g, "\n").split("\n");
  let inFence = false;
  return lines
    .map((line) => {
      if (/^```/.test(line)) {
        inFence = !inFence;
        return line;
      }
      if (!inFence && /^#{1,5}\s+/.test(line)) {
        return `#${line}`;
      }
      return line;
    })
    .join("\n");
}

function composeGuideText(
  coreBody: string,
  context: ToolGuideContext,
  options?: GuideComposeOptions,
): string {
  const resolvedModules: GuideModulesConfig = {
    ...defaultGuideModules,
    ...(options?.modules?.["ui-craft"] !== undefined
      ? { "ui-craft": options.modules["ui-craft"] }
      : {}),
    ...(options?.modules?.testing !== undefined
      ? { testing: options.modules.testing }
      : {}),
    ...(options?.modules?.perf !== undefined
      ? { perf: options.modules.perf }
      : {}),
  };
  const parts = [applyGuideContext(coreBody.trimEnd(), context)];
  for (const id of guideModuleIds) {
    if (!resolvedModules[id]) continue;
    const raw = options?.moduleDocs?.[id];
    const source = raw && raw.trim() ? raw : defaultGuideModuleDocs[id];
    parts.push(demoteModuleHeadings(source));
  }
  return `# ${context.name} · AAW 工具项目\n\n${parts.join("\n\n")}\n\n`;
}

/**
 * 工具项目的 AGENTS.md 正文。
 *
 * 核心契约始终存在；可选质量模块（UI 精修 / 场景与测试 / 性能自检）按 `options.modules`
 * 决定是否注入，默认全部开启，用户可在开发指导窗口按需取消勾选。
 */
export function toolGuide(
  context: ToolGuideContext,
  options?: GuideComposeOptions,
): string {
  return composeGuideText(guideBody(genericGuideContext), context, options);
}

/** `guideBody` 正文的第一句。从人读版里定位"写进 AGENTS.md 的那段"从哪开始。 */
export const GUIDE_BODY_ANCHOR = "你在一个 AAW 个人工具项目里工作";

/**
 * 从一份开发指导正文（指导窗口显示的那份）里提取"写进 AGENTS.md 的那段"。
 *
 * 人读版的结构是：给人看的开头几节 → `## 在项目里工作时` → `guideBody()`。
 * 后者以 `GUIDE_BODY_ANCHOR` 开头——从它截到结尾，就是一份与 AI 版同源的
 * 正文（占位符还是通用形态）。用户改过文档后，改到这段里的内容会跟着
 * 进 AGENTS.md；开头那些"怎么用指导窗口"的段落只属于窗口，不进 AGENTS.md。
 *
 * 定位不到锚点（用户删了那句、或结构大改）返回 undefined——调用方退回
 * 编译模板，绝不把一份被改坏的人读版直接塞给 AI。
 */
export function guideBodyFromDoc(doc: string): string | undefined {
  const index = doc.indexOf(GUIDE_BODY_ANCHOR);
  if (index < 0) return undefined;
  const body = doc.slice(index).trimEnd();
  // 完整正文有几千字；短于这个数只能是截断或残稿，不能当规范用。
  return body.length >= 200 ? body : undefined;
}

/** 把通用正文里的占位符换成具体项目。`split/join` 而不是正则：占位符是字面量。 */
function applyGuideContext(body: string, context: ToolGuideContext): string {
  return body
    .split("<工具 id>")
    .join(context.id)
    .split("<工具名>")
    .join(context.name);
}

/**
 * 按一份开发指导正文生成项目的 AGENTS.md。
 *
 * 有正文且能定位到项目段落 → 用它（用户改过的规范跟着生效），并按 `options`
 * 拼接已启用的专项模块；否则返回 undefined，调用方退回编译模板（`toolGuide`）。
 */
export function toolGuideFromDoc(
  doc: string,
  context: ToolGuideContext,
  options?: GuideComposeOptions,
): string | undefined {
  const body = guideBodyFromDoc(doc);
  if (body === undefined) return undefined;
  return composeGuideText(body, context, options);
}

/**
 * 人读版：工具中心里那份「开发指导」窗口的「总规范」正文。
 *
 * 与 `toolGuide()` 共用 `guideBody()`；其余三份专项模块（UI 精修 / 场景与测试 /
 * 性能自检）在窗口顶部各有独立标签页，可单独编辑，也可按需开关是否写入 `AGENTS.md`。
 */
export function toolGuideMarkdown(): string {
  return `# 工具开发指导

这份文档既是给人看的手册，也是平台写进工具项目 \`AGENTS.md\` 和 AI 技能目录的核心契约。顶部标签栏的「UI 精修」「场景与测试」「性能自检」三个专项模块可独立编辑，并可自由勾选是否注入 \`AGENTS.md\`（例如赶进度时可临时关闭测试模块）。

## 从这里开始

- **做一个新工具**：工具中心 →「开发工具」→ 写下需求 → 开始做。
- **改一个已有的**：同一个标签页里点项目的「继续开发」。
- **按需裁剪规范**：切换到「UI 精修」「场景与测试」「性能自检」标签，可开关「写入 AGENTS.md」控制 AI 默认执行哪些环节。
- **做完了**：面板会自动校验，通过后点「确认安装」。
- **不想让 AI 做**：项目目录里的 \`manifest.json\` 与 \`index.html\` 就是全部源码，直接改，改完点「我改完了，重新校验」。

## 在项目里工作时

${guideBody({ id: "<工具 id>", name: "<工具名>" })}
`;
}

/** 两个入口共用的正文：项目落点、清单结构、运行时能力、红线、交付流程。 */
function guideBody(context: ToolGuideContext): string {
  return `你在一个 AAW 个人工具项目里工作。工具 id 是 \`${context.id}\`，目录就是当前工作区。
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
| 个人留存 | 待办清单、随手记、常用配置、最近用过的输入（走 \`aawStore\`） |

它能读写系统剪切板、读写用户亲手选的文件、把数据留到下次打开和请求 HTTP/HTTPS 接口。声明后台用途后，还能常驻后台与弹提醒。需要第三方库时，把纯 JS 依赖打进一个 \`app.js\`（见下面「带依赖的工具」）。**不能**读任意本地路径、不能调用摄像头或录屏——平台把这些挡在沙箱外面，是为了让一个 ZIP 能在别人机器上直接装、直接跑。

技术上的边界：默认形态是自包含的 \`index.html\`（HTML/CSS/JS 都在里面），\`manifest.json\` 描述身份、动作、设置与能力。**要带纯 JS 依赖时多一个 \`app.js\` 构建产物**（源码放 \`src/\`，带不带随你）；**确实需要进程、原生模块或非 HTTP 协议时**才用 \`bin/\` 自带运行时，那条路会放弃沙箱。不是多页面站点。**必须至少声明并实现一个动作**（红线 R3）：界面上的按钮和 \`aawActions\` 里的函数是同一件事，人和 AI 走同一条路。

## 项目结构

- \`manifest.json\`：身份、动作、设置、能力声明（**你主要编辑它**；\`html\` 字段留空）
- \`index.html\`：界面入口，运行时**以它为准**（**你主要编辑它**；界面只写这一处，不要同时写进清单的 html 字段）
- \`app.js\`：可选，L2 的构建产物。清单里写 \`"build": { "out": "app.js" }\`
- \`src/\`：可选，你的源码。平台不读它、不校验它，带不带由你决定
- \`bin/\`：可选，L3 的运行时（可执行文件 + 它自己的依赖）。清单里写 \`"runtime": { "kind": "process", … }\`
- \`NOTES.md\`：可选，写设计取舍
- \`.aaw-tests/\`：可选，存放本地自动化测试脚本。**安装运行副本与导出源码 ZIP 时平台会自动跳过它**，只留在开发目录里供迭代回归
- \`AGENTS.md\`：本文件，平台生成；你没有它也不许自己新建（见下节 R9）
- \`.aaw-project.json\`：平台记录的创建身份（创建这个工具时的 \`id\`）。**不要删、不要改，也不要把它带进导出的包**——R1 靠它判断 \`id\` 有没有被改过；导出时平台会自动跳过它

## 带依赖的工具

### 先用 L2：把纯 JS 依赖打进 app.js（推荐）

需要 npm 上的纯 JS 库（\`exceljs\`、\`marked\`、\`sql.js\` 这类）时：

1. 在工具目录里 \`npm install exceljs\`。
2. 源码写在 \`src/main.js\`，然后打一次包：

\`\`\`bash
npx esbuild src/main.js --bundle --format=esm --minify --outfile=app.js
\`\`\`

3. \`manifest.json\` 里写：

\`\`\`json
"build": { "entry": "src/main.js", "out": "app.js", "command": "npm run bundle" }
\`\`\`

4. \`index.html\` 里用 \`<script type="module" src="./app.js"></script>\` 引进去。

**三个键的地位不一样，别记混**：\`out\` 是运行时的唯一依据（它必须存在，否则装不上）；\`entry\` / \`command\` 只是"我是怎么构建的"的作者备注，平台不读取、不执行、也不检查对应文件在不在。

\`\`\`js
// src/main.js
import ExcelJS from "exceljs";

export async function buildSheet(rows) {
  const book = new ExcelJS.Workbook();
  const sheet = book.addWorksheet("导出");
  sheet.addRows(rows);
  return book.xlsx.writeBuffer();
}
\`\`\`

**L2 能覆盖什么**：Excel / CSV、Markdown 渲染、加密与签名（\`crypto.subtle\`）、
SQLite（\`sql.js\` 的 WASM 版）、图像处理（canvas + WASM）、重计算（Web Worker）、
HTTP 请求（\`fetch\`）。**代价**：作者要会跑一条命令。脚手架可以预置
\`npm run bundle\`；AI 生成时也会把这条命令写好。

\`src/\` 带不带是你的自由：愿意公开就把源码放在里面，不愿意就只发 \`app.js\`——
红 R10 只会给一条提醒，不影响安装与运行。

### 真的需要进程时：L3（\`bin/\`）

只有下面四条满足其一才允许用：

1. 要用**原生模块**（\`.node\` 文件）；
2. 要**非 HTTP 协议**：TCP / UDP / SSH / 数据库直连；
3. 要**不受对话框约束的文件系统**：遍历、监听、批量改写；
4. 要**真正无窗口的常驻进程**（普通工具的 \`keepAlive\` 只是"窗口隐藏"）。

\`\`\`
<工具目录>/
├── manifest.json
├── index.html          ← 可选。纯后台工具可以没有
└── bin/
    ├── run.exe         ← 你自带的运行时 + 依赖，平台不认识它是什么
    └── ...
\`\`\`

\`\`\`json
"runtime": { "kind": "process", "entry": "bin/run.exe", "protocol": 1 }
\`\`\`

进程用 **NDJSON over stdio** 与宿主通信（一行一条 JSON，和 MCP / LSP 同一个形态，
\`echo '{...}' | ./bin/run\` 就能手工调试）：

| 方向 | 方法 | 参数 | 返回 |
|---|---|---|---|
| 宿主→工具 | \`initialize\` | \`{ protocol, capabilities }\` | \`{ protocol, actions: [...] }\` |
| 宿主→工具 | \`invoke\` | \`{ action, input }\` | \`{ ok: true, value }\` 或 \`{ ok: false, error }\` |
| 宿主→工具 | \`event\` | \`{ topic, payload }\` | 无（通知） |
| 宿主→工具 | \`shutdown\` | — | 进程自行退出 |
| 工具→宿主 | \`aaw.call\` | \`{ cap, fn, args }\` | \`{ ok, value }\` |
| 工具→宿主 | \`aaw.emit\` | \`{ topic, payload }\` | 无 |

**动作语义与页面载体完全一致**：10 分钟超时、返回 ≤ 8 MB、同一输入重复调用结果相同。
所以工具中心、启动器、AI 调用、导出校验对你用哪种载体一无所知。

**三条硬限制，缺一条它就变成纯负资产**：

- **显式声明**：\`runtime.kind === "process"\`。验收时平台会出一条提示，说明"打开这个工具会启动独立进程，它以你的身份运行"，并把 \`bin/\` 里的文件逐个点名——来源由用户自己确认。
- **体积单列**：\`bin/\` 不计入 4 MB 源码限额。工具 ZIP 导入和导出均受 128 MB 整包限额约束，也检查解压后体积。
- **入口必须真的在**：清单写得出 \`bin/run.exe\`，但写清单不等于有那个文件。验收前平台会按磁盘查一遍，入口不存在直接拦下（装上也打不开）；存在就把 \`bin/\` 里的文件点名给用户看，让他自己确认来源。

L3 里 \`store\` / \`sharedStore\` / \`secrets\` / \`settings\` 这四项**必须走宿主**
（\`aaw.call("store", …)\`）——数据的所有权在平台，自己写等于卸载时清不掉。

## 什么是内核、哪些不许改（R9）

工具由两部分组成：**你写的工具自己**，和平台提供的**内核**。内核指工具运行依赖、但不属于工具包的一切，具体是：

- 工具窗口的 \`aaw-tool://\` 协议、CSP 沙箱、独立 origin；
- 下面「运行时能力」一节列出的全部 \`window.aaw*\` 注入入口；
- 平台生成的契约文件：项目里的 \`AGENTS.md\`、导出 ZIP 里的 \`README.md\`；
- \`manifest.json\` 的字段名、\`schemaVersion\`、\`id\` 规则，以及「界面以 \`index.html\` 文件为准」这些约定。

内核由每台机器上的宿主在运行时提供（桌面端的 Rust 工具载体），**严禁修改、伪造或绕过**：

- 不要覆盖或伪造任何 \`window.aaw*\` 注入；
- 不要把内核文件复制、改写进工具包，也不要另造同名文件（保留名清单：${frameworkFileList()}）；
- 不要在 html 里写死本机绝对路径或 \`file://\` 地址来替代内核入口——要访问外部资源走 \`aawFiles.open\` 让用户当场选；
- 不要在代码里判断宿主版本或写"为未来版本兼容"的分支，内核怎么演进是平台的事。

改了内核的工具等于绑死一台机器、一个宿主版本，别人导入后要么装不上要么行为不一致（校验器 R9 会拦下夹带内核文件与写死本机路径的包）。

**你能改的**：\`manifest.json\` 里的字段值（\`id\` 除外）、\`index.html\` 的全部内容、自己写的附加源码与 \`NOTES.md\`。仅此而已——其余都是内核的事。

## manifest.json

\`\`\`json
{
  "schemaVersion": 1,
  "id": "${context.id}",
  "name": "${context.name}",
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
\`\`\`

- **必填**：\`schemaVersion\`（固定 1）、\`id\`、\`name\`（不超过 60 字）、\`version\`，以及界面本身（写在 \`index.html\`）。其余字段全部可选。
- \`id\`：项目里已经定好，**不要改**（R1）。平台在项目目录的 \`.aaw-project.json\` 里记着它创建时的值，改清单里的 \`id\` 会被校验拦下（真要换身份，用「开发工具」列表里的「改名」，它会连目录和会话记录一起改）。命名规则：小写字母或数字开头，只能含小写字母、数字、点和短横，最长 64（如 \`json-formatter\`）。新建工具时按此规则自拟。
- \`html\`：**项目里留空即可**——运行时以 \`index.html\` 文件为准，界面只写 index.html 一处，避免两份不同步。只有在没有项目目录、直接交付一个 JSON 包时，才把整页 HTML 转义进这个字符串（引号、换行、反斜杠都要转义，手写极易错，建议用脚本生成）。
- \`version\`：使用三段数字，例如 \`1.0.0\`。开发工坊更新已有工具时，作者预先填写的更高版本会保留。沿用当前版本时，平台为有变化的内容递增补丁号，并同步到项目清单。
- \`icon\`：可选，**1–2 个 Unicode 码位**的字形，**必须与工具核心功能直接对应**（例如 JSON/结构化用 \`{}\`、搜索正则用 \`🔍\`、表格统计用 \`📊\`、时间定时用 \`⏱\`、笔记速记用 \`📝\`、剪贴板用 \`📋\`、加解密哈希用 \`🔐\`、接口网络用 \`🌐\`、文件批处理用 \`📂\`、颜色图像用 \`🎨\`、计算换算用 \`🧮\`）。严禁所有工具千篇一律填 \`🔧\`/\`⚡\`/\`✨\`，也严禁填图片 URL、SVG、文件路径或超过 2 码位的复合 ZWJ Emoji（如 \`🛠️\` 会被校验忽略并退回名称首字）。发布前在预览标题、工具中心与启动器核对图标与功能是否一眼可辨。
- \`actions\`：可选，声明 AI 能调用的具体功能。\`id\` 用有意义的英文动词短语，\`description\` 写清处理什么输入、返回什么结果，以及是否会写入文件、覆盖数据或发送请求。用 \`inputSchema\` 列出参数及必填项。发布前展开预览中的「AI 动作」，逐项核对用途和字段。
- \`settingsSchema\`：可选。\`type\` 只能是 text / number / boolean / select；select 的 \`options\` 是 \`{ "label": "显示名", "value": "值" }\` 数组。
- \`background\`：可选。声明常驻/定时才写：\`{ "reason": "剪切板历史", "schedule": true }\`（\`schedule\` 省略表示只常驻不定时）。
- \`build\`：可选，L2 的构建声明：\`{ "entry": "src/main.js", "out": "app.js", "command": "npm run bundle" }\`。**运行只认 \`out\`**；\`entry\` / \`command\` 是给人看的备注，平台不读、不执行、不检查文件是否存在。
- \`runtime\`：可选，L3 的进程声明：\`{ "kind": "process", "entry": "bin/run.exe", "protocol": 1 }\`。\`entry\` 必须在 \`bin/\` 内。**这个文件不可能由你生成**：可执行文件要用户自己放进 \`bin/\`。入口不存在时验收会拦下（缺件），存在时平台会把 \`bin/\` 里的文件点名给用户确认。
- \`author\` / \`source\`：可选，作者名与来源链接，分享别人的包时用于判断可信度。

自包含的新工具只需要 \`index.html\`。纯 JS 依赖使用 \`build\`，需要 Node 内置能力或原生模块时使用进程载体。旧包的 \`preload\` 可通过兼容桥接加载随包分发的纯 JavaScript CommonJS 依赖。

## 运行时能力

下面每一项在两种载体里都有，只是调用方式不同：页面载体（L1/L2）注入到 \`window\`；
进程载体（L3）走 \`aaw.call(能力名, 方法, 参数)\`。**动作语义完全一致**——10 分钟超时、
返回 ≤ 8 MB、同一输入结果相同。

**下行**（宿主 → 工具，注入到 \`window\` 上）：

1. \`window.aawSettings\` — 只读设置对象，键是 settingsSchema 的 id。**L3 必须走宿主**（\`aaw.call("settings", "read")\`）：设置存在工具中心的库里，自己读那一份用户改不了。
2. \`window.aawStore\` — \`await set(k,v) / get(k) / delete(k) / keys()\`，按工具+用户隔离、**跨重启保留**；单值 ≤ 256 KB、整个工具 ≤ 5 MB，超限 \`set\` 会抛错（先清理再写）。\`aawStore.scope("shared")\` 是用户级共享区：多个工具能看到同一份数据，适合"A 工具产出、B 工具消费"。**L3 必须走宿主**：自己写文件卸载时清不掉。
3. \`window.aawFiles\` — \`await open({ accept, multiple, directory, binary })\`：
   - 默认返回 \`{ name, path, size, text }\`，取消返回 \`null\`；
   - \`multiple: true\` 返回数组（最多 32 个）；
   - \`directory: true\` 返回 \`{ name, path, isDirectory: true, entries: [{ name, isDirectory }] }\`，只列顶层、最多 200 条；
   - \`binary: true\` 返回 \`bytes\`（ArrayBuffer，上限 32 MB）而不是 \`text\`；
   - \`await save(name, data)\`：\`data\` 可以是字符串或 ArrayBuffer，上限 8 MB；
   - \`onDrop(list => …)\`：用户把文件拖进窗口时触发，每项带 \`token\`，用 \`await aawFiles.read(token)\` 取内容。
4. \`window.aawClipboard\` — \`readText()\` / \`writeText(text)\`（上限 1 MB）；\`readImage()\` 返回 \`{ png: ArrayBuffer } | null\`；\`writeImage(bytes)\` 写图片。写入不需要用户手势，读取仍要遵守下面的时机规则。
5. \`window.aawSystem\` — \`info()\` 给 \`{ platform, arch, osVersion, cpus, totalMemory, freeMemory, homedir, tmpdir }\`；\`disk()\` 给 \`{ total, free }\`。**只读白名单**，没有进程列表、没有环境变量全集。
6. \`window.aawSecrets\` — \`set(k,v) / get(k) / delete(k)\`，走系统加密存储（Windows DPAPI / macOS 钥匙串），**不落明文**。API Key、Token 放这里，不要写进 html 或 \`aawStore\`。**L3 必须走宿主**：系统加密只有宿主有。
7. \`window.aawLifecycle\` — \`notify(title, body)\` 弹系统通知；\`keepAlive({ reason })\` 声明常驻——**声明后**用户关窗只是隐藏、进程继续，可从托盘或工具中心「⋯ → 停止后台运行」彻底停掉；**不声明 keepAlive 的工具，关窗就是退出**。\`schedule(seconds)\` 定时唤醒（至少 60 秒，更小会失败）配 \`onSchedule(cb)\` 收回调。常驻与定时必须在清单 \`background\` 里声明（格式见 manifest 一节），否则视为未申请——\`reason\` 写清楚为什么需要常驻，别把常驻当成用户看不见的事。
8. \`window.aawContext\` — \`selection\`（唤起时可用的文本，没有就是空串）、\`origin\`（\`hotkey\` / \`launcher\` / \`action\`）、\`probe()\` 主动再取一次。需要它就在清单写 \`"needsSelection": true\`。
9. \`window.aawBus\` — \`emit(topic, payload)\` / \`on(topic, cb)\`，工具之间在线广播，**不保留历史**（对方不在线就收不到）。
10. \`window.aawAgent\` — 使用用户在 AAW 中配置的 Agent。要使用它，须在清单的 \`requires.capabilities\` 中显式声明 \`"agent"\`。

**上行**（工具 → 宿主）：

11. \`window.aawActions\` — \`{ [actionId]: async (input) => 结果 }\`，界面上按钮必须调用同一个函数；10 分钟内返回、结果 ≤ 8 MB、幂等（同一输入重复调用结果相同，平台在用户重试时会再次调用）。进程载体的动作在 \`initialize\` 的返回里声明，收到 \`invoke\` 时回 \`{ ok, value }\`。

补充规则：

- 页面可以直接请求 HTTP/HTTPS 接口和加载远程图片、媒体资源，遵循浏览器的跨域和证书规则。脚本与样式使用工具包内的文件。
- \`requires\`：\`{ "contract": ${toolContractVersion}, "capabilities": [...] }\` 说明最低要求，宿主不满足时会显示说明页。能力名取自宿主接口表（${toolCapabilities.map(({ name }) => name).join("、")}）。**当前契约代际是 ${toolContractVersion}。**
- 分清两种「记住」：\`settingsSchema\` 是用户在工具中心能改的配置（代码里经 \`aawSettings\` 只读）；\`aawStore\` 是工具自己记的状态，用户看不见，不要拿来当设置项（R4）。
- 密钥的推荐路径：运行时让用户输入一次 → \`aawSecrets.set\` 存下 → 以后 \`aawSecrets.get\`。不要写进 html、清单或 \`aawStore\`（R5）。
- \`navigator.clipboard\` 也能用，但它要求用户手势、在 AI 执行的动作里拿不到；优先用 \`aawClipboard\`。
- \`localStorage\` 也能用，但是否保留取决于 WebView 的资料目录，不属于 AAW 工具备份或迁移的数据。需要留存或迁移时使用 \`aawStore\`（R6）。
- 读剪切板只在用户点击或动作被显式调用时做，不要在页面一加载就静默读取。
- 布局不要给容器写死固定像素宽度：用 \`width:100%\` + \`max-width\`。红线 R7 查的是 ≥800px 的写死宽度，但任何写死宽度在窄窗口（最小约 360px）都会坏；宽内容（表格、代码行）放进自身 \`overflow-x: auto\` 的容器里滚动，不要撑破页面。

## 工具调用 Agent

清单写入 \`"requires": { "capabilities": ["agent"] }\` 后，工具可以直接新建或恢复自己的 Agent 会话。在用户主动开始任务时调用 \`aawAgent.create()\`。Agent 在工具专用目录运行，使用 AAW 已配置的 Agent 和连接池，工具提交的消息会交给该 Agent。开发预览里可检测入口，安装后在桌面版验证完整的会话创建和续聊流程。

| 页面接口 | 结果或用途 |
| --- | --- |
| \`create()\` | 新建会话，返回 \`{ sessionId, cursor }\` |
| \`resume(sessionId)\` | 恢复本工具此前保存的会话。Agent 须支持恢复。以返回的游标开始读，本次连接不重放旧事件 |
| \`send(sessionId, text)\` | 向同一会话发下一轮消息，返回 \`{ turnId }\`。当前轮结束后才能继续发送 |
| \`events(sessionId, cursor)\` | 返回 \`{ events, cursor, dropped, activeTurnId, waitingForUser }\`，用返回的游标继续读取。事件包括文本片段、工具进度、告警和轮次结局 |
| \`cancel(sessionId)\` | 取消当前轮，保留会话供下一轮使用 |
| \`show(sessionId)\` | 打开 AAW 会话供用户确认权限或回答问题。可在 \`waitingForUser\` 为真时给用户提供按钮 |
| \`close(sessionId)\` | 释放连接资源，保存会话的恢复编号 |

进程工具使用同名方法，例如 \`aaw.call("agent", "send", { sessionId, text })\`。进程应先完成 \`initialize\`，再创建 Agent 会话。每个事件携带 \`cursor\` 和 \`turnId\`。工具应及时保存需要留存的文本，事件缓冲只保留近期数据。遇到 \`dropped\` 时提醒进度有缺口。短时间内避免并行轮询。

## 红线

${ruleTable()}

## 自检（提交前逐条过）

- [ ] 交付的功能范围就是用户确认过的，没有私自加减
- [ ] 清单 \`icon\` 与工具核心功能语义匹配（1–2 个码位，未使用泛化装饰符号）
- [ ] 没有覆盖或伪造任何 \`window.aaw*\` 注入，也没有把内核框架文件带进工具包
- [ ] 清单里没有 \`preload\` 字段；带依赖时 \`build.out\` 指向的产物确实在目录里
- [ ] 如果声明了 \`runtime\`：\`bin/\` 里的可执行文件是用户自己放进去的（你生成不了二进制），并且确认过来源
- [ ] 脚本和样式以相对路径引用包内文件
- [ ] 界面只写在 \`index.html\`，清单的 \`html\` 字段留空
- [ ] 每个 action 在 \`aawActions\` 里都有同名函数，界面按钮复用同一函数
- [ ] 需要留存的数据走 \`aawStore\`；要跨工具共享才用 \`aawStore.scope("shared")\`
- [ ] 用到剪切板时是用户主动触发的，不是打开就偷偷读
- [ ] API Key / Token 走 \`aawSecrets\`，没有硬编码在 html 或 manifest 里
- [ ] 用到的宿主能力写进了 \`requires.capabilities\`，名称来自上面的宿主接口表
- [ ] 需要常驻或定时的话，在 \`background\` 里声明了，理由写得让人看得懂
- [ ] 空输入 / 超长输入 / 非法输入都有提示，不会白屏（代码里每个分支都有返回）
- [ ] 容器没有写死像素宽度，宽内容在 \`overflow-x: auto\` 的容器里滚动（渲染效果让用户在预览里确认）
`;
}

/**
 * 装进 agent 技能目录的 `SKILL.md` 的公共骨架：frontmatter + 正文 + 尾段。
 *
 * 正文来源有两个：编译模板（`toolGuideSkill`）与用户改过的开发指导副本
 * （`toolGuideSkillFromDoc`）——骨架共用，两边只有正文不同，不会出现
 * "同一个技能文件两种格式"。
 */
function skillDocument(body: string): string {
  return `---
name: tool-dev
version: "1.0.0"
description: 在 AAW 平台上开发个人工具的完整规范。当用户说"我想要一个能……的工具"、需要新建或修改工具项目、或工具校验失败需要修复时使用。包含需求对齐、项目结构、清单字段与功能语义图标、宿主接口、内核约束（R9）、红线及已启用的质量模块规范。
---

${body}

## 在普通会话里被要求做工具时

1. 先问一句"要不要在工具中心新建一个项目"——建项目会自带本规范与预览、安装链路，id 也由平台分配。
2. 如果用户只是要一段代码，就把 \`manifest.json\` 与 \`index.html\` 一起给出，并在结尾附上红线自检结果。此时 id 没人分配，按 manifest 一节的命名规则自拟，并明确告诉用户把这两个文件放进哪个目录。
3. 默认不要引入构建步骤：单文件 \`index.html\` 就够了。确实需要第三方库时走 L2：\`npx esbuild src/main.js --bundle --format=esm --minify --outfile=app.js\`，然后在清单里写 \`build.out\`。\`preload.js\` 仅用于旧包兼容。需要进程/原生模块时，明说"这一步要你自己把可执行文件放进 \`bin/\`"，不要假装能生成它。
`;
}

/** 占位上下文：技能目录面向"还没建项目的会话"，id 与名字保持通用形态。 */
const genericGuideContext: ToolGuideContext = {
  id: "<工具 id>",
  name: "<工具名>",
};

/** 编译模板版。 */
export function toolGuideSkill(options?: GuideComposeOptions): string {
  return skillDocument(toolGuide(genericGuideContext, options));
}

/**
 * 按一份开发指导正文生成技能目录的 `SKILL.md`。
 *
 * 用户改过指导窗口的正文或模块开关后，普通会话里 AI 做工具也按同一配置生效。
 */
export function toolGuideSkillFromDoc(
  doc: string | undefined,
  options?: GuideComposeOptions,
): string {
  const body =
    (doc ? toolGuideFromDoc(doc, genericGuideContext, options) : undefined) ??
    toolGuide(genericGuideContext, options);
  return skillDocument(body);
}

/** 用户描述需求后发给会话的第一条消息：用户原话 + 落点指引，不夹带技术细节。 */
export function briefMessage(brief: string, context: ToolGuideContext): string {
  return `我想做一个工具：${brief}

项目已经建好了（id: \`${context.id}\`），请先读项目里的 AGENTS.md，然后在当前目录里写 \`manifest.json\` 和 \`index.html\`。
先说明你打算怎么做，再动手。`;
}

/** 校验失败时回灌给会话的消息：只带必须修与建议，AI 照着改。 */
export function repairMessage(problems: readonly ToolViolation[]): string {
  const lines = problems.map((problem) => {
    const where = problem.where ? `（${problem.where}）` : "";
    return `- [${problem.ruleId}][${problem.level === "block" ? "必须修" : "建议"}]${where} ${problem.message}\n  改法：${problem.hint}`;
  });
  return `平台校验没通过，请按下面逐条修改后继续（不要删功能，改实现方式即可）：\n\n${lines.join("\n")}`;
}

/** 校验通过的收尾消息。 */
export function acceptedMessage(tool: {
  readonly name: string;
  readonly version: string;
}): string {
  return `校验通过：${tool.name} v${tool.version} 已生成预览，等用户验收。`;
}

export type ToolRefinementKind = "ui-polish" | "test-harden" | "perf-audit";

export interface CustomRefinementSkill {
  readonly name: string;
  readonly path?: string;
}

/** 工坊一键专项优化的结构化指令：发给当前工具项目的会话。 */
export function refinementMessage(
  kind: ToolRefinementKind,
  context: ToolGuideContext,
  skillDir?: string,
  customSkill?: CustomRefinementSkill,
): string {
  const label =
    kind === "ui-polish"
      ? "UI 精修"
      : kind === "test-harden"
        ? "全场景与抗压测试"
        : "性能与资源自检";
  if (customSkill && customSkill.name.trim()) {
    const skillRef = customSkill.path
      ? `\`${customSkill.path}/SKILL.md\``
      : `技能 \`${customSkill.name}\``;
    return `请优先读取并严格遵循用户指定的个人技能「${customSkill.name}」（${skillRef}），对当前工具「${context.name}」（id: \`${context.id}\`）执行 **${label}**。
要求：
1. 按该个人技能的规范与流程完成优化或验证；
2. 不破坏工具项目 \`AGENTS.md\` 中的平台红线（R1–R10）与 \`window.aaw*\` 契约；
3. 如有测试脚本，请放在 \`.aaw-tests/\` 下（平台安装与导出时会自动忽略）；
4. 完成后在回复末尾给出改动与验证摘要。`;
  }
  const asset = (relativePath: string) =>
    skillDir
      ? `\`${skillDir}/${relativePath}\``
      : `\`tool-dev\` 技能目录的 \`${relativePath}\``;
  if (kind === "ui-polish") {
    return `请先读取参考卡 ${asset("references/ui-craft.md")}，然后对当前工具「${context.name}」（id: \`${context.id}\`）做一次 **UI 精修**：
1. **图标语义对齐**：核对 \`manifest.json\` 的 \`icon\`（1–2 个 Unicode 码位）是否准确表达本工具核心功能，拒绝泛化装饰符号；页面内按钮图标统一用单色线性内联 SVG（\`stroke="currentColor"\`），不堆砌彩色 Emoji，纯图标按钮补齐 \`aria-label\` 与 \`title\`。
2. **双视口排版**：确保右栏窄窗（360px）不横向溢出、操作栏自然折行，独立宽窗（880px+）行宽与留白克制（4px/8px 间距节奏）；宽表格/代码区独立 \`overflow-x: auto\`，数值与代码用等宽字体配 \`tabular-nums\`。
3. **语义配色与交互七态**：收敛为「1 主色 + 中性灰阶 + 3 状态色」并支持 \`prefers-color-scheme\` 明暗自适应；补齐 Hover / Active / Focus-visible / Loading / Disabled / Empty / Error 七态与 140–200ms 过渡（尊重 \`prefers-reduced-motion\`），高频操作配快捷键与复制即时反馈。
改完后保持全部红线通过，并在回复末尾给出改动摘要。`;
  }
  if (kind === "test-harden") {
    return `请先读取参考卡 ${asset("references/testing-gherkin-mc.md")} 与标准测试基座 ${asset("scripts/aaw-test-harness.mjs")}，然后对当前工具「${context.name}」（id: \`${context.id}\`）执行 **全场景与抗压测试**：
1. 在 \`.aaw-tests/\` 下编写并运行 **Gherkin 场景测试**（覆盖主路径、空/超长/非法/特殊字符边界、异常取消、持久化恢复、\`window.aawActions\` 与按钮同源幂等）。
2. 运行 **用户行为蒙特卡洛模拟**（固定随机种子，至少 100 轮随机点击/连点防重入/乱序切换/极端输入），断言 0 未捕获异常且核心状态不变量成立。
3. 直接修复测试暴露出的所有问题并重跑至全绿；测试脚本保留在 \`.aaw-tests/\`（平台打包会自动忽略），回复末尾附「质量交付卡」（场景数、蒙特卡洛轮数/种子/异常数、修复项）。`;
  }
  return `请先读取参考卡 ${asset("references/perf-hygiene.md")}，然后对当前工具「${context.name}」（id: \`${context.id}\`）做一次 **性能与资源自检**：
1. **防阻塞**：高频输入（搜索/格式化/正则等）加防抖，大文本/大列表避免一次性拼接大量 DOM 节点，确保 \`aawActions\` 10 分钟内返回且结果 ≤ 8 MB。
2. **防泄漏**：检查 \`setInterval\`/\`setTimeout\`、\`aawBus.on\`、\`aawFiles.onDrop\` 与动态列表事件监听，避免重复绑定或未清理。
3. **存储安全**：\`aawStore\` 写入包裹 \`try/catch\`，历史类数据设上限防止触达 256 KB 单值 / 5 MB 总量报错，超限时给出清晰中文提示。
修复发现的问题后，在回复末尾给出自检与优化摘要。`;
}
