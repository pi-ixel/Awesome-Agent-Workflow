use super::*;
use crate::draft::Draft;

const THEME: &str = "{D113A9D2-9D6B-4929-AA2D-F23B5EE8CBE7}";
const NONE: &str = "{2D5ABB26-0587-4C30-8999-92F81FD0307C}";
const GRID: &str = "{5940675A-B579-460E-94D1-54222C63F5DA}";

#[test]
fn style_gallery_resets_cell_paint_in_one_edit_including_same_style() -> Result<()> {
    let dir = tempfile::tempdir()?;
    let path = dir.path().join("gallery.pptx");
    let mut draft = Draft::create(&path)?;
    let id = draft.insert_table(
        0,
        0,
        None,
        TableSpec {
            style_id: Some(GRID.into()),
            data: vec![vec!["标题".into()]],
            rows: Some(4),
            cols: Some(4),
            ..Default::default()
        },
        "用户",
    )?;
    let table = draft.table(&id)?;
    let samples = table.style_thumbnails()?;
    assert_eq!(samples.as_object().unwrap().len(), 74);
    assert_eq!(samples[THEME]["background"]["color"], "#3459D4");
    assert_eq!(samples[THEME]["cells"][0][1], "#FFFFFF");
    assert!(samples[NONE]["borders"].as_array().unwrap().is_empty());
    assert_eq!(samples[GRID]["borders"].as_array().unwrap().len(), 10);
    let preview = draft.preview_table_style(table, NONE.into())?;
    assert!(preview.borders.is_empty());
    assert!(preview.style_background.is_none());
    assert_eq!(
        preview.rows[0][0].cell.as_ref().unwrap().fill,
        "transparent"
    );
    assert_eq!(table.style_id.as_deref(), Some(GRID));
    let ink = Paint {
        color: Some("#FF0066".into()),
        ..Default::default()
    };
    draft.change_table(
        &id,
        table.structure_version,
        TableOp::Batch {
            edits: vec![
                TableOp::SetCellFill {
                    row: 2,
                    col: 2,
                    fill: Some(FillStyle::Paint(ink.clone())),
                },
                TableOp::SetBorderPaint {
                    row: 2,
                    col: 2,
                    side: TableBorderSide::Left,
                    paint: Some(ink),
                },
                TableOp::SetBorderPaint {
                    row: 3,
                    col: 3,
                    side: TableBorderSide::DiagonalDown,
                    paint: Some(Paint::default()),
                },
                TableOp::SetBorderPaint {
                    row: 1,
                    col: 2,
                    side: TableBorderSide::Top,
                    paint: Some(Paint::default()),
                },
            ],
        },
        "用户",
    )?;
    let assert_clean = |table: &Table| {
        assert_eq!(table.rows[0][0].text, "标题");
        assert!(table.rows.iter().flatten().all(|c| {
            let cell = c.cell.as_ref().unwrap();
            !cell.direct_fill && cell.direct_borders.is_empty()
        }));
        assert!(table.borders.iter().all(|b| b.style.color.as_deref() != Some("#FF0066")));
    };
    let flags = draft.table(&id)?.style_flags;
    for style in [GRID, NONE, THEME] {
        let table = draft.table(&id)?;
        let before = draft.rev;
        let preview = draft.preview_table_style(table, style.into())?;
        assert_clean(&preview);
        assert_eq!(table.rows[1][1].cell.as_ref().unwrap().fill, "#FF0066");
        assert_eq!(draft.rev, before);
        draft.change_table(&id, table.structure_version, TableOp::Style { id: style.into() }, "用户")?;
        assert_eq!(draft.rev, before + 1);
        let table = draft.table(&id)?;
        assert_clean(table);
        assert_eq!(table.style_id.as_deref(), Some(style));
        assert_eq!(table.style_flags, flags);
        assert_eq!(table.style_background, preview.style_background);
        assert_eq!(table.borders.len(), preview.borders.len());
        if style == NONE { assert!(table.borders.is_empty()); }
        if style == THEME { assert_eq!(table.rows[0][0].color, "#FFFFFF"); }
        draft.undo(draft.rev, false)?;
        let restored = draft.table(&id)?;
        assert_eq!(restored.style_id.as_deref(), Some(GRID));
        assert_eq!(restored.rows[1][1].cell.as_ref().unwrap().fill, "#FF0066");
        assert!(restored.borders.iter().any(|b| b.style.color.as_deref() == Some("#FF0066")));
        assert!(restored.rows[0][1].cell.as_ref().unwrap().direct_borders.contains(&TableBorderSide::Top));
    }
    draft.change_table(&id, draft.table(&id)?.structure_version, TableOp::ClearStyleOverrides, "用户")?;
    assert_clean(draft.table(&id)?);
    draft.undo(draft.rev, false)?;
    draft.change_table(&id, draft.table(&id)?.structure_version, TableOp::Style { id: THEME.into() }, "用户")?;
    draft.save()?;
    let reopened = Draft::open(&path)?;
    let table = reopened.table(&id)?;
    assert_eq!(table.style_id.as_deref(), Some(THEME));
    assert_clean(table);
    Ok(())
}

