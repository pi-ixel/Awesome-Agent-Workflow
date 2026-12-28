/** 零基行号与行内 UTF-16 偏移。 */
export interface EditorPoint {
  readonly line: number;
  readonly column: number;
}

/** 当前项目的相对路径。只允许包含实际选区，不能附带相邻正文。 */
export interface EditorFocus {
  readonly docId: string;
  readonly path: string;
  readonly version: number;
  readonly cursor: EditorPoint;
  readonly selection?: {
    readonly from: EditorPoint;
    readonly to: EditorPoint;
    readonly text: string;
  };
}

/** 由文档域提供。仅供主动引用，不授予 Agent 访问文件的能力。 */
export interface EditorContextSource {
  /** 显式引用命令只投递给当前窗口内唯一的可用输入框。 */
  onQuote?(this: void, accept: () => boolean): () => void;
  dropQuote?(this: void, id: string, accept: () => boolean): boolean;
  subscribe(this: void, listener: () => void): () => void;
  /** 仅返回当前标签已获授权、未被忽略的候选，未知时不返回候选。 */
  read(
    this: void,
    project: string,
    agentKey: string,
  ): EditorFocus | undefined;
  /** 当前选区的短期身份。只在内存中比较，不能写入消息或历史。 */
  selectionToken?(this: void, project: string, agentKey: string): object | undefined;
  /** 按冻结路径重新检查根、排除规则和远端授权。没有此能力不得发送。 */
  verify?(
    this: void,
    project: string,
    agentKey: string,
    focus: EditorFocus,
  ): Promise<boolean>;
}
