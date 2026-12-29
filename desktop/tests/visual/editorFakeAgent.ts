import { asRecord } from "../../src/shared/valueGuards.ts";
import { createTransportPair } from "../../src/plugins/acpConnection/protocol/transport/inMemoryTransport.ts";

let session = 0;
export function createComposerAgent(record?: (count: number) => void) {
  const { client, peer } = createTransportPair();
  peer.onLine((line) => {
    const request = asRecord(JSON.parse(line));
    if (!request) return;
    const { id, method } = request;
    if (typeof id !== "number" && typeof id !== "string") return;
    let result: object = {};
    if (method === "initialize")
      result = {
        protocolVersion: 1,
        agentCapabilities: {},
        agentInfo: { name: "Fixture Agent", version: "1" },
      };
    if (method === "session/new")
      result = { sessionId: "fixture-" + ++session };
    if (method === "session/list") result = { sessions: [] };
    if (method === "session/prompt") {
      const params = asRecord(request.params);
      if (
        !params ||
        typeof params.sessionId !== "string" ||
        !Array.isArray(params.prompt)
      )
        throw new Error("Invalid synthetic prompt");
      const refs: unknown[] = [];
      for (const block of params.prompt) {
        const value = asRecord(block)?.text;
        if (typeof value !== "string") continue;
        for (const part of value.split("[AAW 编辑器引用 v1").slice(1)) {
          const parsed: unknown = JSON.parse(part.split("\n")[1] ?? "");
          if (!Array.isArray(parsed) || parsed.length === 0)
            throw Error("Malformed editor reference");
          refs.push(...(parsed as unknown[]));
        }
      }
      if (!refs.length && JSON.stringify(params.prompt).includes("import java.util.ArrayList;"))
        throw Error("Source leaked into plain message");
      record?.(refs.length);
      const wire = JSON.stringify(refs);
      const first = wire.includes("findFirst");
      const next = wire.includes("findNext");
      const referenced = refs.length === 1;
      const ref = asRecord(refs[0]);
      const selected = asRecord(ref?.selection)?.text;
      const dropped = referenced && typeof ref?.path === "string" &&
        ref.path.endsWith("SysUserServiceImpl.java") && typeof selected === "string" &&
        selected.trim() === "import java.util.ArrayList;";

      const which = typeof selected === "string" && selected.trim() === 'String key = "alpha";' ? "alpha" :
        typeof selected === "string" && selected.trim() === 'String key = "bravo";' ? "bravo" : null;
      const text = refs.length === 0 && !/String key|Twin\.java/.test(JSON.stringify(params.prompt)) ? "PLAIN" :
        referenced && which && typeof ref?.path === "string" && ref.path.endsWith("Twin.java") &&
        !wire.includes(which==="alpha"?"bravo":"alpha") ? "MATCH_"+which : "INVALID";
      peer.writeLine(
        JSON.stringify({
          jsonrpc: "2.0",
          method: "session/update",
          params: {
            sessionId: params.sessionId,
            update: {
              sessionUpdate: "agent_message_chunk",
              content: { type: "text", text },
            },
          },
        }),
      );
      result = { stopReason: "end_turn" };
    }
    peer.writeLine(JSON.stringify({ jsonrpc: "2.0", id, result }));
  });
  return client;
}