#[test]
fn first_style_removes_generated_grid_without_changing_margins_or_enabling_flags() -> Result<()> {
    let dir = tempfile::tempdir()?;
    let path = dir.path().join("首次套用样式.pptx");
    let mut draft = Draft::create(&path)?;
    let id = draft.insert_table(
        0, 0, None,
        TableSpec { rows: Some(2), cols: Some(3), ..Default::default() },
        "用户",
    )?;
    draft.change_table(
        &id, draft.table(&id)?.structure_version,
        TableOp::Margins {
            row: 1, col: 1, rows: 1, cols: 1,
            padding: [Some(12700), Some(25400), Some(38100), Some(165100)],
        },
        "用户",
    )?;
    let source = draft.table(&id)?;
    assert_eq!(source.style_flags, [false; 6]);
    assert!(source.style_id.is_none() && !source.borders.is_empty());
    let padding = source.rows[0][0].cell.as_ref().unwrap().padding;
    let preview = draft.preview_table_style(source, NONE.into())?;
    assert!(preview.borders.is_empty());
    assert_eq!(preview.style_flags, source.style_flags);
    draft.change_table(&id, source.structure_version, TableOp::Style { id: NONE.into() }, "用户")?;
    draft.save()?;
    let reopened = Draft::open(&path)?;
    let table = reopened.table(&id)?;
    assert_eq!(table.style_flags, [false; 6]);
    assert_eq!(table.rows[0][0].cell.as_ref().unwrap().padding, padding);
    assert!(table.borders.is_empty());
    assert!(table.rows.iter().flatten().all(|c| !c.cell.as_ref().unwrap().direct_fill));
    Ok(())
}

