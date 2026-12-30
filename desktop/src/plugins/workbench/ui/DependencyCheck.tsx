import { useState } from "react";
import type { WorkbenchService } from "../service.ts";
import {
  SettingRow,
  SegmentedControl,
  settingsInputClass,
} from "../../../shared/ui/SettingsPageParts.tsx";
import { ActionButton } from "../../../shared/ui/controls.tsx";

type Tools = NonNullable<WorkbenchService["editorTools"]>;
type Ecosystem = Parameters<Tools["validCoordinate"]>[0];
const examples = {
  maven: ["本地 Maven 仓库根目录", "org.example:demo:1.0"],
  node: ["项目的 node_modules 目录", "@org/package"],
  cargo: ["存放 .crate 文件的缓存目录", "serde@1.0.0"],
} as const;

export function DependencyCheck({
  tools,
  token,
  busy,
  pending,
  setPending,
}: {
  tools: Tools;
  token: string;
  busy: boolean;
  pending: boolean;
  setPending: (controller?: AbortController) => void;
}) {
  const [tool, setTool] = useState<Ecosystem>("maven");
  const [name, setName] = useState("");
  const [message, setMessage] = useState("");
  const [directory, example] = examples[tool];
  const allowed = tools.validCoordinate(tool, name);
  async function check() {
    if (!allowed || busy || token !== tools.getSnapshot()) return;
    const controller = new AbortController();
    setPending(controller);
    setMessage("");
    try {
      const result = await tools.request(
        { action: "read-dependency", tool, dependency: name },
        controller.signal,
      );
      if (controller.signal.aborted || !result || tools.getSnapshot() !== token)
        return;
      const text = result.found.length
        ? "已找到 " + result.found.join("、")
        : "未确认匹配文件";
      setMessage(
        text + (result.incomplete ? "（部分文件或目录不可核实）" : ""),
      );
    } catch {
      if (!controller.signal.aborted)
        setMessage("无法核对，请检查本地目录或项目授权。");
    } finally {
      if (!controller.signal.aborted) setPending(undefined);
    }
  }
  return (
    <SettingRow
      label="本地依赖"
      desc="每次只检查所选目录中的文件名、类型与大小，不读取内容或校验包版本。"
      footer={
        <div className="flex w-full flex-col gap-2">
          <div className="flex items-center gap-2">
            <input
              className={settingsInputClass}
              value={name}
              maxLength={192}
              autoComplete="off"
              aria-label="依赖坐标或包名"
              placeholder={example}
              disabled={busy}
              onChange={(e) => {
                setName(e.target.value);
                setMessage("");
              }}
            />
            <ActionButton
              size="regular"
              tone="secondary"
              disabled={!allowed || busy}
              onClick={() => void check()}
            >
              选择目录核对
            </ActionButton>
          </div>
          <div role="status" className="text-ui-sm text-ink-subtle">
            {pending
              ? "等待选择目录…"
              : message ||
                (name && !allowed
                  ? "请输入有效的坐标或包名，例如 " + example
                  : "请选择" + directory)}
          </div>
        </div>
      }
    >
      <SegmentedControl
        groupLabel="依赖类型"
        value={tool}
        options={[
          { value: "maven", label: "Maven" },
          { value: "node", label: "Node.js" },
          { value: "cargo", label: "Cargo" },
        ]}
        onChange={(next: Ecosystem) => {
          if (!busy && next !== tool) {
            setTool(next);
            setName("");
            setMessage("");
          }
        }}
      />
    </SettingRow>
  );
}
