import { readFileSync } from "node:fs";
import { expect, it } from "vitest";

it("企业市场只通过注册的专用原生命令访问", () => {
  const host = readFileSync("src/plugins/host/adapters/marketplace.ts", "utf8");
  const registration = readFileSync("src-tauri/src/lib.rs", "utf8");
  const commandNames = [
    "marketplace_open",
    "marketplace_close",
    "marketplace_list",
    "marketplace_detail",
    "marketplace_prepare",
    "marketplace_install",
    "marketplace_discard",
  ];
  expect(
    [...host.matchAll(/invoke<[^>]+>\("(\w+)"/g)]
      .map((match) => match[1])
      .sort(),
  ).toEqual(commandNames.sort());
  for (const command of commandNames)
    expect(registration).toContain(`marketplace::${command},`);
  const renderer = readFileSync(
    "src/plugins/marketplace/ui/MarketEntry.tsx",
    "utf8",
  );
  expect(renderer).not.toMatch(
    /\bfetch\s*\(|apiFetch|X-Auth-Token|@tauri-apps/,
  );
});
