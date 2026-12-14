/** 入口：左边是应用原型，右边是验收面板（不属于产品界面）。 */
import { useCallback, useEffect, useRef, useState } from "react";
import { createRoot } from "react-dom/client";
import { useStore } from "zustand";
import { HintTooltip } from "../../src/shared/ui/controls/HintTooltip.tsx";
import { IconButton } from "../../src/shared/ui/IconButton.tsx";
import { NavigationRow } from "../../src/shared/ui/NavigationRow.tsx";
import {
  ActionButton,
  Listbox,
  StatusDot,
} from "../../src/shared/ui/controls.tsx";
import { settingsTextareaClass } from "../../src/shared/ui/inputStyles.ts";
import {
  CheckIcon,
  ChevronDownIcon,
  ChevronRightIcon,
  PanelRightCloseIcon,
  PanelRightOpenIcon,
} from "../../src/shared/ui/icons.tsx";
import "./prototype.css";
import { createPrototype, seedDemo } from "./app.tsx";
import { AppContext } from "./context.ts";
import {
  allCases,
  createUi,
  groups,
  observe,
  type Case,
  type Probe,
} from "./cases.ts";
import type { Behavior } from "./model.ts";

const { app, workbench } = createPrototype();
seedDemo(app);
const ui = createUi();

interface Verdict {
  readonly result?: "pass" | "issue";
  readonly note?: string;
}
type Verdicts = Readonly<Record<string, Verdict>>;
const storageKey = "supervisor-iteration-1-verdicts";
function readVerdicts(): Verdicts {
  try {
    return JSON.parse(localStorage.getItem(storageKey) ?? "{}") as Verdicts;
  } catch {
    return {};
  }
}

const behaviorOptions: readonly { value: Behavior; label: string }[] = [
  { value: "normal", label: "正常完成" },
  { value: "hold", label: "一直运行" },
  { value: "permission", label: "请求授权" },
  { value: "fail", label: "执行出错" },
  { value: "unsent", label: "内容发不出去" },
  { value: "silent", label: "不汇报就停下" },
];

