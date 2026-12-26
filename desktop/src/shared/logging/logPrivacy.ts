const privateKey =
  /password|token|secret|authorization|cookie|api[_-]?key|private[_-]?key|prompt|content|payload|stdin|stdout|stderr|args|^text$|^line$/i;
export function redactText(value: string): string {
  if (containsEditorReference(value)) return "[REDACTED]";
  return value
    .slice(0, 4096)
    .replace(
      /(bearer\s+|(?:password|token|secret|authorization|api[_-]?key)["']?\s*[=:]\s*["']?(?:bearer\s+)?)[^\s"',;}]+/gi,
      "$1[REDACTED]",
    )
    .replace(/https?:\/\/[^\s]+/g, (url) =>
      url.includes("@") ? "[REDACTED URL]" : url.split(/[?#]/)[0]!,
    );
}
const editorReference = "[AAW 编辑器引用 v1";

function containsEditorReference(line: string): boolean {
  if (line.includes(editorReference)) return true;
  if (!line.includes("\\u")) return false;
  // 只在检测副本还原转义，包括外层 JSON 对反斜杠的再次转义。
  const decoded = line.replace(
    /\\+(?:u([0-9a-fA-F]{4}))?/g,
    (slashes, hex?: string) =>
      hex ? String.fromCharCode(parseInt(hex, 16)) : slashes,
  );
  return decoded.includes(editorReference);
}

// 引用正文可能包含任意引号、换行和嵌套 JSON。只识别标记，整条诊断只留
// RPC 信封，不尝试用结束符推算选区边界。普通帧保持原始空白和编码。
export function redactEditorReference(line: string): string {
  if (!containsEditorReference(line)) return line;
  try {
    const frame: unknown = JSON.parse(line);
    if (frame && typeof frame === "object" && !Array.isArray(frame)) {
      const { id, method } = frame as Record<string, unknown>;
      return JSON.stringify({
        jsonrpc: "2.0",
        id:
          typeof id === "number" ||
          (typeof id === "string" && /^[\w.-]{1,128}$/.test(id))
            ? id
            : undefined,
        method:
          typeof method === "string" && /^[\w./-]{1,128}$/.test(method)
            ? method
            : undefined,
        ["error" in frame ? "error" : "result" in frame ? "result" : "params"]:
          "[REDACTED]",
      });
    }
  } catch {
    // 截断的原始输出也不能原样写入日志。
  }
  return "[REDACTED]";
}
export function redactAcpRaw(value: string): string {
  return redactEditorReference(value).replace(
    /(bearer\s+)[^\s"',;}\\]+/gi,
    "$1[REDACTED]",
  );
}

/** Agent 的连接错误可能回显完整地址、请求头或命令参数。 */
export function mcpFailureMessage(error: unknown): string {
  const message = typeof error === "string" ? error : "";
  if (/401|403|unauthori[sz]ed|forbidden|authenticat/i.test(message))
    return "认证失败或服务拒绝了访问";
  if (/timed?\s*out|timeout|超时/i.test(message)) return "连接超时";
  if (/tls|certificate|ssl|证书/i.test(message))
    return "TLS 或服务证书校验失败";
  if (
    /connection refused|unreachable|dns|name resolution|network/i.test(message)
  )
    return "无法连接服务器，请检查地址和网络";
  if (/404|not found/i.test(message)) return "找不到 MCP 服务端点";
  if (/invalid|protocol|content.type/i.test(message))
    return "服务的 MCP 协议响应无效";
  return "MCP 服务连接或初始化失败";
}
export function redactContext(value: unknown, depth = 0): unknown {
  if (depth > 5) return "[truncated]";
  if (typeof value === "string") return redactText(value);
  if (value instanceof Error)
    return {
      name: value.name,
      message: redactText(value.message),
      stack: redactText(value.stack ?? ""),
    };
  if (Array.isArray(value))
    return value.slice(0, 20).map((v) => redactContext(v, depth + 1));
  if (value && typeof value === "object")
    return Object.fromEntries(
      Object.entries(value)
        .slice(0, 40)
        .map(([k, v]) => [
          k,
          privateKey.test(k) ? "[REDACTED]" : redactContext(v, depth + 1),
        ]),
    );
  return typeof value === "bigint" ? String(value) : value;
}
