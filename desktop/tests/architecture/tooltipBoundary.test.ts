import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import ts from "typescript";
import { expect, it } from "vitest";

it("routes native Desktop hints and rich tooltips through the shared controls", () => {
  const violations: string[] = [];
  for (const file of readdirSync("src", {
    recursive: true,
    encoding: "utf8",
  })) {
    if (!file.endsWith(".tsx")) continue;
    const source = ts.createSourceFile(
      file,
      readFileSync(join("src", file), "utf8"),
      ts.ScriptTarget.Latest,
      true,
      ts.ScriptKind.TSX,
    );
    const inspect = (node: ts.Node) => {
      if (
        (ts.isJsxOpeningElement(node) || ts.isJsxSelfClosingElement(node)) &&
        ts.isIdentifier(node.tagName) &&
        /^[a-z]/.test(node.tagName.text)
      ) {
        for (const attribute of node.attributes.properties) {
          if (!ts.isJsxAttribute(attribute)) continue;
          const name = attribute.name.getText(source);
          const value = attribute.initializer;
          const role =
            value && ts.isJsxExpression(value) ? value.expression : value;
          if (
            name === "title" ||
            (name === "role" &&
              role &&
              ts.isStringLiteral(role) &&
              role.text === "tooltip")
          ) {
            const { line } = source.getLineAndCharacterOfPosition(
              attribute.getStart(source),
            );
            violations.push(`${file}:${line + 1} ${name}`);
          }
        }
      }
      ts.forEachChild(node, inspect);
    };
    inspect(source);
  }
  expect(violations).toEqual([]);
});

it("routes embedded Slides hints and context menus through Desktop shared surfaces", () => {
  const editor = readFileSync(
    "prototypes/presentation/src/editor.html",
    "utf8",
  );
  const ribbon = readFileSync(
    "prototypes/presentation/src/home-ribbon.js",
    "utf8",
  );
  const bridge = readFileSync(
    "src/plugins/office/ui/PresentationOverlays.tsx",
    "utf8",
  );
  const host = readFileSync(
    "src/plugins/office/ui/PresentationEditor.tsx",
    "utf8",
  );
  const markup = editor.replace(/<(script|style)\b[^>]*>[\s\S]*?<\/\1>/gi, "");
  expect(markup).not.toMatch(/\s+title\s*=/i);
  expect(editor + ribbon).not.toMatch(/\.setAttribute\(\s*["']title["']/);
  expect(editor.replace(/\bpatch\.title\s*=/g, "") + ribbon).not.toMatch(
    /\.title\s*=/,
  );
  expect(editor).toContain("installPresentationOverlays();");
  expect(ribbon).toMatch(
    /addEventListener\("contextmenu",[\s\S]*?event\.preventDefault\(\)/,
  );
  expect(host).toContain("<PresentationOverlays");
  expect(bridge).toContain('from "../../../shared/ui/ContextMenu.tsx"');
  expect(bridge).toContain(
    'from "../../../shared/ui/controls/HintSurface.tsx"',
  );
  expect(bridge).toContain("event.source !== frame.contentWindow");
  expect(bridge).toContain("event.origin !== origin");
});
