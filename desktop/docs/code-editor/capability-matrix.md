# 代码智能接入与验收矩阵

本表记录[设计基线](README.md#代码基线)的静态核对结果。每次接入须另记 Desktop、Core、Java、Web、Rust 的完整提交 ID。下表的语言列描述该基线中可调用的能力范围，不能据此推断 Desktop 已有入口或已通过验收。每个操作逐语言附[实机记录](acceptance.md)，证据留空一律待验。

## #992 候选证据

[PR #992](https://github.com/pi-ixel/Awesome-Agent-Workflow/pull/992) 的 [Windows 检查](https://github.com/pi-ixel/Awesome-Agent-Workflow/actions/runs/52173913312) 完成 21 项，未打包或发布。提交 `10a16d27664ca45bb4fbb5ebe6655df8dcf5ea87` 与[合入主线](https://github.com/pi-ixel/Awesome-Agent-Workflow/actions/runs/52175525126) `b7d909717548032a1b6d1a6b7e390620d3304bec` 的 Git 文件树均为 `7b12984c4f6445bccc81a8c31020bc083635d4f2`。开发模式 #993 单独记录。

| 依赖 | 精确提交 |
| --- | --- |
| Core | `6b9d646ab812585ccf73ab273484b62bfbf13b39` |
| Java | `2bdbebb73550b4ea9129c234fe7e77694c76b299` |
| Web | `79e236929b7e49c40334c13acf18e6c675724b8c` |
| Rust | `b7428a608f0d66a5f46f9aacdec74e6df6c22279` |

[工作台原生门禁](https://github.com/pi-ixel/Awesome-Agent-Workflow/actions/runs/52173913312/job/161335705752)使用真实隔离的 Windows WebView2 和合成源码。验证开关两态、重开、编辑、保存、撤销、正文和行号、同文件及跨文件直达、候选、选区、居中、手动滚动与历史。登录和消息使用隔离测试环境，不向真实用户或外部 Agent 发送源码。

| 场景 | 已有证据与未通过项 |
| --- | --- |
| V01 | 智能开和关分别记录 58、79 次可信操作，重开分别 9、6 次。持久化目录授权及关窗重开通过，见下方独立测试。 |
| V02–V03 | 原生基础编辑、撤销及保存保护已测。编码全组合、外部并发写及三方冲突恢复未全验。 |
| V04 | 原生工作台快捷键和选区。公开工程全文搜索在下方单列旧版本，中文输入法和全套重绑待验。 |
| V05–V06 | 本地文件树和预览。回收站、批量、大文件、SSH 写回及断线恢复待验。 |
| V07 | 见下方同候选资源数据。未通过全部时延及内存要求。 |
| V08 | [两套宿主唯一 Core](https://github.com/pi-ixel/Awesome-Agent-Workflow/actions/runs/52173334358/job/161333345057)与[真实 SQLite 合成输入](https://github.com/pi-ixel/Awesome-Agent-Workflow/actions/runs/52173334358/job/161333345396)。升级零解析，改单个 Web 文件只重算一项。运行于 8f5a58d4，随后同步 #990，四个依赖版本不变。 |
| V09–V10 | 合成问题列表、跳转和修复。未覆盖所有三语言真实工程诊断、格式化及补全耗时。 |
| V11–V12 | 只读依赖、工具链与生产授权未全验。项目内跳转不证明外部源码可用。 |
| V13–V14 | 隔离 Agent 的选区引用不证明真实 Agent 的行内改写、取消及应用。 |
| V15 | 尚未验证真实 SSH 后端与双端资源。 |

### 上线判断

暂缓。冻结候选的 [Java URI 过滤](https://github.com/pi-ixel/Awesome-Agent-Workflow/blob/10a16d27664ca45bb4fbb5ebe6655df8dcf5ea87/desktop/src-tauri/src/language_services/mod.rs) 允许 Java 与项目模型 pom.xml。[编辑器结构与箭头](https://github.com/pi-ixel/Awesome-Agent-Workflow/blob/10a16d27664ca45bb4fbb5ebe6655df8dcf5ea87/desktop/src/plugins/documents/ui/FilePreview.tsx) 也未覆盖 Mapper XML。[Java 的内部 XML 解析](https://github.com/Hok1/hyper-java-lsp/blob/2bdbebb73550b4ea9129c234fe7e77694c76b299/src/mybatis.rs)不能证明 Desktop 已有双向跳转。[真实 Mapper 的原生测试](https://github.com/pi-ixel/Awesome-Agent-Workflow/actions/runs/52180658674)使用 SysUserMapper.java:53、SysUserMapper.xml:129 和同目录无关 XML。不能将 29 个 XML 计成已做语义分析，正文搜索也不能代替这条路径。用户时延与内存仍有失败，Hadoop 压力未通过，当前没有经过验证的演示文稿同步保存长尾修复。

[持久化授权冷启动](https://github.com/pi-ixel/Awesome-Agent-Workflow/actions/runs/52176390148/job/161343312674) 在独立 AppData 和离线窗口中通过入口授权，实际写入 266 条事实，SQLite 5234688 字节。重开时未确认活动项目，等待工作区授权和缓存超时。[重开先选项目的独立测试](https://github.com/pi-ixel/Awesome-Agent-Workflow/actions/runs/52178338133/job/161349609575)核验通过。预检和 8 个阶段使用独立程序、真实授权对话框与 334 个项目文件。项目输入 273 项，冷启动写入 266 项，重开 266 次命中、零解析，同长度外改及单改均为 265 次命中、1 次写入。撤权后授权记录清空，关闭后已加载项和租约归零。仅内存模式不使用磁盘库，再次授权使用新代次、旧库零命中。

[完整空闲对照](https://github.com/pi-ixel/Awesome-Agent-Workflow/actions/runs/52174686833/job/161338117705)已在 Windows 跑满关、开各 30 分钟，打开若依但未打开源码。两窗分别 37927、38026 个非零样本，最长间隔 153、125 ms，各 9 个进程与 18 个事件，未漏进程，退出残留 0。开减关的整窗中位差 +794624 字节，独立峰值之差 −1167360 字节。整窗中位低于 5 MB，但对应分钟中位差最高 +7221248 字节，不能保证每分钟低于 5 MB。仅一对对照。[原始记录](https://github.com/pi-ixel/Awesome-Agent-Workflow/actions/runs/52174686833/artifacts/18005376570)对应测试提交 e91301ca4，EXE 7d41088fb037…，与三组 Release 资源测试分开。

### 当前候选公开工程

[Windows Debug 原生验收](https://github.com/pi-ixel/Awesome-Agent-Workflow/actions/runs/52174680825/job/161337756521) 先通过工作台 6 项，复用同一个程序完成 17 个独立窗口。EXE SHA256 为 `08122bef5263b9d4c4be09ef50f8ba805a70a41bd16d638fa220dd8c4fffe372`，[制品](https://github.com/pi-ixel/Awesome-Agent-Workflow/actions/runs/52174680825/artifacts/18001948432) SHA256 为 `e11a016ab5d738cd7a4fe583ea1ae9bc25d66a60b9284fa914d1f3c4defb8efd`。

- 若依 Vue3 的 index.vue 第 248 行到 user.js 第 5 行第 17 列，选中 listUser，连续两帧确认可见。三组首次按键到可见分别为 1639.7、1589.1、1600.9 ms，回退复查为 196.6、196.5、192.4 ms。已有其他请求，不是全冷，样本不足以验收 P95。
- Alt+F7 返回 192、248 两行，并明确显示 Partial。GET /system/user/list 从 user.js:7 通过候选进入 SysUserController.java:60:18，反向直达 user.js:7:11。
- 选中自动导入后，Ctrl+Z 一次撤销名称与导入且保留原参数，重做、保存、重新打开后的字节与预期一致。验证了取消、过期、撤权、纯文本、插值与名称遮蔽。
- mall 从 Controller 第 32 行进入 Service 第 17 行，再进实现第 31 行。首次观察约 4757 ms，含脚本轮询，不作用户时延 P95。

[开发模式 #993](https://github.com/pi-ixel/Awesome-Agent-Workflow/pull/993) 单独合入 `bc4a81f2a83f37499c15d2f548031630d9027735`，只对三个包设置 dev opt-level 2。[实际 Debug 测量](https://github.com/pi-ixel/Awesome-Agent-Workflow/actions/runs/52173430358/job/161333882796)基于 91dbea41，首次补全 1545.3 ms，已解析 54 项。该实验控制脚本的 mock 缺少 target 信息而失败，保留原始失败和[修正后的独立诊断](https://github.com/pi-ixel/Awesome-Agent-Workflow/actions/runs/52176593069/job/161343972717)。这些不是冻结候选的 Rust 成绩。

### 时延与资源

[单文件及 20 标签 Debug](https://github.com/pi-ixel/Awesome-Agent-Workflow/actions/runs/52174471570/job/161337062867) 的进程树[原始数值](https://github.com/pi-ixel/Awesome-Agent-Workflow/actions/runs/52174471570/artifacts/18003013602) SHA256 为 `c384b958b65465749cc3d4a9228c0e7e75dcbe36968def143b30940d3ef3762a`。按 panel 时刻对齐，在 50 ms 网格取各窗最近的整树私有工作集，逐轮相减，单位 MB。各窗启动、采样及退出的 PID 集合相同，均为 8 个。单文件 16080 次采样、最大间隔 132 ms，20 标签 12845 次、最大间隔 119 ms。不能排除采样点间存在更高峰。

| Debug 项目 | 第一组 | 第二组 | 第三组 |
| --- | ---: | ---: | ---: |
| 首文件减空面板，11.5–48 秒峰值 | 29.97 | 34.21 | 31.49 |
| 20 标签减空面板，11.5–93 秒峰值 | 46.67 | 46.60 | 53.85 |
| 智能开减关，0–73 秒峰值 | 27.06 | 21.24 | 24.00 |
| 智能开减关，0–73 秒中位数 | 9.63 | 10.55 | 7.17 |
| 箭头和返回，48–69 秒峰值 | 17.83 | 21.24 | 15.32 |
| 关闭智能仍保持应用运行，78–88.5 秒峰值 | 4.98 | 10.38 | 4.22 |

首文件全部超过 15 MB，20 标签一组超过 50 MB。关闭后窗口继续运行约 12.5 秒。Java 单项低于智能增量上限不能确认多语言整机达标。[同轮 Release](https://github.com/pi-ixel/Awesome-Agent-Workflow/actions/runs/52174471570/job/161337063244) 缺少预检回执，未构建成功。[独立 Release](https://github.com/pi-ixel/Awesome-Agent-Workflow/actions/runs/52176172476) 补齐实际预检后重新测量，不复用 Debug 数值。

[Release 进程树记录](https://github.com/pi-ixel/Awesome-Agent-Workflow/actions/runs/52176172476/artifacts/18003354633) 已核 SHA-256 881c2c69abd39557fec950e5ee4a9e8485a07383b62b26a97dc8157e65181646。两个场景共用 c80064a04194… 可执行文件，场景脚本不同。每窗 8 个进程均核对启动、退出和采样记录，共 28916 个正值样本，最大间隔 95 ms，按 50 ms 对齐，最大偏差 36 ms。单位为十进制 MB。

| Release 三组 | 首文件峰差 | 20 标签峰差 | Java 开关峰差 / 中位 | 导航峰差 | 禁用后峰差 |
|---|---:|---:|---:|---:|---:|
| 1 |29.99|47.24|27.65 / 9.81|16.96|4.21|
| 2 |29.32|49.54|28.89 / 12.07|20.37|8.61|
| 3 |33.22|47.92|31.69 / 11.19|19.50|4.64|

20 标签三组低于 50 MB，首文件三组均超过 15 MB。禁用后窗口均保持运行 12.5 秒以上，未用 5 MB 须另看长时间空闲对照。

[冻结后独立 Mapper 反例](https://github.com/pi-ixel/Awesome-Agent-Workflow/actions/runs/52180658674/job/161357067684) 在 bc4a81f2 上复现 Java 第 53 行回到自身，XML 第 129 行拒绝请求。普通 XML 未进缓存。上游 Java [8 个双向落点](https://github.com/Hok1/hyper-java-lsp/actions/runs/52180389610) 正确，桌面接入独立处理。

[较早依赖上的独立同机复核](https://github.com/pi-ixel/Awesome-Agent-Workflow/actions/runs/52172889570/job/161332308361) 基于 cf4cfc3b。Release 每版 80 次，按键到可见 P95 278.6→261.6 ms，返回到可见 182.9→166.6 ms。Debug 首次补全超过 7500 ms，整体失败。另有[冻结版本 Rust 两字段](https://github.com/pi-ixel/Awesome-Agent-Workflow/actions/runs/52179036026)独立测量。冻结版 10a16d27 的诊断分支 20b0830e 在完整 AAW 245 文件上运行，Debug 首次补全未通过，整轮失败。Release 同一 EXE 4c9fa26b36ef… 与页面 c7bac862d958… 的 [10 组原始记录](https://github.com/pi-ixel/Awesome-Agent-Workflow/actions/runs/52179036026/artifacts/18005575989) 已核 SHA-256 13666c32199555ce0ed860a65ddcbf904f8e2c166a3f0e19e17c598cecf8ff71。下表每格 20 次热操作，单位 ms，按原始键盘事件至首个正确可见帧取 P95，后帧另验。首次样本不混入热值。

| 接受补全后的状态 | 字段 | 热补全 | 定义 | 定义请求发出到返回 | 定义返回到可见 |
|---|---|---:|---:|---:|---:|
| 恢复磁盘 | project |224.3|255.2|101.6|152.3|
| 恢复磁盘 | session_id |226.4|252.5|102.3|152.7|
| 另有草稿 | project |243.5|258.5|102.8|158.3|
| 另有草稿 | session_id |226.7|263.5|104.8|166.3|

全部 100 次定义含首次均零新增解析，补全与定义仍全部超过 100 和 150 ms 的 P95 门槛。各分段独立统计，不相加。

[开发配置合入后的主线](https://github.com/pi-ixel/Awesome-Agent-Workflow/actions/runs/52177206537/job/161346105975) 演示文稿 286 页首次高亮 1155 ms 超过 400 ms，其中同步和原子替换占 1115.983 ms。保留失败及原有保存确认时机。该提交不是冻结版，不能用冻结主线通过推断此长尾已解决。

### 旧版对照，不计入 #992 的放行结果

- [#989 若依正文搜索](https://github.com/pi-ixel/Awesome-Agent-Workflow/actions/runs/52167032199/job/161313092492) 在 ff40e360 使用 e7e155 公开工程，首批 204.701 ms，20 次热查 P95 207 ms，首末两次核对全部 128+128+8 个位置。
- [#989 进程树原始记录](https://github.com/pi-ixel/Awesome-Agent-Workflow/actions/runs/52165096517/artifacts/18000753862) 的 Release 首文件三组峰差为 33.21、29.43、30.97 MB，20 标签为 45.56、46.31、50.40 MB，智能启停为 25.56、27.22、26.36 MB。首文件三组均超过 15 MB，20 标签一组超过 50 MB。
- [AAW 两个字段](https://github.com/pi-ixel/Awesome-Agent-Workflow/actions/runs/52165073524/job/161306870277) 的 Debug 首次补全 8 秒，超过 7.5 秒。Release 接受补全恢复干净后 40 次定义均未重复解析，但仍有响应超限。
- [#990 同机交错验证](https://github.com/pi-ixel/Awesome-Agent-Workflow/actions/runs/52167085011/job/161313629988) 以 ff40e360 为基线，每版 80 次热定义。直接聚焦后结果返回至可见的 P95 从 147.6 降至 135.1 ms，按键至可见从 228.4 降至 214.0 ms，仍超 150 ms。#990 由 735aec7a 合入。
- [Hadoop 上游压力样本](https://github.com/Hok1/hyper-java-lsp/actions/runs/52171492967) 保留全部 459 个端点。Java 单独测得首次定义 11.03 秒、全引用 33.55 秒，不作 Desktop 整机结果。没有新增三万文件任务。

## #971 联合候选与 #972 回归

[Windows 原生工作台](https://github.com/pi-ixel/Awesome-Agent-Workflow/actions/runs/52109264858/job/161128374092)验证了 `442309dbe43dc9a58ae131ff45a75e0b70bc2494`，[合入主线](https://github.com/pi-ixel/Awesome-Agent-Workflow/actions/runs/52110629584)的提交为 `1ec30ac06e7f48257ac30db45c642473af3229dc`。二者的 Git 文件树均为 `09797760a8470652557d6c4d3e6571be936bac9a`。两个宿主的依赖如下。

| 仓库 | 固定提交 |
| --- | --- |
| Core | `a61d84632ced86834c0f39c17099e01280fedb0c` |
| Java | `eb569483c8c9e6ee3e3615a0d1ae7557e9ee4e6a` |
| Web | `8567dcc6589d2eecacb81d83144a48e5a8c38311` |
| Rust | `ba74737e606495778d9d7a235e5e6689b2df6d65` |

下列证据按操作记录。Windows 工作台使用隔离身份、真实 WebView2 和测试输入，未验证企业登录。除单独列明的公开源码外，窗口操作使用合成文件。每项仍按[完整场景](acceptance.md)验收。

| 场景 | 已验证范围 | 仍需验证 |
| --- | --- | --- |
| V01 | 开关两种状态均重启检查，原生箭头跳转、居中、候选和历史返回 | 真实项目重启后授权边界 |
| V02、V03 | 保存按钮位置、落盘字节、撤销和取消关闭 | 编码组合、替换期间外部改写和恢复 |
| V04 | [编辑器焦点下的全文搜索](https://github.com/pi-ixel/Awesome-Agent-Workflow/actions/runs/52101862590)、[100% 和 125% 下拖选第二个同名类型](https://github.com/pi-ixel/Awesome-Agent-Workflow/actions/runs/52106748065) | 真实中文输入法组合、完整快捷键重绑 |
| V05、V06 | 本地文件树打开源码 | 大文件与批量操作、回收站、授权 SSH 写回及断线恢复 |
| V07 | 每个进程同时点的私有工作集求和，按启动和退出事件核对进程树 | 20 文件、长时回收、全项目 P95 与预算 |
| V08 | [五版本 SQLite 回放](https://github.com/pi-ixel/Awesome-Agent-Workflow/actions/runs/52104471039)的合成三语言样本按 Java、Web、Rust 顺序解析 111、111、011、011、111，各版重开均 000。#971 验证关闭草稿后旧游标失效，清空游标可重查 | 真实项目跨版本热重启。另见下方并发授权问题 |
| V09、V10 | 合成项目检查、筛选和 F4。[同路径同版本重开](https://github.com/pi-ixel/Awesome-Agent-Workflow/actions/runs/52110649841)用单元测试验证正文相同或不同均拒绝迟到补全，新补全可以应用 | 若依未保存签名传播、取消，三语言真实操作及撤销 |
| V11、V12 | 测试宿主对同一归档 URI 的两个位置逐项授权，嵌套 tsconfig 的常驻与分批解析、同名兄弟目录隔离 | 工具链授权、真实外部依赖、跨项目完整真值及 HTTP 回归 |
| V13、V14 | [内存 Agent 引用计数](https://github.com/pi-ixel/Awesome-Agent-Workflow/actions/runs/52103165808)依次为 1、0、1、0、0，失败保留，纯文本发送后旧引用不复活 | 真实 Agent 隔离、排队撤权、重启与恢复 |
| V15 | 未启用远端环境 | 授权 SSH 后端、跨主机隔离、双端计量 |

[额外授权探针](https://github.com/pi-ixel/Awesome-Agent-Workflow/actions/runs/52108014516/job/161124369431)对同一外部 URI 的第二个目标同时撤权并改变版本。该次探针在状态断言处得到 Error，预期 Stale，未执行后续的条目及游标断言。单独拒绝和单独改变版本均已验证清空结果。[Core #21](https://github.com/Hok1/hyper-lsp-core/pull/21) 已修正状态优先级，[候选检查](https://github.com/Hok1/hyper-lsp-core/actions/runs/52112636462)与[主线检查](https://github.com/Hok1/hyper-lsp-core/actions/runs/52113341876)均通过，合入提交为 `113a978ca3ac5d3ae309e4cc376a3a1b2852c3a4`。Desktop 0.1.133 仍使用 `a61d8463`，跨宿主复验待后续统一升级。

### 公开源码的窗口操作

这些补充作业在 GitHub 托管的 Windows Server 2022 虚拟机中运行，使用 #971 相同产品代码的测试构建。工作台在禁用外部登录的测试宿主中运行。持久化授权入口在隔离模式下不可用。样本只作为源码读取，没有执行项目或安装项目依赖。

- [Java 三组对照](https://github.com/pi-ixel/Awesome-Agent-Workflow/actions/runs/52112844464/job/161140242309)使用 `a83cafd7571054cb0fc2e47ab350b7607fc0428d`，每次核对 RuoYi-Vue `e7e155063cfd8d6993625835b5bd3910260cc981` 整个归档的 334 个文件。通过文件树打开 ISysUserService.java，输入字符后撤销。3 次启用代码智能的运行都通过第 52 行箭头进入 SysUserServiceImpl.java 第 127 行，然后关闭开关并核对授权状态。
- [Vue 和 Rust 同轮记录](https://github.com/pi-ixel/Awesome-Agent-Workflow/actions/runs/52114548068/job/161145089619)使用 `769d670e433a9c47bf087f0b51dcc29c57bfd478`。RuoYi-Vue3 `2bdbc4b845194759001237fe0a0472509a057e52` 的 287 个文件全部核对，双 Shift 找到用户页面，第 248 行 listUser 调用经 Ctrl+B 打开 JS 声明。尚未核对混合根全部路由。
- 同轮 Rust 使用 AAW `bd36090328ecf62f6df3fdef014335bd7d85352d` 的 243 个 Rust 源文件及根 Cargo.toml、Cargo.lock。选中 turn_changes.rs 第 1005、949 行的字段及前导点号，输入点号，选择 project、session_id，核对恢复原行，分别跳到声明并在两次操作之间通过历史返回。第 949 行保留 .as_deref() 后缀。两次候选等待 8272、8267 ms，定义等待 8177、8249 ms。均超出脚本 7500 ms 的等待限制，**该轮失败**。这些等待时间未计入发键前后的全部开销，不能作为 P95。

### V07 单文件观测

第一组测量使用的原生 EXE 的 SHA-256 为 `199a870ee00097f469d3b6ce60c99d4f01a0978fb34b1b2b2a6d1f7385fef609`，补充测试前端为 `149f6fa456e2456870d6e68616027ba4c847bf205b300602699412b30d71c47c`。[原始 CSV](https://github.com/pi-ixel/Awesome-Agent-Workflow/actions/runs/52112844464/artifacts/17978119705)有保留期限，归档 SHA-256 为 `9ca573afa741dafa47917c51e0f273eddcd8ce4302d31d1e3cd44df5d0a8e5da`。

每轮独立启动空项目面板、关闭智能的编辑器和开启智能的编辑器，轮换启动顺序。按各进程私有工作集逐时刻核对总和，每个窗口记录 8 个进程和 16 个启动退出事件，退出 1.5 秒后无残留。采样间隔中位数 47–52 ms，最大 126 ms，可能漏掉间隔内的尖峰。以各窗口 phases.csv 中「宿主毫秒数减页面相对耗时」的最小值估计面板打开时刻，减小日志轮询延迟的影响。每 50 ms 取最近样本，再相减，区间均左闭右开，单位为十进制 MB。智能增量比较同文件开关两种状态，窗口为前 48 秒。编辑器增量比较关闭智能时的文件与空面板，以面板打开为零点，取第 11.5 秒（开始点击文件）至第 48 秒，覆盖文件打开和编辑。箭头点击和关闭授权在测量窗口之后。

| 轮次 | 智能峰值 | 智能 24–30 秒中位数 | 编辑器峰值 | 编辑器 39–48 秒中位数 |
| --- | --- | --- | --- | --- |
| 1 | 13.45 | 9.78 | 40.71 | 20.66 |
| 2 | 11.61 | 5.26 | 34.10 | 13.80 |
| 3 | 11.91 | 6.84 | 35.91 | 15.66 |

首文件的编辑器增量超过 15 MB。截图时点、空面板与打开文件时的内存回收时点不同，需隔离测量。单文件数据不足以判断 20 文件、未使用 5 MB、常态 60 MB、峰值 100 MB 和长期回收是否达标。

[移除测量窗口内截图的复测](https://github.com/pi-ixel/Awesome-Agent-Workflow/actions/runs/52115643742/job/161148566963)使用相同 EXE 和 `c4e3c6c7db6a62fdf1f6fcf2b023d70947c87c17` 的前端，SHA-256 为 `5742f59c03e5aa121c2c16684abf33a37768a382b0029680fce09dc1522c5140`。三次箭头仍命中实现。[复测 CSV](https://github.com/pi-ixel/Awesome-Agent-Workflow/actions/runs/52115643742/artifacts/17979337950)的 SHA-256 为 `39f28cb3a9dfd8bc76361d25e2ad0052f06b93544be2f4db01c2000619522a91`，最大采样间隔 81 ms。

| 轮次 | 智能峰值 | 智能 24–30 秒中位数 | 编辑器峰值 | 编辑器 39–48 秒中位数 |
| --- | --- | --- | --- | --- |
| 1 | 12.44 | 7.51 | 31.33 | 14.35 |
| 2 | 14.25 | 10.86 | 30.24 | 13.86 |
| 3 | 10.98 | 5.51 | 33.76 | 16.79 |

以首次 panel 日志到达时刻直接对齐，复测第 2 轮在 24.4 秒的差值为 27,639,808 字节（168,022,016 减 140,382,208），高于校时后的 14.25 MB 峰值。短暂峰值对采样相位敏感，两种对齐结果均应保留。

移除截图后首文件峰值仍超标。两次任务在不同虚拟机上执行，不能将两组差值直接归因于截图。

[Rust 计时诊断](https://github.com/pi-ixel/Awesome-Agent-Workflow/actions/runs/52116518159/job/161151428382)仅在测试分支 `4984211bbfc38ba22aefc3e284b3c56311c0a17d` 增加计时。两个字段在同一窗口完成补全和跳转，候选等待 6857、6858 ms，声明等待 6756、6661 ms。session_id 补全锁等待 0 ms，装载与绑定累计 51 ms，返回累计 6796 ms，解析计数从 0 到 223。接受补全后跳定义计数从 1 到 223。此轮记录支持调查草稿更新后的重复解析，未消除上一轮超时。

### V07 导航、返回和关闭后观察

[延长窗口的三组配对](https://github.com/pi-ixel/Awesome-Agent-Workflow/actions/runs/52118706612/job/161158375033)使用 `42fb2d00d11985b9abeed429d701456fa98dea17` 和上述相同的 334 文件归档。每组两次运行的 EXE 与前端一致，SHA-256 依次为 `0f6c3cff62fce3f3591afbd7491a2e772ee32de22b40c948bee6cd48682009fc` 和 `6a2aacdd9c8ad8ed97e6c625060a440859a235e8c160f3832832183bd7e2ad01`。[CSV 归档](https://github.com/pi-ixel/Awesome-Agent-Workflow/actions/runs/52118706612/artifacts/17980287754) SHA-256 为 `d7b2dae9bc80b0cbb471ad55e98135f7e44beb8eb6d453975e33e3c4db75fa21`，采样间隔中位数 52 ms，最大 77 ms，6 次操作窗口各核对了 16 个事件。

在第 48 秒点击实现箭头，第 60 秒点击后退。关闭智能的对照窗口通过文件树和 Ctrl+G 打开相同文件和行，无法执行相同的箭头动作。两边第 69 秒打开设置，第 73 秒在启用组关闭代码智能，两边都核对授权提示消失，关闭设置后都在接口处保持应用运行超过 12.5 秒再退出。

以下为同一校时方法得到的增量，单位为 MB。全程为第 0–89 秒，导航为 48–60 秒，返回为 60–69 秒，关闭后观察值为 87–89 秒中位数。全程仅指面板和编辑器操作，不含进程启动和退出。

| 轮次 | 全程峰值 | 导航峰值 | 返回峰值 | 关闭后观察值 |
| --- | --- | --- | --- | --- |
| 1 | 16.12 | 16.12 | 15.60 | 4.50 |
| 2 | 19.88 | 19.88 | 17.75 | 7.07 |
| 3 | 21.60 | 16.95 | 21.60 | 4.88 |

第 2 轮关闭后仍超出 5 MB，尚未证明回收完成。需继续按进程检查，不能仅凭退出无残留判定运行中回收合格。

### #975 复用验证

[旧实现回归](https://github.com/pi-ixel/Awesome-Agent-Workflow/actions/runs/52118859140/job/161158923356)显示两文件项目只改一份草稿也会丢弃 Core 会话。修复后在内存模式下保留单个 Rust 草稿对应的会话，重新核对授权文件及正文。通过[原生回归](https://github.com/pi-ixel/Awesome-Agent-Workflow/actions/runs/52121245600)的 `ba91cb63a14f321ce3f6d24434a174b3d18f35bf` 合入 `c6d977683fa72dba86af92b0e2f9b0e13dec6d26`。测试核对首次编辑、再次编辑、旧请求拒绝、同长度外部改写、换文档身份、关闭与撤权。

[公开源码窗口](https://github.com/pi-ixel/Awesome-Agent-Workflow/actions/runs/52121421840/job/161167022489)沿用上述 AAW 与 Vue 样本。测试提交 `986e07eacd1069ff68dc82e12ffbe20de42b6dab` 与候选仅差工作流和补充脚本。Vue 直达与两个 Rust 字段的交互通过，输入点号至观察到候选分别为 4782、431 ms，定义等待 4853、4788 ms。第二次补全可复用已保存文件的事实。接受补全后正文恢复干净，关闭覆盖层仍使会话失效。首查和定义延迟仍高，热态补全也未证明满足 P95 要求。

## 追加验证（#976 与 #977 分别取样）

### 首文件和 20 文件

[同树对照](https://github.com/pi-ixel/Awesome-Agent-Workflow/actions/runs/52126162230/job/161182144332)采用 c6d97768 生产代码和 2f3c7be3 的测量入口。每轮有空树面板、智能关、智能开三个独立进程树，均先展示 39 个节点。关减空面板的首文件峰差为 26.20、28.55、26.54 MB，均超过 15 MB。对照约第 17 秒释放一批内存，编辑组约第 26 秒释放。第 39 至 48 秒的中位差为 8.84、11.53、11.41 MB。保留超标结论。

[20 文件](https://github.com/pi-ixel/Awesome-Agent-Workflow/actions/runs/52128401563/job/161189359183)采用 2894a9d1 的生产代码和 557e81de 的测量入口。首次[文件树尝试](https://github.com/pi-ixel/Awesome-Agent-Workflow/actions/runs/52126545143)没有得到独立标签，脚本另有未使用变量。改用双 Shift、文件名搜索、选中目标和 Enter，逐次校验活跃文件、编辑器正文及此前已打开的标签仍在，最终保留 20 个不同标签。对照组停在同项目空面板，均关闭智能。含搜索和打开操作的增量，不能单列为编辑器对象常驻开销。

按每对面板零点对齐，在第 11.5 至 93 秒按每 50 ms 最近点相减。三组峰差分别为 49.86、53.42、53.48 MB，后两组超过 50 MB。最大采样间隔 79 ms，每窗 8 个进程，16 个生灭事件。各峰值时根进程贡献约 0.64、0.44、0.53 MB，按出生顺序最后一个子孙进程贡献约 48.15、52.38、51.10 MB。没有仅凭进程次序认定角色。[采样归档](https://github.com/pi-ixel/Awesome-Agent-Workflow/actions/runs/52128401563/artifacts/17984392512) SHA-256 为 `7f6d408aeaf57d8d576aaaf915aeefd4c9c2d1d18902a0b5d2c9d42f4ef00024`。

[延迟 35 秒的独立诊断](https://github.com/pi-ixel/Awesome-Agent-Workflow/actions/runs/52129733362/job/161193870847)在打开文件前等三组窗口完成首次内存下降。三轮关减树的峰差为 20.58、19.36、17.22 MB，测量结束后按进程、父进程和出生时间核验的 WebView2 渲染进程分别贡献 19.90、18.74、16.79 MB。第 35 至 71.5 秒最大采样间隔 79 ms。不能只用回收时点错位解释超标。该次构建与前述同树对照使用相同产品源码，但不是同一二进制文件，未跨轮相减。原生检查通过，独立 Ops 依赖拉取失败，整轮仍失败。[原始数据](https://github.com/pi-ixel/Awesome-Agent-Workflow/actions/runs/52129733362/artifacts/17985556246)。

### 只展开项目树的 30 分钟对照

[Windows 原生窗口](https://github.com/pi-ixel/Awesome-Agent-Workflow/actions/runs/52136341584/job/161214904490)以 798bf320 的产品代码和 7e3d9c77 的测试入口打开若依 e7e15506。两个独立配置使用相同的程序和前端，先关后开，展开同一目录，始终不打开源文件。结束时复核智能开关和授权。首次[工作目录错误](https://github.com/pi-ixel/Awesome-Agent-Workflow/actions/runs/52136137731)无样本。本次原生检查通过，临时脚本的 ESLint 和另一个 Vitest 分片失败，整轮失败。

从各自 idle-start 后 500 ms 起取 1800 秒，同一时点的逐进程私有工作集之和与整树记录逐项一致。关、开组分别有 37,932 和 37,901 次实测，最大间隔 179 和 190 ms。每 50 ms 取最近点配对，36,000 对开减关的中位数为 −348,160 B，P95 为 2,916,352 B，峰差 5,472,256 B。超过 5,000,000 B 的 50 对均在 1614.70 至 1617.15 秒，首次峰差对应整树 47,767,552 减 42,295,296 B，根进程贡献 81,920 B。子进程未按角色匹配。首末五分钟配对中位差分别为 −4.41 和 2.17 MB，不能据此归因于某个分析器或断言泄漏。

[原始归档](https://github.com/pi-ixel/Awesome-Agent-Workflow/actions/runs/52136341584/artifacts/17989533074) SHA-256 为 `40832cbeccb26c8c52b9787625b3a362d8bf5242efa26515b4590c28c3b8a428`。只有一组对照，超过 5 MB 的观测保留。未验证使用后关闭回收、多轮开关或 CPU。

### 宿主与语言边界

- [#979 项目搜索计时](https://github.com/pi-ixel/Awesome-Agent-Workflow/actions/runs/52133816708/job/161207318585)使用编辑器焦点下可信 Ctrl+Shift+F，从按键时间戳计至连续两帧可见、命中测试正确且可输入。首次 33.701 ms，随后 20 次热态 P95 33.600 ms，最大 35.201 ms。样本来自一个原生工作台，仅作 PR 冒烟验证，不代表完整分布。原生检查通过，演示文稿检查失败。

- [跨版本独立进程](https://github.com/pi-ixel/Awesome-Agent-Workflow/actions/runs/52127744529/job/161187140238)用合成库从 c6d97768 升级到 41e27578。旧版冷启每语言各解析一次，旧版重开、升级、新版重开均零次，只改单个 Web 文件时仅 Web 一次，再重开为零。
- [若依 XML](https://github.com/pi-ixel/Awesome-Agent-Workflow/actions/runs/52132012094/job/161200859110)在 Java 提供方上可按命名空间双向定位 selectUserById。Desktop 拒绝保存关联 XML 到分析域。放入无关的 logback.xml 后，提供方的两个方向和一次符号查询共读取它三次。关联识别与复用归 Java 提供方，授权和调用归宿主。枚举、全文搜索以及模型读取均不能充当 XML 语义索引证据。
- [旧锁](https://github.com/pi-ixel/Awesome-Agent-Workflow/actions/runs/52130567250/job/161196262625)及[新锁](https://github.com/pi-ixel/Awesome-Agent-Workflow/actions/runs/52129310483/job/161192317507)中，保留同文件另一处未保存编辑时，大纲先查询两份输入，另 242 份尚未核验，后续两次定义各累计 223 次解析。[新锁加宿主修复](https://github.com/pi-ixel/Awesome-Agent-Workflow/actions/runs/52131261956/job/161198508185)两次正确跳定义分别为 559、481 ms。补全 8023、749 ms，首个超过 7500 ms，整轮失败。调试版单次观测不代表 P95。

- [同机调试与发布配置对照](https://github.com/pi-ixel/Awesome-Agent-Workflow/actions/runs/52139983618/job/161226491346)使用 8712bf62 测量入口和 #976、#977 的组合。调试配置首次与热补全观察值分别为 6103、634 ms，发布配置为 850、231 ms。发布配置热补全的宿主总耗时约 115 ms，含 Core 和 Rust 提供方约 86 ms。两组首次查询前的解析量不同，不能只按编译配置归因。发布配置两次定义在宿主内各约 70 ms，旧脚本计时漏掉 Ctrl+B 后的等待，不能作为用户操作耗时。两组均验证在途取消与撤销，单次结果不作为 P95。

## V04 后续窗口证据

- [#955 原生窗口](https://github.com/pi-ixel/Awesome-Agent-Workflow/actions/runs/52073675394/job/161014159370)使用 `4714ba8c2690a3a2fef6a0d6433373af99e03fb7`，已合入 `48be75a6da8a8db55af73da02995ecdcacae1dd0`。在关闭和开启代码智能两种状态下，点击第 3 行行号，再按 Ctrl+Alt+↓，一次输入只修改第 3、4 行，一次撤销恢复干净文档。
- [#951 候选窗口](https://github.com/pi-ixel/Awesome-Agent-Workflow/actions/runs/52072101032/job/161009145904)使用 `c6ce567159b9c3f81c6a235f73e8755bae202196`。双 Shift、Ctrl+Shift+F、预览、Esc 返回原编辑器及 128+128+4 条匹配的滚动恢复通过。该轮演示文稿检查失败。后续 [2798b609 的完整 CI](https://github.com/pi-ixel/Awesome-Agent-Workflow/actions/runs/52074909675) 在 #955 基础上通过，合入 `c65454f57d5c1b9254de5571c53e6bbc5e9fbfad`。前两页核对边界，最后一页核对剩余 4 条，未逐项核对全量命中。

## #950 工作台与验收进度

[Windows 原生工作台](https://github.com/pi-ixel/Awesome-Agent-Workflow/actions/runs/52070198825/job/161003225732)运行于 Desktop `a4c8c682bfb81573df373b1522ff6630f8ef0b2d`，使用隔离测试宿主、合成 Java 文件和内存 Agent。该任务通过，同次[主线检查](https://github.com/pi-ixel/Awesome-Agent-Workflow/actions/runs/52070198825)因演示文稿单次 436.5 ms 超过 400 ms 失败。合成窗口证据只覆盖以下操作，不能替代真实项目和完整进程树验收。

| 依赖 | 固定提交 |
| --- | --- |
| Core | `ff1690cae0e8c672ab0d1d1867af7501a6a444ce` |
| Java | `9216abdbef8e0d6bb9f0ed364219c88a56652532` |
| Web | `d24137970f368668a5df0a05689101b7de13581a` |
| Rust | `9644f38560ec9434727e933001f11c2c399483b3` |

按[实施计划](implementation.md)核对 26 项，分组表示已有证据的范围，不计为验收通过。

- 已查到主路径的 8 项为 D1、D2、D3、C1、N1、P1、J1、A3。
- 部分实现或缺联合证据的 13 项为 B0、D4、D5、C2、N2、E1、I1、J2、W1、W2、T1、T2、A1。
- R1、R2、A2、I2、G1 仍缺关键用户路径或整体验收。

| 场景 | 本版证据 | 尚缺的关键验证或实现 |
| --- | --- | --- |
| V01 | 原生箭头、候选、居中、历史和开关 | 若依无会话、重启后记忆 |
| V02 | 原生 Java 编辑、撤销和保存 | 编码、并发保存、恢复、非代码文件 |
| V03 | 有冲突提示与重载入口 | 三方合并、替换期间竞态 |
| V04 | 原生 100% 和 125% 正文与行号点击、切换 | 输入法、多光标、搜索与重绑 |
| V05 | 有树与分段预览 | 文件批量操作、回收站和大文件资源边界 |
| V06 | 普通 SSH 源码只读 | 写回、断线、未知结果处理 |
| V07 | 有清单与跨批扫描 | 完整进程树 5/60/100 MB、P95 与长时回收 |
| V08 | 同一 Core 与三语言接入 | 共享契约、授权恢复和升级组合 |
| V09 | 原生 Alt+6、两文件分组、筛选、F4 打开 Peer.java | 若依草稿传播、取消、过期与部分结果 |
| V10 | 补全、签名、悬停、快修、全文或选区格式化已有入口 | 三语言真实项目中接受、撤销和过期拒绝 |
| V11 | 有环境选择与依赖元数据读取 | 授权执行、离线、取消和子进程回收 |
| V12 | 合成 Java 实现与候选导航 | 三语言真值、遗漏率和 HTTP 回归 |
| V13 | 有偏好和资格检查 | 行内生成、隔离证明、接受和撤销 |
| V14 | 原生内存 Agent 检查引用计数 1/0/1、拒绝保留 | 真实派发、排队、撤权、重启与历史清理 |
| V15 | 本地宿主排除 SSH | 远端授权分析、撤权、跨主机隔离与双端计量 |

## 已合入的 Windows 原生验证

本节记录 #920 时点的快照。下面的设计基线保留原始缺口，便于对照。

| 仓库 | 受测修订 |
| --- | --- |
| Desktop | `c15411633e110dd31dfb89e34af056d88410a317` |
| Core | `ff1690cae0e8c672ab0d1d1867af7501a6a444ce` |
| Java | `47048309f92206b0c9702ff144dc7a0c01f5a67a` |
| Web | `2ad0513a51e79492fc248f1df6f7995aed38bf1a` |
| Rust | `2b3342438f9a4229cf6e85a3f7f83e70466f37a4` |

依赖由 [#924](https://github.com/pi-ixel/Awesome-Agent-Workflow/pull/924) 统一锁定。[Windows 原生作业](https://github.com/pi-ixel/Awesome-Agent-Workflow/actions/runs/52031168480/job/160878233521) 对 [#920](https://github.com/pi-ixel/Awesome-Agent-Workflow/pull/920) 的提交 `2315f3459acdcb2b080588e6c1a69287de72ef67` 执行了 [host_matrix](../../src-tauri/src/language_services/domain/host_matrix.rs) 中的合成用例。

| 入口 | 原生断言 | 仍需验证 |
| --- | --- | --- |
| H1 定义、引用、实现、文件与项目符号 | 三语言同名声明按语言和文档区分。取消或被替代的结果不能提交 | 实际窗口中的大项目末尾、翻页和跨项目切换 |
| 更多 → 转到类型定义 | #917 新增独立分派与可配置快捷键 | 真实工程中的泛型、别名和歧义 |
| 悬停、参数信息 | 三语言 editor.v1 返回跨文件声明位置，签名一致，首个实参索引为零 | 单独核验 H1 悬停。Web 的 editor.v1 能力不能推导出 H1 支持 |
| 补全、代码操作、格式化 | 三语言均声明这三项。另有草稿补全与修复范围回归 | 按每种语言分别核对可用修复、导入与项目格式 |
| Alt+6 → 检查项目（当前语言） | 三语言文件检查返回数组，Java 项目检查使用会话，不带文档过滤 | 项目检查用例只验证请求可达。跨文件报错、分页、取消、权限变更和最终覆盖度仍需实机核查 |
| 缓存重开、取消与撤权 | 同版本六次重开，逐个变更声明，核对解析次数、新旧名称及租约释放。单请求取消不影响另两项，共同撤权后三项失效 | 跨版本旧库重开、三路解析同时发生时的峰值和完整进程树增量 |

此版本的正式窗口记录仍待补齐。旧版本的隔离窗口数据不得计入本版 V07。索引覆盖、语义覆盖及依赖加载状态应分别记录。

### 后续原生回归

- [#927 的 Windows 作业](https://github.com/pi-ixel/Awesome-Agent-Workflow/actions/runs/52031877963/job/160880261752) 在 `2758bb384d9f23a9654a3c7d2da8577e817b95e8` 核验 H1 悬停，已合入 `437a88f17f627ed8cabcbf2ec5610a4c377761fa`。对声明支持的语言检查调用文件及符号名，并拒绝把悬停结果当作跳转提交。未声明该操作时检查不支持状态。编辑器原有的 editor.v1 悬停仍单独测试。
- [#928 的 Windows 作业](https://github.com/pi-ixel/Awesome-Agent-Workflow/actions/runs/52032155540/job/160881127163) 在 `b25abebd037cc19d8f915668c6785f5af2207e66` 核对 Java 项目诊断。编辑器停在接口上，参数从 Long 改为 String 后，当前文件无诊断，项目检查在调用方返回一条 `java.argument.type` 并保留部分结果标记。恢复接口后诊断消失。这次验证使用合成项目，未执行项目构建。

## H1 兼容性（设计基线）

| 操作                        | Java             | Web                       | Rust         | Desktop 入口或缺口                                    | 回归          |
| --------------------------- | ---------------- | ------------------------- | ------------ | ----------------------------------------------------- | ------------- |
| definition                  | 源码             | 静态访问链                | 模块、作用域 | Ctrl+B、Ctrl+单击、Ctrl+Shift+I 内联定义              | V01、V07、V12 |
| implementation              | 接口、重写       | 显式 implements，可能部分 | trait、impl  | Ctrl+Alt+B，行号旁向下箭头                            | V01、V07、V12 |
| typeDefinition              | 类型声明         | 显式类型                  | 可解析类型   | 缺单独的类型查询分派，不能拿普通定义充当              | V08、V12      |
| references                  | 源码引用         | 静态引用，可能部分        | 静态引用     | Alt+F7，核对列表及翻页                                | V01、V07、V12 |
| hover                       | 需区分本地与宿主 | 仅本地 JSON 接口          | 文本摘要     | 缺宿主悬停展示，内联定义另验                          | V08、V09      |
| documentSymbol              | 类型和成员       | 文件声明                  | 文件声明     | Ctrl+F12 文件结构，按源坐标定位                       | V07、V12      |
| workspaceSymbol             | 工作区声明       | 工作区声明                | 工作区声明   | 双击 Shift 项目符号查询                               | V07、V12      |
| routes                      | Spring 映射      | 前端 HTTP 调用            | 不支持       | 路由标记、查询、跨端跳转。核对 Java 和 Web 分页与方法 | V01、V07、V12 |
| Hosted structure、relations | 接口与实现       | 类型、成员                | trait、impl  | 结构与可见区正反向箭头，覆盖虚拟滚动后重新渲染        | V01、V07、V12 |
| 宿主文本搜索                | 文件内容         | 文件内容                  | 文件内容     | Ctrl+Shift+F，核对草稿覆盖、文件尾、旧页失效与跳转    | V04、V07      |

基线核对入口为 Core 的 `Operation` 和 `HostedProvider`、三仓同修订的 README 与实现、Desktop 的 `src-tauri/src/live_navigation.rs`、`language_services` 及 `src/plugins/documents/codeNavigation`。未知操作、缺少语言能力、符号歧义、真实依赖未加载、撤权、取消和过期必须区分。无结果要有完整覆盖证据。

## editor.v1 验收要求（设计基线）

设计基线未锁定该扩展。下列各项均须按 Java、Web、Rust 分别核验协议、UI 与真实工程。C1 定稿后追加实际操作名称及握手结果，不能把合成样例或快捷键注册当作可用。

| 设计操作      | Desktop 入口                        | 契约与回归重点                                   | Java  | Web   | Rust  |
| ------------- | ----------------------------------- | ------------------------------------------------ | ----- | ----- | ----- |
| completion    | 自动触发、Ctrl+Space                | 版本、替换范围、同文件导入、同名候选、撤销       | J1/J2 | W1/W2 | T1/T2 |
| signatureHelp | 输入参数时                          | 重载、参数序号、嵌套调用、撤销                   | J1/J2 | W1/W2 | T1/T2 |
| hover         | 悬停符号                            | 声明范围、来源、版本、取消                       | J1/J2 | W1/W2 | T1/T2 |
| diagnostics   | 行内与 Alt+6 问题窗口，F2、Shift+F2 | 未保存签名影响调用方，撤销后清除，旧页不清新错误 | J1/J2 | W1/W2 | T1/T2 |
| codeActions   | Alt+Enter                           | 旧版本和越界拒绝，预览、单次应用和撤销           | J1/J2 | W2    | T2    |
| format        | Ctrl+Alt+L                          | 文件、选区、项目风格、原换行、无越界             | J2    | W2    | T2    |

## 逐语言实机证据

| 候选                      | 无会话与开关重启 | 跨文件、草稿与保存 | 切项目与授权 | 大项目尾部与资源 | 依赖正反例                               |
| ------------------------- | ---------------- | ------------------ | ------------ | ---------------- | ---------------------------------------- |
| Java，若依与 mall         | 待验             | 待验               | 待验         | 待验             | Maven、JAR、Lombok、Spring、MyBatis 待验 |
| Web，若依前端与多包项目   | 待验             | 待验               | 待验         | 待验             | 别名、包边界、Vue、类型声明待验          |
| Rust，AAW 与跨 crate 样例 | 待验             | 待验               | 待验         | 待验             | Cargo、cfg、宏、标准库待验               |

每版建立一组对照，按单个门槛前、后与交叉组合布置准确落点和反例。Desktop 检查项目清单、读取、缓存、持久化重建、符号查找和结构翻页，特别覆盖 4,000 文件、6,000,000 字节、单文件 2,000,000 字节、Java 512 KiB 与第 601 个符号。语言端另验 Java 512 文件和 8,192 声明、Web 128 文件和 2,000 声明及 CLI 输入、Rust 32 文件和 2,048 声明及单文件。保留 UTF-16 原坐标、重复名、无命中、可取消和过期拒绝用例。

内存目标按 V07 的完整进程树口径。批次只限制同时在内存中的工作量，不能改变语义覆盖、排序或可访问的总结果。超出目标须报告数值并持续优化，不能把源文件大小或数量作为拒绝、漏查、切换到简化模式或伪造完整结果的理由。
