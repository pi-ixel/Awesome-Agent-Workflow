# Maven 命令听写

开启术语纠错后，单独说 “Maven clean install” 会得到 `mvn clean install`。单独的命令不带句末标点。带中文引导词时保留中文和标点，例如“请运行 mvn package。”。只有定稿会规范命令，预览可能暂时显示近音字。听写结果仍由用户审阅，语音服务不会执行命令。

## 识别边界

- 按完整口令匹配 Maven 或 mvn、可选的 clean 和常用构建阶段。允许一句里用“然后”连接两条命令。带参数、路径、代码或引号的片段不做这项转换。
- 对于近音或短的运行、执行请求，TinyASR 最多复用一次同段编码进行第二次搜索。缺少编码就保留原文。复核必须给出完整英文口令，前缀和命令数量要一致。第一遍听清的目标必须相同，包括是否有 clean。
- 关闭纠错时跳过命令处理。内置纠错不会把“麻烦”直接改成 `mvn`。本次没有训练模型，也没有改动语音采集和发送逻辑。

## 2026-12-29 本机回放

Windows x64，基线 `806feee2dd`，TinyASR 中文模型，beam 4。按语音进程 `--replay` 的 final 事件拼接。命令命中要求有正确的 `mvn`、目标顺序和空格，同句多条需全部命中。

| 音频                                          | 结果                                                                             |
| --------------------------------------------- | -------------------------------------------------------------------------------- |
| 第一批真人调优，8 句                          | 基线 0/8，调优后 8/8                                                             |
| 第二批真人，4 条新命令和 1 条普通中文         | 首次盲测命令 1/4，普通中文保持。纳入调优后命令 4/4，普通中文仍保持               |
| 最终程序，Huihui 快、慢两组调优语音           | 命令分别 12/12 和 11/12，忽略标点的整句分别 11/12 和 10/12                       |
| 最终程序，另取 12 句 Huihui 常速语音          | 命令和整句均为 9/12。三句漏识别涉及 installer 或“没问”                           |
| 普通中文、人名、非 Maven 命令等 46 句合成反例 | 与基线定稿 46/46 逐字相同                                                        |
| 仓库 terms4                                   | 原始转写 20/20 与试用基准一致。定稿目标词 20/20，原有 Git、npm 和 Cargo 命令 4/4 |

真人录音仅用于本机调优，复核后已删除。最后针对合成语音中“没问”和英文 clean 的提示调整只复测了合成集。真人两批均已参与调优，不能推算其他口音的准确率。测试未覆盖已安装的 Desktop。

## 复测

在 `voice-input` 下准备好 `dist` 中的模型和 VAD 后运行以下命令。

```powershell
$env:VOICE_FIXTURES = "$PWD/tests/fixtures"
cargo test --release --locked -- --include-ignored --skip calibration_without_model
python -X utf8 tests/trial.py dist/aaw-voice.exe
python -X utf8 tests/measure.py dist/aaw-voice.exe tests/fixtures --accept
```

[命令回放用例](../../../services/voice-input/tests/protocol.rs)使用的 5 条 [WAV](../../../services/voice-input/tests/fixtures/maven) 均由 Windows SAPI Huihui 合成，16 kHz 单声道、16 位 PCM。按 [独立集脚本](../../../services/voice-input/tests/independent.ps1) 的方法生成。`clean-install`、`package`、`spoken-alias`、`unit-tests` 使用默认语速，朗读文本依次为 “Maven clean install”、“Maven package”、“帮我执行 Marvin clean install”、“帮我执行单元测试”。`clean-package` 使用语速 -1，朗读“现在运行一次 Maven clean package”。
