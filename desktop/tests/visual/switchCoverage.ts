/** Each group covers one production declaration. A declaration in a loop can render several cases. */
export const switchCoverage = {
  "plugins/voiceInput/ui/Settings.tsx": [["启用语音输入"], ["环境降噪"], ["编程术语纠正"]],
  "plugins/workbench/ui/EditorSettings.tsx": [["自动关联当前文件"], ["本地自动保存"], ["当前 SSH 项目自动保存"], ["默认软换行"]],
  "plugins/workbench/ui/settingsContributions.tsx": [["玻璃效果"]],
  "plugins/workbench/ui/CodeIntelligenceSettings.tsx": [["双击 Shift 打开全局搜索","预览搜索结果","复用临时标签页","内联预览定义","行号导航图标"],["本地代码导航与全文搜索"],["HTTP 双向导航"],["Java","TypeScript / JavaScript","Rust"],["在本机保存索引"]],
  "plugins/updates/ui/DesktopUpdate.tsx": [
    ["自动检查更新"], ["自动下载更新"], ["空闲时自动安装"], ["使用服务器加速下载", "帮助分发更新（仅上传已验证的官方安装包）"],
  ],
  "plugins/scheduledTasks/index.ts": [["关闭窗口时留在托盘"]],
  "plugins/scheduledTasks/ui/TaskViews.tsx": [["启用任务"]],
  "plugins/experiments/ui/ExperimentsSettings.tsx": [["Supervisor"]],
  "plugins/supervisor/ui/Abilities.tsx": [["会话停下时自己接着推进"], ["使用「商量」的做法"]],
  "plugins/supervisor/ui/SettingsView.tsx": [["等你处理时发系统通知", "事项做完时发系统通知"]],
  "plugins/supervisor/ui/SchedulesView.tsx": [["启用 写日报"]],
  "plugins/browser/ui/settings.tsx": [["重启后恢复标签"], ["Agent 浏览器控制"]],
  "plugins/project/ui/settings.tsx": [["在消息流中显示任务步骤"], ["问答自动应答"], ["自动归档闲置会话"]],
  "plugins/agents/ui/CustomAgentForm.tsx": [["支持自定义回答"]],
  "plugins/tools/ui/ToolManagement.tsx": [["排序键名"]],
  "plugins/skills/ui/SkillCards.tsx": [["发布准备和回滚预案的完整审查"]],
  "plugins/mcp/ui/McpView.tsx": [["AAW 内置浏览器 启用"], ["发布服务 启用"], ["发布服务 详情开关"]],
  "plugins/mcp/ui/McpServiceDetails.tsx": [["browser_open 启用"]],
} satisfies Record<string, readonly (readonly [string, ...string[]])[]>;
