import { useProjectSidebarValue } from "./bindings/projectView.tsx";
import { SquarePenIcon } from "../../../shared/ui/icons.tsx";
import { SidebarCreateButton } from "../../../shared/ui/SidebarCreateButton.tsx";

/** 展开侧栏的新建入口，保留项目选择行为。 */
export function NewTaskButtonGroup() {
  const toggleAddPanel = useProjectSidebarValue(
    (state) => state.toggleAddPanel,
  );
  return (
    <div role="group">
      <SidebarCreateButton variant="navigation" label="新建会话" Icon={SquarePenIcon} onClick={toggleAddPanel} />
    </div>
  );
}

export default NewTaskButtonGroup;
