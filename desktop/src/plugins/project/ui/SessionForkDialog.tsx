import { useRef, useState } from "react";
import { ConfirmationDialog } from "../../../shared/ui/ConfirmationDialog.tsx";
import { describeUnknownError } from "../../../shared/errors.ts";
import {
  SessionForkCreatedError,
  SessionForkPendingError,
  type SessionTarget,
} from "../sessions/types.ts";
import { useProject } from "./bindings/projectView.tsx";

export const sessionForkLabel = "分支到新聊天";

export interface SessionForkSelection {
  readonly target: SessionTarget;
  readonly title: string;
  readonly replyId?: string;
}

export function SessionForkDialog({
  target,
  title,
  replyId,
  onClose,
}: SessionForkSelection & {
  readonly onClose: () => void;
}) {
  const sessions = useProject()?.sessions;
  const inFlight = useRef(false);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [isRetryBlocked, setRetryBlocked] = useState(false);
  return (
    <ConfirmationDialog
      label={sessionForkLabel}
      title={sessionForkLabel}
      tone="neutral"
      confirmDisabled={!sessions?.forkSession || pending || isRetryBlocked}
      cancelLabel={isRetryBlocked ? "关闭" : "取消"}
      confirmLabel={pending ? "正在分支…" : "确认分支"}
      onCancel={() => {
        if (!inFlight.current) onClose();
      }}
      onConfirm={() => {
        if (!sessions?.forkSession || inFlight.current || isRetryBlocked)
          return;
        inFlight.current = true;
        setError(null);
        setPending(true);
        void sessions
          .forkSession(target, title, replyId)
          .then(onClose, (reason: unknown) => {
            if (
              reason instanceof SessionForkCreatedError ||
              reason instanceof SessionForkPendingError
            )
              setRetryBlocked(true);
            setError(describeUnknownError(reason));
          })
          .finally(() => {
            inFlight.current = false;
            setPending(false);
          });
      }}
    >
      <p>
        {replyId
          ? "新聊天将继承截至这条回复的历史。"
          : "新聊天将继承原聊天的全部历史。"}
      </p>
      <p>两个聊天共用当前工作目录。</p>
      {error && (
        <p role="alert" className="text-danger-ink">
          {error}
        </p>
      )}
    </ConfirmationDialog>
  );
}
