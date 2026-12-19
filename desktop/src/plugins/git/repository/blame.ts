export function blameRows(raw: string) {
  const rows: { id: string; author: string; text: string }[] = [];
  let id = "",
    author = "";
  for (const line of raw.split("\n")) {
    if (/^[a-f0-9]{40,64} \d+ \d+/.test(line)) id = line.split(" ")[0]!;
    else if (line.startsWith("author ")) author = line.slice(7);
    else if (line.startsWith("\t"))
      rows.push(/^0+$/.test(id)?{id:"",author:"未提交",text:line.slice(1)}:{id,author,text:line.slice(1)});
  }
  return rows;
}
