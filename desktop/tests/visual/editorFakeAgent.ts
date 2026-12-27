import { asRecord } from "../../src/shared/valueGuards.ts";
import { createTransportPair } from "../../src/plugins/acpConnection/protocol/transport/inMemoryTransport.ts";

let session = 0;
export function createComposerAgent() {
  const { client, peer } = createTransportPair();
  peer.onLine((line) => {
    const request = asRecord(JSON.parse(line));
    if (!request) return;
    const { id, method } = request;
    if (typeof id !== "number" && typeof id !== "string") return;
    let result: object = {};
    if (method === "initialize") result = {
      protocolVersion: 1, agentCapabilities: {}, agentInfo: { name: "Fixture Agent", version: "1" },
    };
    if (method === "session/new") result = { sessionId: "fixture-" + ++session };
    if (method === "session/list") result = { sessions: [] };
    if (method === "session/prompt") {
      const params = asRecord(request.params);
      if (!params || typeof params.sessionId !== "string" || !Array.isArray(params.prompt))
        throw new Error("Invalid synthetic prompt");
      const wire = JSON.stringify(params.prompt);
      const first = wire.includes("findFirst");
      const next = wire.includes("findNext");
      const referenced = wire.includes("[AAW 编辑器引用 v1");
      const text = referenced && first !== next ? (first ? "FIRST" : "NEXT")
        : !referenced && !first && !next ? "PLAIN" : "INVALID";
      peer.writeLine(JSON.stringify({ jsonrpc: "2.0", method: "session/update", params: {
        sessionId: params.sessionId,
        update: { sessionUpdate: "agent_message_chunk", content: { type: "text", text } },
      } }));
      result = { stopReason: "end_turn" };
    }
    peer.writeLine(JSON.stringify({ jsonrpc: "2.0", id, result }));
  });
  return client;
}
