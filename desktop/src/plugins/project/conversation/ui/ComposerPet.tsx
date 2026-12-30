import {
  memo,
  useCallback,
  useContext,
  useEffect,
  useRef,
  useState,
  useSyncExternalStore,
  type RefObject,
} from "react";
import { PageVisibility } from "../../../../shared/ui/PageVisibility.ts";
import type { ComposerCostume } from "../../types.ts";
import {
  useApprovalValue,
  useRuntimeValue,
  useSessionValue,
} from "../../ui/bindings/conversationView.ts";
import completedFox from "./pet/completed-fox.webp";
import failedFox from "./pet/failed-fox.webp";
import goggles from "./pet/goggles.webp";
import restingFox from "./pet/resting-fox.webp";
import sleepingFox from "./pet/sleeping-fox.webp";
import thinkingFox from "./pet/thinking-fox.webp";
import typingFox from "./pet/typing-fox.webp";
import waitingFox from "./pet/waiting-fox.webp";
import { FoxMotion } from "./FoxMotion.tsx";
import "./ComposerPet.css";

const sprite = {
  resting: restingFox,
  typing: typingFox,
  thinking: thinkingFox,
  working: restingFox,
  waiting: waitingFox,
  completed: completedFox,
  failed: failedFox,
  sleeping: sleepingFox,
};

export type ComposerPetPose = keyof typeof sprite;
export interface PetKeystroke {
  readonly side: "L" | "R" | null;
  readonly isSpace: boolean;
  readonly at: number;
}

type IdlePose = "resting" | "typing" | "sleeping";
type TurnReaction = "completed" | "failed" | null;
const typingMs = 460;
const sleepAfterMs = 120_000;
const reactionMs = 1800;

const LEFT_KEYS = new Set("12345qwertasdfgzxcvb`~!@#$%".split(""));
const RIGHT_KEYS = new Set(
  "67890yuiophjkl;nm,./-=[]\\'\"^&*()_+{}|:<>?".split(""),
);
const IGNORED_KEYS = new Set([
  "Shift",
  "Control",
  "Alt",
  "Meta",
  "CapsLock",
  "Tab",
  "Escape",
  "ArrowUp",
  "ArrowDown",
  "ArrowLeft",
  "ArrowRight",
  "Home",
  "End",
  "PageUp",
  "PageDown",
]);

function resolveKeystrokeSide(event: KeyboardEvent): {
  readonly side: "L" | "R" | null;
  readonly isSpace: boolean;
} | null {
  if (event.metaKey || event.ctrlKey || event.altKey) return null;
  if (IGNORED_KEYS.has(event.key)) return null;
  // 纯回车通常触发发送，由回合状态接管，不先闪一下打字态。
  if (event.key === "Enter" && !event.shiftKey) return null;

  const code = event.code;
  if (event.key === " " || code === "Space") {
    return { side: null, isSpace: true };
  }
  if (
    event.key === "Backspace" ||
    event.key === "Delete" ||
    event.key === "Enter"
  ) {
    return { side: "R", isSpace: false };
  }
  if (code.startsWith("Key") && code.length === 4) {
    return {
      side: LEFT_KEYS.has(code[3]!.toLowerCase()) ? "L" : "R",
      isSpace: false,
    };
  }
  if (code.startsWith("Digit") && code.length === 6) {
    return {
      side: LEFT_KEYS.has(code[5]!) ? "L" : "R",
      isSpace: false,
    };
  }
  if (event.key.length === 1) {
    const low = event.key.toLowerCase();
    if (LEFT_KEYS.has(low)) return { side: "L", isSpace: false };
    if (RIGHT_KEYS.has(low)) return { side: "R", isSpace: false };
  }
  return { side: null, isSpace: false };
}

function subscribeVisibility(onChange: () => void) {
  document.addEventListener("visibilitychange", onChange);
  return () => document.removeEventListener("visibilitychange", onChange);
}

function isDocumentVisible() {
  return document.visibilityState !== "hidden";
}

