import type { Context } from "cordis";
import type { GitService } from "./service.ts";
import { createGitService } from "./repository/git.ts";

export const name = "git";
export const inject = ["host", "configuration", "diagnostics"];

export async function installWorkbench(ctx: Context): Promise<void> {
  await ctx.plugin(await import("./ui/workbench.tsx"));
}
export function apply(ctx: Context): void {
  const git = createGitService(ctx.host.git, ctx.host.storage);
  ctx.provide(name, {
    get reviewRailWidth() {
      return git.reviewRailWidth;
    },
    setReviewRailWidth: git.setReviewRailWidth,
    status: (project) => git.status(project),
    diff: (project, change) => git.diff(project, change),
    query: git.query,
    cloneRepository: ctx.host.git.action
      ? async (parent, url, name, branch, signal, progress) => {
          const job = crypto.randomUUID();
          const action = ctx.host.git.action!.bind(ctx.host.git);
          let done = false;
          let timer: ReturnType<typeof setTimeout>;
          const poll = () => {
            if (done) return;
            void action(parent, {
              kind: "cloneStatus",
              job,
              cancel: signal.aborted,
            })
              .then(
                (r) => {
                  if (!done && !signal.aborted) progress(r.text);
                },
                () => undefined,
              )
              .finally(() => {
                if (!done) timer = setTimeout(poll, 250);
              });
          };
          const cancel = () => {
            clearTimeout(timer);
            poll();
          };
          signal.addEventListener("abort", cancel);
          timer = setTimeout(poll, 200);
          try {
            return (
              await action(parent, {
                kind: "cloneRepo",
                url,
                name,
                branch,
                job,
              })
            ).text;
          } finally {
            done = true;
            clearTimeout(timer);
            signal.removeEventListener("abort", cancel);
          }
        }
      : undefined,
  } satisfies GitService);
  ctx.effect(() => () => git.dispose(), "git:resources");
}
