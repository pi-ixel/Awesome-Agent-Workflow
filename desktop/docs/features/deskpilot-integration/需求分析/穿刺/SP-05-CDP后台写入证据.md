# SP-05 共管浏览器 CDP、隔离与调用效率

## 1. 结论

DeskPilot 拥有的共管 Chromium 实例可以通过受控 CDP 完成大范围无抢占网页操作。最终完整矩阵中，SPA、中文填值、选择、滚动、跨源 iframe、显示缩放、后台标签和独立 profile 均完成；前台窗口、指针与剪贴板序列号保持不变。

产品只能暴露导航、观察、元素点击、填值、选择、滚动、等待等语义命令及明确读回，不开放任意 `Runtime.evaluate`、原始 CDP 或默认用户 profile。实验脚本使用脚本是为了验证通道上限，不是产品接口建议。

## 2. 最终实测结果

| 场景 | 直接结果 | 单步耗时 |
| --- | --- | ---: |
| SPA 点击 | `count=1`，URL 局部更新 | 11.150 ms |
| 中文填值与选择 | `DP_CDP_中文`、选项 `b` | 1.143 ms |
| 滚动 | `scrollY=1497`，底部按钮进入视口 | 3.076 ms |
| 跨源 iframe | 直接绑定 `type=iframe` target，`FRAME_OK`，origin 为 `http://localhost:8766` | 2.789 ms |
| 显示缩放 | devicePixelRatio 1→2，DOM 几何读回有效 | 4.732 ms |
| 后台标签写入 | 新标签标题正确，隐藏主标签写入成功，`visibilityState=hidden` | 133.212 ms |
| Canvas 边界 | AX 只有无子节点 Canvas；DOM click 像素变为 `[37,99,235,255]` | 16.885 ms |
| Profile 隔离 | 共管 localStorage 有合成标记，对照 profile 为 null；合成 Cookie 只在共管侧 | 10.091 ms |
| CDP 监听 | `127.0.0.1`、随机端口、归属当前共管进程 | 系统查询 2247.185 ms |

原始证据：`evidence/sp05-cdp-matrix.json`、`sp05-cdp-matrix.log`。早期跨源探测失败及修正过程保留在同一日志链；最终采用直接 iframe target，不再依赖主页面 `childFrames` 或跨源 DOM 访问。

## 3. 效率与复用要求

- 两个隔离 Edge 实例从启动到 CDP 可用分别为 468.193 ms、504.515 ms；这是当前热系统上的进程启动基线，不冒充干净系统冷启动。
- 共管侧 20 次 `Runtime.evaluate` 合计 43.498 ms，最大 6.739 ms。
- `Target.createTarget` 为 16.650 ms；小页面 `Accessibility.getFullAXTree` 为 8.433 ms。
- 系统监听查询耗时约 2.25 秒，说明进程/端口归属应在创建时登记并复核，不应在每次热调用中执行 PowerShell 排查。
- 跨源 iframe 直接 target 绑定为毫秒级，应保留 target/session 复用，并在导航和 target 代次变化时失效。
- 长连接、目标注册表和按代次缓存是默认路径；每次动作新建浏览器、WebSocket 或全量枚举 target 都不符合效率目标。

上述为单次矩阵实测，p50/p95、复杂 DOM、大树和长连接对照由 SP-12 补充。

## 4. 安全与能力边界

1. 共管、AAW 和对照浏览器使用不同 profile；合成 localStorage/Cookie 没有串用。
2. 不扫描、不连接用户自拉默认浏览器的 CDP，不隐式开启远程调试。
3. CDP 只绑定回环随机端口并登记进程/profile 所有权。CDP 本身不是面向同用户其他进程的认证边界，集成层必须保护端点发现、目标绑定和命令面。
4. Canvas 内部像素没有语义子控件；DOM click 成功不等于能够操作画布内任意图形。无应用接口时进入显式接管。
5. 共管实例终止时按本次拥有的进程树回收；不能按浏览器名称清理用户进程。
6. 现有 DeskPilot `browser/cdp.py` 注释仍写“Runtime.evaluate 仅 dpr/URL 读取”，本次实验没有改变生产代码；若后续增加写入，必须同步修订接口描述、权限与测试。

## 5. 设计输入

- DEC-T04：受控 CDP 命令面可行，覆盖跨源 frame 和后台标签；默认 profile 永不自动接入。
- DEC-T05：CDP/DOM 目标失效、frame 脱离、导航代次、后台不可见与 canvas 边界需要独立错误语义。
- DEC-T08：以长连接和直接 target 绑定为效率基线，冷启动与首次页面准备不得混入每次热调用。
