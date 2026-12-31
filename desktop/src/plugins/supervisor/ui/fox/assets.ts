/** Supervisor 专属职业 3D 白狐素材：头像用的肖像组，和事项页输入框上的伏案组。 */
import dockReviewing from "./dock-reviewing.webp";
import dockSettled from "./dock-settled.webp";
import dockWaiting from "./dock-waiting.webp";
import dockWorking from "./dock-working.webp";
import portraitConsult from "./portrait-consult.webp";
import portraitReady from "./portrait-ready.webp";
import portraitSettled from "./portrait-settled.webp";

export const supervisorPortraitImages = {
  ready: portraitReady,
  consult: portraitConsult,
  settled: portraitSettled,
} as const;

export const supervisorDockImages = {
  working: dockWorking,
  waiting: dockWaiting,
  reviewing: dockReviewing,
  settled: dockSettled,
} as const;

export type SupervisorDockPose = keyof typeof supervisorDockImages;
