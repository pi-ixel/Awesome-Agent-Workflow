import { Disclosure } from "../../../shared/ui/Disclosure.tsx";
import { useEffect, useState, type ReactNode } from "react";
import { ActionButton } from "../../../shared/ui/controls.tsx";
import { IconButton } from "../../../shared/ui/IconButton.tsx";
import {
  GlobeIcon,
  PencilIcon,
  PlusIcon,
  SettingsIcon,
} from "../../../shared/ui/icons.tsx";
import { ModalShell } from "../../../shared/ui/ModalShell.tsx";
import { dialogInputClass } from "../../../shared/ui/SettingsPageParts.tsx";
import { ConfirmationDialog } from "../../../shared/ui/ConfirmationDialog.tsx";
import type { GitAction } from "../../host/types.ts";
import type { ProjectGitQuery } from "../types.ts";
import { GitRowMenu } from "./GitRowMenu.tsx";

type Props = {
  execute: NonNullable<ProjectGitQuery["execute"]>;
  names: readonly string[];
  partial?: readonly string[];
  upstream?: string | null;
  empty: ReactNode;
  pending: boolean;
  error: string;
  info: string;
  reset: () => void;
  run: (a: GitAction, pushUrl?: string) => void;
};
type Editor = { existing: boolean; name: string; url: string };
const columns =
  "grid grid-cols-[max(9rem,23%)_minmax(0,1fr)_4rem] items-center gap-2 px-2";

export function RemotePanel({
  execute,
  names,
  partial,
  upstream,
  empty,
  run,
  pending,
  error,
  info,
  reset,
}: Props) {
  const [editor, edit] = useState<Editor>();
  const [remove, ask] =
    useState<Extract<GitAction, { kind: "removeRemote" | "remoteAddress" }>>();
  const [copyError, report] = useState(false);
  const tracked = names
    .filter((n) => upstream?.startsWith(n + "/"))
    .sort((a, b) => b.length - a.length)[0];
  function open(name = "", url = "") {
    reset();
    edit({ existing: !!name, name, url });
  }
  return (
    <div className="@container">
      <div className="flex items-center gap-2 py-3">
        <h2 className="text-ui-base font-semibold">远程仓库</h2>
        <span className="mr-auto text-ink-mute">{names.length}</span>
        <ActionButton
          size="compact"
          tone="secondary"
          onClick={() => open()}
          leadingIcon={<PlusIcon className="ui-icon-16" />}
        >
          新增远程
        </ActionButton>
      </div>
      {names.length > 0 ? (
        <div
          className={
            columns +
            " hidden h-8 border-y border-line bg-surface-subtle text-ink-mute @sm:grid"
          }
        >
          <span>名称</span>
          <span>仓库地址</span>
          <span className="text-right pr-2">操作</span>
        </div>
      ) : (
        empty
      )}
      {names.map((name) => (
        <RemoteLine
          key={name}
          name={name}
          current={name === tracked}
          execute={execute}
          open={open}
          remove={() => ask({ kind: "removeRemote", remote: name })}
          report={report}
        />
      ))}
      {!editor && error && (
        <p className="text-danger" role="alert">
          {error}
        </p>
      )}
      {copyError && (
        <p role="alert" className="text-danger">
          复制失败，请打开编辑窗口手动复制。
        </p>
      )}
      {!!partial?.length && (
        <div className="mt-4 space-y-2 rounded-control bg-surface-subtle p-3">
          <div className="flex items-center gap-2">
            <SettingsIcon className="ui-icon-16" />
            <b>部分克隆配置</b>
            <span className="text-ink-mute">只读</span>
          </div>
          {partial.map((value, i) => (
            <p key={i} className="break-all">
              {value}
            </p>
          ))}
          <p className="text-ink-mute">
            Git 用它按需获取文件内容。这里没有单独配置的远程地址，无需处理。
          </p>
        </div>
      )}
      {editor && (
        <EditorDialog
          draft={editor}
          names={names}
          close={() => {
            reset();
            edit(undefined);
          }}
          run={run}
          pending={pending}
          error={error}
          info={info}
          ask={ask}
        />
      )}
      {remove && (
        <ConfirmationDialog
          label="移除远程配置"
          title={
            remove.kind === "removeRemote" ? "移除远程仓库？" : "移除地址？"
          }
          confirmLabel="确认移除"
          onCancel={() => ask(undefined)}
          onConfirm={() => {
            ask(undefined);
            run(remove);
          }}
        >
          <p className="break-all">
            {remove.kind === "removeRemote"
              ? `将移除本地的 ${remove.remote} 配置和对应的远程跟踪分支。服务器上的仓库不受影响。`
              : `将移除 ${remove.remote} 的${remove.push ? "推送" : "拉取"}地址 ${remove.url}`}
          </p>
        </ConfirmationDialog>
      )}
    </div>
  );
}

