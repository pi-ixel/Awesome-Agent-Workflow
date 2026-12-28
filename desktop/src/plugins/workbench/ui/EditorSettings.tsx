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

import { IconButton } from "../../../shared/ui/IconButton.tsx";
import {
  ChevronDownIcon,
  ChevronRightIcon,
  MinusIcon,
  PlusIcon,
} from "../../../shared/ui/icons.tsx";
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
  const [previewSize, setPreviewSize] = useState<number>();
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
  function stepSize(delta: 1 | -1) {
    change(() => {
      if (!service) return;
      const fontSize = Math.min(
        72,
        Math.max(8, service.read().fontSize + delta),
      );
      service.update({ fontSize });
    });
  }
  function number(
    label: string,
    field: "tabSize" | "autoSaveDelayMs",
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
                  custom && (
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
                  )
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
              <SettingRow
                label="代码字号（px）"
                footer={
                  <code
                    aria-label="代码字体预览"
                    className="mt-1 block max-h-64 min-w-0 w-full overflow-auto whitespace-pre rounded-control border border-line bg-base px-4 py-3 text-ink"
                    style={{
                      fontFamily: p.fontFamily,
                      fontSize: previewSize ?? p.fontSize,
                      lineHeight: 1.75,
                    }}
                  >
                    <span className="hljs-comment">
                      // 区分相似字符：0 O 1 l I
                    </span>
                    {"\n"}
                    <span className="hljs-keyword">String</span>{" "}
                    <span className="hljs-title">userLabel</span>(int id) {"{"}
                    {"\n"}
                    {"    "}
                    <span className="hljs-keyword">return</span> id &gt;{" "}
                    <span className="hljs-number">0</span> ?{" "}
                    <span className="hljs-string">"用户 "</span> + id :{" "}
                    <span className="hljs-string">"访客"</span>;{"\n"}
                    {"}"}
                  </code>
                }
              >
                <div
                  className="inline-flex items-center rounded-control border border-line-strong bg-base p-0.5 focus-within:border-focus-ring [&_input]:max-w-14 [&_input]:appearance-none [&_input]:border-0 [&_input::-webkit-inner-spin-button]:appearance-none"
                  onInput={(event) => {
                    const target = event.target;
                    if (target instanceof HTMLInputElement)
                      setPreviewSize(
                        target.validity.valid && target.value
                          ? target.valueAsNumber
                          : undefined,
                      );
                  }}
                  onBlur={() => setPreviewSize(undefined)}
                >
                  <IconButton
                    iconSize="standard"
                    aria-label="减小字号"
                    disabled={(previewSize ?? p.fontSize) <= 8}
                    onClick={() => stepSize(-1)}
                  >
                    <MinusIcon />
                  </IconButton>
                  <IntegerSettingInput
                    key={p.fontSize}
                    label="代码字号（px）"
                    value={p.fontSize}
                    min={8}
                    max={72}
                    emptyValue={p.fontSize}
                    round={Math.round}
                    blurOnEnter
                    onChange={(fontSize) =>
                      change(() => service.update({ fontSize }))
                    }
                  />
                  <IconButton
                    iconSize="standard"
                    aria-label="增大字号"
                    disabled={(previewSize ?? p.fontSize) >= 72}
                    onClick={() => stepSize(1)}
                  >
                    <PlusIcon />
                  </IconButton>
                </div>
              </SettingRow>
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
        <div className="border-b border-line bg-surface">
          <ActionButton
            tone="ghost"
            align="start"
            className="w-full px-4 py-3 text-ui-base"
            leadingIcon={
              advanced ? (
                <ChevronDownIcon className="ui-icon-14" />
              ) : (
                <ChevronRightIcon className="ui-icon-14" />
              )
            }
            aria-label={advanced ? "收起高级设置" : "展开高级设置"}
            aria-expanded={advanced}
            onClick={() => setAdvanced(!advanced)}
          >
            高级设置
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
        </div>
      )}
    </>
  );
}
