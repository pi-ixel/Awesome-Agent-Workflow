import { Callout } from "../../../shared/ui/Callout.tsx";
import { useEffect, useId, useLayoutEffect, useRef, useState } from "react";
import type {
  MarketplaceDetail,
  MarketplaceEntry,
  MarketplaceHost,
  MarketplaceKind,
  MarketplaceMcpConfiguration,
  MarketplacePage,
  MarketplacePreview,
  MarketplaceSession,
} from "../../../contracts/marketplace/types.ts";
import { ActionButton, Spinner } from "../../../shared/ui/controls.tsx";
import { PageFilterSearch } from "../../../shared/ui/PageFilterControls.tsx";
import { useFeedback } from "../../../shared/ui/feedback.ts";
import { CapabilityListRow } from "../../../shared/ui/CapabilityListRow.tsx";
import { EdgeDrawer } from "../../../shared/ui/controls/EdgeDrawer.tsx";
import { IconButton } from "../../../shared/ui/IconButton.tsx";
import {
  ArrowDownToLineIcon,
  PlugIcon,
  SkillIcon,
  StarOutlineIcon,
  XIcon,
} from "../../../shared/ui/icons.tsx";
import { Disclosure } from "../../../shared/ui/Disclosure.tsx";
import { MarkdownView } from "../../../shared/ui/MarkdownView.tsx";

interface Props {
  host: MarketplaceHost;
  kind: MarketplaceKind;
  checkCodeAgent: () => Promise<boolean>;
  onOpenExternal: (url: string) => Promise<void>;
  onConfigure: () => void;
  initialKeyword?: string;
  initialPage?: number;
  onSearch: (keyword: string) => void;
  onPageChange?: (page: number) => void;
  onInstalled: () => void;
  onViewLocal: (name: string) => void;
  onConfigureMcp?: (configuration?: MarketplaceMcpConfiguration) => void;
}

type Operation = "list" | "detail" | "prepare" | "install";
type MarketError = { code: string; message: string };

type Catalog = MarketplacePage & { page: number };
const numberFormat = new Intl.NumberFormat("zh-CN");

function canOpenMarketUrl(url: string): boolean {
  const target = new URL(url);
  return target.protocol === "https:" && !target.username && !target.password;
}

async function readPage(
  opened: MarketplaceSession,
  query: string,
  page: number,
): Promise<Catalog> {
  const result = await opened.list(query, page);
  if (page > 1 && !result.entries.length) {
    const lastPage =
      result.total === null
        ? page - 1
        : Math.max(1, Math.ceil(result.total / result.pageSize));
    if (lastPage < page)
      return { ...(await opened.list(query, lastPage)), page: lastPage };
  }
  return { ...result, page };
}

