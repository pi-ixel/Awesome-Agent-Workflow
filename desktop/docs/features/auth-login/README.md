# 用户登录（内网 W3 SSO 对接 + 手动身份窗口）

Windows 上，W3 登录窗和所有会话的内嵌网页共用一个持久站点配置。升级时只迁移旧登录页适用的 Cookie；旧项目浏览器分区保留在原处。普通退出会删除适用于登录页和认证网关的 Cookie，成功后退出本地账号。设置中「清除全部浏览器数据」会清理当前共享站点配置并退出账号。工作台设置单独保存。

启动时先恢复本地登录态，再静默校验一次 W3 资料。校验失败时继续使用上次确认的姓名和当前登录态。校验发现新的 W3 主体时更新身份并提示，正在执行的会话和任务继续运行。空会话欢迎语只读展示姓名，缺姓名时使用通用欢迎语。侧栏在本次启动确认工号后异步加载黄页头像，等待或失败时显示姓名首字。

工作台恢复和个人工具库由同一 Windows 用户本机共用。升级后登记之前登录账号的工具库目录，已有安装记录、工具数据和加密密钥保存在原目录。登记失败时继续使用旧工具库，下次启动重试。

桌面客户端的用户身份能力：经企业 W3 SSO 认证获取登录身份（姓名 / 工号 /
唯一 ID）；未对接内网的构建直接呈现最小手动登录窗口。本目录是该功能的
设计与契约说明。

对接依据：GitHub Issue #247（2026-11 实机穿刺结论）——内网网关
**只认 W3 会话 Cookie**（`Authorization` / `x-auth-token` 等一律 401），
W3 cookie 由 `login.huawei.com` 下发（`Domain=.huawei.com`、SameSite=Lax），
前端 JS 跨站 fetch 带不上，必须由宿主进程（Rust）读 WebView cookie 后
转发。

## 功能形态

- 登录是**启动门槛**（App.tsx 的 `AuthGate`）：未登录时整棵工作台被
  全屏登录界面（`src/plugins/account/ui/LoginScreen.tsx`）替代；登录态随 localStorage
  持久化，下次启动自动恢复、直接进工作台。
- **SSO 主路径（构建内置时）**：端点与登录页内置在程序里
  （`src/plugins/account/sso/authConfig.ts`），不出现在任何界面。进入登录界面即**直接
  发起一次认证尝试**（每进程一次）：先开**隐藏**登录窗静默探测已有
  登录态——有持久 cookie 时一次轮询即无感恢复，全程无窗口闪烁；cookie
  未落地或已有 Cookie 被网关返回 401 拒绝时，唤起登录窗给用户操作（在窗口
  里完成 W3 登录即可，无需跳回）。弹窗显示后，校验失败时保留窗口继续等待。
  等待中可取消（同时撤下登录窗）；用户自行关登录窗视为放弃（回到登录
  界面，可重点重试，不报错）。**手动输入身份是兜底通道：默认不可见**
  （防止不耐烦的用户顺手点击、绕过统一身份认证）；认证失败立即出现，
  等待满 45s 也先亮出（`SSO_MANUAL_ENTRY_DELAY_MS`，轮询与登录窗不打断，
  给等不了的用户一个出口；总超时仍为 180s）。
- **手动身份窗口（未内置 / 点击手动入口）**：只要求输入两项——
  - 用户名：仅用于界面展示；
  - 工号：唯一区分身份（内部唯一 ID 由本机按工号分配固定 UUID，不展示）。
    端点、登录页、内部 UUID 等细节一律不暴露。
- 侧栏 footer 身份区（`SidebarFooter`）显示当前用户（姓名首字符头像 +
  用户名，悬停看工号），菜单提供「退出登录」。

## 配置（构建期固化）

```ts
// src/plugins/account/sso/authConfig.ts
export const SSO_ENDPOINT =
  "https://longriver.rnd.huawei.com/mateopenapi/rolex/matestoreauthservice/v1/users/validate";
export const SSO_LOGIN_URL = "https://login.huawei.com/login1";
```

- `SSO_ENDPOINT`：认证网关（成功返回扁平 JSON `{uid, givenName}`）；
  空 = 未对接（登录界面不出现 SSO 入口）。
- `SSO_LOGIN_URL`：W3 登录页（登录窗口加载用；**不带 redirect 参数**——
  本链路只需要 cookie 落地，不需要跳回）。
- 换环境（如 dev → 生产网关）时改本文件重新出包，UI / store / 传输层
  均不用改。

**自验通道**（不出现在 UI，仅开发自验）：内置为空时，向 localStorage
写入 `aaw-desktop.auth.sso-dev-endpoint.v1`（网关端点）与
`aaw-desktop.auth.sso-dev-login-url.v1`（登录页）可临时指定，免重新
出包。

## 登录链路（Issue #247）

