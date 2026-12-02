import { useEffect, useLayoutEffect, useRef, useState } from "react";
import type {
  MarketplaceDetail,
  MarketplaceEntry,
  MarketplaceHost,
  MarketplaceKind,
  MarketplacePreview,
  MarketplaceSession,
} from "../../../contracts/marketplace/types.ts";
import { ActionButton, Spinner } from "../../../shared/ui/controls.tsx";
import { PageFilterSearch } from "../../../shared/ui/PageFilterControls.tsx";
import { useFeedback } from "../../../shared/ui/feedback.ts";
import {
  CapabilityCard,
  capabilityGridClass,
} from "../../../shared/ui/CapabilityCard.tsx";
import {
  ArrowLeftIcon,
  PlugIcon,
  SkillIcon,
} from "../../../shared/ui/icons.tsx";
import { Disclosure } from "../../../shared/ui/Disclosure.tsx";

interface Props {
  host: MarketplaceHost;
  kind: MarketplaceKind;
  checkCodeAgent: () => Promise<boolean>;
  onConfigure: () => void;
  initialKeyword?: string;
  onSearch: (keyword: string) => void;
  onInstalled: () => void;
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

export function MarketPage({
  host,
  kind,
  checkCodeAgent,
  onConfigure,
  initialKeyword = "",
  onSearch,
  onInstalled,
  onViewLocal,
}: Props) {
  const feedback = useFeedback();
  const session = useRef<Promise<MarketplaceSession> | null>(null);
  const installation = useRef<Promise<void> | null>(null);
  const listOpener = useRef<HTMLButtonElement | null>(null);
  const detailHeading = useRef<HTMLHeadingElement | null>(null);
  const openingKeyword = useRef(initialKeyword);
  const currentOperation = useRef<Operation | null>("list");
  const live = useRef(false);
  const [recover, setRecover] = useState<(() => void) | null>(null);
  const [busy, setBusy] = useState<Operation | null>("list");
  const [keyword, setKeyword] = useState(initialKeyword);
  const [query, setQuery] = useState(initialKeyword);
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
  const CategoryIcon = kind === "skill" ? SkillIcon : PlugIcon;

  useEffect(() => {
    live.current = true;
    let active = true;
    const pending = host.open(kind);
    session.current = pending;
    currentOperation.current = "list";
    void pending
      .then((opened) => {
        if (!active) return;
        setBusy("list");
        return opened.list(openingKeyword.current, 1);
      })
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
      void Promise.resolve(installation.current)
        .then(() => opening?.then((opened) => opened.close()))
        .catch(() => {});
    };
  }, [host, kind, checkCodeAgent]);

  useLayoutEffect(() => {
    if (detail) detailHeading.current?.focus({ preventScroll: true });
    if (!selected && listOpener.current) {
      listOpener.current.focus({ preventScroll: true });
      listOpener.current = null;
    }
  }, [detail, selected]);

  function resetCatalog(value: string) {
    setQuery(value);
    setItems([]);
    setPage(1);
    setMore(false);
    setSelected(null);
    setDetail(null);
    setDraft(null);
    setInstalled(null);
    listOpener.current = null;
    setRecover(null);
  }

