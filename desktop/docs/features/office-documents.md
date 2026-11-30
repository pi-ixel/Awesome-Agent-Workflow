# Office 文档

Office 是 Desktop 的内置 Cordis 插件。从会话文件链接或文件树打开 DOCX、XLSX、PPTX 和 PDF 时，文件跳转服务选择 Office 右栏。编辑器随文件类型按需加载。Excel 的簇状柱形图在原工作表锚点绘制，随数值、滚动和缩放更新。

- Word、Excel、PPT 支持编辑和显式保存。原文件版本变化时保留草稿并提示另存。检测到 Word 修订、Excel VBA 或 PPT 演讲者备注时仅提供另存。SSH 文件只读预览。
- Excel 沿用工作簿的隐藏工作表设置。各表按行列范围计算的网格合计超过 200 万格时，改为按非空单元格分页的只读预览。
- PDF 默认另存。转换器报告编辑无法写入时，保留当前草稿并提示原因。草稿位于应用本机数据目录下的 `office-drafts`，再次打开原文件会恢复编辑内容。
- 在文档中写批注并加入会话草稿。发送后，Office 插件接收与本次选区匹配的 Agent 回复，通过当前编辑器更新草稿。PPT 批注记录所选幻灯片及单个文本框的形状 ID。可以在右栏撤销，点击保存才写入原文件。等待期间文档发生编辑时需要重新选择。
- PPTist 在沙箱内导入 PPTX，通过专用消息端口与 Office 插件同步草稿。Word 使用 DOCX Editor，Excel 使用 ExcelJS 读取、FortuneSheet 编辑，PDF 使用 PDF.js。四种编辑器均从宿主提供的文件字节打开。保存时在原 OOXML 包中更新支持的部件，PDF 在本地写入标注。暂时无法映射的编辑保留在草稿中。

首次开发或构建需获取固定版本的 [PPTist 源码](https://github.com/pipipi-pikachu/PPTist/tree/f3b57809f553d80782357639e292a475fe71a9ca) 和锁定的依赖，之后复用本机构建缓存。PPTist 使用 AGPL-3.0，适配源码位于 `desktop/office-pptist`，许可证随编辑器一起打包。

开发与打包入口会准备 `office-runtime`。开发验证可使用各一份 DOCX、XLSX、PPTX 和多页 PDF，并检查文件树打开、右栏切换、批注、另存，以及关闭应用后草稿恢复。
