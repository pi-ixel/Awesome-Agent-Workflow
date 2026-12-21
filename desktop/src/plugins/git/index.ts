import type { Context } from "cordis";
import type { GitService } from "./service.ts";
import { createGitService } from "./repository/git.ts";
import { createCodehubCli } from "./codehub/cli.ts";
import { createCodehubReviewService } from "./codehub/service.ts";
import { configureCodehubReview } from "./review/codehubReview.ts";

export const name = "git";
export const inject = ["host", "configuration", "diagnostics"];

export async function installWorkbench(ctx: Context): Promise<void> {
  await ctx.plugin(await import("./ui/workbench.tsx"));
}
export function apply(ctx: Context): void {
  const git = createGitService(ctx.host.git, ctx.host.storage);
  const codehub = ctx.host.codehub
    ? createCodehubReviewService(
        ctx.host.storage,
        ctx.host.commands.runCommand,
        createCodehubCli(ctx.host.codehub),
      )
    : undefined;
  const release = codehub && configureCodehubReview(codehub.cli);
  ctx.provide(name, {
    codehub,
    githubReview: codehub?.workspace,
    githubOrigin: codehub?.origin,
    get reviewRailWidth() {
      return git.reviewRailWidth;
    },
    setReviewRailWidth: git.setReviewRailWidth,
    status: (project) => git.status(project),
    diff: (project, change) => git.diff(project, change),
    query: git.query,
    cloneLocations: {
      async heads(parent,url){
        if(!ctx.host.git.action)throw new Error("无法读取远程分支")
        const reply=await ctx.host.git.action(parent,{kind:"cloneBranches",url})
        return reply.text.split(/\r?\n/).filter(Boolean)
      },
      host(parent){
        try{return ctx.host.git.cloneHost?.(parent)}catch{return undefined}
      },
      recall: host=>ctx.host.storage.getItem("git.clone.parent."+host)??"",
      remember: (host,parent)=>ctx.host.storage.setItem("git.clone.parent."+host,parent),
    },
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
  ctx.effect(
    () => () => {
      release?.();
      codehub?.workspace.dispose();
      git.dispose();
    },
    "git:resources",
  );
}
