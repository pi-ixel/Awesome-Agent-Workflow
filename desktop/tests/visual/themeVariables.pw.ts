import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { expect, test } from "@playwright/test";
import postcss from "postcss";
import ts from "typescript";

function referencedThemeVariables() {
  const variables = new Set<string>();
  const names =
    /--(?:color-|terminal-|text-ui-|usage-heatmap-|shadow-elev-|workflow-(?!ease\b))[\w-]+/g;
  function collect(value: string) {
    for (const match of value.matchAll(names)) variables.add(match[0]);
  }
  for (const file of readdirSync("src", {
    recursive: true,
    encoding: "utf8",
  })) {
    if (!/\.(?:css|tsx?)$/.test(file)) continue;
    const text = readFileSync(join("src", file), "utf8");
    if (file.endsWith(".css")) {
      postcss.parse(text).walkDecls((declaration) => {
        collect(declaration.value);
      });
      continue;
    }
    const source = ts.createSourceFile(file, text, ts.ScriptTarget.Latest);
    function visit(node: ts.Node) {
      if (
        ts.isStringLiteralLike(node) ||
        ts.isTemplateHead(node) ||
        ts.isTemplateMiddle(node) ||
        ts.isTemplateTail(node)
      )
        collect(node.text);
      ts.forEachChild(node, visit);
    }
    visit(source);
  }
  return [...variables].sort();
}

const costumeCss = "src/plugins/festival/costumes/festival.css";

/** 只有穿上装扮才有的变量，和各身装扮的名字。 */
function costumeTheme() {
  const everyday = new Set<string>();
  postcss
    .parse(readFileSync("src/shared/styles/index.css", "utf8"))
    .walkDecls(/^--/, ({ prop }) => void everyday.add(prop));
  const variables = new Set<string>();
  const ids = new Set<string>();
  postcss.parse(readFileSync(costumeCss, "utf8")).walkRules((rule) => {
    const id = /\[data-composer-costume="([\w-]+)"\]$/.exec(rule.selector)?.[1];
    if (!id) return;
    ids.add(id);
    rule.walkDecls(/^--/, ({ prop }) => {
      if (!everyday.has(prop)) variables.add(prop);
    });
  });
  return { variables, ids: [...ids] };
}

test("生产代码引用的外观变量在两个主题中均有实际值", async ({ page }) => {
  const costume = costumeTheme();
  const referenced = referencedThemeVariables();
  const variables = referenced.filter((name) => !costume.variables.has(name));
  const worn = referenced.filter((name) => costume.variables.has(name));
  expect(worn.length).toBeGreaterThan(0);
  await page.goto("/tests/visual/uiScaleFixture.html");
  await page.addStyleTag({ content: readFileSync(costumeCss, "utf8") });
  for (const glass of [false, true]) {
    const toggle = page.getByRole("switch", { name: "玻璃效果", exact: true });
    if ((await toggle.isChecked()) !== glass) await toggle.press("Space");
    for (const theme of ["暖白", "暗夜"]) {
      await page.getByRole("button", { name: theme, exact: true }).click();
      const missing = await page.evaluate((names) => {
        const style = getComputedStyle(document.documentElement);
        return names.filter((name) => !style.getPropertyValue(name).trim());
      }, variables);
      expect(missing, theme).toEqual([]);
      const unpainted = await page.evaluate(
        ({ ids, names }) =>
          ids.flatMap((id) => {
            const element = document.createElement("div");
            element.dataset.composerCostume = id;
            document.body.append(element);
            const style = getComputedStyle(element);
            const empty = names.filter(
              (name) => !style.getPropertyValue(name).trim(),
            );
            element.remove();
            return empty.map((name) => `${id} ${name}`);
          }),
        { ids: costume.ids, names: worn },
      );
      expect(unpainted, `${theme} 装扮`).toEqual([]);
    }
  }
});
