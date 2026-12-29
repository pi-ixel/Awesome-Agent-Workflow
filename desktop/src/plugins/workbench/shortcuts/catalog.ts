export const scopes = {
  global: "全局",
  editor: "编辑器",
  tree: "文件树",
  chat: "对话",
  terminal: "终端",
  problems: "问题",
} as const;
export type ShortcutScope = keyof typeof scopes;
export type ShortcutAction = {
  readonly id: string;
  readonly scope: ShortcutScope;
  readonly title: string;
  readonly defaults: readonly string[];
  readonly group?: string;
};
export type ShortcutOverrides = Readonly<Record<string, readonly string[]>>;
export type ShortcutSnapshot = {
  readonly actions: readonly ShortcutAction[];
  readonly overrides: ShortcutOverrides;
  readonly filter: string;
  readonly request: number;
};
export type ShortcutHandler = (event: KeyboardEvent) => boolean;
export interface Shortcuts {
  subscribe(this: void, listener: () => void): () => void;
  getSnapshot(this: void): ShortcutSnapshot;
  /** Declare supported built-ins for the plugin lifetime, independently of mounted views. */
  enable(...ids: string[]): () => void;
  register(action: ShortcutAction): () => void;
  bind(id: string, handler: ShortcutHandler): () => void;
  keys(id: string): readonly string[];
  label(id: string): string;
  open(filter?: string): void;
  conflicts(id: string, keys: readonly string[]): ShortcutAction[];
  update(
    id: string,
    keys: readonly string[] | undefined,
    replace?: boolean,
  ): void;
  reset(this: void): void;
}

function action(
  id: string,
  title: string,
  keys: string,
  group?: string,
): ShortcutAction {
  const scope = id.slice(0, id.indexOf(".")) as ShortcutScope;
  return { id, scope, title, defaults: keys.split(" "), group };
}
const navigation = "代码导航";
export const defaults: readonly ShortcutAction[] = [
  {
    id: "global.toggleSidebar",
    scope: "global",
    title: "展开/收起侧边栏",
    defaults: [],
  },
  action("global.settings", "打开设置", "Ctrl+Alt+S"),
  action("global.shortcuts", "打开快捷键设置", "Ctrl+Alt+,"),
  action("global.projectSearch", "项目全文搜索", "Ctrl+Shift+F", navigation),
  action("editor.save", "保存", "Ctrl+S"),
  action("editor.undo", "撤销", "Ctrl+Z"),
  action("editor.redo", "重做", "Ctrl+Shift+Z"),
  action("editor.find", "查找", "Ctrl+F"),
  action("editor.replace", "替换", "Ctrl+R"),
  action("editor.goToLine", "跳转到行", "Ctrl+G"),
  action("editor.recentTabs", "最近标签", "Ctrl+Tab"),
  action("editor.closeTab", "关闭标签", "Ctrl+F4"),
  action("editor.toggleComment", "行注释", "Ctrl+/"),
  action("editor.moveLineUp", "上移行", "Alt+Shift+ArrowUp"),
  action("editor.moveLineDown", "下移行", "Alt+Shift+ArrowDown"),
  {
    id: "editor.copyLineUp",
    scope: "editor",
    title: "向上复制行",
    defaults: [],
  },
  {
    id: "editor.copyLineDown",
    scope: "editor",
    title: "向下复制行",
    defaults: [],
  },
  action("editor.duplicate", "复制行或选区", "Ctrl+D"),
  action("editor.deleteLine", "删除行", "Ctrl+Y"),
  action("editor.splitLine", "拆分行", "Ctrl+Enter"),
  action("editor.extendSelection", "扩大选区", "Ctrl+W"),
  action("editor.shrinkSelection", "缩小选区", "Ctrl+Shift+W"),
  action("editor.selectNext", "选中下一处", "Alt+J"),
  action("editor.selectAllMatches", "选中全部相同内容", "Ctrl+Alt+Shift+J"),
  action("editor.cursorAbove", "向上添加光标", "Ctrl+Alt+ArrowUp"),
  action("editor.cursorBelow", "向下添加光标", "Ctrl+Alt+ArrowDown"),
  action("editor.definition", "跳转定义", "Ctrl+B", navigation),
  {
    id: "editor.typeDefinition",
    scope: "editor",
    title: "转到类型定义",
    defaults: [],
    group: navigation,
  },
  action("editor.implementation", "查找实现", "Ctrl+Alt+B", navigation),
  action("editor.references", "查找引用", "Alt+F7", navigation),
  action("editor.quickDefinition", "内联定义", "Ctrl+Shift+I", navigation),
  action("editor.structure", "文件结构", "Ctrl+F12", navigation),
  action("editor.back", "后退", "Ctrl+Alt+ArrowLeft", navigation),
  action("editor.forward", "前进", "Ctrl+Alt+ArrowRight", navigation),
  action("editor.completion", "主动补全", "Ctrl+Space"),
  action("editor.format", "格式化", "Ctrl+Alt+L"),
  action("editor.nextProblem", "下一个问题", "F2"),
  action("editor.previousProblem", "上一个问题", "Shift+F2"),
  action("editor.quickFix", "快速修复", "Alt+Enter"),
  action("editor.inlineEdit", "行内修改", "Ctrl+K"),
  action("tree.rename", "重命名", "F2"),
  action("global.problems", "打开问题", "Alt+6"),
  action("problems.source", "定位源文件", "F4"),
];
