import { readFileSync, readdirSync } from "node:fs";
import { resolve, relative, dirname } from "node:path";
import ts from "typescript";
import { describe, expect, it } from "vitest";

/** Follow imports, re-exports and literal dynamic imports, including type imports. */
const parsed = new Map<string, readonly string[]>();
function dependencies(file: string, source: string): readonly string[] {
  // 同一份源码会从多个起点走到，只解析一次。
  const known = parsed.get(source);
  if (known) return known;
  const result: string[] = [];
  const ast = ts.createSourceFile(file, source, ts.ScriptTarget.Latest, true);
  const visit = (node: ts.Node) => {
    const specifier =
      ts.isImportDeclaration(node) || ts.isExportDeclaration(node)
        ? node.moduleSpecifier
        : ts.isCallExpression(node) &&
            (node.expression.kind === ts.SyntaxKind.ImportKeyword ||
              (ts.isIdentifier(node.expression) &&
                node.expression.text === "require"))
          ? node.arguments[0]
          : ts.isImportTypeNode(node) && ts.isLiteralTypeNode(node.argument)
            ? node.argument.literal
            : undefined;
    if (specifier && ts.isStringLiteral(specifier)) result.push(specifier.text);
    ts.forEachChild(node, visit);
  };
  visit(ast);
  parsed.set(source, result);
  return result;
}

const enhancementPath =
  /^plugins\/agents\/enhancements\/(icode|codeagent|antigravity|codex)\//;

function violations(
  files: Map<string, string>,
  roots: string[],
  allowedVendor?: string,
): string[] {
  const found = new Set<string>();
  const seen = new Set<string>();
  const walk = (file: string) => {
    if (
      seen.has(file) ||
      (!allowedVendor && file === "plugins/agents/registry/builtins.ts")
    )
      return;
    seen.add(file);
    for (const specifier of dependencies(file, files.get(file) ?? "")) {
      if (!specifier.startsWith(".")) continue;
      const base = relative(
        process.cwd(),
        resolve(dirname(file), specifier),
      ).replaceAll("\\", "/");
      const target = [
        base,
        `${base}.ts`,
        `${base}.tsx`,
        `${base}/index.ts`,
      ].find((candidate) => files.has(candidate));
      if (!target) continue;
      const vendor = enhancementPath.exec(target)?.[1];
      if (vendor && vendor !== allowedVendor) found.add(`${file} -> ${target}`);
      else walk(target);
    }
  };
  roots.forEach(walk);
  return [...found].sort();
}

