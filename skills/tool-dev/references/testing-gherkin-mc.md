# 场景与抗压测试规范（Gherkin + 蒙特卡洛）

本模块约束工具交付前的自动化验证。所有测试脚本统一放在项目目录的 **`.aaw-tests/`** 下（平台安装运行快照与导出源码 ZIP 时会自动跳过该目录，不污染交付包）。

## 1. Gherkin 五类必测场景（Given / When / Then）

按工具复杂度编写可断言场景（轻工具覆盖核心与边界；多状态/持久化工具全量覆盖）：

1. **主路径（Happy Path）**：最高频核心输入产出准确结果；
2. **边界与畸形输入**：空串、纯空白、超长文本（`50 KB+`）、非法格式、中英混排 / Emoji / HTML 特殊字符（`<img onerror=...>` 等不得触发脚本执行）；
3. **取消与失败兜底**：`aawFiles.open()` 返回 `null`、接口报错/超时、`aawStore.set()` 超限抛错——均给出中文提示且**保留用户原输入**；
4. **持久化恢复**：写入 `aawStore` / `aawSecrets` 或变更 `aawSettings` 后重新初始化，状态准确还原；
5. **界面与 `aawActions` 同源幂等**：`window.aawActions.<id>(input)` 与界面按钮结果一致，同入参连续调用两次结果相同，且返回 `< 512 KB`。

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

## 2. 用户行为蒙特卡洛抗压（Monte Carlo Fuzzing）

使用**固定随机种子**（保证失败可 100% 复现）执行随机交互序列（轻工具 `60–100` 步，复杂工具 `200–500` 步）：

- **随机动作池**：随机注入边界文本、快速连点同一按钮（验证防重入）、异步执行中途切换模式/清空输入、随机组合 `aawSettings`、模拟重载恢复。
- **每步必检不变量（Invariants）**：
  1. `0` 未捕获同步异常、`0` 未处理 Promise 拒绝；
  2. 可见文本不出现 `undefined`、`NaN`、`[object Object]` 泄漏；
  3. `aawStore` 内数据始终可 JSON 序列化且总体积 `≤ 5 MB`；
  4. 任意 `aawActions` 在 `20s` 内返回且体积 `≤ 512 KB`。

## 3. 执行方式（内置零依赖基座）

可直接使用技能目录的 `scripts/aaw-test-harness.mjs`（自带 `window.aaw*` 内存仿真、`runGherkin` 与固定种子 `runMonteCarlo`），在 `.aaw-tests/run.mjs` 中通过 `node .aaw-tests/run.mjs` 跑通全绿后再交付，并在回复末尾简要列出通过的 Gherkin 场景数、蒙特卡洛步数与随机种子。