function RemoteLine({
  name,
  current,
  execute,
  open,
  remove,
  report,
}: {
  name: string;
  current: boolean;
  execute: Props["execute"];
  open: (name: string, url: string) => void;
  remove: () => void;
  report: (error: boolean) => void;
}) {
  const [address, setAddress] = useState<string>();
  useEffect(() => {
    let live = true;
    void execute({
      kind: "remoteAddress",
      remote: name,
      step: "list",
      push: false,
      url: "",
    }).then(
      (r) => {
        if (live) setAddress(r.text.split(/\r?\n/)[0]?.trim() ?? "");
      },
      () => {
        if (live) setAddress("");
      },
    );
    return () => {
      live = false;
    };
  }, [name, execute]);
  const url = address === "地址已隐藏" ? "" : (address ?? "");
  const edit = () => open(name, url);
  return (
    <div
      onDoubleClick={edit}
      className={
        columns +
        " min-h-11 border-b border-line py-2 hover:bg-hover @max-sm:grid-cols-[minmax(0,1fr)_4rem] " +
        (current ? "bg-accent-ink/10" : "")
      }
    >
      <div className="flex min-w-0 items-center gap-1.5">
        <GlobeIcon className="ui-icon-16 shrink-0 text-ink-mute" />
        <b className="truncate" data-hint={name}>
          {name}
        </b>
        {current && (
          <span className="shrink-0 rounded-control bg-accent-ink/10 px-1 text-ui-xs text-accent-ink">
            当前跟踪
          </span>
        )}
      </div>
      <span
        className="truncate text-ink-soft @max-sm:row-start-2"
        data-hint={address}
      >
        {address === undefined ? "读取中…" : address || "无法读取拉取地址"}
      </span>
      <div
        className="flex items-center justify-end @max-sm:row-span-2"
        onDoubleClick={(e) => e.stopPropagation()}
      >
        <IconButton aria-label={"编辑 " + name} data-hint="编辑" onClick={edit}>
          <PencilIcon className="ui-icon-16" />
        </IconButton>
        <GitRowMenu
          label={name + " 更多操作"}
          entries={[
            {
              id: "copy",
              label: "复制仓库地址",
              disabled: !url,
              onSelect: () => {
                report(false);
                void navigator.clipboard
                  .writeText(url)
                  .catch(() => report(true));
              },
            },
            { id: "edit", label: "编辑", onSelect: edit },
            { type: "separator" },
            { id: "remove", label: "移除远程", danger: true, onSelect: remove },
          ]}
        />
      </div>
    </div>
  );
}