```
LoginScreen（自动尝试/点击）
 └▶ account.loginWithSso（流程编排：独立登录窗口 + 轮询 + 超时）
     ├▶ host.account.ssoOpenLogin(loginUrl)
     │    Tauri: invoke sso_open_login —— 创建本轮专属的「隐藏」登录窗，
     │    WebView2 加载 W3 登录页；再次调用 = 唤起显示（幂等）
     ├▶ 循环（1.5s 间隔，总上限 180s）host.account.ssoPollLogin(endpoint)
     │    Tauri: invoke sso_poll_login ——
     │      按网关 URL 读取 Cookie，Windows 内置网关同时检查 W3 快照
     │      ├ cookie 为空        → { fetched: null }（前端唤起登录窗后继续轮询）
     │      ├ cookie 非空        → 全部拼进 Cookie 头调网关 → { fetched: {status, body} }
     │      └ 登录窗已不存在     → { windowClosed: true }（用户放弃，静默取消）
     │    dev-web bridge: POST /dev-bridge/sso-poll-login（Node 无 cookie，直调网关，
     │      只用于联调编排与连通性；demo（vitest）: scriptSsoLoginPoll 预置队列）
     ├▶ 2xx + 合法身份 → parseSsoIdentity → 持久化登录
     │   401 → 隐藏窗显示；弹窗显示后，校验失败继续轮询
     │   aaw://sso-closed → 立即取消对应登录尝试、恢复按钮
     └▶ 终态调用 host.account.ssoCloseLogin()，Host 卸载时兜底关窗
```

- **Rust / bridge 只做传输**：把 `{ windowClosed, fetched: { status, body } }`
  原文带回；非 2xx 不是传输错误（原文照带），只有连不通 / 超时 / 地址
  非法才报错。
- **契约解析只有一处**：`src/plugins/account/identity/identity.ts` 的 `parseSsoIdentity`，两条
  通路共用、vitest 直接可测。宿主返回形状经 `asSsoLoginPollWire` 守卫，
  绝不带病进入状态。
- Windows 内置网关优先使用 W3 快照的网关 Cookie，即使第一次原生读取为空也检查快照。
  快照超时（1 秒）、出错或没有网关 Cookie 时沿用原生结果。两份数据不合并，
  登录页或首页专属 Cookie 不会转发。仅保存实际通过网关校验的快照。

## Windows 企业网关代理规则（#1150）

交互登录和启动资料刷新共用原生轮询。保存前的 Cookie 轮换复核、浏览器会话变更校验、
静默续期也通过同一个 `fetch_with_cookie` 发起认证请求，各自保留原有超时和身份检查。
登录网页、续期导航和头像资源由 WebView2 负责，注销在本地清理登录态。

Windows 上，reqwest 的系统代理匹配器在 `NO_PROXY` 非空时忽略系统代理例外。
仅对内置 HTTPS 认证网关，在 Windows 手动代理开启、`NO_PROXY` 非空且没有显式
`HTTPS_PROXY` 或 `ALL_PROXY` 时，额外检查当前用户的 `ProxyOverride`。
精确域名、`*.域名`（子域边界）及其 `:443` 形式命中时，本次单独的网关客户端直连。
其余情形使用 reqwest 默认代理选择，不改进程环境、系统设置或其他服务的请求。
保留系统证书验证和禁止跟随重定向的限制，失败时不切换代理重发。

## 登录卡住时如何定位

进入工作台后在「帮助 → 打开诊断 → 日志」选择全部级别，搜索 `SSO`，按
`attemptId` 关联同一次尝试。无需开启 Debug。手动入口在 45 秒出现，提交
手动身份会取消企业认证，因此可能没有 180 秒超时记录。

| 通道                  | 字段和判断                                                                                                                                                                                               |
| --------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `auth`                | `phase` 标识准备、开窗、静默校验、显示窗口或交互校验。`polls` 是轮次，`elapsedMs` 是累计毫秒。结果变化时记录，重复等待约每 30 秒记录一次。                                                               |
| `sso-native` 读取结果 | `count` 为原生读取数量，读取异常为 null。`persistent` 为其中有过期时间的数量。`snapshot` 是快照状态，`snapshotHasHeader` 表示快照能否提供网关请求头。`source` 为 snapshot、native、none 或 read_failed。 |
| `sso-native` 会话范围 | 快照成功时，`profileHasAuth` 表示三个 W3 地址中发现已知认证标记，`gatewayHasAuth` 表示在网关范围内发现。前者为真、后者为假时检查作用域。两者都不能证明登录有效。                                         |
| `sso-native` 网关校验 | 查看 `httpStatus`、收到响应头的 `headersMs` 和整次请求的 `requestMs`。401 表示该次请求未获认可。无状态码时看 `failure`，区分请求构造、连接、超时、响应读取等错误。                                       |
| `auth` 结果           | `no_gateway_cookies` 表示没有可转发的 Cookie，`invalid_identity` 表示 2xx 但无法解析身份，`poll_failed` 表示轮询调用失败，`host_timeout` 表示宿主未按时返回。                                            |
| `w3-session`          | 保存失败影响后续会话恢复，不单独决定本次登录是否成功。                                                                                                                                                   |

