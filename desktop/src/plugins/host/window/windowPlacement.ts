import {
  availableMonitors,
  getCurrentWindow,
  PhysicalPosition,
  PhysicalSize,
} from "@tauri-apps/api/window";
import { asRecord } from "../../../shared/valueGuards.ts";
import type { MainWindowPlacement } from "../types.ts";
import { isTauriEnv } from "../adapters/host.ts";

let normal: Omit<MainWindowPlacement, "maximized"> | undefined;

export async function restorePlacement(saved: unknown): Promise<void> {
  if (!isTauriEnv()) return;
  const { x, y, width, height, maximized } = asRecord(saved) ?? {};
  if (
    typeof x !== "number" ||
    typeof y !== "number" ||
    typeof width !== "number" ||
    typeof height !== "number" ||
    ![x, y, width, height].every(Number.isSafeInteger) ||
    width < 100 ||
    height < 100
  )
    return;
  const window = getCurrentWindow();
  const monitors = await availableMonitors();
  const monitor = monitors.find(
    ({ workArea: { position, size } }) =>
      x + width / 2 >= position.x &&
      x + width / 2 < position.x + size.width &&
      y + height / 2 >= position.y &&
      y + height / 2 < position.y + size.height,
  );
  if (monitor) {
    const { position, size } = monitor.workArea;
    const w = Math.min(width, size.width);
    const h = Math.min(height, size.height);
    const left = Math.max(position.x, Math.min(x, position.x + size.width - w));
    const top = Math.max(position.y, Math.min(y, position.y + size.height - h));
    await window.setSize(new PhysicalSize(w, h));
    await window.setPosition(new PhysicalPosition(left, top));
    normal = { x: left, y: top, width: w, height: h };
  }
  if (maximized === true) await window.maximize();
}

export async function readPlacement(): Promise<
  MainWindowPlacement | undefined
> {
  if (!isTauriEnv()) return;
  const window = getCurrentWindow();
  const [maximized, minimized, position, size] = await Promise.all([
    window.isMaximized(),
    window.isMinimized(),
    window.outerPosition(),
    window.innerSize(),
  ]);
  if (minimized) return normal && { ...normal, maximized: false };
  if (!maximized || !normal)
    normal = {
      x: position.x,
      y: position.y,
      width: size.width,
      height: size.height,
    };
  return { ...normal, maximized };
}

export async function observePlacement(
  receive: (placement: MainWindowPlacement) => void,
): Promise<() => void> {
  if (!isTauriEnv()) return () => {};
  const window = getCurrentWindow();
  let active = true;
  let revision = 0;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const capture = async () => {
    const current = ++revision;
    const placement = await readPlacement();
    if (active && placement && current === revision) receive(placement);
  };
  const changed = () => {
    revision++;
    clearTimeout(timer);
    timer = setTimeout(() => {
      void capture().catch(() => {});
    }, 150);
  };
  await capture();
  const results = await Promise.allSettled([
    window.onMoved(changed),
    window.onResized(changed),
  ]);
  return () => {
    active = false;
    clearTimeout(timer);
    for (const result of results)
      if (result.status === "fulfilled") result.value();
  };
}
