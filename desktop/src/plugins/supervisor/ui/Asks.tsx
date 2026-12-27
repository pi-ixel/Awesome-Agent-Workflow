/** 要问用户的那句话。他打字回它就行；只有授权要在应用的授权窗口里点，免得它替他答应。 */
import { useState } from "react";
import { MarkdownView } from "../../../shared/ui/MarkdownView.tsx";
import { ActionButton } from "../../../shared/ui/controls.tsx";
import { askText } from "../matters/asks.ts";
import type { Matter } from "../matters/model.ts";
import { MatterReferences } from "./parts.tsx";
import {
  useProjects,
  useRequest,
  useRun,
  useSupervisor,
} from "./supervisorHooks.ts";

/** 停在等用户的那个执行会话，和它在等什么。 */
function useWaitingWork({ works, waiting }: Matter) {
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
