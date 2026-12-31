/** 系统通知：窗口在前台时不打扰，点开直达说的那件事。 */
import type { HostService } from "../../host/service.ts";

/** 点开去哪：事项、主对话、申请许可的对话，或定时任务的一次运行。 */
export type NoticeTarget = {
  readonly kind: "matter" | "thread" | "permission" | "run";
  readonly id: string;
};

/** 写在通知里的键；通知中心里可能还有以前发的，不能改名。 */
const keys: Readonly<Record<NoticeTarget["kind"], string>> = {
  matter: "supervisorMatter",
  thread: "supervisorThread",
  permission: "supervisorPermission",
  run: "supervisorRun",
};
const kinds = Object.keys(keys) as NoticeTarget["kind"][];

function targetOf(
  extra: Readonly<Record<string, unknown>> | undefined,
): NoticeTarget | undefined {
  for (const kind of kinds) {
    const id = extra?.[keys[kind]];
    if (typeof id === "string") return { kind, id };
  }
  return undefined;
}

export function createNotifier(
  host: Pick<HostService, "notifications" | "window">,
) {
  const { notifications } = host;
  let sequence = 1_700_000_000;
  let isDisposed = false;
  return {
    send(message: {
      readonly title: string;
      readonly body: string;
      /** 同一件事的后一条盖掉前一条。 */
      readonly tag: string;
      readonly target: NoticeTarget;
    }) {
      if (
        !notifications.isAvailable() ||
        (document.hasFocus() && document.visibilityState !== "hidden")
      )
        return;
      const { target, title, body, tag } = message;
      void (async () => {
        if (!(await notifications.ensurePermission()) || isDisposed) return;
        await notifications.send({
          id: ++sequence,
          title,
          body,
          tag,
          extra: { [keys[target.kind]]: target.id },
        });
      })().catch(() => {});
    },
    /** 点了通知：先把窗口叫到前面，再打开。 */
    listen(open: (target: NoticeTarget) => void): () => void {
      const listening = notifications.isAvailable()
        ? notifications.listen(({ actionId, extra }) => {
            const target = actionId === "tap" ? targetOf(extra) : undefined;
            if (!target) return;
            void host.window
              .showAndFocus()
              .then(() => {
                if (!isDisposed) open(target);
              })
              .catch(() => {});
          })
        : undefined;
      void listening?.catch(() => {});
      return () => {
        isDisposed = true;
        void listening?.then((stop) => stop()).catch(() => {});
      };
    },
  };
}

export type Notifier = ReturnType<typeof createNotifier>;
