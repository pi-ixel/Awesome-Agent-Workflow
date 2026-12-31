import type {
  NavigationCheck,
  WorkbenchNavigationGuard,
} from "../types.ts";

export function createNavigationGuard(): WorkbenchNavigationGuard & {
  dispose(): void;
} {
  let active = true;
  let check: NavigationCheck | undefined;
  const guard: NavigationCheck["guard"] = (action, project, closing) => {
    if (!active) return false;
    const current = check;
    return (
      current?.guard(() => {
        if (active && check === current) action();
      }, project, closing) ?? true
    );
  };
  return {
    isActive: () => active,
    hasUnsaved: (read) => check?.hasUnsaved?.(read) ?? false,
    pending: () => check?.pending() ?? false,
    async confirm(closing) {
      if (!active) return false;
      const current = check;
      const allowed = current ? await current.confirm(closing) : true;
      return active && check === current && allowed;
    },
    guard,
    run(action) {
      if (guard(action)) action();
    },
    register(next) {
      if (!active || check)
        throw new Error("Workbench navigation check unavailable");
      check = next;
      return () => {
        if (check === next) check = undefined;
      };
    },
    dispose() {
      active = false;
      check = undefined;
    },
  };
}