#[test]
fn border_properties_preserve_mixed_strokes_and_missing_edges() -> Result<()> {
    let dir = tempfile::tempdir()?;
    let path = dir.path().join("属性独立.pptx");
    let mut draft = Draft::create(&path)?;
    let id = draft.insert_table(
        0, 0, None,
        TableSpec { rows: Some(2), cols: Some(2), style_id: Some(GRID.into()), ..Default::default() },
        "用户",
    )?;
    let apply = |draft: &mut Draft, range: &str, mode: &str, color: &str, width: f64, dash: &str| {
        let op = serde_json::from_value(serde_json::json!({
            "kind":"setBorders","area":[1,1,1,1],"range":range,"mode":mode,
            "color":color,"widthPt":width,"dash":dash
        }))?;
        let op: TableOp = op;
        let table = draft.table(&id)?;
        let preview = table.preview_borders(op.clone())?;
        draft.change_table(&id, table.structure_version, op, "用户")?;
        let actual = &draft.table(&id)?.borders;
        assert_eq!(preview.len(), actual.len(), "{range} {mode}");
        for (a, b) in preview.iter().zip(actual) {
            assert_eq!(a.points, b.points);
            assert!(same_border_appearance(&a.style, &b.style), "{range} {mode}: {a:?} {b:?}");
        }
        Ok::<_, anyhow::Error>(())
    };
    // 相邻格仅一侧有显式无框线，另一侧的主题线不能在修改属性时重新出现。
    draft.change_table(
        &id,
        draft.table(&id)?.structure_version,
        TableOp::SetBorderPaint {
            row: 1, col: 2, side: TableBorderSide::Left, paint: Some(Paint::default()),
        },
        "用户",
    )?;
    let hidden_rev = draft.rev;
    for mode in ["color", "width", "dash"] {
        apply(&mut draft, "right", mode, "#FF0000", 6., "dot")?;
    }
    assert_eq!(draft.rev, hidden_rev);
    apply(&mut draft, "none", "range", "#123456", 1., "solid")?;
    let rev = draft.rev;
    for mode in ["color", "width", "dash"] {
        apply(&mut draft, "all", mode, "#FF0000", 6., "dot")?;
    }
    assert_eq!(draft.rev, rev);
    apply(&mut draft, "top", "paint", "#113355", 3., "solid")?;
    apply(&mut draft, "bottom", "paint", "#668822", 0.75, "lgDash")?;
    apply(&mut draft, "all", "color", "#FF0000", 6., "dot")?;
    use TableBorderSide::{Top, Bottom, Left, Right};
    let check = |table: &Table| {
        let cell = table.rows[0][0].cell.as_ref().unwrap();
        assert_eq!(cell.border_strokes.len(), 2);
        assert_eq!(cell.border_strokes[&Top].width, 4.);
        assert_eq!(cell.border_strokes[&Top].dash, LineDash::Solid);
        assert_eq!(cell.border_strokes[&Bottom].width, 1.);
        assert_eq!(cell.border_strokes[&Bottom].dash, LineDash::LgDash);
        assert_eq!(cell.border_colors[&Top].0, "#FF0000");
        assert_eq!(cell.border_colors[&Bottom].0, "#FF0000");
        assert_eq!(table.rows[1][0].cell.as_ref().unwrap().border_colors[&Top].0, "#FF0000");
    };
    check(draft.table(&id)?);
    apply(&mut draft, "all", "width", "#000000", 1.5, "solid")?;
    let cell = draft.table(&id)?.rows[0][0].cell.as_ref().unwrap();
    assert_eq!(cell.border_strokes[&Bottom].width, 2.);
    assert_eq!(cell.border_strokes[&Bottom].dash, LineDash::LgDash);
    assert_eq!(cell.border_colors[&Bottom].0, "#FF0000");
    apply(&mut draft, "all", "dash", "#000000", 6., "dot")?;
    let cell = draft.table(&id)?.rows[0][0].cell.as_ref().unwrap();
    assert_eq!(cell.border_strokes[&Top].width, 2.);
    assert_eq!(cell.border_strokes[&Top].dash, LineDash::Dot);
    assert_eq!(cell.border_colors[&Top].0, "#FF0000");
    apply(&mut draft, "all", "range", "#114488", 3., "dash")?;
    let cell = draft.table(&id)?.rows[0][0].cell.as_ref().unwrap();
    for side in [Top, Bottom, Left, Right] {
        let color = if matches!(side, Left | Right) { "#114488" } else { "#FF0000" };
        assert_eq!(cell.border_colors[&side].0, color);
        assert_eq!(cell.border_strokes[&side].width, 4.);
        assert_eq!(cell.border_strokes[&side].dash, LineDash::Dash);
    }
    for batch in (draft.rev - 2..=draft.rev).rev() {
        draft.undo(batch, false)?;
    }
    check(draft.table(&id)?);
    draft.save()?;
    check(Draft::open(&path)?.table(&id)?);
    Ok(())
}

