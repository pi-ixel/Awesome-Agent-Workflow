import {
  act,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import { expect, it, vi } from "vitest";
import type { OfficeHost } from "../../../src/contracts/office/types.ts";
import type { HostDialogs } from "../../../src/plugins/host/types.ts";
import type { ProjectService } from "../../../src/plugins/project/service.ts";
import type { WorkbenchAppearance } from "../../../src/plugins/workbench/types.ts";
import { createOfficeService } from "../../../src/plugins/office/service.ts";
import { OfficePanel } from "../../../src/plugins/office/ui/OfficePanel.tsx";

const editor = vi.hoisted(() => ({
  snapshot: { body: "原始正文" },
  change: () => {},
  dispose: vi.fn(),
}));

vi.mock("../../../src/plugins/office/editors/docs.ts", () => ({
  openEditor: (options: {
    snapshot: typeof editor.snapshot;
    onChange: () => void;
  }) => {
    editor.snapshot = options.snapshot;
    editor.change = options.onChange;
    return {
      quote: () => editor.snapshot.body,
      snapshot: () => editor.snapshot,
      annotate: () => Promise.resolve(),
      flush: () => Promise.resolve(),
      setDarkMode: () => {},
      dispose: editor.dispose,
    };
  },
}));

it("右栏卸载前抓取最后一次编辑，返回后恢复并可交给 Agent 用户草稿", async () => {
  const source = "C:/p/项目周报.docx";
  const read = vi.fn(() =>
    Promise.resolve({ revision: "base", snapshot: { body: "原始正文" } }),
  );
  const save = vi.fn<OfficeHost["save"]>(() =>
    Promise.resolve({ kind: "saved", revision: "copy" }),
  );
  const host: OfficeHost = {
    read,
    readDraft: vi.fn(() => Promise.resolve(null)),
    writeDraft: vi.fn(() => Promise.resolve()),
    discardDraft: vi.fn(() => Promise.resolve()),
    save,
  };
  const office = createOfficeService(host);
  const preferences = {
    theme: "warm",
    language: "zh",
    uiFontSize: 14,
    glassEnabled: false,
    fileTreePosition: "right",
  } as const;
  const appearance = {
    getSnapshot: () => preferences,
    subscribe: () => () => {},
  } as unknown as WorkbenchAppearance;
  const prefill = vi.fn(() => true);
  const conversation = {
    projects: { workspace: { getState: () => ({ activePath: "C:/p" }) } },
    drafts: { composer: { prefill } },
  } as unknown as ProjectService;
  const panel = () => (
    <OfficePanel
      path={source}
      format="docx"
      project="C:/p"
      office={office}
      dialogs={{} as HostDialogs}
      appearance={appearance}
      conversation={conversation}
    />
  );

  const first = render(panel());
  await waitFor(() =>
    expect(screen.getByRole("button", { name: "写批注" })).toBeEnabled(),
  );
  act(() => {
    editor.snapshot = { body: "切换前最后一次输入" };
    editor.change();
  });
  first.unmount();
  await office.flush();

  render(panel());
  await waitFor(() =>
    expect(screen.getByRole("button", { name: "写批注" })).toBeEnabled(),
  );
  expect(editor.snapshot.body).toBe("切换前最后一次输入");
  expect(read).toHaveBeenCalledTimes(1);
  fireEvent.click(screen.getByRole("button", { name: "写批注" }));
  fireEvent.change(screen.getByRole("textbox", { name: "批注意见" }), {
    target: { value: "补上负责人" },
  });
  fireEvent.click(screen.getByRole("button", { name: "加入会话草稿" }));
  await screen.findByText("批注已加入当前会话草稿");
  expect(prefill).toHaveBeenCalledWith(
    expect.stringContaining("补上负责人"),
    [],
    { ifEmpty: true },
  );
  expect(save).toHaveBeenCalledWith(
    source,
    expect.stringMatching(/\.aaw-office-review-.*\.docx$/),
    null,
    {
      body: "切换前最后一次输入",
    },
  );
});
