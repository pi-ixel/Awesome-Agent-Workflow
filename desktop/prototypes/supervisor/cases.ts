/** 迭代 1 的 29 条验收用例：准备场景、自己点或看演示、逐条核对预期。 */
import type { PrototypeApp } from "./context.ts";
import {
  groupOf,
  repo,
  site,
  statusText,
  type Behavior,
  type FollowUp,
} from "./model.ts";

export interface Probe {
  readonly app: PrototypeApp;
  /** 这一轮里出现过的情况（切页面、连点等事后看不出来的事）。 */
  readonly seen: Set<string>;
}
export interface Expectation {
  readonly text: string;
  readonly ok: (probe: Probe) => boolean;
}
export interface Case {
  readonly id: string;
  readonly title: string;
  readonly steps: readonly string[];
  readonly expects: readonly Expectation[];
  readonly setup: (app: PrototypeApp) => void;
  /** 照着步骤点一遍。 */
  readonly play: (ui: Ui, app: PrototypeApp) => Promise<void>;
}
export interface Group {
  readonly title: string;
  readonly cases: readonly Case[];
}

// ---- 演示：在界面上真实点击 ----
const pause = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
async function until<T>(
  read: () => T | null | undefined | false,
  what: string,
) {
  const deadline = Date.now() + 15_000;
  while (Date.now() < deadline) {
    const value = read();
    if (value) return value;
    await pause(60);
  }
  throw new Error(`没有等到：${what}`);
}
const isShown = (element: HTMLElement) =>
  element.getClientRects().length > 0 && !element.closest("#cases");
const nameOf = (element: HTMLElement) =>
  element.getAttribute("aria-label") ?? element.textContent?.trim() ?? "";

export function createUi() {
  const find = (name: string, scope: ParentNode = document) =>
    [
      ...scope.querySelectorAll<HTMLElement>(
        'button, [role="menuitem"], [role="option"], [role="checkbox"], input[type="checkbox"]',
      ),
    ].find(
      (element) =>
        isShown(element) &&
        nameOf(element) === name &&
        !(element as HTMLButtonElement).disabled,
    );
  const point = async (element: HTMLElement) => {
    element.scrollIntoView({ block: "nearest" });
    const box = element.getBoundingClientRect();
    const mark = document.createElement("div");
    mark.className = "case-pointer";
    mark.style.left = `${box.left + box.width / 2}px`;
    mark.style.top = `${box.top + box.height / 2}px`;
    document.body.append(mark);
    await pause(420);
    mark.remove();
  };
  const click = async (name: string, scope?: () => ParentNode | null) => {
    const element = await until(() => {
      const root = scope ? scope() : document;
      return root && find(name, root);
    }, `按钮「${name}」`);
    await point(element);
    (scope ? find(name, scope()!) : find(name))?.click();
    await pause(250);
  };
  const fill = async (label: string, text: string) => {
    const field = await until(
      () =>
        [
          ...document.querySelectorAll<HTMLTextAreaElement | HTMLInputElement>(
            `[aria-label="${label}"]`,
          ),
        ].find(isShown),
      `输入框「${label}」`,
    );
    await point(field);
    const prototype =
      field instanceof HTMLTextAreaElement
        ? HTMLTextAreaElement.prototype
        : HTMLInputElement.prototype;
    Object.getOwnPropertyDescriptor(prototype, "value")!.set!.call(field, text);
    field.dispatchEvent(new Event("input", { bubbles: true }));
    await pause(250);
    return field;
  };
  const card = (title: string) => () =>
    [...document.querySelectorAll<HTMLElement>("[data-follow-up]")].find(
      (element) => element.textContent?.includes(title),
    ) ?? null;
  const taskCard = (id: string) => () =>
    document.querySelector<HTMLElement>(`[data-task-card="${id}"]`);
  return {
    pause,
    until,
    click,
    fill,
    /** 点某条跟进项上的按钮。 */
    press: (title: string, name: string) => click(name, card(title)),
    onTask: (id: string, name: string) => click(name, taskCard(id)),
    async rail(name: string) {
      await click(name, () =>
        document.querySelector('nav[aria-label="工作台导航"]'),
      );
    },
    /** 在 Supervisor 对话里说一句。 */
    async say(text: string) {
      const pane = await until(
        () =>
          [...document.querySelectorAll<HTMLElement>("aside textarea")].find(
            isShown,
          ),
        "Supervisor 对话",
      );
      const label = pane.getAttribute("aria-label")!;
      const field = await fill(label, text);
      field.dispatchEvent(
        new KeyboardEvent("keydown", { key: "Enter", bubbles: true }),
      );
      await pause(200);
    },
  };
}
export type Ui = ReturnType<typeof createUi>;

