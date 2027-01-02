import type { AcpTransport } from "../../src/plugins/host/types.ts";

/** 接入点返回的「加工过的管道」：另一个对象，收发原样转给原始管道。 */
export function forwardingTransport(raw: AcpTransport): AcpTransport {
  return {
    get processHandle() {
      return raw.processHandle;
    },
    get isClosed() {
      return raw.isClosed;
    },
    writeLine: (line) => raw.writeLine(line),
    onLine: (handler) => raw.onLine(handler),
    onStderr: (handler) => raw.onStderr(handler),
    onExit: (handler) => raw.onExit(handler),
    close: (graceMs) => raw.close(graceMs),
    kill: () => raw.kill(),
  };
}
