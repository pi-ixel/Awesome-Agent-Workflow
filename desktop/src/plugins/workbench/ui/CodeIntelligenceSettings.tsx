import { useWorkbenchUiValue } from "./bindings/layoutView.ts";
import { indexCaption, indexProgress, indexSummary } from "../../../shared/indexProgress.ts";
import { EnvironmentSettings } from "./EnvironmentSettings.tsx";
import { useWorkbenchShortcuts } from "./bindings/react.ts";
import { downloadText } from "../../../shared/ui/markdown/downloadText.ts";
import {
  useEffect,
  useState,
  useSyncExternalStore,
  type ReactNode,
} from "react";
import { navigationPreference as pref } from "../../../shared/navigationPreference.ts";
import { codeOptions as options } from "../../../shared/codeOptions.ts";
import {
  SettingCard as Card,
  SettingRow as Row,
} from "../../../shared/ui/SettingsPageParts.tsx";
import { ActionButton, ProgressBar, ToggleSwitch } from "../../../shared/ui/controls.tsx";
import { webviewStorage } from "../../host/service.ts";
import { version } from "../../../../package.json";

const languages = [
  [
    1,
    "Java",
    "Java 声明、实现、引用、文件结构和 Spring HTTP 映射。复杂泛型可能仅返回候选。",
  ],
  [
    2,
    "TypeScript / JavaScript",
    "支持 TS、JS、TSX、JSX 和 Vue。动态请求地址和未解析的导入可能缺少结果。",
  ],
  [
    4,
    "Rust",
    "支持常规 Cargo 模块、结构和 trait 导航。宏、跨包和未知 cfg 可能仅返回部分结果。",
  ],
] as const;
const versions = {
  Desktop: version,
  Core: "0.1.4 · 681feb24",
  Java: "0.1.4 · 288087b7",
  Web: "0.1.4 · e84e35f5",
  Rust: "0.1.5 · c415b580",
};
function Btn({
  children,
  disabled,
  expanded,
  onClick,
}: {
  children: ReactNode;
  disabled?: boolean;
  expanded?: boolean;
  onClick: () => void;
}) {
  return (
    <ActionButton
      tone="secondary"
      disabled={disabled}
      aria-expanded={expanded}
      size="regular"
      onClick={onClick}
    >
      {children}
    </ActionButton>
  );
}
export function CodeIntelligenceSettings() {
  return <IntelligencePanel compact={false} />;
}
export function EditorIntelligence() {
  return <IntelligencePanel compact />;
}
function IntelligencePanel({ compact }: { compact: boolean }) {
  const indexRequested = useWorkbenchUiValue((state) => state.settingsInitialTab === "code-intelligence");
  const request = useWorkbenchUiValue((state) => state.settingsTabRequest);
  const [choice, choose] = useState<{request: number; open: boolean}>();
  const manage = choice && choice.request === request ? choice.open : indexRequested;
  const shortcuts = useWorkbenchShortcuts();
  useEffect(pref.inspect, []);
  const code = useSyncExternalStore(pref.subscribe, pref.read);
  const scope = useSyncExternalStore(pref.subscribeScope, pref.scope);
  const p = useSyncExternalStore(options.subscribe, options.read);
  const progress = useSyncExternalStore(indexProgress.subscribe, indexProgress.read);
  const data = progress?.data;
  const settled = data && (data.phase === "ready" || data.phase === "partial" || data.phase === "failed")
    ? data : undefined;
  const [expanded, expand] = useState("");
  const [confirm, ask] = useState("");
  const [message, report] = useState("");
  const [preview, setPreview] = useState(() => {
    try {
      return (
        webviewStorage.getItem("aaw-desktop/global-search-preview") === "1"
      );
    } catch {
      return false;
    }
  });
  const on = code === "on",
    local = on && scope === "ready",
    status = local ? p.status : undefined;
  function indexState() {
    if (!on) return "已停止读写";
    if (!local) return "等待本地项目授权";
    if (!status) return p.error ? "本地索引不可用" : "正在获取状态…";
    if (status.storageError) return status.storageError;
    if (!status.supported) return "当前目录或平台不支持本地索引";
    if (!(p.mask & 7)) return "未启用语言";
    if (status.persistent && status.allowed) return "已启用 · 正在使用";
    if (data?.phase === "ready") return "已启用 · 索引已就绪";
    if (data?.phase === "partial") return "已启用 · 索引覆盖不完整";
    if (data?.phase === "indexing" || data?.phase === "scanning") return "已启用 · 正在建立";
    if (data?.phase === "failed") return "已启用 · 后台索引失败";
    if (data?.phase === "invalidated") return "已启用 · 等待更新";
    return "已启用 · 按需建立";
  }
  const text =
    scope === "ssh"
      ? "SSH · 仅文件搜索"
      : code === "unavailable"
        ? "服务不可用"
        : !on
          ? "已关闭"
          : local
            ? "当前工作区已授权"
            : "未授权本地项目";
  const recent = local && expanded === "history" ? options.queries() : [];
  const toggle = (key: string) => {
    expand(expanded === key ? "" : key);
    ask("");
    report("");
  };
  const [owner, setOwner] = useState({ code, scope, binding: p.binding });
  if (
    code !== owner.code ||
    scope !== owner.scope ||
    p.binding !== owner.binding
  ) {
    setOwner({ code, scope, binding: p.binding });
    ask("");
    expand("");
    report("");
  }
  useEffect(() => {
    if (local) void options.run("status");
  }, [local, p.binding, settled]);
  async function master(next: boolean) {
    if (!next) {
      pref.set(false);
      if (options.available()) await options.syncEnabled(false);
      return;
    }
    if (!options.available() || (await options.syncEnabled(true))) pref.set(true);
  }
  function option(
    k: "shift" | "preview" | "temp" | "inline" | "gutter",
    label: string,
    desc: string,
    disabled = !on,
  ) {
    return (
      <Row label={label} desc={desc}>
        <ToggleSwitch
          label={label}
          checked={k === "preview" ? preview : p[k]}
          disabled={disabled}
          onChange={(v) => {
            if (k === "preview") {
              try {
                webviewStorage.setItem(
                  "aaw-desktop/global-search-preview",
                  v ? "1" : "0",
                );
                setPreview(v);
              } catch {
                report("无法保存预览偏好");
                return;
              }
            }
            options.set(k, v);
          }}
        />
      </Row>
    );
  }
  function history(next: string[]) {
    const result = options.queries(next);
    report(
      result.length === next.length
        ? "记录已更新"
        : "记录更新失败，请检查当前项目。",
    );
    ask("");
    expand("history");
  }
  const prompt = (name: string, action: () => void) => (
    <>
      <Btn onClick={() => ask("")}>取消</Btn>
      <Btn
        disabled={p.busy}
        onClick={() => {
          ask("");
          action();
        }}
      >
        确认{name}
      </Btn>
    </>
  );
  function download() {
    const data = JSON.stringify(
      {
        versions,
        scope,
        code,
        mask: p.mask,
        loaded: status?.loaded,
        files: status?.files,
        cache: status?.stats,
        budgetUsedBytes: status?.used,
        privateWorkingSet: status?.treeBytes,
        parses: status?.parses,
      },
      null,
      2,
    );
    downloadText("desktop-code-diagnostics.json", data, "application/json");
  }
  return (
    <>
      <Card label="代码智能">
        <Row
          label="启用代码智能"
          desc={compact ? (local && progress ? text + " · " + indexCaption(progress) : text) : "记住此开关，在后台为已授权的本地项目建立索引，无需新建会话。关闭后停止读写索引。"}
        >
          {compact && (
            <Btn expanded={manage} onClick={() => choose({ request, open: !manage })}>{manage ? "收起索引设置" : "管理索引"}</Btn>
          )}
          <ToggleSwitch
            label="本地代码导航与全文搜索"
            checked={on}
            disabled={p.busy || code === "unavailable"}
            onChange={(next) => void master(next)}
          />
        </Row>
        {(!compact || manage) && (
        <Row
          label="当前工作区"
          desc={
            scope === "ssh"
              ? "远程项目仅支持文件名搜索，不下载源码建立语义索引。"
              : local
                ? "搜索限定当前工作树。HTTP 导航可访问当前项目配置的本地关联目录。"
                : "请打开已添加的本地项目。"
          }
        >
          <span
            role="status"
            className={
              "inline-flex items-center gap-2 " +
              (local ? "text-ok-ink" : "text-ink-subtle")
            }
          >
            <span className="size-1.5 rounded-pill bg-current" />
            {text}
          </span>
        </Row>
        )}
      </Card>
      {(!compact || manage) && (<>
      {local && <EnvironmentSettings />}
      <Card label="全局搜索">
        {option(
          "shift",
          "双击 Shift 打开全局搜索",
          "关闭代码智能后仍可搜索文件名。",
          false,
        )}
        {option(
          "preview",
          "预览搜索结果",
          "在搜索窗口右侧显示选中结果的内容。",
          !local,
        )}
        <Row
          label="搜索历史"
          desc="仅保留当前项目和工作树最近 50 条名称查询。"
          footer={
            local && expanded === "history" ? (
              <div className="w-full">
                {recent.map((q) => (
                  <div
                    key={q}
                    className="flex items-center justify-between py-1 text-ink-subtle"
                  >
                    <code className="truncate">{q}</code>
                    <Btn onClick={() => history(recent.filter((x) => x !== q))}>
                      移除
                    </Btn>
                  </div>
                ))}
                {!recent.length && "暂无记录"}
              </div>
            ) : null
          }
        >
          {!local ? (
            "未授权项目"
          ) : confirm === "清空记录" ? (
            prompt(confirm, () => history([]))
          ) : (
            <>
              <Btn onClick={() => toggle("history")}>
                {expanded === "history" ? "收起" : "查看记录"}
              </Btn>
              <Btn
                disabled={!options.queries().length}
                onClick={() => ask("清空记录")}
              >
                清空记录
              </Btn>
            </>
          )}
        </Row>
      </Card>
      <Card label="代码导航">
        {option(
          "temp",
          "复用临时标签页",
          "连续跳转复用一个斜体标签，双击或编辑后固定。",
        )}
        {option("inline", "内联预览定义", "在调用行下方查看定义。")}
        {option(
          "gutter",
          "行号导航图标",
          "在行号旁显示实现、接口和 HTTP 导航入口。",
        )}
        <Row
          label="HTTP 双向导航"
          desc={
            (p.mask & 3) !== 3
              ? "请同时启用 Java 和 TypeScript / JavaScript。"
              : "在 Java 控制器和前端请求之间跳转，不发送网络请求。"
          }
        >
          <ToggleSwitch
            label="HTTP 双向导航"
            disabled={!on || p.busy || (p.mask & 3) !== 3 || !status}
            checked={options.http()}
            onChange={() => void options.run("flags", p.mask ^ 8)}
          />
        </Row>
        {shortcuts
          ?.getSnapshot()
          .actions.some((action) => action.group === "代码导航") ? (
          <Row label="导航快捷键" desc="设置已启用的代码导航和搜索操作的按键。">
            <Btn onClick={() => shortcuts.open("代码导航")}>全部快捷键</Btn>
          </Row>
        ) : (
          <Row
            label="导航快捷键"
            desc="Ctrl + B 跳转定义，Ctrl + Alt + B 查找实现，Alt + F7 查找引用。"
            footer={
              expanded === "keys" ? (
                <div className="w-full">
                  {[
                    ["项目全文搜索", "Ctrl + Shift + F"],
                    ["文件结构", "Ctrl + F12"],
                    ["后退 / 前进", "Ctrl + Alt + ← / →"],
                    ["加入当前会话", "Ctrl + Enter"],
                  ].map(([a, b]) => (
                    <div
                      key={a}
                      className="flex justify-between py-1 text-ink-subtle"
                    >
                      <span>{a}</span>
                      <kbd>{b}</kbd>
                    </div>
                  ))}
                </div>
              ) : null
            }
          >
            <Btn onClick={() => toggle("keys")}>
              {expanded === "keys" ? "收起" : "全部快捷键"}
            </Btn>
          </Row>
        )}
      </Card>
      <Card label="语言支持">
        {languages.map(([bit, label, desc]) => (
          <Row
            key={bit}
            label={label}
            desc={
              !local
                ? "当前工作区未加载"
                : !status
                  ? "状态不可用"
                  : !(p.mask & bit)
                    ? "已禁用"
                    : status.loaded & bit
                      ? "已加载 · 内嵌服务"
                      : "已启用 · 按需加载"
            }
            footer={
              expanded === label ? (
                <div className="w-full text-ink-subtle">{desc}</div>
              ) : null
            }
          >
            <Btn onClick={() => toggle(label)}>
              {expanded === label ? "收起" : "支持能力"}
            </Btn>
            <ToggleSwitch
              label={label}
              checked={!!(p.mask & bit)}
              disabled={!on || !status || p.busy}
              onChange={() => void options.run("flags", p.mask ^ bit)}
            />
          </Row>
        ))}
      </Card>
      <Card label="索引与缓存">
        <Row
          label="本地索引"
          desc="仅索引已授权主目录中已保存的文件。类名、方法名、路径、接口 URL 和表达式可能写入未加密的本机私有目录。不上传，不保存整份源码或未保存草稿。清理缓存可重置当前工作树的索引，不保证物理擦除。"
          footer={
            status?.allowed && status.indexPath ? (
              <div className="min-w-0 text-ink-subtle">
                索引位置 <code className="select-text break-all" aria-label="索引位置">{status.indexPath}</code>
              </div>
            ) : null
          }
        >
          <span role="status" aria-label="本地索引状态">{indexState()}</span>
        </Row>
        {local && progress && (
          <Row
            label="后台索引"
            desc="只分析当前工作树中已保存的文件。取消后仍可按需查询。"
            footer={
              <div className="w-full text-ink-subtle">
                <span role="status" aria-label="后台索引进度">{indexSummary(progress)}</span>
                {data?.phase === "indexing" && data.planned > 0 && !progress.stopping && (
                  <ProgressBar label="文件分析进度" value={data.analyzed} max={data.planned} />
                )}
              </div>
            }
          >
            {progress.cancel && <Btn disabled={p.busy} onClick={progress.cancel}>取消索引</Btn>}
          </Row>
        )}
        <Row
          label="当前工作树"
          desc={
            local && status
              ? status.stats
                ? "磁盘命中 " +
                  status.stats[0] +
                  " 次，未命中 " +
                  status.stats[1] +
                  " 次，写入 " +
                  status.stats[2] +
                  " 次。"
                : "尚无可用的磁盘统计。"
              : "此范围未加载索引。"
          }
        >
          {local && status ? status.files + " 个已装入文件" : "未加载"}
        </Row>
        <Row
          label="磁盘缓存预算"
          desc="单个工作树目标 100 MB，全部已登记目录合计目标 1 GB。打开缓存和正常退出时检查，超额时由 Core 回收可安全清理的闲置索引。"
        >
          {status?.quotaFailed
            ? "清理未完成，暂不写入新索引"
            : status?.allowed
              ? "按需维护"
              : "未启用"}
        </Row>
        <Row
          label="内存预算"
          desc="共享增量峰值目标 100 MB。右侧是 Core 当前预算记账值，不代表整个 Desktop 进程树的实际占用。"
        >
          {status ? (status.used / 1e6).toFixed(2) + " MB" : "未测量"}
        </Row>
        <Row
          label="Desktop 实际内存"
          desc="当前进程树的专用工作集快照，包含界面和子进程。代码智能单独增量需通过开关对照测量。"
        >
          {status?.treeBytes
            ? (status.treeBytes / 1e6).toFixed(2) + " MB"
            : "未测量"}
        </Row>
        <Row
          label="索引维护"
          desc="仅重置当前工作树的索引，不修改源码和未保存的编辑。重建时重新读取可分析的文件。"
          footer={
            <span role="status">
              {p.busy ? "正在处理…" : p.error || p.notice || message}
            </span>
          }
        >
          {confirm && confirm !== "清空记录" ? (
            prompt(
              confirm,
              () =>
                void options.run("clear", undefined, confirm === "重建索引"),
            )
          ) : (
            <>
              {["重建索引", "清理缓存"].map((k) => (
                <Btn
                  key={k}
                  disabled={!local || p.busy || !status || (k === "重建索引" && !(p.mask & 7))}
                  onClick={() => ask(k)}
                >
                  {k}
                </Btn>
              ))}
            </>
          )}
        </Row>
      </Card>
      <Card label="诊断信息">
        <Row
          label="服务诊断"
          desc="导出组件版本和运行统计，排除源码、路径、查询词和敏感配置。"
          footer={
            expanded === "diag" ? (
              <div className="w-full text-ink-subtle">
                {Object.entries(versions).map(([k, v]) => (
                  <div key={k} className="flex justify-between py-1">
                    <span>{k}</span>
                    <span>{v}</span>
                  </div>
                ))}
                <div className="mt-3 flex justify-end">
                  <Btn disabled={!local || p.busy} onClick={() => void options.run("status")}>刷新状态</Btn>
                  <Btn onClick={download}>导出诊断</Btn>
                </div>
              </div>
            ) : null
          }
        >
          <Btn onClick={() => toggle("diag")}>
            {expanded === "diag" ? "收起" : "展开诊断"}
          </Btn>
        </Row>
      </Card>
      </>)}
    </>
  );
}
