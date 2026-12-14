"""Extract editable DrawingML presets from the ECMA-376 part 1 download."""

import io
import json
import sys
from pathlib import Path
from xml.etree import ElementTree as ET
from zipfile import ZipFile


LABELS = {
    "heart": ["心形"],
    "lightningBolt": ["闪电"],
    "moon": ["月牙", "月牙厚度（%）"],
    "plaque": ["凹角铭牌", "凹角半径（%）"],
    "teardrop": ["泪滴", "尖端伸长（%）"],
    "gear6": ["六齿齿轮", "齿高（%）", "齿宽（%）"],
    "gear9": ["九齿齿轮", "齿高（%）", "齿宽（%）"],
    "sun": ["太阳", "中心大小（%）"],
    "noSmoking": ["禁止符号", "斜线粗细（%）"],
    "irregularSeal1": ["不规则印章 1"],
    "irregularSeal2": ["不规则印章 2"],
    "diagStripe": ["斜条纹", "条纹宽度（%）"],
    "accentBorderCallout1": ["带强调线和边框的线形标注 1","第 1 点纵向位置（%）","第 1 点横向位置（%）","第 2 点纵向位置（%）","第 2 点横向位置（%）"],
    "accentBorderCallout2": ["带强调线和边框的线形标注 2","第 1 点纵向位置（%）","第 1 点横向位置（%）","第 2 点纵向位置（%）","第 2 点横向位置（%）","第 3 点纵向位置（%）","第 3 点横向位置（%）"],
    "accentBorderCallout3": ["带强调线和边框的线形标注 3","第 1 点纵向位置（%）","第 1 点横向位置（%）","第 2 点纵向位置（%）","第 2 点横向位置（%）","第 3 点纵向位置（%）","第 3 点横向位置（%）","第 4 点纵向位置（%）","第 4 点横向位置（%）"],
    "accentCallout1": ["带强调线的线形标注 1","第 1 点纵向位置（%）","第 1 点横向位置（%）","第 2 点纵向位置（%）","第 2 点横向位置（%）"],
    "accentCallout2": ["带强调线的线形标注 2","第 1 点纵向位置（%）","第 1 点横向位置（%）","第 2 点纵向位置（%）","第 2 点横向位置（%）","第 3 点纵向位置（%）","第 3 点横向位置（%）"],
    "accentCallout3": ["带强调线的线形标注 3","第 1 点纵向位置（%）","第 1 点横向位置（%）","第 2 点纵向位置（%）","第 2 点横向位置（%）","第 3 点纵向位置（%）","第 3 点横向位置（%）","第 4 点纵向位置（%）","第 4 点横向位置（%）"],
    "actionButtonBackPrevious": ["动作形状 · 上一页"],
    "actionButtonBeginning": ["动作形状 · 开始"],
    "actionButtonBlank": ["动作形状 · 空白"],
    "actionButtonDocument": ["动作形状 · 文档"],
    "actionButtonEnd": ["动作形状 · 末页"],
    "actionButtonForwardNext": ["动作形状 · 下一页"],
    "actionButtonHelp": ["动作形状 · 帮助"],
    "actionButtonHome": ["动作形状 · 首页"],
    "actionButtonInformation": ["动作形状 · 信息"],
    "actionButtonMovie": ["动作形状 · 影片"],
    "actionButtonReturn": ["动作形状 · 返回"],
    "actionButtonSound": ["动作形状 · 声音"],
    "bevel": ["棱台","边缘宽度（%）"],
    "borderCallout1": ["带边框的线形标注 1","第 1 点纵向位置（%）","第 1 点横向位置（%）","第 2 点纵向位置（%）","第 2 点横向位置（%）"],
    "borderCallout2": ["带边框的线形标注 2","第 1 点纵向位置（%）","第 1 点横向位置（%）","第 2 点纵向位置（%）","第 2 点横向位置（%）","第 3 点纵向位置（%）","第 3 点横向位置（%）"],
    "borderCallout3": ["带边框的线形标注 3","第 1 点纵向位置（%）","第 1 点横向位置（%）","第 2 点纵向位置（%）","第 2 点横向位置（%）","第 3 点纵向位置（%）","第 3 点横向位置（%）","第 4 点纵向位置（%）","第 4 点横向位置（%）"],
    "bracePair": ["双大括号","括号厚度（%）"],
    "bracketPair": ["双中括号","圆角大小（%）"],
    "callout1": ["线形标注 1","第 1 点纵向位置（%）","第 1 点横向位置（%）","第 2 点纵向位置（%）","第 2 点横向位置（%）"],
    "callout2": ["线形标注 2","第 1 点纵向位置（%）","第 1 点横向位置（%）","第 2 点纵向位置（%）","第 2 点横向位置（%）","第 3 点纵向位置（%）","第 3 点横向位置（%）"],
    "callout3": ["线形标注 3","第 1 点纵向位置（%）","第 1 点横向位置（%）","第 2 点纵向位置（%）","第 2 点横向位置（%）","第 3 点纵向位置（%）","第 3 点横向位置（%）","第 4 点纵向位置（%）","第 4 点横向位置（%）"],
    "can": ["圆柱","圆柱顶高度（%）"],
    "chartPlus": ["图表标记 · 加号"],
    "chartStar": ["图表标记 · 星号"],
    "chartX": ["图表标记 · 叉号"],
    "cloud": ["云形"],
    "cloudCallout": ["云形标注","尾部横向位置（%）","尾部纵向位置（%）"],
    "cornerTabs": ["四角标记"],
    "cube": ["立方体","立体深度（%）"],
    "doubleWave": ["双波形","波幅（%）","横向偏移（%）"],
    "ellipseRibbon": ["下弯带形","带高（%）","带宽（%）","弯曲深度（%）"],
    "ellipseRibbon2": ["上弯带形","带高（%）","带宽（%）","弯曲深度（%）"],
    "foldedCorner": ["折角页","折角大小（%）"],
    "funnel": ["漏斗"],
    "horizontalScroll": ["横向卷轴","卷轴边缘（%）"],
    "leftBrace": ["左大括号","圆角（%）","尖端位置（%）"],
    "leftBracket": ["左中括号","圆角（%）"],
    "lineInv": ["右上斜线"],
    "plaqueTabs": ["凹角标记"],
    "ribbon": ["上凸带形","带高（%）","带宽（%）"],
    "ribbon2": ["下凹带形","带高（%）","带宽（%）"],
    "rightBrace": ["右大括号","圆角（%）","尖端位置（%）"],
    "rightBracket": ["右中括号","圆角（%）"],
    "smileyFace": ["笑脸","嘴角弯曲（%）"],
    "squareTabs": ["四角方块"],
    "verticalScroll": ["纵向卷轴","卷轴边缘（%）"],
    "wave": ["单波形","波幅（%）","横向偏移（%）"],
}


