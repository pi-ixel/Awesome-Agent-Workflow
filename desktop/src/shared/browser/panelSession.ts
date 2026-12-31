import { pathKey } from "../panelPaths.ts";

export function draftBrowserSession(project: string, agent: string) {
  return "draft:" + JSON.stringify([pathKey(project), agent]);
}