function CasePanel() {
  const [isOpen, setOpen] = useState(window.innerWidth >= 1100);
  const [activeId, setActiveId] = useState<string | null>(null);
  const [verdicts, setVerdicts] = useState(readVerdicts);
  const [met, setMet] = useState<readonly boolean[]>([]);
  const [playing, setPlaying] = useState(false);
  const [message, setMessage] = useState("");
  const probe = useRef<Probe>({ app, seen: new Set() });
  const behavior = useStore(app.model.store, (state) => state.behavior);
  const running = useStore(app.model.store, (state) =>
    state.items.find((item) => item.status === "running"),
  );
  const active = allCases.find((item) => item.id === activeId);

  useEffect(() => {
    document.documentElement.style.setProperty(
      "--case-panel",
      isOpen ? "320px" : "0px",
    );
  }, [isOpen]);

  useEffect(() => {
    if (!active) return;
    const check = () => {
      const { navigation } = workbench;
      observe(probe.current, navigation.getState().sidebarId);
      const now = active.expects.map(({ ok }) => ok(probe.current));
      setMet((before) =>
        now.every((value, index) => value === before[index]) ? before : now,
      );
    };
    check();
    const timer = setInterval(check, 150);
    const stop = app.model.store.subscribe(check);
    return () => {
      clearInterval(timer);
      stop();
    };
  }, [active]);

  const switchAgent = useCallback(() => {
    void app.assistant.reset();
    probe.current.seen.add("agent-switched");
    app.notify("已切换到 CodeAgent");
  }, []);
  useEffect(() => {
    window.addEventListener("prototype-switch-agent", switchAgent);
    return () =>
      window.removeEventListener("prototype-switch-agent", switchAgent);
  }, [switchAgent]);

  const prepare = (item: Case) => {
    probe.current = { app, seen: new Set() };
    setMet([]);
    setMessage("");
    setActiveId(item.id);
    item.setup(app);
  };
  const play = async (item: Case) => {
    prepare(item);
    setPlaying(true);
    try {
      await ui.pause(500);
      await item.play(ui, app);
    } catch (error) {
      setMessage(error instanceof Error ? error.message : String(error));
    } finally {
      setPlaying(false);
    }
  };
  const judge = (id: string, patch: Verdict) => {
    const next = { ...verdicts, [id]: { ...verdicts[id], ...patch } };
    setVerdicts(next);
    try {
      localStorage.setItem(storageKey, JSON.stringify(next));
    } catch {
      // 存不下时只影响刷新后的记录。
    }
  };
  const copy = async () => {
    const text = allCases
      .map(({ id, title }) => {
        const verdict = verdicts[id];
        const result =
          verdict?.result === "pass"
            ? "通过"
            : verdict?.result === "issue"
              ? "有问题"
              : "未看";
        return `- ${id} ${title}：${result}${verdict?.note ? `。${verdict.note}` : ""}`;
      })
      .join("\n");
    try {
      await navigator.clipboard.writeText(text);
      setMessage("已复制");
    } catch {
      setMessage("浏览器不允许复制");
    }
  };

  if (!isOpen)
    return (
      <div className="case-tab">
        <ActionButton
          tone="primary"
          size="compact"
          leadingIcon={<PanelRightOpenIcon className="ui-icon-14" />}
          onClick={() => setOpen(true)}
        >
          验收
        </ActionButton>
      </div>
    );
  const reviewed = allCases.filter(({ id }) => verdicts[id]?.result).length;
  return (
    <aside
      aria-label="验收用例"
      className="case-panel flex flex-col border-l border-line-strong bg-surface text-ink"
    >
      <header className="flex h-12 shrink-0 items-center gap-2 border-b border-line px-3">
        <h2 className="text-ui-base font-semibold">验收用例</h2>
        <span className="text-ui-sm text-ink-mute tabular-nums">
          {reviewed}/{allCases.length}
        </span>
        <div className="ml-auto flex items-center gap-1">
          <ActionButton tone="ghost" size="compact" onClick={() => void copy()}>
            复制结果
          </ActionButton>
          <IconButton
            iconSize="compact"
            aria-label="收起验收面板"
            data-hint="收起"
            onClick={() => setOpen(false)}
          >
            <PanelRightCloseIcon className="ui-icon-14" />
          </IconButton>
        </div>
      </header>
      {message && (
        <p
          role="status"
          className="shrink-0 px-3 pt-2 text-ui-sm text-ink-mute"
        >
          {message}
        </p>
      )}
      <div className="min-h-0 flex-1 overflow-y-auto px-2 py-2">
        {groups.map((group) => (
          <section key={group.title} aria-label={group.title} className="mb-3">
            <h3 className="px-2 py-1 text-ui-sm font-medium text-ink-mute">
              {group.title}
            </h3>
            {group.cases.map((item) => {
              const isActive = item.id === activeId;
              const verdict = verdicts[item.id];
              return (
                <div key={item.id} data-case={item.id}>
                  <NavigationRow
                    aria-expanded={isActive}
                    aria-current={isActive || undefined}
                    disabled={playing}
                    onClick={() =>
                      isActive ? setActiveId(null) : prepare(item)
                    }
                  >
                    <span className="w-6 shrink-0 text-ui-caption text-ink-mute tabular-nums">
                      {item.id}
                    </span>
                    <span className="min-w-0 flex-1 truncate">
                      {item.title}
                    </span>
                    {verdict?.result === "pass" && (
                      <CheckIcon
                        aria-label="通过"
                        className="ui-icon-14 shrink-0 text-ok-ink"
                      />
                    )}
                    {verdict?.result === "issue" && (
                      <StatusDot tone="danger" label="有问题" />
                    )}
                    {isActive ? (
                      <ChevronDownIcon className="ui-icon-14 shrink-0 text-ink-mute" />
                    ) : (
                      <ChevronRightIcon className="ui-icon-14 shrink-0 text-ink-mute" />
                    )}
                  </NavigationRow>
                  {isActive && (
                    <div className="mx-2 mt-1 mb-3 flex flex-col gap-3 border-l border-line pl-3 text-ui-sm">
                      <div>
                        <div className="mb-1 text-ink-mute">操作</div>
                        <ol className="flex list-decimal flex-col gap-1 pl-4">
                          {item.steps.map((step) => (
                            <li key={step}>{step}</li>
                          ))}
                        </ol>
                      </div>
                      <div>
                        <div className="mb-1 text-ink-mute">预期</div>
                        <ul className="flex flex-col gap-1">
                          {item.expects.map((expect, index) => (
                            <li
                              key={expect.text}
                              data-met={met[index] === true}
                              className={`flex gap-1.5 ${met[index] ? "text-ok-ink" : "text-ink"}`}
                            >
                              <span className="mt-0.5 flex ui-icon-14 shrink-0 items-center justify-center">
                                {met[index] ? (
                                  <CheckIcon className="ui-icon-14" />
                                ) : (
                                  <StatusDot />
                                )}
                              </span>
                              {expect.text}
                            </li>
                          ))}
                        </ul>
                      </div>
                      <div className="flex gap-2">
                        <ActionButton
                          tone="secondary"
                          size="compact"
                          disabled={playing}
                          onClick={() => prepare(item)}
                        >
                          重来
                        </ActionButton>
                        <ActionButton
                          tone="secondary"
                          size="compact"
                          disabled={playing}
                          onClick={() => void play(item)}
                        >
                          {playing ? "演示中…" : "演示一遍"}
                        </ActionButton>
                      </div>
                      <div className="flex flex-col gap-2 border-t border-line pt-3">
                        <div className="flex gap-2">
                          <ActionButton
                            tone={
                              verdict?.result === "pass"
                                ? "primary"
                                : "secondary"
                            }
                            size="compact"
                            aria-pressed={verdict?.result === "pass"}
                            onClick={() => judge(item.id, { result: "pass" })}
                          >
                            通过
                          </ActionButton>
                          <ActionButton
                            tone={
                              verdict?.result === "issue"
                                ? "primary"
                                : "secondary"
                            }
                            size="compact"
                            aria-pressed={verdict?.result === "issue"}
                            onClick={() => judge(item.id, { result: "issue" })}
                          >
                            有问题
                          </ActionButton>
                        </div>
                        <textarea
                          aria-label={`${item.id} 的意见`}
                          rows={2}
                          placeholder="意见"
                          value={verdict?.note ?? ""}
                          onChange={(event) =>
                            judge(item.id, { note: event.currentTarget.value })
                          }
                          className={settingsTextareaClass}
                        />
                      </div>
                    </div>
                  )}
                </div>
              );
            })}
          </section>
        ))}
      </div>
      <footer className="flex shrink-0 flex-col gap-2 border-t border-line px-3 py-3 text-ui-sm">
        <div className="flex items-center gap-2">
          <span className="text-ink-mute">下次派发的会话</span>
          <div className="ml-auto">
            <Listbox
              label="下次派发的会话"
              value={behavior}
              options={behaviorOptions}
              onChange={(value) =>
                app.model.store.setState({ behavior: value as Behavior })
              }
            />
          </div>
        </div>
        <div className="flex flex-wrap items-center gap-1.5">
          <span className="text-ink-mute">运行中的会话</span>
          <ActionButton
            tone="secondary"
            size="compact"
            className="ml-auto"
            disabled={!running}
            onClick={() => app.model.sim.finish(running!.id)}
          >
            做完
          </ActionButton>
          <ActionButton
            tone="secondary"
            size="compact"
            disabled={!running}
            onClick={() => app.model.sim.needPermission(running!.id)}
          >
            要授权
          </ActionButton>
          <ActionButton
            tone="secondary"
            size="compact"
            disabled={!running}
            onClick={() => app.model.sim.fail(running!.id)}
          >
            出错
          </ActionButton>
        </div>
        <div className="flex flex-wrap gap-1.5">
          <ActionButton
            tone="secondary"
            size="compact"
            onClick={() => app.restart()}
          >
            重启应用
          </ActionButton>
          <ActionButton tone="secondary" size="compact" onClick={switchAgent}>
            换 Agent
          </ActionButton>
          <ActionButton
            tone="secondary"
            size="compact"
            onClick={() =>
              app.model.store.setState(({ readonly }) => ({
                readonly: !readonly,
                error: "",
              }))
            }
          >
            损坏记录
          </ActionButton>
          <ActionButton
            tone="secondary"
            size="compact"
            onClick={() => app.toggleTheme()}
          >
            明暗
          </ActionButton>
          <ActionButton
            tone="secondary"
            size="compact"
            onClick={() => {
              setActiveId(null);
              seedDemo(app);
              app.openSupervisor();
            }}
          >
            自由体验
          </ActionButton>
        </div>
      </footer>
    </aside>
  );
}

const { Window } = workbench;
createRoot(document.getElementById("root")!).render(
  <AppContext.Provider value={app}>
    <Window />
    <HintTooltip />
  </AppContext.Provider>,
);
createRoot(document.getElementById("cases")!).render(<CasePanel />);
