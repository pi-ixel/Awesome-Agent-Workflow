// Shared by the production inventory and negative fixtures. Never combine
// horizontal padding from one ternary arm with height from the other.
import { readFileSync } from "node:fs";
import ts from "typescript";

function hasDimensions(classes: string) {
  const tokens = classes.split(/\s+/);
  const nonzero = "(?:[1-9]\\d*(?:\\.\\d+)?|0\\.\\d*[1-9]\\d*|px)!?$";
  return ["^(?:p|px)-", "^(?:p|py|h|min-h)-"].every((prefix) =>
    tokens.some((token) => new RegExp(prefix + nonzero).test(token)),
  );
}

type Open = ts.JsxOpeningElement | ts.JsxSelfClosingElement;

export function checkButtonDimensions(
  file: string,
  source: ts.SourceFile,
  aliases: Set<string>,
  namespaces: Set<string>,
) {
  const issues: string[] = [];
  function binds(pattern: ts.BindingName, name: string): boolean {
    if (ts.isIdentifier(pattern)) return pattern.text === name;
    return pattern.elements.some(
      (part) => ts.isBindingElement(part) && binds(part.name, name),
    );
  }

  // Resolve only preceding const initializers in the current lexical chain.
  // Each recursive step moves backwards, so cycles and self references fail closed.
  function initializer(id: ts.Identifier): ts.Expression | null | undefined {
    for (
      let scope: ts.Node | undefined = id.parent;
      scope;
      scope = scope.parent
    ) {
      if (
        ts.isFunctionLike(scope) &&
        scope.parameters.some((p) => binds(p.name, id.text))
      )
        return null;
      if (!ts.isBlock(scope) && !ts.isSourceFile(scope)) continue;
      for (const stmt of scope.statements) {
        if (!ts.isVariableStatement(stmt)) continue;
        for (const decl of stmt.declarationList.declarations) {
          if (!binds(decl.name, id.text)) continue;
          if (!ts.isIdentifier(decl.name)) return null;
          return stmt.declarationList.flags & ts.NodeFlags.Const &&
            decl.initializer &&
            decl.initializer.end <= id.pos
            ? decl.initializer
            : null;
        }
      }
    }
    return undefined;
  }
  const importedSizes = new Set<string>();
  for (const stmt of source.statements) {
    if (
      !ts.isImportDeclaration(stmt) ||
      !ts.isStringLiteral(stmt.moduleSpecifier)
    )
      continue;
    const bindings = stmt.importClause?.namedBindings;
    if (!bindings || !ts.isNamedImports(bindings)) continue;
    for (const item of bindings.elements) {
      const name = (item.propertyName ?? item.name).text;
      if (
        (file.startsWith("plugins/optimization/ui/") &&
          stmt.moduleSpecifier.text === "./presentation.ts" &&
          name === "optimizationButtonClass" &&
          /export const optimizationButtonClass = "px-3 py-2 text-ui-sm"/.test(
            readFileSync("src/plugins/optimization/ui/presentation.ts", "utf8"),
          )) ||
        (file.startsWith("plugins/workflow/ui/") &&
          stmt.moduleSpecifier.text === "./buttons.ts" &&
          name === "dangerSize" &&
          /export const dangerSize = btnSize;/.test(
            readFileSync("src/plugins/workflow/ui/buttons.ts", "utf8"),
          ))
      )
        importedSizes.add(item.name.text);
    }
  }

  function branches(
    expr: ts.Node | undefined,
    check: (node: ts.Node) => boolean,
  ): boolean {
    if (!expr) return false;
    if (ts.isJsxExpression(expr)) return branches(expr.expression, check);
    if (ts.isAsExpression(expr) || ts.isParenthesizedExpression(expr))
      return branches(expr.expression, check);
    if (ts.isConditionalExpression(expr))
      return branches(expr.whenTrue, check) && branches(expr.whenFalse, check);
    if (ts.isIdentifier(expr)) {
      const value = initializer(expr);
      if (value === null) return false;
      if (value) return branches(value, check);
    }
    return check(expr);
  }

  function command(node: ts.Node): boolean {
    if (ts.isConditionalExpression(node))
      return command(node.whenTrue) || command(node.whenFalse);
    if (ts.isIdentifier(node)) {
      if (aliases.has(node.text)) return true;
      const value = initializer(node);
      return !!value && command(value);
    }
    return (
      ts.isPropertyAccessExpression(node) &&
      namespaces.has(node.expression.getText()) &&
      ["ActionButton", "DangerButton"].includes(node.name.text)
    );
  }
  function sized(key: string, value: ts.Node | undefined): boolean {
    return branches(value, (node) => {
      if (key === "size")
        return (
          ts.isStringLiteralLike(node) &&
          /^(regular|compact|field|dialog)$/.test(node.text)
        );
      if (key !== "className") return false;
      if (ts.isIdentifier(node)) return importedSizes.has(node.text);
      if (ts.isTemplateExpression(node))
        return (
          hasDimensions(
            [
              node.head.text,
              ...node.templateSpans.map((span) => span.literal.text),
            ].join("?"),
          ) ||
          node.templateSpans.some((span) => sized("className", span.expression))
        );
      return ts.isStringLiteralLike(node) && hasDimensions(node.text);
    });
  }

  function inspect(open: Open) {
    if (ts.isIdentifier(open.tagName) && /^[a-z]/.test(open.tagName.text))
      return;
    if (!command(open.tagName)) return;
    const attrs = open.attributes.properties;
    const attr = (name: string) =>
      attrs.find(
        (p): p is ts.JsxAttribute =>
          ts.isJsxAttribute(p) && p.name.getText() === name,
      )?.initializer;
    if (
      attr("contentLayout") ||
      branches(
        attr("tone"),
        (n) => ts.isStringLiteralLike(n) && ["menu", "ghost"].includes(n.text),
      )
    )
      return;
    // A later known spread can explicitly erase a previously valid preset.
    function retained(key: string) {
      const value = attr(key);
      if (!value || !sized(key, value)) return false;
      return attrs.every(
        (p) =>
          p.pos < value.end ||
          !ts.isJsxSpreadAttribute(p) ||
          branches(
            p.expression,
            (obj) =>
              !ts.isObjectLiteralExpression(obj) ||
              obj.properties.every(
                (prop) =>
                  !prop.name ||
                  prop.name.getText() !== key ||
                  (ts.isPropertyAssignment(prop) &&
                    sized(key, prop.initializer)),
              ),
          ),
      );
    }
    if (retained("size") || retained("className")) return;
    if (
      attrs.some(
        (p) =>
          ts.isJsxSpreadAttribute(p) &&
          branches(
            p.expression,
            (obj) =>
              ts.isObjectLiteralExpression(obj) &&
              obj.properties.some(
                (prop) =>
                  ts.isPropertyAssignment(prop) &&
                  sized(prop.name.getText(), prop.initializer),
              ),
          ),
      )
    )
      return;
    // DangerButton forwards its caller's dimensions. CopyButton's only
    // non-ghost arm is outlined, and ApprovalModal shares a local size.
    if (
      file === "shared/ui/controls.tsx" &&
      attrs.some((p) => p.getText() === "{...props}")
    )
      return;
    if (
      file === "shared/ui/CopyButton.tsx" &&
      attr("tone")?.getText() === '{isOutlined ? "secondary" : "ghost"}' &&
      attr("size")?.getText() === '{isOutlined ? "compact" : undefined}'
    )
      return;
    if (
      file === "plugins/project/interactions/ui/ApprovalModal.tsx" &&
      attr("className")?.getText() === "{optionButtonClass(option.kind)}"
    ) {
      const fn = source.statements.find(
        (stmt): stmt is ts.FunctionDeclaration =>
          ts.isFunctionDeclaration(stmt) &&
          stmt.name?.text === "optionButtonClass",
      );
      const returns: ts.ReturnStatement[] = [];
      function collect(node: ts.Node) {
        if (ts.isReturnStatement(node)) returns.push(node);
        else ts.forEachChild(node, collect);
      }
      if (fn?.body) collect(fn.body);
      if (
        returns.length &&
        returns.every((ret) => sized("className", ret.expression))
      )
        return;
    }
    const line = source.getLineAndCharacterOfPosition(open.getStart()).line + 1;
    issues.push(
      file + ":" + line + " 实体按钮必须使用共享尺寸或明确水平内边距与垂直尺寸",
    );
  }
  return { inspect, issues };
}
