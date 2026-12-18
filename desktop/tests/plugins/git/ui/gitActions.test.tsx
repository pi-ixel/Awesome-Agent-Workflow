import {
  render,
  fireEvent,
  screen,
  waitFor,
  cleanup,
} from "@testing-library/react";
import { it, expect, vi, afterEach } from "vitest";
import { GitActions } from "../../../../src/plugins/git/ui/GitActions.tsx";
import type { GitAction } from "../../../../src/plugins/host/types.ts";

afterEach(cleanup);
function setup() {
  const execute = vi.fn((a: GitAction) =>
    Promise.resolve({
      text: a.kind === "remotes" ? "origin" : "@@ -1 +1 @@\n-old\n+new\n",
      head: "abc",
      token: "preview",
      remoteOid: "",
    }),
  );
  const query = {
    execute,
    getSnapshot: () => ({ loading: false }),
    invalidate: vi.fn(),
    refresh: () => Promise.resolve(),
    subscribe: () => () => {},
  };
  render(
    <GitActions
      query={query}
      project="D:/repo"
      busy={() => true}
      data={{
        repoRoot: "D:/repo",
        branch: "main",
        watchPaths: [],
        changes: [
          { source: "unstaged", status: "M", path: "a.ts", oldPath: null },
        ],
      }}
    />,
  );
  return execute;
}
it("预览后按行提交，提交并推送仍须预览远端", async () => {
  const execute = setup();
  fireEvent.click(screen.getByText("提交"));
  expect(execute).not.toHaveBeenCalled();
  fireEvent.click(screen.getByText("信任此项目并继续"));
  fireEvent.click(screen.getByText("M · a.ts"));
  fireEvent.change(screen.getByLabelText("提交信息"), {
    target: { value: "fix" },
  });
  fireEvent.click(screen.getByText("预览所选变更"));
  fireEvent.click(await screen.findByText("+new"));
  fireEvent.click(screen.getByText("提交并推送"));
  await waitFor(() =>
    expect(execute).toHaveBeenCalledWith(
      expect.objectContaining({
        kind: "commit",
        token: "preview",
        files: [{ path: "a.ts", staged: false, lines: [1] }],
      }),
    ),
  );
  await screen.findByText("预览推送");
  expect(execute.mock.calls.some(([a]) => a.kind === "push")).toBe(false);
});
it("会话执行期间禁止拉取", async () => {
  const execute = setup();
  fireEvent.click(screen.getByText("拉取"));
  fireEvent.click(screen.getByText("信任此项目并继续"));
  await screen.findByText("origin");
  fireEvent.click(screen.getByText("拉取更新"));
  expect(screen.getByRole("alert").textContent).toContain("运行中的会话");
  expect(execute.mock.calls.map(([a]) => a.kind)).toEqual(["remotes"]);
});
