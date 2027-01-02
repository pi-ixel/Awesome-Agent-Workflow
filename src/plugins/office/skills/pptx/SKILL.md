---
name: pptx
description: 使用 AAW Desktop 和 aaw-slides 查看、新建或编辑本机 PPTX 文稿。
---

# 编辑演示文稿

- 用本轮提供的 CLI 路径和会话描述文件执行命令。每次都传 `--session`。第一次写入时会取得本轮编辑权，后续每条成功的写入都会保存到原件。用户可在 Desktop 同步查看。
- 用 `get` 查看文稿，使用 `query` 找到页面或对象。批注提供了稳定对象 ID 时，先执行 `get --object <ID>`，仅修改指定的对象或区域。用 `query slide` 返回的 `id` 与 `path` 对照当前页序。XML 文件名里的数字与页序分别读取。查到多个同名单元格时，用所在页、表头及相邻单元格核对，再用稳定 ID 约束写入。
- 写操作使用 `set`、`add`、`remove` 或 `apply`。根据 `aaw-slides --help` 获得语法，提供当前版本 `--expect-version`。批量修改前先读目标，遇到版本冲突时重新读取并判断用户的更新，避免覆盖其他人的修改。对整个单元格执行 `format` 采用该单元格的 `version`。对段落或文字区间执行支持对应路径的命令时，读取该路径自身的 `version`。
- `get` 返回的位置和尺寸以 px 计。把这些值传回 CLI 时写成 `100px` 或明确的 `75pt`，裸数字会按 EMU 解析。新增文本框时，将文字和最终位置一次提交，例如 `add /slide[1] --type textbox --prop "text=汇报标题" --prop x=100px --prop y=200px --prop width=1080px --prop height=150px --expect-version <页序版本> --session <会话描述文件>`。修改现有文本框时，同一条 `set` 提交需要一起变化的属性。
- 修改后按稳定 ID 重新读取目标。验证字号时，从 `paragraphs[].runs` 读取覆盖该选区的文字，纯文本则看 `plainFlow.runs`。返回的 `size` 单位是 px（18 pt = 24 px），写入字号可用 `--prop size=18pt`。核对页码、文字和属性后，再向用户概述改动。如果 Desktop 提示有未保存的人工编辑，请告知用户先在 Desktop 保存或放弃，再发起新一轮。仅通过本轮会话进行修改，不使用无会话的 `create` 或其他方式写文件。
- 形状、文本框、图片及组合效果使用 `set /slide[1]/shape[1] --prop 'effects={"shape":{"shadow":{"kind":"outer","angle":45,"blur":4,"distance":3,"transparency":50}}}' --expect-version <effects_version> --session <描述文件>`。先用 `get` 读取对象的 `effects` 和 `effects_version`（缺省为 0），只传变更字段。长度用磅，角度用度，透明度与大小用百分数。形状用 `shape`，文字用 `text`。均可设置 `shadow`（outer、inner、perspective）、`glow`、`softEdge`、`reflection`、`rotation3d` 及 `format3d`。组合的棱台、深度及文字效果请改成员。文字填充和轮廓示例为 `{"text":{"fill":{"color":"#123456"},"outline":{"width":1,"dash":"solid","color":"#FFFFFF"}}}`。用 `{"shape":{"glow":null}}` 清除发光，保留其他效果。批量编辑用 `apply`，每项 `property` 为 `effects`，`text` 为 JSON 字符串，组合用 `get` 返回的稳定标识 `object`。
- 表格操作先执行 `get /slide[1]/table[1]`（页码和表号按实际替换），读取表格的 `id`、`structure_version`、`rows` 和合并范围。使用 `table-edit <表格路径> --object <表格ID> --expect-version <structure_version> --edit <JSON> --session <描述文件>`。行列从 1 开始，尺寸使用 EMU（1 pt = 12700 EMU）。例如 `{"kind":"batch","edits":[{"kind":"resizeColumn","col":1,"width":1270000},{"kind":"paste","row":1,"col":1,"values":[["标题","金额"]]}]}`。需要扩容时先在同一批中指定 `insertRow` 或 `insertColumn` 和位置 `at`。普通单元格按指定行列数拆分用 `divide`，取消合并用 `split`，合并用 `merge`。写后重读表格并核对邻格。
- 批量设置边框示例 `table-edit` 的 `--edit` 传 `{"kind":"setBorders","area":[2,1,3,4],"range":"outside","color":"#4472C4","widthPt":2.25,"dash":"lgDash"}`。area 为起始行、起始列、行数、列数，必须包含完整合并格。范围支持 all、inside、horizontal、vertical、outside、left、top、right、bottom、diagonalDown、diagonalUp、none。两种斜线分别按单元格应用，合并格按一个格处理。宽度单位为磅，默认 0.75 磅、实线、主题深色。none 清除选区边框，erase 为 true 时只清除指定范围。原来的单边命令仍可用。
- 只改已有框线时给 setBorders 增加 mode。color 只传 color，width 只传 widthPt，dash 只传 dash。例如 {"kind":"setBorders","area":[1,1,1,2],"range":"all","mode":"color","color":"#0088FF"} 保留粗细和线型，不补缺线。mode 为 range 时按指定粗细和线型补齐目标范围，已有线保留各自颜色。省略 mode 时按完整画笔应用全部属性。
- 全字替换用 `set / --find "C++" --whole-word --replace "Rust"` 并带上版本与会话。仅当两侧没有相邻单词字符时匹配，不能与 `--regex` 混用。
- 如果本轮没有有效的 PPTX 会话，先按 Desktop 提示让用户指定演示文稿。远程文稿只读，旧版 `.ppt` 不在此技能范围内。
