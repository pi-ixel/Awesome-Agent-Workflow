# SP-09 MCP 契约、取消、重试与资源预算

## 1. 结论

统一的请求状态和独立控制通道可以覆盖取消、超时、旧代次、迟到结果与背压。AAW 通用 MCP 代理不能直接承担这一完整契约：其端点串行锁覆盖上游调用，方法表不转发 `notifications/cancelled`，见 SP-01。

隔离 HTTP/JSON-RPC 装配原型最终 9/9 项检查通过。该结果证明推荐契约可实现，不是 DeskPilot 集成已完成端到端验收。

## 2. 实测结果

| 场景 | 直接结果 |
| --- | --- |
| 缺参数、类型错误、跨会话、旧服务代次 | 分别在执行前返回 MISSING_ARGUMENT、INVALID_PARAMS、ACCESS_DENIED、STALE_GENERATION |
| 旧目标、旧观察、旧审批、输入超限 | 分别在执行前返回 TARGET_STALE、OBSERVATION_STALE、APPROVAL_INVALIDATED、INPUT_BUDGET_EXCEEDED |
| 执行前取消 | `not_sent`，副作用数 0；控制往返 1.932 ms |
| 执行中取消 | `cancelled + sideEffect=unknown`；控制往返 13.882 ms |
| 副作用后取消 | 原结果保持 `executed`，记录 `late_cancel_recorded=true`，不改写历史 |
| 客户端超时、服务后完成 | 客户端为 unknown，之后按原 requestId 读到 `executed` |
| 可能已发送后的重试 | 返回 `reobserve_required`，副作用数不增加，不自动重放 |
| 证据保存失败 | 动作保持 `executed`，`evidenceAvailable=false`、`EVIDENCE_WRITE_FAILED` |
| 长结果 | 明确 `truncated=true` 和总量，不把截断内容当完整结果 |
| 并发超过预算 | 第三个请求返回 `BACKPRESSURE`，前两个可由独立控制通道取消 |

原始证据：`evidence/sp09-mcp-reliability.json`、`sp09-mcp-reliability.log`。日志中的 `ConnectionAbortedError` 来自故意制造的客户端超时，服务随后仍完成并保存原请求结果；该异常是测试场景的一部分。

AAW 既有 Browser Rust 测试 89/89 通过，覆盖会话取消、主子隔离、旧代次、预算、迟到取消和清理，见 `evidence/sp09-browser-runtime-tests.log`。

## 3. 请求状态机

```mermaid
stateDiagram-v2
    [*] --> Rejected: 参数、权限、目标或预算校验失败
    [*] --> Accepted: 校验通过
    Accepted --> NotSent: 派发前取消
    Accepted --> PossiblySent: 已派发，副作用尚未确认
    PossiblySent --> Cancelled: 执行中取消，副作用未知
    PossiblySent --> Executed: 执行器报告完成
    Executed --> Confirmed: 目标状态或业务事实读回
    Executed --> ExecutedWithUnknown: 超时、断连或证据不足
    PossiblySent --> Executed: 客户端已超时，服务迟到完成
    Executed --> LateCancelRecorded: 完成后收到取消，只追加事实
```

结果必须分别携带请求阶段、副作用状态、业务确认、证据可用性和原 requestId。`executed` 不自动等于 `confirmed`。

## 4. 重试、超时与背压规则

1. `not_sent` 可按权限与目标当前状态重新发起；`possibly_sent` 和客户端超时先重新观察，不自动重放。
2. 迟到响应只关联原请求，不覆盖新代次或新目标；执行后取消只追加记录。
3. 普通调用锁不得阻塞取消控制通道；控制面必须有独立优先级和自身超时。
4. 超时预算覆盖排队、审批、执行和读回，不在外层提前报错后让内层无期限执行。
5. 长文本、图片、UIA 树、DOM、并发和队列都设置上限；截断和背压显式返回。
6. 证据失败与动作结果分别表达，不伪造成动作失败，也不伪造证据存在。
7. 所有错误码映射到同一分类，不允许 UIA、CDP、坐标和脚本入口各自发明相互矛盾的成功语义。

## 5. 设计输入与未覆盖

- DEC-T05：采用能力/目标/代次/预算错误分类；DEC-T08：取消必须测量控制延迟，不能只看最终结果。
- 原型延迟是当前本机单次装配值，p50/p95、持续背压和大量迟到结果在 SP-12 测量。
- 真实 DeskPilot 工具与 AAW 宿主控制面的端到端取消、断连和进程恢复，需在集成实现后复验；本报告不以原型代替该验收。
