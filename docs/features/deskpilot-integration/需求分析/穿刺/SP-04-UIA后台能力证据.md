# SP-04 UIA 后台能力、Provider 副作用与效率

## 1. 结论

UIA 的后台执行能力必须按“应用 Provider + 控件 + Pattern + 当前窗口状态”实测后开放，不能按控件类型或 Pattern 存在推断无抢占。

- Windows 记事本的 `Invoke`、`ValuePattern.SetValue` 已直接验证：动作和中文读回正确，前台与指针不变。
- 隔离 WPF Provider 的 Invoke、Value、Toggle、SelectionItem、ExpandCollapse、RangeValue 都能改变目标状态，但每个成功动作在独立前台对照下都把 WPF 目标带到前台；不满足无抢占。
- 计算器的 `1+1` Invoke 序列读回为 2，但目标成为前台；标准界面没有可承诺的 Selection/Toggle/RangeValue 后台能力。
- 资源管理器 Invoke/Selection 可改变状态但会抢前台；地址栏存在同 AutomationId 多命中，Expand 调用返回 COM 错误，部分滚动目标也存在歧义。
- 自绘 Canvas 没有可寻址 UIA 子元素，不能承诺结构化操作。

因此 R1 只能采用实测白名单式的**能力组合**，而不是恢复应用权限白名单。该清单只描述技术能力，权限仍统一由 AAW 决定。

## 2. 实测支持矩阵

| 目标 | Pattern/动作 | 状态读回 | 前台/焦点副作用 | 判定 |
| --- | --- | --- | --- | --- |
| 记事本 | Invoke | 新标签实际增加 | 前台、指针不变 | 可后台执行（本环境） |
| 记事本 | ValuePattern + TextPattern | 中文完全一致 | 前台、指针不变 | 可后台执行（本环境） |
| WPF | Invoke | 计数递增 | 前台与焦点转移到目标 | 需接管 |
| WPF | Value | `DP_UIA_MATRIX_中文` | 前台与焦点转移到目标 | 需接管 |
| WPF | Toggle / SelectionItem / ExpandCollapse / RangeValue | 状态读回正确 | 均转移到目标 | 需接管 |
| WPF | ScrollPattern | 无 | COMError `-2146233079` | 当前不支持 |
| WPF | ScrollItemPattern | 无 | Pattern 不可用 | 当前不支持 |
| WPF Canvas | UIA 寻址 | 遍历 204 个节点仍无目标 | 不适用 | 需要图像/坐标或其他应用接口 |
| 计算器 | Invoke `1+1` | `NormalOutput=2` | 转移到计算器 | 需接管 |
| 计算器 | Selection / Toggle / RangeValue | 当前标准界面无可用目标 | 不适用 | 不承诺 |
| 资源管理器 | Invoke(AddButton) | 标签集合发生变化 | 转移到资源管理器 | 需接管；结果计数受既有状态影响 |
| 资源管理器 | SelectionItem(iframe.html) | `IsSelected=true` | 转移到资源管理器 | 需接管 |
| 资源管理器 | Value(地址栏) | 同 AutomationId 两个目标，无法唯一定位 | 动作前拒绝 | 目标歧义 |
| 资源管理器 | Toggle(详细信息) | 无 TogglePattern，Invoke 后属性无法证明变化 | 转移到资源管理器 | 结果不可确认，不承诺 |
| 资源管理器 | ExpandCollapse(排序) | 无 | COMError | 当前不支持 |
| 资源管理器 | Scroll / RangeValue | 同 AutomationId 多目标 | 动作前拒绝 | 目标歧义 |

原始证据：

- `evidence/sp04-uia-invoke-probe.json`
- `evidence/sp04-uia-value-probe.json`
- `evidence/sp04-uia-matrix.json`、`sp04-uia-matrix.log`
- `evidence/sp04-native-matrix.json`、`sp04-native-matrix.log`
- `evidence/sp04-calculator-inventory.json`、`sp04-explorer-inventory.json`（仅保留合成测试所需控件）
- `evidence/sp04-explorer-address.json` 未生成：地址与搜索候选无法按当前值唯一确定，探针在写入前退出；失败保留在运行日志中。

## 3. 调用效率证据

原生动作探针包含全树定位，测得：

| 场景 | 单步总耗时 | 主要成本/结果 |
| --- | ---: | --- |
| 计算器 `1+1` 并清理 | 4119.7 ms | 多次全树查找与 Invoke，且抢前台 |
| 资源管理器新增标签 | 2342.6 ms | 全树枚举与标签状态读取 |
| 资源管理器选择文件 | 1253.3 ms | 全树定位与 SelectionItem |
| 资源管理器地址、树、滚动条歧义拒绝 | 约 576～582 ms | 即使未执行也要付出全树扫描成本 |
| 资源管理器 Expand 失败 | 27.7 ms | Provider 直接返回 COMError |

这些数字是当前机器、当前窗口和当前脚本下的基线，不是通用 SLA。它们证明“每步全树扫描”不能满足高效连续操作，尤其还需要处理 Provider 抢前台。

## 4. 对架构和需求的影响

1. **两阶段能力判定**：先只读获取 Pattern、可见性和目标身份；只有已有可靠后台证据的组合才直接写入。未知组合返回需要接管，不用一次真实写入来“试探”是否抢焦点。
2. **局部目标解析**：按窗口和容器代次缓存局部子树引用、RuntimeId 与元素路径；每次执行前局部复核，不重复整窗遍历。窗口、页面或布局代次变化时缓存失效。
3. **多命中失败关闭**：AutomationId 不是全局唯一键；同 ID、多 RuntimeId 或元素替换必须返回 `AMBIGUOUS_TARGET`/`TARGET_STALE`，不能取第一个。
4. **Provider 副作用分类**：区分后台支持、Provider 抢焦点、Pattern 不支持、调用失败、目标失效与结果不可确认；后台失败不得自动改物理输入。
5. **前台保护**：执行前后读取前台和焦点事实。若未知 Provider 改变前台，立即暂停后续动作并交还用户，不继续一串“理论上无抢占”的调用。
6. **效率门禁**：功能设计必须给出局部定位、热调用、长任务取消和恢复指标；全树扫描仅作为有界降级路径，不能作为每个动作默认路径。

## 5. 未覆盖

- Office、Firefox、更多 Electron、自绘商业应用和 Windows 10 尚未实测。
- 遮挡状态、巨型树和不同线程/打包 COM 模型在 SP-10、SP-12 继续验证。
- 本报告不推断其他版本记事本、计算器或资源管理器有相同行为；每次升级需回归能力组合。
