import { afterEach, describe, expect, it, vi } from "vitest";
import type { OfficeHost } from "../../../src/contracts/office/types.ts";
import { createOfficeService } from "../../../src/plugins/office/service.ts";

const initial = { revision: "original", snapshot: { body: "原文件" } };
const edited = { body: "已编辑" };
const pdf = "C:/project/notes.pdf";
const docx = "C:/project/report.docx";

function host() {
  let raw: string | null = null;
  return {
    read: vi.fn<OfficeHost["read"]>(() => Promise.resolve(initial)),
    readDraft: vi.fn<OfficeHost["readDraft"]>(() => Promise.resolve(raw)),
    writeDraft: vi.fn<OfficeHost["writeDraft"]>((_key, data) => {
      raw = data;
      return Promise.resolve();
    }),
    discardDraft: vi.fn<OfficeHost["discardDraft"]>(() => {
      raw = null;
      return Promise.resolve();
    }),
    save: vi.fn<OfficeHost["save"]>(() =>
      Promise.resolve({
        kind: "saved",
        revision: "saved",
      }),
    ),
  };
}

afterEach(() => vi.useRealTimers());

describe("Office 编辑草稿", () => {
  it("右栏重新挂载复用编辑状态，重启也可恢复", async () => {
    vi.useFakeTimers();
    const io = host();
    const office = createOfficeService(io);
    const document = await office.open(docx);
    document.update(edited);
    expect(await office.open(docx)).toBe(document);
    expect(io.read).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(400);
    expect((await createOfficeService(io).open(docx)).draft.snapshot).toEqual(
      edited,
    );
  });

  it("PDF 另存发生不支持的标注时保留草稿，也不允许覆盖源 PDF", async () => {
    const io = host();
    const office = createOfficeService(io);
    const document = await office.open(pdf);
    const annotation = {
      editState: { overlayObjects: { ink: { type: "annotation" } } },
    };
    document.update(annotation);
    await expect(document.save(pdf, true)).rejects.toThrow("另存");
    io.save.mockResolvedValueOnce({ kind: "unsupported" });
    await expect(document.save("C:/project/copy.pdf", false)).resolves.toEqual({
      kind: "unsupported",
    });
    expect(io.save).toHaveBeenCalledWith(
      pdf,
      "C:/project/copy.pdf",
      null,
      annotation,
      initial,
    );
    expect(io.discardDraft).not.toHaveBeenCalled();
    expect((await createOfficeService(io).open(pdf)).draft.snapshot).toEqual(
      annotation,
    );
  });

  it("外部冲突和无法保存的编辑保留源版本及编辑内容", async () => {
    const io = host();
    const document = await createOfficeService(io).open(docx);
    document.update(edited);
    io.save
      .mockResolvedValueOnce({ kind: "conflict" })
      .mockResolvedValueOnce({ kind: "unsupported" });
    expect((await document.save(docx, true)).kind).toBe("conflict");
    expect((await document.save(docx, true)).kind).toBe("unsupported");
    expect(io.save).toHaveBeenCalledWith(
      docx,
      docx,
      "original",
      edited,
      initial,
    );
    expect(io.discardDraft).not.toHaveBeenCalled();
    expect(document.draft.snapshot).toBe(edited);
  });

  it("写盘过程中继续输入时保留更新后的草稿和写盘版本", async () => {
    const io = host();
    const office = createOfficeService(io);
    const document = await office.open(docx);
    let finishSave:
      ((result: Awaited<ReturnType<OfficeHost["save"]>>) => void) | undefined;
    const exporting = new Promise<void>((resolve) => {
      io.save.mockImplementationOnce(
        () =>
          new Promise((complete) => {
            finishSave = complete;
            resolve();
          }),
      );
    });
    document.update(edited);
    const save = document.save(docx, true);
    await exporting;
    document.update({ body: "保存后继续编辑" });
    finishSave?.({ kind: "saved", revision: "saved" });
    await save;
    expect(document.isDirty).toBe(true);
    expect((await createOfficeService(io).open(docx)).draft).toMatchObject({
      revision: "saved",
      snapshot: { body: "保存后继续编辑" },
    });
  });
});
