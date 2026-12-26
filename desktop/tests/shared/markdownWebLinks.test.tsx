import { fireEvent, render, screen } from "@testing-library/react";
import { expect, it, vi } from "vitest";
import { MarkdownView } from "../../src/shared/ui/MarkdownView.tsx";

const formats = {
  md: (url: string) => "[查看报告](" + url + ")",
  raw: (url: string) => url,
  angle: (url: string) => "<" + url + ">",
  wrapped: (url: string) => "[查看报告](<" + url + ">)",
  adjacent: (url: string) => "请打开：" + url,
  strong: (url: string) => "**" + url + "**",
  same: (url: string) => "[" + url + "](" + url + ")",
  ref: (url: string) => "[查看报告][test]\n\n[test]: " + url,
  stream: (url: string) => "[查看报告](" + url + ")",
};
type Format = keyof typeof formats;

// 和 WebView2 实测使用相同的参数、转义及边界字符。保留重复参数的先后次序。
const many =
  "?" +
  Array.from(
    { length: 160 },
    (_, i) => "p" + (i % 71) + "=" + i + "%2Fz%3D%26a%3Db%25%2B",
  ).join("&") +
  "&a=&a&b=A+B&to=https%3A%2F%2Fexample.test%2Fjump%3Fa%3D1%26b%3D2%23top&sig=xY%2Bz%2F4%3D%3D#/board?id=42&tab=2";

const signedMany = many.split("#")[0] + "&signature=aB9_d-5Z_";
const samples: [string, string, string?, Format[]?][] = [
  ["many", many, "", ["md", "raw", "angle"]],
  [
    "signed",
    "?X-Test-Algorithm=Test&X-Test-SignedHeaders=host%3Bdate&X-Test-Expires=3600&key=ab%2Bcd%2F01%3D&sig=a+B/C==",
  ],
  [
    "nested",
    "?redirect=https://example.test/a?x=1%26q%3DA+B&arr%5B%5D=a&arr%5B%5D=b&empty=&k=2&k=1#route?k=#end",
  ],
  [
    "encoded",
    "?p=%25%252B%3D%26%3F%23%2b%2f%2F%20%28%29&a=1+2&b=%E4%B8%AD%E6%96%87&c=a==",
  ],
  ["dollar", "?range=$5-$10&state=ready"],
  ["filter", "?$filter=name&$top=2&$orderby=created%20desc"],
  ["endkey", "?a=1&sig=abc_"],
  ["amp", "?a=1&amp;b=2"],
  ["paren", "?name=a)b&other=2"],
  ["cjk", "?a=1&b=2", "。"],

  ["unicode", "中文/🌏?q=重庆+开发&lang=中文&emoji=🥳#结果"],
  ["array", "?a[]=one&a[]=two&ids[0]=3&ids[2]=4&map[key]=val#section[22]"],
  ["symbols", "?x=a!$%26%27()*+,;=:@/?&n=~_-.#result"],
  ["pipe", "?filter=foo|bar&data={id:123}&done=1"],
  ["quote", "?q=O'Reilly&sig=a~_X~&r=1"],
  ["balance", "wiki/Page_(test)?q=(x(y)z)&flag=on#frag"],
  ["pct", "?q=98%&coupon=50%off&invalid=%2x&end=ok"],
  ["space", "?q=hello world&lang=zh", "", ["md", "wrapped", "raw"]],
  [
    "codepoints",
    "?q=%E7%A0%94%E5%8F%91%20test&selected=%7B%22a%22%3A%5B1%2C2%5D%7D",
  ],
  ["entity", "?lang=zh&copy;=123&ok=yes"],
  ["escape", "?id=abc\\_12&note=ok"],
  ["base64", "?s=v1.abc-DEF+/M==&a=Zz8%3D&b=~/path#hash?x=A-B_&y=="],

  ["manyend", signedMany, "", ["raw", "md", "angle", "stream"]],
  ["enddash", "?ticket=ab-cD-", "", ["raw"]],
  ["endtilde", "?ticket=ab_Cd~", "", ["raw"]],
  ["endbang", "?ticket=abc!", "", ["raw"]],
  ["endperiod", "?ticket=abc.", "", ["raw"]],
  ["endamp", "?ticket=abc&", "", ["raw"]],
  ["enddot", "?ticket=abc_", "。", ["raw"]],
  ["tail", "?id=10&ticket=abc_", "", ["strong", "angle", "same", "ref"]],
  ["uu", "?state=a)b&next=dashboard", "", ["wrapped", "angle", "stream"]],
  ["pencoded", "?state=a%29b&next=dashboard", "", ["md", "raw"]],
  ["range", "?range=$5-$10&state=ready", "", ["angle", "stream"]],
  ["dollarEsc", "?range=%245-%2410&state=ready", "", ["md", "raw"]],
  ["ptext", "?x=1&y=2", "，然后继续。", ["raw", "adjacent"]],
];
const cases = samples.flatMap(
  ([name, suffix, extra = "", styles = ["md", "raw"]]) =>
    styles.map((style: Format) => {
      const url = "https://example.test/t/" + name + "/" + suffix;
      return { name, style, url, text: formats[style](url) + extra };
    }),
);