def local(node):
    return node.tag.rsplit("}", 1)[-1]


def collect(shape, name):
    return shape.find(f"{{*}}{name}")


def shape_data(shape, labels):
    adjustment_list = collect(shape, "avLst")
    handles = {}
    handle_list = collect(shape, "ahLst")
    for handle in [] if handle_list is None else handle_list:
        for axis in ("X", "Y", "R", "Ang"):
            variable = handle.get(f"gdRef{axis}")
            if variable:
                handles[variable] = [handle.get(f"min{axis}"), handle.get(f"max{axis}")]
    adjustments = []
    for guide, label in zip([] if adjustment_list is None else adjustment_list, labels[1:], strict=True):
        name = guide.attrib["name"]
        formula, value = guide.attrib["fmla"].split()
        assert formula == "val"
        adjustments.append([name, int(value), label, *handles[name]])
    gd = collect(shape, "gdLst")
    cn = collect(shape, "cxnLst")
    text = collect(shape, "rect")
    paths = []
    for path in collect(shape, "pathLst"):
        paths.append([
            int(path.get("w", "0")),
            int(path.get("h", "0")),
            path.get("fill", "norm"),
            path.get("stroke", "true") != "false",
            [
                [local(command), *(command.attrib[key] for key in ("wR", "hR", "stAng", "swAng"))]
                if local(command) == "arcTo"
                else [local(command), *(value for pt in command for value in (pt.attrib["x"], pt.attrib["y"]))]
                for command in path
            ],
        ])
    return {
        "label": labels[0],
        "adjustments": adjustments,
        "guides": [] if gd is None else [[g.attrib["name"], g.attrib["fmla"].split()] for g in gd],
        "ports": [] if cn is None else [[p[0].attrib["x"], p[0].attrib["y"]] for p in cn],
        "text": None if text is None else [text.attrib[edge] for edge in "ltrb"],
        "paths": paths,
    }


