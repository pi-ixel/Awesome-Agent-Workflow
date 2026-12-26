import { fireEvent, render, screen, act } from "@testing-library/react";
import { it, expect, vi } from "vitest";
import { GitDiffView } from "../../../../src/plugins/git/ui/GitDiffView.tsx";
import type { GitService } from "../../../../src/plugins/git/service.ts";
import { navigationPreference as preference } from "../../../../src/shared/navigationPreference.ts";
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