it.each(cases)("原始网页地址 $name · $style", ({ text, url, style }) => {
  const open = vi.fn().mockResolvedValue(undefined);
  const supports = vi.fn(() => true);
  render(
    <MarkdownView
      text={text}
      streaming={style === "stream"}
      replyFiles={{ root: "D:/project", canOpenUrl: supports }}
      onOpenExternal={open}
    />,
  );
  const link = screen.getByRole("button");
  expect(link).toHaveAttribute("data-hint", url);
  expect(supports).toHaveBeenCalledWith(url);
  if (["raw", "angle", "adjacent", "strong"].includes(style))
    expect(link.textContent).toBe(url + "↗");
  if (["md", "wrapped", "ref", "stream"].includes(style))
    expect(link).toHaveAccessibleName("查看报告");
  fireEvent.click(link);
  expect(open).toHaveBeenCalledExactlyOnceWith(url);
});

it("同名链接、同一文档的图片与代码不串地址，也不把标题属性算入网址", () => {
  const first = "https://a.test/one?ref[]=1&sig=a_";
  const second = "https://b.test/two?user=中文&raw=abc_";
  const open = vi.fn().mockResolvedValue(undefined);
  const markup = [
    "[报告](" + first + ' "说明 \\"标题\\"") [报告](' + second + ")",
    "[![封面](https://media.example.test/img.png)](" + second + ")",
    "\x60" + first + "\x60",
    "~~~txt\n" + second + "\n~~~",
  ];
  render(
    <MarkdownView
      text={markup.join("\n\n")}
      onOpenExternal={open}
      canRenderMedia={false}
    />,
  );
  const buttons = screen
    .getAllByRole("button")
    .filter((button) => button.dataset.hint?.startsWith("https://"));
  expect(buttons).toHaveLength(3);
  for (const button of buttons) fireEvent.click(button);
  expect(open.mock.calls).toEqual([[first], [second], [second]]);
});

it("右键复制、悬浮提示和打开指向同一条原始链接", () => {
  const url = "https://test.example/p?a[]=1&sig=abc_";
  const open = vi.fn().mockResolvedValue(undefined);
  const writeText = vi.fn().mockResolvedValue(undefined);
  const previous = Object.getOwnPropertyDescriptor(navigator, "clipboard");
  Object.defineProperty(navigator, "clipboard", {
    configurable: true,
    value: { writeText },
  });
  try {
    render(<MarkdownView text={formats.md(url)} onOpenExternal={open} />);
    const link = screen.getByRole("button", { name: "查看报告" });
    expect(link).toHaveAttribute("data-hint", url);
    fireEvent.contextMenu(link);
    fireEvent.click(screen.getByRole("menuitem", { name: "复制链接" }));
    expect(writeText).toHaveBeenCalledExactlyOnceWith(url);
    expect(open).not.toHaveBeenCalled();
    fireEvent.click(link);
    expect(open).toHaveBeenCalledExactlyOnceWith(url);
  } finally {
    if (previous) Object.defineProperty(navigator, "clipboard", previous);
    else Reflect.deleteProperty(navigator, "clipboard");
  }
});