// ---- 场景与读取 ----
const items = ({ app }: Probe) => app.model.store.getState().items;
const item = (probe: Probe, title: string) =>
  items(probe).find((entry) => entry.title.includes(title));
const was = (entry: FollowUp | undefined, text: string) =>
  entry?.trace.some((line) => line.text.includes(text)) ?? false;
const created = ({ app }: Probe) => app.model.store.getState().sessionsCreated;
const task = ({ app }: Probe, id: string) =>
  app.board.store.getState().tasks.find((entry) => entry.id === id);
const chatText = ({ app }: Probe) =>
  app.chat
    .getState()
    .items.filter((entry) => entry.kind === "assistant")
    .map((entry) => (entry as { text: string }).text)
    .join("\n");
const lastChat = ({ app }: Probe) => {
  const last = app.chat.getState().items.at(-1);
  return last?.kind === "assistant" ? last.text : "";
};
const sessionText = (probe: Probe, entry: FollowUp | undefined) =>
  probe.app.model
    .session(entry?.sessionId ?? null)
    ?.store.getState()
    .items.map((line) => ("text" in line ? line.text : ""))
    .join("\n") ?? "";

const login = {
  title: "修复登录页报错",
  goal: "手机号登录时偶尔提示未知错误",
  criteria: "登录测试通过",
  project: site,
  reason: "提到「登录」，属于 company-site",
};
const release = {
  title: "整理发布说明",
  goal: "按功能分组，附上已知问题",
  criteria: "每条都有对应 PR",
  project: repo,
};
const deps = {
  title: "升级构建依赖",
  goal: "把构建依赖升级到当前稳定版",
  criteria: "构建和测试通过",
  project: repo,
};

/** 清空后摆好场景，停在 Supervisor 页面。 */
const scene =
  (
    arrange: (app: PrototypeApp) => void = () => {},
    behavior: Behavior = "normal",
  ) =>
  (app: PrototypeApp) => {
    app.reset();
    arrange(app);
    app.model.store.setState({ behavior, sessionsCreated: 0, chatOpen: true });
    app.openSupervisor();
  };
const propose = (app: PrototypeApp, draft: typeof login = login) =>
  app.model.seed({ ...draft, at: Date.now() }, "proposed");