#[test]
fn range_borders_only_touch_selected_segments_after_reopen() -> Result<()> {
    for horizontal in [false, true] {
        let dir = tempfile::tempdir()?;
        let path = dir.path().join("边框.pptx");
        let mut draft = Draft::create(&path)?;
        let id = draft.insert_table(
            0,
            0,
            None,
            TableSpec {
                rows: Some(2),
                cols: Some(2),
                style_id: Some(GRID.into()),
                ..Default::default()
            },
            "用户",
        )?;
        let (rows, cols, side, other) = if horizontal {
            (1, 2, "top", TableBorderSide::Bottom)
        } else {
            (2, 1, "left", TableBorderSide::Right)
        };
        draft.change_table(
            &id,
            draft.table(&id)?.structure_version,
            TableOp::Merge {
                row: 1,
                col: 1,
                rows,
                cols,
            },
            "用户",
        )?;
        let before = draft.table(&id)?.structure_version;
        let op = |area: [usize; 4]| {
            serde_json::from_value(serde_json::json!({
            "kind":"setBorders", "area":area,"range":side,"color":"#FF0066","widthPt":2.25,"dash":"lgDash"
        })).unwrap()
        };
        assert!(
            draft
                .change_table(&id, before, op([1, 1, 1, 1]), "用户")
                .is_err()
        );
        let rev = draft.rev;
        draft.change_table(&id, before, op([2, 2, 1, 1]), "用户")?;
        assert_eq!(draft.rev, rev + 1);
        let check = |table: &Table| {
            let lines: Vec<_> = table
                .borders
                .iter()
                .filter(|b| b.style.color.as_deref() == Some("#FF0066"))
                .collect();
            assert_eq!(lines.len(), 1);
            let line = lines[0];
            assert_eq!(line.style.width, 3.);
            assert_eq!(line.style.dash, LineDash::LgDash);
            let target = &table.rows[1][1];
            assert!(
                (line.points[0] - target.x).abs() < 0.01
                    && (line.points[1] - target.y).abs() < 0.01
            );
            assert!(
                !table.rows[0][0]
                    .cell
                    .as_ref()
                    .unwrap()
                    .direct_borders
                    .contains(&other)
            );
        };
        check(draft.table(&id)?);
        draft.undo(draft.rev, false)?;
        assert!(
            !draft
                .table(&id)?
                .borders
                .iter()
                .any(|b| b.style.color.as_deref() == Some("#FF0066"))
        );
        draft.change_table(
            &id,
            draft.table(&id)?.structure_version,
            op([2, 2, 1, 1]),
            "用户",
        )?;
        draft.save()?;
        check(Draft::open(&path)?.table(&id)?);
    }
    Ok(())
}

#[test]
fn diagonal_borders_follow_merged_cells_and_clear_without_touching_neighbors() -> Result<()> {
    let dir = tempfile::tempdir()?;
    let path = dir.path().join("斜线.pptx");
    let mut draft = Draft::create(&path)?;
    let id = draft.insert_table(
        0,
        0,
        None,
        TableSpec {
            rows: Some(2),
            cols: Some(2),
            ..Default::default()
        },
        "用户",
    )?;
    let mut edit = |op| draft.change_table(&id, draft.table(&id)?.structure_version, op, "用户");
    edit(TableOp::Merge {
        row: 1,
        col: 1,
        rows: 1,
        cols: 2,
    })?;
    let borders = |range: &str, rows: usize, color: &str| {
        serde_json::from_value(serde_json::json!({
            "kind":"setBorders","area":[1,1,rows,2],"range":range,"color":color,"widthPt":3
        }))
        .unwrap()
    };
    edit(borders("diagonalDown", 2, "#115599"))?;
    edit(borders("diagonalUp", 1, "#118866"))?;
    edit(borders("diagonalDown", 1, "#CC2244"))?;
    let count = |table: &Table, color: &str| {
        table
            .borders
            .iter()
            .filter(|b| b.style.color.as_deref() == Some(color) && b.style.width == 4.)
            .count()
    };
    let check = |table: &Table| {
        assert_eq!(count(table, "#115599"), 2);
        assert_eq!(count(table, "#118866"), 1);
        assert_eq!(count(table, "#CC2244"), 1);
    };
    check(draft.table(&id)?);
    draft.change_table(
        &id,
        draft.table(&id)?.structure_version,
        borders("none", 1, "#000000"),
        "用户",
    )?;
    assert_eq!(count(draft.table(&id)?, "#CC2244"), 0);
    assert_eq!(count(draft.table(&id)?, "#118866"), 0);
    assert_eq!(count(draft.table(&id)?, "#115599"), 2);
    draft.undo(draft.rev, false)?;
    draft.save()?;
    check(Draft::open(&path)?.table(&id)?);
    Ok(())
}
