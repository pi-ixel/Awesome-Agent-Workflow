import { useEffect, useRef, useState } from "react";
import type {
  MarketplaceDetail,
  MarketplaceEntry,
  MarketplaceHost,
  MarketplaceKind,
  MarketplacePreview,
  MarketplaceSession,
} from "../../../contracts/marketplace/types.ts";
import { ActionButton, Spinner } from "../../../shared/ui/controls.tsx";
import { ModalShell } from "../../../shared/ui/ModalShell.tsx";
import { PageFilterSearch } from "../../../shared/ui/PageFilterControls.tsx";
import { useFeedback } from "../../../shared/ui/feedback.ts";
import {
  CapabilityCard,
  capabilityGridClass,
} from "../../../shared/ui/CapabilityCard.tsx";
import { PlugIcon, SkillIcon, XIcon } from "../../../shared/ui/icons.tsx";
import { IconButton } from "../../../shared/ui/IconButton.tsx";
import { Disclosure } from "../../../shared/ui/Disclosure.tsx";

interface Props {
  host: MarketplaceHost;
  kind: MarketplaceKind;
  checkCodeAgent: () => Promise<boolean>;
  onConfigure: () => void;
  onViewLocal: (name: string) => void;
}

type Operation = "list" | "detail" | "prepare" | "install";
type MarketError = { code: string; message: string };

async function restoreList(
  opened: MarketplaceSession,
  query: string,
  through: number,
) {
  const entries = new Map<string, MarketplaceEntry>();
  let page = 0;
  let more = true;
  while (page < through && more) {
    page++;
    const result = await opened.list(query, page);
    for (const entry of result.entries) {
      if (!entries.has(entry.id)) entries.set(entry.id, entry);
    }
    more = result.more;
  }
  return { entries, page, more };
}

function normalizeError(error: unknown): MarketError {
  if (
    typeof error === "object" &&
    error &&
    "code" in error &&
    "message" in error &&
    typeof error.code === "string" &&
    typeof error.message === "string"
  ) {
    return { code: error.code, message: error.message };
  }
  return { code: "unavailable", message: "企业市场暂不可用，请重试" };
}

export function MarketEntry(props: Props) {
  const [open, setOpen] = useState(false);
  return (
    <>
      <ActionButton
        tone="secondary"
        size="compact"
        onClick={() => setOpen(true)}
      >
        {props.kind === "skill" ? "企业市场" : "从企业市场导入"}
      </ActionButton>
      {open ? <MarketDialog {...props} onClose={() => setOpen(false)} /> : null}
    </>
  );
}

