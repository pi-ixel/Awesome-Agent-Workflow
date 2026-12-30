export const fieldSurfaceClass =
  "min-w-0 rounded-control border border-line-strong bg-base text-ink placeholder:text-ink-ghost outline-none read-only:focus-visible:bg-surface-hover aria-invalid:border-danger-ink disabled:opacity-50";

/** 弹窗输入框、选项和目录选择按钮共用一档尺寸。 */
export const dialogFieldSizeClass =
  "min-h-[34px] w-full min-w-0 px-2.5 text-ui-base";

export const dialogInputClass = `${fieldSurfaceClass} ${dialogFieldSizeClass}`;

/** 外框和底色由组合控件提供。 */
export const embeddedFieldClass =
  "min-w-0 flex-1 border-0 bg-transparent text-ink placeholder:text-ink-ghost outline-none disabled:opacity-50";

export const settingsInputClass = `${fieldSurfaceClass} min-h-8 w-full px-2.5 text-ui-base`;

export const settingsNumberInputClass = `${settingsInputClass} max-w-20 text-center tabular-nums`;

export const settingsTextareaClass = `${fieldSurfaceClass} block min-h-16 w-full resize-y px-2.5 py-1.5 text-ui-base leading-relaxed`;

/** 信息流输入与消息编辑区共用表面，键盘输入由插入光标指示。 */
export const composerFieldClass =
  "min-w-0 border-0 bg-transparent text-ui-base text-ink placeholder:text-ink-ghost outline-none";
