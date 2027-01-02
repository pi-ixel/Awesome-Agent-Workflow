import {
  createContext,
  useContext,
  useLayoutEffect,
  useRef,
  useState,
} from "react";
import type { SessionArchiveSnapshot } from "../sessions/indexTypes.ts";
import { sessionArchiveKey } from "../sessions/sessionArchiveStore.ts";

const duration = 290;

interface ArchiveMotion {
  readonly key: string;
  readonly direction: "archive" | "restore";
}

export const ArchiveMotionContext = createContext<ArchiveMotion | null>(null);

function noticeKey(snapshot: SessionArchiveSnapshot | undefined) {
  const notice = snapshot?.notice;
  return (
    notice &&
    sessionArchiveKey(notice.workspacePath, notice.sessionId, notice.agentKey)
  );
}

export function useArchiveMotion(
  archive: SessionArchiveSnapshot | undefined,
  scope: string,
) {
  const [state, setState] = useState<{
    archive: typeof archive;
    scope: string;
    motion: ArchiveMotion | null;
  }>({ archive, scope, motion: null });
  if (state.archive !== archive || state.scope !== scope) {
    let motion = state.motion;
    if (state.scope !== scope || !state.archive || !archive) {
      motion = null;
    } else if (
      state.archive.archivedSessions !== archive.archivedSessions &&
      window.matchMedia?.("(prefers-reduced-motion: no-preference)").matches &&
      typeof HTMLElement.prototype.animate === "function"
    ) {
      const exiting = noticeKey(archive);
      const restoring = noticeKey(state.archive);
      if (
        exiting &&
        archive.archivedSessions.has(exiting) &&
        !state.archive.archivedSessions.has(exiting)
      ) {
        motion = { key: exiting, direction: "archive" };
      } else if (
        restoring &&
        state.archive.archivedSessions.has(restoring) &&
        !archive.archivedSessions.has(restoring)
      ) {
        motion = { key: restoring, direction: "restore" };
      }
    }
    setState({ archive, scope, motion });
  }
  useLayoutEffect(() => {
    const { motion } = state;
    if (!motion) return;
    const timer = window.setTimeout(() => {
      setState((current) =>
        current.motion === motion ? { ...current, motion: null } : current,
      );
    }, duration);
    return () => window.clearTimeout(timer);
  }, [state.motion]);
  return state.motion;
}

export function useArchiveMotionForRow(agentKey?: string) {
  const motion = useContext(ArchiveMotionContext);
  return (path: string, sessionId: string) =>
    motion && motion.key === sessionArchiveKey(path, sessionId, agentKey)
      ? motion.direction
      : undefined;
}

export function useSessionArchiveMotion(
  direction: ArchiveMotion["direction"] | undefined,
) {
  const ref = useRef<HTMLLIElement>(null);
  const animation = useRef<Animation | null>(null);
  useLayoutEffect(() => {
    const row = ref.current;
    if (!row || !row.parentElement) return;
    const style = direction && animation.current ? getComputedStyle(row) : null;
    const interrupted = style && {
      height: style.height,
      opacity: style.opacity,
      translate: style.translate,
      marginBlockEnd: style.marginBlockEnd,
    };
    animation.current?.cancel();
    animation.current = null;
    if (!direction) return;
    const height = row.offsetHeight;
    if (!height) return;
    const gap =
      row.previousElementSibling || row.nextElementSibling
        ? parseFloat(getComputedStyle(row.parentElement).rowGap) || 0
        : 0;
    // Flex 列表的间隙也一起收起，移除占位时下方的行不会再跳一下。
    const shown = {
      height: `${height}px`,
      opacity: 1,
      translate: "0 0",
      marginBlockEnd: "0px",
    };
    const folded = {
      height: "0px",
      opacity: 0,
      translate: "7px 0",
      marginBlockEnd: `-${gap}px`,
    };
    const exiting = direction === "archive";
    animation.current = row.animate(
      exiting ? [interrupted ?? shown, folded] : [interrupted ?? folded, shown],
      {
        duration: exiting ? duration : 235,
        easing: "cubic-bezier(.22,.76,.27,1)",
        fill: "both",
      },
    );
  }, [direction]);
  useLayoutEffect(
    () => () => {
      animation.current?.cancel();
      animation.current = null;
    },
    [],
  );
  return ref;
}
