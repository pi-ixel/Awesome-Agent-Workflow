import { ContextMenu } from "../../../shared/ui/ContextMenu.tsx";
import { Disclosure } from "../../../shared/ui/Disclosure.tsx";
import { useState, useEffect } from "react";
import {
  ActionButton,
  btnSecondary,
  Listbox,
  ToggleSwitch,
} from "../../../shared/ui/controls.tsx";
import {
  SettingCard,
  SegmentedControl,
  fieldSurfaceClass,
  settingsInputClass,
  SettingRow,
  IntegerSettingInput,
} from "../../../shared/ui/SettingsPageParts.tsx";
import { ConfirmationDialog } from "../../../shared/ui/ConfirmationDialog.tsx";
import { ModalShell } from "../../../shared/ui/ModalShell.tsx";
import {
  usePrefs,
  save,
  aliases,
  conflict,
  defaults,
  changeDevice,
  type Rule,
} from "./preferences.ts";
import type { VoiceHost } from "../../../contracts/voiceInput/types.ts";
export function Settings({
  host,
  project,
}: {
  host: VoiceHost;
  project?: string;
}) {
  const [local, scope] = useState(false);
  const selected = local ? project : undefined;
  const [prior, remember] = useState<Rule | null>(null);
  const p = usePrefs();
  const [measuring, measure] = useState(false);
  const key = String(p.device) + ":" + p.noise;
  const db = p.calibration[key];
  function calibrate() {
    measure(true);
    warn("");
    void host
      .start(
        {
          task: crypto.randomUUID(),
          draft: "calibration",
          device: p.device < 0 ? null : p.device,
          calibrate: true,
          idle: 0,
        },
        (e) => {
          if (e.kind === "calibrated")
            save({ calibration: { ...p.calibration, [key]: e.level } });
          if (e.kind === "done" || e.kind === "error") measure(false);
          if (e.kind === "error") warn("测量失败，请检查麦克风");
        },
      )
      .catch(() => {
        measure(false);
        warn("无法开始测量");
      });
  }
  const [devices, set] = useState<Awaited<ReturnType<VoiceHost["devices"]>>>(
    [],
  );
  const [editing, edit] = useState<Rule | null>(null);
  const [dictionary, show] = useState(false);
  const [pending, setPending] = useState<Rule[] | null>(null);
  const replacements = new Map<string, string>();
  for (const rule of pending ?? [])
    for (const name of aliases(rule.from)) replacements.set(name, rule.to);
  const conflicts = pending
    ? p.rules
        .filter((rule) => rule.project === selected)
        .flatMap((rule) =>
          aliases(rule.from)
            .filter((name) => replacements.has(name))
            .map((name) => ({
              name,
              old: rule.to,
              next: replacements.get(name),
            })),
        )
    : [];
  const [error, warn] = useState("");
  useEffect(() => {
    if (p.enabled)
      void host
        .devices()
        .then(set)
        .catch(() => warn("无法获取设备"));
  }, [p.enabled, host]);
  const row =
    "flex items-center justify-between gap-3 border-b border-line py-3 text-ui-base";
  if (dictionary)
    return (
      <section className="flex flex-col gap-4">
        <div className="flex flex-wrap items-center gap-2">
          <ActionButton
            size="compact"
            tone="secondary"
            onClick={() => show(false)}
          >
            返回语音输入
          </ActionButton>
        </div>
        <SettingCard label="编程术语词典">
          <div className="flex gap-2 px-4 py-3">
            <ActionButton
              size="compact"
              tone={local ? "secondary" : "primary"}
              onClick={() => {
                scope(false);
                edit(null);
              }}
            >
              全局
            </ActionButton>
            <ActionButton
              size="compact"
              tone={local ? "primary" : "secondary"}
              disabled={!project}
              onClick={() => {
                scope(true);
                edit(null);
              }}
            >
              当前项目
            </ActionButton>
          </div>
          <div className="px-4">
            {p.rules
              .filter((r) => r.project === selected)
              .map((r, i) => (
                <div key={i} className={row}>
                  <span className="min-w-0 flex-1 wrap-anywhere">
                    {r.to} · {r.from}
                  </span>
                  <ActionButton
                    size="compact"
                    tone="secondary"
                    onClick={() => {
                      remember(r);
                      warn("");
                      edit(r);
                    }}
                  >
                    编辑
                  </ActionButton>
                  <ActionButton
                    size="compact"
                    tone="secondary"
                    onClick={() =>
                      save({ rules: p.rules.filter((x) => x !== r) })
                    }
                  >
                    删除
                  </ActionButton>
                </div>
              ))}
          </div>
          <div className="flex flex-wrap items-center gap-2 px-4 py-3">
            <ActionButton
              size="compact"
              tone="secondary"
              onClick={() => {
                warn("");
                remember(null);
                edit({ from: "", to: "", project: selected });
              }}
            >
              新增词条
            </ActionButton>
            <ActionButton
              size="compact"
              tone="secondary"
              onClick={() => {
                const a = document.createElement("a");
                a.download = "voice.json";
                a.href = URL.createObjectURL(
                  new Blob([
                    JSON.stringify(
                      p.rules
                        .filter((r) => r.project === selected)
                        .map(({ from, to, context, exclude }) => ({
                          from,
                          to,
                          context,
                          exclude,
                        })),
                    ),
                  ]),
                );
                a.click();
                URL.revokeObjectURL(a.href);
              }}
            >
              导出 JSON
            </ActionButton>
            <label
              className={
                btnSecondary +
                " cursor-pointer px-3 py-1.5 text-ui-sm focus-within:keyboard-focus-marker"
              }
            >
              导入 JSON
              <input
                type="file"
                className={`${fieldSurfaceClass} sr-only`}
                accept=".json"
                onChange={(e) => {
                  void (async () => {
                    const f = e.target.files?.[0];
                    e.target.value = "";
                    if (!f) return;
                    try {
                      if (f.size > 262144) throw Error();
                      const rules = JSON.parse(await f.text()) as Rule[];
                      if (
                        !Array.isArray(rules) ||
                        !rules.every(
                          (r) =>
                            r &&
                            typeof r.from === "string" &&
                            r.from.trim() &&
                            typeof r.to === "string" &&
                            r.to.trim() &&
                            Object.values(r).every(
                              (x) => typeof x === "string",
                            ),
                        )
                      )
                        throw Error();
                      for (const rule of rules) rule.project = selected;
                      const names = rules.flatMap((r) => aliases(r.from));
                      if (
                        !rules.length ||
                        rules.some((r) => !aliases(r.from).length) ||
                        new Set(names).size !== names.length
                      )
                        throw Error();
                      warn("");
                      setPending(rules);
                    } catch {
                      warn("词典格式无效");
                    }
                  })();
                }}
              />
            </label>
          </div>
        </SettingCard>
        {error && (
          <p role="alert" className="text-danger">
            {error}
          </p>
        )}
        {pending && (
          <ConfirmationDialog
            label="导入词典"
            title="导入词典"
            confirmLabel={conflicts.length ? "确认覆盖" : "确认导入"}
            tone="neutral"
            onCancel={() => setPending(null)}
            onConfirm={() => {
              const keep = p.rules.flatMap((rule) => {
                if (rule.project !== selected) return [rule];
                const from = aliases(rule.from)
                  .filter((name) => !replacements.has(name))
                  .join("、");
                return from ? [{ ...rule, from }] : [];
              });
              save({ rules: [...keep, ...pending] });
              setPending(null);
            }}
          >
            <p>
              导入 {pending.length} 条词条，覆盖 {conflicts.length} 个易混词。
            </p>
            <ul className="max-h-60 overflow-auto">
              {conflicts.map(({ name, old, next }) => (
                <li key={name}>
                  {name} · {old} → {next}
                </li>
              ))}
            </ul>
          </ConfirmationDialog>
        )}
        {editing && (
          <ModalShell
            label={prior ? "编辑词条" : "新增词条"}
            size="dialog"
            onDismiss={() => edit(null)}
          >
            <div className="p-5">
              <h2 className="text-ui-lg font-semibold">
                {prior ? "编辑词条" : "新增词条"}
              </h2>
              {(["to", "from"] as const).map((key, i) => (
                <label key={key} className={row}>
                  {["标准术语", "易混词"][i]}
                  <input
                    className={`${settingsInputClass} max-w-60`}
                    placeholder={
                      key === "from" ? "多个易混词用顿号分隔" : undefined
                    }
                    value={editing[key] ?? ""}
                    onChange={(e) =>
                      edit({ ...editing, [key]: e.target.value })
                    }
                  />
                </label>
              ))}
              {error && (
                <p role="alert" className="text-danger">
                  {error}
                </p>
              )}
              <Disclosure summary="高级条件" className="my-3 text-ui-sm">
                {(["context", "exclude"] as const).map((key) => (
                  <label key={key} className={row}>
                    {key === "context" ? "关联上下文" : "排除条件"}
                    <input
                      className={`${settingsInputClass} max-w-60`}
                      value={editing[key] ?? ""}
                      onChange={(e) =>
                        edit({ ...editing, [key]: e.target.value })
                      }
                    />
                  </label>
                ))}
              </Disclosure>
              <ActionButton
                size="compact"
                tone="ghost"
                className="me-2"
                onClick={() => edit(null)}
              >
                取消
              </ActionButton>
              <ActionButton
                size="compact"
                tone="primary"
                disabled={!aliases(editing.from).length || !editing.to.trim()}
                onClick={() => {
                  const rule = {
                    ...editing,
                    from: aliases(editing.from).join("、"),
                    to: editing.to.trim(),
                  };
                  const keep = p.rules.filter((item) => item !== prior);
                  if (
                    keep.some(
                      (x) =>
                        x.project === selected &&
                        aliases(x.from).some((name) =>
                          aliases(rule.from).includes(name),
                        ),
                    )
                  ) {
                    warn("易混词与现有词条重复，请修改");
                    return;
                  }
                  warn("");
                  save({ rules: [rule, ...keep] });
                  edit(null);
                }}
              >
                保存
              </ActionButton>
            </div>
          </ModalShell>
        )}
      </section>
    );
  return (
    <>
      <SettingCard label="语音输入">
        <SettingRow
          label="启用语音输入"
          desc="语音在本机转写，文字填入输入框后由你发送。"
        >
          <ToggleSwitch
            label="启用语音输入"
            checked={p.enabled}
            onChange={() => {
              if (p.enabled) void host.control("shutdown", "").catch(() => {});
              save({ enabled: !p.enabled });
            }}
          />
        </SettingRow>
        {p.enabled && (
          <>
            <SettingRow label="麦克风" desc="选择听写时使用的输入设备">
              <Listbox
                label="麦克风"
                value={String(p.device)}
                disabled={measuring}
                options={[
                  { value: "-1", label: "跟随系统" },
                  ...devices.map((d) => ({
                    value: String(d.id),
                    label: d.name,
                  })),
                ]}
                onChange={(value) =>
                  void changeDevice(host, Number(value), warn)
                }
              />
            </SettingRow>
            <SettingRow label="环境降噪" desc="减弱背景噪声对识别的影响">
              <ToggleSwitch
                label="环境降噪"
                checked={p.noise}
                disabled={measuring}
                onChange={() => save({ noise: !p.noise })}
              />
            </SettingRow>
            <SettingRow
              label="环境底噪"
              desc={
                measuring
                  ? "请保持安静 3 秒"
                  : db === undefined
                    ? "保持安静 3 秒，测量当前麦克风的背景噪声。"
                    : db.toFixed(1) +
                      " dBFS · " +
                      (db < -45 ? "安静" : "较嘈杂")
              }
            >
              <ActionButton
                tone="secondary"
                size="compact"
                disabled={measuring}
                onClick={calibrate}
              >
                {db === undefined ? "测量底噪" : "重新测量"}
              </ActionButton>
            </SettingRow>
          </>
        )}
      </SettingCard>
      {p.enabled && (
        <>
          <SettingCard label="听写偏好">
            <VoiceShortcut value={p.shortcut} />
            <SettingRow
              label="触发方式"
              desc={
                p.mode === "auto"
                  ? "点击话筒或短按快捷键均可开始和结束，长按松开结束。"
                  : p.mode === "hold"
                    ? "按住说话，松开结束。"
                    : "点击话筒或按快捷键开始，两者都可以结束。"
              }
            >
              <SegmentedControl
                groupLabel="触发方式"
                value={p.mode}
                options={[
                  { value: "auto", label: "自动" },
                  { value: "toggle", label: "点击切换" },
                  { value: "hold", label: "按住说话" },
                ]}
                onChange={(mode) => save({ mode })}
              />
            </SettingRow>
            <SettingRow label="静音后自动结束" desc="设为 0 时关闭自动结束。">
              <IntegerSettingInput
                label="静音后自动结束"
                value={p.silence}
                min={0}
                max={3600}
                emptyValue={60}
                round={Math.round}
                onChange={(silence) => save({ silence })}
              />
              <span className="text-ui-sm text-ink-mute">秒</span>
            </SettingRow>
            <SettingRow
              label="空闲后释放模型"
              desc="释放内存后，下次听写会重新加载模型。"
            >
              <Listbox
                label="空闲后释放模型"
                value={String(p.idle)}
                options={[
                  { value: "0", label: "立即" },
                  { value: "60", label: "1 分钟" },
                  { value: "300", label: "5 分钟" },
                  { value: "-1", label: "始终驻留" },
                ]}
                onChange={(value) => save({ idle: Number(value) })}
              />
            </SettingRow>
          </SettingCard>
          {host.resources && <Resources host={host} />}
          <SettingCard label="编程术语">
            <SettingRow
              label="编程术语纠正"
              desc="根据上下文纠正易混淆的技术名词"
            >
              <ToggleSwitch
                label="编程术语纠正"
                checked={p.correct}
                onChange={() => save({ correct: !p.correct })}
              />
            </SettingRow>
            <SettingRow
              label="自定义词典"
              desc="管理常用的技术名词和项目名称。"
            >
              <ActionButton
                tone="secondary"
                size="compact"
                onClick={() => show(true)}
              >
                管理词典
              </ActionButton>
            </SettingRow>
          </SettingCard>
        </>
      )}
      {error && (
        <p role="alert" className="text-ui-sm text-danger">
          {error}
        </p>
      )}
    </>
  );
}