describe("enhancement dependency boundary", () => {
  it.each([
    'import { x } from "../plugins/agents/enhancements/icode/vendor.ts";',
    'export * from "../plugins/agents/enhancements/icode/vendor.ts";',
    'const load = () => import("../plugins/agents/enhancements/icode/vendor.ts");',
    'type X = import("../plugins/agents/enhancements/icode/vendor.ts").X;',
    'const x = require("../plugins/agents/enhancements/icode/vendor.ts");',
  ])("rejects direct and hidden imports: %s", (source) => {
    const files = new Map([
      ["ui/view.ts", 'import "../core/barrel.ts";'],
      ["core/barrel.ts", source],
      ["plugins/agents/enhancements/icode/vendor.ts", ""],
    ]);
    expect(violations(files, ["ui/view.ts"])).toEqual([
      "core/barrel.ts -> plugins/agents/enhancements/icode/vendor.ts",
    ]);
  });

  it("rejects CodeAgent imports through shared barrels too", () => {
    expect(
      violations(
        new Map([
          ["ui/view.ts", 'export * from "../core/barrel.ts";'],
          [
            "core/barrel.ts",
            'export * from "../plugins/agents/enhancements/codeagent/adapter.ts";',
          ],
          ["plugins/agents/enhancements/codeagent/adapter.ts", ""],
        ]),
        ["ui/view.ts"],
      ),
    ).toEqual([
      "core/barrel.ts -> plugins/agents/enhancements/codeagent/adapter.ts",
    ]);
  });

  it("permits vendor assembly only at the designated composition root", () => {
    expect(
      violations(
        new Map([
          ["plugins/agents/registry/registry.ts", 'import "./builtins.ts";'],
          [
            "plugins/agents/registry/builtins.ts",
            'import "./enhancements/icode/vendor.ts";',
          ],
          ["plugins/agents/enhancements/icode/vendor.ts", ""],
        ]),
        ["plugins/agents/registry/registry.ts"],
      ),
    ).toEqual([]);
  });

  it("shared modules cannot reach vendor implementation through a barrel", () => {
    const root = resolve("src");
    const files = new Map<string, string>();
    const scan = (directory: string) => {
      for (const entry of readdirSync(directory, { withFileTypes: true })) {
        const path = resolve(directory, entry.name);
        if (entry.isDirectory()) scan(path);
        else if (/\.tsx?$/.test(path))
          files.set(
            relative(root, path).replaceAll("\\", "/"),
            readFileSync(path, "utf8"),
          );
      }
    };
    scan(root);
    const roots = [...files.keys()].filter(
      (file) => !enhancementPath.test(file),
    );
    expect(violations(files, roots)).toEqual([]);
    for (const vendor of ["icode", "codeagent", "antigravity", "codex"])
      expect(
        violations(
          files,
          [...files.keys()].filter(
            (file) => enhancementPath.exec(file)?.[1] === vendor,
          ),
          vendor,
        ),
      ).toEqual([]);
  });

  // 扫描全部共享源码，CI 并行时接近默认 5 秒上限
  it("keeps vendor-specific fields out of shared code outside explicit protocol and host adapters", { timeout: 20_000 }, () => {
    const bad: string[] = [];
    const vendorHostBoundary = new Map<string, readonly string[]>([
      // 仅宿主适配器声明原生鉴权状态中的凭据来源。
      ["adapters/codehub.ts", ["codeagent"]],
      ["adapters/trace.ts", ["codeagent_trace", "chrys_trace"]],
      [
        "adapters/codeagentSdk.ts",
        [
          "CodeAgentSdkHost",
          "CodeAgentSdkConnection",
          "createCodeAgentSdkHost",
          "codeagent_sdk_open",
          "codeagent_sdk_close",
          "codeagent_sdk_request",
          "codeagent_sdk_subscribe",
          "codeagent_sdk_unsubscribe",
          "SDK_NOT_SENT CodeAgent 连接句柄无效",
          "SDK_NOT_SENT CodeAgent 版本无效",
          "SDK_NOT_SENT CodeAgent 连接已关闭",
          "SDK_UNKNOWN CodeAgent 连接已关闭，请核对执行结果",
        ],
      ],
      ["filesystem/skillLibrary.ts", ["cleanupCodeAgent"]],
      [
        "index.ts",
        ["readCodeAgentCredit", "readCodeAgentTokenQuota", "codeagentSdk"],
      ],
      [
        "lifecycle/runtime.ts",
        [
          "createCodeAgentSdkHost",
          "../adapters/codeagentSdk.ts",
          "codeagentSdk",
          "readCodeAgentCredit",
          "CodeAgentCreditResult",
          "codeagent_credit_quota",
          "readCodeAgentTokenQuota",
          "CodeAgentTokenResult",
          "codeagent_token_quota",
          "cleanupCodeAgent",
          "skill_library_cleanup_codeagent",
        ],
      ],
      [
        "service.ts",
        [
          "CodeAgentSdkConnection",
          "CodeAgentSdkHost",
          "codeagentSdk",
          "readCodeAgentCredit",
          "CodeAgentCreditResult",
          "readCodeAgentTokenQuota",
          "CodeAgentTokenResult",
        ],
      ],
      [
        "types.ts",
        [
          "CodeAgentCreditResult",
          "CodeAgentCreditRow",
          "CodeAgentTokenResult",
          "CodeAgentTokenRow",
        ],
      ],
    ]);
    const scan = (directory: string) => {
      for (const entry of readdirSync(directory, { withFileTypes: true })) {
        const path = resolve(directory, entry.name);
        if (entry.isDirectory()) {
          if (entry.name !== "mock") scan(path);
          continue;
        }
        if (!/\.tsx?$/.test(path)) continue;
        const ast = ts.createSourceFile(
          path,
          readFileSync(path, "utf8"),
          ts.ScriptTarget.Latest,
          true,
        );
        const visit = (node: ts.Node) => {
          const runtimeFormCompatibility =
            path ===
              resolve("src/plugins/acpRuntime/protocol/elicitation.ts") &&
            ((ts.isIdentifier(node) &&
              node.text === "normalizeCodeAgentForm") ||
              (ts.isStringLiteral(node) && node.text === "codeagent"));
          const runtimeAssembly =
            path === resolve("src/bootstrap/bootstrap.ts") &&
            ((ts.isIdentifier(node) &&
              (node.text === "codeagentSdkPlugin" || node.text === "codeagentSdk")) ||
              (ts.isStringLiteral(node) &&
                node.text === "../plugins/codeagentSdk/index.ts"));
          const vendorHostAdapter =
            (ts.isIdentifier(node) || ts.isStringLiteral(node)) &&
            vendorHostBoundary
              .get(
                relative(resolve("src/plugins/host"), path).replaceAll(
                  "\\",
                  "/",
                ),
              )
              ?.includes(node.text);
          if (
            !runtimeFormCompatibility &&
            !runtimeAssembly &&
            !vendorHostAdapter &&
            (ts.isIdentifier(node) || ts.isStringLiteral(node)) &&
            /chrys|icode|codeagent|antigravity|codex/i.test(node.text)
          )
            bad.push(
              `${relative(resolve("src"), path)}: ${node.getText(ast)}`,
            );
          ts.forEachChild(node, visit);
        };
        visit(ast);
      }
    };
    for (const area of [
      "bootstrap",
      "contracts",
      "shared",
      "plugins/agentRuntime",
      "plugins/acpConnection",
      "plugins/acpRuntime",
      "plugins/project",
      "plugins/supervisor",
      "plugins/workbench",
      "plugins/diagnostics",
      "plugins/host",
    ]) {
      scan(resolve("src", area));
    }
    expect(bad).toEqual([]);
  });
});
