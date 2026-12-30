/** 在别的页面上处理一个会话的授权：和会话里是同一个审批弹窗，关掉不等于拒绝。 */
import type { ComponentType } from "react";
import { useStore, type StoreApi } from "zustand";
import type {
  SessionRequestDialogProps,
  SessionTarget,
} from "../../service.ts";
import type { ApprovalStoreState } from "../approvalStore.ts";
import { ApprovalDialog } from "./ApprovalModal.tsx";

type ApprovalStore = StoreApi<ApprovalStoreState>;

function BoundDialog({
  store,
  requestId,
  onClose,
}: Pick<SessionRequestDialogProps, "requestId" | "onClose"> & {
  readonly store: ApprovalStore;
}) {
  const state = useStore(store);
  const item = state.pending.find(({ id }) => id === requestId);
  if (item?.kind !== "permission") return null;
  return (
    <ApprovalDialog
      item={item}
      actions={{
        ...state,
        decidePermission: (id, optionId) => {
          state.decidePermission(id, optionId);
          onClose();
        },
      }}
      onDismiss={onClose}
    />
  );
}

export function createSessionRequestDialog(
  findApproval: (target: SessionTarget) => ApprovalStore | undefined,
): ComponentType<SessionRequestDialogProps> {
  return function SessionRequestDialog({ target, requestId, onClose }) {
    const store = findApproval(target);
    return store ? (
      <BoundDialog store={store} requestId={requestId} onClose={onClose} />
    ) : null;
  };
}
