import { useState } from "react";
import type { Sheet } from "@fortune-sheet/core";
import { ActionButton } from "../../../shared/ui/controls.tsx";
import { SegmentedControl } from "../../../shared/ui/controls/SegmentedControl.tsx";

function address(row: number, column: number) {
  let letters = "";
  for (let i = column + 1; i; i = Math.floor((i - 1) / 26))
    letters = String.fromCharCode(65 + ((i - 1) % 26)) + letters;
  return letters + (row + 1);
}

export function SparseSheetPreview({ sheets }: { sheets: Sheet[] }) {
  const visible = sheets.filter((s) => !s.hide);
  const [id, setId] = useState(
    (visible.find((s) => s.status) ?? visible[0])?.id,
  );
  const [offset, setOffset] = useState(0);
  const cells = visible.find((s) => s.id === id)?.celldata ?? [];
  return (
    <section className="h-full overflow-auto p-3 text-ui-sm">
      <p>工作表范围较大，按非空单元格分页，只读预览。</p>
      <SegmentedControl
        groupLabel="工作表"
        value={id ?? ""}
        options={visible.map((s) => ({ value: s.id!, label: s.name }))}
        onChange={(next) => {
          setId(next);
          setOffset(0);
        }}
      />
      <table>
        <tbody>
          {cells.slice(offset, offset + 100).map(({ r, c, v }) => (
            <tr key={r + ":" + c}>
              <th className="pr-3 text-left">{address(r, c)}</th>
              <td>{String(v?.m ?? v?.v ?? v?.f ?? "")}</td>
            </tr>
          ))}
        </tbody>
      </table>
      {cells.length > 100 && (
        <div className="flex gap-2">
          <ActionButton
            tone="secondary"
            size="compact"
            disabled={!offset}
            onClick={() => setOffset(offset - 100)}
          >
            上一页
          </ActionButton>
          <ActionButton
            tone="secondary"
            size="compact"
            disabled={offset + 100 >= cells.length}
            onClick={() => setOffset(offset + 100)}
          >
            下一页
          </ActionButton>
        </div>
      )}
    </section>
  );
}
