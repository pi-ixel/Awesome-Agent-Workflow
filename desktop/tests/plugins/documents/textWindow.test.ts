import { expect, it } from "vitest";
import {
  advance,
  initial,
  markdownPrefix,
  editedText,
  blockSize,
  decodePage,
  inspect,
  editableSource,
  sourceContents,
} from "../../../src/plugins/documents/files/textWindow.ts";
function chunk(bytes: Uint8Array, index = 0) {
  const start = index * blockSize;
  return {
    offset: start,
    bytes: bytes.length,
    version: "v1",
    dirty: false,
    edits: [],
    content: btoa(
      String.fromCharCode(...bytes.subarray(start, start + blockSize + 128)),
    ),
  };
}
it("大源码跨块还原 BOM、换行和多字节字符，版本变化时拒绝拼接", async () => {
  const text="\ufeff"+"a".repeat(blockSize-4)+"🧭\r\n"+"中".repeat(700000)+"\nclass Tail {}";
  const bytes=new TextEncoder().encode(text);
  const first=chunk(bytes,0);
  const info=inspect("Tail.java",first)!;
  expect(editableSource("Tail.java",info)).toBe(true);
  expect(editableSource("Tail.log",info)).toBe(false);
  expect(editableSource("Tail.java",{...info,dirty:true})).toBe(false);
  const read=(offset:number)=>Promise.resolve(chunk(bytes,offset/blockSize));
  expect(await sourceContents(first,read,()=>true)).toBe(text);
  await expect(sourceContents(first,async offset=>({...await read(offset),version:"new"}),()=>true)).rejects.toThrow("变化");
  await expect(sourceContents(first,read,()=>false)).rejects.toThrow("切换");
});
it("按文件格式、BOM 和 NUL 判定预览，保留小文件旧路径", () => {
  expect(inspect("a.EXE", chunk(new Uint8Array(1000000)))?.binary).toBe(true);
  expect(
    inspect("a.log", chunk(new Uint8Array([255, 254, 65, 0])))?.encoding,
  ).toBe("utf-16le");
  expect(
    inspect("a.log", chunk(new Uint8Array([254, 255, 0, 65])))?.binary,
  ).toBe(false);
  expect(inspect("a.log", chunk(new Uint8Array([65, 0])))?.binary).toBe(true);
  expect(inspect("a.log", chunk(new Uint8Array(262144).fill(65)))).toBeNull();
  expect(inspect("a.log", chunk(new Uint8Array(262145).fill(65)))?.binary).toBe(
    false,
  );
  expect(
    decodePage(chunk(new Uint8Array([0xd6, 0xd0, 0xce, 0xc4])), 0, "gb18030")
      .text,
  ).toBe("中文");
});
it("分段保留中文、表情、超长行和换行，编辑不改变原文偏移", () => {
  for (const source of [
    "一😃中文".repeat(4500),
    "A".repeat(8191) + "\r\n" + "Hello\n".repeat(2300),
  ]) {
    const bytes = new TextEncoder().encode(source);
    const pages = Array.from(
      { length: Math.ceil(bytes.length / blockSize) },
      (_, i) => decodePage(chunk(bytes, i), i, "utf-8"),
    );
    expect(pages.map((x) => x.text).join("")).toBe(source);
    const first = pages[0]!;
    expect(
      decodePage(
        { ...chunk(bytes), edits: [[0, first.end, "新内容"]] },
        0,
        "utf-8",
      ),
    ).toEqual({ ...first, text: "新内容" });
  }
});

it("保留跨段围栏、表格和注释的状态，不保存原文", () => {
  const advanceText = (text: string, language = "md") =>
    advance(initial, { index: 0, start: 0, end: text.length, text }, language);
  expect(markdownPrefix(advanceText("~~~ts\nsecret"), "next")).toBe("~~~ts\n");
  expect(advanceText("/* secret", "ts").comment).toBe(true);
  expect(markdownPrefix(advanceText("|A|B|\n|---|---|\n"), "|1|2|")).toContain(
    "|---|---|",
  );
  expect(editedText("A\r\nB\r\n", "C\nB\n")).toBe("C\r\nB\r\n");
});
it("GB18030 超长行在双字节中间切分时按前块断点续读", () => {
  const bytes = new Uint8Array(10001);
  bytes[0] = 65;
  for (let i = 1; i < bytes.length; i += 2) bytes.set([214, 208], i);
  const a = decodePage(chunk(bytes), 0, "gb18030");
  const b = decodePage(chunk(bytes, 1), 1, "gb18030", a.end);
  expect(a.text + b.text).toBe("A" + "中".repeat(5000));
});
