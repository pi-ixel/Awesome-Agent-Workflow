import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import {
  operations,
  capability,
  checkDeclarations,
  declaration,
  operationKeys,
} from "../../src/plugins/agentRuntime/service.ts";
import { declarations as acp } from "../../src/plugins/acpRuntime/sessions/operations.ts";
import { declarations as sdk } from "../../src/plugins/codeagentSdk/sessions/operations.ts";
import { minimalOperations } from "../helpers/limitedRuntime.ts";

it("十个领域的操作名唯一，关键功能不能通过声明为不支持绕过验收", () => {
  expect(Object.keys(operations)).toEqual([
    "connection",
    "session",
    "conversation",
    "model",
    "context",
    "interaction",
    "tools",
    "skills",
    "changes",
    "execution",
  ]);
  expect(new Set(operationKeys).size).toBe(operationKeys.length);
  for (const provider of [acp, sdk]) {
    for (const key of [
      "session.load",
      "session.restore",
      "session.list",
      "conversation.send",
      "changes.forTurn",
      "changes.undo",
      "execution.acquire",
    ] as const) {
      expect(declaration(provider, key), key).not.toBe("unsupported");
    }
  }
});

it("设计表逐项核对操作目录，不能从两个实现和契约同时删掉功能", () => {
  const design = readFileSync(
    "docs/architecture/agent-runtime-capabilities.md",
    "utf8",
  );
  const documented = [
    ...design.matchAll(/^\| ([a-z]+) ·[^|]+\|\s*`([^`]+)`/gm),
  ].flatMap(([, domain, methods]) =>
    methods!.split(",").map((name) => domain + "." + name.trim()),
  );
  expect(documented.sort()).toEqual([...operationKeys].sort());
});

describe.each([
  ["ACP", acp],
  ["SDK", sdk],
  ["最小实现", minimalOperations],
] as const)("%s 的逐项能力契约", (_, provider) => {
  it.each(operationKeys)("%s 必须显式声明，释放后不会错误显示可用", (key) => {
    const mode = declaration(provider, key);
    expect(["implemented", "conditional", "unsupported"]).toContain(mode);
    const status = capability(provider, key);
    expect(status.state).toBe(
      mode === "implemented"
        ? "available"
        : mode === "conditional"
          ? "unknown"
          : "unsupported",
    );
    if (mode !== "implemented") expect(status.reason).toBeTruthy();
    const retired = capability(provider, key, undefined, false, true);
    expect(retired.state).toBe(
      mode === "unsupported" ? "unsupported" : "unavailable",
    );
    expect(retired.reason).toBeTruthy();
    const incomplete = structuredClone(provider);
    const [domain, entry] = key.split(".") as [keyof typeof provider, string];
    Reflect.deleteProperty(incomplete[domain], entry);
    expect(() => checkDeclarations(incomplete)).toThrow(key);
  });
});
