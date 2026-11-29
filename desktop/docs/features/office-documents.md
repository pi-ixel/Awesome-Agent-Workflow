# Office 文档

Office 是 Desktop 的内置 Cordis 插件。从会话文件链接或文件树打开 DOCX、XLSX、PPTX 和 PDF 时，文件跳转服务选择 Office 右栏。按文件格式加载 Univer 原生工具栏与编辑器。

- Word、Excel、PPT 支持编辑和显式保存。原文件版本变化时保留草稿并提示另存。检测到 Word 修订、Excel VBA 或 PPT 演讲者备注时仅提供另存。SSH 文件只读预览。
- PDF 默认另存。转换器报告编辑无法写入时，保留当前草稿并提示原因。草稿位于应用本机数据目录下的 `office-drafts`，再次打开原文件会恢复编辑内容。
- Word 批注和 Excel、PPT 的选区意见可以放入当前会话草稿。Agent 使用项目内的独立文件副本。用户可在原编辑草稿与 Agent 副本之间切换预览，确认后应用，再显式保存。
- 本机转换由安装包中的独立 Node 进程执行。进程使用 Univer Exchange 的授权与配额。生产配置需要核实所用 SDK 模块的嵌入与分发条件，无水印导出额度不可用时保留草稿。

开发与打包入口会准备 `office-runtime`。开发验证可使用各一份 DOCX、XLSX、PPTX 和多页 PDF，并检查文件树打开、右栏切换、批注、另存，以及关闭应用后草稿恢复。