网关日志的 `phase` 为 `poll`（通过 `attemptId` 关联登录或 `profile_refresh`）、
`save`（保存前复核）、`observe`（会话变化）或 `renew`（续期）。
`route.defaultWouldProxy` 表示默认匹配器是否会选择代理，非实测连接路径。
若为 true 且 `route.policy=windows_exception`，本次请求已按系统例外改为直连。
`reqwest_default` 表示保留默认选择。可结合 `explicitProxy`、`noProxyPresent`、
`manualEnabled`、`settingsReadable`、`windowsException` 判断原因，不记录代理地址和规则内容。

诊断只需提供时间、阶段、数量、状态码和耗时。不要分享 Cookie、身份信息或响应正文。
0.1.139 只能按时间查「SSO 登录 cookie 就绪」和「SSO 登录失败」等旧记录。
前者只证明原生读取非空，缺少这条记录不能直接判定 Cookie 丢失。
旧版可用 `pwsh -File ./scripts/inspect-sso-login.ps1` 只读筛选最近 24 小时的记录，
在桌面生成脱敏报告（无桌面路径时写入临时目录），不会自动上传。
自定义存储时用 `-LogDirectory` 指定数据目录下的 `logs/diagnostics`，用 `-Since` 指定起始时间。
若本机策略禁用脚本，直接在诊断窗口筛选即可。

## Rust 侧要点（src-tauri/src/sso_login.rs）

- 三个命令：`sso_open_login` / `sso_poll_login` / `sso_close_login`。
  cookie 读取用 tauri 2 自带的 `WebviewWindow::cookies_for_url`（含
  HttpOnly；**必须在 async 命令里调**——同步命令 / 事件回调会死锁，
  tauri 文档明示）。
- 登录窗口（label `sso-<attemptId>`）：`.visible(false)` 隐藏创建 + `.skip_taskbar(true)`，
  与主窗口共享同一 WebView2 环境（cookie 存储互通，登录一次落地）。
- TLS / 代理：Windows 走 reqwest `native-tls`（Schannel 系统证书库，
  内网自签链 `HWBPIT Enterprise CA` 装进系统库即可信）+ `system-proxy`
  特性（读系统代理）。
- 窗口事件（lib.rs）：SSO 窗口 CloseRequested 直接放行，Destroyed 事件通知
  主窗口结束对应登录尝试。主窗口销毁时回收剩余 SSO 窗口。
- capability 零改动：登录窗加载外部页且不 invoke 任何命令（未配置
  remote IPC，远端页面无 IPC 权限——刻意保持的最小权限）。

## SSO 接口契约

网关实测返回为扁平 JSON：

```json
{ "uid": "a00012345", "givenName": "张三" }
```

解析仍按宽容契约实现（防网关字段演进）：键匹配「小写 + 去下划线」，
别名覆盖 id（`uid` / `userId` / …）、姓名（`givenName` / `name` / …）、
工号、邮箱、部门；顶层没有身份字段时下探常见包裹层；强弱两轮锚点。
完整别名表见 `src/plugins/account/identity/identity.ts`（`ID_STRONG_ALIASES` 等常量）。网关
契约确定不变后可在此收敛为精确字段。

## 登录态有效期（Issue #247 §六，未验证项）

W3 会话 cookie 是 session 还是 persistent 尚未实机确认：

- **persistent**（有具体过期时间）→ 落地后跨进程有效，启动即无感恢复；
- **session**（进程级）→ 客户端关闭后失效，每次启动重新弹登录窗。

## 持久化

| key                                     | 内容                                                             |
| --------------------------------------- | ---------------------------------------------------------------- |
| `aaw-desktop.auth.v1`                   | 登录态和本机工具库目录标识 `{ version, user, toolLibraryOwner }` |
| `aaw-desktop.auth.dev-ids.v1`           | `{ 工号: 固定UUID }` 手动登录的内部唯一 ID 映射，退出登录不回收  |
| `aaw-desktop.auth.sso-dev-endpoint.v1`  | SSO 自验网关端点（仅内置为空时生效，开发用）                     |
| `aaw-desktop.auth.sso-dev-login-url.v1` | SSO 自验登录页地址（同上）                                       |

SSO 总等待上限 180s，轮询间隔 1.5s。原生 HTTP 请求上限 15s，前端单次宿主
调用等待上限 20s。交互期间持续校验失败时，总超时会显示最近一次校验错误。

## 测试

- Rust：`src-tauri/src/sso_login.rs`（端点校验、cookie 头拼接、回环
  HTTP 转发断言 Cookie 头 + 200/401 原文回传），`cargo test sso_login`。
- 契约：`tests/plugins/account/auth.test.ts`（别名 / 包裹层 / W3 实测契约 / 失败分支）。
- store：`tests/plugins/account/authStore.test.ts`（轮询编排：首询即成 / 唤起 /
  关窗取消 / 交互期间校验重试 / 宿主超时 / 取消代次与关窗 / 按工号固定 ID / 持久化回落）。
- UI：`tests/plugins/account/LoginScreen.test.tsx`（未内置时最小窗口、手动登录、
  内置时自动尝试与失败展示、App 接线冒烟）。