function EditorDialog({
  draft,
  names,
  close,
  run,
  pending,
  error,
  info,
  ask,
}: Pick<Props, "names" | "run" | "pending" | "error" | "info"> & {
  draft: Editor;
  close: () => void;
  ask: (a: Extract<GitAction, { kind: "remoteAddress" }>) => void;
}) {
  const [name, setName] = useState(draft.name);
  const [address, setAddress] = useState(draft.url);
  const [pushAddress, setPushAddress] = useState("");
  const separatePush = pushAddress.trim();
  const [extra, change] = useState("");
  const remote = name.trim(),
    url = address.trim();
  const duplicate = !draft.existing && names.includes(remote);
  const title = draft.existing ? "编辑远程" : "新增远程";
  const invalid = !remote || !url || duplicate || pending;
  return (
    <ModalShell
      label={title}
      onDismiss={() => {
        if (!pending) close();
      }}
    >
      <div className="space-y-4 overflow-auto p-5 text-ui-sm">
        <h2 className="text-ui-lg font-semibold">{title}</h2>
        <fieldset disabled={pending} className="grid min-w-0 gap-3">
          <label className="grid gap-1.5">
            远程名称
            <input
              className={dialogInputClass}
              value={name}
              readOnly={draft.existing}
              onChange={(e) => setName(e.target.value)}
              placeholder="例如 upstream"
            />
          </label>
          <label className="grid gap-1.5">
            仓库地址
            <input
              className={dialogInputClass}
              value={address}
              onChange={(e) => setAddress(e.target.value)}
              placeholder="HTTPS 或 SSH 地址"
            />
          </label>
          {duplicate && <p className="text-danger">远程名称已存在</p>}
          <Disclosure summary="高级选项" layout="row" className="space-y-2">
            <label className="grid gap-1.5">
              独立推送地址
              <input
                className={dialogInputClass}
                value={pushAddress}
                onChange={(e) => setPushAddress(e.target.value)}
                placeholder={
                  draft.existing ? "留空保留原推送配置" : "留空使用仓库地址"
                }
              />
            </label>
            {draft.existing && (
              <>
                <label className="grid gap-1.5">
                  其他地址
                  <input
                    className={dialogInputClass}
                    value={extra}
                    onChange={(e) => change(e.target.value)}
                    placeholder="填写需要单独管理的完整地址"
                  />
                </label>
                {[false, true].map((push) => {
                  const type = push ? "推送" : "拉取";
                  const a = {
                    kind: "remoteAddress",
                    remote,
                    push,
                    url: extra.trim(),
                  } as const;
                  return (
                    <div key={type} className="flex flex-wrap gap-1">
                      <ActionButton
                        size="compact"
                        tone="secondary"
                        onClick={() => run({ ...a, step: "list", url: "" })}
                      >
                        查看{type}地址
                      </ActionButton>
                      <ActionButton
                        size="compact"
                        tone="secondary"
                        disabled={!a.url}
                        onClick={() => run({ ...a, step: "add" })}
                      >
                        新增{type}地址
                      </ActionButton>
                      <ActionButton
                        size="compact"
                        tone="ghost"
                        disabled={!a.url}
                        onClick={() => ask({ ...a, step: "remove" })}
                      >
                        移除{type}地址
                      </ActionButton>
                    </div>
                  );
                })}
              </>
            )}
          </Disclosure>
        </fieldset>
        {error && (
          <p role="alert" className="break-all text-danger">
            {error}
          </p>
        )}
        {info && <p className="whitespace-pre-wrap break-all">{info}</p>}
        <div className="flex flex-wrap items-center justify-end gap-2">
          {draft.existing && (
            <ActionButton
              size="compact"
              tone="ghost"
              className="mr-auto"
              disabled={pending || url !== draft.url}
              onClick={() =>
                run({
                  kind: "remoteAddress",
                  remote,
                  step: "test",
                  url: "",
                  push: false,
                })
              }
            >
              测试连接
            </ActionButton>
          )}
          <ActionButton
            size="dialog"
            tone="secondary"
            disabled={pending}
            onClick={close}
          >
            取消
          </ActionButton>
          <ActionButton
            size="dialog"
            tone="primary"
            disabled={invalid || (url === draft.url && !separatePush)}
            onClick={() =>
              url === draft.url
                ? run({ kind: "pushUrl", remote, url: separatePush })
                : run(
                    { kind: "saveRemote", remote, url, edit: draft.existing },
                    separatePush,
                  )
            }
          >
            {pending ? "处理中…" : draft.existing ? "保存" : "添加远程"}
          </ActionButton>
        </div>
      </div>
    </ModalShell>
  );
}
