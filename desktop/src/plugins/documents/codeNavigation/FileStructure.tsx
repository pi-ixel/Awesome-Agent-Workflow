import { useEffect, useMemo, useRef, useState } from "react";
import { ModalShell } from "../../../shared/ui/ModalShell.tsx";
import { PageFilterSearch } from "../../../shared/ui/PageFilterControls.tsx";
import { ActionButton } from "../../../shared/ui/controls.tsx";
import { pathKey } from "../../../shared/panelPaths.ts";
import type { DocumentsService } from "../service.ts";
import type { Grant } from "../search/textLocation.ts";
import type { CandidatePage } from "../../host/types.ts";
import { revealJavaTarget } from "../ui/javaDefinition.ts";
import { caption } from "./useOutline.tsx";
import { watchScope } from "./watch.ts";

type Item = CandidatePage["items"][number];
type Props = {
  provided?: CandidatePage;
  owner?: Item;
  selectedId?: string;
  documents: DocumentsService;
  grant: Grant;
  path: string;
  text: string;
  view: HTMLElement;
  close: () => void;
};

// 仅在打开时请求当前文档。名称范围不能用来推断方法体或继承关系。
export function FileStructure({
  provided,
  owner,
  selectedId,
  documents,
  grant,
  path,
  text,
  view,
  close,
}: Props) {
  const [page, setPage] = useState<CandidatePage>();
  const [error, fail] = useState("");
  const [query, change] = useState("");
  const [index, select] = useState(0);
  const version = useRef(0);
  const initial = useRef(selectedId);
  const field = useRef<HTMLInputElement>(null);
  const chosen = useRef<HTMLDivElement>(null);
  useEffect(() => {
    field.current?.focus();
    const ticket = ++version.current;
    let pending = false;
    let legacy = false;
    const id = crypto.randomUUID();
    const valid = () => ticket === version.current && grant.current();
    const reject = () => {
      if (ticket === version.current) {
        version.current++;
        setPage(undefined);
        fail("文件结构已失效，请重新打开");
      }
    };
    const ready = watchScope(documents, grant.root, () => {
      if (valid()) {
        grant.invalidate();
        reject();
      }
    });
    void ready
      .then(async () => {
        if (!valid()) return;
        pending = true;
        const rich =
          provided ??
          (grant.inspectCode
            ? await grant.inspectCode(id, path, text)
            : undefined);
        if (!valid()) return;
        legacy = !rich || !!rich.unsupported;
        const result =
          rich && !rich.unsupported
            ? rich
            : await grant.candidates("documentSymbol", path, text, {
                line: 0,
                character: 0,
              });
        pending = false;
        if (!valid()) return;
        if (
          result.epoch === undefined ||
          !(await grant.confirm(path, result.epoch))
        ) {
          reject();
          return;
        }
        if (!valid()) return;
        const items = result.items.filter(
          (item) =>
            pathKey(item.path) === pathKey(path) &&
            item.epoch === result.epoch &&
            !item.dirty &&
            item.range &&
            item.line === item.range.start.line + 1,
        );
        items.sort(
          (a, b) =>
            a.line - b.line ||
            a.range!.start.character - b.range!.start.character,
        );
        if (owner && result.epoch !== owner.epoch) {
          reject();
          return;
        }
        const scoped = owner
          ? items.filter(
              (r) =>
                r.parentId === owner.symbolId &&
                /method|function|constructor/i.test(r.kind),
            )
          : items;
        const byId = new Map(items.map((r) => [r.symbolId, r]));
        const listed = scoped.map((r) => {
          const parent = r.parentId ? byId.get(r.parentId) : undefined;
          return parent ? { ...r, owner: parent.name } : r;
        });
        select(
          Math.max(
            0,
            listed.findIndex((r) => r.symbolId === initial.current),
          ),
        );
        setPage({
          ...result,
          items: listed,
          complete: result.complete && items.length === result.items.length,
        });
      })
      .catch(reject);
    return () => {
      version.current++;
      void ready.then(
        (release) => release(),
        () => {},
      );
      if (pending && grant.current()) {
        if (legacy) grant.cancel();
        else grant.cancelView(id);
      }
    };
  }, [documents, grant, path, text, provided, owner]);
  const depths = useMemo(() => {
    const parents = new Map(page?.items.map((r) => [r.symbolId, r.parentId]));
    return new Map(
      page?.items.map((r) => {
        let depth = 0;
        for (
          let id = r.parentId;
          !owner && id && depth < 5 && parents.has(id);
          id = parents.get(id)
        )
          depth++;
        return [r, depth];
      }),
    );
  }, [page, owner]);
  const key = query.trim().toLowerCase();
  const lines = useMemo(() => text.split("\n"), [text]);
  const rows = (page?.items ?? []).filter((item) =>
    [
      item.name,
      item.owner,
      item.kind,
      item.signature,
      item.returns,
      lines[item.line - 1],
    ].some((value) => value?.toLowerCase().includes(key)),
  );
  useEffect(() => {
    chosen.current?.scrollIntoView?.({ block: "nearest" });
  }, [index, page, query]);
  async function go(item: Item) {
    const ticket = version.current;
    if (!item.range || !grant.current()) return;
    const ok = await grant.confirm(path, item.epoch).catch(() => false);
    if (ticket !== version.current || !grant.current()) return;
    if (
      !ok ||
      !view.isConnected ||
      !revealJavaTarget(view, { path, text, range: item.range })
    ) {
      setPage(undefined);
      fail("文件结构已失效，请重新打开");
      return;
    }
    close();
  }
  return (
    <ModalShell
      label="文件结构"
      size="anchoredDialog"
      onDismiss={close}
      onPanelKeyDown={(event) => {
        if (
          event.nativeEvent.isComposing ||
          event.altKey ||
          event.ctrlKey ||
          event.metaKey
        )
          return;
        if (!rows.length) return;
        if (event.key === "ArrowDown" || event.key === "ArrowUp") {
          event.preventDefault();
          select(
            (index + rows.length + (event.key === "ArrowUp" ? -1 : 1)) %
              rows.length,
          );
        } else if (
          event.key === "Enter" &&
          event.target === field.current &&
          rows[index]
        ) {
          event.preventDefault();
          void go(rows[index]);
        }
      }}
    >
      <div className="flex min-w-0 flex-col gap-2 p-3 text-ui-sm">
        <div className="flex items-center justify-between">
          <strong className="truncate">
            {owner
              ? owner.name + " · " + (page?.items.length ?? 0) + " 个方法"
              : "文件结构"}
          </strong>
          <span role="status" className="text-ui-sm text-ink-subtle">
            {error ||
              (page
                ? `${rows.length} / ${page.items.length}${page.complete ? "" : " · 覆盖不完整"}`
                : "读取中…")}
          </span>
          <ActionButton tone="ghost" aria-label="关闭文件结构" onClick={close}>
            Esc
          </ActionButton>
        </div>
        <PageFilterSearch
          className="w-full"
          label="筛选文件结构"
          placeholder="搜索类、方法或字段"
          value={query}
          onChange={(value) => {
            change(value);
            select(0);
          }}
          inputProps={{
            ref: field,
            "aria-activedescendant": rows[index]
              ? "outline-" + index
              : undefined,
          }}
        />
        <div className="max-h-[52dvh] overflow-y-auto">
          {rows.map((item, i) => (
            <div key={i} ref={i === index ? chosen : undefined}>
              <ActionButton
                id={"outline-" + i}
                tone="menu"
                contentLayout="custom"
                className="flex w-full min-w-0 items-center gap-2 text-left aria-pressed:bg-(--color-selected)"
                aria-pressed={i === index}
                title={
                  caption(item) + (item.returns ? " → " + item.returns : "")
                }
                onMouseMove={() => select(i)}
                onClick={() => void go(item)}
              >
                <SymbolIcon item={item} depth={depths.get(item) ?? 0} />
                <span className="min-w-0 flex-1">
                  <span className="block whitespace-normal break-all">
                    {(key || !item.parentId) &&
                    !owner &&
                    item.owner &&
                    item.owner !== item.name
                      ? item.owner + " · "
                      : ""}
                    {caption(item)}
                  </span>
                  {!item.body && (
                    <span
                      className="block truncate font-mono text-ink-subtle"
                      data-hint={lines[item.line - 1]?.trim()}
                    >
                      {lines[item.line - 1]?.trim()}
                    </span>
                  )}
                </span>
                <span
                  className="max-w-28 truncate text-ink-subtle"
                  data-hint={item.returns ?? undefined}
                >
                  {item.returns}
                </span>
                <span
                  className="min-w-6 shrink-0 text-right text-ink-faint tabular-nums"
                  data-hint={"第 " + item.line + " 行"}
                >
                  {item.line}
                </span>
              </ActionButton>
            </div>
          ))}
          {page?.reason && (
            <p className="text-ui-sm text-ink-subtle">
              {page.reason === "limit" ? "结构条目达到上限" : page.reason}
            </p>
          )}
          {page?.complete && !rows.length && <p>没有匹配的文件结构</p>}
        </div>
        <small className="text-ui-sm text-ink-subtle">
          ↑ ↓ 选择 Enter 跳转 Esc 关闭
        </small>
      </div>
    </ModalShell>
  );
}

function SymbolIcon({ item, depth }: { item: Item; depth: number }) {
  const [letter, label, tone] = /method|function|constructor/i.test(item.kind)
    ? ["M", "方法", "method"]
    : /field|property|variable|constant/i.test(item.kind)
      ? ["F", "字段", "field"]
      : /interface|trait/i.test(item.kind)
        ? ["I", "接口", "interface"]
        : /class|struct/i.test(item.kind)
          ? ["C", "类", "type"]
          : [item.kind.slice(0, 1).toUpperCase(), item.kind, "other"];
  return (
    <span
      aria-hidden="true"
      data-hint={label}
      style={{ marginLeft: depth * 20 }}
      className={`code-symbol ${tone}`}
    >
      {letter}
    </span>
  );
}