function VoiceShortcut({ value }: { value: string }) {
  const [pending, setPending] = useState<string | null>(null);
  const [error, setError] = useState("");
  const [menu, setMenu] = useState<HTMLButtonElement | null>(null);
  const recording = pending !== null;
  function finish(shortcut?: string) {
    if (shortcut !== undefined) save({ shortcut });
    setPending(null);
    setError("");
  }
  function modifiers(e: React.KeyboardEvent) {
    return [e.ctrlKey && "Ctrl", e.altKey && "Alt", e.shiftKey && "Shift"]
      .filter(Boolean)
      .join("+");
  }
  const display = (pending ?? value).split(/\+(?=.)/).join(" + ");
  return (
    <SettingRow
      label="快捷键"
      desc={
        error ||
        (recording
          ? "按下新组合键即可保存，Esc 取消，Backspace 清除。"
          : "在 Desktop 前台开始或结束听写。")
      }
    >
      <ActionButton
        tone="ghost"
        contentLayout="custom"
        aria-label="快捷键"
        data-voice-shortcut=""
        aria-pressed={recording}
        aria-description={error || value || "未设置"}
        data-hint={recording ? undefined : "点击更改快捷键，右键清除或恢复默认"}
        className="flex min-h-8 min-w-[150px] items-center justify-center whitespace-nowrap rounded-control border border-line-strong bg-raised px-3 text-ui-sm text-ink aria-pressed:border-accent-ink aria-pressed:bg-surface-hover"
        onClick={() => {
          setError("");
          setPending("");
        }}
        onBlur={() => finish()}
        onContextMenu={(e) => {
          e.preventDefault();
          finish();
          setMenu(e.currentTarget);
        }}
        onKeyUp={(e) => {
          if (recording) setPending(modifiers(e));
        }}
        onKeyDown={(e) => {
          if (!recording || e.key === "Tab") return;
          e.preventDefault();
          e.stopPropagation();
          if (e.repeat || e.nativeEvent.isComposing) return;
          if (e.key === "Escape") return finish();
          if (e.key === "Backspace") return finish("");
          const held = modifiers(e);
          setPending(held);
          setError("");
          if (["Control", "Shift", "Alt", "Meta"].includes(e.key)) return;
          if (e.metaKey || !(e.ctrlKey || e.altKey) || !/^[!-~]$/.test(e.key)) {
            setError("请使用 Ctrl 或 Alt 搭配字母、数字或符号键");
            return;
          }
          const shortcut = held + "+" + e.key.toUpperCase();
          if (conflict(shortcut))
            setError(shortcut + " 与现有快捷键冲突，请换一个组合");
          else finish(shortcut);
        }}
      >
        <span role="status" className="text-ink">
          {recording
            ? display
              ? display + " +"
              : "请按下组合键…"
            : display || "设置快捷键"}
        </span>
        {recording && (
          <span aria-hidden="true" className="ml-1 h-4 w-px bg-accent-ink" />
        )}
      </ActionButton>
      {menu && (
        <ContextMenu
          label="快捷键操作"
          trigger={menu}
          placement={{
            x: menu.getBoundingClientRect().right,
            y: menu.getBoundingClientRect().bottom + 4,
            side: "bottom",
            align: "end",
          }}
          closing={false}
          onDismiss={() => setMenu(null)}
          entries={[
            {
              id: "clear",
              label: "清除快捷键",
              disabled: !value,
              onSelect: () => finish(""),
            },
            {
              id: "reset",
              label: "恢复默认快捷键",
              disabled: value === defaults.shortcut,
              onSelect: () => finish(defaults.shortcut),
            },
          ]}
        />
      )}
    </SettingRow>
  );
}

