import type { OptimizationRole } from "../../../contracts/optimization/types.ts";
export const roleLabels: {
  id: OptimizationRole;
  label: string;
  description: string;
}[] = [
  { id: "optimizer", label: "优化", description: "提出技能修改" },
  { id: "executor", label: "执行", description: "使用固定版本完成任务" },
  { id: "evaluator", label: "评估", description: "独立核对产物与标准" },
];
export const optimizationButtonClass = "px-3 py-2 text-ui-sm";
export const optimizationPanelClass =
  "rounded-panel border border-line bg-surface";
export const optimizationStatusText = {
  draft: "待确认",
  planning: "生成方案",
  running: "运行中",
  interrupted: "已中断",
  completed: "已完成",
};
