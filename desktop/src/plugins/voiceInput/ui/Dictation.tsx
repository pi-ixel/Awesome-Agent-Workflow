import { createPortal } from "react-dom";
import "./dictation.css";
import {
  useEffectEvent,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
} from "react";
import type {
  VoiceHost,
  VoiceEvent,
} from "../../../contracts/voiceInput/types.ts";
import type { Field } from "../../../contracts/composer/action.ts";
import { IconButton } from "../../../shared/ui/IconButton.tsx";
import { ActionButton, Spinner } from "../../../shared/ui/controls.tsx";
import { ContextMenu } from "../../../shared/ui/ContextMenu.tsx";
import {
  MicIcon,
  RefreshIcon,
  XIcon,
  SettingsIcon,
} from "../../../shared/ui/icons.tsx";
import { usePrefs, aliases, conflict, changeDevice } from "./preferences.ts";
function failureCode(error: unknown) {
  return error instanceof Error ? error.message : String(error);
}

function serviceMessage(code: string) {
  const [kind, stage, number] = code.split(":");
  const detail =
    number && /^\d{1,10}$/.test(number)
      ? `（${stage?.endsWith("_exit") ? "退出码" : "系统错误"} ${number}）`
      : "";
  switch (kind) {
    case "resource":
      return "语音组件缺失，请重新安装应用" + detail;
    case "denied":
      return "系统拒绝启动语音服务，请检查权限" + detail;
    case "occupied":
      return "其他窗口正在听写";
    case "communication":
      return "语音服务通信异常，请右键话筒重启语音服务" + detail;
    case "process":
    case "crash":
      return "语音服务运行失败，请右键话筒重启语音服务" + detail;
    case "unsupported":
      return "当前版本不包含语音输入";
    default:
      return "语音暂不可用，原因已记入诊断日志";
  }
}

