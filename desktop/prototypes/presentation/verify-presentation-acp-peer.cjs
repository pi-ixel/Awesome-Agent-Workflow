const { randomUUID } = require("node:crypto");
const { execFileSync } = require("node:child_process");
const { createInterface } = require("node:readline");

const file = process.argv[2];
if (!file || !/^[^\\/:]+\.pptx$/i.test(file)) {
  throw new Error("需要提供项目目录中的 PPTX 文件名");
}
const text = `[打开交付复盘](./${encodeURIComponent(file)})`;
const send = (message) =>
  process.stdout.write(`${JSON.stringify({ jsonrpc: "2.0", ...message })}\n`);

createInterface({ input: process.stdin }).on("line", (line) => {
  const { id, method, params } = JSON.parse(line);
  if (id === undefined) return;
  switch (method) {
    case "initialize":
      send({
        id,
        result: {
          protocolVersion: 1,
          agentCapabilities: {},
          agentInfo: { name: "PPTX 验收" },
        },
      });
      break;
    case "session/new":
      send({ id, result: { sessionId: randomUUID() } });
      break;
    case "session/prompt": {
      let reply = text;
      if (process.argv.includes("--resize-feed")) {
        reply = Array.from({ length: process.argv.includes("multi") ? 5 : 30 }, (_, i) =>
          `### 验收步骤 ${i + 1}\n\n检查演示文稿在宽窄布局中的缩略图、属性面板与工具栏，以及信息流滚动位置。\n\n- 比对保存后的字号与页面尺寸\n- 核对文件路径与稳定对象标识\n\n\`\`\`text\nrequestResize --width ${600 + i * 10}\n\`\`\``,
        ).join("\n\n") + "\n\n验收信息流完成";
      }
      if (process.argv.includes("--pptx-skill")) {
        const prompt = params.prompt.find((block) => block.type === "text")?.text ?? "";
        const cli = prompt.match(/^CLI 路径：(.+)$/m)?.[1];
        const session = prompt.match(/^会话描述文件：(.+)$/m)?.[1];
        if (!prompt.includes("<desktop-pptx-skill>") || !cli || !session) {
          reply = "没有收到 PPTX Skill";
        } else {
          const args = ["--session", session];
          const current = JSON.parse(execFileSync(cli, ["get", ...args], { encoding: "utf8", windowsHide: true }));
          const changed = JSON.parse(execFileSync(cli, [
            "add", "/slide[1]", "--type", "textbox",
            "--expect-version", String(current.orderVersion),
            "--prop", "text=PPTX Skill 已编辑", "--prop", "x=100px", "--prop", "y=200px",
            "--prop", "width=1080px", "--prop", "height=150px", ...args,
          ], { encoding: "utf8", windowsHide: true }));
          const box = changed.deck.slides[0].shapes.find(({ id }) => id === changed.insertedObject);
          if (!box || box.x !== 100 || box.y !== 200 || box.w !== 1080 || box.h !== 150 ||
              changed.dirty || changed.history.length !== 0) {
            throw new Error("文本框应一次提交文字和最终尺寸");
          }
          reply = "PPTX 原件已更新";
        }
      }
      send({
        method: "session/update",
        params: {
          sessionId: params.sessionId,
          update: { sessionUpdate: "agent_message_chunk", content: { type: "text", text: reply } },
        },
      });
      if (process.argv.includes("--resize-feed") && process.argv.includes("stream")) {
        let chunk = 0;
        const timer = setInterval(() => {
          send({ method: "session/update", params: { sessionId: params.sessionId, update: {
            sessionUpdate: "agent_message_chunk", content: { type: "text", text: "\n\n正在生成第 " + ++chunk + " 段验收记录。" },
          } } });
          if (chunk === 120) {
            clearInterval(timer);
            send({ id, result: { stopReason: "end_turn" } });
          }
        }, 250);
        timer.unref();
        break;
      }
      send({ id, result: { stopReason: "end_turn" } });
      break;
    }
    default:
      send({ id, error: { code: -32601, message: "不支持此方法" } });
  }
});
