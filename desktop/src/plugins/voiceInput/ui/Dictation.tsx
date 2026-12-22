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
  CheckIcon,
  XIcon,
  SettingsIcon,
} from "../../../shared/ui/icons.tsx";
import { usePrefs, aliases, conflict, changeDevice } from "./preferences.ts";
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
  since: number;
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
  const [undo, setUndo] = useState<Session | null>(null);
  const [menu, setMenu] = useState<{
    devices: Awaited<ReturnType<VoiceHost["devices"]>>;
    trigger: HTMLButtonElement;
    rect: DOMRect;
  } | null>(null);
  const [levels, setLevels] = useState<number[]>([]);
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
  const pointer = useRef(false);
  const down = useRef<number | null>(null);
  const [slow, setSlow] = useState(false);
  const [, tick] = useState(0);
  useEffect(() => {
    // Volume events normally drive the clock. Cold model loading may delay them.
    if (phase !== "recording" || levels.length > 0) return;
    const timer = setInterval(() => tick((n) => n + 1), 1000);
    return () => clearInterval(timer);
  }, [phase, levels.length]);
  useEffect(() => {
    if (!undo) return;
    const timer = setTimeout(() => setUndo(null), 10000);
    return () => clearTimeout(timer);
  }, [undo]);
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
  function receive(event: VoiceEvent) {
    const s = session.current;
    if (!s || event.task !== s.task || event.draft !== s.draft) return;
    if (
      event.kind === "error" &&
      event.code === "crash" &&
      s.started &&
      !s.retried &&
      !s.ending &&
      !document.hidden
    ) {
      s.retried = true;
      s.rev = 0;
      s.segment = 0;
      s.ready = false;
      setLevels([]);
      s.temp = "";
      s.task = crypto.randomUUID();
      const task = s.task;
      present(s);
      setMessage("识别曾中断，部分文字可能丢失");
      setPhase("starting");
      void host.start({ ...s.options, task }, receive).catch(() =>
        receive({
          task,
          draft: s.draft,
          kind: "error",
          code: "crash",
        } as VoiceEvent),
      );
      return;
    }
    if (event.kind === "done" || event.kind === "error") {
      session.current = null;
      down.current = null;
      pointer.current = false;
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
              crash: "识别中断，末段可能丢失",
            } as Record<string, string>
          )[event.code] ?? "语音不可用，请修复完整离线版",
        );
      return;
    }
    if (s.detached && event.kind !== "final") return;
    if (event.kind === "recording" && !s.ending) {
      s.started = true;
      if (!s.retried) s.since = Date.now();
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
      setLevels((a) => [...a.slice(-19), event.level]);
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
      since: Date.now(),
    };
    f.lock(true);
    setUndo(null);
    setMessage("");
    enterHeld.current = false;
    setPermission(false);
    setSlow(false);
    setPhase("starting");
    setLevels([]);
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
        receive({ task, draft, kind: "error", code: String(e) } as VoiceEvent),
      );
  }
  function end(cancel = false) {
    const s = session.current;
    if (!s || (s.ending && !cancel)) return;
    s.ending = true;
    if (cancel) {
      down.current = null;
      pointer.current = false;
      session.current = null;
      setPhase("");
      latest.current.preview?.(null);
      latest.current.lock(false);
      if (unchanged(s)) {
        if (s.saved !== s.original) latest.current.checkpoint?.(s.original);
        s.saved = s.original;
        s.previous = undefined;
        if (s.final || s.temp) setUndo(s);
        const input = latest.current.input;
        requestAnimationFrame(() => {
          if (input?.isConnected && input.value === s.original) {
            input.focus();
            input.setSelectionRange(s.start, s.end);
          }
        });
      } else if (s.final || s.temp) setUndo(s);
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
    setUndo(null);
  });
  useEffect(() => {
    if (!prefs.enabled) {
      queueMicrotask(() => deactivate());
      return;
    }
    function key(e: KeyboardEvent) {
      if (e.isComposing || e.defaultPrevented || e.metaKey || document.hidden)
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
      if (pointer.current) return;
      if (
        ["Control", "Shift", "Alt", prefs.shortcut.split("+").at(-1)].includes(
          e.key.length === 1 ? e.key.toUpperCase() : e.key,
        )
      )
        onRelease();
    }
    function pointerUp() {
      if (pointer.current) {
        pointer.current = false;
        onRelease();
      }
    }
    function pointerCancel() {
      if (pointer.current) {
        pointer.current = false;
        down.current = null;
        onEnd();
      }
    }
    function lost(e: PointerEvent) {
      if (pointer.current && e.buttons !== 0) pointerCancel();
    }
    function hidden() {
      if (document.hidden) onEnd();
    }
    function blur() {
      if (down.current !== null && prefs.mode !== "toggle") {
        down.current = null;
        onEnd();
      }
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
  const time = Math.floor((Date.now() - (s?.since ?? Date.now())) / 1000);
  if (s) {
    const pad = (n: number) => String(n).padStart(2, "0");
    const clock =
      (time >= 3600 ? Math.floor(time / 3600) + ":" : "") +
      pad(Math.floor(time / 60) % 60) +
      ":" +
      pad(time % 60);
    return (
      <div className="flex min-w-0 items-center gap-2 text-ui-sm text-ink-mute">
        {phase === "recording" &&
          s.original &&
          !s.ready &&
          !s.final &&
          !s.temp && (
            <span className="truncate" role="status">
              可以开始说话…
            </span>
          )}
        {message && (
          <span role="status" className="truncate">
            {message}
          </span>
        )}
        {phase !== "starting" && (
          <IconButton
            type="button"
            aria-label="取消听写"
            data-hint="取消听写（Esc）"
            className="flex shrink-0 items-center justify-center rounded-control hover:bg-hover"
            onClick={() => end(true)}
          >
            <XIcon className="ui-icon-16" />
          </IconButton>
        )}
        {phase === "starting" ? (
          <span role="status" className="flex items-center gap-2">
            <Spinner />
            正在准备麦克风…
          </span>
        ) : phase === "ending" ? (
          slow && <span role="status">正在整理最后一段…</span>
        ) : (
          <>
            <span
              aria-hidden="true"
              className="flex h-6 min-w-0 items-center gap-px overflow-hidden"
            >
              {Array.from({ length: 20 }, (_, i) => (
                <i
                  key={i}
                  className="w-0.5 shrink-0 rounded-pill bg-conversation-send"
                  style={{
                    height: Math.max(2, Math.min(20, (levels[i] ?? 0) * 100)),
                  }}
                />
              ))}
            </span>
            <span className="shrink-0 tabular-nums text-ink">{clock}</span>
          </>
        )}
        {phase !== "starting" && (
          <IconButton
            type="button"
            aria-label="确认听写"
            data-hint="确认听写（Enter）"
            className="flex shrink-0 items-center justify-center rounded-pill bg-conversation-send text-conversation-send-ink"
            disabled={s.ending}
            onClick={() => end()}
          >
            {s.ending ? <Spinner /> : <CheckIcon className="ui-icon-16" />}
          </IconButton>
        )}
      </div>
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
      {undo && (
        <ActionButton
          tone="ghost"
          className="rounded-control px-2 py-1 text-ui-sm text-ink hover:bg-hover"
          type="button"
          onClick={() => {
            if (field.text === undo.original)
              write(undo, undo.final + undo.temp);
            else
              void navigator.clipboard
                .writeText(undo.final + undo.temp)
                .catch(() => setMessage("复制失败，请检查剪贴板权限"));
            setUndo(null);
          }}
        >
          {field.text === undo.original ? "撤销取消" : "复制听写文字"}
        </ActionButton>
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
            { type: "separator" },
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
        className="flex shrink-0 items-center justify-center text-ink-mute hover:text-ink"
        onContextMenu={(e) => {
          e.preventDefault();
          const trigger = e.currentTarget;
          void host
            .devices()
            .then((devices) => {
              if (trigger.isConnected)
                setMenu({
                  devices,
                  trigger,
                  rect: trigger.getBoundingClientRect(),
                });
            })
            .catch(() => setMessage("无法枚举麦克风"));
        }}
        onPointerDown={(e) => {
          if (e.button !== 0 || down.current !== null) return;
          pointer.current = true;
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
