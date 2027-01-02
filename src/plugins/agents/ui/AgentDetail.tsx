import { useId, useState, type ReactNode } from "react";
import { BrandIcon } from "../../../shared/ui/BrandIcon.tsx";
import { ConfirmIconAction } from "../../../shared/ui/ConfirmIconAction.tsx";
import { Disclosure } from "../../../shared/ui/Disclosure.tsx";
import { IconButton } from "../../../shared/ui/IconButton.tsx";
import {
  SettingRow,
  settingsInputClass,
} from "../../../shared/ui/SettingsPageParts.tsx";
import {
  ActionButton,
  ProgressBar,
  Spinner,
} from "../../../shared/ui/controls.tsx";
import {
  ArrowDownToLineIcon,
  BotIcon,
  CheckIcon,
  FileIcon,
  LogInIcon,
  LogOutIcon,
  PlugIcon,
  RefreshIcon,
  StethoscopeIcon,
  TrashIcon,
  XIcon,
} from "../../../shared/ui/icons.tsx";
import type {
  AgentAccountControl,
  AgentExecutableConfiguration,
  AgentInstallControl,
} from "../configuration/types.ts";
import type { AgentProbeResult } from "../probe/types.ts";
import type { ConnectionTestResult } from "../types.ts";
import { hasPendingPath, type AgentRow } from "./agentRows.ts";
import { reportSummary } from "./protocolChecks.ts";

export function DetailHeader({
  icon,
  title,
  children,
}: {
  readonly icon: ReactNode;
  readonly title: string;
  readonly children?: ReactNode;
}) {
  return (
    <header className="flex min-h-13 items-center gap-2.5 border-b border-line px-4 py-2">
      {icon}
      <h4 className="min-w-0 flex-1 truncate text-ui-base font-semibold text-ink">
        {title}
      </h4>
      {children}
    </header>
  );
}

export function AgentIcon({ row }: { readonly row: AgentRow }) {
  return row.icon ? (
    <BrandIcon {...row.icon} />
  ) : (
    <BotIcon className="ui-icon-16 shrink-0 text-ink-mute" />
  );
}

/** 行内图标按钮：悬停提示缺省与名称相同。 */
function RowAction({
  label,
  hint = label,
  icon,
  isBusy = false,
  disabled = false,
  onClick,
}: {
  readonly label: string;
  readonly hint?: string;
  readonly icon: ReactNode;
  readonly isBusy?: boolean;
  readonly disabled?: boolean;
  readonly onClick: () => void;
}) {
  return (
    <IconButton
      iconSize="dialog"
      aria-label={label}
      data-hint={hint}
      disabled={disabled || isBusy}
      onClick={onClick}
    >
      {isBusy ? <Spinner className="ui-icon-16" /> : icon}
    </IconButton>
  );
}

function ErrorLine({ children }: { readonly children: ReactNode }) {
  return (
    <p role="alert" className="text-ui-caption text-danger-ink">
      {children}
    </p>
  );
}

/** 单行截断用 div：全局给 p 设了 text-wrap，会让截断失效。 */
function MonoLine({ children }: { readonly children: string }) {
  return (
    <div
      data-hint={children}
      className="min-w-0 truncate font-mono text-ui-caption text-ink-mute"
    >
      {children}
    </div>
  );
}

const megabytes = (bytes: number) => (bytes / 1024 / 1024).toFixed(0);

function progressLabel({
  phase,
  downloaded,
  total,
}: NonNullable<AgentInstallControl["progress"]>): string {
  if (phase === "unpacking") return "正在解包";
  if (phase === "verifying") return "正在试运行";
  if (downloaded === 0) return "正在连接";
  return total === null
    ? `${megabytes(downloaded)} MB`
    : `${megabytes(downloaded)} / ${megabytes(total)} MB`;
}

function InstallProgress({
  name,
  progress,
  onCancel,
}: {
  readonly name: string;
  readonly progress: NonNullable<AgentInstallControl["progress"]>;
  readonly onCancel: () => void;
}) {
  const isDownloading = progress.phase === "downloading";
  return (
    <div className="flex items-center gap-3">
      <ProgressBar
        label={`安装 ${name}`}
        value={isDownloading ? progress.downloaded : 1}
        max={isDownloading ? (progress.total ?? 0) : 1}
        className="h-1.5 min-w-0 flex-1"
      />
      <span className="shrink-0 text-ui-caption text-ink-mute tabular-nums">
        {progressLabel(progress)}
      </span>
      <RowAction
        label="取消安装"
        icon={<XIcon className="ui-icon-16" />}
        onClick={onCancel}
      />
    </div>
  );
}

