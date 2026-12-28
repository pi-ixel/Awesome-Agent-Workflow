/** 要问用户的那句话。他打字回它就行；只有授权要在应用的授权窗口里点，免得它替他答应。 */
import { useState } from "react";
import { useRegisteredSnapshot } from "../../../shared/state/useRegisteredSnapshot.ts";
import { MarkdownView } from "../../../shared/ui/MarkdownView.tsx";
import { ActionButton } from "../../../shared/ui/controls.tsx";
import type { LiveSessionSnapshot } from "../../project/service.ts";
import { askText } from "../matters/asks.ts";
import type { Matter } from "../matters/model.ts";
import { lastReplyOf } from "../works/runner.ts";
import { MatterReferences } from "./parts.tsx";
import {
  useProjects,
  useRequest,
  useRun,
  useSupervisor,
} from "./supervisorHooks.ts";

const noItems: LiveSessionSnapshot["items"] = [];

/** 这段对话里最近说的：他最后一句是什么时候说的，它回了什么，是不是还在回。 */
export function useLatestTalk() {
  const { project } = useSupervisor();
  const { session } = project.conversation.foreground;
  const items = useRegisteredSnapshot(session, (state) => state?.items);
  const isRunning =
    useRegisteredSnapshot(session, (state) => state?.isAgentRunning) ?? false;
  const all = items ?? noItems;
  const last = all
    .filter((item) => item.kind === "user" && !item.display?.isNotice)
    .at(-1);
  return {
    saidAt: last?.kind === "user" ? Date.parse(last.createdAt) : 0,
    reply: lastReplyOf(all),
    isRunning,
    hasTalked: all.length > 0,
  };
}

/** 停在等用户的那个执行会话，和它在等什么。 */
export function useWaitingWork({ works, waiting }: Matter) {
  const work = works.find(({ status }) => status === "waiting");
  const session = waiting?.kind === "session" ? work?.session : undefined;
  return { session, request: useRequest(session) };
}

export function useAskText(matter: Matter): string {
  const projects = useProjects();
  const { request } = useWaitingWork(matter);
  return askText(matter, { projectName: projects.name, request });
}

export function AskLine({
  matter,
  currentId,
  isLarge = false,
}: {
  readonly matter: Matter;
  readonly currentId?: string;
  /** 首页上整屏只有它一句。 */
  readonly isLarge?: boolean;
}) {
  const text = useAskText(matter);
  return (
    <MatterReferences about={matter} currentId={currentId}>
      <MarkdownView text={text} size={isLarge ? "large" : "base"} />
    </MatterReferences>
  );
}

/** 执行会话在等授权或回答：授权就地处理，提问到会话里答。 */
export function SessionAction({ matter }: { readonly matter: Matter }) {
  const { project, openSession } = useSupervisor();
  const run = useRun();
  const { session, request } = useWaitingWork(matter);
  const [reviewing, setReviewing] = useState("");
  const { RequestDialog } = project.conversation;
  if (!session) return null;
  const canReview = request?.kind === "permission" && RequestDialog;
  return (
    <>
      <ActionButton
        tone="secondary"
        size="compact"
        onClick={() => {
          if (canReview) setReviewing(request.id);
          else void run(openSession(session));
        }}
      >
        {canReview ? "审批" : "打开会话"}
      </ActionButton>
      {RequestDialog && reviewing && (
        <RequestDialog
          target={session}
          requestId={reviewing}
          onClose={() => setReviewing("")}
        />
      )}
    </>
  );
}
