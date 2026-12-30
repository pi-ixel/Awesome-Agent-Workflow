// @vitest-environment node
import { spawnSync } from "node:child_process";
import {
  copyFileSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { expect, it } from "vitest";

it.runIf(process.platform === "win32")(
  "只读脚本从上次会话读取两页，区分合并片段与串线，清理副本且不输出用户数据",
  () => {
    const base = mkdtempSync(join(tmpdir(), "sdk-check-"));
    try {
      const bin = join(base, "versions", "1.2616.01", "bin");
      mkdirSync(bin, { recursive: true });
      copyFileSync(process.execPath, join(bin, "codeagentcli.exe"));
      writeFileSync(join(base, "codeagent.bat"), "@exit /b 9");
      writeFileSync(
        join(base, "current.json"),
        JSON.stringify({ version: "1.2616.01", path: "versions/1.2616.01" }),
      );
      const id = "secret-session";
      const file = join(base, ".cac", "projects", "work", id + ".jsonl");
      const cwd = join(base, "secret-workspace");
      mkdirSync(dirname(file), { recursive: true });
      const header =
        JSON.stringify({
          sessionId: id,
          cwd,
          type: "system",
          subtype: "init",
        }) + "\n";
      writeFileSync(file, header);
      const prefs = join(
        base,
        "com.aaw.desktop",
        "configuration",
        "preferences.json",
      );
      mkdirSync(dirname(prefs), { recursive: true });
      writeFileSync(
        prefs,
        JSON.stringify({
          "aaw-desktop/layout/workbench-resume.v1": JSON.stringify({
            session: { id, agentId: "codeagent" },
          }),
          "aaw-desktop.settings.v1": JSON.stringify({
            agentSettings: {
              codeagent: { sdkExecutableDraft: join(base, "codeagent.bat") },
            },
          }),
        }),
      );
      // 模拟程序只在本次子进程中运行。Node 把 serve 当作相对于临时配置目录的入口。
      const bootstrap = join(base, "fixture.cjs").replaceAll("\\", "/");
      writeFileSync(
        bootstrap,
        String.raw`
const fs = require("node:fs");
const http = require("node:http");
const dir = process.argv.at(-1);
if (process.cwd() !== dir || dir === process.env.SOURCE) process.exit(2);
fs.writeFileSync("serve","");
const {sessionId:sessionID,cwd:directory} = JSON.parse(fs.readFileSync("projects/work/secret-session.jsonl","utf8"));
const app = http.createServer((req,res) => {
  const url = new URL(req.url,"http://127.0.0.1");
  if (req.method !== "GET" || req.headers.authorization !== "Bearer private-key" || url.searchParams.get("directory") !== directory || !url.pathname.startsWith("/api/v2/session/"+sessionID)) {
    res.writeHead(400);return res.end();
  }
  res.setHeader("Content-Type","application/json");
  if (!url.pathname.endsWith("/message")) return res.end(JSON.stringify({id:sessionID,directory}));
  const older = url.searchParams.get("before")==="b";
  const id = older ? "a" : "b";
  const row = {info:{sessionID,id,role:"assistant"},parts:[
    {id:"r",type:"reasoning",sessionID:older && process.env.WRONG==="1"?"other":sessionID,messageID:"original",text:"private-text"},
    {id:"t",type:"text",sessionID,messageID:id,text:"private-text"}
  ]};
  res.end(JSON.stringify({data:[row],cursor:{previous:older?null:"b",next:older?"a":null}}));
});
app.listen(0,"127.0.0.1",()=>console.log(JSON.stringify({type:"codeagent.server.ready",base_url:"http://127.0.0.1:"+app.address().port,auth:{scheme:"bearer",token:"private-key"},pid:process.pid,version:"1.2616.01"})));
`,
      );
      for (const wrong of ["0", "1"]) {
        const run = spawnSync(
          "powershell.exe",
          [
            "-NoProfile",
            "-NonInteractive",
            "-ExecutionPolicy",
            "Bypass",
            "-File",
            resolve("scripts/inspect-codeagent-history.ps1"),
          ],
          {
            encoding: "utf8",
            timeout: 40000,
            windowsHide: true,
            env: {
              ...process.env,
              LOCALAPPDATA: base,
              USERPROFILE: base,
              TEMP: base,
              TMP: base,
              WRONG: wrong,
              SOURCE: join(base, ".cac"),
              NODE_OPTIONS: '--require="' + bootstrap + '"',
            },
          },
        );
        expect(run.stderr).toBe("");
        expect(run.stdout).not.toMatch(
          /secret-|private-|[A-Za-z]:\\|127\.0\.0\.1/,
        );
        expect(JSON.parse(run.stdout)).toMatchObject({
          stage: wrong === "0" ? "complete" : "parts",
          ok: wrong === "0",
          pages: 2,
          messages: 2,
          mergedParts: wrong === "0" ? 2 : 1,
          crossSession: Number(wrong),
          cleaned: true,
        });
        expect(run.status).toBe(Number(wrong));
        expect(readFileSync(file, "utf8")).toBe(header);
        expect(
          readdirSync(base).some((name) => name.startsWith("aaw-history-")),
        ).toBe(false);
      }
    } finally {
      if (dirname(base) === resolve(tmpdir()))
        rmSync(base, { recursive: true, force: true });
    }
  },
  90000,
);
