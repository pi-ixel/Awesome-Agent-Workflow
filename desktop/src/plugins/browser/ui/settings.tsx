import { useState } from "react";
import type { BrowserTab } from "../../../contracts/browser/types.ts";
import type { HostService } from "../../host/service.ts";
import {
  SettingCard,
  SettingRow,
  settingsNumberInputClass,
} from "../../../shared/ui/SettingsPageParts.tsx";
import { ActionButton, ToggleSwitch } from "../../../shared/ui/controls.tsx";
import { useBrowserAgentControl } from "./agentControl.ts";

export interface BrowserSettingsSession {
  readonly activeTab: BrowserTab | null;
  readonly hasReadyTab: boolean;
  readonly refresh: () => Promise<void>;
  readonly restore: {
    readonly enabled: boolean;
    readonly isSaving: boolean;
    readonly toggle: (enabled: boolean) => Promise<void>;
    readonly flush?: () => Promise<void>;
  };
}

export function BrowserViewSettings({
  host,
  sessionId,
  browser,
}: {
  readonly host: HostService["browser"];
  readonly sessionId?: string;
  readonly browser?: BrowserSettingsSession;
}) {
  const [width, setWidth] = useState("1280");
  const [height, setHeight] = useState("720");
  const [error, setError] = useState<string>();
  const tab =
    browser?.activeTab?.lifecycle === "ready" ? browser.activeTab : null;

  function applyViewport(useCustomSize: boolean) {
    if (!sessionId || !tab) return;
    void (
      useCustomSize
        ? host.setViewport(sessionId, tab.tabId, Number(width), Number(height))
        : host.clearViewport(sessionId, tab.tabId)
    )
      .then(() => setError(undefined))
      .catch((cause) => setError(String(cause)));
  }

  return (
    <SettingCard label="标签与视口">
      <SettingRow
        label="重启后恢复标签"
        desc={
          browser
            ? "恢复当前浏览器会话中的网页标签。"
            : "打开内嵌浏览器后可设置该会话的标签恢复。"
        }
      >
        <ToggleSwitch
          label="重启后恢复标签"
          checked={browser?.restore.enabled ?? false}
          pending={browser?.restore.isSaving}
          disabled={!browser}
          onChange={(enabled) => {
            void browser?.restore.toggle(enabled);
          }}
        />
      </SettingRow>
      <SettingRow
        label="自定义视口"
        desc={
          tab
            ? "设置当前网页的显示宽高（像素），用于预览不同尺寸下的排版。"
            : "先在右侧浏览器打开一个网页标签，再调整网页的显示宽高（像素）。"
        }
        footerAlign="start"
        footer={
          <div className="flex flex-wrap items-center gap-2">
            <label className="flex items-center gap-2 text-ui-sm">
              宽
              <input
                type="number"
                aria-label="自由视口宽"
                value={width}
                disabled={!tab}
                onChange={(event) => setWidth(event.currentTarget.value)}
                className={`${settingsNumberInputClass} w-20`}
              />
            </label>
            <label className="flex items-center gap-2 text-ui-sm">
              高
              <input
                type="number"
                aria-label="自由视口高"
                value={height}
                disabled={!tab}
                onChange={(event) => setHeight(event.currentTarget.value)}
                className={`${settingsNumberInputClass} w-20`}
              />
            </label>
            <ActionButton
              tone="secondary"
              size="compact"
              disabled={!tab || !(Number(width) > 0 && Number(height) > 0)}
              onClick={() => applyViewport(true)}
            >
              应用
            </ActionButton>
            <ActionButton
              tone="secondary"
              size="compact"
              disabled={!tab}
              onClick={() => applyViewport(false)}
            >
              跟随容器
            </ActionButton>
          </div>
        }
      />
      {error && (
        <p role="alert" className="text-ui-sm text-danger-ink">
          {error}
        </p>
      )}
    </SettingCard>
  );
}

export function BrowserAgentControlSettings({
  host,
}: {
  readonly host: HostService["browser"];
}) {
  const control = useBrowserAgentControl(host);
  return (
    <SettingCard label="内嵌浏览器">
      <SettingRow
        label="Agent 浏览器控制"
        desc="开关对所有 Agent 生效，重启后保留选择。关闭会立即撤销已有授权，开启后在新建或重连会话时注册。"
        footer={
          <p className="text-ui-caption text-ink-mute">
            AI 操作页面时会显示“我来接管”；接管立即生效，AI 正常结束后自动交还。
          </p>
        }
        footerAlign="start"
      >
        <ToggleSwitch
          label="Agent 浏览器控制"
          checked={control.enabled === true}
          pending={control.pending}
          disabled={control.enabled === null || !control.available}
          onChange={control.change}
        />
      </SettingRow>
      {control.error && (
        <p role="alert" className="text-xs text-danger-ink">
          {control.error}
        </p>
      )}
    </SettingCard>
  );
}