function MarketDialog({
  host,
  kind,
  checkCodeAgent,
  onConfigure,
  onViewLocal,
  onClose,
}: Props & { onClose: () => void }) {
  const feedback = useFeedback();
  const session = useRef<Promise<MarketplaceSession> | null>(null);
  const currentOperation = useRef<Operation | null>("list");
  const live = useRef(false);
  const [recover, setRecover] = useState<(() => void) | null>(null);
  const [busy, setBusy] = useState<Operation | null>("list");
  const [keyword, setKeyword] = useState("");
  const [query, setQuery] = useState("");
  const [items, setItems] = useState<MarketplaceEntry[]>([]);
  const [page, setPage] = useState(1);
  const [more, setMore] = useState(false);
  const [selected, setSelected] = useState<MarketplaceEntry | null>(null);
  const [detail, setDetail] = useState<MarketplaceDetail | null>(null);
  const [draft, setDraft] = useState<MarketplacePreview | null>(null);
  const [installed, setInstalled] = useState<string | null>(null);
  const [agentReady, setAgentReady] = useState<boolean | null>(null);
  const [error, setError] = useState<MarketError | null>(null);
  const title = kind === "skill" ? "技能企业市场" : "MCP 企业市场";

  useEffect(() => {
    live.current = true;
    let active = true;
    const pending = host.open(kind);
    session.current = pending;
    void pending
      .then((opened) => (active ? opened.list("", 1) : undefined))
      .then((response) => {
        if (!active || !response) return;
        setItems(response.entries);
        setMore(response.more);
      })
      .catch((error: unknown) => {
        if (active) setError(normalizeError(error));
      })
      .finally(() => {
        if (!active) return;
        currentOperation.current = null;
        setBusy(null);
      });
    void pending.catch(() => {
      if (session.current === pending) session.current = null;
    });
    void checkCodeAgent().then(
      (available) => {
        if (active) setAgentReady(available);
      },
      () => {
        if (active) setAgentReady(false);
      },
    );
    return () => {
      active = false;
      live.current = false;
      const opening = session.current;
      session.current = null;
      void opening?.then((opened) => opened.close()).catch(() => {});
    };
  }, [host, kind, checkCodeAgent]);

  function run<T>(
    operation: Operation,
    action: (opened: MarketplaceSession) => Promise<T>,
    success: (result: T) => void,
    retry?: () => void,
  ) {
    if (currentOperation.current) return;
    currentOperation.current = operation;
    setBusy(operation);
    setError(null);
    setRecover(() => retry ?? null);
    const pending = session.current ?? host.open(kind);
    session.current = pending;
    void pending
      .then(action)
      .then((result) => {
        if (live.current) success(result);
      })
      .catch((error: unknown) => {
        if (live.current) setError(normalizeError(error));
      })
      .finally(() => {
        if (!live.current) return;
        currentOperation.current = null;
        setBusy(null);
      });
    void pending.catch(() => {
      if (session.current === pending) session.current = null;
    });
  }

  function loadList(
    value: string,
    requestedPage: number,
    restoreAccess = false,
  ) {
    run(
      "list",
      async (opened) => {
        if (restoreAccess) {
          const restored = await restoreList(opened, value, requestedPage);
          return {
            entries: [...restored.entries.values()],
            page: restored.page,
            more: restored.more,
          };
        }
        const response = await opened.list(value, requestedPage);
        return {
          entries: response.entries,
          page: requestedPage,
          more: response.more,
        };
      },
      (response) => {
        setItems((previous) =>
          requestedPage === 1 || restoreAccess
            ? response.entries
            : [
                ...previous,
                ...response.entries.filter(
                  (entry) => !previous.some(({ id }) => id === entry.id),
                ),
              ],
        );
        setQuery(value);
        setPage(response.page);
        setMore(response.more);
      },
      () => loadList(value, requestedPage, true),
    );
  }

  function openDetail(item: MarketplaceEntry, restoreAccess = false) {
    setSelected(item);
    setDetail(null);
    setDraft(null);
    setInstalled(null);
    run(
      "detail",
      async (opened) => {
        if (restoreAccess) {
          // 授权变化后，以当前身份的列表重新确认条目仍然可见。
          const restored = await restoreList(opened, query, page);
          if (!restored.entries.has(item.id))
            throw Object.assign(new Error("当前身份无法从市场列表访问此条目"), {
              code: "forbidden",
            });
          if (live.current) {
            setItems([...restored.entries.values()]);
            setPage(restored.page);
            setMore(restored.more);
          }
        }
        return opened.detail(item.id);
      },
      setDetail,
      () => openDetail(item, true),
    );
  }

  function preview(item: MarketplaceEntry) {
    run(
      "prepare",
      (opened) => opened.prepare(item.id, item.version),
      setDraft,
      selected ? () => openDetail(selected, true) : undefined,
    );
  }

  function back() {
    if (busy) return;
    setError(null);
    setRecover(null);
    if (draft) {
      void session.current
        ?.then((opened) => opened.discard(draft.id))
        .catch(() => {});
      setDraft(null);
      return;
    }
    setSelected(null);
    setDetail(null);
  }

  function commit(preview: MarketplacePreview) {
    setDraft(null);
    run(
      "install",
      (opened) => opened.install(preview.id),
      (name) => {
        setInstalled(name);
        feedback?.({
          variant: "ok",
          message: kind === "skill" ? "技能已安装" : "MCP 已导入，当前为禁用",
        });
      },
      selected ? () => openDetail(selected, true) : undefined,
    );
  }

  return (
    <ModalShell
      label={title}
      size="settings"
      onDismiss={() => {
        if (busy !== "install") onClose();
      }}
    >
      <header className="flex shrink-0 items-center gap-2 border-b border-line px-5 py-3">
        {selected && (
          <ActionButton
            tone="secondary"
            size="compact"
            onClick={back}
            disabled={!!busy}
          >
            {draft ? "取消预检" : "返回列表"}
          </ActionButton>
        )}
        <h2 className="min-w-0 flex-1 text-ui-base font-semibold text-ink">
          {title}
        </h2>
        <IconButton
          aria-label="关闭企业市场"
          disabled={busy === "install"}
          onClick={onClose}
        >
          <XIcon className="ui-icon-16" />
        </IconButton>
      </header>
      <div className="shrink-0 px-5 pt-3">
        {!!busy && (
          <span
            role="status"
            className="inline-flex items-center gap-2 text-ui-sm text-ink-mute"
          >
            <Spinner className="ui-icon-14" />
            {busy === "install"
              ? "正在写入本地"
              : busy === "prepare"
                ? "正在预检"
                : "正在加载"}
          </span>
        )}
        {error && (
          <div
            role="alert"
            className="flex items-center justify-between gap-3 rounded-control bg-warn-bg p-3 text-ui-sm text-warn-ink"
          >
            <span>{error.message}</span>
            {(recover || !selected) && (
              <ActionButton
                tone="secondary"
                size="compact"
                onClick={recover ?? (() => loadList(query, 1))}
              >
                {error.code === "login" ? "授权后重试" : "重试"}
              </ActionButton>
            )}
          </div>
        )}
      </div>
      <section
        aria-label="市场列表"
        hidden={!!selected}
        className="min-h-0 flex-1 overflow-auto px-5 pb-4"
      >
        <form
          className="sticky top-0 z-10 flex items-center gap-2 border-b border-line bg-surface py-3"
          onSubmit={(event) => {
            event.preventDefault();
            loadList(keyword.trim(), 1);
          }}
        >
          <PageFilterSearch
            label="搜索企业市场"
            placeholder="搜索企业市场…"
            className="min-w-0 flex-1"
            value={keyword}
            onChange={(s) => setKeyword(s.slice(0, 120))}
          />
          <ActionButton
            type="submit"
            tone="secondary"
            size="compact"
            disabled={!!busy}
          >
            搜索
          </ActionButton>
        </form>
        {!items.length && !busy && !error && (
          <p className="py-6 text-ui-sm text-ink-mute">没有匹配的条目。</p>
        )}
        {error?.code !== "login" && items.length > 0 && (
          <div className={`${capabilityGridClass} py-3`}>
            {items.map((item) => (
              <CapabilityCard
                key={item.id}
                name={item.name}
                description={item.description}
                metadata={[item.publisher, item.version]
                  .filter(Boolean)
                  .join(" · ")}
                icon={
                  kind === "skill" ? (
                    <SkillIcon className="ui-icon-16" />
                  ) : (
                    <PlugIcon className="ui-icon-16" />
                  )
                }
                isEnabled={false}
                detailDisabled={!!busy}
                onDetail={() => openDetail(item)}
              />
            ))}
          </div>
        )}
        {more && error?.code !== "login" && (
          <ActionButton
            tone="secondary"
            size="compact"
            disabled={!!busy}
            onClick={() => loadList(query, page + 1)}
          >
            加载更多
          </ActionButton>
        )}
      </section>
      {detail && (
        <section
          aria-label="市场详情"
          className="min-h-0 flex-1 space-y-4 overflow-auto px-5 py-4 text-ui-sm"
        >
          <h3 className="text-ui-lg font-semibold text-ink">
            {detail.entry.name}
          </h3>
          <dl className="grid grid-cols-[auto_1fr] gap-x-4 gap-y-1 text-ink-mute">
            <dt>发布商</dt>
            <dd>{detail.entry.publisher || "未提供"}</dd>
            <dt>版本</dt>
            <dd>{detail.entry.version || "未提供"}</dd>
            <dt>安装目标</dt>
            <dd>
              {kind === "skill"
                ? "CodeAgent 用户技能库"
                : "CodeAgent · Managed MCP"}
            </dd>
          </dl>
          {draft ? (
            <section
              aria-label="安装确认"
              className="space-y-3 rounded-control border border-line p-4"
            >
              <p className="font-semibold text-ink">预检通过</p>
              <p className="break-all text-ink-mute">{draft.target}</p>
              {draft.endpoint && (
                <p className="break-all text-ink-mute">{draft.endpoint}</p>
              )}
              {!!draft.credentials.length && (
                <p className="text-ink-mute">
                  导入后配置本地凭据 {draft.credentials.join("、")}
                </p>
              )}
              {!!draft.files.length && (
                <Disclosure
                  summary={`查看文件清单（${draft.files.length} 项）`}
                >
                  <ul className="my-2 max-h-52 overflow-auto text-ink-mute">
                    {draft.files.map((file) => (
                      <li key={file} className="break-all">
                        {file}
                      </li>
                    ))}
                  </ul>
                </Disclosure>
              )}
              <ActionButton
                tone="primary"
                disabled={!!busy}
                onClick={() => commit(draft)}
              >
                {kind === "skill" ? "确认安装" : "确认导入"}
              </ActionButton>
            </section>
          ) : (
            <>
              {detail.content && (
                <p className="whitespace-pre-wrap break-words text-ink-mute">
                  {detail.content}
                </p>
              )}
              {installed ? (
                <>
                  <p role="status" className="text-ok-ink">
                    {kind === "skill" ? "已安装" : "已导入 · 禁用"} ·{" "}
                    {installed}
                  </p>
                  <ActionButton
                    tone="secondary"
                    size="compact"
                    onClick={() => {
                      onClose();
                      onViewLocal(installed);
                    }}
                  >
                    查看本地条目
                  </ActionButton>
                </>
              ) : detail.incompatible ? (
                <p className="text-warn-ink">{detail.incompatible}</p>
              ) : agentReady === false ? (
                <ActionButton
                  tone="secondary"
                  size="compact"
                  onClick={() => {
                    onClose();
                    onConfigure();
                  }}
                >
                  请先配置 CodeAgent
                </ActionButton>
              ) : (
                <ActionButton
                  tone="primary"
                  size="compact"
                  onClick={() => preview(detail.entry)}
                  disabled={!!busy || !agentReady || error?.code === "login"}
                >
                  {kind === "skill" ? "安装到 CodeAgent" : "导入到 CodeAgent"}
                </ActionButton>
              )}
            </>
          )}
        </section>
      )}
    </ModalShell>
  );
}
