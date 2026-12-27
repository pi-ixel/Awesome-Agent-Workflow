/** Supervisor 专属职业 3D 白狐素材：肖像组（侧栏/首页/设置）与输入框伏案组（事项页）。 */
import dockReviewing from "./dock-reviewing.webp";
import dockSettled from "./dock-settled.webp";
import dockWaiting from "./dock-waiting.webp";
import dockWorking from "./dock-working.webp";
import portraitConsult from "./portrait-consult.webp";
import portraitReady from "./portrait-ready.webp";
import portraitReviewing from "./portrait-reviewing.webp";
import portraitSettled from "./portrait-settled.webp";

export const supervisorPortraitImages = {
  ready: portraitReady,
  consult: portraitConsult,
  settled: portraitSettled,
  reviewing: portraitReviewing,
} as const;

export type SupervisorPortraitPose = keyof typeof supervisorPortraitImages;

export const supervisorDockImages = {
  working: dockWorking,
  waiting: dockWaiting,
  reviewing: dockReviewing,
  settled: dockSettled,
} as const;

export type SupervisorDockPose = keyof typeof supervisorDockImages;
