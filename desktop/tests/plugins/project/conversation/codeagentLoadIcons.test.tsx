import { expect, it } from "vitest";
import { fireEvent, render } from "@testing-library/react";
import wire from "../../../fixtures/codeagent-acp-issue799.jsonl?raw";
import { standardAcpPeer } from "../../../helpers/standardAcpPeer.ts";
import {
  createOwnedSession,
  sessionConnection,
} from "../../../helpers/ownedSession.ts";
import { createCodeAgentDialect } from "../../../../src/plugins/agents/enhancements/codeagent/dialect.ts";
import {
  attachSession,
  createSessionStore,
} from "../../../../src/plugins/project/conversation/sessionStore.ts";
import { ConversationTurnView } from "../../../../src/plugins/project/conversation/ui/ConversationTurnView.tsx";
import { OrdinaryToolCallCard } from "../../../../src/plugins/project/conversation/ui/OrdinaryToolCallCard.tsx";
import {
  SearchIcon,
  SquareTerminalIcon,
  PencilIcon,
} from "../../../../src/shared/ui/icons.tsx";

it("#799 无本地缓存时 session/load 恢复折叠行和展开明细的工具图标", async ({
  onTestFinished,
}) => {
  const peer = standardAcpPeer();
  const sessionId = "8687ed06-a930-4125-9930-185cd6fa44f6";
  const rows = wire
    .trim()
    .split("\n")
    .map(
      (line) =>
        (JSON.parse(line) as { raw: Parameters<typeof peer.send>[0] }).raw,
    );
  expect(rows).toHaveLength(148);
  const updates = rows.filter((row) => row.method === "session/update");
  expect(updates).toHaveLength(138);
  peer.handlers.set("session/load", () => {
    for (const row of updates) peer.send(row);
    return {};
  });
  const port = createOwnedSession(peer.client, {
    dialect: createCodeAgentDialect(),
  });
  const store = createSessionStore();
  const detach = attachSession(port, store);
  onTestFinished(async () => {
    detach();
    await sessionConnection(port).kill();
  });
  await port.initialize();
  store.setState({ activeSessionId: sessionId });
  await port.loadSession(sessionId, "D:/work-summary");
  store.getState().sealStreamingItems();
  const history = store.getState().items.filter((item) => item.kind === "tool");
  expect(history).toHaveLength(70);
  // 把回放得到的工具放在同一组，最后一条 Bash 决定折叠图标。
  const { container } = render(
    <ConversationTurnView
      turn={{ id: "t", history, running: false }}
      renderItem={(item) =>
        item.kind === "tool" ? <OrdinaryToolCallCard item={item} /> : null
      }
    />,
  );
  const icons = render(
    <>
      <SquareTerminalIcon />
      <SearchIcon />
      <PencilIcon />
    </>,
  );
  const [terminal, search, edit] = Array.from(
    icons.container.querySelectorAll("svg"),
    (svg) => svg.innerHTML,
  );
  const header = container.querySelector<HTMLButtonElement>(
    "[data-work-group] button",
  )!;
  expect(header.querySelector("svg")?.innerHTML).toBe(terminal);
  fireEvent.click(header);
  const details = Array.from(
    container.querySelectorAll(".turn-work-details svg"),
    (svg) => svg.innerHTML,
  );
  expect(details.filter((icon) => icon === terminal)).toHaveLength(54);
  expect(details.filter((icon) => icon === search)).toHaveLength(14);
  expect(details.filter((icon) => icon === edit)).toHaveLength(2);
});
