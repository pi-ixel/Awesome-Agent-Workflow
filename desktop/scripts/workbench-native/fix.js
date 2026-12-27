export async function checkFix({ all, click, file, lines, press, shot, stage, wait }) {
  await file("FixCaller.java");
  const source = () => lines().map(el => el.textContent).join("\n");
  const original = "class FixCaller {\nFixApi api;\nvoid go(Long id){\napi.save(id);\n}\n}";
  const clean = () => !all('[data-hint="修改尚未写入磁盘"]').length;
  const problem = () => all('.cm-content [class*="aaw-problem-"]').find(el => lines()[3]?.contains(el) && el.textContent === "save");
  await wait(() => source() === original && clean(), "FixCaller source");
  await click(() => lines()[0], "activate FixCaller", 18);
  try {
    await wait(problem, "Java diagnostic");
  } catch (error) {
    const marks = all('.cm-content [class*="aaw-problem-"]').map(el => el.textContent);
    await stage("Java diagnostic marks=" + JSON.stringify(marks).slice(0, 80));
    throw error;
  }
  await press("F2", "F2", 113);
  await wait(() => all('.aaw-assistance[role="tooltip"]').some(el => el.textContent.includes("Expected String, received Long")), "F2 message");
  await press("Enter", "Enter", 13, 1);
  const choices = () => all('[aria-label="快速修复"][role="listbox"] [role="option"]');
  await wait(() => choices().length === 1 && choices()[0].textContent.includes("String.valueOf"), "Java fix choice");
  await shot(20);
  await press("Enter", "Enter", 13);
  const fixed = original.replace("save(id)", "save(java.lang.String.valueOf(id))");
  await wait(() => source() === fixed && !clean() && !problem(), "only argument changed");
  await shot(21);
  await press("z", "KeyZ", 90, 2);
  await wait(() => source() === original && clean() && problem(), "one undo restores diagnostic");
  await press("l", "KeyL", 76, 3);
  await wait(() => all('.aaw-assistance[role="tooltip"]').some(el => el.textContent.includes("格式化结果不完整，未修改源码")), "partial format feedback");
  if (source() !== original || !clean()) throw Error("partial format wrote draft");
  await shot(22);
  await stage("Java quick fix undo partial format retained");
}