/** 程序：装了没有、哪个版本、从哪来；没装能装，自己装的能更新和卸载。 */
function ProgramRow({
  name,
  configuration,
  isBusy,
  onRescan,
}: {
  readonly name: string;
  readonly configuration: AgentExecutableConfiguration;
  readonly isBusy: boolean;
  readonly onRescan: () => void;
}) {
  const [isConfirmingRemove, setIsConfirmingRemove] = useState(false);
  const { install, detectedPath, probing, error } = configuration;
  const progress = install?.progress;
  const canInstall = !!install && !progress && !detectedPath && !probing;
  const facts = detectedPath
    ? [configuration.version ?? "已安装", install?.message]
    : [
        progress
          ? "正在安装"
          : probing
            ? "检测中"
            : error || install
              ? "未安装"
              : "",
      ];
  return (
    <SettingRow
      label="程序"
      desc={facts.filter(Boolean).join(" · ")}
      footerAlign="start"
      footer={
        <div className="min-w-0 flex-1 space-y-1">
          {progress ? (
            <InstallProgress
              name={name}
              progress={progress}
              onCancel={() => install?.cancel()}
            />
          ) : detectedPath ? (
            <div className="flex min-w-0 items-baseline gap-2 text-ui-caption text-ink-mute">
              {configuration.from ? (
                <span className="shrink-0">{configuration.from}</span>
              ) : null}
              <MonoLine>{detectedPath}</MonoLine>
            </div>
          ) : canInstall ? (
            <p className="text-ui-caption text-ink-mute">
              {error ? `${error}，` : ""}可从 {install.source}下载
            </p>
          ) : error ? (
            <ErrorLine>{error}</ErrorLine>
          ) : null}
          {install?.error ? <ErrorLine>{install.error}</ErrorLine> : null}
        </div>
      }
    >
      {progress ? null : (
        <>
          {install?.remove ? (
            <>
              <RowAction
                label="更新到最新版"
                icon={<ArrowDownToLineIcon className="ui-icon-16" />}
                disabled={isBusy}
                onClick={() => void install.start()}
              />
              <ConfirmIconAction
                label="卸载"
                iconSize="dialog"
                icon={<TrashIcon className="ui-icon-16" />}
                disabled={isBusy}
                confirming={isConfirmingRemove}
                setConfirming={setIsConfirmingRemove}
                onConfirm={() => void install.remove?.()}
              />
            </>
          ) : null}
          <RowAction
            label="重新查找"
            icon={<RefreshIcon className="ui-icon-16" />}
            isBusy={probing}
            disabled={isBusy}
            onClick={onRescan}
          />
          {canInstall ? (
            <ActionButton
              tone="primary"
              size="dialog"
              onClick={() => void install.start()}
            >
              安装
            </ActionButton>
          ) : null}
        </>
      )}
    </SettingRow>
  );
}

function AccountRow({
  name,
  account,
}: {
  readonly name: string;
  readonly account: AgentAccountControl;
}) {
  const [isConfirming, setIsConfirming] = useState(false);
  return (
    <SettingRow
      label="账户"
      desc={
        account.isLoggingIn
          ? "在打开的窗口里完成登录"
          : account.isLoggedIn === undefined
            ? "没能确认是否已登录"
            : account.isLoggedIn
              ? ["已登录", account.name].filter(Boolean).join(" · ")
              : "未登录"
      }
      footerAlign="start"
      footer={
        account.error ? (
          <ErrorLine>{account.error}</ErrorLine>
        ) : isConfirming ? (
          <p className="text-ui-caption text-ink-mute">
            终端等其他地方用的 {name} 也会一起退出
          </p>
        ) : undefined
      }
    >
      {!account.isLoggedIn && account.login ? (
        <RowAction
          label="登录"
          icon={<LogInIcon className="ui-icon-16" />}
          isBusy={account.isLoggingIn}
          onClick={() => void account.login?.()}
        />
      ) : null}
      {account.logout ? (
        <ConfirmIconAction
          label="退出登录"
          iconSize="dialog"
          icon={<LogOutIcon className="ui-icon-16" />}
          confirming={isConfirming}
          setConfirming={setIsConfirming}
          onConfirm={() => {
            setIsConfirming(false);
            void account.logout?.();
          }}
        />
      ) : null}
    </SettingRow>
  );
}

function PathRow({
  row,
  configuration,
  disabled,
  onEdit,
  onApply,
}: {
  readonly row: AgentRow;
  readonly configuration: AgentExecutableConfiguration;
  readonly disabled: boolean;
  readonly onEdit: (value: string) => void;
  readonly onApply: () => void;
}) {
  const id = useId();
  const [isEdited, setIsEdited] = useState(false);
  return (
    <SettingRow
      label="路径"
      htmlFor={id}
      desc={row.mode === "sdk" ? "可填 .bat、.exe 或安装目录" : undefined}
    >
      <input
        id={id}
        aria-label={configuration.label}
        value={configuration.value}
        disabled={disabled}
        onChange={(event) => {
          setIsEdited(true);
          onEdit(event.currentTarget.value);
        }}
        placeholder={configuration.placeholder}
        className={`${settingsInputClass} font-mono`}
      />
      {row.isSelected && (isEdited || hasPendingPath(row)) ? (
        <RowAction
          label="应用到当前连接"
          icon={<CheckIcon className="ui-icon-16" />}
          disabled={disabled}
          onClick={onApply}
        />
      ) : null}
    </SettingRow>
  );
}

