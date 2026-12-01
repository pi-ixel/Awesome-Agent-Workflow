# AgentCenter 企业市场

在「插件管理 → 技能」打开「企业市场」，或在「插件管理 → MCP」选择「从企业市场导入」。列表由 AgentCenter 查询，详情展示当前版本。打开市场前，Desktop 不发起市场请求。

## 安装到 CodeAgent

- 技能包预检要求一个可供 CodeAgent 识别的 `SKILL.md`，并校验压缩包路径、条目数和解压大小。预检展示实际目标及可展开的文件清单，确认后导入用户级 `~/.cac/skills`。
- MCP 预检只接受可映射成一条 Streamable HTTP Managed MCP 的配置。凭据值在 Rust 中剔除，配置保留本地凭据引用。目标和凭据需求会在确认前显示，导入时记录为禁用。
- 本地同名内容保留。安装成功后留在详情，可以从「查看本地条目」定位到 CodeAgent 的管理页。项目级原生 MCP 冲突由现有会话注入规则处理。

## 授权与验收

Rust 市场宿主固定直连 AgentCenter 用户门户，按操作选择端点并关闭自动重定向。授权值通过企业批准的方式交给 Desktop 进程的 `AAW_AGENTCENTER_ACCESS_TOKEN`，或由 Windows 凭据管理器中的 `aaw/agentcenter/access-token` 提供。凭据在用户访问市场时读取。授权恢复后可以在当前页面重试，安装需要重新预检和确认。

真实门户的端到端验收需要专门授权以及有权访问的市场样本。技能验收覆盖 CodeAgent 对安装目录的识别，MCP 验收覆盖禁用导入和手动启用后的连接。受控测试使用模拟市场条目、临时技能目录和临时 MCP 配置。