  function run<T>(
    operation: Operation,
    action: (opened: MarketplaceSession) => Promise<T>,
    success: (result: T, isCurrentSession: boolean) => void,
    retry?: () => void,
    reloadKeyword = query,
  ) {
    if (currentOperation.current) return;
    currentOperation.current = operation;
    setBusy(operation);
    setError(null);
    setRecover(() => retry ?? null);
    const pending = session.current ?? host.open(kind);
    session.current = pending;
    const isCurrent = () => live.current && session.current === pending;
    let hasOpened = false;
    const task = pending
      .then((opened) => {
        hasOpened = true;
        return action(opened);
      })
      .then((result) => {
        const isCurrentSession = isCurrent();
        if (isCurrentSession || operation === "install")
          success(result, isCurrentSession);
      })
      .catch(async (error: unknown) => {
        const failure = normalizeError(error);
        if (isCurrent()) {
          if (failure.code === "account_changed") {
            resetCatalog(reloadKeyword);
            setBusy("list");
            try {
              const opened = await pending;
              const result = await opened.list(reloadKeyword, 1);
              if (isCurrent()) {
                setItems(result.entries);
                setMore(result.more);
              }
            } catch (reloadError: unknown) {
              if (isCurrent()) setError(normalizeError(reloadError));
            }
            return;
          }
          if (failure.code === "codeagent_login") resetCatalog(reloadKeyword);
          setError(failure);
        } else if (operation === "install") {
          feedback?.({ variant: "danger", message: failure.message });
        }
      })
      .finally(() => {
        if (!isCurrent()) return;
        if (!hasOpened) session.current = null;
        currentOperation.current = null;
        setBusy(null);
      });
    if (operation === "install") installation.current = task;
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
      value,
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
        // 授权恢复后，以当前身份的列表重新确认条目仍然可见。
        const restored = restoreAccess
          ? await restoreList(opened, query, page)
          : undefined;
        if (restored && !restored.entries.has(item.id))
          throw Object.assign(new Error("当前身份无法从市场列表访问此条目"), {
            code: "forbidden",
          });
        return { detail: await opened.detail(item.id), restored };
      },
      ({ detail, restored }) => {
        if (restored) {
          setItems([...restored.entries.values()]);
          setPage(restored.page);
          setMore(restored.more);
        }
        setDetail(detail);
      },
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
      (name, isCurrentSession) => {
        if (isCurrentSession) setInstalled(name);
        onInstalled();
        feedback?.({
          variant: "ok",
          message: kind === "skill" ? "技能已安装" : "MCP 已导入，当前为禁用",
        });
      },
      selected ? () => openDetail(selected, true) : undefined,
    );
  }

  return (
    <section
      aria-label={title}
      className="h-full min-h-0 overflow-auto bg-base"
    >
      <div className="mx-auto w-full max-w-[112rem] px-6 pb-5">
        {selected && !draft && (
          <ActionButton
            tone="ghost"
            size="compact"
            onClick={back}
            disabled={!!busy}
            className="mt-3"
            leadingIcon={<ArrowLeftIcon className="ui-icon-14" />}
          >
            返回市场
          </ActionButton>
        )}
        {(busy || error) && (
          <div className="pt-3">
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
                    {error.code === "login" || error.code === "codeagent_login"
                      ? "授权后重试"
                      : "重试"}
                  </ActionButton>
                )}
              </div>
            )}
          </div>
        )}
        <section aria-label="市场列表" hidden={!!selected}>
          <form
            className="flex max-w-lg items-center gap-2 py-4"
            onSubmit={(event) => {
              event.preventDefault();
              if (currentOperation.current) return;
              const value = keyword.trim();
              onSearch(value);
              loadList(value, 1);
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
            <div className={`${capabilityGridClass} pb-3`}>
              {items.map((item) => (
                <CapabilityCard
                  key={item.id}
                  name={item.name}
                  description={item.description}
                  metadata={[item.publisher, item.version]
                    .filter(Boolean)
                    .join(" · ")}
                  icon={<CategoryIcon className="ui-icon-16" />}
                  isEnabled={false}
                  detailDisabled={!!busy}
                  onDetail={(button) => {
                    listOpener.current = button;
                    openDetail(item);
                  }}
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
          <section aria-label="市场详情" className="space-y-4 py-4 text-ui-sm">
            <div className="flex flex-wrap items-center justify-between gap-3">
              <div className="flex min-w-0 items-center gap-2.5">
                <span className="grid size-9 shrink-0 place-items-center rounded-control bg-skill-reference-lilac/10 text-skill-reference-lilac">
                  <CategoryIcon className="ui-icon-16" />
                </span>
                <h3
                  ref={detailHeading}
                  tabIndex={-1}
                  className="text-ui-lg font-semibold text-ink [overflow-wrap:anywhere]"
                >
                  {detail.entry.name}
                </h3>
              </div>
              {!draft &&
                !installed &&
                !detail.incompatible &&
                (agentReady === false ? (
                  <ActionButton
                    tone="secondary"
                    size="compact"
                    onClick={onConfigure}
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
                ))}
            </div>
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
                <p className="font-semibold text-ok-ink">预检通过</p>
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
                <div className="flex flex-wrap items-center gap-2">
                  <ActionButton
                    tone="secondary"
                    onClick={back}
                    disabled={!!busy}
                  >
                    取消预检
                  </ActionButton>
                  <ActionButton
                    tone="primary"
                    disabled={!!busy}
                    onClick={() => commit(draft)}
                  >
                    {kind === "skill" ? "确认安装" : "确认导入"}
                  </ActionButton>
                </div>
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
                      onClick={() => onViewLocal(installed)}
                    >
                      查看本地条目
                    </ActionButton>
                  </>
                ) : (
                  detail.incompatible && (
                    <p className="text-warn-ink">{detail.incompatible}</p>
                  )
                )}
              </>
            )}
          </section>
        )}
      </div>
    </section>
  );
}
