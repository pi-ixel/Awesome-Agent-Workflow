import {
  GitDialogHeader,
  GitConfirmationDialog,
  GitField,
} from "./GitDialog.tsx";
import { useGitFilters } from "./useGitFilters.ts";
import { GitListHeader, GitListActions } from "./GitList.tsx";
import { Disclosure } from "../../../shared/ui/Disclosure.tsx";
import { useEffect, useState, type ReactNode } from "react";
import { ActionButton } from "../../../shared/ui/controls.tsx";
import { IconButton } from "../../../shared/ui/IconButton.tsx";
import {
  CloudIcon,
  PencilIcon,
  SettingsIcon,
} from "../../../shared/ui/icons.tsx";
import { ModalShell } from "../../../shared/ui/ModalShell.tsx";
import { dialogInputClass } from "../../../shared/ui/SettingsPageParts.tsx";

import type { GitAction } from "../../host/types.ts";
import type { ProjectGitQuery } from "../types.ts";
import { GitRowMenu } from "./GitRowMenu.tsx";

type Props = {
  inline: boolean;
  refreshing: boolean;
  refresh: () => void;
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

function editableUrl(address?: string) {
  return address === "地址已隐藏" ? "" : (address ?? "");
}

export function RemotePanel({
  inline,
  refreshing,
  refresh,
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
  const [editor, edit] = useState<string>();
  const [remove, ask] =
    useState<Extract<GitAction, { kind: "removeRemote" | "remoteAddress" }>>();
  const [copyError, report] = useState(false);
  const tracked = names
    .filter((n) => upstream?.startsWith(n + "/"))
    .sort((a, b) => b.length - a.length)[0];
  function open(name = "") {
    reset();
    edit(name);
  }
  const filter = useGitFilters("remote", inline);
  const [addresses, save] = useState<ReadonlyMap<string, string>>(new Map());
  useEffect(() => {
    if (!names.length) return;
    let active = true;
    // 在列表层读取，筛选不卸载读取任务，也不会因清除条件再次访问 Git。
    void Promise.all(
      names.map(async (name) => {
        const address = await execute({
          kind: "remoteAddress",
          remote: name,
          step: "list",
          push: false,
          url: "",
        }).then(
          (r) => r.text.split(/\r?\n/)[0]?.trim() ?? "",
          () => "",
        );
        return [name, address] as const;
      }),
    ).then((entries) => {
      if (active) save(new Map(entries));
    });
    return () => {
      active = false;
    };
  }, [names, execute]);
  const waitingForAddress =
    filter.filters[1].trim() !== "" &&
    names.some((name) => !addresses.has(name));
  const visible = names.filter((name) =>
    filter.matches(name, addresses.get(name) ?? ""),
  );
  return (
    <div className="@container">
      <GitListActions
        inline={inline}
        label="新增远程"
        disabled={pending || refreshing}
        refresh={refresh}
        add={() => open()}
      />
      <GitListHeader
        columns={columns}
        labels={["名称", "仓库地址"]}
        filter={filter}
        count={visible.length}
        total={names.length}
        values={(i) => names.map((n) => (i ? (addresses.get(n) ?? "") : n))}
      />
      {!names.length && empty}
      {waitingForAddress && !visible.length && (
        <span role="status" className="text-ink-mute">
          正在读取仓库地址…
        </span>
      )}
      {!waitingForAddress && !!names.length && !visible.length && (
        <p className="py-3 text-ink-mute">未找到匹配的远程仓库</p>
      )}
      {visible.map((name) => (
        <RemoteLine
          key={name}
          name={name}
          current={name === tracked}
          address={addresses.get(name)}
          open={open}
          remove={() => ask({ kind: "removeRemote", remote: name })}
          report={report}
        />
      ))}
      {editor === undefined && error && (
        <p className="text-danger" role="alert">
          {error}
        </p>
      )}
      {copyError && (
        <p role="alert" className="text-danger">
          复制失败，请打开编辑窗口手动复制。
        </p>
      )}
      {!filter.active && !!partial?.length && (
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
      {editor !== undefined && (
        <EditorDialog
          draft={{
            existing: !!editor,
            name: editor,
            url: editableUrl(addresses.get(editor)),
          }}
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
        <GitConfirmationDialog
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
        </GitConfirmationDialog>
      )}
    </div>
  );
}

function RemoteLine({
  name,
  current,
  address,
  open,
  remove,
  report,
}: {
  name: string;
  current: boolean;
  address?: string;
  open: (name: string) => void;
  remove: () => void;
  report: (error: boolean) => void;
}) {
  const url = editableUrl(address);
  const edit = () => open(name);
  return (
    <div
      onDoubleClick={edit}
      className={
        columns +
        " min-h-9 border-b border-line py-0.5 hover:bg-hover @max-sm:grid-cols-[minmax(0,1fr)_4rem] " +
        (current ? "bg-accent-ink/10" : "")
      }
    >
      <div className="flex min-w-0 items-center gap-1.5">
        <CloudIcon className="ui-icon-16 shrink-0 text-ink-mute" />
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
  // 地址可能晚于编辑器返回。只在用户没有输入过时跟随读取结果。
  const [typedAddress, setAddress] = useState<string>();
  const address = typedAddress ?? draft.url;
  const [pushAddress, setPushAddress] = useState("");
  const separatePush = pushAddress.trim();
  const [extra, change] = useState("");
  const remote = name.trim(),
    url = address.trim();
  const duplicate = !draft.existing && names.includes(remote);
  const title = draft.existing ? "编辑远程" : "新增远程";
  const pushOnly = draft.existing && url === draft.url;
  const invalid =
    !remote || duplicate || pending || (pushOnly ? !separatePush : !url);
  return (
    <ModalShell
      size="dialog"
      label={title}
      onDismiss={() => {
        if (!pending) close();
      }}
    >
      <div className="space-y-4 overflow-auto p-5 text-ui-sm">
        <GitDialogHeader title={title} close={close} pending={pending} />
        <fieldset disabled={pending} className="grid min-w-0 gap-3">
          <GitField label="远程名称">
            <input
              aria-label="远程名称"
              className={dialogInputClass}
              value={name}
              readOnly={draft.existing}
              onChange={(e) => setName(e.target.value)}
              placeholder="例如 upstream"
            />
          </GitField>
          <GitField label="仓库地址">
            <input
              aria-label="仓库地址"
              className={dialogInputClass}
              value={address}
              onChange={(e) => setAddress(e.target.value)}
              placeholder="HTTPS 或 SSH 地址"
            />
          </GitField>
          {duplicate && <p className="text-danger">远程名称已存在</p>}
          <Disclosure summary="高级选项" layout="row" className="space-y-2">
            <GitField label="独立推送地址">
              <input
                aria-label="独立推送地址"
                className={dialogInputClass}
                value={pushAddress}
                onChange={(e) => setPushAddress(e.target.value)}
                placeholder={
                  draft.existing ? "留空保留原推送配置" : "留空使用仓库地址"
                }
              />
            </GitField>
            {draft.existing && (
              <>
                <GitField label="其他地址">
                  <input
                    aria-label="其他地址"
                    className={dialogInputClass}
                    value={extra}
                    onChange={(e) => change(e.target.value)}
                    placeholder="填写需要单独管理的完整地址"
                  />
                </GitField>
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
            disabled={invalid}
            onClick={() =>
              pushOnly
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