function Resources({ host }: { host: VoiceHost }) {
  const run = host.resources!;
  const [status, setStatus] = useState("正在读取本地资源…");
  const [note, setNote] = useState("");
  const [preview, setPreview] = useState("");
  const [repair, setRepair] = useState("");
  const [exporting, setExporting] = useState(false);
  const [kind, setKind] = useState<"model" | "dictionary" | "both">(
    "dictionary",
  );
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    void run("status").then(setStatus, (error: unknown) =>
      setStatus(String(error)),
    );
  }, [run]);
  async function act(action: Parameters<typeof run>[0]) {
    setBusy(true);
    setNote("");
    setPreview("");
    setRepair("");
    setExporting(false);
    try {
      const result = await run(action);
      if (action === "check" && result.startsWith("repair:"))
        setRepair(result.slice(7));
      else if (action === "preview") setPreview(result);
      else {
        setNote(result);
        setStatus(await run("status"));
      }
    } catch (error) {
      setNote(String(error));
    } finally {
      setBusy(false);
    }
  }
  return (
    <SettingCard label="语音资源">
      <SettingRow label="本地资源" desc={status}>
        <ActionButton
          disabled={busy}
          size="compact"
          tone="secondary"
          onClick={() => void act("check")}
        >
          检测并修复
        </ActionButton>
      </SettingRow>
      <SettingRow
        label="离线资源包"
        desc={note || "仅包含官方模型和词典，不包含个人数据。"}
      >
        <div className="flex gap-2">
          <ActionButton
            disabled={busy}
            size="compact"
            tone="secondary"
            onClick={() => void act("preview")}
          >
            导入资源包
          </ActionButton>
          <ActionButton
            disabled={busy}
            size="compact"
            tone="secondary"
            onClick={() => {
              setKind("dictionary");
              setExporting(true);
            }}
          >
            导出资源包
          </ActionButton>
        </div>
      </SettingRow>
      {repair && (
        <ConfirmationDialog
          label="修复语音资源"
          title="修复语音资源"
          tone="neutral"
          confirmLabel="确认修复"
          onCancel={() => setRepair("")}
          onConfirm={() => void act("repair")}
        >
          以下资源损坏，将从官方渠道下载修复。{repair}
          。断网时也可以导入同版本官方资源包。
        </ConfirmationDialog>
      )}
      {preview && (
        <ConfirmationDialog
          label="导入语音资源"
          title="导入语音资源"
          tone="neutral"
          confirmLabel="确认导入"
          onCancel={() => setPreview("")}
          onConfirm={() => void act("import")}
        >
          {preview} 已通过官方签名和兼容性校验。下次启动语音服务时生效。
        </ConfirmationDialog>
      )}
      {exporting && (
        <ConfirmationDialog
          label="导出语音资源"
          title="导出语音资源"
          tone="neutral"
          confirmLabel="选择保存位置"
          onCancel={() => setExporting(false)}
          onConfirm={() => void act(kind)}
        >
          {status}
          <Listbox
            label="导出内容"
            value={kind}
            options={[
              { value: "dictionary", label: "编程术语词典" },
              { value: "model", label: "语音模型" },
              { value: "both", label: "模型和词典" },
            ]}
            onChange={(v) => {
              if (v === "dictionary" || v === "model" || v === "both")
                setKind(v);
            }}
          />
        </ConfirmationDialog>
      )}
    </SettingCard>
  );
}
