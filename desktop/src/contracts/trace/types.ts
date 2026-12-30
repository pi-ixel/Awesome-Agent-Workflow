export interface TraceTarget {
  agentId?: string;
  cwd: string;
  sessionId: string;
}
export interface TraceSource {
  name: string;
  size: number;
  created: string | null;
  modified: string | null;
  meta?: {
    agentType?: string;
    description?: string;
    status?: string;
    startTime?: number;
    endTime?: number;
    nestedAgentDepth?: number;
  } | null;
}
export interface Block {
  type: string;
  index: number;
  id?: string;
  name?: string;
  tool_use_id?: string;
  is_error?: boolean;
  path?: string;
  title?: string;
  agentId?: string;
  writeType?: string;
  added?: number;
  removed?: number;
  bytes?: number;
}
export interface RecordSummary {
  at: number;
  fingerprint: string;
  type: string;
  subtype?: string;
  timestamp?: string;
  uuid?: string;
  parentUuid?: string;
  logicalParentUuid?: string;
  promptId?: string;
  isUserPrompt?: boolean;
  isCompactSummary?: boolean;
  isVisibleInTranscriptOnly?: boolean;
  isSidechain?: boolean;
  title?: string;
  messageId?: string;
  model?: string;
  _cac_providerId?: string;
  blocks?: Block[];
  usage?: {
    input_tokens?: number;
    output_tokens?: number;
    cache_read_input_tokens?: number;
    cache_creation_input_tokens?: number;
  };
  message_id?: string;
  tool_use_id?: string;
  agent_id?: string;
  request_seq?: number;
  duration_ms?: number;
  ttft_ms?: number;
  retry_count?: number;
  context_usage_percent?: number;
  usage_percent?: number;
}
export interface TraceRange {
  end: number;
  fingerprint: string;
}
export interface SessionTraceArchive {
  snapshot?: unknown;
  events: unknown[];
  children: unknown[];
  partial: boolean;
}
export interface TraceHost {
  archive?(this: void, target: TraceTarget): Promise<SessionTraceArchive>;
  verify(
    target: TraceTarget,
    source: string,
    ranges: readonly TraceRange[],
  ): Promise<string | null>;
  sources(
    target: TraceTarget,
  ): Promise<{ missing?: boolean; sources?: TraceSource[]; partial?: boolean }>;
  page(
    target: TraceTarget,
    source: string,
    offset: number,
    limits: { end: number; maxRows: number },
  ): Promise<{
    missing?: boolean;
    rows: RecordSummary[];
    next: number;
    fingerprint: string;
    partial: boolean;
    pending: boolean;
  }>;
  detail(
    target: TraceTarget,
    source: string,
    offset: number,
    fingerprint: string,
    block?: number,
  ): Promise<{ text: string; truncated: boolean }>;
}
