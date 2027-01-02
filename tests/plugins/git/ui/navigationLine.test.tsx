import { fireEvent, render, screen, act } from "@testing-library/react";
import { it, expect, vi } from "vitest";
import { GitDiffView } from "../../../../src/plugins/git/ui/GitDiffView.tsx";
import type { GitService } from "../../../../src/plugins/git/service.ts";
import { navigationPreference as preference } from "../../../../src/shared/navigationPreference.ts";
import { panelSession } from "../../../helpers/panelLocation.tsx";

it("会话切回独立 Git 差异时保留原来的阅读位置和换行方式", async () => {
  const wrapper = panelSession();
  const git = {
    diff: () => Promise.resolve({ patch: "@@ -4,1 +8,1 @@\n-old\n+new" }),
  } as unknown as GitService;
  const open = () =>
    render(
      <GitDiffView
        project="D:/repo"
        repoRoot="D:/repo"
        gitService={git}
        change={{
          source: "unstaged",
          status: "M",
          path: "a.ts",
          oldPath: null,
        }}
        onFile={vi.fn()}
      />,
      { wrapper },
    );
  const panel = open();
  await screen.findByText("+new");
  const wrap = () => screen.getByRole("button", { name: "换行" });
  fireEvent.click(wrap());
  const body = screen.getByLabelText("Git 统一差异");
  body.scrollTop = 490;
  fireEvent.scroll(body);
  panel.unmount();
  open();
  await screen.findByText("+new");
  expect(screen.getByLabelText("Git 统一差异").scrollTop).toBe(490);
  expect(wrap()).toHaveAttribute("aria-pressed", "false");
});

it("only opens a current-side line under the repository with navigation enabled", async ({
  onTestFinished,
}) => {
  const release = preference.register(() => Promise.resolve(true));
  onTestFinished(release);
  preference.supported();
  const onLine = vi.fn();
  const git = {
    diff: () => Promise.resolve({ patch: "@@ -4,1 +8,1 @@\n-old\n+new" }),
  } as unknown as GitService;
  const panel = (path: string) => (
    <GitDiffView
      project="D:/repo"
      repoRoot="D:/repo"
      gitService={git}
      change={{ source: "unstaged", status: "M", path, oldPath: null }}
      onFile={vi.fn()}
      onLine={onLine}
    />
  );
  const view = render(panel("src/a.ts"));
  await screen.findByText("+new");
  const buttons = () => screen.queryAllByTitle("跳到当前文件对应行");
  expect(buttons()).toHaveLength(0);
  act(() => preference.set(true));
  expect(buttons()).toHaveLength(1);
  fireEvent.click(buttons()[0]!);
  expect(onLine).toHaveBeenCalledExactlyOnceWith("D:/repo/src/a.ts", 8);
  view.rerender(panel("../other.ts"));
  expect(buttons()).toHaveLength(0);
  view.unmount();
});