export const groups: readonly Group[] = [
  {
    title: "主流程",
    cases: [
      {
        id: "A1",
        title: "说一件事，整理成跟进项",
        steps: ["在右侧对话里说：把登录页的报错修了，测试通过才算完"],
        setup: scene(),
        expects: [
          {
            text: "出现一条「等你确认」",
            ok: (p) => items(p).some((entry) => entry.status === "proposed"),
          },
          {
            text: "目标、完成标准、项目、安排理由齐全",
            ok: (p) =>
              items(p).some(
                (entry) =>
                  entry.goal &&
                  entry.criteria === "测试通过" &&
                  entry.project &&
                  entry.reason,
              ),
          },
          {
            text: "没有新建会话",
            ok: (p) => items(p).length > 0 && created(p) === 0,
          },
        ],
        play: async (ui) => {
          await ui.say("把登录页的报错修了，测试通过才算完");
        },
      },
      {
        id: "A2",
        title: "点「开始」后派发",
        steps: ["点跟进项上的「开始」", "点会话图标，看会话收到了什么"],
        setup: scene((app) => void propose(app), "hold"),
        expects: [
          {
            text: "只新建一个会话，状态变为运行中",
            ok: (p) =>
              created(p) === 1 && item(p, "登录")?.status === "running",
          },
          {
            text: "会话收到目标和完成标准",
            ok: (p) => {
              const text = sessionText(p, item(p, "登录"));
              return text.includes(login.goal) && text.includes(login.criteria);
            },
          },
        ],
        play: async (ui) => {
          await ui.press("修复登录页报错", "开始");
          await ui.pause(1500);
          await ui.press("修复登录页报错", "打开会话");
        },
      },
      {
        id: "A3",
        title: "看进展，会话停下后等验收",
        steps: ["点「开始」", "不打开会话，等几秒看卡片变化"],
        setup: scene((app) => void propose(app)),
        expects: [
          {
            text: "不打开会话就能看到进展",
            ok: (p) => was(item(p, "登录"), "汇报进展"),
          },
          {
            text: "会话停下后变为「待你验收」，能看到结果和证据",
            ok: (p) => {
              const entry = item(p, "登录");
              return entry?.status === "review" && !!entry.result?.evidence;
            },
          },
          {
            text: "没有自动完成",
            ok: (p) =>
              was(item(p, "登录"), "汇报结果") && !was(item(p, "登录"), "验收"),
          },
        ],
        play: async (ui, app) => {
          await ui.press("修复登录页报错", "开始");
          await ui.until(
            () => app.model.store.getState().items[0]?.status === "review",
            "待你验收",
          );
        },
      },
      {
        id: "A4",
        title: "验收完成，回看全过程",
        steps: ["点「完成」", "展开「已结束」，点开这条看过程"],
        setup: scene((app) => void app.model.seed(login, "review")),
        expects: [
          {
            text: "进入「已结束」",
            ok: (p) => item(p, "登录")?.outcome === "completed",
          },
          {
            text: "过程里有建议、确认、派发、结果和完成",
            ok: (p) => {
              const entry = item(p, "登录");
              return (
                p.app.model.store.getState().detail === entry?.id &&
                ["整理成", "确认开始", "新建会话", "汇报结果", "完成"].every(
                  (text) => was(entry, text),
                )
              );
            },
          },
        ],
        play: async (ui) => {
          await ui.press("修复登录页报错", "完成");
          document.querySelector<HTMLElement>("details > summary")?.click();
          await ui.pause(400);
          await ui.press("修复登录页报错", "修复登录页报错");
        },
      },
      {
        id: "A5",
        title: "判断不出项目时先问",
        steps: [
          "在对话里说：把过期的缓存清理一下",
          "看「开始」能不能点",
          "回答：aaw-desktop（或在卡片上选）",
        ],
        setup: scene(),
        expects: [
          {
            text: "Supervisor 询问属于哪个项目",
            ok: (p) => chatText(p).includes("属于哪个项目"),
          },
          {
            text: "选好项目前不能开始",
            ok: (p) => p.seen.has("start-disabled"),
          },
          {
            text: "选好后可以开始",
            ok: (p) =>
              items(p)[0]?.project === repo && items(p)[0]?.status !== "done",
          },
        ],
        play: async (ui, app) => {
          await ui.say("把过期的缓存清理一下");
          await ui.until(
            () =>
              !app.chat.getState().isAgentRunning &&
              app.chat.getState().items.length > 2,
            "回复",
          );
          await ui.pause(600);
          await ui.say("aaw-desktop");
        },
      },
      {
        id: "A6",
        title: "一句话交代两件事",
        steps: ["在对话里说：把登录页的报错修了；把发布说明整理一下"],
        setup: scene(),
        expects: [
          { text: "生成两条跟进项", ok: (p) => items(p).length === 2 },
          {
            text: "可以分别确认",
            ok: (p) =>
              items(p).length === 2 &&
              items(p).every((entry) => entry.project !== null),
          },
        ],
        play: async (ui) => {
          await ui.say("把登录页的报错修了；把发布说明整理一下");
        },
      },
    ],
  },
  {
    title: "人的操作",
    cases: [
      {
        id: "B1",
        title: "不经过对话，手动新建",
        steps: [
          "点左侧「新建跟进项」",
          "填好名称，选项目，点「创建」",
          "点「开始」",
        ],
        setup: scene(() => {}, "hold"),
        expects: [
          {
            text: "来由记为手动新建",
            ok: (p) => items(p)[0]?.origin === "你手动新建",
          },
          {
            text: "与 Supervisor 建立的一样能派发",
            ok: (p) => items(p)[0]?.status === "running" && created(p) === 1,
          },
        ],
        play: async (ui) => {
          await ui.click("新建跟进项");
          await ui.fill("名称", "补齐登录测试");
          await ui.fill("完成标准", "覆盖手机号登录");
          await ui.click("项目", () =>
            document.querySelector('[role="dialog"]'),
          );
          await ui.click("company-site", () =>
            document.querySelector('[role="listbox"]'),
          );
          await ui.click("创建");
          await ui.press("补齐登录测试", "开始");
        },
      },
      {
        id: "B2",
        title: "确认前修改，再开始",
        steps: ["点开跟进项，把完成标准改成别的", "点「开始」", "打开会话核对"],
        setup: scene((app) => void propose(app), "hold"),
        expects: [
          {
            text: "会话收到的是修改后的内容",
            ok: (p) => {
              const entry = item(p, "登录");
              return (
                !!entry &&
                entry.criteria !== login.criteria &&
                sessionText(p, entry).includes(entry.criteria)
              );
            },
          },
          {
            text: "记下当时确认的内容",
            ok: (p) =>
              !!item(p, "登录")?.approved &&
              item(p, "登录")?.approved?.criteria === item(p, "登录")?.criteria,
          },
        ],
        play: async (ui) => {
          await ui.press("修复登录页报错", "修复登录页报错");
          const field = await ui.fill(
            "完成标准",
            "登录测试通过，并补一条回归用例",
          );
          field.focus();
          field.blur();
          await ui.pause(300);
          await ui.click("开始", () =>
            document.querySelector('[role="dialog"]'),
          );
          await ui.pause(900);
          await ui.click("关闭");
          await ui.press("修复登录页报错", "打开会话");
        },
      },
      {
        id: "B3",
        title: "暂停，再继续",
        steps: ["点「暂停」", "点「继续执行」"],
        setup: scene(
          (app) =>
            void app.model.seed(login, "running", { note: "正在修改登录校验" }),
          "hold",
        ),
        expects: [
          {
            text: "暂停后会话停止",
            ok: (p) => was(item(p, "登录"), "暂停，会话已停止"),
          },
          {
            text: "继续时仍用原来的会话",
            ok: (p) =>
              item(p, "登录")?.status === "running" &&
              was(item(p, "登录"), "在原会话继续") &&
              created(p) === 0,
          },
        ],
        play: async (ui) => {
          await ui.press("修复登录页报错", "暂停");
          await ui.pause(900);
          await ui.press("修复登录页报错", "继续执行");
        },
      },
      {
        id: "B4",
        title: "进会话追加一条消息",
        steps: ["点会话图标", "在会话里发一句话", "点「打开跟进项」看过程"],
        setup: scene((app) => void app.model.seed(login, "review")),
        expects: [
          {
            text: "会话照常执行，跟进项回到运行中",
            ok: (p) => p.seen.has("running"),
          },
          {
            text: "过程里记下一次介入",
            ok: (p) =>
              item(p, "登录")?.trace.some(
                (line) => line.isIntervention && line.text.includes("追加消息"),
              ) ?? false,
          },
        ],
        play: async (ui) => {
          await ui.press("修复登录页报错", "打开会话");
          const field = await ui.fill(
            "向 AI 补充修改要求",
            "顺便把错误提示写清楚",
          );
          field.dispatchEvent(
            new KeyboardEvent("keydown", { key: "Enter", bubbles: true }),
          );
          await ui.pause(1200);
          await ui.click("打开跟进项");
        },
      },
      {
        id: "B5",
        title: "放弃运行中的跟进项",
        steps: [
          "点右上角「放弃」图标，再点「确认」",
          "到「会话」里找原来的会话",
        ],
        setup: scene(
          (app) =>
            void app.model.seed(login, "running", { note: "正在修改登录校验" }),
        ),
        expects: [
          {
            text: "跟进项结束，标明已放弃",
            ok: (p) => item(p, "登录")?.outcome === "dropped",
          },
          {
            text: "会话停止，但仍然保留",
            ok: (p) =>
              item(p, "登录")?.status === "done" &&
              p.app.model.session(item(p, "登录")!.sessionId)?.status ===
                "cancelled",
          },
        ],
        play: async (ui) => {
          await ui.press("修复登录页报错", "放弃");
          await ui.press("修复登录页报错", "确认放弃");
          await ui.rail("会话");
        },
      },
    ],
  },
  {
    title: "会话异常",
    cases: [
      {
        id: "C1",
        title: "会话请求授权",
        steps: ["点「开始」，等几秒", "点「去处理」", "在会话里点「允许」"],
        setup: scene((app) => {
          propose(app);
        }, "permission"),
        expects: [
          {
            text: "变为「等你处理」，排到「需要我」，角标计入",
            ok: (p) => was(item(p, "登录"), "请求授权"),
          },
          {
            text: "直达对应的会话",
            ok: (p) => p.seen.has("session-opened"),
          },
          {
            text: "允许后继续运行",
            ok: (p) => was(item(p, "登录"), "允许运行"),
          },
        ],
        play: async (ui) => {
          await ui.press("修复登录页报错", "开始");
          await ui.press("修复登录页报错", "去处理");
          await ui.pause(700);
          await ui.click("允许");
        },
      },
      {
        id: "C2",
        title: "会话执行出错",
        steps: ["点「开始」，等几秒"],
        setup: scene((app) => void propose(app), "fail"),
        expects: [
          {
            text: "标出「出错」，排到「需要我」",
            ok: (p) =>
              item(p, "登录")?.attention === "failed" &&
              groupOf(item(p, "登录")!) === "need",
          },
          {
            text: "能看到原因",
            ok: (p) => item(p, "登录")?.note === "模型服务连接超时",
          },
        ],
        play: async (ui, app) => {
          await ui.press("修复登录页报错", "开始");
          await ui.until(
            () => app.model.store.getState().items[0]?.attention === "failed",
            "出错",
          );
        },
      },
      {
        id: "C3",
        title: "会话建好了，内容没发出去",
        steps: ["点「开始」", "点「重新发送」"],
        setup: scene((app) => void propose(app), "unsent"),
        expects: [
          {
            text: "能看到没有发出的原因",
            ok: (p) => was(item(p, "登录"), "内容没有发出"),
          },
          {
            text: "重发用同一个会话",
            ok: (p) => was(item(p, "登录"), "重新发送") && created(p) === 1,
          },
        ],
        play: async (ui) => {
          await ui.press("修复登录页报错", "开始");
          await ui.pause(900);
          await ui.press("修复登录页报错", "重新发送");
        },
      },
      {
        id: "C4",
        title: "连续点两次「开始」",
        steps: ["快速双击「开始」"],
        setup: scene((app) => void propose(app), "hold"),
        expects: [
          {
            text: "只派发一次",
            ok: (p) =>
              item(p, "登录")?.status === "running" && created(p) === 1,
          },
        ],
        play: async (ui, app) => {
          const id = app.model.store.getState().items[0]!.id;
          await ui.press("修复登录页报错", "开始");
          app.model.start(id);
        },
      },
      {
        id: "C5",
        title: "会话没有汇报就停下",
        steps: ["点「开始」，等几秒"],
        setup: scene((app) => void propose(app), "silent"),
        expects: [
          {
            text: "显示最后一条回复的开头",
            ok: (p) => item(p, "登录")?.result?.reported === false,
          },
          {
            text: "状态为「待你验收」",
            ok: (p) => item(p, "登录")?.status === "review",
          },
        ],
        play: async (ui, app) => {
          await ui.press("修复登录页报错", "开始");
          await ui.until(
            () => app.model.store.getState().items[0]?.status === "review",
            "待你验收",
          );
        },
      },
    ],
  },
  {
    title: "排队",
    cases: [
      {
        id: "D1",
        title: "同一项目先后排队",
        steps: ["点「整理发布说明」的「开始」", "点「升级构建依赖」的「完成」"],
        setup: scene((app) => {
          app.model.seed(deps, "review");
          propose(app, { ...release, reason: "" });
        }, "hold"),
        expects: [
          {
            text: "先排队，能看到在等哪一条",
            ok: (p) => was(item(p, "发布说明"), "「升级构建依赖」还在进行"),
          },
          {
            text: "前一条结束后自动开始",
            ok: (p) =>
              was(item(p, "发布说明"), "自动开始") &&
              item(p, "发布说明")?.status === "running",
          },
        ],
        play: async (ui) => {
          await ui.press("整理发布说明", "开始");
          await ui.pause(1000);
          await ui.press("升级构建依赖", "完成");
        },
      },
      {
        id: "D2",
        title: "不等了，立即开始",
        steps: ["点「整理发布说明」的「立即开始」"],
        setup: scene((app) => {
          app.model.seed(deps, "running", { note: "正在更新依赖" });
          app.model.seed(release, "queued", { note: deps.title });
        }, "hold"),
        expects: [
          {
            text: "马上派发，两条同时运行",
            ok: (p) =>
              items(p).filter((entry) => entry.status === "running").length ===
              2,
          },
        ],
        play: async (ui) => {
          await ui.press("整理发布说明", "立即开始");
        },
      },
      {
        id: "D3",
        title: "不同项目互不等待",
        steps: ["分别点两条的「开始」"],
        setup: scene((app) => {
          propose(app);
          propose(app, { ...release, reason: "" });
        }, "hold"),
        expects: [
          {
            text: "两条同时运行",
            ok: (p) =>
              items(p).filter((entry) => entry.status === "running").length ===
              2,
          },
          {
            text: "都没有排队",
            ok: (p) =>
              created(p) === 2 &&
              items(p).every((entry) => !was(entry, "开始排队")),
          },
        ],
        play: async (ui) => {
          await ui.press("修复登录页报错", "开始");
          await ui.press("整理发布说明", "开始");
        },
      },
    ],
  },
  {
    title: "保存与恢复",
    cases: [
      {
        id: "E1",
        title: "运行中退出应用，再打开",
        steps: ["点本面板的「重启应用」", "看跟进项的状态，点开看过程"],
        setup: scene((app) => {
          app.model.seed(deps, "running", { note: "正在更新依赖" });
          app.model.seed(release, "queued", { note: deps.title });
        }, "hold"),
        expects: [
          {
            text: "跟进项和过程都还在，标明已中断",
            ok: (p) =>
              item(p, "构建依赖")?.interrupted === true &&
              was(item(p, "构建依赖"), "确认开始") &&
              was(item(p, "构建依赖"), "会话中断"),
          },
          {
            text: "没有自动重新派发，排队的也没有抢先开始",
            ok: (p) =>
              was(item(p, "构建依赖"), "会话中断") &&
              created(p) === 0 &&
              item(p, "发布说明")?.status === "queued",
          },
        ],
        play: async (ui, app) => {
          app.restart();
          await ui.pause(800);
          await ui.press("升级构建依赖", "升级构建依赖");
        },
      },
      {
        id: "E2",
        title: "清空对话后仍知道手上的事",
        steps: ["点对话右上角的「新对话」", "问：现在手上有什么"],
        setup: (app) => {
          scene((target) => {
            target.model.seed(login, "review");
            target.model.seed(deps, "running", { note: "正在更新依赖" });
          }, "hold")(app);
          void app.assistant.send("现在手上有什么");
        },
        expects: [
          { text: "对话已清空", ok: (p) => p.seen.has("chat-cleared") },
          {
            text: "回答与跟进项一致",
            ok: (p) =>
              p.seen.has("chat-cleared") &&
              items(p).length > 0 &&
              items(p).every((entry) => lastChat(p).includes(entry.title)),
          },
        ],
        play: async (ui, app) => {
          await ui.until(
            () =>
              app.chat.getState().items.length > 2 &&
              !app.chat.getState().isAgentRunning,
            "第一段对话",
          );
          await ui.click("新对话");
          await ui.pause(500);
          await ui.say("现在手上有什么");
        },
      },
      {
        id: "E3",
        title: "换一个 Agent 接着说",
        steps: ["点本面板的「换 Agent」", "在对话里说：接着说，进展怎么样"],
        setup: scene((app) => {
          app.model.seed(login, "review");
          app.model.seed(deps, "running", { note: "正在更新依赖" });
        }, "hold"),
        expects: [
          { text: "已换 Agent", ok: (p) => p.seen.has("agent-switched") },
          {
            text: "能依据跟进项接着说",
            ok: (p) =>
              p.seen.has("agent-switched") &&
              items(p).length > 0 &&
              items(p).every((entry) => lastChat(p).includes(entry.title)),
          },
        ],
        play: async (ui) => {
          window.dispatchEvent(new Event("prototype-switch-agent"));
          await ui.pause(700);
          await ui.say("接着说，进展怎么样");
        },
      },
      {
        id: "E4",
        title: "保存失败、记录损坏",
        steps: [
          "点「开始」（这次保存会失败）",
          "点本面板的「损坏记录」，再试着操作",
        ],
        setup: (app) => {
          scene((target) => void propose(target), "hold")(app);
          app.model.store.setState({ failNextSave: true });
        },
        expects: [
          {
            text: "保存失败时撤回，并说明原因",
            ok: (p) => p.seen.has("save-failed"),
          },
          {
            text: "损坏时只能查看，原记录不动",
            ok: (p) =>
              p.app.model.store.getState().readonly &&
              item(p, "登录")?.status === "proposed",
          },
        ],
        play: async (ui, app) => {
          await ui.press("修复登录页报错", "开始");
          await ui.until(
            () => app.model.store.getState().error,
            "保存失败提示",
          );
          await ui.pause(1200);
          app.model.store.setState({ readonly: true });
        },
      },
    ],
  },
  {
    title: "看板",
    cases: [
      {
        id: "F1",
        title: "从待办交给 Supervisor",
        steps: [
          "悬停「修复登录页报错」卡片，点机器人图标",
          "点卡片上的「等你确认」",
        ],
        setup: (app) => {
          scene()(app);
          app.openBoard();
        },
        expects: [
          {
            text: "用待办的标题、备注和项目生成跟进项",
            ok: (p) => {
              const entry = items(p).find(
                (other) => other.taskId === "t-login",
              );
              return (
                entry?.title === "修复登录页报错" &&
                entry.goal === login.goal &&
                entry.project === site
              );
            },
          },
          {
            text: "等人确认，没有派发",
            ok: (p) => items(p)[0]?.status === "proposed" && created(p) === 0,
          },
        ],
        play: async (ui) => {
          await ui.onTask("t-login", "交给 Supervisor");
          await ui.pause(700);
          await ui.onTask("t-login", "跟进项：等你确认");
        },
      },
      {
        id: "F2",
        title: "待办上看到跟进项的状态",
        steps: ["看卡片上的状态随会话变化", "点状态，打开跟进项"],
        setup: (app) => {
          scene((target) => {
            target.model.seed({ ...login, taskId: "t-login" }, "proposed");
          })(app);
          const { model } = app;
          model.start(model.store.getState().items[0]!.id);
          app.openBoard();
        },
        expects: [
          {
            text: "卡片状态跟着变：运行中 → 待你验收",
            ok: (p) => p.seen.has("card:运行中") && p.seen.has("card:待你验收"),
          },
          {
            text: "点状态打开跟进项",
            ok: (p) => p.app.model.store.getState().detail === items(p)[0]?.id,
          },
        ],
        play: async (ui) => {
          await ui.onTask("t-login", "跟进项：待你验收");
        },
      },
      {
        id: "F3",
        title: "看板和活动栏是同一段对话",
        steps: [
          "在看板右侧的 Supervisor 里说：现在手上有什么",
          "点活动栏的 Supervisor",
        ],
        setup: (app) => {
          scene((target) => void target.model.seed(login, "review"))(app);
          app.board.store.setState({ assistantOpen: true });
          app.openBoard();
        },
        expects: [
          { text: "在看板里说过话", ok: (p) => p.seen.has("chat-on-board") },
          {
            text: "切过去后仍是那段对话",
            ok: (p) =>
              p.seen.has("chat-on-board") && p.seen.has("chat-on-supervisor"),
          },
        ],
        play: async (ui, app) => {
          await ui.say("现在手上有什么");
          await ui.until(
            () =>
              app.chat.getState().items.length > 2 &&
              !app.chat.getState().isAgentRunning,
            "回复",
          );
          await ui.pause(600);
          await ui.rail("Supervisor");
        },
      },
      {
        id: "F4",
        title: "快捷指令、指定任务和撤销照常",
        steps: [
          "点快捷指令「生成日报」",
          "点「指定任务」勾一项，确定后再说一句",
          "说：记一条待办：补齐发布检查清单，然后点「撤销」",
        ],
        setup: (app) => {
          scene()(app);
          app.board.store.setState({ assistantOpen: true });
          app.openBoard();
        },
        expects: [
          { text: "快捷指令有结果", ok: (p) => p.seen.has("quick-action") },
          { text: "只按指定的任务回答", ok: (p) => p.seen.has("scoped") },
          { text: "新建的待办可以撤销", ok: (p) => p.seen.has("undone") },
        ],
        play: async (ui, app) => {
          const replied = (count: number) =>
            ui.until(
              () =>
                !app.chat.getState().isAgentRunning &&
                app.chat
                  .getState()
                  .items.filter((entry) => entry.kind === "assistant").length >=
                  count,
              "回复",
            );
          await ui.click("生成日报");
          await replied(1);
          app.assistant.setSelectedTaskIds(["t-release"]);
          await ui.say("总结一下");
          await replied(2);
          app.assistant.clearSelectedTasks();
          await ui.say("记一条待办：补齐发布检查清单");
          await replied(3);
          await ui.click("撤销");
        },
      },
      {
        id: "F5",
        title: "删除有关联的待办",
        steps: [
          "删除看板上的「修复登录页报错」",
          "回到 Supervisor，点「开始」",
        ],
        setup: (app) => {
          scene((target) => {
            target.model.seed({ ...login, taskId: "t-login" }, "proposed");
          }, "hold")(app);
          app.openBoard();
        },
        expects: [
          {
            text: "待办已删除，跟进项还在",
            ok: (p) => !task(p, "t-login") && !!item(p, "登录"),
          },
          {
            text: "仍能继续",
            ok: (p) =>
              !task(p, "t-login") && item(p, "登录")?.status === "running",
          },
        ],
        play: async (ui) => {
          await ui.onTask("t-login", "删除任务");
          await ui.onTask("t-login", "确认删除任务");
          await ui.rail("Supervisor");
          await ui.press("修复登录页报错", "开始");
        },
      },
      {
        id: "F6",
        title: "完成跟进项，待办一起完成",
        steps: [
          "点「修复登录页报错」的「完成」，待办不动",
          "点「补登录回归用例」的「完成」，待办移到已完成",
        ],
        setup: scene((app) => {
          app.model.seed(
            { ...login, title: "补登录回归用例", taskId: "t-login" },
            "review",
          );
          app.model.seed({ ...login, taskId: "t-login" }, "review");
        }),
        expects: [
          {
            text: "还有没结束的跟进项时，待办不动",
            ok: (p) => p.seen.has("task-kept"),
          },
          {
            text: "全部完成后，待办移到「已完成」",
            ok: (p) => task(p, "t-login")?.column === "done",
          },
        ],
        play: async (ui) => {
          await ui.press("修复登录页报错", "完成");
          await ui.pause(800);
          await ui.press("补登录回归用例", "完成");
          await ui.pause(500);
          await ui.rail("任务看板");
        },
      },
    ],
  },
];