function pageNumbers(
  page: number,
  totalPages: number | null,
): (number | "left" | "right")[] {
  if (totalPages === null) return [page];
  const pages = [...new Set([1, page - 1, page, page + 1, totalPages])]
    .filter((number) => number >= 1 && number <= totalPages)
    .sort((a, b) => a - b);
  return pages.flatMap<number | "left" | "right">((number, index) => {
    const previous = pages[index - 1];
    if (previous === undefined || number - previous === 1) return [number];
    if (number - previous === 2) return [number - 1, number];
    return [number === totalPages ? "right" : "left", number];
  });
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
  onOpenExternal,
  onConfigure,
  initialKeyword = "",
  initialPage = 1,
  onSearch,
  onPageChange,
  onInstalled,
  onViewLocal,
  onConfigureMcp,
}: Props) {
  const feedback = useFeedback();
  const session = useRef<Promise<MarketplaceSession> | null>(null);
  const installation = useRef<Promise<void> | null>(null);
  const listOpener = useRef<HTMLButtonElement | null>(null);
  const detailHeading = useRef<HTMLHeadingElement | null>(null);
  const catalogScroll = useRef<HTMLDivElement | null>(null);
  const opening = useRef({
    keyword: initialKeyword,
    page: initialPage,
    onPageChange,
  });
  const detailId = useId();
  const currentOperation = useRef<Operation | null>("list");
  const live = useRef(false);
  const [recover, setRecover] = useState<(() => void) | null>(null);
  const [busy, setBusy] = useState<Operation | null>("list");
  const [keyword, setKeyword] = useState(initialKeyword);
  const [query, setQuery] = useState(initialKeyword);
  const [catalog, setCatalog] = useState<Catalog | null>(null);
  const [selected, setSelected] = useState<MarketplaceEntry | null>(null);
  const [detail, setDetail] = useState<MarketplaceDetail | null>(null);
  const [draft, setDraft] = useState<MarketplacePreview | null>(null);
  const [installed, setInstalled] = useState<string | null>(null);
  const [agentReady, setAgentReady] = useState<boolean | null>(null);
  const [error, setError] = useState<MarketError | null>(null);
  const title = kind === "skill" ? "技能企业市场" : "MCP 企业市场";
  const CategoryIcon = kind === "skill" ? SkillIcon : PlugIcon;
  const page = catalog?.page ?? 1;
  const total = catalog?.total ?? null;
  const totalPages =
    catalog && total !== null
      ? Math.max(page, Math.ceil(total / catalog.pageSize))
      : null;
  const precedingCount = catalog ? (page - 1) * catalog.pageSize : 0;
  const resultCount = catalog?.entries.length ?? 0;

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
        const { keyword, page } = opening.current;
        return readPage(opened, keyword, page);
      })
      .then((response) => {
        if (!active || !response) return;
        setCatalog(response);
        if (response.page !== opening.current.page)
          opening.current.onPageChange?.(response.page);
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
    setCatalog(null);
    onPageChange?.(1);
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
              const result = await readPage(opened, reloadKeyword, 1);
              if (isCurrent()) setCatalog(result);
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

  function loadList(value: string, requestedPage: number) {
    if (currentOperation.current) return;
    closeDetail(false);
    run(
      "list",
      (opened) => readPage(opened, value, requestedPage),
      (response) => {
        setCatalog(response);
        setQuery(value);
        onPageChange?.(response.page);
        if (catalogScroll.current) catalogScroll.current.scrollTop = 0;
      },
      () => loadList(value, requestedPage),
      value,
    );
  }

  function openDetail(item: MarketplaceEntry, restoreAccess = false) {
    if (currentOperation.current) return;
    discardPreview();
    setSelected(item);
    setDetail(null);
    setDraft(null);
    setInstalled(null);
    run(
      "detail",
      async (opened) => {
        // 授权恢复后，以当前身份的列表重新确认条目仍然可见。
        const restored = restoreAccess
          ? await readPage(opened, query, page)
          : undefined;
        const accessible =
          restored?.entries.some(({ id }) => id === item.id) ?? true;
        return {
          detail: accessible ? await opened.detail(item.id) : null,
          restored,
        };
      },
      ({ detail, restored }) => {
        if (restored) {
          setCatalog(restored);
          onPageChange?.(restored.page);
        }
        if (!detail) {
          setSelected(null);
          setError({
            code: "forbidden",
            message: "当前身份无法从市场列表访问此条目",
          });
          setRecover(null);
          return;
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

  function discardPreview() {
    if (!draft) return;
    void session.current
      ?.then((opened) => opened.discard(draft.id))
      .catch(() => {});
    setDraft(null);
  }

  function closeDetail(restoreFocus = true) {
    setError(null);
    setRecover(null);
    discardPreview();
    if (!restoreFocus) listOpener.current = null;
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

  const notice = (busy || error) && (
    <div className="space-y-2">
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
        <Callout tone="warn"
          title={error.message.length > 72 ? "企业市场请求失败" : error.message}
          details={error.message.length > 72 ? error.message : undefined}
          actions={(recover || !selected) && (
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
        />
      )}
    </div>
  );

  return (
    <section
      aria-label={title}
      className="market-catalog @container h-full min-h-0 bg-base"
      onKeyDown={(event) => {
        if (event.key !== "Escape" || !selected || busy) return;
        event.preventDefault();
        event.stopPropagation();
        closeDetail();
      }}
    >
      <div
        className={`relative flex h-full min-h-0 min-w-0 overflow-hidden [--market-drawer-width:min(46%,40rem)] ${selected ? "@min-[48rem]:pr-(--market-drawer-width)" : ""}`}
      >
        <section
          aria-label="市场列表"
          className="@container/catalog mx-auto flex min-h-0 w-full min-w-0 max-w-[80rem] flex-col"
        >
          <form
            className="flex shrink-0 items-center gap-2 border-b border-line px-3 py-2.5 @min-[34rem]/catalog:px-5"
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
          <div
            role="region"
            aria-label="市场结果"
            ref={catalogScroll}
            className="min-h-0 flex-1 space-y-2 overflow-y-auto overscroll-contain px-3 py-3 @min-[34rem]/catalog:px-5"
          >
            {!selected && notice}
            {catalog && !catalog.entries.length && !busy && !error && (
              <p className="py-6 text-ui-sm text-ink-mute">没有匹配的条目。</p>
            )}
            {error?.code !== "login" && !!catalog?.entries.length && (
              <ul
                aria-label="市场条目"
                className="grid grid-cols-1 gap-2 @min-[40rem]/catalog:grid-cols-2 @min-[70rem]/catalog:grid-cols-3"
              >
                {catalog.entries.map((item) => (
                  <CapabilityListRow
                    key={item.id}
                    name={item.name}
                    density="compact"
                    labelDetail={[item.publisher, item.version]
                      .filter(Boolean)
                      .join(" · ")}
                    description={item.description}
                    metadata={
                      (item.categories.length > 0 || item.tags.length > 0) && (
                        <span className="mt-0.5 flex min-w-0 items-center gap-1 overflow-hidden text-ui-caption text-ink-mute">
                          {!!item.categories.length && (
                            <span
                              className="min-w-0 shrink-0 truncate font-medium max-w-[55%]"
                              data-hint={item.categories.join(" / ")}
                            >
                              {item.categories[0]}
                              {item.categories.length > 1
                                ? ` +${item.categories.length - 1}`
                                : ""}
                            </span>
                          )}
                          {item.tags.slice(0, 3).map((tag) => (
                            <span
                              key={tag}
                              className="min-w-0 truncate rounded-control bg-raised px-1.5"
                              data-hint={tag}
                            >
                              {tag}
                            </span>
                          ))}
                          {item.tags.length > 3 && (
                            <span data-hint={item.tags.join("、")}>
                              +{item.tags.length - 3}
                            </span>
                          )}
                        </span>
                      )
                    }
                    summary={
                      <span className="flex shrink-0 flex-col items-end gap-0.5 text-ui-caption text-ink-mute tabular-nums">
                        {item.downloads !== null && (
                          <span className="inline-flex items-center gap-1">
                            <ArrowDownToLineIcon className="ui-icon-12" />
                            <span>
                              下载 {numberFormat.format(item.downloads)}
                            </span>
                          </span>
                        )}
                        {item.rating !== null && (
                          <span className="inline-flex items-center gap-1">
                            <StarOutlineIcon className="ui-icon-12" />
                            <span>评分 {numberFormat.format(item.rating)}</span>
                          </span>
                        )}
                      </span>
                    }
                    icon={
                      <span className="grid size-8 shrink-0 place-items-center rounded-control bg-skill-reference-lilac/10 text-skill-reference-lilac">
                        <CategoryIcon className="ui-icon-16" />
                      </span>
                    }
                    isSelected={selected?.id === item.id}
                    detailsId={detailId}
                    disabled={!!busy}
                    onSelect={(event) => {
                      if (selected?.id === item.id) closeDetail();
                      else {
                        listOpener.current = event.currentTarget;
                        openDetail(item);
                      }
                    }}
                  />
                ))}
              </ul>
            )}
          </div>
          {catalog && error?.code !== "login" && (
            <div className="flex shrink-0 flex-wrap items-center justify-between gap-2 border-t border-line bg-base px-3 py-2 @min-[34rem]/catalog:px-5">
              <span className="text-ui-caption text-ink-mute" role="status">
                {total === null
                  ? `第 ${page} 页`
                  : resultCount > 0
                    ? `${numberFormat.format(precedingCount + 1)}–${numberFormat.format(precedingCount + resultCount)} / ${numberFormat.format(total)} 条`
                    : `共 ${numberFormat.format(total)} 条`}
              </span>
              {(page > 1 || catalog.more || (totalPages ?? 0) > 1) && (
                <nav
                  aria-label="市场分页"
                  className="ml-auto flex flex-wrap items-center gap-1"
                >
                  <ActionButton
                    tone="secondary"
                    size="compact"
                    disabled={!!busy || page === 1}
                    onClick={() => loadList(query, page - 1)}
                  >
                    上一页
                  </ActionButton>
                  {pageNumbers(page, totalPages).map((number) =>
                    typeof number === "number" ? (
                      <ActionButton
                        key={number}
                        tone={number === page ? "primary" : "secondary"}
                        size="compact"
                        aria-label={`第 ${number} 页`}
                        aria-current={number === page ? "page" : undefined}
                        disabled={!!busy}
                        onClick={() => {
                          if (number !== page) loadList(query, number);
                        }}
                      >
                        {number}
                      </ActionButton>
                    ) : (
                      <span
                        aria-hidden="true"
                        key={number}
                        className="px-1 text-ink-mute"
                      >
                        …
                      </span>
                    ),
                  )}
                  <ActionButton
                    tone="secondary"
                    size="compact"
                    disabled={
                      !!busy ||
                      !(totalPages === null ? catalog.more : page < totalPages)
                    }
                    onClick={() => loadList(query, page + 1)}
                  >
                    下一页
                  </ActionButton>
                </nav>
              )}
            </div>
          )}
        </section>
        <EdgeDrawer
          id={detailId}
          aria-label="市场详情"
          side="right"
          open={!!selected}
          visible={!!selected}
          sliding={!!selected}
          className="z-10 w-[min(94%,26rem)] min-w-0 flex-col border-l border-line bg-surface shadow-floating @min-[48rem]:w-(--market-drawer-width) @min-[48rem]:shadow-none"
        >
          <header className="flex shrink-0 items-center justify-between gap-2 border-b border-line px-4 py-2">
            <span className="text-ui-sm text-ink-mute">条目详情</span>
            <IconButton
              aria-label="关闭详情"
              disabled={!!busy}
              onClick={() => closeDetail()}
            >
              <XIcon className="ui-icon-16" />
            </IconButton>
          </header>
          <div className="min-h-0 flex-1 space-y-4 overflow-auto p-4 text-ui-sm">
            {selected && notice}
            {detail && (
              <>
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
                        disabled={
                          !!busy || !agentReady || error?.code === "login"
                        }
                      >
                        {kind === "skill"
                          ? "安装到 CodeAgent"
                          : "导入到 CodeAgent"}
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
                    {kind === "skill" ? "CodeAgent 用户技能库" : "CodeAgent"}
                  </dd>
                  {!!detail.entry.categories.length && (
                    <>
                      <dt>分类</dt>
                      <dd className="break-words">
                        {detail.entry.categories.join(" / ")}
                      </dd>
                    </>
                  )}
                  {!!detail.entry.tags.length && (
                    <>
                      <dt>标签</dt>
                      <dd className="break-words">
                        {detail.entry.tags.join("、")}
                      </dd>
                    </>
                  )}
                  {detail.entry.downloads !== null && (
                    <>
                      <dt>下载量</dt>
                      <dd>{numberFormat.format(detail.entry.downloads)}</dd>
                    </>
                  )}
                  {detail.entry.rating !== null && (
                    <>
                      <dt>评分</dt>
                      <dd>{numberFormat.format(detail.entry.rating)}</dd>
                    </>
                  )}
                </dl>
                {draft ? (
                  <section
                    aria-label="安装确认"
                    className="space-y-3 rounded-control border border-line p-4"
                  >
                    <p className="font-semibold text-ok-ink">预检通过</p>
                    <p className="break-all text-ink-mute">{draft.target}</p>
                    {draft.endpoint && (
                      <p className="break-all text-ink-mute">
                        {draft.endpoint}
                      </p>
                    )}
                    {!!draft.command?.length && (
                      <code className="block break-all text-ink-mute">
                        {draft.command
                          .map((arg) =>
                            /\s/.test(arg) ? JSON.stringify(arg) : arg,
                          )
                          .join(" ")}
                      </code>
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
                        size="regular"
                        tone="secondary"
                        onClick={discardPreview}
                        disabled={!!busy}
                      >
                        取消预检
                      </ActionButton>
                      <ActionButton
                        size="regular"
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
                      <section
                        aria-label="市场条目正文"
                        className="min-w-0 [overflow-wrap:anywhere] [&_h1]:text-ui-lg [&_h2]:text-ui-base [&_h3]:text-ui-base"
                      >
                        <MarkdownView
                          text={detail.content}
                          onOpenExternal={onOpenExternal}
                          canOpenUrl={canOpenMarketUrl}
                          canRenderMedia={false}
                        />
                      </section>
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
                        <div className="space-y-2">
                          <p className="text-warn-ink">{detail.incompatible}</p>
                          {kind === "mcp" && onConfigureMcp && (
                            <ActionButton
                              tone="secondary"
                              size="compact"
                              onClick={() =>
                                onConfigureMcp(detail.manualConfiguration)
                              }
                            >
                              去本地配置
                            </ActionButton>
                          )}
                        </div>
                      )
                    )}
                  </>
                )}
              </>
            )}
          </div>
        </EdgeDrawer>
      </div>
    </section>
  );
}