export interface AgentDiagnostics {
  /** 任何检测在进行时都不能再发起。 */
  readonly isBusy: boolean;
  /** 正在测试这一行的连接时的步骤。 */
  readonly connectionStep?: string;
  /** 正在自检这个 Agent 时的步骤。 */
  readonly probeStep?: string;
  readonly connection?: ConnectionTestResult;
  readonly report?: AgentProbeResult;
  readonly hasProject: boolean;
  readonly testConnection: () => void;
  readonly runCheck: () => void;
  readonly openReport: () => void;
}

function diagnosticsText(
  isSdk: boolean,
  { connectionStep, probeStep, report, hasProject }: AgentDiagnostics,
): string {
  const step = connectionStep ?? probeStep;
  if (step) return step;
  if (isSdk) return "";
  if (report) return report.ok ? reportSummary(report) : "自检失败";
  return hasProject ? "" : "打开项目后可做协议自检";
}

/** 检测：能不能连上、支持哪些能力。只留结论，完整报告点开看。 */
function DiagnosticsRow({
  isSdk,
  diagnostics,
}: {
  readonly isSdk: boolean;
  readonly diagnostics: AgentDiagnostics;
}) {
  const { connection, report, isBusy, hasProject } = diagnostics;
  return (
    <SettingRow
      label="检测"
      desc={diagnosticsText(isSdk, diagnostics)}
      footerAlign="start"
      footer={
        connection ? (
          <div role="status" className="min-w-0 flex-1 text-ui-caption">
            <p className={connection.ok ? "text-ok-ink" : "text-danger-ink"}>
              {connection.message}
            </p>
            {connection.stderr ? (
              <Disclosure
                summary="进程输出"
                defaultOpen={!connection.ok}
                className="mt-1 text-ink-mute"
              >
                <pre className="max-h-40 overflow-auto break-all whitespace-pre-wrap">
                  {connection.stderr}
                </pre>
              </Disclosure>
            ) : null}
          </div>
        ) : undefined
      }
    >
      {report && !isSdk ? (
        <RowAction
          label="查看自检报告"
          icon={<FileIcon className="ui-icon-16" />}
          onClick={diagnostics.openReport}
        />
      ) : null}
      <RowAction
        label={isSdk ? "检测 SDK" : "测试连接"}
        hint={
          isSdk
            ? "检测 SDK 本机服务与认证"
            : "测试连接：启动程序并完成握手，不需要项目"
        }
        icon={<PlugIcon className="ui-icon-16" />}
        isBusy={diagnostics.connectionStep !== undefined}
        disabled={isBusy}
        onClick={diagnostics.testConnection}
      />
      {isSdk ? null : (
        <RowAction
          label="协议自检"
          hint="协议自检：核对它支持哪些能力，不发起对话"
          icon={<StethoscopeIcon className="ui-icon-16" />}
          isBusy={diagnostics.probeStep !== undefined}
          disabled={isBusy || !hasProject}
          onClick={diagnostics.runCheck}
        />
      )}
    </SettingRow>
  );
}

/** 右侧详情：左侧选中的那个 Agent 的账户、程序、路径和检测。 */
export function AgentDetail({
  row,
  isSwitching,
  diagnostics,
  onEditPath,
  onRescan,
  onApply,
  headerAction,
  children,
}: {
  readonly row: AgentRow;
  readonly isSwitching: boolean;
  readonly diagnostics: AgentDiagnostics;
  readonly onEditPath: (value: string) => void;
  readonly onRescan: () => void;
  readonly onApply: () => void;
  readonly headerAction?: ReactNode;
  /** 自定义 Agent 的编辑表单。 */
  readonly children?: ReactNode;
}) {
  const { configuration } = row;
  const isSdk = row.mode === "sdk";
  return (
    <>
      <DetailHeader icon={<AgentIcon row={row} />} title={row.name}>
        {headerAction}
      </DetailHeader>
      {isSdk ? (
        <p className="border-b border-line px-4 py-3 text-ui-caption leading-relaxed text-ink-mute">
          切换时自动连接或启动本机服务。多目录项目需核对工作区，MCP
          工具按会话验证权限，不支持 SSH 项目。
        </p>
      ) : null}
      {children}
      <div>
        {configuration?.account ? (
          <AccountRow name={row.name} account={configuration.account} />
        ) : null}
        {configuration && !isSdk ? (
          <ProgramRow
            name={row.name}
            configuration={configuration}
            isBusy={isSwitching || diagnostics.isBusy}
            onRescan={onRescan}
          />
        ) : null}
        {configuration ? (
          <PathRow
            row={row}
            configuration={configuration}
            disabled={isSwitching || !!configuration.install?.progress}
            onEdit={onEditPath}
            onApply={onApply}
          />
        ) : null}
        {row.source === "discovered" ? (
          <SettingRow
            label="启动命令"
            footerAlign="start"
            footer={<MonoLine>{row.command}</MonoLine>}
          />
        ) : null}
        <DiagnosticsRow isSdk={isSdk} diagnostics={diagnostics} />
      </div>
    </>
  );
}