it("未完成的流式链接不能点击，前一段已完成的链接仍然可用", () => {
  const url = "https://a.test/report?sig=abc_";
  const open = vi.fn().mockResolvedValue(undefined);
  const contents = (text: string, streaming = true) => (
    <MarkdownView
      text={text}
      replyFiles={{ root: "D:/project" }}
      onOpenExternal={open}
      streaming={streaming}
    />
  );
  const view = render(contents("[查看报告](" + url));
  expect(screen.queryByRole("button")).toBeNull();
  view.rerender(contents(url));
  expect(screen.queryByRole("button")).toBeNull();
  view.rerender(contents(url + "\n\nhttps://b.test/incomplete"));
  fireEvent.click(screen.getByRole("button"));
  expect(open).toHaveBeenCalledExactlyOnceWith(url);
  view.rerender(contents(url + "more", false));
  fireEvent.click(screen.getByRole("button"));
  expect(open).toHaveBeenLastCalledWith(url + "more");
});

it("保留正文分界、行尾句点和嵌套括号，不会把邻近文字变成网址", () => {
  const open = vi.fn().mockResolvedValue(undefined);
  const url = "https://a.test/path";
  const other = "https://b.test/a_(b)?sig=abc_";
  render(
    <MarkdownView
      text={url + ". 后续正文 (" + other + ")，结束。"}
      onOpenExternal={open}
    />,
  );
  const links = screen.getAllByRole("button");
  expect(links.map((button) => button.dataset.hint)).toEqual([url, other]);
});

it("只剥离正文的外层括号，参数后的英文句号不吞入下一句", () => {
  const wiki = "https://a.test/wiki/Foo_(bar)";
  const sig = "https://a.test/?sig=abc";
  render(
    <MarkdownView
      text={"(" + wiki + ") 后文 " + sig + ". Next"}
      onOpenExternal={vi.fn()}
    />,
  );
  expect(
    screen.getAllByRole("button").map((button) => button.dataset.hint),
  ).toEqual([wiki, sig]);
});

it("引用定义里的原始链接保留实体、Unicode 和参数顺序", () => {
  const url = "https://a.test/report?x[]=中文&amp;sig=abc_";
  const open = vi.fn().mockResolvedValue(undefined);
  render(<MarkdownView text={formats.ref(url)} onOpenExternal={open} />);
  fireEvent.click(screen.getByRole("button"));
  expect(open).toHaveBeenCalledExactlyOnceWith(url);
});

it("同段正文有公式、价格区间和链接时，只有正文参与公式转义", () => {
  const url = "https://a.test/p?range=$5-$10&state=ready";
  const open = vi.fn().mockResolvedValue(undefined);
  const { container } = render(
    <MarkdownView
      text={"公式 $x^2$，价格 $5-$10。查看 " + url}
      onOpenExternal={open}
    />,
  );
  expect(container.querySelector(".katex")).toBeInTheDocument();
  expect(container).toHaveTextContent("价格 $5-$10");
  fireEvent.click(screen.getByRole("button", { name: url }));
  expect(open).toHaveBeenCalledExactlyOnceWith(url);
});

it("超长地址只在签名末尾有差异，更新后点击仍精确指向新地址", () => {
  const prefix = "https://a.test/report?q=" + "x".repeat(65536) + "&sig=";
  const open = vi.fn().mockResolvedValue(undefined);
  const view = render(
    <MarkdownView text={formats.md(prefix + "a_")} onOpenExternal={open} />,
  );
  fireEvent.click(screen.getByRole("button", { name: "查看报告" }));
  view.rerender(
    <MarkdownView text={formats.md(prefix + "b_")} onOpenExternal={open} />,
  );
  fireEvent.click(screen.getByRole("button", { name: "查看报告" }));
  expect(open.mock.calls).toEqual([[prefix + "a_"], [prefix + "b_"]]);
});
