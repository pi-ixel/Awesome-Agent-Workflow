import { DependencyCheck } from "./DependencyCheck.tsx";
import { useEffect, useState, useSyncExternalStore } from "react";
import {
  SettingCard,
  SettingRow,
} from "../../../shared/ui/SettingsPageParts.tsx";
import { ActionButton } from "../../../shared/ui/controls.tsx";
import type { WorkbenchService } from "../service.ts";
import { useEditorTools } from "./bindings/react.ts";

type Tools = NonNullable<WorkbenchService["editorTools"]>;
type Tool = Parameters<Tools["chooseInstallation"]>[0];
type Environment = Awaited<ReturnType<Tools["probe"]>>;
const labels: Record<Tool, string> = {
  jdk: "JDK",
  maven: "Maven",
  node: "Node.js",
  prettier: "Prettier",
  cargo: "Cargo",
  rustfmt: "rustfmt",
};

export function EnvironmentSettings() {
  const tools = useEditorTools();
  return tools ? <BoundEnvironment tools={tools} /> : null;
}

export function BoundEnvironment({ tools }: { tools: Tools }) {
  const token = useSyncExternalStore(tools.subscribe, tools.getSnapshot);
  const [version, refresh] = useState(0);
  if (!token) return null;
  return (
    <Environment
      key={JSON.stringify([token, version])}
      tools={tools}
      token={token}
      reload={() => refresh((n) => n + 1)}
    />
  );
}

function Environment({
  tools,
  reload,
  token,
}: {
  tools: Tools;
  reload: () => void;
  token: string;
}) {
  const [snapshot, setSnapshot] = useState<Environment | "failed">();
  const [expanded, expand] = useState(false);
  const [busy, setBusy] = useState<{
    tool: Tool | "dependency";
    controller: AbortController;
  }>();
  const [notes, setNotes] = useState<Partial<Record<Tool, string>>>({});
  useEffect(() => () => busy?.controller.abort(), [busy]);
  useEffect(() => {
    const probe = new AbortController();
    void tools.probe(probe.signal).then(
      (value) => {
        if (!probe.signal.aborted) setSnapshot(value);
      },
      () => {
        if (!probe.signal.aborted) setSnapshot("failed");
      },
    );
    return () => {
      probe.abort();
    };
  }, [tools]);

  async function inspect(tool: Tool) {
    if (busy || token !== tools.getSnapshot()) return;
    const controller = new AbortController();
    setBusy({ tool, controller });
    let note = "";
    try {
      const result = await tools.chooseInstallation(tool, controller.signal);
      if (!result) return;
      note =
        result.status === "candidate"
          ? "所选目录包含入口文件"
          : {
              incomplete: "目录信息不完整，无法核实入口",
              missing: "所选目录中没有找到入口",
              unsafe: "目录或入口包含链接，无法核实",
            }[result.status];
    } catch {
      note = "无法核对，请选择本地非链接目录";
    } finally {
      if (!controller.signal.aborted) {
        if (note) setNotes((old) => ({ ...old, [tool]: note }));
        setBusy(undefined);
      }
    }
  }

  const data = snapshot === "failed" ? undefined : snapshot;
  const detected = data?.detected;
  const toolsFound = (Object.keys(labels) as Tool[])
    .filter((name) => detected?.[name])
    .map((name) => labels[name]);
  return (
    <SettingCard label="项目开发环境">
      <SettingRow
        label="根目录配置"
        desc={
          !snapshot
            ? "正在识别本地环境…"
            : !data
              ? "环境识别失败，请检查工作区授权。"
              : (data.manifests.join("、") || "未识别到支持的配置文件") +
                (data.partial ? "（部分目录或文件未能核实）" : "")
        }
      >
        <ActionButton
          size="regular"
          tone="secondary"
          disabled={!snapshot || !!busy}
          onClick={reload}
        >
          重新识别
        </ActionButton>
      </SettingRow>
      {data && (
        <>
          <SettingRow
            label="工具入口"
            desc={
              (toolsFound.length
                ? "发现 " + toolsFound.join("、") + "。"
                : "没有发现工具入口。") +
              "仅核对文件，不运行工具或下载依赖。手动核对结果仅在本页显示。"
            }
          >
            <ActionButton
              size="regular"
              tone="secondary"
              disabled={!!busy}
              onClick={() => expand(!expanded)}
              aria-expanded={expanded}
            >
              {expanded ? "收起" : "核对目录"}
            </ActionButton>
          </SettingRow>
          {expanded &&
            (Object.keys(labels) as Tool[]).map((tool) => {
              const from = detected?.[tool];
              const source = from === "project" ? "项目目录" : from;
              return (
                <SettingRow
                  key={tool}
                  label={labels[tool]}
                  desc={[
                    source ? "自动识别自 " + source : "未自动识别",
                    notes[tool],
                  ]
                    .filter(Boolean)
                    .join(" · ")}
                >
                  <ActionButton
                    size="regular"
                    tone="secondary"
                    disabled={!!busy}
                    aria-label={"核对 " + labels[tool] + " 目录"}
                    onClick={() => void inspect(tool)}
                  >
                    {busy?.tool === tool ? "核对中…" : "选择目录"}
                  </ActionButton>
                </SettingRow>
              );
            })}
        </>
      )}
      {expanded && data && (
        <DependencyCheck
          tools={tools}
          token={token}
          busy={!!busy}
          pending={busy?.tool === "dependency"}
          setPending={(controller) =>
            setBusy(controller ? { tool: "dependency", controller } : undefined)
          }
        />
      )}
    </SettingCard>
  );
}
