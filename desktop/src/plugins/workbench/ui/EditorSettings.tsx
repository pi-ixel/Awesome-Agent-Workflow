import { EditorIntelligence } from "./CodeIntelligenceSettings.tsx";
import { useState } from "react";
import { isRemoteProjectPath } from "../../../shared/panelPaths.ts";
import {
  SettingRow,
  SettingCard,
  IntegerSettingInput,
  settingsTextareaClass,
} from "../../../shared/ui/SettingsPageParts.tsx";
import {
  ActionButton,
  Listbox,
  ToggleSwitch,
} from "../../../shared/ui/controls.tsx";
import {
  useEditorPreferenceService,
  useEditorPreferences,
} from "./bindings/react.ts";
import { useWorkbenchUiValue } from "./bindings/layoutView.ts";

import { defaultEditorPreferences } from "../appearance/editorPreferences.ts";

const fonts = [
  { label: "Consolas（默认）", value: defaultEditorPreferences.fontFamily },
  {
    label: "JetBrains Mono",
    value: "'JetBrains Mono Variable', Consolas, monospace",
  },
  { label: "系统等宽", value: "monospace" },
  { label: "自定义", value: "" },
];

export function EditorSettings() {
  const service = useEditorPreferenceService();
  const root = useWorkbenchUiValue((state) => state.contextPath);
  const p = useEditorPreferences();
  const remote = useEditorPreferences(root);
  const [advanced, setAdvanced] = useState(false);
  const [customBase, setCustomBase] = useState<string>();
  const custom =
    customBase === p.fontFamily || !fonts.some((f) => f.value === p.fontFamily);
  const [error, report] = useState("");
  if (!service?.supports()) return null;
  const showRemote =
    service.supports("remoteAutoSave") && root && isRemoteProjectPath(root);
  const display =
    service.supports("font") ||
    service.supports("tabSize") ||
    service.supports("softWrap");
  function change(apply: () => void) {
    try {
      apply();
      report("");
    } catch {
      report("无法保存编辑器设置，请检查存储后重试。");
    }
  }
  function number(
    label: string,
    field: "fontSize" | "tabSize" | "autoSaveDelayMs",
    min: number,
    max: number,
    desc?: string,
  ) {
    const value = p[field];
    return (
      <SettingRow label={label} desc={desc}>
        <IntegerSettingInput
          label={label}
          key={value}
          value={value}
          min={min}
          max={max}
          round={Math.round}
          emptyValue={value}
          blurOnEnter
          onChange={(next) => change(() => service?.update({ [field]: next }))}
        />
      </SettingRow>
    );
  }
  return (
    <>
      <EditorIntelligence />
      {error && (
        <p role="alert" className="text-danger-ink">
          {error}
        </p>
      )}
      {(service.supports("autoSave") || service.supports("remoteAutoSave")) && (
        <SettingCard label="保存">
          {service.supports("autoSave") && (
            <SettingRow
              label="本地自动保存"
              desc="停止输入后自动保存，失焦或切换标签时立即保存。"
            >
              <ToggleSwitch
                label="本地自动保存"
                checked={p.autoSave}
                onChange={(autoSave) =>
                  change(() => service.update({ autoSave }))
                }
              />
            </SettingRow>
          )}
          {showRemote && root && (
            <SettingRow
              label="当前 SSH 项目自动保存"
              desc="默认手动保存。开启后仅对当前远程项目生效。"
            >
              <ToggleSwitch
                label="当前 SSH 项目自动保存"
                checked={remote.remoteAutoSave}
                onChange={(value) =>
                  change(() => service.setRemoteAutoSave(root, value))
                }
              />
            </SettingRow>
          )}
        </SettingCard>
      )}
      {display && (
        <SettingCard label="代码显示">
          {service.supports("font") && (
            <>
              <SettingRow
                label="代码字体"
                footer={
                  <div className="grid w-full min-w-0 gap-2">
                    {custom && (
                      <textarea
                        aria-label="自定义代码字体"
                        className={settingsTextareaClass}
                        key={p.fontFamily}
                        defaultValue={p.fontFamily}
                        maxLength={160}
                        rows={2}
                        spellCheck={false}
                        onKeyDown={(e) => {
                          if (
                            e.nativeEvent.isComposing ||
                            e.nativeEvent.keyCode === 229
                          )
                            return;
                          if (e.key === "Enter") {
                            e.preventDefault();
                            e.currentTarget.blur();
                          }
                        }}
                        onBlur={(event) => {
                          const input = event.currentTarget;
                          if (input.value === p.fontFamily) return;
                          change(() => {
                            // CSS 字体列表里的换行属于空白，存储层仅接收单行值。
                            const fontFamily = input.value
                              .replace(/[\r\n]+/g, " ")
                              .trim();
                            service.update({ fontFamily });
                            input.value = service.read().fontFamily;
                            setCustomBase(undefined);
                          });
                        }}
                      />
                    )}
                    <code
                      className="min-w-0 whitespace-pre-wrap text-ink [overflow-wrap:anywhere]"
                      style={{
                        fontFamily: p.fontFamily,
                        fontSize: p.fontSize,
                        lineHeight: 1.7,
                      }}
                    >
                      const sum = (a, b) =&gt; a + b;
                    </code>
                  </div>
                }
              >
                <Listbox
                  label="代码字体"
                  fullWidth
                  options={fonts}
                  value={custom ? "" : p.fontFamily}
                  onChange={(fontFamily) => {
                    if (!fontFamily) return setCustomBase(p.fontFamily);
                    change(() => {
                      service.update({ fontFamily });
                      setCustomBase(undefined);
                    });
                  }}
                />
              </SettingRow>
              {number("代码字号（px）", "fontSize", 8, 72)}
            </>
          )}
          {service.supports("softWrap") && (
            <SettingRow label="默认软换行" desc="只影响显示，不修改文件内容。">
              <ToggleSwitch
                label="默认软换行"
                checked={p.softWrap}
                onChange={(softWrap) =>
                  change(() => service.update({ softWrap }))
                }
              />
            </SettingRow>
          )}
        </SettingCard>
      )}
      {(service.supports("autoSave") || service.supports("tabSize")) && (
        <SettingCard label="高级">
          <ActionButton
            tone="ghost"
            className="px-4 py-2 text-ui-sm"
            aria-expanded={advanced}
            onClick={() => setAdvanced(!advanced)}
          >
            {advanced ? "收起高级设置" : "展开高级设置"}
          </ActionButton>
          {advanced && (
            <>
              {service.supports("autoSave") &&
                number(
                  "自动保存延迟（毫秒）",
                  "autoSaveDelayMs",
                  100,
                  600000,
                  "默认 3000 毫秒，连续输入时重新计时。",
                )}
              {service.supports("tabSize") &&
                number(
                  "默认缩进空格数",
                  "tabSize",
                  1,
                  16,
                  "未指定项目规则且无法从文件识别时使用。",
                )}
            </>
          )}
        </SettingCard>
      )}
    </>
  );
}
