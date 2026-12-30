import { afterEach, describe, expect, it } from "vitest";
import type { ReplyQuote } from "../../../../src/plugins/project/composer/replyQuotes.ts";
import type { SessionItem } from "../../../../src/plugins/project/conversation/types.ts";
import {
  findQuotedReply,
  locateReplyQuote,
  readReplySelection,
  readReplyText,
} from "../../../../src/plugins/project/conversation/ui/replyText.ts";

const quoteOf = (
  quote: string,
  rest: Partial<ReplyQuote> = {},
): ReplyQuote => ({
  id: "q",
  replyId: "gone",
  quote,
  prefix: "",
  suffix: "",
  comment: "",
  ...rest,
});
const mount = (html: string) => {
  document.body.innerHTML = `<div id="view">${html}</div>`;
  return document.getElementById("view")!;
};
const reply = (id: string, html: string) =>
  `<div data-item-id="${id}"><div data-reply-text>${html}</div><button>复制消息</button></div>`;
const select = (
  start: Node,
  startOffset: number,
  end: Node,
  endOffset: number,
) => {
  const selection = window.getSelection()!;
  selection.setBaseAndExtent(start, startOffset, end, endOffset);
  return selection;
};
afterEach(() => {
  window.getSelection()?.removeAllRanges();
  document.body.innerHTML = "";
});

describe("读取回复文字", () => {
  it("行内代码和链接不断行，块、换行和单元格各自分隔，忽略工具栏", () => {
    const view = mount(
      `<p>先跑 <code>npm test</code>，再看 <button>report.md</button>。</p>\n` +
        `<p>第一行<br>第二行</p>` +
        `<div data-file-find-ignore>ts 2 行</div>` +
        `<pre><code>a = 1;\n\nb = 2;</code></pre>` +
        `<table><tbody><tr><td>甲</td><td>乙</td></tr></tbody></table>` +
        `<button data-icon-hover-button>复制</button><svg><text>图</text></svg>`,
    );
    expect(readReplyText(view).text).toBe(
      "先跑 npm test，再看 report.md。\n第一行\n第二行\na = 1;\n\nb = 2;\n甲 | 乙",
    );
  });

  it("公式整体还原成 TeX", () => {
    const view = mount(
      `<p>时间 <span class="katex"><span class="katex-mathml"><math><mi>t</mi><annotation encoding="application/x-tex">t = 2^n</annotation></math></span><span class="katex-html" aria-hidden="true">t=2n</span></span> 秒</p>`,
    );
    expect(readReplyText(view).text).toBe("时间 $t = 2^n$ 秒");
  });
});

describe("选区", () => {
  it("只取回复正文，去掉首尾空白，多选到按钮上不影响", () => {
    const view = mount(reply("a", "<p> 第一段。 </p><p>第二段。</p>"));
    const selection = select(
      view.querySelector("p")!.firstChild!,
      0,
      view.querySelector("button")!.firstChild!,
      2,
    );
    expect(readReplySelection(view, selection)).toMatchObject({
      itemId: "a",
      quote: "第一段。 \n第二段。",
      suffix: "",
    });
  });

  it("三击整段会把终点落到下一条回复开头，仍算一条", () => {
    const view = mount(
      reply("a", "<p>第一条</p>") + reply("b", "<p>第二条</p>"),
    );
    const [first, second] = view.querySelectorAll("p");
    expect(
      readReplySelection(view, select(first!.firstChild!, 0, second!, 0)),
    ).toMatchObject({ itemId: "a", quote: "第一条" });
    expect(
      readReplySelection(
        view,
        select(first!.firstChild!, 0, second!.firstChild!, 2),
      ),
    ).toBeNull();
  });

  it("没有选区、只选中空白或选在别处时没有引用", () => {
    const view = mount(reply("a", "<p>正文 </p>") + "<p id='user'>提问</p>");
    const text = view.querySelector("p")!.firstChild!;
    expect(readReplySelection(view, select(text, 1, text, 1))).toBeNull();
    expect(readReplySelection(view, select(text, 2, text, 3))).toBeNull();
    const user = document.getElementById("user")!.firstChild!;
    expect(readReplySelection(view, select(user, 0, user, 2))).toBeNull();
  });
});

describe("找回原文", () => {
  it("重复的文字按前后文区分，换行和空白变化不影响", () => {
    const view = mount(
      "<p>先改 超时，再改 重试。</p><p>最后改 超时 上限。</p>",
    );
    const range = locateReplyQuote(
      view,
      quoteOf("超时", { prefix: "最后改", suffix: "\n上限" }),
    )!;
    expect(range.startContainer.textContent).toBe("最后改 超时 上限。");
    expect(range.toString()).toBe("超时");
    expect(locateReplyQuote(view, quoteOf("改\n超时，再改"))!.toString()).toBe(
      "改 超时，再改",
    );
    expect(locateReplyQuote(view, quoteOf("没有这句"))).toBeNull();
  });

  const said = (id: string, text: string, messageId?: string): SessionItem => ({
    kind: "assistant",
    id,
    text,
    isStreaming: false,
    createdAt: "",
    ...(messageId && { messageId }),
  });
  it("消息 ID 唯一时直接命中，拆成多段时再看原文", () => {
    const items = [
      said("1", "先看代码", "m1"),
      said("2", "看完了", "m2"),
      said("3", "把 **重试** 改成两次", "m2"),
    ];
    const found = (quote: ReplyQuote) => findQuotedReply(items, quote)?.item.id;
    expect(found(quoteOf("先看", { replyId: "m1" }))).toBe("1");
    expect(found(quoteOf("重试 改成两次", { replyId: "m2" }))).toBe("3");
  });

  it("重新载入后 ID 变了，靠原文和前后文找回；内容不在了返回空", () => {
    const items = [
      said("1", "超时改成 5 秒，见 [配置](D:/a/config.ts)"),
      said("2", "测试通过，超时没有再出现"),
    ];
    expect(
      findQuotedReply(items, quoteOf("超时", { suffix: "没有再出现" }))?.index,
    ).toBe(1);
    expect(findQuotedReply(items, quoteOf("5 秒，见 配置"))?.index).toBe(0);
    expect(findQuotedReply(items, quoteOf("完全无关的内容"))).toBeNull();
  });
});
