import type { Context } from "cordis";
import { pathKey, pathName } from "../../../shared/panelPaths.ts";
import { officeFormat } from "../model/document.ts";
import { OfficePanel } from "./OfficePanel.tsx";

export const name = "office-workbench";
export const inject = ["office", "host", "workbench", "project"];

export function apply(ctx: Context): void {
  ctx.effect(() =>
    ctx.workbench.register("pathResolvers", {
      id: "office",
      label: "Office 文档",
      supports: (target) =>
        target.kind === "file" && Boolean(officeFormat(target.path)),
      resolve: (target) => ({
        id: `office:${pathKey(target.path)}`,
        kind: "office",
        data: { path: target.path },
      }),
    }),
  );
  ctx.effect(() =>
    ctx.workbench.register("panels", {
      id: "office",
      present: (tab) =>
        typeof tab.data?.path === "string"
          ? {
              title: pathName(tab.data.path),
              tooltip: tab.data.path,
              typeLabel: "Office 文档",
            }
          : undefined,
      View: ({ project, tab }) => {
        const path = tab?.data?.path;
        const format =
          typeof path === "string" ? officeFormat(path) : undefined;
        return typeof path === "string" && format ? (
          <OfficePanel
            key={path}
            path={path}
            format={format}
            project={project}
            office={ctx.office}
            dialogs={ctx.host.dialogs}
            appearance={ctx.workbench.appearance}
            conversation={ctx.project}
          />
        ) : null;
      },
    }),
  );
  ctx.effect(() =>
    ctx.workbench.registerExit({
      id: "office",
      async check() {
        try {
          await ctx.office.flush();
          return true;
        } catch {
          ctx.workbench.showToast({
            message: "Office 草稿保存失败，请重试后退出",
            variant: "danger",
          });
          return false;
        }
      },
    }),
  );
}
