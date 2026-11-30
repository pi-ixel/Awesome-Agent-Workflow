import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
  existsSync,
  mkdirSync,
  readFileSync,
  writeFileSync,
  copyFileSync,
} from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const root = fileURLToPath(new URL("../", import.meta.url));
const input = join(root, "office-pptist");
const output = join(root, "public/office-pptist");
const cache = join(root, ".office-build/pptist");
const revision = "f3b57809f553d80782357639e292a475fe71a9ca";
const adapter = ["App.vue", "snapshot.mjs", "build.mjs"];
const hash = createHash("sha256").update(
  readFileSync(fileURLToPath(import.meta.url)),
);
for (const file of adapter) hash.update(readFileSync(join(input, file)));
const key = hash.digest("hex");
if (
  existsSync(join(output, "editor.html")) &&
  existsSync(join(output, "version")) &&
  readFileSync(join(output, "version"), "utf8") === key
)
  process.exit(0);
mkdirSync(cache, { recursive: true });
const run = (bin, args, options = {}) =>
  execFileSync(bin, args, { cwd: cache, stdio: "inherit", ...options });
if (!existsSync(join(cache, ".git"))) {
  run("git", ["init"]);
  run("git", [
    "remote",
    "add",
    "origin",
    "https://github.com/pipipi-pikachu/PPTist.git",
  ]);
}
try {
  run("git", ["cat-file", "-e", revision], { stdio: "ignore" });
} catch {
  run("git", ["fetch", "--depth=1", "origin", revision]);
}
run("git", ["checkout", "--detach", "--force", revision]);
if (
  !existsSync(join(cache, "node_modules/vite/bin/vite.js")) ||
  !existsSync(join(cache, ".installed-" + revision))
) {
  run(
    process.platform === "win32" ? "npm.cmd" : "npm",
    [
      "ci",
      "--ignore-scripts",
      "--no-audit",
      "--no-fund",
      "--registry=https://registry.npmjs.org",
      "--replace-registry-host=always",
    ],
    { shell: process.platform === "win32" },
  );
  writeFileSync(join(cache, ".installed-" + revision), "");
}
copyFileSync(join(input, "App.vue"), join(cache, "src/App.vue"));
copyFileSync(join(input, "snapshot.mjs"), join(cache, "src/store/snapshot.ts"));
copyFileSync(join(input, "build.mjs"), join(cache, "office-build.mjs"));
// 上游为界面元素生成临时 ID；文件内形状 ID 用于将编辑写回正确的幻灯片。
const importer = join(cache, "src/hooks/useImport.ts");
let code = readFileSync(importer, "utf8");
for (const kind of ["text", "shape"]) {
  const pattern = new RegExp(
    "(type: '" + kind + "',\\s+id: )nanoid\\(10\\)",
    "g",
  );
  code = code.replace(pattern, "$1'shape-' + el.id");
}
code = code.replace(
  "parseElements([...item.elements, ...item.layoutElements])",
  'parseElements([...item.elements, ...item.layoutElements.map(el => ({ ...el, id: "layout-" + el.id }))])',
);
code = code.replace(
  "if (!isSelfAdaptive) {",
  "if (originHeight > 0 || !isSelfAdaptive) {",
);
writeFileSync(importer, code);
// PPTist 延迟 300ms 提交键盘输入。宿主保存或切换标签时先提交仍在等待的输入。
const richText = join(
  cache,
  "src/views/components/element/ProsemirrorEditor.vue",
);
writeFileSync(
  richText,
  readFileSync(richText, "utf8")
    .replace(
      "const handleBlur = () => {",
      "const handleBlur = () => {\n  handleInput.flush()",
    )
    .replace(
      "    handleDOMEvents: {",
      "    handleDOMEvents: {\n      input: () => { handleInput(); return false },",
    )
    .replace(
      "  editorView = initProsemirrorEditor",
      "  window.addEventListener('aaw-office-flush', handleInput.flush)\n  editorView = initProsemirrorEditor",
    )
    .replace(
      "  editorView && editorView.destroy()",
      "  window.removeEventListener('aaw-office-flush', handleInput.flush)\n  editorView && editorView.destroy()",
    ),
);
const main = join(cache, "src/main.ts");
writeFileSync(
  main,
  readFileSync(main, "utf8").replace("import '@/assets/styles/font.scss'", ""),
);

mkdirSync(output, { recursive: true });
run(process.execPath, ["office-build.mjs", output]);
copyFileSync(join(cache, "LICENSE"), join(output, "LICENSE"));
writeFileSync(join(output, "version"), key);
