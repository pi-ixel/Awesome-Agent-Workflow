import type { AgentRuntimeService } from "../agentRuntime/service.ts";
import type { CaptureHealth } from "./capture/captureHealth.ts";

/** 主窗口采集并交给独立诊断窗口的只读连接快照。 */
export interface AcpConnectionDiagnostic {
  readonly id: string;
  readonly state: "initializing" | "ready" | "failed" | "closing";
  readonly processHandle?: number;
  readonly sessions: readonly {
    readonly id: string;
    readonly running: boolean;
    readonly state: "ready" | "loading";
    readonly project?: { readonly id: string; readonly path: string };
  }[];
  readonly probe: AcpProbeResult | null;
}

export interface AcpProbeResult {
  readonly at: number;
  readonly status:
    "success" | "busy" | "unsupported" | "no-project" | "unavailable" | "error";
  readonly durationMs?: number;
  readonly message?: string;
}

export interface DiagnosticsStatus {
  now: number;
  droppedBatches: number;
  error: string | null;
  observing: boolean;
  debugLogging?: boolean;
  latestId: number;
}

export interface DiagnosticRecord {
  id: number;
  at: number;
  runId: string;
  source: string;
  level: string;
  channel: string;
  message: string;
  context: Record<string, unknown>;
  hasRaw?: boolean;
}

export type AcpRawDirection = "in" | "out";

/** Exact ACP protocol line and its owning connection, before parsing or redaction. */
export type AcpRawWriter = (
  line: string,
  connectionId: string,
  direction: AcpRawDirection,
) => void;

export interface DiagnosticsSnapshot {
  at: number;
  data: {
    connections?: readonly AcpConnectionDiagnostic[];
    agentRuntimes?: ReturnType<
      AgentRuntimeService["diagnostics"]
    >;
    runtime: {
      diagnosticScope?: string;
      sessionId?: string | null;
      workspacePath?: string;
      isActive?: boolean;
      listOnly?: boolean;
      agentCrashed?: string | null;
      busyReason?: string | null;
      [key: string]: unknown;
    }[];
    memory: MemorySample[];
    memorySamplingSupported: boolean;
    storage?: { bytes: number; projects: number };
    theme: string;
  };
}

import type { StorageRequest, StorageResponse } from "./capture/storageRegistry.ts";

export interface DiagnosticsReader {
  subscribeCaptureHealth?: (
    listener: (health: CaptureHealth) => void,
  ) => () => void;
  storage?: (request: StorageRequest) => Promise<StorageResponse>;
  onStorageCleaned?: (listener: () => void) => () => void;
  isNative(): boolean;
  status(): Promise<DiagnosticsStatus>;
  setDebugLogging?(enabled: boolean): Promise<boolean>;
  snapshot(): Promise<DiagnosticsSnapshot | null>;
  probeConnection(id: string): Promise<void>;
  resources(session?: DiagnosticSessionKey): Promise<ResourceSnapshot>;
  anomalies?(): Promise<ResourceAnomaliesSnapshot>;
  subscribeAnomalies?(
    listener: (summary: ResourceAnomalySummary) => void,
  ): () => void;
  ignoreAnomaly?(pid: number, birth: string): Promise<ResourceAnomalySummary>;
  killDescendant?(handle: number, pid: number, birth: string): Promise<void>;
  query(
    filters: Readonly<Record<string, unknown>>,
  ): Promise<DiagnosticRecord[]>;
  raw(id: number): Promise<string>;
  export(
    filters: Readonly<Record<string, unknown>>,
  ): Promise<number | null>;
}

export interface ResourceGroup {
  readonly id: string;
  readonly handle: number | null;
  readonly rootPid: number;
  readonly cpuPercent: number | null;
  readonly memoryBytes: number | null;
  readonly incomplete: boolean;
  readonly processes: readonly {
    readonly pid: number;
    readonly parentPid: number;
    readonly name: string;
    readonly cpuPercent: number | null;
    readonly memoryBytes: number | null;
  }[];
}
export interface ResourceSnapshot {
  readonly supported: boolean;
  readonly groups: readonly ResourceGroup[];
  readonly history: readonly { readonly at: number; readonly groups: readonly Omit<ResourceGroup, "processes">[] }[];
  readonly exited: readonly { readonly handle: number; readonly pid: number; readonly observedAt: number }[];
  readonly error: string | null;
  readonly collectionMs?: number | null;
  readonly desktopMemory?: DesktopMemoryPoint | null;
  readonly turnMemory?: DesktopTurnMemory | null;
}

export interface DiagnosticSessionKey {
  readonly scope: string;
  readonly sessionId: string;
}

export interface DesktopMemoryPoint {
  readonly at: number;
  readonly memory: {
    readonly total: number | null;
    readonly executable: number | null;
    readonly interface: number | null;
    readonly browser: number | null;
    readonly other: number | null;
  };
}

export interface DesktopTurnMemory {
  readonly session: DiagnosticSessionKey;
  readonly startedAt: number;
  readonly endedAt: number | null;
  readonly before: DesktopMemoryPoint | null;
  readonly peak: DesktopMemoryPoint | null;
  readonly hasOverlap: boolean;
}

export type ResourceAnomalyKind =
  | "handle_spike"
  | "process_burst"
  | "memory_pressure"
  | "idle_orphan_process";

export interface HostPressure {
  readonly totalHandles: number | null;
  readonly memoryTotalBytes: number | null;
  readonly memoryAvailBytes: number | null;
}

export interface AnomalyProcessDetail {
  readonly pid: number;
  readonly parentPid: number;
  readonly birth: string | null;
  readonly name: string;
  readonly commandLine: string | null;
  readonly handleCount: number | null;
  readonly memoryBytes: number | null;
  readonly cpuPercent: number | null;
  readonly isRoot: boolean;
}

export interface ResourceAnomaly {
  readonly id: string;
  readonly kind: ResourceAnomalyKind;
  readonly handle: number;
  readonly rootPid: number;
  readonly primaryPid: number;
  readonly primaryBirth: string;
  readonly primaryName: string;
  readonly commandLine: string | null;
  readonly handleCount: number;
  readonly handleRatePerSec: number | null;
  readonly memoryBytes: number;
  readonly childCount: number;
  readonly hostMemoryTotalBytes: number | null;
  readonly hostMemoryAvailBytes: number | null;
  readonly hostHandleCount: number | null;
  readonly durationSecs: number;
  readonly idleSecs: number | null;
  readonly killable: boolean;
  readonly processes: readonly AnomalyProcessDetail[];
}

export type ResourceAnomalySeverity = "warn" | "danger";

export interface ResourceOverview {
  readonly agentCount: number;
  readonly processCount: number;
  readonly totalHandles: number;
  readonly totalMemoryBytes: number;
  readonly desktopMemoryBytes: number | null;
  readonly desktopHandles: number | null;
  readonly host: HostPressure;
}

export interface ResourceAnomalySummary {
  readonly supported: boolean;
  readonly count: number;
  readonly severity: ResourceAnomalySeverity | null;
  readonly revision: number;
}

export interface ResourceAnomaliesSnapshot {
  readonly supported: boolean;
  readonly anomalies: readonly ResourceAnomaly[];
  readonly severity: ResourceAnomalySeverity | null;
  readonly overview?: ResourceOverview;
  readonly host: HostPressure;
  readonly revision: number;
}

export interface MemorySample {
  readonly at: number;
  readonly bytes: number;
}
