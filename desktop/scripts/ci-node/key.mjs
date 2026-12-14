import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";

// 发版只改应用自身的版本。依赖版本、完整性摘要和安装脚本仍计入缓存键。
const pkg = JSON.parse(readFileSync("package.json", "utf8"));
const lock = JSON.parse(readFileSync("package-lock.json", "utf8"));
delete pkg.version;
delete lock.version;
delete lock.packages[""].version;
const key = createHash("sha256")
  .update(JSON.stringify([process.version, pkg, lock]))
  .digest("hex");
console.log(key);
