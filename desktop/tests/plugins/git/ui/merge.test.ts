import { expect, it } from "vitest";
import {
  serializeMerge,
  manual,
  openMerge,
  decide,
  autoApply,
} from "../../../../src/plugins/git/diff/merge.ts";
it("逐侧解决两个冲突，普通更改单独应用", () => {
  let m = openMerge({
    base: "a\nx\nb\ny\nc\n",
    left: "A\nx\nB\ny\nC\n",
    right: "1\nx\n2\ny\nc\n",
    current: "<<" + "<<<<< HEAD\n",
  });
  expect(m.text).toBe("a\nx\nb\ny\nc\n");
  m = decide(m, 0, 0, true);
  expect(m.blocks[0]!.pending).toEqual([false, true]);
  m = decide(m, 0, 1, false);
  m = decide(m, 1, 1, true);
  m = decide(m, 1, 0, true);
  expect(m.text).toBe("A\nx\nB\n2\ny\nc\n");
  expect(autoApply(autoApply(m)).text).toBe("A\nx\nB\n2\ny\nC\n");
});
it("手改前文后接受下一块，不覆盖人工修改", () => {
  let m = openMerge({
    base: "a\nb\nc\n",
    left: "a\nb\nL\n",
    right: "a\nb\nR\n",
    current: "",
  });
  m = manual(m, "title\na\nb\nc\n");
  expect(decide(m, 0, 1, true).text).toBe("title\na\nb\nR\n");
});
it("保留工作区已编辑的非冲突行，不会被自动应用覆盖", () => {
  const m = openMerge({
    base: "a\nb\nc\n",
    left: "a\nb\nL\n",
    right: "a\nb\nR\n",
    current: "manual\nb\n<<<<<<< HEAD\nL\n=======\nR\n>>>>>>> topic\n",
  });
  expect(autoApply(m).text).toBe("manual\nb\nc\n");
});
it("应用结果保留工作区 CRLF，索引内容使用 LF 时也不丢行尾", () => {
  const m = openMerge({
    base: "a\nb\n",
    left: "a\nL\n",
    right: "a\nR\n",
    current: "a\r\n<<<<<<< HEAD\r\nL\r\n=======\r\nR\r\n>>>>>>> topic\r\n",
  });
  expect(serializeMerge(decide(m, 0, 1, true))).toBe("a\r\nR\r\n");
});