type Session = {
  task: string;
  draft: string;
  rev: number;
  segment: number;
  saved: string;
  previous?: string;
  prefix: string;
  suffix: string;
  final: string;
  temp: string;
  ending: boolean;
  start: number;
  end: number;
  original: string;
  card: HTMLElement | null;
  detached?: boolean;
  retried?: boolean;
  started?: boolean;
  ready?: boolean;
  options?: Record<string, unknown>;
  background?: Field["background"];
};
export function Dictation({
  host,
  field,
  settings,
}: {
  host: VoiceHost;
  field: Field;
  settings?: () => void;
}) {
  const prefs = usePrefs();
  const session = useRef<Session | null>(null);
  const latest = useRef(field);
  latest.current = field;
  const [phase, setPhase] = useState("");
  const [message, setMessage] = useState("");
  const [menu, setMenu] = useState<{
    devices: Awaited<ReturnType<VoiceHost["devices"]>>;
    status: string;
    trigger: HTMLButtonElement;
    rect: DOMRect;
  } | null>(null);
  const fog = useRef<HTMLDivElement>(null);
  const bars = useRef<HTMLSpanElement>(null);
  const level = useRef(0);
  // Interpolate on the compositor between native samples, without a React frame loop.
  function meter(peak: number) {
    if (document.hidden || !Number.isFinite(peak)) return;
    const target = Math.min(1, Math.pow(Math.max(0, peak) * 1.7, 0.78));
    const old = level.current;
    const next =
      target < 0.01 && old < 0.015
        ? 0
        : old + (target - old) * (target > old ? 0.85 : 0.55);
    if (next === old) return;
    level.current = next;
    fog.current?.style.setProperty("--voice-power", String(next));
    if (bars.current)
      bars.current.style.transform = "scaleY(" + (1 + next * 1.65) + ")";
  }
  const enterHeld = useRef(false);
  const [permission, setPermission] = useState(false);
  function present(s: Session) {
    if (s.detached) return;
    latest.current.preview?.(
      s.final || s.temp
        ? { before: s.prefix + s.final, temporary: s.temp, after: s.suffix }
        : null,
    );
  }
  function unchanged(s: Session) {
    const f = latest.current;
    return f.draft === s.draft && (f.text === s.saved || f.text === s.previous);
  }
  // Only tolerate a previous value while React is batching the segment updates.
  useLayoutEffect(() => {
    const active = session.current;
    if (active && field.text === active.saved) active.previous = undefined;
  }, [field.text]);
  const pointer = useRef<number | null>(null);
  const down = useRef<number | null>(null);
  const [slow, setSlow] = useState(false);
  useEffect(() => {
    if (phase !== "ending") return;
    const timer = setTimeout(() => setSlow(true), 1000);
    return () => clearTimeout(timer);
  }, [phase]);
  function write(s: Session, text: string) {
    const f = latest.current;
    if (!unchanged(s) || !text) return;
    f.commit(s.prefix + text + s.suffix, s.prefix.length + text.length);
  }
  async function restartService() {
    setPermission(false);
    setMessage("正在重启语音服务…");
    try {
      await host.control("restart", "");
      const devices = await host.devices();
      if (!session.current)
        setMessage(
          devices.length
            ? "语音服务已重启，麦克风列表已刷新"
            : "语音服务已重启，未找到麦克风",
        );
    } catch (error) {
      if (!session.current) setMessage(serviceMessage(failureCode(error)));
    }
  }

  function receive(event: VoiceEvent) {
    const s = session.current;
    if (!s || event.task !== s.task || event.draft !== s.draft) return;
    if (
      event.kind === "error" &&
      /^(crash|process|communication)(:|$)/.test(event.code) &&
      !s.detached &&
      !s.retried &&
      !s.ending &&
      !document.hidden
    ) {
      s.retried = true;
      s.rev = 0;
      s.segment = 0;
      s.ready = false;
      level.current = 0;
      s.temp = "";
      s.task = crypto.randomUUID();
      const task = s.task;
      present(s);
      setMessage(
        s.started ? "识别曾中断，部分文字可能丢失" : "正在重试语音服务…",
      );
      setPhase("starting");
      void host.start({ ...s.options, task }, receive).catch((error) =>
        receive({
          task,
          draft: s.draft,
          kind: "error",
          code: failureCode(error),
        } as VoiceEvent),
      );
      return;
    }
    if (event.kind === "done" || event.kind === "error") {
      session.current = null;
      down.current = null;
      pointer.current = null;
      if (s.detached) {
        if (s.final) s.background?.(s.prefix + s.final + s.suffix, s.saved);
        return;
      }
      latest.current.preview?.(null);
      latest.current.lock(false);
      write(s, s.final);
      if (!s.final && unchanged(s))
        latest.current.input?.setSelectionRange(s.start, s.end);
      setPermission(event.kind === "error" && event.code === "permission");
      setPhase("");
      if (event.kind === "error")
        setMessage(
          (
            {
              device: "麦克风无法启动，请检查设备",
              overload: "音频处理超时，已保留定稿",
              locked: "屏幕已锁定，听写已停止",
              busy: "麦克风被占用，请关闭其他录音应用后重试",
              permission: "请允许麦克风访问",
              noDevice: "找不到麦克风，请连接设备或右键选择其他麦克风",
              disconnected: "麦克风已断开，请重新连接后继续听写",
              occupied: "其他窗口正在听写",
              crash: s.started
                ? "识别中断，末段可能丢失"
                : serviceMessage(event.code),
            } as Record<string, string>
          )[event.code] ?? serviceMessage(event.code),
        );
      return;
    }
    if (s.detached && event.kind !== "final") return;
    if (event.kind === "recording" && !s.ending) {
      if (!s.started && s.retried) setMessage("");
      s.started = true;
      if (!s.original && !s.final)
        latest.current.preview?.({
          before: "",
          temporary: "正在准备语音识别，可以开始说话…",
          after: "",
        });
      setPhase("recording");
    }
    if (event.kind === "level" && !s.ending && s.started) {
      if (!s.final && !s.temp && !s.original && !s.ready)
        latest.current.preview?.({
          before: "",
          temporary: "正在听写…",
          after: "",
        });
      s.ready = true;
      meter(event.level);
      return;
    }
    if (event.rev <= s.rev) return;
    if (event.kind === "preview" || event.kind === "final") {
      if (event.segment !== undefined && event.segment !== s.segment) return;
      s.rev = event.rev;
      if (event.kind === "final") {
        s.segment++;
        s.final += event.text;
        s.temp = "";
        if (
          !s.detached &&
          event.text &&
          latest.current.checkpoint &&
          unchanged(s)
        ) {
          s.previous = latest.current.text;
          s.saved = s.prefix + s.final + s.suffix;
          latest.current.checkpoint(s.saved);
        }
      } else s.temp = event.text;
      present(s);
    }
  }
  function start() {
    const f = latest.current,
      el = f.input;
    if (
      !el ||
      el.closest("[hidden],[inert]") ||
      session.current ||
      f.disabled ||
      !prefs.enabled
    )
      return;
    const task = crypto.randomUUID(),
      draft = f.draft;
    session.current = {
      task,
      draft,
      rev: 0,
      segment: 0,
      saved: f.text,
      prefix: f.text.slice(0, el.selectionStart),
      suffix: f.text.slice(el.selectionEnd),
      final: "",
      temp: "",
      original: f.text,
      background: f.background,
      start: el.selectionStart,
      end: el.selectionEnd,
      ending: false,
      card: el.closest<HTMLElement>(".composer-card, .composer-compact"),
    };
    f.lock(true);
    setMessage("");
    enterHeld.current = false;
    setPermission(false);
    setSlow(false);
    setPhase("starting");
    level.current = 0;
    setMenu(null);
    const rules = [
      ...prefs.rules.filter((r) => r.project && r.project === f.project),
      ...prefs.rules.filter((r) => !r.project),
    ];
    session.current.options = {
      task,
      draft,
      device: prefs.device < 0 ? null : prefs.device,
      noise: prefs.noise,
      gate: Math.min(
        0.02,
        Math.pow(
          10,
          ((prefs.calibration[String(prefs.device) + ":" + prefs.noise] ??
            -66) +
            6) /
            20,
        ),
      ),
      correct: prefs.correct,
      idle: prefs.idle,
      silence: prefs.silence,
      rules: rules.flatMap((rule) =>
        aliases(rule.from).map((from) => ({ ...rule, from })),
      ),
    };
    void host
      .start(session.current.options, receive)
      .catch((e) =>
        receive({
          task,
          draft,
          kind: "error",
          code: failureCode(e),
        } as VoiceEvent),
      );
  }
  function end(cancel = false) {
    const s = session.current;
    if (!s || (s.ending && !cancel)) return;
    s.ending = true;
    if (cancel) {
      down.current = null;
      pointer.current = null;
      session.current = null;
      setPhase("");
      latest.current.preview?.(null);
      latest.current.lock(false);
      if (unchanged(s)) {
        if (s.saved !== s.original) latest.current.checkpoint?.(s.original);
        const input = latest.current.input;
        requestAnimationFrame(() => {
          if (input?.isConnected && input.value === s.original) {
            input.focus();
            input.setSelectionRange(s.start, s.end);
          }
        });
      }
    } else {
      if (!s.temp && !s.final) latest.current.preview?.(null);
      setPhase("ending");
    }
    void host.control(cancel ? "cancel" : "stop", s.task).catch(() =>
      receive({
        ...s,
        kind: "error",
        code: "crash",
      } as unknown as VoiceEvent),
    );
  }
  function press() {
    if (session.current) {
      end();
      return;
    }
    down.current = performance.now();
    start();
  }
  function release() {
    if (
      down.current !== null &&
      (prefs.mode === "hold" ||
        (prefs.mode === "auto" && performance.now() - down.current >= 300))
    )
      end();
    down.current = null;
  }
  useLayoutEffect(
    () => () => {
      const s = session.current;
      if (s) {
        s.detached = true;
        latest.current.preview?.(null);
        if (!s.ending) {
          s.ending = true;
          void host.control("stop", s.task).catch(() => {
            if (session.current === s) {
              session.current = null;
              if (s.final)
                s.background?.(s.prefix + s.final + s.suffix, s.saved);
            }
          });
        }
        latest.current.lock(false);
      }
    },
    [field.draft, host],
  );
  // A workspace can be kept mounted but hidden on tab changes.
  useEffect(() => {
    const input = field.input;
    if (!phase || !input) return;
    const observer = new MutationObserver(() => {
      if (input.parentElement?.closest("[hidden]")) onEnd();
    });
    for (let el = input.parentElement; el; el = el.parentElement)
      observer.observe(el, { attributes: true, attributeFilter: ["hidden"] });
    return () => observer.disconnect();
  }, [phase, field.input]);
  const onPress = useEffectEvent(press);
  const onRelease = useEffectEvent(release);
  const onEnd = useEffectEvent(end);
  const deactivate = useEffectEvent(() => {
    if (session.current) {
      write(session.current, session.current.final);
      const current = session.current;
      session.current = null;
      latest.current.lock(false);
      latest.current.preview?.(null);
      setPhase("");
      void host.control("cancel", current.task).catch(() => {});
    }
  });
  useEffect(() => {
    if (!prefs.enabled) {
      queueMicrotask(() => deactivate());
      return;
    }
    function key(e: KeyboardEvent) {
      if (
        e.isComposing ||
        e.defaultPrevented ||
        e.metaKey ||
        document.hidden ||
        (e.target instanceof Element &&
          e.target.closest("[data-voice-shortcut]"))
      )
        return;
      if (
        (session.current || e.ctrlKey || e.altKey) &&
        document.querySelector('[role="dialog"],[role="menu"],dialog[open]')
      )
        return;
      if (
        e.target instanceof Element &&
        e.target !== latest.current.input &&
        e.target.closest(
          "input,textarea,select,[contenteditable=true],[role=dialog],[role=menu]",
        )
      )
        return;
      if (latest.current.input?.parentElement?.closest("[hidden],[inert]"))
        return;
      if (enterHeld.current && e.key === "Enter" && e.repeat) {
        e.preventDefault();
        e.stopImmediatePropagation();
        return;
      }
      if (session.current && (e.key === "Escape" || e.key === "Enter")) {
        e.preventDefault();
        e.stopImmediatePropagation();
        if (e.key === "Enter") enterHeld.current = true;
        if (!e.repeat) onEnd(e.key === "Escape");
        return;
      }
      if (
        !prefs.shortcut ||
        conflict(prefs.shortcut) ||
        [
          e.ctrlKey && "Ctrl",
          e.altKey && "Alt",
          e.shiftKey && "Shift",
          e.key.toUpperCase(),
        ]
          .filter(Boolean)
          .join("+") !== prefs.shortcut
      )
        return;
      e.preventDefault();
      e.stopImmediatePropagation();
      if (!e.repeat && down.current === null) onPress();
    }
    function up(e: KeyboardEvent) {
      if (e.key === "Enter") enterHeld.current = false;
      if (pointer.current !== null || down.current === null) return;
      const released =
        e.key === "Control"
          ? "Ctrl"
          : e.key.length === 1
            ? e.key.toUpperCase()
            : e.key;
      if (prefs.shortcut.split(/\+(?=.)/).includes(released)) onRelease();
    }
    function pointerUp(e: PointerEvent) {
      if (pointer.current !== e.pointerId) return;
      pointer.current = null;
      onRelease();
    }
    function pointerCancel(e: PointerEvent) {
      if (pointer.current !== e.pointerId) return;
      pointer.current = null;
      down.current = null;
      onEnd();
    }
    function lost(e: PointerEvent) {
      if (e.buttons !== 0) pointerCancel(e);
    }
    function hidden() {
      if (document.hidden) onEnd();
    }
    function blur() {
      enterHeld.current = false;
      pointer.current = null;
      if (down.current !== null && prefs.mode !== "toggle") onEnd();
      down.current = null;
    }
    window.addEventListener("lostpointercapture", lost, true);
    window.addEventListener("pointerup", pointerUp, true);
    window.addEventListener("pointercancel", pointerCancel, true);
    window.addEventListener("keydown", key, true);
    window.addEventListener("keyup", up, true);
    window.addEventListener("blur", blur);
    document.addEventListener("visibilitychange", hidden);
    return () => {
      window.removeEventListener("lostpointercapture", lost, true);
      window.removeEventListener("pointerup", pointerUp, true);
      window.removeEventListener("pointercancel", pointerCancel, true);
      window.removeEventListener("keydown", key, true);
      window.removeEventListener("keyup", up, true);
      window.removeEventListener("blur", blur);
      document.removeEventListener("visibilitychange", hidden);
    };
  }, [prefs, field.draft]);
  if (!prefs.enabled) return null;
  const s = session.current;
  if (s) {
    const active = phase === "recording";
    const hint = active
      ? "确认听写（Enter" +
        (prefs.shortcut ? " 或 " + prefs.shortcut : "") +
        "），右键或 Esc 取消"
      : phase === "starting"
        ? "正在准备麦克风… 点击结束"
        : "正在整理最后一段…";
    return (
      <>
        {active &&
          s.card &&
          createPortal(
            <div aria-hidden="true" ref={fog} className="voice-fog">
              <span />
            </div>,
            s.card,
          )}
        {message && (
          <span className="truncate text-ui-sm" role="status">
            {message}
          </span>
        )}
        <span className="sr-only" role="status">
          {phase === "starting"
            ? "正在准备麦克风…"
            : active
              ? "正在听写"
              : slow
                ? "正在整理最后一段…"
                : ""}
        </span>
        <IconButton
          aria-label={phase === "starting" ? "结束准备" : "确认听写"}
          data-hint={hint}
          disabled={s.ending}
          className="voice-record flex shrink-0 items-center justify-center rounded-pill"
          onClick={() => end()}
          onContextMenu={(event) => {
            event.preventDefault();
            if (!s.ending) end(true);
          }}
        >
          {active ? (
            <span ref={bars} className="voice-bars" aria-hidden="true">
              <i />
              <i />
              <i />
              <i />
              <i />
            </span>
          ) : (
            <Spinner />
          )}
        </IconButton>
      </>
    );
  }
  return (
    <>
      {message && (
        <div className="flex min-w-0 items-center gap-2 text-ui-sm">
          <span className="truncate" role="status">
            {message}
          </span>
          {permission && (
            <ActionButton
              size="compact"
              tone="ghost"
              type="button"
              className="shrink-0 text-ink"
              onClick={() =>
                void host
                  .control("permission", "")
                  .catch(() => setMessage("请在系统设置中允许麦克风访问"))
              }
            >
              打开系统设置
            </ActionButton>
          )}
          <IconButton
            type="button"
            aria-label="关闭提示"
            onClick={() => setMessage("")}
          >
            <XIcon className="ui-icon-16" />
          </IconButton>
        </div>
      )}
      {menu && (
        <ContextMenu
          label="语音输入"
          trigger={menu.trigger}
          placement={{
            x: menu.rect.right,
            y: menu.rect.top - 6,
            side: "top",
            align: "end",
          }}
          variant="selection"
          closing={false}
          onDismiss={() => setMenu(null)}
          entries={[
            ...[{ id: -1, name: "跟随系统" }, ...menu.devices].map((d) => ({
              id: String(d.id),
              label: d.name,
              isLabelSingleLine: true,
              radio: true,
              selected: prefs.device === d.id,
              onSelect: () => void changeDevice(host, d.id, setMessage),
            })),
            ...(menu.status
              ? [
                  {
                    id: "status",
                    label: menu.status,
                    disabled: true,
                    onSelect: () => {},
                  },
                ]
              : []),
            { type: "separator" },
            {
              id: "restart",
              label: "重启语音服务",
              icon: <RefreshIcon />,
              onSelect: () => void restartService(),
            },
            {
              id: "settings",
              label: "语音输入设置",
              icon: <SettingsIcon />,
              onSelect: () => settings?.(),
            },
          ]}
        />
      )}
      <IconButton
        type="button"
        aria-label="语音输入"
        data-hint={
          prefs.shortcut ? `语音输入（${prefs.shortcut}）` : "语音输入"
        }
        disabled={field.disabled}
        className="flex shrink-0 items-center justify-center rounded-pill text-ink transition-colors enabled:hover:bg-hover"
        onContextMenu={(e) => {
          e.preventDefault();
          const trigger = e.currentTarget;
          const pending = {
            trigger,
            rect: trigger.getBoundingClientRect(),
            devices: [],
            status: "正在获取麦克风…",
          };
          setMenu(pending);
          void host.devices().then(
            (devices) =>
              setMenu((current) =>
                current === pending
                  ? {
                      ...pending,
                      devices,
                      status: devices.length ? "" : "未找到麦克风",
                    }
                  : current,
              ),
            (error) =>
              setMenu((current) =>
                current === pending
                  ? {
                      ...pending,
                      status:
                        "无法获取麦克风列表" +
                        (failureCode(error).startsWith("resource")
                          ? "，语音组件缺失"
                          : ""),
                    }
                  : current,
              ),
          );
        }}
        onPointerDown={(e) => {
          if (e.button !== 0 || down.current !== null) return;
          pointer.current = e.pointerId;
          e.currentTarget
            .closest("[data-composer-core]")
            ?.setPointerCapture?.(e.pointerId);
          press();
        }}
        onClick={(e) => {
          if (e.detail === 0) start();
        }}
      >
        <MicIcon className="ui-icon-16" />
      </IconButton>
    </>
  );
}
