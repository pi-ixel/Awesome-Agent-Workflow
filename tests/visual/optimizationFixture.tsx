/* eslint-disable @typescript-eslint/require-await -- 界面替身保持真实异步端口形状。 */
import { createRoot } from "react-dom/client";
import { createStore } from "zustand";
import { OptimizationView } from "../../src/plugins/optimization/ui/OptimizationView.tsx";
import type {
  OptimizationService,
  OptimizationState,
} from "../../src/plugins/optimization/service.ts";
import type {
  OptimizationJob,
  VerificationPlan,
} from "../../src/plugins/optimization/types.ts";
import type { HostService } from "../../src/plugins/host/service.ts";
import type { AgentsService } from "../../src/plugins/agents/service.ts";
import type { OptimizationHost } from "../../src/contracts/optimization/types.ts";
import "../../src/shared/styles/index.css";

const global = window as unknown as Record<string, unknown>;
if (new URLSearchParams(location.search).has("native")) {
  const { createDesktopRuntime } =
    await import("../../src/bootstrap/bootstrap.ts");
  const { installDesktopWorkbench } =
    await import("../../src/bootstrap/installDesktopWorkbench.ts");
  const runtime = createDesktopRuntime(
    undefined,
    undefined,
    undefined,
    async (ctx) => {
      await installDesktopWorkbench(ctx);
      global.optimizationFixture = {
        service: ctx.optimization,
        host: ctx.host,
        agents: ctx.agents,
        project: ctx.project,
        workbench: ctx.workbench,
        acp: ctx.acpRuntime,
      };
      createRoot(document.getElementById("root")!).render(
        <div className="h-dvh">
          {new URLSearchParams(location.search).has("workbench") ? (
            <ctx.workbench.Window />
          ) : (
            <ctx.optimization.View />
          )}
        </div>,
      );
    },
    { startProjectBackground: false, appearanceRoot: document.documentElement },
  );
  await runtime.ready;
  global.optimizationShutdown = () => runtime.shutdown();
} else {
  const plan: VerificationPlan = {
    regression: "保留技能原有输出格式",
    tasks: [
      {
        id: "train",
        title: "覆盖常见边界条件",
        prompt: "生成常见边界条件测试",
        rubric: "用例可运行，输入和预期值明确",
        group: "training",
        checks: [
          {
            command: ["node", "-e", "require('node:assert').ok(true)"],
            timeoutMs: 60000,
          },
        ],
      },
      {
        id: "accept",
        title: "独立数据验证",
        prompt: "使用未见过的输入验证",
        rubric: "满足目标且保留输出格式",
        group: "acceptance",
        checks: [],
      },
    ],
  };
  const launch = { command: ["icode", "acp"], cwd: null, extraEnv: {} };
  const role = { agentId: "chrys", modelId: "m", launch };
  const job: OptimizationJob = {
    version: 1,
    id: "sample",
    createdAt: Date.now(),
    snapshot: {
      id: "sample",
      name: "test-design",
      original: "D:/skills/test-design",
      baseline: { path: "base/test-design", digest: "old" },
      material: { path: "material", digest: "empty" },
    },
    settings: {
      goal: "补齐边界条件覆盖，同时保持测试结构简洁可读",
      maxRounds: 3,
      repeats: 1,
      durationMinutes: null,
      roles: { optimizer: role, executor: role, evaluator: role },
    },
    plan,
    isPlanFrozen: true,
    agentVersions: {},
    status: "completed",
    stage: "查看对比并选择版本",
    error: null,
    rounds: [
      {
        number: 1,
        skill: { path: "candidate/test-design", digest: "new" },
        summary: "补充空输入与边界值检查，复用原有测试结构。",
      },
    ],
    results: [0, 1].flatMap((round) =>
      plan.tasks.map((task) => ({
        round,
        taskId: task.id,
        repeat: 0,
        passed: round > 0,
        regressionPassed: true,
        score: round ? 92 : 55,
        reason: "已核对生成的测试产物，结构与原有格式一致。",
        answer: "执行完成",
        workspace: { path: `workspace/${round}/${task.id}`, digest: "digest" },
        checks: [],
      })),
    ),
    logs: [
      {
        role: "optimizer",
        round: 1,
        text: "已补齐技能说明与参考资料，未修改验证标准。",
      },
    ],
    elapsedMs: 1000,
    activeSince: null,
    isApplied: false,
  };
  const skill = {
    name: "test-design",
    path: job.snapshot.original,
    source: "D:/skills",
    description: "生成可读的测试方案",
    revision: "rev",
    realPath: job.snapshot.original,
    isLink: false,
    kind: "directory",
    status: "正常",
    preview: "",
  };
  const state = createStore<OptimizationState>(() => ({
    jobs: [job],
    selectedId: null,
    draftTarget: null,
    error: null,
    isReady: true,
    isWorking: false,
    permission: null,
  }));
  const service = {
    state,
    View: () => null,
    select: (selectedId: string | null) => state.setState({ selectedId }),
    create: async () => {},
    plan: async () => {},
    savePlan: async () => {},
    start: async () => {},
    stop: async () => {},
    apply: async () => {},
    restore: async () => {},
    respondPermission: () => {},
    shortcut: () => {},
    onNavigate: () => () => {},
    shutdown: async () => {},
  } satisfies OptimizationService;
  const optimization = {
    models: async () => [{ id: "m", name: "默认模型", isDefault: true }],
    diff: async () => [
      {
        path: "SKILL.md",
        before: `# 测试设计\n${"旧版本长行内容".repeat(40)}\n只覆盖正常输入。`,
        after: `# 测试设计\n${"新版本长行内容".repeat(40)}\n覆盖空输入、最大值与越界输入。`,
        isBinary: false,
      },
    ],
  } as unknown as OptimizationHost;
  const host = {
    optimization,
    skills: { library: { list: async () => ({ entries: [skill] }) } },
    dialogs: { pickDirectory: async () => "D:/examples" },
    files: { openInFileManager: async () => {} },
  } as unknown as HostService;
  const adapter = {
    id: "chrys",
    displayName: "iCode",
    skillLibrary: "icode",
    skillIsolation: {},
  };
  const agents = {
    listBuiltins: () => [adapter],
    resolve: () => adapter,
    buildLaunch: () => launch,
  } as unknown as AgentsService;
  global.optimizationFixture = { service, host, agents };
  createRoot(document.getElementById("root")!).render(
    <div className="h-dvh">
      <OptimizationView
        service={service}
        host={host}
        agents={agents}
        projects={() => []}
        toolPaths={() => ({})}
        currentModel={() => "m"}
        notify={(message) => {
          global.optimizationError = message;
        }}
      />
    </div>,
  );
}