export const allCases = groups.flatMap((group) => group.cases);

/** 记下事后看不出来的情况；每次状态变化和每 150ms 调一次。 */
export function observe(probe: Probe, sidebarId: string | null) {
  const { app, seen } = probe;
  const state = app.model.store.getState();
  const chat = app.chat.getState().items;
  if (
    state.items.some((entry) => entry.status === "proposed" && !entry.project)
  )
    seen.add("start-disabled");
  if (state.items.some((entry) => entry.status === "running"))
    seen.add("running");
  if (state.selectedSession && sidebarId === null) seen.add("session-opened");
  if (state.error.startsWith("没有保存")) seen.add("save-failed");
  if (chat.length) {
    if (seen.has("chat-had") && seen.has("chat-empty"))
      seen.add("chat-cleared");
    seen.add("chat-had");
    if (sidebarId === "task-board") seen.add("chat-on-board");
    if (sidebarId === "supervisor" && seen.has("chat-on-board"))
      seen.add("chat-on-supervisor");
  } else if (seen.has("chat-had")) seen.add("chat-empty");
  const reply = lastChat(probe);
  const request = chat.filter((entry) => entry.kind === "user").at(-1);
  const requestText = request && "text" in request ? request.text : "";
  if (reply.startsWith("共 ")) {
    if (requestText.includes("【本次仅针对以下")) {
      if (
        reply.startsWith(
          `共 ${/以下 (\d+) 项/.exec(requestText)?.[1] ?? "?"} 项`,
        )
      )
        seen.add("scoped");
    } else seen.add("quick-action");
  }
  const { tasks } = app.board.store.getState();
  const hasNew = tasks.some((entry) => entry.title === "补齐发布检查清单");
  if (hasNew) seen.add("task-created");
  else if (seen.has("task-created")) seen.add("undone");
  const linked = state.items.filter((entry) => entry.taskId === "t-login");
  if (
    linked.some((entry) => entry.status === "done") &&
    linked.some((entry) => entry.status !== "done") &&
    task(probe, "t-login")?.column !== "done"
  )
    seen.add("task-kept");
  for (const entry of linked)
    if (
      document.querySelector(
        `[data-task-card="t-login"] [data-task-follow-up="${entry.id}"]`,
      )
    )
      seen.add(`card:${statusText(entry)}`);
}