with ZipFile(sys.argv[1]) as part:
    if "presetShapeDefinitions.xml" in part.namelist():
        definitions = ET.fromstring(part.read("presetShapeDefinitions.xml"))
    else:
        with ZipFile(io.BytesIO(part.read("OfficeOpenXML-DrawingMLGeometries.zip"))) as attachment:
            definitions = ET.fromstring(attachment.read("presetShapeDefinitions.xml"))
catalog = {name: shape_data(definitions.find(name), labels) for name, labels in LABELS.items()}
output = Path(__file__).with_name("shape-presets.json")
output.write_text(
    "{\n" + ",\n".join("  " + json.dumps(name) + ":" + json.dumps(data, ensure_ascii=False, separators=(",", ":"))
                      for name, data in catalog.items()) + "\n}\n",
    encoding="utf-8", newline="\n",
)


def handle_data(shape):
    # 坐标、约束和图形路径共用 DrawingML 公式，手绘轮廓仅需保留手柄依赖的公式。
    adjustments = [[a.get("name"), int(a.get("fmla").split()[1])] for a in collect(shape, "avLst")]
    names = [a[0] for a in adjustments]
    handles = []
    needed = set()
    for handle in collect(shape, "ahLst"):
        x, y = handle[0].get("x"), handle[0].get("y")
        needed.update((x, y))
        axes = []
        for axis in ("X", "Y", "Ang", "R"):
            ref = handle.get("gdRef" + axis)
            if ref:
                low, high = handle.get("min" + axis), handle.get("max" + axis)
                if shape.tag in ("star24", "star32"):
                    high = "50000"  # 两种星形的 pin 公式用比例，原上限 ssd2 是长度。
                axes.append([axis, names.index(ref), low, high])
                needed.update((low, high))
        handles.append([x, y, axes])
    if shape.tag == "wedgeRoundRectCallout":
        # 现有编辑器也允许编辑 adj3 圆角，补齐原定义漏掉的圆角手柄。
        handles.append(["u1", "t", [["X", 2, "0", "50000"]]])
        needed.add("u1")
    if shape.tag in LABELS or shape.tag in ("circularArrow", "leftCircularArrow", "leftRightCircularArrow"):
        return {"handles": handles}
    guides = []
    for guide in reversed(collect(shape, "gdLst")):
        name = guide.get("name")
        if name in needed:
            formula = guide.get("fmla").split()
            guides.append([name, formula])
            needed.remove(name)
            needed.update(formula[1:])
    return {"handles": handles, "adjustments": adjustments, "guides": guides[::-1]}


handle_catalog = {
    shape.tag: handle_data(shape)
    for shape in definitions
    if collect(shape, "ahLst") is not None and len(collect(shape, "ahLst")) and "Connector" not in shape.tag
}
# 该版压缩包重复了 upDownArrow，缺少 upArrow。上箭头的两个约束与下箭头镜像。
if "upArrow" not in handle_catalog:
    up = handle_catalog["upArrow"] = handle_data(definitions.find("downArrow"))
    up["handles"][0][1] = "b"
    up["handles"][1][1] = "head"
    up["guides"].append(["head", ["+-", "b", "0", "y1"]])
output.with_name("src").joinpath("shape-handles.js").write_text(
    "// 由 build-shape-presets.py 从 ECMA-376 几何定义生成。\n"
    "// prettier-ignore\n"
    "// eslint-disable-next-line @typescript-eslint/no-unused-vars -- 由 editor.html 中的手柄逻辑读取。\n"
    "const shapeHandlePresets = {\n"
    + ",\n".join("  " + json.dumps(name) + ":" + json.dumps(data, separators=(",", ":"))
                 for name, data in handle_catalog.items()) + "\n};\n",
    encoding="utf-8", newline="\n",
)
