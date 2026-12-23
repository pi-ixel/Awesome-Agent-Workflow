import {
  memo,
  useContext,
  useEffect,
  useRef,
  useState,
  useSyncExternalStore,
  type RefObject,
} from "react";
import { PageVisibility } from "../../../../shared/ui/PageVisibility.ts";
import {
  useApprovalValue,
  useRuntimeValue,
  useSessionValue,
} from "../../ui/bindings/conversationView.ts";
import restingFox from "./pet/resting-fox.webp";
import goggles from "./pet/goggles.webp";
import typingFox from "./pet/typing-fox.webp";
import thinkingFox from "./pet/thinking-fox.webp";
import waitingFox from "./pet/waiting-fox.webp";
import completedFox from "./pet/completed-fox.webp";
import failedFox from "./pet/failed-fox.webp";
import sleepingFox from "./pet/sleeping-fox.webp";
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
type IdlePose = "resting" | "typing" | "sleeping";
type TurnReaction = "completed" | "failed" | null;
const typingMs = 1100;
const sleepAfterMs = 120_000;
const reactionMs = 1800;

function subscribeVisibility(onChange: () => void) {
  document.addEventListener("visibilitychange", onChange);
  return () => document.removeEventListener("visibilitychange", onChange);
}

function isDocumentVisible() {
  return document.visibilityState !== "hidden";
}

export const ComposerPet = memo(function ComposerPet({
  inputRef,
  previewPose,
}: {
  readonly inputRef: RefObject<HTMLTextAreaElement | null>;
  readonly previewPose?: ComposerPetPose;
}) {
  const isPageVisible = useContext(PageVisibility);
  const isVisible = useSyncExternalStore(
    subscribeVisibility,
    isDocumentVisible,
  );
  const isToolRunning = useRuntimeValue((state) => state.runningToolCount > 0);
  const hasApproval = useApprovalValue((state) => state.pending.length > 0);
  const isAwaitingUser = useSessionValue((state) => state.isAwaitingUser);
  const isAgentRunning = useSessionValue((state) => state.isAgentRunning);
  const turnState = useSessionValue((state) => state.turnState);
  const isOnScreen = isPageVisible && isVisible;
  const previousTurn = useRef(turnState);
  const [reaction, setReaction] = useState<TurnReaction>(null);
  const [idlePose, setIdlePose] = useState<IdlePose>("resting");
  const activePose =
    hasApproval || isAwaitingUser
      ? "waiting"
      : isToolRunning
        ? "working"
        : isAgentRunning
          ? "thinking"
          : null;
  const pose =
    previewPose ?? activePose ?? (reaction === turnState ? reaction : idlePose);
  const observesIdle = isOnScreen && !previewPose && !activePose;
  useEffect(() => {
    const hasChanged = previousTurn.current !== turnState;
    previousTurn.current = turnState;
    const next =
      isOnScreen &&
      !previewPose &&
      hasChanged &&
      (turnState === "completed" || turnState === "failed")
        ? turnState
        : null;
    const start = window.setTimeout(() => setReaction(next), 0);
    const end = next
      ? window.setTimeout(() => setReaction(null), reactionMs)
      : undefined;
    return () => {
      window.clearTimeout(start);
      window.clearTimeout(end);
    };
  }, [isOnScreen, previewPose, turnState]);

  useEffect(() => {
    const reset = window.setTimeout(() => setIdlePose("resting"), 0);
    const input = inputRef.current;
    if (!observesIdle || !input) return () => window.clearTimeout(reset);
    let restingTimer: number | undefined;
    let sleepingTimer = window.setTimeout(
      () => setIdlePose("sleeping"),
      sleepAfterMs,
    );
    function onInput() {
      setIdlePose("typing");
      window.clearTimeout(restingTimer);
      window.clearTimeout(sleepingTimer);
      restingTimer = window.setTimeout(() => setIdlePose("resting"), typingMs);
      sleepingTimer = window.setTimeout(
        () => setIdlePose("sleeping"),
        sleepAfterMs,
      );
    }
    input.addEventListener("input", onInput);
    return () => {
      input.removeEventListener("input", onInput);
      window.clearTimeout(reset);
      window.clearTimeout(restingTimer);
      window.clearTimeout(sleepingTimer);
    };
  }, [inputRef, observesIdle]);

  if (!isOnScreen) return null;

  return (
    <span aria-hidden="true" className="composer-pet" data-composer-pet={pose}>
      <FoxMotion pose={pose} />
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
    </span>
  );
});