const REDUCED_MOTION_QUERY = "(prefers-reduced-motion: reduce)";

function subscribeReducedMotion(onChange: () => void) {
  if (
    typeof window === "undefined" ||
    typeof window.matchMedia !== "function"
  ) {
    return () => {};
  }
  const media = window.matchMedia(REDUCED_MOTION_QUERY);
  media.addEventListener("change", onChange);
  return () => media.removeEventListener("change", onChange);
}

function isReducedMotionPreferred() {
  if (
    typeof window === "undefined" ||
    typeof window.matchMedia !== "function"
  ) {
    return false;
  }
  return window.matchMedia(REDUCED_MOTION_QUERY).matches;
}

export const ComposerPet = memo(function ComposerPet({
  inputRef,
  sessionId = null,
  costume = null,
  previewPose,
}: {
  readonly inputRef: RefObject<HTMLTextAreaElement | null>;
  readonly sessionId?: string | null;
  readonly costume?: ComposerCostume | null;
  readonly previewPose?: ComposerPetPose;
}) {
  const isPageVisible = useContext(PageVisibility);
  const isVisible = useSyncExternalStore(
    subscribeVisibility,
    isDocumentVisible,
  );
  const prefersReducedMotion = useSyncExternalStore(
    subscribeReducedMotion,
    isReducedMotionPreferred,
    () => false,
  );
  const isToolRunning = useRuntimeValue((state) => state.runningToolCount > 0);
  const hasApproval = useApprovalValue((state) => state.pending.length > 0);
  const isAwaitingUser = useSessionValue((state) => state.isAwaitingUser);
  const isAgentRunning = useSessionValue((state) => state.isAgentRunning);
  const turnState = useSessionValue((state) => state.turnState);
  const isOnScreen = isPageVisible && isVisible;

  const activePose =
    hasApproval || isAwaitingUser
      ? "waiting"
      : isToolRunning
        ? "working"
        : isAgentRunning
          ? "thinking"
          : null;
  const observesIdle = isOnScreen && !previewPose && !activePose;

  // 在渲染期同步派生轮次反应态，避免 useEffect + setTimeout(0) 先闪一帧待机态。
  const [turnReaction, setTurnReaction] = useState<{
    readonly sessionId: string | null;
    readonly seenTurn: typeof turnState;
    readonly active: TurnReaction;
  }>({ sessionId, seenTurn: turnState, active: null });

  const isSwitchedSession =
    turnReaction.sessionId !== sessionId &&
    !(turnReaction.sessionId === null && sessionId !== null);

  if (isSwitchedSession) {
    setTurnReaction({ sessionId, seenTurn: turnState, active: null });
  } else if (
    turnReaction.sessionId !== sessionId ||
    turnReaction.seenTurn !== turnState
  ) {
    const hasTurnChanged = turnReaction.seenTurn !== turnState;
    const next: TurnReaction =
      isOnScreen &&
      !previewPose &&
      hasTurnChanged &&
      (turnState === "completed" || turnState === "failed")
        ? turnState
        : turnReaction.active;
    setTurnReaction({ sessionId, seenTurn: turnState, active: next });
  }

  const [idleState, setIdleState] = useState<{
    readonly observes: boolean;
    readonly sessionId: string | null;
    readonly pose: IdlePose;
  }>({ observes: observesIdle, sessionId, pose: "resting" });

  if (
    idleState.observes !== observesIdle ||
    (idleState.sessionId !== sessionId &&
      !(idleState.sessionId === null && sessionId !== null))
  ) {
    setIdleState({ observes: observesIdle, sessionId, pose: "resting" });
  } else if (idleState.sessionId !== sessionId) {
    setIdleState({ ...idleState, sessionId });
  }

  const idlePose = observesIdle ? idleState.pose : "resting";
  // 用户开始敲字时立即打断完成/异常反应态，确保输入即刻跟手。
  const activeReaction =
    isOnScreen &&
    !previewPose &&
    turnReaction.active === turnState &&
    idlePose !== "typing"
      ? turnReaction.active
      : null;
  const pose = previewPose ?? activePose ?? activeReaction ?? idlePose;

  useEffect(() => {
    if (!activeReaction) return;
    const end = window.setTimeout(() => {
      setTurnReaction((current) =>
        current.active ? { ...current, active: null } : current,
      );
    }, reactionMs);
    return () => window.clearTimeout(end);
  }, [activeReaction]);

  const keystrokeListenersRef = useRef(
    new Set<(stroke: PetKeystroke) => void>(),
  );
  const subscribeKeystroke = useCallback(
    (listener: (stroke: PetKeystroke) => void) => {
      const listeners = keystrokeListenersRef.current;
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    [],
  );

  useEffect(() => {
    const input = inputRef.current;
    if (!observesIdle || !input) return;
    let restingTimer: number | undefined;
    let sleepingTimer = window.setTimeout(
      () => setIdleState((current) => ({ ...current, pose: "sleeping" })),
      sleepAfterMs,
    );
    let lastKeydownAt = 0;

    const markTyping = (stroke: PetKeystroke) => {
      setIdleState((current) =>
        current.pose === "typing" ? current : { ...current, pose: "typing" },
      );
      setTurnReaction((current) =>
        current.active ? { ...current, active: null } : current,
      );
      for (const listener of keystrokeListenersRef.current) {
        listener(stroke);
      }
      window.clearTimeout(restingTimer);
      window.clearTimeout(sleepingTimer);
      restingTimer = window.setTimeout(
        () => setIdleState((current) => ({ ...current, pose: "resting" })),
        typingMs,
      );
      sleepingTimer = window.setTimeout(
        () => setIdleState((current) => ({ ...current, pose: "sleeping" })),
        sleepAfterMs,
      );
    };

    const onKeyDown = (event: KeyboardEvent) => {
      const resolved = resolveKeystrokeSide(event);
      if (!resolved) return;
      const now = performance.now();
      lastKeydownAt = now;
      markTyping({ side: resolved.side, isSpace: resolved.isSpace, at: now });
    };

    const onInput = (event: Event) => {
      const now = performance.now();
      // 若刚刚已由 keydown 精确驱动，只延长停手计时器，不重复计一次击键。
      if (now - lastKeydownAt < 45) {
        window.clearTimeout(restingTimer);
        window.clearTimeout(sleepingTimer);
        restingTimer = window.setTimeout(
          () => setIdleState((current) => ({ ...current, pose: "resting" })),
          typingMs,
        );
        sleepingTimer = window.setTimeout(
          () => setIdleState((current) => ({ ...current, pose: "sleeping" })),
          sleepAfterMs,
        );
        return;
      }
      const data =
        "data" in event && typeof event.data === "string" ? event.data : "";
      markTyping({ side: null, isSpace: data === " ", at: now });
    };

    input.addEventListener("keydown", onKeyDown);
    input.addEventListener("input", onInput);
    return () => {
      input.removeEventListener("keydown", onKeyDown);
      input.removeEventListener("input", onInput);
      window.clearTimeout(restingTimer);
      window.clearTimeout(sleepingTimer);
    };
  }, [inputRef, observesIdle]);

  if (!isOnScreen) return null;

  return (
    <span aria-hidden="true" className="composer-pet" data-composer-pet={pose}>
      {prefersReducedMotion ? (
        <>
          <img
            className="composer-pet-body"
            src={sprite[pose]}
            alt=""
            draggable={false}
          />
          {(pose === "resting" || pose === "working") && (
            <img
              className="composer-pet-goggles"
              src={goggles}
              alt=""
              draggable={false}
            />
          )}
          {costume && (
            <img
              className="composer-pet-hat"
              src={costume.hat.src}
              alt=""
              draggable={false}
            />
          )}
        </>
      ) : (
        <FoxMotion
          pose={pose}
          costume={costume}
          isPreview={previewPose !== undefined}
          subscribeKeystroke={subscribeKeystroke}
        />
      )}
    </span>
  );
});
