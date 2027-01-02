const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { execFileSync, spawn } = require("node:child_process");
const { once } = require("node:events");

const [fixtures, officeCLI] = process.argv.slice(2);
assert(fixtures && officeCLI, "需要项目复盘样本目录和 OfficeCLI 程序路径");
const exe =
  process.env.AAW_SLIDES_EXE ||
  path.join(__dirname, "target/release/aaw-slides.exe");
const read = (program, args) =>
  JSON.parse(
    execFileSync(program, args, { encoding: "utf8", windowsHide: true }),
  );
const reference = path.join(fixtures, "项目复盘.pptx");
const selectors = [
  "shape",
  "slide[2] > shape",
  'shape:contains("project review")',
  'slide[2] > shape[text~="交付"]',
  "shape[width=10in][height>=2cm]",
  "shape[width<1in]",
  "slide[99] > shape",
  "table",
  'textbox[name~="box"][width>=1in]',
  'shape[name="TEXTBOX 1" or name="TextBox 2"]',
  'shape[not(name="TextBox 1")]',
  "shape[effective.size>=50pt]",
  'shape[effective.font="Microsoft YaHei"][effective.color=#183552]',
];
async function run() {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "aaw-slides-query-"));
  const file = path.join(tmp, path.basename(reference));
  fs.copyFileSync(reference, file);
  const before = fs.readFileSync(file);
  const descriptor = path.join(tmp, "session.json");
  const server = spawn(exe, ["serve", file, "--session", descriptor], {
    windowsHide: true,
  });
  const closed = once(server, "exit");
  try {
    await Promise.race([
      once(server.stdout, "data"),
      closed.then(() => {
        throw Error("草稿启动失败");
      }),
    ]);
    const cli = (...args) => read(exe, [...args, "--session", descriptor]);
    for (const selector of selectors) {
      const oracle = read(officeCLI, ["query", reference, selector, "--json"]);
      assert.equal(oracle.success, true, selector);
      const matches = cli("query", selector).matches;
      const summarize = (hit) => [hit.path.split("/")[1], hit.text];
      assert.deepEqual(
        matches.map(summarize),
        oracle.data.results.map(summarize),
        selector,
      );
      assert.deepEqual(
        matches.map((hit) => hit.id.split("#").pop()),
        oracle.data.results.map((hit) => String(hit.format.id)),
        selector,
      );
    }
    const [target] = cli(
      "query",
      'slide[2] > shape:contains("本周交付")',
    ).matches;
    assert.equal(cli("get", "/slide[2]/shape[@name=textbox 2]").id, target.id);
    cli(
      "set",
      target.path,
      "--object",
      target.id,
      "--expect-version",
      String(target.version),
      "--prop",
      "text=下周交付",
    );
    assert.equal(
      cli("query", "slide[2] > shape[text=下周交付]").matches[0].id,
      target.id,
    );
    assert.equal(cli("query", "shape[text=本周交付]").matches.length, 0);
    cli("add", "/slide[2]", "--type", "table", "--expect-version",
      String(cli("get").orderVersion), "--prop", "data=本周交付,已完成 > 70%");
    cli("add", "/slide[2]", "--type", "chart", "--expect-version",
      String(cli("get").orderVersion), "--prop", "series1=计划:2,3,4");
    const [cell] = cli("query", 'slide[2] > table[1] > cell[text~="> 70%"]').matches;
    const [series] = cli("query", "slide[2] > chart[1] > series[name=计划]").matches;
    assert.equal(cell.column, 2);
    assert.equal(cli("get", cell.path).id, cell.id);
    assert.deepEqual(cli("get", series.path).values, [2, 3, 4]);
    cli("set", cell.path, "--object", cell.id, "--expect-version",
      String(cell.version), "--prop", "text=验收完成");
    assert.equal(cli("query", "table > cell[text=验收完成]").matches[0].id, cell.id);
    cli("set", series.path, "--object", series.object, "--expect-version",
      String(series.styleVersion), "--prop", "trendline=linear");
    assert.equal(cli("get", series.path).trendlines.length, 1);
    const slide = cli("get", "/slide[2]");
    cli("set", "/slide[2]", "--object", slide.id, "--expect-version",
      String(slide.name_version), "--prop", "name=进展 / 验收");
    const [renamed] = cli("query", 'slide[name="进展 / 验收"]').matches;
    assert.equal(renamed.id, slide.id);
    cli("set", "--object", renamed.id, "--expect-version",
      String(renamed.nameVersion), "--prop", "name=");
    assert.equal(cli("get", renamed.path).name, "");
    assert.deepEqual(fs.readFileSync(file), before);
    console.log(
      "PPTX 通过 " +
        selectors.length +
        " 组查询对照及两类子对象查询，草稿更新可见，原件字节一致。 " + tmp,
    );
  } finally {
    server.kill();
    await closed;
  }
}
run().catch((err) => {
  console.error(err);
  process.exitCode = 1;
});
