/** 可选的 Agent：只列确认装了的，没查过的先查。 */
import { expect, it, vi } from "vitest";
import {
  detectAgents,
  knownAgents,
} from "../../../src/plugins/supervisor/threads/agents.ts";

type Agents = Parameters<typeof detectAgents>[0];

const setup = () => {
  const probe = vi.fn(() => Promise.resolve());
  const configurations: Record<string, object | undefined> = {
    codex: { value: "", detectedPath: "C:/codex.exe", autoProbe: true },
    claude: { value: "", autoProbe: true },
    kimi: { value: "", error: "没有找到", autoProbe: true },
    probing: { value: "", probing: true, autoProbe: true },
    icode: { value: "" },
    "icode-set": { value: "C:/icode.exe" },
    "codeagent-acp": { value: "", runtime: { value: "acp" } },
    "codeagent-sdk": { value: "", runtime: { value: "sdk" } },
  };
  const probed: string[] = [];
  const scan = vi.fn(() => Promise.resolve());
  const agents = {
    scan,
    configuration: {
      getState: () => ({
        discoveredAgents: [{ id: "found", name: "本机发现的" }],
        agents: [{ id: "mine", name: "我的 Agent" }],
      }),
    },
    listBuiltins: () =>
      Object.keys(configurations).map((id) => ({ id, displayName: id })),
    executableConfiguration: (id: string) => ({
      ...configurations[id],
      probe: () => {
        probed.push(id);
        return probe();
      },
    }),
  } as unknown as Agents;
  return { agents, probed, scan };
};

it("只有确认装了的算装了", () => {
  const { agents } = setup();
  expect(
    knownAgents(agents)
      .filter(({ isInstalled }) => isInstalled)
      .map(({ id }) => id),
  ).toEqual(["codex", "icode-set", "codeagent-sdk", "found", "mine"]);
  // 没装的也认得出名字，以前用它聊过的对话还能对上。
  expect(knownAgents(agents)).toHaveLength(10);
});

it("扫一遍本机的；内置的只查没查到过、查了不改设置的", () => {
  const { agents, probed, scan } = setup();
  detectAgents(agents);
  expect(scan).toHaveBeenCalledOnce();
  expect(probed).toEqual(["claude", "kimi", "codeagent-acp"]);
});
