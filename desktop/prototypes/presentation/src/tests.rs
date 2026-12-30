use super::*;
use std::io::Cursor;
use zip::{ZipWriter, write::SimpleFileOptions};
fn fixture() -> Result<tempfile::TempDir> {
    fixture_with("")
}

#[test]
fn paragraph_batch_validates_every_target_and_undoes_as_one_edit() -> Result<()> {
    let directory = tempfile::tempdir()?;
    let path = directory.path().join("paragraphs.pptx");
    let mut draft = Draft::create(&path)?;
    let id = draft.insert_text_box(0, 0, None, "甲\n乙\n丙".into(), "用户")?;
    let shape = draft.shape(&id)?;
    let flow = shape.flow_paragraphs();
    assert_eq!(flow.len(), 3);
    let versions: Vec<_> = flow.iter().map(|paragraph| {
        if shape.paragraphs.is_empty() { shape.version } else { paragraph.version() }
    }).collect();
    let selected = [(0, versions[0]), (1, versions[1])];
    let choice = || document::MarkerChoice::parse("arabicParenBoth");
    let rev = draft.rev;
    assert!(draft.edit_paragraphs(&id, &[(0, versions[0]), (1, versions[1] + 1)],
        ParagraphEdit::Marker(choice()?), "用户", false).is_err());
    assert_eq!(draft.rev, rev);
    assert!(draft.shape(&id)?.flow_paragraphs().iter().all(|paragraph|
        paragraph.list_style.as_ref().and_then(|style| style.marker.as_ref()).is_none()));
    draft.edit_paragraphs(&id, &selected, ParagraphEdit::Marker(choice()?), "用户", false)?;
    let batch = draft.history.last().unwrap().id;
    assert_eq!(draft.rev, rev + 1);
    draft.undo(batch, false)?;
    assert!(draft.shape(&id)?.flow_paragraphs().iter().all(|paragraph|
        paragraph.list_style.as_ref().and_then(|style| style.marker.as_ref()).is_none()));
    draft.undo(batch, true)?;
    draft.save()?;
    let reopened = Draft::open(&path)?;
    let shape = reopened.deck.slides[0].shapes.iter().find(|shape| shape.text.contains("乙")).unwrap();
    assert_eq!(shape.flow_paragraphs().iter().map(|paragraph|
        paragraph.list_style.as_ref().and_then(|style| style.marker.as_ref())
            .is_some_and(|marker| matches!(&marker.kind, document::ParagraphMarkerKind::Numbered { scheme, .. } if scheme == "arabicParenBoth"))
    ).collect::<Vec<_>>(), [true, true, false]);
    Ok(())
}

#[test]
fn font_catalogue_reads_slide_theme_and_embedded_family_names() -> Result<()> {
    let mut zip = ZipWriter::new(Cursor::new(Vec::new()));
    for (name, xml) in [
        ("ppt/slides/slide1.xml", r#"<slide><latin typeface="Arial"/><ea typeface="微软雅黑"/><latin typeface="+mn-lt"/></slide>"#),
        ("ppt/theme/theme1.xml", r#"<theme><font typeface="맑은 고딕"/><font typeface="Arial"/><font typeface=""/></theme>"#),
        ("ppt/theme/theme2.xml", r#"<a:majorFont xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main"><a:font script="Thai" typeface="Unused theme fallback"/></a:majorFont>"#),
        ("ppt/presentation.xml", r#"<presentation><font typeface="Embedded Family"/></presentation>"#),
        ("docProps/core.xml", r#"<properties typeface="not a document font"/>"#),
    ] {
        zip.start_file(name, SimpleFileOptions::default())?;
        std::io::Write::write_all(&mut zip, xml.as_bytes())?;
    }
    assert_eq!(
        pptx::font_families(&zip.finish()?.into_inner())?,
        ["Arial", "Embedded Family", "微软雅黑", "맑은 고딕"],
    );
    Ok(())
}

#[test]
fn dragged_geometry_keeps_bounds_and_connector_direction_after_saving() -> Result<()> {
    let work = fixture()?;
    let path = work.path().join("demo.pptx");
    let mut draft = Draft::open(&path)?;
    let rectangle = dispatch(&mut draft, json!({
        "op": "insertShape", "path": "/slide[1]", "version": 0,
        "geometry": "rect", "drag": [400., 300., 100., 150.]
    }), true)?;
    let line = dispatch(&mut draft, json!({
        "op": "insertShape", "path": "/slide[1]", "version": rectangle["orderVersion"],
        "geometry": "line", "drag": [300., 50., 100., 50.]
    }), true)?;
    let expect_positions = |doc: &Draft| -> Result<()> {
        let shape = doc.shape(rectangle["insertedObject"].as_str().unwrap())?;
        assert_eq!([shape.x, shape.y, shape.w, shape.h], [100., 150., 300., 150.]);
        let shape = doc.shape(line["insertedObject"].as_str().unwrap())?;
        assert_eq!(shape.endpoints, Some([300., 50., 100., 50.]));
        Ok(())
    };
    expect_positions(&draft)?;
    assert_eq!(draft.history.len(), 2);
    draft.save()?;
    expect_positions(&Draft::open(&path)?)?;
    Ok(())
}

#[test]
fn connector_detach_on_delete_roundtrip() -> Result<()> {
    let dir = tempfile::tempdir()?;
    let path = dir.path().join("ports.pptx");
    let mut draft = Draft::create(&path)?;
    let mut add = |kind: &str, drag: [i32; 4], bind: Value| -> Result<String> {
        let result = dispatch(&mut draft, json!({
            "op": "insertShape", "path": "/slide[1]", "version": 0,
            "geometry": kind, "drag": drag, "bind": bind
        }), true)?;
        Ok(result["insertedObject"].as_str().unwrap().into())
    };
    let a = add("rect", [10, 50, 100, 150], Value::Null)?;
    let b = add("ellipse", [350, 200, 450, 300], Value::Null)?;
    let line = add("elbow3", [100, 100, 350, 250], json!([
        {"target": a, "index": 3}, {"target": b, "index": 2}
    ]))?;
    let ends = draft.shape(&line)?.connections;
    assert!(ends.iter().all(Option::is_some));
    draft.save()?;
    let mut draft = Draft::open(&path)?;
    let points = draft.shape(&line)?.endpoints;
    draft.remove_object(&a, draft.rev, "用户")?;
    let deleted = draft.rev;
    assert_eq!(draft.shape(&line)?.connections, [None, ends[1]]);
    assert_eq!(draft.shape(&line)?.endpoints, points);
    draft.undo(deleted, false)?;
    assert_eq!(draft.shape(&line)?.connections, ends);
    draft.undo(deleted, true)?;
    draft.save()?;
    let reopened = Draft::open(&path)?;
    assert_eq!(reopened.shape(&line)?.connections, [None, ends[1]]);
    assert_eq!(reopened.shape(&line)?.endpoints, points);
    Ok(())
}

#[test]
fn issue_713_large_elbow_adjustments_survive_real_pptx_edits() -> Result<()> {
    let dir = tempfile::tempdir()?;
    let path = dir.path().join("large-elbow.pptx");
    let mut draft = Draft::create(&path)?;
    let result = dispatch(&mut draft, json!({
        "op":"insertShape","path":"/slide[1]","version":0,
        "geometry":"elbow3","drag":[100,50,99,200]
    }), true)?;
    let id = result["insertedObject"].as_str().unwrap();
    for value in [-228600., -76200., 0.5] {
        let version = draft.shape(id)?.route_version;
        dispatch(&mut draft, json!({"op":"set","changes":[{
            "object":id,"property":"route","text":json!([value]).to_string(),"version":version
        }]}), true)?;
        draft.save()?;
        draft = Draft::open(&path)?;
        assert_eq!(draft.shape(id)?.geometry.as_ref().unwrap().route, Some(vec![value]));
    }
    Ok(())
}

#[test]
fn connector_obstacle_detour_keeps_native_bends() -> Result<()> {
    let dir = tempfile::tempdir()?;
    let path = dir.path().join("obstacles.pptx");
    let mut draft = Draft::create(&path)?;
    let mut add = |drag: [i32; 4]| -> Result<Value> {
        Ok(dispatch(&mut draft, json!({
            "op": "insertShape", "path": "/slide[1]", "version": 0,
            "geometry": "rect", "drag": drag
        }), true)?["insertedObject"].clone())
    };
    let a = add([10, 50, 100, 150])?;
    let b = add([350, 50, 450, 150])?;
    add([160, 50, 260, 150])?;
    let result = dispatch(&mut draft, json!({
        "op": "insertShape", "path": "/slide[1]", "version": 0,
        "geometry": "elbow3", "bind": [{"target":a,"index":3},{"target":b,"index":1}]
    }), true)?;
    let id = result["insertedObject"].as_str().unwrap();
    let geometry = draft.shape(id)?.geometry.as_ref().unwrap();
    assert_eq!(geometry.kind, document::GeometryKind::Elbow5);
    let route = geometry.route.clone().unwrap();
    assert!((route[1] * 0.0625).abs() > 50.);
    draft.save()?;
    let mut reopened = Draft::open(&path)?;
    let line = reopened.shape(id)?;
    assert_eq!(line.geometry.as_ref().unwrap().route.as_ref(), Some(&route));
    let version = line.route_version;
    dispatch(&mut reopened, json!({"op":"set","changes":[{"object":id,"property":"route","text":"[0.3,0.4,0.7]","version":version}]}), true)?;
    let version = reopened.shape(id)?.route_version;
    dispatch(&mut reopened, json!({"op":"set","changes":[{"object":id,"property":"route","text":"auto","version":version}]}), true)?;
    assert!(reopened.shape(id)?.geometry.as_ref().unwrap().route.as_ref().unwrap()[1].abs() > 700.);
    // Previous builds computed the bend against 1/16 px before OOXML rounding.
    let mut legacy = route.clone();
    legacy[1] = legacy[1].signum() * 57. / 0.0625;
    let version = reopened.shape(id)?.route_version;
    dispatch(&mut reopened, json!({"op":"set","changes":[{"object":id,"property":"route","text":serde_json::to_string(&legacy)?,"version":version}]}), true)?;
    let target = b.as_str().unwrap();
    for y in [70, 85, 50] {
        let version = reopened.shape(target)?.geometry_versions[1];
        dispatch(&mut reopened, json!({"op":"set","changes":[{"object":target,"property":"y","text":y.to_string(),"version":version}]}), true)?;
        let line = reopened.shape(id)?;
        let bend = line.geometry.as_ref().unwrap().route.as_ref().unwrap()[1];
        let [_, start, _, end] = line.endpoints.unwrap();
        assert!(((end - start) * bend).abs() > 50. && ((end - start) * bend).abs() < 60.);
    }
    let version = reopened.shape(id)?.route_version;
    dispatch(&mut reopened, json!({"op":"set","changes":[{"object":id,"property":"route","text":"[0.3,0.4,0.7]","version":version}]}), true)?;
    let version = reopened.shape(target)?.geometry_versions[1];
    dispatch(&mut reopened, json!({"op":"set","changes":[{"object":target,"property":"y","text":"70","version":version}]}), true)?;
    assert_eq!(reopened.shape(id)?.geometry.as_ref().unwrap().route, Some(vec![0.3,0.4,0.7]));
    Ok(())
}

#[test]
fn flat_connector_reroute_roundtrip() -> Result<()> {
    let dir = tempfile::tempdir()?;
    let path = dir.path().join("flat.pptx");
    let mut draft = Draft::create(&path)?;
    for (geometry, drag) in [("rect",[160,50,260,150]),("elbow5",[100,100,350,100]),("elbow3",[200,10,200,190])] {
        let result = dispatch(&mut draft, json!({"op":"insertShape","path":"/slide[1]","version":0,"geometry":geometry,"drag":drag}), true)?;
        if geometry == "rect" { continue; }
        let id = result["insertedObject"].as_str().unwrap();
        let version = draft.shape(id)?.route_version;
        dispatch(&mut draft, json!({"op":"set","changes":[{"object":id,"property":"route","text":"auto","version":version}]}), true)?;
        let line = draft.shape(id)?;
        let axis = usize::from(geometry == "elbow5");
        let points = line.endpoints.unwrap();
        let bend = line.geometry.as_ref().unwrap().route.as_ref().unwrap()[axis];
        assert!(((points[axis+2]-points[axis])*bend).abs() > 40.);
    }
    draft.save()?;
    let reopened = Draft::open(&path)?;
    for line in reopened.deck.slides[0].shapes.iter().filter(|s| s.endpoints.is_some()) {
        assert!(line.w > 0. && line.h > 0.);
    }
    Ok(())
}

fn wave_fixture() -> Vec<u8> {
    let mut wav =
        b"RIFF\0\0\0\0WAVEfmt \x10\0\0\0\x01\0\x01\0\x80>\0\0\0}\0\0\x02\0\x10\0data\x02\0\0\0\0\0"
            .to_vec();
    let size = (wav.len() - 8) as u32;
    wav[4..8].copy_from_slice(&size.to_le_bytes());
    wav
}

fn wave_request(data: Vec<u8>) -> draft::MediaInsertion {
    draft::MediaInsertion {
        format: document::MediaFormat::Wav,
        name: None,
        frame: [None; 4],
        data,
        poster: None,
    }
}

#[test]
fn redo_target_follows_undo_order_after_recovery_and_resets_on_new_edits() -> Result<()> {
    let dir = tempfile::tempdir()?;
    let file = dir.path().join("history.pptx");
    let checkpoint = dir.path().join("draft.json");
    let mut draft = Draft::create(&file)?;
    draft.save()?;
    let original = fs::read(&file)?;
    draft.insert_slide(0, 1, false, draft.order_version, "用户")?;
    let first = draft.rev;
    draft.insert_slide(0, 2, false, draft.order_version, "Agent")?;
    let second = draft.rev;
    draft.undo(second, false)?;
    draft.undo(first, false)?;
    assert_eq!(draft.redo_target(), Some(first));
    draft.checkpoint(&checkpoint)?;
    let mut restored = Draft::open(&file)?;
    restored.recover(&checkpoint)?;
    assert_eq!(restored.redo_target(), Some(first));
    restored.undo(first, true)?;
    assert_eq!(restored.redo_target(), Some(second));
    restored.undo(second, true)?;
    assert_eq!(restored.redo_target(), None);
    restored.undo(second, false)?;
    restored.insert_slide(0, 2, false, restored.order_version, "Agent")?;
    assert_eq!(restored.redo_target(), None);
    assert_eq!(fs::read(&file)?, original);
    Ok(())
}

#[test]
fn inserted_audio_is_recovered_and_shared_by_copied_pages() -> Result<()> {
    let dir = tempfile::tempdir()?;
    let path = dir.path().join("media.pptx");
    let checkpoint = dir.path().join("draft.json");
    let mut draft = Draft::create(&path)?;
    draft.save()?;
    let original = fs::read(&path)?;
    let wav = wave_fixture();
    assert!(
        draft
            .insert_media(0, 0, None, wave_request(wav[..37].to_vec()), "用户")
            .is_err()
    );
    let id = draft.insert_media(0, 0, None, wave_request(wav.clone()), "用户")?;
    let insertion = draft.rev;
    let asset = draft
        .shape(&id)?
        .media
        .as_ref()
        .unwrap()
        .asset
        .clone()
        .unwrap();
    draft.insert_slide(0, 1, false, 0, "用户")?;
    assert_eq!(fs::read(&path)?, original);
    draft.checkpoint(&checkpoint)?;
    let mut draft = Draft::open(&path)?;
    draft.recover(&checkpoint)?;
    assert_eq!(draft.media(&asset)?, ("audio/wav", wav.clone()));
    assert_eq!(
        draft.deck.slides[1].shapes[0]
            .media
            .as_ref()
            .unwrap()
            .asset
            .as_deref(),
        Some(asset.as_str())
    );
    draft.undo(insertion, false)?;
    assert!(draft.shape(&id).is_err());
    assert_eq!(draft.media(&asset)?.1, wav);
    draft.undo(insertion, true)?;
    draft.save()?;
    let disk = Draft::open(&path)?;
    assert_eq!(disk.media(&asset)?.1, wav);
    assert_eq!(disk.deck.slides.len(), 2);
    Ok(())
}

#[test]
fn media_replacement_recovers_and_can_be_undone_after_saving() -> Result<()> {
    use document::{Field, MediaFormat};
    let dir = tempfile::tempdir()?;
    let path = dir.path().join("media.pptx");
    let checkpoint = dir.path().join("draft.json");
    let mut draft = Draft::create(&path)?;
    let initial_audio = wave_fixture();
    let id = draft.insert_media(0, 0, None, wave_request(initial_audio.clone()), "用户")?;
    draft.save()?;
    let original = fs::read(&path)?;
    let mut draft = Draft::open(&path)?;
    let initial = draft.shape(&id)?.media.as_ref().unwrap().clone();
    let original_asset = initial.asset.unwrap();
    let original_part = initial.part.unwrap();
    let mut new_audio = initial_audio.clone();
    *new_audio.last_mut().unwrap() = 1;
    draft.replace_media(&id, 0, MediaFormat::Wav, new_audio.clone(), "Agent")?;
    let batch = draft.rev;
    let new_asset = draft
        .shape(&id)?
        .media
        .as_ref()
        .unwrap()
        .asset
        .clone()
        .unwrap();
    assert_eq!(draft.media(&new_asset)?.1, new_audio);
    assert!(draft.media(&original_asset).is_err());
    assert!(
        draft
            .replace_media(&id, 0, MediaFormat::Wav, initial_audio.clone(), "用户")
            .is_err()
    );
    assert_eq!(fs::read(&path)?, original);
    draft.checkpoint(&checkpoint)?;
    let mut draft = Draft::open(&path)?;
    draft.recover(&checkpoint)?;
    assert_eq!(draft.media(&new_asset)?.1, new_audio);
    draft.undo(batch, false)?;
    assert_eq!(draft.media(&original_asset)?.1, initial_audio);
    draft.undo(batch, true)?;
    assert_eq!(Field::MediaSource.value(draft.shape(&id)?).1, draft.rev);
    draft.save()?;
    let bytes = fs::read(&path)?;
    let zip = zip::ZipArchive::new(Cursor::new(&bytes))?;
    assert!(zip.index_for_name(&original_part).is_none());
    draft.checkpoint(&checkpoint)?;
    let mut draft = Draft::open(&path)?;
    draft.recover(&checkpoint)?;
    assert_eq!(draft.media(&new_asset)?.1, new_audio);
    draft.undo(batch, false)?;
    assert_eq!(draft.media(&original_asset)?.1, initial_audio);
    assert_eq!(fs::read(&path)?, bytes);
    draft.save()?;
    assert_eq!(Draft::open(&path)?.media(&original_asset)?.1, initial_audio);
    Ok(())
}

#[test]
fn media_autoplay_defaults_off_for_an_older_draft_and_preserves_undo() -> Result<()> {
    let dir = tempfile::tempdir()?;
    let path = dir.path().join("media.pptx");
    let checkpoint = dir.path().join("draft.json");
    let mut draft = Draft::create(&path)?;
    let id = draft.insert_media(0, 0, None, wave_request(wave_fixture()), "用户")?;
    draft.save()?;
    let original = fs::read(&path)?;
    let mut draft = Draft::open(&path)?;
    let change = |version, text: &str| Change {
        object: id.clone(),
        property: document::Field::MediaPlayback,
        text: text.into(),
        version,
    };
    draft.set("用户", &[change(0, r#"{"volume":50}"#)])?;
    let old = draft.rev;
    draft.checkpoint(&checkpoint)?;
    let mut snapshot: Value = serde_json::from_slice(&fs::read(&checkpoint)?)?;
    let strip_autoplay = |value: &mut Value| -> Result<()> {
        let mut playback: Value =
            serde_json::from_str(value.as_str().context("草稿播放设置无效")?)?;
        let playback_fields = playback.as_object_mut().context("草稿播放设置无效")?;
        playback_fields.remove("autoplay");
        playback_fields.remove("clickDelayMs");
        *value = json!(playback.to_string());
        Ok(())
    };
    let saved = snapshot["changes"]
        .as_array_mut()
        .unwrap()
        .iter_mut()
        .find(|entry| entry["property"] == "mediaPlayback")
        .unwrap();
    strip_autoplay(&mut saved["text"])?;
    strip_autoplay(&mut snapshot["history"][0]["values"][0][2])?;
    strip_autoplay(&mut snapshot["history"][0]["values"][0][3])?;
    fs::write(&checkpoint, serde_json::to_vec(&snapshot)?)?;
    let mut draft = Draft::open(&path)?;
    draft.recover(&checkpoint)?;
    let playback = &draft.shape(&id)?.media.as_ref().unwrap().playback;
    assert!(!playback.autoplay);
    assert_eq!(playback.click_delay_ms, Some(0));
    draft.undo(old, false)?;
    assert_eq!(
        draft
            .shape(&id)?
            .media
            .as_ref()
            .unwrap()
            .playback
            .click_delay_ms,
        Some(0)
    );
    let v = draft.rev;
    draft.set("Agent", &[change(v, r#"{"autoplay":true}"#)])?;
    let autoplay = draft.rev;
    assert_eq!(fs::read(&path)?, original);
    draft.save()?;
    assert!(
        Draft::open(&path)?
            .shape(&id)?
            .media
            .as_ref()
            .unwrap()
            .playback
            .autoplay
    );
    draft.checkpoint(&checkpoint)?;
    let mut draft = Draft::open(&path)?;
    draft.recover(&checkpoint)?;
    draft.undo(autoplay, false)?;
    draft.save()?;
    assert!(
        !Draft::open(&path)?
            .shape(&id)?
            .media
            .as_ref()
            .unwrap()
            .playback
            .autoplay
    );
    Ok(())
}

#[test]
fn deleting_the_last_media_cleans_timing_and_supports_undo_after_restart() -> Result<()> {
    let dir = tempfile::tempdir()?;
    let path = dir.path().join("media.pptx");
    let checkpoint = dir.path().join("draft.json");
    let wav = wave_fixture();
    let mut draft = Draft::create(&path)?;
    let id = draft.insert_media(0, 0, None, wave_request(wav.clone()), "用户")?;
    draft.save()?;
    let original = fs::read(&path)?;
    let mut draft = Draft::open(&path)?;
    let asset = draft
        .shape(&id)?
        .media
        .as_ref()
        .unwrap()
        .asset
        .clone()
        .unwrap();
    let slide = draft.deck.slides[0].id.clone();
    draft.remove_object(&id, 0, "用户")?;
    let batch = draft.rev;
    assert_eq!(fs::read(&path)?, original);
    draft.save()?;
    let saved = fs::read(&path)?;
    let mut zip = zip::ZipArchive::new(Cursor::new(&saved))?;
    let mut xml = String::new();
    zip.by_name(&slide)?.read_to_string(&mut xml)?;
    assert!(!xml.contains("<p:timing"));
    assert!(zip.file_names().all(|name| !name.ends_with(".wav")));
    draft.checkpoint(&checkpoint)?;
    let mut draft = Draft::open(&path)?;
    draft.recover(&checkpoint)?;
    assert!(draft.shape(&id).is_err());
    draft.undo(batch, false)?;
    assert_eq!(draft.media(&asset)?.1, wav);
    assert_eq!(fs::read(&path)?, saved);
    draft.save()?;
    assert_eq!(Draft::open(&path)?.media(&asset)?.1, wav);
    Ok(())
}

#[test]
fn table_picture_range_fills_visible_cells_in_one_undo() -> Result<()> {
    let temp = tempfile::tempdir()?;
    let path = temp.path().join("多格图片填充.pptx");
    let mut draft = Draft::create(&path)?;
    let spec = pptx::TableSpec {
        rows: Some(3),
        cols: Some(3),
        merges: vec![[1, 1, 1, 2]],
        ..Default::default()
    };
    let id = draft.insert_table(0, 0, None, spec, "用户")?;
    let version = draft.table(&id)?.structure_version;
    let start = draft.rev;
    for area in [[1, 2, 1, 1], [1, 1, usize::MAX, 2], [1, 1, 1, 0]] {
        assert!(draft.set_cell_picture(&id, version, area, PNG_PIXEL.to_vec(), "用户").is_err());
    }
    assert_eq!(draft.rev, start);
    draft.set_cell_picture(&id, version, [1, 1, 2, 2], PNG_PIXEL.to_vec(), "用户")?;
    let batch = draft.rev;
    assert_eq!(batch, start + 1);
    let filled = |doc: &Draft| -> Result<Vec<usize>> {
        Ok(doc.table(&id)?.rows.iter().flatten().enumerate()
            .filter_map(|(i, shape)| shape.cell.as_ref()?.fill_picture.as_ref().map(|_| i))
            .collect())
    };
    assert_eq!(filled(&draft)?, [0, 3, 4]);
    draft.undo(batch, false)?;
    assert!(filled(&draft)?.is_empty());
    draft.undo(batch, true)?;
    draft.save()?;
    assert_eq!(filled(&Draft::open(&path)?)?, [0, 3, 4]);
    Ok(())
}

#[test]
fn inserting_at_a_layer_restores_object_and_order_in_one_undo() -> Result<()> {
    use document::{GeometryKind, object_number};
    let temp = tempfile::tempdir()?;
    let path = temp.path().join("插入层级.pptx");
    let checkpoint = temp.path().join("草稿.json");
    let mut draft = Draft::create(&path)?;
    let a = draft.insert_text_box(0, 0, None, "甲".into(), "用户")?;
    let b = draft.insert_text_box(0, 0, None, "乙".into(), "用户")?;
    draft.save()?;
    let original = fs::read(&path)?;
    let mut draft = Draft::open(&path)?;
    let first = draft.insert_shape(
        0,
        0,
        Some(StackOrder::Back),
        GeometryKind::Rect.into(),
        "Agent",
    )?;
    let first_batch = draft.rev;
    assert_eq!(draft.history.len(), 1);
    assert!(
        draft
            .insert_text_box(0, 0, Some(StackOrder::Position(2)), "过期".into(), "Agent")
            .is_err()
    );
    assert_eq!(draft.history.len(), 1);
    let image = draft.insert_picture(
        0,
        draft.rev,
        Some(StackOrder::Position(2)),
        PNG_PIXEL.to_vec(),
        "Agent",
    )?;
    let image_batch = draft.rev;
    let table = draft.insert_table(
        0,
        draft.rev,
        Some(StackOrder::Backward),
        pptx::TableSpec::default(),
        "Agent",
    )?;
    let table_batch = draft.rev;
    let latest_order = [&first, &image, &a, &table, &b].map(|id| object_number(id).unwrap());
    assert_eq!(draft.deck.slides[0].visible_grouping().roots, latest_order);
    assert_eq!(draft.history.len(), 3);
    assert_eq!(fs::read(&path)?, original);
    draft.checkpoint(&checkpoint)?;
    let mut draft = Draft::open(&path)?;
    draft.recover(&checkpoint)?;
    assert_eq!(draft.deck.slides[0].visible_grouping().roots, latest_order);
    draft.undo(table_batch, false)?;
    assert!(draft.table(&table).is_err());
    draft.undo(image_batch, false)?;
    assert!(draft.shape(&image).is_err());
    draft.undo(first_batch, false)?;
    assert_eq!(
        draft.deck.slides[0].visible_grouping().roots,
        [object_number(&a).unwrap(), object_number(&b).unwrap()]
    );
    assert_eq!(fs::read(&path)?, original);
    draft.undo(first_batch, true)?;
    draft.undo(image_batch, true)?;
    draft.undo(table_batch, true)?;
    draft.save()?;
    assert_eq!(
        Draft::open(&path)?.deck.slides[0].visible_grouping().roots,
        latest_order
    );
    draft.checkpoint(&checkpoint)?;
    let mut reopened = Draft::open(&path)?;
    reopened.recover(&checkpoint)?;
    reopened.undo(table_batch, false)?;
    reopened.undo(image_batch, false)?;
    reopened.undo(first_batch, false)?;
    reopened.save()?;
    let native = Draft::open(&path)?;
    assert_eq!(
        native.deck.slides[0].visible_grouping().roots,
        [object_number(&a).unwrap(), object_number(&b).unwrap()]
    );
    assert!(native.table(&table).is_err());
    assert!(native.shape(&image).is_err());
    Ok(())
}

#[test]
fn stacking_keeps_groups_tables_and_image_ids_across_save_and_recovery() -> Result<()> {
    use document::{GeometryKind, object_number};
    let temp = tempfile::tempdir()?;
    let path = temp.path().join("层级.pptx");
    let checkpoint = temp.path().join("草稿.json");
    let mut d = Draft::create(&path)?;
    let mut ids = vec![];
    for shape in [
        GeometryKind::Rect,
        GeometryKind::Ellipse,
        GeometryKind::Triangle,
        GeometryKind::Diamond,
    ] {
        ids.push(d.insert_shape(0, 0, None, shape.into(), "用户")?);
    }
    let picture = d.insert_picture(0, 0, None, PNG_PIXEL.to_vec(), "用户")?;
    let table = d.insert_table(0, 0, None, pptx::TableSpec::default(), "用户")?;
    let [a, b, c, z] = ids
        .iter()
        .map(|id| object_number(id).unwrap())
        .collect::<Vec<_>>()[..]
    else {
        unreachable!()
    };
    let picture_id = object_number(&picture).unwrap();
    let table_id = object_number(&table).unwrap();
    let group = d.group_objects(0, d.rev, &[a, b], Some("组合图形"), "用户")?;
    d.save()?;
    let original = fs::read(&path)?;
    let mut d = Draft::open(&path)?;
    let original_order = d.deck.slides[0].visible_grouping().roots;
    assert_eq!(original_order, [group, c, z, picture_id, table_id]);
    assert!(
        d.reorder_objects(0, d.rev, &[a, table_id], "front", "用户")
            .is_err()
    );
    assert_eq!(d.rev, 0);
    d.reorder_objects(0, d.rev, &[a], "front", "用户")?;
    let child_edit = d.rev;
    assert_eq!(d.deck.slides[0].grouping.groups[0].children, [b, a]);
    let version = d.rev;
    dispatch(
        &mut d,
        json!({"op":"reorderObjects","path":"/slide[1]/table[1]","object":table,"zorder":"1","version":version}),
        false,
    )?;
    let table_edit = d.rev;
    assert!(d.undo(child_edit, false).is_err());
    assert_eq!(get_path(&d, "/slide[1]/table[1]")?["zorder"], 1);
    d.reorder_objects(0, d.rev, &[group, picture_id], "forward", "用户")?;
    let root_edit = d.rev;
    let new_order = [table_id, c, group, z, picture_id];
    assert_eq!(d.deck.slides[0].visible_grouping().roots, new_order);
    assert_eq!(get_path(&d, "/slide[1]/picture[1]")?["zorder"], 5);
    assert_eq!(fs::read(&path)?, original);
    d.checkpoint(&checkpoint)?;
    let mut recovered = Draft::open(&path)?;
    recovered.recover(&checkpoint)?;
    assert_eq!(recovered.deck.slides[0].visible_grouping().roots, new_order);
    recovered.undo(root_edit, false)?;
    assert_eq!(
        recovered.deck.slides[0].visible_grouping().roots,
        [table_id, group, c, z, picture_id]
    );
    recovered.undo(table_edit, false)?;
    assert_eq!(
        recovered.deck.slides[0].visible_grouping().roots,
        original_order
    );
    recovered.undo(child_edit, false)?;
    assert_eq!(recovered.deck.slides[0].grouping.groups[0].children, [a, b]);
    recovered.undo(child_edit, true)?;
    recovered.undo(table_edit, true)?;
    recovered.undo(root_edit, true)?;
    recovered.save()?;
    let reopened = Draft::open(&path)?;
    assert_eq!(reopened.deck.slides[0].visible_grouping().roots, new_order);
    assert_eq!(reopened.deck.slides[0].grouping.groups[0].children, [b, a]);
    let mut reopened = reopened;
    reopened.reorder_objects(0, reopened.rev, &[picture_id], "backward", "用户")?;
    assert_eq!(
        reopened.deck.slides[0].visible_grouping().roots,
        [table_id, c, group, picture_id, z]
    );
    reopened.reorder_objects(0, reopened.rev, &[picture_id], "forward", "用户")?;
    assert_eq!(reopened.deck.slides[0].visible_grouping().roots, new_order);
    assert_eq!(
        reopened
            .media(&reopened.shape(&picture)?.picture.as_ref().unwrap().asset)?
            .1,
        PNG_PIXEL
    );
    Ok(())
}

#[test]
fn stacking_keeps_the_hidden_slot_for_a_later_undo_of_deletion() -> Result<()> {
    let temp = tempfile::tempdir()?;
    let path = temp.path().join("删除与层级.pptx");
    let mut d = Draft::create(&path)?;
    let mut objects = vec![];
    for name in ["甲", "乙", "丙"] {
        objects.push(d.insert_text_box(0, 0, None, name.into(), "用户")?);
    }
    d.save()?;
    let mut d = Draft::open(&path)?;
    d.remove_object(&objects[1], d.rev, "用户")?;
    let removal = d.rev;
    let number = |index: usize| document::object_number(&objects[index]).unwrap();
    d.reorder_objects(0, d.rev, &[number(0)], "front", "用户")?;
    d.undo(removal, false)?;
    assert_eq!(
        d.deck.slides[0].visible_grouping().roots,
        [number(2), number(1), number(0)]
    );
    d.save()?;
    assert_eq!(
        get_path(&Draft::open(&path)?, "/slide[1]/shape[2]")?["id"],
        objects[1]
    );
    Ok(())
}

#[test]
fn aligning_and_distributing_objects_is_one_recoverable_draft_edit() -> Result<()> {
    use document::{Connection, Field, GeometryKind, object_number};
    let dir = tempfile::tempdir()?;
    let path = dir.path().join("对齐.pptx");
    let checkpoint = dir.path().join("草稿.json");
    let mut draft = Draft::create(&path)?;
    let mut ids = Vec::new();
    for (x, y, width) in [(40, 65, 80), (220, 140, 160), (500, 80, 110)] {
        let id = draft.insert_shape(0, 0, None, GeometryKind::Rect.into(), "用户")?;
        let set = [Field::X, Field::Y, Field::Width]
            .into_iter()
            .zip([x, y, width])
            .map(|(property, value)| Change {
                property,
                ..edit(
                    &id,
                    property.value(draft.shape(&id).unwrap()).1,
                    &value.to_string(),
                )
            })
            .collect::<Vec<_>>();
        draft.set("用户", &set)?;
        ids.push(id);
    }
    let line = draft.insert_shape(0, 0, None, GeometryKind::Line.into(), "用户")?;
    let link = Some(Connection {
        target: object_number(&ids[1]).unwrap(),
        site: 3,
    });
    draft.set(
        "用户",
        &[Change {
            property: Field::Connections,
            ..edit(
                &line,
                draft.shape(&line)?.connections_version,
                &json!([link, null]).to_string(),
            )
        }],
    )?;
    draft.save()?;
    let original = fs::read(&path)?;
    let mut draft = Draft::open(&path)?;
    let initial_line = draft.shape(&line)?.endpoints.unwrap();
    let call = json!({
        "op":"arrange", "path":"/slide[1]", "targets":format!("shape[1],/slide[1]/shape[@id={}],3", object_number(&ids[1]).unwrap()),
        "distribute":"horizontal", "version":0
    });
    assert!(
        draft
            .arrange_objects(
                0,
                draft.rev,
                Some(&[ids[0].clone(), "missing".into()]),
                draft::Arrangement::parse(Some("left"), None, [None, None])?,
                "Agent"
            )
            .is_err()
    );
    assert_eq!(draft.rev, 0);
    dispatch(&mut draft, call.clone(), false)?;
    let distribution = draft.rev;
    assert!(dispatch(&mut draft, call, false).is_err());
    assert_eq!(draft.shape(&ids[1])?.x, 230.);
    assert_eq!(draft.shape(&ids[1])?.y, 140.);
    let connected = draft.shape(&line)?.endpoints.unwrap();
    assert!((connected[0] - initial_line[0] - 10.).abs() < 0.001);
    assert_eq!(draft.history.len(), 1);
    assert_eq!(fs::read(&path)?, original);
    draft.checkpoint(&checkpoint)?;
    let mut draft = Draft::open(&path)?;
    draft.recover(&checkpoint)?;
    draft.undo(distribution, false)?;
    assert_eq!(draft.shape(&ids[1])?.x, 220.);
    assert_eq!(draft.shape(&line)?.endpoints, Some(initial_line));
    draft.undo(distribution, true)?;
    let version = draft.rev;
    draft.arrange_objects(
        0,
        version,
        None,
        draft::Arrangement::parse(Some("slide-middle"), None, [None, None])?,
        "用户",
    )?;
    assert_eq!(
        draft.shape(&ids[0])?.y + draft.shape(&ids[0])?.h / 2.,
        draft.deck.height / 2.
    );
    let endpoints = draft.shape(&line)?.endpoints.unwrap();
    let nudge = json!({
        "op":"arrange", "path":"/slide[1]", "objects":[ids[1]],
        "nudgeX":"-2.5", "version":draft.rev
    });
    dispatch(&mut draft, nudge.clone(), false)?;
    assert!((draft.shape(&ids[1])?.x - 227.5).abs() < 1. / document::EMU_PER_PIXEL);
    let shifted = draft.shape(&line)?.endpoints.unwrap();
    assert!((shifted[0] - (endpoints[0] - 2.5)).abs() < 0.001);
    assert_eq!(&shifted[1..], &endpoints[1..]);
    assert!(dispatch(&mut draft, nudge, false).is_err());
    draft.undo(draft.rev, false)?;
    assert_eq!(draft.shape(&line)?.endpoints, Some(endpoints));
    assert_eq!(fs::read(&path)?, original);
    draft.save()?;
    let saved = Draft::open(&path)?;
    assert_eq!(saved.shape(&ids[1])?.x, 230.);
    assert_eq!(saved.shape(&line)?.connections[0], link);
    for id in &ids {
        let shape = saved.shape(id)?;
        assert_eq!(shape.y + shape.h / 2., saved.deck.height / 2.);
    }
    Ok(())
}

#[test]
fn relative_insertion_resolves_a_root_without_mutating_on_invalid_anchors() -> Result<()> {
    use document::{GeometryKind, object_number};
    let temp = tempfile::tempdir()?;
    let path = temp.path().join("相邻对象.pptx");
    let mut draft = Draft::create(&path)?;
    let first = draft.insert_shape(0, 0, None, GeometryKind::Rect.into(), "用户")?;
    let second = draft.insert_shape(0, 0, None, GeometryKind::Rect.into(), "用户")?;
    let group = draft.group_objects(
        0,
        draft.rev,
        &[
            object_number(&first).unwrap(),
            object_number(&second).unwrap(),
        ],
        Some("原组合"),
        "用户",
    )?;
    let table = draft.insert_table(0, 0, None, pptx::TableSpec::default(), "用户")?;
    let version = draft.rev;
    let mut request = json!({
        "op": "textbox", "path": "/slide[1]", "version": version, "text": "插入",
        "placement": {"after": format!("/slide[1]/shape[@id={}]", object_number(&first).unwrap())}
    });
    assert!(
        dispatch(&mut draft, request.clone(), false)
            .unwrap_err()
            .to_string()
            .contains("顶层")
    );
    request["placement"] = json!({"before": "/slide[1]/table[1]/cell[1,1]"});
    assert!(dispatch(&mut draft, request.clone(), false).is_err());
    assert_eq!(draft.rev, version);
    request["placement"] = json!({"after": "/slide[1]/group[@name=原组合]"});
    let inserted = dispatch(&mut draft, request.clone(), false)?;
    let id = inserted["insertedObject"].as_str().unwrap();
    let id = object_number(id).unwrap();
    assert_eq!(
        draft.deck.slides[0].visible_grouping().roots,
        [group, id, object_number(&table).unwrap()]
    );
    request["version"] = json!(draft.rev);
    request["placement"] = json!({"after": "/slide[1]/table[1]"});
    let inserted = dispatch(&mut draft, request, false)?;
    assert_eq!(
        draft.deck.slides[0]
            .visible_grouping()
            .roots
            .last()
            .copied(),
        object_number(inserted["insertedObject"].as_str().unwrap())
    );
    Ok(())
}

#[test]
fn aligning_shapes_groups_and_tables_recovers_one_atomic_batch() -> Result<()> {
    use document::{EMU_PER_PIXEL, Field, GeometryKind, object_number};
    let temp = tempfile::tempdir()?;
    let path = temp.path().join("组合与表格.pptx");
    let checkpoint = temp.path().join("草稿.json");
    let mut draft = Draft::create(&path)?;
    let mut ids = Vec::new();
    for (x, y) in [(200., 100.), (320., 110.), (630., 220.)] {
        let id = draft.insert_shape(0, 0, None, GeometryKind::Rect.into(), "用户")?;
        let props = [(Field::X, x), (Field::Y, y)].map(|(property, value)| Change {
            property,
            ..edit(
                &id,
                property.value(draft.shape(&id).unwrap()).1,
                &value.to_string(),
            )
        });
        draft.set("用户", &props)?;
        ids.push(id);
    }
    let group = draft.group_objects(
        0,
        draft.rev,
        &ids[..2]
            .iter()
            .map(|id| object_number(id).unwrap())
            .collect::<Vec<_>>(),
        Some("组合甲"),
        "用户",
    )?;
    let mut tables = Vec::new();
    for (x, y) in [(20., 310.), (590., 400.)] {
        tables.push(draft.insert_table(
            0,
            0,
            None,
            pptx::TableSpec {
                x: Some(x),
                y: Some(y),
                data: vec![vec!["原始文字".into()]],
                ..Default::default()
            },
            "用户",
        )?);
    }
    draft.save()?;
    let original = fs::read(&path)?;
    let mut draft = Draft::open(&path)?;
    let initial_group = draft.deck.slides[0].grouping.groups[0].transform.unwrap();
    let initial_member = draft.shape(&ids[0])?.y;
    let initial_tables: Vec<_> = tables
        .iter()
        .map(|id| draft.table(id).unwrap().rows[0][0].y)
        .collect();
    let mut request = json!({"op":"arrange","path":"/slide[1]","align":"top","version":0,
        "targets":format!("group[@id={group}],table[1],table[2],shape[@id={}]", object_number(&ids[2]).unwrap())});
    let valid = request.clone();
    request["targets"] = json!(format!(
        "group[@id={group}],table[1],shape[@id={}]",
        object_number(&ids[0]).unwrap()
    ));
    assert!(dispatch(&mut draft, request, false).is_err());
    assert_eq!(draft.rev, 0);
    dispatch(&mut draft, valid.clone(), false)?;
    assert_eq!(draft.history.len(), 1);
    assert!(dispatch(&mut draft, valid, false).is_err());
    let position = initial_group.bounds[1] as f64 / EMU_PER_PIXEL;
    for id in &tables {
        assert_eq!(draft.table(id)?.rows[0][0].y, position);
        assert_eq!(draft.table(id)?.rows[0][0].text, "原始文字");
    }
    assert_eq!(draft.shape(&ids[2])?.y, position);
    assert_eq!(fs::read(&path)?, original);
    draft.checkpoint(&checkpoint)?;
    let mut draft = Draft::open(&path)?;
    draft.recover(&checkpoint)?;
    draft.undo(1, false)?;
    assert_eq!(draft.shape(&ids[2])?.y, 220.);
    for (id, y) in tables.iter().zip(initial_tables) {
        assert_eq!(draft.table(id)?.rows[0][0].y, y);
    }
    draft.undo(1, true)?;
    let version = draft.rev;
    dispatch(
        &mut draft,
        json!({
            "op":"arrange", "path":"/slide[1]", "align":"slide-top", "version":version,
            "targets":"group[1],table[1],table[2],shape[1]"
        }),
        false,
    )?;
    let saved_batch = draft.rev;
    assert_eq!(draft.shape(&ids[0])?.y, initial_member);
    assert_eq!(
        draft.deck.slides[0].grouping.groups[0]
            .transform
            .unwrap()
            .bounds[1],
        0
    );
    draft.save()?;
    draft.checkpoint(&checkpoint)?;
    let mut draft = Draft::open(&path)?;
    for id in &tables {
        assert_eq!(draft.table(id)?.rows[0][0].y, 0.);
    }
    draft.recover(&checkpoint)?;
    draft.undo(saved_batch, false)?;
    assert_eq!(
        draft.deck.slides[0].grouping.groups[0].transform,
        Some(initial_group)
    );
    for id in tables {
        assert_eq!(draft.table(&id)?.rows[0][0].y, position);
    }
    Ok(())
}

#[test]
fn slide_background_copy_keeps_local_fill_after_checkpoint_and_save() -> Result<()> {
    let temp = tempfile::tempdir()?;
    let path = temp.path().join("background.pptx");
    let checkpoint = temp.path().join("draft.json");
    let mut draft = Draft::create(&path)?;
    draft.save()?;
    let initial = fs::read(&path)?;
    let first = draft.deck.slides[0].id.clone();
    draft.set_template(
        &first,
        0,
        document::TemplateAppearanceEdit {
            background: Some("315A87".into()),
            ..Default::default()
        },
        "用户",
    )?;
    draft.insert_slide(0, 1, false, draft.order_version, "用户")?;
    let copy = draft.deck.slides[1].id.clone();
    assert_eq!(
        draft.with_display_deck(|deck| deck.slides[1].background.clone())?,
        "#315A87"
    );
    draft.set_template(
        &copy,
        draft.deck.slides[1].appearance.version,
        document::TemplateAppearanceEdit {
            background: Some("inherit".into()),
            ..Default::default()
        },
        "Agent",
    )?;
    let cleared = draft.rev;
    draft.remove_slide(1, draft.order_version, "用户")?;
    let removed = draft.rev;
    draft.checkpoint(&checkpoint)?;
    assert_eq!(fs::read(&path)?, initial);
    let mut reopened = Draft::open(&path)?;
    reopened.recover(&checkpoint)?;
    reopened.undo(removed, false)?;
    assert_eq!(
        get_path(&reopened, "/slide[2]/background")?["background"]["mode"],
        "inherit"
    );
    reopened.undo(cleared, false)?;
    reopened.save()?;
    let saved = Draft::open(&path)?;
    for page in 1..=2 {
        assert_eq!(
            get_path(&saved, &format!("/slide[{page}]"))?["background"],
            "#315A87"
        );
    }
    Ok(())
}

#[test]
fn transition_timing_follows_slides_and_recovers_independent_copies() -> Result<()> {
    let temp = tempfile::tempdir()?;
    let path = temp.path().join("demo.pptx");
    let checkpoint = temp.path().join("draft.json");
    let mut draft = Draft::create(&path)?;
    draft.save()?;
    let first = draft.deck.slides[0].id.clone();
    draft.set_transition(
        &first,
        0,
        document::SlideTransition {
            advance_time: Some(1500),
            ..Default::default()
        },
        None,
        "用户",
    )?;
    let first_edit = draft.rev;
    draft.insert_slide(0, 1, false, draft.order_version, "用户")?;
    draft.insert_slide(0, 2, true, draft.order_version, "用户")?;
    assert_eq!(
        get_path(&draft, "/slide[2]/transition")?["advanceTime"],
        1500
    );
    assert!(get_path(&draft, "/slide[3]/transition")?["advanceTime"].is_null());
    let copy = draft.deck.slides[1].id.clone();
    draft.set_transition(
        &copy,
        draft.deck.slides[1].transition_version,
        document::SlideTransition {
            advance_click: false,
            advance_time: Some(0),
            ..Default::default()
        },
        None,
        "Agent",
    )?;
    assert_eq!(
        get_path(&draft, "/slide[1]/transition")?["advanceTime"],
        1500
    );
    assert!(draft.dirty());
    draft.checkpoint(&checkpoint)?;
    let mut reopened = Draft::open(&path)?;
    reopened.recover(&checkpoint)?;
    assert_eq!(
        get_path(&reopened, "/slide[2]/transition")?["advanceTime"],
        0
    );
    assert_eq!(
        get_path(&reopened, "/slide[2]/transition")?["advanceClick"],
        false
    );
    reopened.undo(first_edit, false)?;
    assert!(get_path(&reopened, "/slide[1]/transition")?["advanceTime"].is_null());
    reopened.save()?;
    let saved = Draft::open(&path)?;
    assert!(get_path(&saved, "/slide[1]/transition")?["advanceTime"].is_null());
    assert_eq!(get_path(&saved, "/slide[2]/transition")?["advanceTime"], 0);
    assert!(get_path(&saved, "/slide[3]/transition")?["advanceTime"].is_null());
    Ok(())
}

#[test]
fn pptx_speaker_notes_share_draft_history_and_preserve_slide_parts() -> Result<()> {
    let temp = tempfile::tempdir()?;
    let path = temp.path().join("备注.pptx");
    let checkpoint = temp.path().join("草稿.json");
    let mut draft = Draft::create(&path)?;
    draft.insert_text_box(0, 0, None, "正文".into(), "用户")?;
    draft.save()?;
    let original = fs::read(&path)?;
    let first = draft.deck.slides[0].id.clone();
    let first_note = "首行 A & B ]]>\r\n\r\n 最后 😀 \r\n";
    assert_eq!(get_path(&draft, "/slide[1]/notes")?["text"], "");
    dispatch(
        &mut draft,
        json!({
            "op":"setNotes", "slide":first, "version":0, "text":first_note
        }),
        true,
    )?;
    let version = draft.rev;
    let normalized = first_note.replace("\r\n", "\n");
    assert_eq!(get_path(&draft, "/slide[1]/notes")?["text"], normalized);
    assert!(draft.set_notes("Agent", &first, 0, "过期写入").is_err());
    assert!(!draft.deck.slides[0].notes.text.is_empty());
    assert_eq!(fs::read(&path)?, original);
    draft.checkpoint(&checkpoint)?;
    let mut legacy: Value = serde_json::from_slice(&fs::read(&checkpoint)?)?;
    let entries = legacy["history"].as_array_mut().context("缺少草稿历史")?;
    let note = entries
        .iter_mut()
        .find_map(|entry| entry.get_mut("note"))
        .context("缺少备注历史")?;
    *note = note[0].take();
    note["before"] = json!("");
    note["after"] = json!(normalized);
    legacy["speaker_notes"][0][2] = json!(normalized);
    fs::write(&checkpoint, serde_json::to_vec(&legacy)?)?;
    let mut draft = Draft::open(&path)?;
    draft.recover(&checkpoint)?;
    draft.save()?;
    let saved = fs::read(&path)?;
    fn slide_part(data: &[u8], id: &str) -> Result<Vec<u8>> {
        use std::io::Read;
        let mut package = zip::ZipArchive::new(Cursor::new(data))?;
        let mut content = Vec::new();
        package.by_name(id)?.read_to_end(&mut content)?;
        Ok(content)
    }
    assert_eq!(slide_part(&original, &first)?, slide_part(&saved, &first)?);
    assert_eq!(
        get_path(&Draft::open(&path)?, "/slide[1]/notes")?["text"],
        normalized
    );
    draft.checkpoint(&checkpoint)?;
    let mut draft = Draft::open(&path)?;
    draft.recover(&checkpoint)?;
    draft.undo(version, false)?;
    assert_eq!(get_path(&draft, "/slide[1]/notes")?["text"], "");
    draft.undo(version, true)?;
    let page_version = draft.order_version;
    dispatch(
        &mut draft,
        json!({"op":"copy","path":"/slide[1]","version":page_version}),
        true,
    )?;
    assert_eq!(get_path(&draft, "/slide[2]/notes")?["text"], normalized);
    let second = get_path(&draft, "/slide[2]/notes")?;
    assert!(dispatch(&mut draft, json!({
        "op":"setNotes", "path":"/slide[2]/notes", "version":second["version"], "text":"错误页序"
    }), false).is_err());
    dispatch(
        &mut draft,
        json!({
            "op":"setNotes", "path":"/slide[2]/notes", "slide":second["id"],
            "version":second["version"], "text":"Agent 只改副本页"
        }),
        false,
    )?;
    draft.save()?;
    let reopened = Draft::open(&path)?;
    assert_eq!(get_path(&reopened, "/slide[1]/notes")?["text"], normalized);
    assert_eq!(
        get_path(&reopened, "/slide[2]/notes")?["text"],
        "Agent 只改副本页"
    );
    Ok(())
}

#[test]
fn note_formatting_is_versioned_and_survives_save_and_undo() -> Result<()> {
    let dir = tempfile::tempdir()?;
    let file = dir.path().join("备注格式.pptx");
    let checkpoint = dir.path().join("draft.json");
    let mut draft = Draft::create(&file)?;
    let id = draft.deck.slides[0].id.clone();
    draft.set_notes("用户", &id, 0, "😀甲乙\n尾")?;
    draft.save()?;
    let source = fs::read(&file)?;
    let mut draft = Draft::open(&file)?;
    let style = document::RunStyle {
        bold: Some(true),
        highlight: Some("yellow".into()),
        ..Default::default()
    };
    assert!(
        draft
            .format_note_range(&id, 0..1, 0, style.clone(), "用户")
            .is_err()
    );
    assert!(!draft.dirty());
    draft.format_note_range(&id, 0..3, 0, style, "用户")?;
    let revision = draft.rev;
    assert!(draft.dirty());
    assert!(draft.set_notes("Agent", &id, 0, "过期文字").is_err());
    assert_eq!(fs::read(&file)?, source);
    draft.save()?;
    draft.checkpoint(&checkpoint)?;
    let mut draft = Draft::open(&file)?;
    let check = |draft: &Draft| -> Result<()> {
        let runs = &draft.deck.slides[0].notes.paragraphs[0].runs;
        assert_eq!(runs[0].text, "😀甲");
        assert!(runs[0].bold);
        assert_eq!(
            runs[0].highlight.as_ref().unwrap().color.as_deref(),
            Some("#FFFF00")
        );
        assert_eq!(runs[1].text, "乙");
        assert!(runs[1].highlight.is_none());
        Ok(())
    };
    check(&draft)?;
    draft.recover(&checkpoint)?;
    draft.undo(revision, false)?;
    let first = &draft.deck.slides[0].notes.paragraphs[0].runs[0];
    assert_eq!(first.text, "😀甲乙");
    assert!(first.highlight.is_none());
    draft.undo(revision, true)?;
    check(&draft)?;
    assert!(!draft.dirty());
    Ok(())
}

#[test]
fn pptx_ungroup_projects_member_frames_and_restores_them_atomically() -> Result<()> {
    let temp = tempfile::tempdir()?;
    let file = temp.path().join("group.pptx");
    let checkpoint = temp.path().join("draft.json");
    let mut draft = Draft::create(&file)?;
    draft.save()?;
    let rect = draft.insert_shape(0, 0, None, document::GeometryKind::Triangle.into(), "用户")?;
    let line = draft.insert_shape(0, 0, None, document::GeometryKind::Elbow3.into(), "用户")?;
    let straight = draft.insert_shape(0, 0, None, document::GeometryKind::Line.into(), "用户")?;
    let local = [rect.as_str(), line.as_str(), straight.as_str()]
        .map(|id| document::object_number(id).unwrap());
    let group = draft.group_objects(0, draft.rev, &local, None, "用户")?;
    let original = draft.deck.slides[0].grouping.groups[0].transform.unwrap();
    draft.transform_group(
        0,
        draft.rev,
        group,
        GroupGeometry {
            x: Some(100.),
            y: Some(200.),
            width: Some(original.bounds[2] as f64 * 1.5 / 9525.),
            height: Some(original.bounds[3] as f64 * 0.7 / 9525.),
            rotation: Some(28.),
            ..GroupGeometry::default()
        },
        "用户",
    )?;
    draft.save()?;
    let initial = fs::read(&file)?;
    let mut draft = Draft::open(&file)?;
    let triangle = draft.shape(&rect)?.clone();
    let line_before = draft.shape(&line)?.clone();
    draft.ungroup_objects(0, draft.rev, group, "Agent")?;
    let action = draft.rev;
    assert!(draft.deck.slides[0].grouping.groups.is_empty());
    assert!((draft.shape(&rect)?.w - triangle.w * 1.5).abs() <= 1. / 9525.);
    assert_eq!(draft.shape(&rect)?.rotation, 28.);
    assert_eq!(draft.shape(&line)?.rotation, 28.);
    assert_ne!(draft.shape(&line)?.endpoints, line_before.endpoints);
    assert_eq!(draft.shape(&line)?.geometry, line_before.geometry);
    let frame = draft.shape(&straight)?.straight_frame.unwrap();
    assert_eq!(frame.rotation, 28 * 60_000);
    let mut points = draft.shape(&straight)?.endpoints.unwrap();
    points[2] += 10.;
    draft.set(
        "用户",
        &[Change {
            object: straight.clone(),
            property: document::Field::Endpoints,
            text: json!(points).to_string(),
            version: draft.shape(&straight)?.endpoints_version,
        }],
    )?;
    assert!(draft.shape(&straight)?.straight_frame.is_none());
    draft.undo(draft.rev, false)?;
    assert_eq!(draft.shape(&straight)?.straight_frame, Some(frame));
    let modified = draft.shape(&rect)?.clone();
    draft.set(
        "用户",
        &[Change {
            object: rect.clone(),
            property: document::Field::X,
            text: "320".into(),
            version: modified.geometry_versions[0],
        }],
    )?;
    assert!(draft.undo(action, false).is_err());
    draft.undo(draft.rev, false)?;
    assert_eq!(fs::read(&file)?, initial);
    draft.save()?;
    draft.checkpoint(&checkpoint)?;
    let mut restored = Draft::open(&file)?;
    assert!(restored.deck.slides[0].grouping.groups.is_empty());
    assert_eq!(restored.shape(&rect)?.rotation, 28.);
    restored.recover(&checkpoint)?;
    restored.undo(action, false)?;
    assert_eq!(restored.shape(&rect)?.x, triangle.x);
    assert_eq!(restored.shape(&line)?.endpoints, line_before.endpoints);
    restored.save()?;
    assert_eq!(fs::read(&file)?, initial);
    restored.undo(action, true)?;
    restored.save()?;
    assert!(
        Draft::open(&file)?.deck.slides[0]
            .grouping
            .groups
            .is_empty()
    );
    Ok(())
}

#[test]
fn pptx_recovers_previous_group_draft_and_history_without_native_bounds() -> Result<()> {
    fn old_group_shape(value: &mut Value) {
        match value {
            Value::Object(fields) => {
                if fields.contains_key("id") && fields.contains_key("children") {
                    fields.remove("transform");
                }
                fields.values_mut().for_each(old_group_shape);
            }
            Value::Array(values) => values.iter_mut().for_each(old_group_shape),
            _ => (),
        }
    }
    let temp = tempfile::tempdir()?;
    let file = temp.path().join("旧草稿.pptx");
    let snapshot = temp.path().join("draft.json");
    let mut draft = Draft::create(&file)?;
    draft.save()?;
    let objects = ["甲", "乙"]
        .into_iter()
        .map(|text| {
            draft
                .insert_text_box(0, 0, None, text.into(), "用户")
                .map(|id| document::object_number(&id).unwrap())
        })
        .collect::<Result<Vec<_>>>()?;
    draft.group_objects(0, draft.rev, &objects, None, "用户")?;
    let edit = draft.rev;
    let expected = draft.deck.slides[0].grouping.clone();
    draft.checkpoint(&snapshot)?;
    let mut old = serde_json::from_slice(&fs::read(&snapshot)?)?;
    old_group_shape(&mut old);
    fs::write(&snapshot, serde_json::to_vec(&old)?)?;
    let mut draft = Draft::open(&file)?;
    draft.recover(&snapshot)?;
    assert_eq!(draft.deck.slides[0].grouping, expected);
    draft.undo(edit, false)?;
    draft.undo(edit, true)?;
    draft.save()?;
    assert_eq!(
        Draft::open(&file)?.deck.slides[0].visible_grouping().groups,
        expected.groups
    );
    Ok(())
}

#[test]
fn group_fill_inherits_through_nested_groups_and_survives_saving() -> Result<()> {
    let group = |id, fill: &str, children: &str| format!(
        r#"<p:grpSp xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main">
        <p:nvGrpSpPr><p:cNvPr id="{id}" name="Group {id}"/><p:cNvGrpSpPr/><p:nvPr/></p:nvGrpSpPr>
        <p:grpSpPr><a:xfrm><a:off x="0" y="0"/><a:ext cx="400000" cy="200000"/>
        <a:chOff x="0" y="0"/><a:chExt cx="400000" cy="200000"/></a:xfrm>{fill}</p:grpSpPr>
        {children}</p:grpSp>"#,
    );
    let shape = |id, x, fill: &str| format!(
        r#"<p:sp><p:nvSpPr><p:cNvPr id="{id}" name="Shape {id}"/><p:cNvSpPr/><p:nvPr/></p:nvSpPr>
        <p:spPr><a:xfrm><a:off x="{x}" y="0"/><a:ext cx="200000" cy="200000"/></a:xfrm>
        <a:prstGeom prst="rect"/>{fill}<a:ln><a:noFill/></a:ln></p:spPr></p:sp>"#,
    );
    let inherited = "<a:grpFill/>";
    let solid = r#"<a:solidFill><a:srgbClr val="11AA55"/></a:solidFill>"#;
    let gradient = r#"<a:gradFill><a:gsLst><a:gs pos="0"><a:srgbClr val="FF0000"/></a:gs>
        <a:gs pos="100000"><a:srgbClr val="0000FF"/></a:gs></a:gsLst><a:lin ang="0"/></a:gradFill>"#;
    let left = group(11, inherited, &shape(12, 0, inherited));
    let right = group(13, "", &shape(14, 200000, inherited));
    let override_fill = group(15, solid, &shape(16, 0, inherited));
    let no_fill = group(17, "<a:noFill/>", &shape(18, 0, inherited));
    let dir = fixture_with(&group(10, gradient, &(left + &right + &override_fill + &no_fill)))?;
    let path = dir.path().join("demo.pptx");
    let assert_fills = |draft: &Draft| -> Result<()> {
        assert!(draft.deck.warnings.is_empty(), "{:?}", draft.deck.warnings);
        let geometry = |id| draft.shape(id)?.geometry.as_ref().context("缺少图形填充");
        for id in ["ppt/slides/x.xml#12", "ppt/slides/x.xml#14"] {
            let member = geometry(id)?;
            assert!(member.inherits_fill);
            assert!(!draft.shape(id)?.fields().any(|field| field == document::Field::Fill));
            assert_eq!(member.fill_group, Some(10));
            let stops = &member.fill_gradient.as_ref().unwrap().stops;
            assert_eq!([stops[0].color.as_str(), stops[1].color.as_str()], ["#FF0000", "#0000FF"]);
        }
        assert_eq!(geometry("ppt/slides/x.xml#16")?.fill.as_deref(), Some("#11AA55"));
        assert!(geometry("ppt/slides/x.xml#18")?.fill.is_none());
        assert!(geometry("ppt/slides/x.xml#18")?.fill_gradient.is_none());
        Ok(())
    };
    let mut draft = Draft::open(&path)?;
    assert_fills(&draft)?;
    let member = "ppt/slides/x.xml#12";
    let change = Change {
        property: document::Field::Fill,
        ..edit(member, 0, r##"{"color":"#000000"}"##)
    };
    assert!(draft.set("用户", &[change]).is_err());
    draft.set("用户", &[Change {
        property: document::Field::ObjectName,
        ..edit(member, 0, "已改名的成员")
    }])?;
    draft.rename_group(0, draft.rev, 10, "已改名的组合", "用户")?;
    draft.save()?;
    let mut archive = zip::ZipArchive::new(fs::File::open(&path)?)?;
    let mut saved = String::new();
    archive.by_name("ppt/slides/x.xml")?.read_to_string(&mut saved)?;
    assert_eq!(saved.matches(inherited).count(), 5);
    assert!(saved.contains(gradient));
    assert!(saved.contains("已改名的成员") && saved.contains("已改名的组合"));
    assert_fills(&Draft::open(&path)?)?;
    Ok(())
}

#[test]
fn editor_shape_patch_requires_an_exact_revision_and_one_changed_shape() -> Result<()> {
    let temp = tempfile::tempdir()?;
    let path = temp.path().join("format.pptx");
    let mut draft = Draft::create(&path)?;
    let a = draft.insert_text_box(0, 0, None, "A".into(), "用户")?;
    let b = draft.insert_text_box(0, 0, None, "B".into(), "用户")?;
    draft.save()?;
    let mut draft = Draft::open(&path)?;
    let width = |id: &str, version, text: &str| {
        json!({"object":id, "property":"width", "version":version, "text":text})
    };
    let first = json!({"op":"set","changes":[width(&a,0,"123")]});
    let metadata = dispatch_with_state(&mut draft, first, true, editor_metadata)?;
    assert!(metadata.get("deck").is_none());
    assert_eq!(metadata["history"], json!([{"id":1,"undone":false}]));
    assert_eq!(draft.single_shape_update(0, &a).unwrap().w, 123.);
    assert!(draft.single_shape_update(0, &b).is_none());
    assert!(draft.single_shape_update(1, &a).is_none());
    let both = json!({"op":"set","changes":[width(&a,1,"130"),width(&b,0,"122")]});
    dispatch_with_state(&mut draft, both, true, editor_metadata)?;
    assert!(draft.single_shape_update(1, &a).is_none());
    assert!(draft.single_shape_update(1, &b).is_none());
    draft.undo(2, false)?;
    assert!(draft.single_shape_update(2, &a).is_none());
    assert_eq!(draft.shape(&a)?.w, 123.);
    Ok(())
}

#[test]
fn mixed_group_and_shape_frames_are_atomic_across_save_and_undo() -> Result<()> {
    let temp = tempfile::tempdir()?;
    let file = temp.path().join("mixed.pptx");
    let mut draft = Draft::create(&file)?;
    draft.save()?;
    let a = draft.insert_text_box(0, 0, None, "A".into(), "用户")?;
    let b = draft.insert_text_box(0, 0, None, "B".into(), "用户")?;
    let c = draft.insert_text_box(0, 0, None, "C".into(), "用户")?;
    let ids = [a.as_str(), b.as_str()].map(|id| document::object_number(id).unwrap());
    let number = draft.group_objects(0, draft.rev, &ids, None, "用户")?;
    draft.save()?;
    let mut draft = Draft::open(&file)?;
    let group = format!("{}#{number}", draft.deck.slides[0].id);
    let original = draft.deck.slides[0].grouping.groups[0].transform;
    let width = draft.shape(&c)?.w;
    let batch = |size| json!({"op":"set","changes":[
        {"object":c,"property":"width","version":0,"text":"123"},
        {"object":group,"property":"width","version":0,"text":size},
        {"object":group,"property":"rotation","version":0,"text":"-15"}
    ]});
    assert!(dispatch(&mut draft, batch("-1"), true).is_err());
    assert_eq!(draft.rev, 0);
    assert_eq!(draft.shape(&c)?.w, width);
    dispatch(&mut draft, batch("123"), true)?;
    assert_eq!(draft.rev, 1);
    assert!(dispatch(&mut draft, batch("999"), true).is_err());
    draft.save()?;
    let saved = Draft::open(&file)?;
    let frame = saved.deck.slides[0].grouping.groups[0].transform.unwrap();
    assert_eq!(frame.bounds[2], 123 * 9525);
    assert_eq!(frame.rotation, 345 * 60000);
    assert_eq!(saved.shape(&c)?.w, 123.);
    draft.undo(1, false)?;
    assert_eq!(draft.deck.slides[0].grouping.groups[0].transform, original);
    assert_eq!(draft.shape(&c)?.w, width);
    Ok(())
}

#[test]
fn pptx_group_geometry_writes_native_transform_and_recovers_one_batch() -> Result<()> {
    let temp = tempfile::tempdir()?;
    let file = temp.path().join("group.pptx");
    let checkpoint = temp.path().join("draft.json");
    let mut draft = Draft::create(&file)?;
    draft.save()?;
    let a = draft.insert_text_box(0, 0, None, "第一个对象".into(), "用户")?;
    let b = draft.insert_text_box(0, 0, None, "第二个对象".into(), "用户")?;
    let ids = [a.as_str(), b.as_str()].map(|object| document::object_number(object).unwrap());
    let group = draft.group_objects(0, draft.rev, &ids, None, "用户")?;
    draft.save()?;
    let original = fs::read(&file)?;
    let mut draft = Draft::open(&file)?;
    let original_group = draft.deck.slides[0].grouping.groups[0].transform.unwrap();
    let children: Vec<_> = draft.deck.slides[0]
        .shapes
        .iter()
        .map(|shape| [shape.x, shape.y, shape.w, shape.h])
        .collect();
    let width = original_group.bounds[2] as f64 / document::EMU_PER_PIXEL * 1.5;
    let request = json!({"op":"groupGeometry","path":"/slide[1]/group[1]","version":0,
        "geometry":{"x":110.0,"y":135.0,"width":width,"keepAspect":true,"rotation":-30.0}});
    dispatch(&mut draft, request.clone(), false)?;
    assert!(dispatch(&mut draft, request, false).is_err());
    assert!(
        draft
            .transform_group(
                0,
                draft.rev,
                group,
                GroupGeometry {
                    height: Some(0.),
                    ..GroupGeometry::default()
                },
                "Agent"
            )
            .is_err()
    );
    let edit = draft.rev;
    let transform = draft.deck.slides[0].grouping.groups[0].transform.unwrap();
    assert_eq!(transform.child_bounds, original_group.child_bounds);
    assert_eq!(
        transform.bounds[3],
        (original_group.bounds[3] as f64 * 1.5).round() as i64
    );
    assert_eq!(transform.rotation, 19_800_000);
    assert_eq!(fs::read(&file)?, original);
    draft.save()?;
    draft.checkpoint(&checkpoint)?;
    let mut reopened = Draft::open(&file)?;
    assert_eq!(
        reopened.deck.slides[0].grouping.groups[0].transform,
        Some(transform)
    );
    assert_eq!(
        reopened.deck.slides[0]
            .shapes
            .iter()
            .map(|shape| [shape.x, shape.y, shape.w, shape.h])
            .collect::<Vec<_>>(),
        children
    );
    reopened.recover(&checkpoint)?;
    reopened.undo(edit, false)?;
    reopened.save()?;
    assert_eq!(
        Draft::open(&file)?.deck.slides[0].grouping.groups[0].transform,
        Some(original_group)
    );
    reopened.undo(edit, true)?;
    reopened.save()?;
    assert_eq!(
        Draft::open(&file)?.deck.slides[0].grouping.groups[0].transform,
        Some(transform)
    );
    Ok(())
}

#[test]
fn pptx_group_authoring_preserves_stack_copy_and_restart() -> Result<()> {
    let temp = tempfile::tempdir()?;
    let path = temp.path().join("组合.pptx");
    let checkpoint = temp.path().join("draft.json");
    let mut d = Draft::create(&path)?;
    d.save()?;
    let original = fs::read(&path)?;
    let mut ids = vec![];
    for name in ["底层文字", "中间文字", "顶层文字", "第 4 个对象"] {
        ids.push(d.insert_text_box(0, 0, None, name.into(), "用户")?);
    }
    let local: Vec<_> = ids
        .iter()
        .map(|id| document::object_number(id).unwrap())
        .collect();
    let revision = d.rev;
    let first = dispatch(
        &mut d,
        json!({
        "op":"groupObjects", "path":"/slide[1]", "shapes":"3,1", "name":"标题 & 说明", "version": revision
        }),
        false,
    )?;
    let id = first["insertedGroup"].as_u64().unwrap() as u32;
    let group = d.rev;
    let layout = d.deck.slides[0].visible_grouping();
    assert_eq!(layout.roots, [local[1], id, local[3]]);
    assert_eq!(layout.groups[0].children, [local[0], local[2]]);
    assert_eq!(get_path(&d, "/slide[1]/shape[1]")?["id"], ids[1]);
    assert_eq!(
        query::query(&d, "slide[1] > shape")?["matches"][0]["id"],
        ids[1]
    );
    assert_eq!(
        query::query(&d, "group[name~='标题']")?["matches"][0]["path"],
        format!("/slide[1]/group[@id={id}]")
    );
    assert_eq!(get_path(&d, "/slide[1]/group[1]/shape[2]")?["id"], ids[2]);
    assert!(d.ungroup_objects(0, group - 1, id, "Agent").is_err());
    let outer = d.group_objects(0, group, &[id, local[3]], None, "用户")?;
    let nested = d.rev;
    assert!(d.undo(group, false).is_err());
    assert_eq!(
        get_path(&d, "/slide[1]/group[1]/group[1]/shape[1]")?["id"],
        ids[0]
    );
    d.insert_slide(0, 1, false, 0, "用户")?;
    assert_eq!(fs::read(&path)?, original);
    d.save()?;
    d.checkpoint(&checkpoint)?;
    let mut d = Draft::open(&path)?;
    assert_eq!(d.deck.slides[1].visible_grouping().roots, [local[1], outer]);
    assert_eq!(
        d.deck.slides[0]
            .shapes
            .iter()
            .map(|shape| shape.text.as_str())
            .collect::<Vec<_>>(),
        ["中间文字", "底层文字", "顶层文字", "第 4 个对象"]
    );
    d.recover(&checkpoint)?;
    d.ungroup_objects(0, d.rev, outer, "Agent")?;
    let dissolved = d.rev;
    assert_eq!(
        d.deck.slides[0].visible_grouping().roots,
        [local[1], id, local[3]]
    );
    d.undo(dissolved, false)?;
    d.undo(nested, false)?;
    d.undo(group, false)?;
    d.undo(group, true)?;
    d.undo(nested, true)?;
    d.undo(dissolved, true)?;
    d.save()?;
    let d = Draft::open(&path)?;
    assert_eq!(
        d.deck.slides[0].visible_grouping().roots,
        [local[1], id, local[3]]
    );
    assert_eq!(d.deck.slides[1].visible_grouping().roots, [local[1], outer]);
    Ok(())
}

#[test]
fn pptx_nested_groups_keep_transforms_ids_order_and_history() -> Result<()> {
    let temp = fixture_with(
        r#"<grpSp>
            <nvGrpSpPr><cNvPr id="10"/></nvGrpSpPr>
            <grpSpPr><a:xfrm rot="5400000" flipH="1">
              <a:off x="190500" y="285750"/><a:ext cx="381000" cy="190500"/>
              <a:chOff x="0" y="95250"/><a:chExt cx="190500" cy="190500"/>
            </a:xfrm></grpSpPr>
            <grpSp><nvGrpSpPr><cNvPr id="8"/></nvGrpSpPr><grpSpPr/>
              <sp><nvSpPr><cNvPr id="3" name="嵌套文字"/><cNvSpPr txBox="1"/></nvSpPr>
                <spPr><a:xfrm><a:off x="0" y="95250"/><a:ext cx="95250" cy="95250"/></a:xfrm></spPr>
                <a:t>组内的原文</a:t>
              </sp>
            </grpSp>
            <sp><nvSpPr><cNvPr id="4" name="组合文字"/><cNvSpPr txBox="1"/></nvSpPr>
              <spPr><a:xfrm><a:off x="95250" y="95250"/><a:ext cx="95250" cy="95250"/></a:xfrm></spPr>
              <a:t>另一个对象</a:t>
            </sp>
          </grpSp>"#,
    )?;
    let file = temp.path().join("demo.pptx");
    let snapshot = temp.path().join("draft.json");
    let bytes = fs::read(&file)?;
    let mut draft = Draft::open(&file)?;
    let page = &draft.deck.slides[0];
    assert!(draft.deck.warnings.is_empty());
    assert_eq!(page.grouping.groups.len(), 2);
    assert_eq!(page.grouping.groups[0].children, [8, 4]);
    assert_eq!(page.grouping.groups[1].children, [3]);
    assert_eq!(page.grouping.groups[1].parent, Some(10));
    assert_eq!(
        page.grouping.placement(4)?,
        page.grouping.groups[0].transform
    );
    assert!(page.grouping.placement(1)?.is_none());
    let inner = page.grouping.placement(3)?.unwrap().matrix();
    let outer = page.grouping.placement(4)?.unwrap().matrix();
    assert!(
        inner
            .into_iter()
            .zip(outer)
            .all(|(a, b)| (a - b).abs() < 1e-8)
    );
    let [a, b, c, d, x, y] = page.grouping.groups[0].matrix().unwrap();
    assert!(
        [a, b + 2., c + 1., d, x - 60., y - 60.]
            .into_iter()
            .all(|delta| delta.abs() < 1e-9)
    );
    let topology = page.grouping.groups.clone();
    let id = page.shapes[2].id.clone();
    let second = page.shapes[3].id.clone();
    let new_id = draft.insert_text_box(0, 0, None, "组外文本框".into(), "用户")?;
    assert_eq!(document::object_number(&new_id), Some(11));
    draft.set("Agent", &[edit(&id, 0, "组内文字改完")])?;
    draft.remove_object(&second, draft.rev, "用户")?;
    let removed = draft.rev;
    assert_eq!(fs::read(&file)?, bytes);
    draft.save()?;
    draft.checkpoint(&snapshot)?;
    let mut recovered = Draft::open(&file)?;
    assert_eq!(recovered.shape(&id)?.text, "组内文字改完");
    assert!(recovered.shape(&second).is_err());
    assert_eq!(recovered.deck.slides[0].grouping.groups[0].children, [8]);
    recovered.recover(&snapshot)?;
    recovered.undo(removed, false)?;
    recovered.save()?;
    let reopened = Draft::open(&file)?;
    assert_eq!(reopened.deck.slides[0].grouping.groups, topology);
    assert_eq!(reopened.shape(&second)?.text, "另一个对象");
    Ok(())
}

#[test]
fn rich_runs_edit_independently_recover_and_keep_their_styles() -> Result<()> {
    let temp = fixture_with(
        r#"<sp xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main"><cNvPr id="7"/><off x="0" y="0"/><ext cx="100" cy="100"/><p:txBody>
      <a:p><a:pPr algn="ctr"/><a:r><a:rPr b="1" sz="3200"><a:solidFill><a:srgbClr val="305890"/></a:solidFill></a:rPr><a:t>甲</a:t></a:r>
      <a:r><a:rPr i="1" sz="1800"/><a:t> Beta</a:t></a:r><a:br/><a:r><a:t>尾</a:t></a:r></a:p>
      <a:p><a:r><a:t>第二段</a:t></a:r></a:p></p:txBody></sp>"#,
    )?;
    let file = temp.path().join("demo.pptx");
    let snapshot = temp.path().join("draft.json");
    let original = fs::read(&file)?;
    let path = "/slide[1]/shape[@id=7]/paragraph[1]/run[2]";
    let id = get_path(&Draft::open(&file)?, path)?["id"]
        .as_str()
        .unwrap()
        .to_owned();
    let mut draft = Draft::open(&file)?;
    let a = Change {
        property: document::Field::RunText {
            paragraph: 0,
            run: 0,
        },
        ..edit(&id, 0, "新版计划")
    };
    let b = json!({"op":"set","path":path,"changes":[{"object":id,"property":"text","version":0,"text":" Longer 🌿 & <ok>"}]});
    draft.set("用户", &[a.clone()])?;
    dispatch(&mut draft, b.clone(), false)?;
    assert!(dispatch(&mut draft, b, false).is_err());
    assert!(draft.set("Agent", &[a]).is_err());
    assert!(get_path(&draft, "/slide[1]/shape[3]/paragraph[1]/run[0]").is_err());
    assert_eq!(
        draft.shape(&id)?.text,
        "新版计划 Longer 🌿 & <ok>\n尾\n第二段"
    );
    draft.undo(1, false)?;
    assert_eq!(draft.shape(&id)?.paragraphs[0].runs[0].text, "甲");
    assert_eq!(
        draft.shape(&id)?.paragraphs[0].runs[1].text,
        " Longer 🌿 & <ok>"
    );
    draft.undo(1, true)?;
    draft.checkpoint(&snapshot)?;
    assert_eq!(fs::read(&file)?, original);
    let mut reopened = Draft::open(&file)?;
    reopened.recover(&snapshot)?;
    reopened.insert_slide(0, 1, false, 0, "用户")?;
    assert_eq!(
        reopened.deck.slides[1].shapes[2].text,
        "新版计划 Longer 🌿 & <ok>\n尾\n第二段"
    );
    reopened.save()?;
    let saved = Draft::open(&file)?;
    let p = &saved.shape(&id)?.paragraphs[0];
    assert_eq!(p.align, "ctr");
    assert!(p.runs[0].bold);
    assert_eq!(p.runs[0].color.as_deref(), Some("#305890"));
    assert_eq!(p.runs[1].size, Some(24.));
    assert!(p.runs[1].italic);
    assert_eq!(
        saved.shape(&id)?.text,
        "新版计划 Longer 🌿 & <ok>\n尾\n第二段"
    );
    Ok(())
}

#[test]
fn basic_shape_presets_keep_default_guides_and_use_native_connection_sites() -> Result<()> {
    use document::{Field, GeometryKind};
    let temp = tempfile::tempdir()?;
    let path = temp.path().join("基础预设.pptx");
    let mut draft = Draft::create(&path)?;
    let mut trail = Vec::new();
    for (kind, guide, site, port) in [
        (GeometryKind::RoundRect, Some(0.16667), 0, [0.0, -0.5]),
        (GeometryKind::RtTriangle, None, 5, [0.0, 0.0]),
        (GeometryKind::Parallelogram, Some(0.25), 5, [-0.375, 0.0]),
        (GeometryKind::Trapezoid, Some(0.25), 1, [-0.375, 0.0]),
    ] {
        let id = draft.insert_shape(0, 0, None, kind.into(), "用户")?;
        let shape = draft.shape(&id)?;
        let model = shape.geometry.as_ref().unwrap();
        assert_eq!(model.route, guide.map(|value| vec![value]));
        assert_eq!(shape.ports[site], port);
        assert!(shape.fields().any(|field| field == Field::Route) == guide.is_some());
        trail.push((id, kind));
    }
    draft.save()?;
    let mut native = Draft::open(&path)?;
    for (id, kind) in &trail {
        assert_eq!(native.shape(id)?.geometry.as_ref().unwrap().kind, *kind);
    }
    let id = &trail[3].0;
    let shape = native.shape(id)?;
    native.set(
        "Agent",
        &[Change {
            object: id.clone(),
            property: Field::Route,
            version: shape.route_version,
            text: "[0.75]".into(),
        }],
    )?;
    assert_eq!(native.shape(id)?.ports[1], [-0.25, 0.]);
    native.save()?;
    let source = Draft::open(&path)?;
    assert_eq!(source.shape(id)?.ports[1], [-0.25, 0.]);
    Ok(())
}

#[test]
fn flow_arrows_round_trip_their_native_adjustment_counts_and_ports() -> Result<()> {
    use document::{Field, GeometryKind};
    let temp = tempfile::tempdir()?;
    let path = temp.path().join("流程箭头.pptx");
    let mut draft = Draft::create(&path)?;
    let presets = [
        GeometryKind::Chevron,
        GeometryKind::HomePlate,
        GeometryKind::NotchedRightArrow,
    ];
    let guides = [vec![0.31], vec![0.42], vec![0.65, 0.27]];
    let mut ids = Vec::new();
    for (kind, points) in presets.into_iter().zip(&guides) {
        let id = draft.insert_shape(0, 0, None, kind.into(), "用户")?;
        let version = draft.shape(&id)?.route_version;
        let edit = |text: String| Change {
            object: id.clone(),
            property: Field::Route,
            version,
            text,
        };
        assert!(draft.set("Agent", &[edit("[0.3,0.4,0.5]".into())]).is_err());
        draft.set("Agent", &[edit(serde_json::to_string(points)?)])?;
        ids.push(id);
    }
    draft.save()?;
    let native = Draft::open(&path)?;
    for ((id, kind), expected) in ids.iter().zip(presets).zip(&guides) {
        let shape = native.shape(id)?;
        let geometry = shape.geometry.as_ref().unwrap();
        assert_eq!(
            (geometry.kind, geometry.route.as_ref()),
            (kind, Some(expected))
        );
        assert_eq!(shape.ports.len(), 4);
    }
    let chevron = native.shape(&ids[0])?;
    assert!((chevron.ports[1][0] - (0.31 - 0.5)).abs() < 1e-6);
    let notched = native.shape(&ids[2])?;
    assert!((notched.ports[1][0] - (0.65 * 0.27 - 0.5)).abs() < 1e-6);
    Ok(())
}

#[test]
fn native_empty_arrow_reuses_its_format_and_can_add_a_missing_text_body() -> Result<()> {
    let styled = r#"<p:txBody xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main"><a:bodyPr lIns="152400" anchor="b"/><a:lstStyle/><a:p><a:pPr algn="ctr"/><a:endParaRPr sz="2200" b="1"><a:solidFill><a:srgbClr val="621F77"/></a:solidFill><a:latin typeface="Arial"/></a:endParaRPr></a:p></p:txBody>"#;
    let arrow = |id, text| {
        format!(
            r#"<sp><cNvPr id="{id}"/><spPr><a:xfrm><a:off x="0" y="0"/><a:ext cx="952500" cy="952500"/></a:xfrm><a:prstGeom prst="rightArrow"><a:avLst/></a:prstGeom></spPr>{text}</sp>"#
        )
    };
    let source = fixture_with(&(arrow(3, styled) + &arrow(4, "")))?;
    let path = source.path().join("demo.pptx");
    let initial = fs::read(&path)?;
    let mut draft = Draft::open(&path)?;
    let styled = draft.deck.slides[0].shapes[2].id.clone();
    let bare = draft.deck.slides[0].shapes[3].id.clone();
    let appearance = draft.shape(&styled)?.geometry.clone();
    draft.set(
        "用户",
        &[
            edit(&styled, 0, "已有箭头"),
            edit(&bare, 0, "第一行\n第二行"),
        ],
    )?;
    assert_eq!(fs::read(&path)?, initial);
    draft.save()?;
    let native = Draft::open(&path)?;
    let rich = native.shape(&styled)?;
    let flow = rich.plain_flow.as_ref().unwrap();
    assert_eq!(rich.geometry, appearance);
    assert_eq!(flow.align, "ctr");
    assert_eq!(flow.runs[0].color.as_deref(), Some("#621F77"));
    assert_eq!(flow.runs[0].font.as_deref(), Some("Arial"));
    assert!(flow.runs[0].bold);
    let multiline = native.shape(&bare)?;
    assert_eq!(multiline.text, "第一行\n第二行");
    assert_eq!(multiline.paragraphs.len(), 2);
    draft.undo(1, false)?;
    draft.save()?;
    assert_eq!(fs::read(&path)?, initial);
    Ok(())
}

#[test]
fn block_arrow_text_is_editable_after_saving_empty_and_keeps_its_native_layout() -> Result<()> {
    use document::{Field, GeometryKind, TextBodyAnchor};
    let temp = tempfile::tempdir()?;
    let path = temp.path().join("带文字的箭头.pptx");
    let mut draft = Draft::create(&path)?;
    let id = draft.insert_shape(0, 0, None, GeometryKind::UpDownArrow.into(), "用户")?;
    draft.save()?;
    let original = fs::read(&path)?;
    let mut draft = Draft::open(&path)?;
    let shape = draft.shape(&id)?;
    assert!(shape.text.is_empty());
    assert_eq!(shape.plain_flow.as_ref().unwrap().align, "ctr");
    let body = shape.geometry.as_ref().unwrap().text_body.clone().unwrap();
    assert_eq!(body.anchor, TextBodyAnchor::Center);
    assert_eq!(body.insets, [9.6, 4.8, 9.6, 4.8]);
    draft.set(
        "Agent",
        &[Change {
            object: id.clone(),
            property: Field::Text,
            version: shape.version,
            text: "提交 & 验证".into(),
        }],
    )?;
    assert_eq!(fs::read(&path)?, original);
    let batch = draft.rev;
    draft.undo(batch, false)?;
    assert!(draft.shape(&id)?.text.is_empty());
    draft.undo(batch, true)?;
    draft.save()?;
    let native = Draft::open(&path)?;
    let shape = native.shape(&id)?;
    assert_eq!(shape.text, "提交 & 验证");
    assert_eq!(shape.plain_flow.as_ref().unwrap().align, "ctr");
    assert_eq!(shape.geometry.as_ref().unwrap().text_body, Some(body));
    Ok(())
}

#[test]
fn arrow_text_orientation_is_independent_from_shape_geometry_and_alignment() -> Result<()> {
    use document::{Field, GeometryKind, TextBodyOrientation};
    let temp = tempfile::tempdir()?;
    let path = temp.path().join("文字方向.pptx");
    let mut draft = Draft::create(&path)?;
    draft.save()?;
    let id = draft.insert_shape(0, 0, None, GeometryKind::QuadArrowCallout.into(), "用户")?;
    let original = fs::read(&path)?;
    let shape = draft.shape(&id)?;
    let route = shape.geometry.as_ref().unwrap().route.clone();
    let ports = shape.ports.clone();
    let change = |property: Field, value: &str| Change {
        object: id.clone(),
        property,
        version: property.value(shape).1,
        text: value.into(),
    };
    let text_rotation = change(Field::TextRotation, "-1980000");
    let text_upright = change(Field::TextUpright, "true");
    let text_centered = change(Field::TextAnchorCenter, "true");
    let edge_spacing = change(Field::TextEdgeParagraphSpacing, "true");
    let overflow = change(
        Field::TextOverflow,
        r#"{"vertical":"ellipsis","horizontal":"clip"}"#,
    );
    draft.set(
        "用户",
        &[
            change(Field::TextOrientation, "vert270"),
            text_rotation.clone(),
            text_upright.clone(),
            text_centered.clone(),
            edge_spacing.clone(),
            overflow.clone(),
            change(Field::TextAnchor, "bottom"),
            change(Field::Text, "东亚排版 & ABC"),
        ],
    )?;
    assert_eq!(draft.shape(&id)?.text_rotation(), Some(-1_980_000));
    assert_eq!(draft.shape(&id)?.text_upright(), Some(true));
    assert_eq!(draft.shape(&id)?.text_anchor_center(), Some(true));
    assert_eq!(draft.shape(&id)?.text_edge_paragraph_spacing(), Some(true));
    assert_eq!(
        Field::TextOverflow.value(draft.shape(&id)?).0,
        r#"{"horizontal":"clip","vertical":"ellipsis"}"#
    );
    assert!(draft.set("Agent", &[text_rotation]).is_err());
    assert!(draft.set("Agent", &[text_upright]).is_err());
    assert!(draft.set("Agent", &[text_centered]).is_err());
    assert!(draft.set("Agent", &[edge_spacing]).is_err());
    assert!(draft.set("Agent", &[overflow]).is_err());
    assert_eq!(fs::read(&path)?, original);
    let revision = draft.rev;
    draft.undo(revision, false)?;
    assert_eq!(
        draft.shape(&id)?.text_orientation(),
        Some(TextBodyOrientation::Horizontal)
    );
    assert_eq!(draft.shape(&id)?.text_rotation(), Some(0));
    assert_eq!(draft.shape(&id)?.text_upright(), Some(false));
    assert_eq!(draft.shape(&id)?.text_anchor_center(), Some(false));
    assert_eq!(draft.shape(&id)?.text_edge_paragraph_spacing(), Some(false));
    assert_eq!(draft.shape(&id)?.text_overflow(), Some(Default::default()));
    draft.undo(revision, true)?;
    draft.save()?;
    let native = Draft::open(&path)?;
    let shape = native.shape(&id)?;
    assert_eq!(
        shape.text_orientation(),
        Some(TextBodyOrientation::Counterclockwise)
    );
    assert_eq!(shape.text_rotation(), Some(-1_980_000));
    assert_eq!(shape.text_upright(), Some(true));
    assert_eq!(shape.text_anchor_center(), Some(true));
    assert_eq!(shape.text_edge_paragraph_spacing(), Some(true));
    assert_eq!(
        shape.text_overflow().unwrap().attributes(),
        [("vertOverflow", "ellipsis"), ("horzOverflow", "clip")]
    );
    assert_eq!(shape.text_anchor_value(), "b");
    assert_eq!(shape.text, "东亚排版 & ABC");
    assert_eq!(shape.geometry.as_ref().unwrap().route, route);
    assert_eq!(shape.ports, ports);
    assert_eq!(shape.rotation, 0.);
    Ok(())
}

#[test]
fn block_arrow_adjustment_moves_native_connection_and_survives_history() -> Result<()> {
    use document::{Connection, Field, GeometryKind, object_number};
    let temp = tempfile::tempdir()?;
    let path = temp.path().join("箭头.pptx");
    let checkpoint = temp.path().join("草稿.json");
    let mut draft = Draft::create(&path)?;
    let target = draft.insert_shape(0, 0, None, GeometryKind::RightArrow.into(), "用户")?;
    let mut connector: InsertGeometry = GeometryKind::Line.into();
    connector.connections[0] = Some(Connection {
        target: object_number(&target).unwrap(),
        site: 0,
    });
    let line = draft.insert_shape(0, 0, None, connector, "用户")?;
    draft.save()?;
    let saved = fs::read(&path)?;
    let mut draft = Draft::open(&path)?;
    let before = draft.shape(&line)?.endpoints.unwrap();
    let shape = draft.shape(&target)?;
    assert_eq!(shape.geometry.as_ref().unwrap().route, Some(vec![0.5, 0.5]));
    let change = Change {
        object: target.clone(),
        property: Field::Route,
        version: shape.route_version,
        text: "[0.35,0.25]".into(),
    };
    let resize = Change {
        object: target.clone(),
        property: Field::Width,
        version: shape.geometry_versions[2],
        text: (shape.w * 2.).to_string(),
    };
    let expected = shape.x + shape.w * 2. - shape.h * 0.25;
    draft.set("Agent", &[change.clone(), resize])?;
    assert!(draft.set("用户", &[change]).is_err());
    let batch = draft.rev;
    let after = draft.shape(&line)?.endpoints.unwrap();
    assert!((after[0] - expected).abs() < 0.0002);
    assert_eq!(&after[1..], &before[1..]);
    assert_eq!(fs::read(&path)?, saved);
    draft.checkpoint(&checkpoint)?;
    let mut reopened = Draft::open(&path)?;
    reopened.recover(&checkpoint)?;
    reopened.undo(batch, false)?;
    assert_eq!(reopened.shape(&line)?.endpoints, Some(before));
    reopened.undo(batch, true)?;
    assert_eq!(reopened.shape(&line)?.endpoints, Some(after));
    reopened.save()?;
    let native = Draft::open(&path)?;
    assert_eq!(
        native.shape(&target)?.geometry.as_ref().unwrap().route,
        Some(vec![0.35, 0.25])
    );
    assert_eq!(native.shape(&line)?.endpoints, Some(after));
    assert_eq!(native.shape(&line)?.connections[0].unwrap().site, 0);
    Ok(())
}

#[test]
fn pptx_connector_endpoints_survive_copy_and_history() -> Result<()> {
    exercise_connector()
}

fn exercise_connector() -> Result<()> {
    use crate::document::{ArrowEnd, Field, GeometryKind};
    let dir = tempfile::tempdir()?;
    let file = dir.path().join("line.pptx");
    let snapshot = dir.path().join("draft.json");
    let mut draft = Draft::create(&file)?;
    draft.save()?;
    let original = fs::read(&file)?;
    let id = draft.insert_shape(0, 0, None, GeometryKind::Line.into(), "用户")?;
    let before = draft.shape(&id)?.endpoints.unwrap();
    let version = draft.shape(&id)?.endpoints_version;
    let change = |points: &str| Change {
        property: Field::Endpoints,
        ..edit(&id, version, points)
    };
    assert!(draft.set("Agent", &[change("[30,30,30,30]")]).is_err());
    assert_eq!(draft.shape(&id)?.endpoints, Some(before));
    let arrow = |property, value| Change {
        property,
        ..edit(&id, version, value)
    };
    assert!(
        draft
            .set("Agent", &[arrow(Field::HeadEnd, "triangle,huge,med")])
            .is_err()
    );
    draft.set(
        "Agent",
        &[
            change("[270,180,90,180]"),
            arrow(Field::HeadEnd, "triangle,lg,sm"),
        ],
    )?;
    assert!(draft.set("Agent", &[change("[30,30,30,60]")]).is_err());
    let revision = draft.rev;
    assert!(
        draft
            .set("Agent", &[arrow(Field::HeadEnd, "diamond")])
            .is_err()
    );
    draft.set("用户", &[arrow(Field::TailEnd, "arrow,med,lg")])?;
    let head = ArrowEnd::default().edited("triangle,lg,sm")?;
    let tail = ArrowEnd::default().edited("arrow,med,lg")?;
    draft.insert_slide(0, 1, false, 0, "用户")?;
    let copied = draft.deck.slides[1].shapes.last().unwrap().id.clone();
    assert_eq!(fs::read(&file)?, original);
    draft.checkpoint(&snapshot)?;
    let mut opened = Draft::open(&file)?;
    opened.recover(&snapshot)?;
    opened.save()?;
    opened.checkpoint(&snapshot)?;
    let mut disk = Draft::open(&file)?;
    for reference in [&id, &copied] {
        assert_eq!(
            disk.shape(reference)?.endpoints,
            Some([270., 180., 90., 180.])
        );
        assert_eq!(
            disk.shape(reference)?.geometry.as_ref().unwrap().arrows,
            Some([head, tail])
        );
    }
    disk.recover(&snapshot)?;
    disk.undo(revision, false)?;
    assert_eq!(disk.shape(&id)?.endpoints, Some(before));
    assert_eq!(
        disk.shape(&id)?.geometry.as_ref().unwrap().arrows,
        Some([ArrowEnd::default(), tail])
    );
    disk.save()?;
    let saved = Draft::open(&file)?;
    assert!(
        saved
            .shape(&id)?
            .endpoints
            .unwrap()
            .into_iter()
            .zip(before)
            .all(|(a, b)| (a - b).abs() < 1e-6)
    );
    assert_eq!(
        saved.shape(&copied)?.endpoints,
        Some([270., 180., 90., 180.])
    );
    assert_eq!(
        saved.shape(&id)?.geometry.as_ref().unwrap().arrows,
        Some([ArrowEnd::default(), tail])
    );
    assert_eq!(
        saved.shape(&copied)?.geometry.as_ref().unwrap().arrows,
        Some([head, tail])
    );
    let mut deleted = Draft::open(&file)?;
    deleted.remove_object(&id, 0, "用户")?;
    deleted.save()?;
    let native = Draft::open(&file)?;
    assert!(native.shape(&id).is_err());
    assert_eq!(
        native.shape(&copied)?.endpoints,
        Some([270., 180., 90., 180.])
    );
    Ok(())
}

#[test]
fn native_pptx_geometry_survives_draft_recovery_and_copy() -> Result<()> {
    exercise_native_geometry()
}

#[test]
fn pptx_paint_edits_preserve_native_opacity_and_history() -> Result<()> {
    exercise_paint()
}

#[test]
fn pptx_compound_stroke_preserves_join_alignment_and_history() -> Result<()> {
    exercise_compound()
}

fn exercise_compound() -> Result<()> {
    use crate::document::{Field, GeometryKind, LineAlignment, LineCompound, LineJoin};
    let dir = tempfile::tempdir()?;
    let path = dir.path().join("styles.pptx");
    let snapshot = dir.path().join("draft.json");
    let mut draft = Draft::create(&path)?;
    draft.save()?;
    let id = draft.insert_shape(0, 0, None, GeometryKind::Diamond.into(), "用户")?;
    draft.save()?;
    let before = fs::read(&path)?;
    let style = |draft: &Draft| -> Result<document::Stroke> {
        Ok(draft.shape(&id)?.geometry.as_ref().unwrap().stroke_style())
    };
    let original = style(&draft)?;
    let patch = |version, change: serde_json::Value| Change {
        property: Field::Stroke,
        ..edit(&id, version, &change.to_string())
    };
    let version = draft.shape(&id)?.stroke_version;
    let alignment = "inset";
    let changed = patch(version, json!({"compound":"tri","alignment":alignment}));
    assert!(draft.set("Agent", &[changed]).is_err());
    let changed = patch(
        version,
        json!({"compound":"triple","join":"miter","alignment":alignment,"miterLimit":1.75,"width":24}),
    );
    draft.set("Agent", &[changed.clone()])?;
    let revision = draft.rev;
    assert!(draft.set("用户", &[changed]).is_err());
    assert_eq!(fs::read(&path)?, before);
    let expected = style(&draft)?;
    assert_eq!(expected.compound, LineCompound::Triple);
    assert_eq!(expected.join, LineJoin::Miter);
    assert_eq!(expected.miter_limit, Some(1.75));
    assert_eq!(expected.alignment, LineAlignment::Inset);
    draft.save()?;
    draft.checkpoint(&snapshot)?;
    let mut reopened = Draft::open(&path)?;
    assert_eq!(style(&reopened)?, expected);
    reopened.recover(&snapshot)?;
    reopened.undo(revision, false)?;
    reopened.save()?;
    assert_eq!(style(&Draft::open(&path)?)?, original);
    Ok(())
}

#[test]
fn pptx_custom_dash_survives_save_reset_and_undo() -> Result<()> {
    use crate::document::{Field, GeometryKind, LineDash};
    let dir = tempfile::tempdir()?;
    let path = dir.path().join("dash.pptx");
    let mut draft = Draft::create(&path)?;
    let id = draft.insert_shape(0, 0, None, GeometryKind::Diamond.into(), "用户")?;
    draft.save()?;
    let before = fs::read(&path)?;
    let patch = |version, values: serde_json::Value| Change {
        property: Field::Stroke,
        ..edit(&id, version, &values.to_string())
    };
    let version = draft.shape(&id)?.stroke_version;
    assert!(
        draft
            .set("Agent", &[patch(version, json!({"dashPattern":[[0,0]]}))])
            .is_err()
    );
    draft.set(
        "Agent",
        &[patch(
            version,
            json!({"dashPattern":[[1.750004,0.65],[3.1,1.2]],"width":12}),
        )],
    )?;
    assert_eq!(fs::read(&path)?, before);
    draft.save()?;
    let mut reopened = Draft::open(&path)?;
    let read_style = |draft: &Draft| -> Result<document::Stroke> {
        Ok(draft.shape(&id)?.geometry.as_ref().unwrap().stroke_style())
    };
    let custom = read_style(&reopened)?;
    assert_eq!(
        custom.dash_pattern.as_deref(),
        Some(&[[1.75, 0.65], [3.1, 1.2]][..])
    );
    assert_eq!(custom.width, 12.);
    reopened.set("用户", &[patch(0, json!({"dash":"dash"}))])?;
    let revision = reopened.rev;
    reopened.save()?;
    let preset = read_style(&Draft::open(&path)?)?;
    assert_eq!(preset.dash, LineDash::Dash);
    assert_eq!(preset.dash_pattern, None);
    reopened.undo(revision, false)?;
    reopened.save()?;
    assert_eq!(read_style(&Draft::open(&path)?)?, custom);
    Ok(())
}

#[test]
fn every_powerpoint_table_style_applies_to_new_tables() -> Result<()> {
    let dir = tempfile::tempdir()?;
    let path = dir.path().join("styles.pptx");
    let mut draft = Draft::create(&path)?;
    let styles: Vec<(String, String, serde_json::Value)> = serde_json::from_str(pptx::style_gallery())?;
    assert_eq!(styles.len(),74);
    let mut expected = Vec::new();
    for (style, name, _) in styles {
        let id = draft.insert_table(0, 0, None, pptx::TableSpec {
            rows: Some(3), cols: Some(3), name: Some(name.clone()), ..Default::default()
        }, "用户")?;
        let version = draft.table(&id)?.structure_version;
        draft.change_table(&id,version,pptx::TableOp::Style {id:style.clone()}, "用户")
            .with_context(|| name.clone())?;
        assert_eq!(draft.table(&id)?.style_id.as_ref(), Some(&style));
        expected.push((id, style));
    }
    draft.save()?;
    let reopened = Draft::open(&path)?;
    for (id, style) in expected {
        assert_eq!(reopened.table(&id)?.style_id.as_ref(), Some(&style));
    }
    if let Some(output) = std::env::var_os("AAW_TABLE_STYLE_SAMPLE") {
        std::fs::copy(path, output)?;
    }
    Ok(())
}

#[test]
fn table_batch_is_atomic_and_preserves_pasted_text_after_save() -> Result<()> {
    use crate::pptx::{TableOp, TableSpec};
    let dir = tempfile::tempdir()?;
    let path = dir.path().join("batch.pptx");
    let mut draft = Draft::create(&path)?;
    let id = draft.insert_table(0, 0, None, TableSpec {
        data: vec![vec!["A".into(), "B".into()], vec!["C".into(), "D".into()]],
        ..TableSpec::default()
    }, "用户")?;
    let version = draft.table(&id)?.structure_version;
    let resize = TableOp::ResizeColumn { col: 1, width: 952500 };
    let before = draft.table(&id)?.rows[0][0].w;
    let bad = TableOp::Batch { edits: vec![resize.clone(), TableOp::DeleteRow { at: 9 }] };
    assert!(draft.change_table(&id, version, bad, "用户").is_err());
    assert_eq!(draft.table(&id)?.rows[0][0].w, before);
    let edits = vec![
        TableOp::ResizeColumn { col: 1, width: 1905000 },
        TableOp::ResizeColumn { col: 2, width: 1428750 },
        TableOp::ResizeRow { row: 1, height: 952500 },
        resize,
        TableOp::InsertRow { at: 3, size: None, values: vec![] },
        TableOp::Paste { row: 2, col: 1, fills: vec![],
            styles: vec![vec![document::RunStyle { bold: Some(true), ..Default::default() }]],
            values: vec![vec!["测试 & 1".into()], vec!["新增".into()]] },
    ];
    draft.change_table(&id, version, TableOp::Batch { edits }, "用户")?;
    assert_eq!(draft.table(&id)?.rows[0][0].w, 100.);
    let rev = draft.rev;
    draft.undo(rev, false)?;
    assert_eq!(draft.table(&id)?.rows.len(), 2);
    draft.undo(rev, true)?;
    draft.save()?;
    let loaded = Draft::open(&path)?;
    assert_eq!(loaded.table(&id)?.rows[0][0].w, 100.);
    assert_eq!(loaded.table(&id)?.rows[0][1].w, 150.);
    assert_eq!(loaded.table(&id)?.rows[0][0].h, 100.);
    assert_eq!(loaded.table(&id)?.rows[1][0].text, "测试 & 1");
    assert_eq!(loaded.table(&id)?.rows[2][0].text, "新增");
    let mut loaded = loaded;
    let version = loaded.table(&id)?.structure_version;
    loaded.change_table(&id, version, TableOp::Divide {row: 2, col: 1, rows: 2, cols: 3}, "用户")?;
    loaded.save()?;
    let reopened = Draft::open(&path)?;
    let grid = &reopened.table(&id)?.rows;
    assert_eq!((grid.len(),grid[0].len()),(4,4));
    assert_eq!(grid[1][0].text,"测试 & 1");
    assert!(grid[1][0].flow_paragraphs()[0].runs[0].bold);
    assert_eq!(grid[3][0].text,"新增");
    assert_eq!(grid[1][3].text,"D");
    Ok(())
}

#[test]
fn inserts_merges_splits_and_recovers_native_pptx_tables() -> Result<()> {
    use crate::pptx::{TableOp, TableSpec};
    let dir = tempfile::tempdir()?;
    let path = dir.path().join("created.pptx");
    let checkpoint = dir.path().join("draft.json");
    let mut draft = Draft::create(&path)?;
    let id = draft.insert_table(
        0,
        0,
        None,
        TableSpec {
            data: vec![
                vec!["首行 & 标题".into(), "右侧".into()],
                vec!["下一行".into(), "结论".into()],
            ],
            col_widths: vec![160., 240.],
            height: Some(160.),
            ..TableSpec::default()
        },
        "用户",
    )?;
    let creation = draft.rev;
    assert!(!path.exists());
    draft.undo(creation, false)?;
    assert!(draft.table(&id).is_err());
    let marker = draft.insert_text_box(0, 0, None, "层级检查".into(), "用户")?;
    assert_ne!(marker, id);
    draft.undo(creation, true)?;
    let table = draft.table(&id)?;
    assert_eq!(table.rows[0][1].w, 240.);
    draft.change_table(
        &id,
        table.structure_version,
        TableOp::Merge {
            row: 1,
            col: 1,
            rows: 2,
            cols: 2,
        },
        "Agent",
    )?;
    let merged = draft.rev;
    let table = draft.table(&id)?;
    assert_eq!(table.rows[0][0].text, "首行 & 标题\n右侧\n下一行\n结论");
    assert_eq!(table.rows[0][0].paragraphs.len(), 4);
    assert_eq!(
        table.rows[0][0].paragraphs[1].runs[0].color.as_deref(),
        Some("#26384C")
    );
    assert_eq!(table.rows[0][0].w, 400.);
    assert_eq!(table.rows[0][0].h, 160.);
    assert!(!table.rows[0][0].cell.as_ref().unwrap().covered);
    assert!(table.rows[1][1].cell.as_ref().unwrap().covered);
    assert!(
        draft
            .change_table(
                &id,
                table.structure_version,
                TableOp::Merge {
                    row: 2,
                    col: 1,
                    rows: 1,
                    cols: 2
                },
                "Agent"
            )
            .is_err()
    );
    assert_eq!(draft.rev, merged);
    draft.save()?;
    draft.checkpoint(&checkpoint)?;
    let mut reopened = Draft::open(&path)?;
    reopened.recover(&checkpoint)?;
    assert!(!reopened.dirty());
    let table = reopened.table(&id)?;
    reopened.change_table(
        &id,
        table.structure_version,
        TableOp::Split { row: 2, col: 2 },
        "用户",
    )?;
    let split = reopened.rev;
    let table = reopened.table(&id)?;
    assert_eq!(table.rows[0][0].w, 160.);
    assert!((table.rows[0][0].h - 124.8).abs() < 0.001);
    assert_eq!(table.rows[1][0].h, 80.);
    assert_eq!(table.rows[0][0].text, "首行 & 标题\n右侧\n下一行\n结论");
    assert!(table.rows[1][1].text.is_empty());
    reopened.undo(split, false)?;
    assert_eq!(reopened.table(&id)?.rows[0][0].w, 400.);
    reopened.undo(merged, false)?;
    assert_eq!(reopened.table(&id)?.rows[1][1].text, "结论");
    let cell = reopened.table(&id)?.rows[1][1].clone();
    reopened.set("用户", &[edit(&cell.id, cell.version, "新结论")])?;
    reopened.insert_slide(0, 1, false, reopened.order_version, "用户")?;
    reopened.save()?;
    reopened.checkpoint(&checkpoint)?;
    let mut copied = Draft::open(&path)?;
    copied.recover(&checkpoint)?;
    assert!(!copied.dirty());
    for slide in &copied.deck.slides {
        assert_eq!(slide.tables[0].rows[1][1].text, "新结论");
    }
    Ok(())
}

#[test]
fn table_rich_run_edits_survive_grid_changes_and_restart() -> Result<()> {
    use crate::document::Field;
    use crate::pptx::{TableOp, TableSpec};
    let dir = tempfile::tempdir()?;
    let path = dir.path().join("styled-table.pptx");
    let checkpoint = dir.path().join("draft.json");
    let mut draft = Draft::create(&path)?;
    let table = draft.insert_table(
        0,
        0,
        None,
        TableSpec {
            data: vec![vec!["红色🚀\n进度".into()]],
            ..TableSpec::default()
        },
        "用户",
    )?;
    draft.save()?;
    let cell = &draft.table(&table)?.rows[0][0];
    let field = Field::RunText {
        paragraph: 1,
        run: 0,
    };
    let change = Change {
        object: cell.id.clone(),
        version: field.value(cell).1,
        property: field,
        text: "已完成".into(),
    };
    draft.set("Agent", &[change.clone()])?;
    let text_edit = draft.rev;
    assert!(draft.set("Agent", &[change]).is_err());
    draft.change_table(
        &table,
        draft.table(&table)?.structure_version,
        TableOp::InsertRow {
            at: 1,
            size: None,
            values: Vec::new(),
        },
        "用户",
    )?;
    let grid_edit = draft.rev;
    assert_eq!(draft.table(&table)?.rows[1][0].text, "红色🚀\n已完成");
    assert!(draft.undo(text_edit, false).is_err());
    draft.save()?;
    draft.checkpoint(&checkpoint)?;
    let mut recovered = Draft::open(&path)?;
    recovered.recover(&checkpoint)?;
    assert!(!recovered.dirty());
    recovered.undo(grid_edit, false)?;
    assert_eq!(recovered.table(&table)?.rows[0][0].text, "红色🚀\n已完成");
    recovered.undo(text_edit, false)?;
    assert_eq!(recovered.table(&table)?.rows[0][0].text, "红色🚀\n进度");
    recovered.undo(text_edit, true)?;
    recovered.undo(grid_edit, true)?;
    recovered.save()?;
    let native = Draft::open(&path)?;
    assert_eq!(native.table(&table)?.rows[1][0].text, "红色🚀\n已完成");
    Ok(())
}

#[test]
fn table_cell_orientation_survives_row_insertion_save_and_recovery() -> Result<()> {
    use crate::pptx::{TableOp, TableSpec};
    use document::{Field, TextBodyOrientation};
    let dir = tempfile::tempdir()?;
    let path = dir.path().join("cell-orientation.pptx");
    let checkpoint = dir.path().join("draft.json");
    let mut draft = Draft::create(&path)?;
    let id = draft.insert_table(
        0,
        0,
        None,
        TableSpec {
            data: vec![vec!["列一 ABC".into(), "邻格".into()]],
            ..Default::default()
        },
        "用户",
    )?;
    draft.save()?;
    let original = fs::read(&path)?;
    let cell = &draft.table(&id)?.rows[0][0];
    draft.set(
        "Agent",
        &[Change {
            object: cell.id.clone(),
            property: Field::TextOrientation,
            version: cell.text_orientation_version,
            text: "vert270".into(),
        }],
    )?;
    let orientation_edit = draft.rev;
    let grid_version = draft.table(&id)?.structure_version;
    draft.change_table(
        &id,
        grid_version,
        TableOp::InsertRow {
            at: 1,
            size: None,
            values: vec![],
        },
        "用户",
    )?;
    let layout_edit = draft.rev;
    assert_eq!(
        draft.table(&id)?.rows[1][0].text_orientation(),
        Some(TextBodyOrientation::Counterclockwise)
    );
    assert_eq!(fs::read(&path)?, original);
    draft.checkpoint(&checkpoint)?;
    let mut recovered = Draft::open(&path)?;
    recovered.recover(&checkpoint)?;
    recovered.undo(layout_edit, false)?;
    assert_eq!(
        recovered.table(&id)?.rows[0][0].text_orientation(),
        Some(TextBodyOrientation::Counterclockwise)
    );
    recovered.undo(orientation_edit, false)?;
    assert_eq!(
        recovered.table(&id)?.rows[0][0].text_orientation(),
        Some(TextBodyOrientation::Horizontal)
    );
    recovered.undo(orientation_edit, true)?;
    recovered.undo(layout_edit, true)?;
    recovered.save()?;
    let native = Draft::open(&path)?;
    let table = native.table(&id)?;
    assert_eq!(table.rows[1][0].text, "列一 ABC");
    assert_eq!(
        table.rows[1][0].text_orientation(),
        Some(TextBodyOrientation::Counterclockwise)
    );
    assert_eq!(table.rows[1][1].text, "邻格");
    assert_eq!(
        table.rows[1][1].text_orientation(),
        Some(TextBodyOrientation::Horizontal)
    );
    Ok(())
}

#[test]
fn table_cell_flow_survives_save_and_undo_for_a_plain_cell() -> Result<()> {
    let dir = tempfile::tempdir()?;
    let path = dir.path().join("cell-flow.pptx");
    let checkpoint = dir.path().join("draft.json");
    let mut draft = Draft::create(&path)?;
    let table = draft.insert_table(
        0,
        0,
        None,
        crate::pptx::TableSpec {
            data: vec![vec!["A🚀B".into(), "邻格".into()]],
            ..Default::default()
        },
        "用户",
    )?;
    draft.save()?;
    let original = std::fs::read(&path)?;
    let cell = draft.table(&table)?.rows[0][0].clone();
    assert!(
        draft
            .replace_text_flow(&cell.id, 1..2, cell.version, "X", "Agent")
            .is_err()
    );
    draft.replace_text_flow(&cell.id, 1..3, cell.version, "新\n段", "Agent")?;
    let revision = draft.rev;
    assert_eq!(draft.table(&table)?.rows[0][0].text, "A新\n段B");
    assert_eq!(std::fs::read(&path)?, original);
    draft.save()?;
    draft.checkpoint(&checkpoint)?;
    let mut loaded = Draft::open(&path)?;
    loaded.recover(&checkpoint)?;
    assert_eq!(loaded.table(&table)?.rows[0][0].text, "A新\n段B");
    assert_eq!(loaded.table(&table)?.rows[0][1].text, "邻格");
    loaded.undo(revision, false)?;
    assert_eq!(loaded.table(&table)?.rows[0][0].text, "A🚀B");
    loaded.undo(revision, true)?;
    assert_eq!(loaded.table(&table)?.rows[0][0].text, "A新\n段B");
    Ok(())
}

#[test]
fn connector_projection_round_trips_rotated_and_mirrored_group() -> Result<()> {
    let frame = document::GroupTransform {
        bounds: [60_000, 130_000, 3_000_000, 1_250_000],
        child_bounds: [110_000, 230_000, 2_000_000, 2_500_000],
        rotation: 2_280_000,
        flip_h: true,
        flip_v: false,
    };
    let local = [15., 33., 182., 91.];
    let world = frame.project_connector(local, 27.)?;
    let restored = frame.local_connector(world, 27.)?;
    assert!(
        restored
            .into_iter()
            .zip(local)
            .all(|(actual, expected)| (actual - expected).abs() < 0.001)
    );
    Ok(())
}

#[test]
fn delete_original_table_recovers_undo_and_redo() -> Result<()> {
    let dir = tempfile::tempdir()?;
    let path = dir.path().join("delete.pptx");
    let checkpoint = dir.path().join("draft.json");
    let mut initial = Draft::create(&path)?;
    let id = initial.insert_table(0, 0, None, pptx::TableSpec {
        data: vec![vec!["保留".into()]], ..Default::default()
    }, "用户")?;
    initial.save()?;
    let mut draft = Draft::open(&path)?;
    assert!(draft.change_table(&id, 1, pptx::TableOp::DeleteTable, "用户").is_err());
    draft.change_table(&id, 0, pptx::TableOp::DeleteTable, "用户")?;
    assert!(draft.dirty());
    draft.checkpoint(&checkpoint)?;
    let mut restored = Draft::open(&path)?;
    assert!(restored.table(&id).is_ok());
    restored.recover(&checkpoint)?;
    assert!(restored.table(&id).is_err());
    let rev = restored.rev;
    restored.save()?;
    assert!(Draft::open(&path)?.deck.slides[0].tables.is_empty());
    restored.undo(rev, false)?;
    restored.save()?;
    assert_eq!(Draft::open(&path)?.table(&id)?.rows[0][0].text, "保留");
    restored.undo(rev, true)?;
    restored.save()?;
    assert!(Draft::open(&path)?.deck.slides[0].tables.is_empty());
    Ok(())
}

#[test]
fn undo_saved_table_insertion_removes_the_frame_after_restart() -> Result<()> {
    let dir = tempfile::tempdir()?;
    let path = dir.path().join("insert.pptx");
    let checkpoint = dir.path().join("draft.json");
    let mut draft = Draft::create(&path)?;
    let id = draft.insert_table(0, 0, None, crate::pptx::TableSpec::default(), "用户")?;
    let creation = draft.rev;
    draft.save()?;
    draft.checkpoint(&checkpoint)?;
    let mut reopened = Draft::open(&path)?;
    reopened.recover(&checkpoint)?;
    reopened.undo(creation, false)?;
    assert!(reopened.dirty());
    reopened.save()?;
    assert!(Draft::open(&path)?.deck.slides[0].tables.is_empty());
    reopened.undo(creation, true)?;
    reopened.save()?;
    assert_eq!(Draft::open(&path)?.table(&id)?.rows.len(), 3);
    Ok(())
}

#[test]
#[ignore = "需要 verify-table-grid.ps1 生成的 PPTX 样本"]
fn table_row_column_edits_keep_merges_and_recover_history() -> Result<()> {
    use crate::pptx::TableOp;
    let directory = tempfile::tempdir()?;
    let path = directory.path().join("grid.pptx");
    let checkpoint = directory.path().join("draft.json");
    fs::copy(env::var("AAW_PPT_GRID_FIXTURE")?, &path)?;
    let original = fs::read(&path)?;
    let mut draft = Draft::open(&path)?;
    let table_id = draft.deck.slides[0].tables[0].id.clone();
    let cell = draft.table(&table_id)?.rows[1][2].id.clone();
    draft.set("Agent", &[edit(&cell, 0, "写入后删行")])?;
    let text_batch = draft.rev;
    assert!(
        draft
            .change_table(
                &table_id,
                0,
                TableOp::InsertRow {
                    at: 2,
                    size: None,
                    values: vec!["在覆盖格的文字".into()],
                },
                "Agent"
            )
            .is_err()
    );
    assert_eq!(draft.rev, text_batch);
    draft.change_table(&table_id, 0, TableOp::DeleteRow { at: 2 }, "用户")?;
    let layout_batch = draft.rev;
    assert!(draft.set("Agent", &[edit(&cell, 0, "旧坐标")]).is_err());
    assert!(draft.undo(text_batch, false).is_err());
    assert_eq!(fs::read(&path)?, original);
    draft.checkpoint(&checkpoint)?;
    let mut reopened = Draft::open(&path)?;
    reopened.recover(&checkpoint)?;
    reopened.undo(layout_batch, false)?;
    assert_eq!(reopened.shape(&cell)?.text, "写入后删行");
    reopened.undo(layout_batch, true)?;
    let current = reopened.table(&table_id)?;
    assert_eq!(current.rows.len(), 3);
    assert_eq!(current.rows[0][0].text, "总览");
    assert_eq!((current.rows[0][0].h * 0.75).round(), 50.);
    reopened.save()?;
    reopened.checkpoint(&checkpoint)?;
    let mut saved = Draft::open(&path)?;
    saved.recover(&checkpoint)?;
    assert!(!saved.dirty());
    saved.undo(layout_batch, false)?;
    assert_eq!(saved.shape(&cell)?.text, "写入后删行");
    let layout_version = saved.table(&table_id)?.structure_version;
    saved.change_table(
        &table_id,
        layout_version,
        TableOp::InsertColumn {
            at: 2,
            size: Some(90 * 12700),
        },
        "用户",
    )?;
    saved.insert_slide(0, 1, false, saved.order_version, "用户")?;
    saved.save()?;
    saved.checkpoint(&checkpoint)?;
    let mut copied = Draft::open(&path)?;
    copied.recover(&checkpoint)?;
    assert!(!copied.dirty());
    assert_eq!(copied.deck.slides.len(), 2);
    for slide in &copied.deck.slides {
        let cells = &slide.tables[0].rows;
        assert_eq!(cells[0].len(), 6);
        assert_eq!((cells[0][0].w * 0.75).round(), 370.);
        assert_eq!(cells[1][3].text, "写入后删行");
    }
    Ok(())
}

#[test]
fn pptx_gradient_stroke_preserves_dash_shape_fill_and_history() -> Result<()> {
    use crate::document::{Field, GeometryKind};
    let dir = tempfile::tempdir()?;
    let path = dir.path().join("stroke.pptx");
    let mut draft = Draft::create(&path)?;
    let id = draft.insert_shape(0, 0, None, GeometryKind::Diamond.into(), "用户")?;
    draft.save()?;
    let before = fs::read(&path)?;
    let initial = draft.shape(&id)?.geometry.clone().unwrap();
    let stroke = |version, values: serde_json::Value| Change {
        property: Field::Stroke,
        ..edit(&id, version, &values.to_string())
    };
    let style = json!({
        "width": 12, "dashPattern": [[1.75, 0.5], [4., 2.]],
        "gradient": {"angle": 0, "scaled": true, "rotateWithShape": true,
            "path":{"kind":"circle","insets":[0.2,0.1,0.4,0.5]},
            "stops":[{"position":0,"color":"AA2519","opacity":0.42},
                     {"position":0.63,"color":"1AAEB9","opacity":0.80},
                     {"position":1,"color":"192D76","opacity":1}]}
    });
    let version = draft.shape(&id)?.stroke_version;
    draft.set("Agent", &[stroke(version, style)])?;
    assert_eq!(fs::read(&path)?, before);
    let expected = draft.shape(&id)?.geometry.clone().unwrap();
    assert_eq!(expected.fill_style(), initial.fill_style());
    assert_eq!(expected.line_gradient.as_ref().unwrap().stops.len(), 3);
    assert!(expected.line.is_none());
    draft.save()?;
    let mut reopened = Draft::open(&path)?;
    assert_eq!(reopened.shape(&id)?.geometry.as_ref(), Some(&expected));
    reopened.set("用户", &[stroke(0, json!({"color":"3251A5"}))])?;
    let revision = reopened.rev;
    reopened.save()?;
    let solid = Draft::open(&path)?;
    assert!(
        solid
            .shape(&id)?
            .geometry
            .as_ref()
            .unwrap()
            .line_gradient
            .is_none()
    );
    reopened.undo(revision, false)?;
    reopened.save()?;
    let restored = Draft::open(&path)?;
    assert_eq!(restored.shape(&id)?.geometry.as_ref(), Some(&expected));
    Ok(())
}

#[test]
fn pptx_linear_gradient_preserves_order_opacity_and_undo() -> Result<()> {
    exercise_gradient("1B62A6-F5E8A8-135", None)
}

#[test]
fn pptx_radial_gradient_preserves_focus_tiling_rotation_and_history() -> Result<()> {
    exercise_gradient("RADIAL;1B62A6;F5E8A8", Some([0.125, 0.25, 0.375, 0.5]))
}

fn exercise_gradient(argument: &str, insets: Option<[f64; 4]>) -> Result<()> {
    use crate::document::{Field, GeometryKind, Gradient};
    let dir = tempfile::tempdir()?;
    let file = dir.path().join("样式.pptx");
    let checkpoint = dir.path().join("draft.json");
    let mut draft = Draft::create(&file)?;
    draft.save()?;
    let id = draft.insert_shape(0, 0, None, GeometryKind::Rect.into(), "用户")?;
    draft.save()?;
    let original = fs::read(&file)?;
    let version = draft.shape(&id)?.fill_version;
    let stroke_version = draft.shape(&id)?.stroke_version;
    let make = |version, patch: serde_json::Value| Change {
        property: Field::Fill,
        ..edit(&id, version, &patch.to_string())
    };
    let mut value = parse_gradient(argument)?;
    if let Some(insets) = insets {
        value["path"]["insets"] = json!(insets);
        value["rotateWithShape"] = json!(false);
        value["tile"] = json!({"insets":[-0.05,0.15,0.4,0.35],"flip":"y"});
        let mut bad = value.clone();
        bad["path"]["insets"] = json!([0.75, 0.5, 0.75, 0.5]);
        assert!(
            draft
                .set("Agent", &[make(version, json!({"gradient":bad}))])
                .is_err()
        );
        bad = value.clone();
        bad["tile"]["insets"] = json!([0., 0.5, 0.2, 0.50001]);
        assert!(
            draft
                .set("Agent", &[make(version, json!({"gradient":bad}))])
                .is_err()
        );
    }
    assert!(
        draft
            .set(
                "Agent",
                &[
                    make(version, json!({"gradient": &value})),
                    Change {
                        property: Field::Stroke,
                        ..edit(&id, stroke_version, r#"{"width":-1}"#)
                    },
                ]
            )
            .is_err()
    );
    assert_eq!(draft.shape(&id)?.fill_version, version);
    value["stops"][0]["opacity"] = json!(0.5);
    value["stops"].as_array_mut().unwrap().reverse();
    value["stops"]
        .as_array_mut()
        .unwrap()
        .push(json!({"position":0.375,"color":"668899","opacity":0.8}));
    draft.set("Agent", &[make(version, json!({"gradient":value}))])?;
    let raw = draft
        .shape(&id)?
        .geometry
        .as_ref()
        .unwrap()
        .fill_gradient
        .clone()
        .unwrap();
    assert_eq!(raw.angle, if insets.is_some() { 0. } else { 135. });
    assert_eq!(raw.path.as_ref().map(|path| path.insets), insets);
    assert_eq!(raw.rotate_with_shape, insets.is_none());
    if insets.is_some() {
        let tile = raw.tile.as_ref().unwrap();
        assert_eq!(tile.insets, [-0.05, 0.15, 0.4, 0.35]);
        assert_eq!(tile.flip, document::TileFlip::Y);
    }
    assert_eq!(raw.stops[0].color, "#1B62A6");
    assert_eq!(raw.stops[0].opacity, 0.5);
    assert_eq!(raw.stops.last().unwrap().color, "#F5E8A8");
    assert_eq!(raw.stops.len(), 3);
    assert!(
        draft
            .set("Agent", &[make(version, json!({"color":"AABBCC"}))])
            .is_err()
    );
    assert_eq!(fs::read(&file)?, original);
    draft.save()?;
    let mut reopened = Draft::open(&file)?;
    let read = |d: &Draft| -> Result<Option<Gradient>> {
        Ok(d.shape(&id)?
            .geometry
            .as_ref()
            .unwrap()
            .fill_gradient
            .clone())
    };
    assert_eq!(read(&reopened)?, Some(raw.clone()));
    reopened.set("用户", &[make(0, json!({"color":"AABBCC"}))])?;
    let replace = reopened.rev;
    reopened.save()?;
    reopened.checkpoint(&checkpoint)?;
    let mut restarted = Draft::open(&file)?;
    assert_eq!(read(&restarted)?, None);
    restarted.recover(&checkpoint)?;
    restarted.undo(replace, false)?;
    restarted.save()?;
    assert_eq!(read(&Draft::open(&file)?)?, Some(raw));
    Ok(())
}

#[test]
fn copied_slide_keeps_staged_layout_when_original_is_undone() -> Result<()> {
    let dir = tempfile::tempdir()?;
    let file = dir.path().join("layouts.pptx");
    let snapshot = dir.path().join("draft.json");
    let base = pptx::blank_deck()?;
    let mut source = zip::ZipArchive::new(Cursor::new(base))?;
    let mut package = ZipWriter::new(Cursor::new(vec![]));
    let original_layout = "ppt/slideLayouts/slideLayout1.xml";
    let target = "ppt/slideLayouts/slideLayout2.xml";
    let layout_rels = "ppt/slideLayouts/_rels/slideLayout1.xml.rels";
    let layout2_rels = "ppt/slideLayouts/_rels/slideLayout2.xml.rels";
    let mut new_layout = String::new();
    let mut new_rels = String::new();
    for i in 0..source.len() {
        let mut part = source.by_index(i)?;
        let mut xml = String::new();
        part.read_to_string(&mut xml)?;
        match part.name() {
            "ppt/slideMasters/slideMaster1.xml" => {
                xml = xml.replace(
                    "</p:sldLayoutIdLst>",
                    r#"<p:sldLayoutId id="2147483650" r:id="rId7"/></p:sldLayoutIdLst>"#,
                );
            }
            "ppt/slideMasters/_rels/slideMaster1.xml.rels" => {
                xml = xml.replace("</Relationships>", r#"<Relationship Id="rId7" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/slideLayout" Target="../slideLayouts/slideLayout2.xml"/></Relationships>"#);
            }
            "[Content_Types].xml" => {
                xml = xml.replace("</Types>", r#"<Override PartName="/ppt/slideLayouts/slideLayout2.xml" ContentType="application/vnd.openxmlformats-officedocument.presentationml.slideLayout+xml"/></Types>"#);
            }
            name if name == original_layout => {
                new_layout = xml.replace(r#"name="Blank""#, r#"name="Review""#)
            }
            name if name == layout_rels => new_rels.clone_from(&xml),
            _ => {}
        }
        package.start_file(part.name(), SimpleFileOptions::default())?;
        package.write_all(xml.as_bytes())?;
    }
    for (name, content) in [(target, new_layout), (layout2_rels, new_rels)] {
        package.start_file(name, SimpleFileOptions::default())?;
        package.write_all(content.as_bytes())?;
    }
    let original = package.finish()?.into_inner();
    fs::write(&file, &original)?;
    let mut draft = Draft::open(&file)?;
    let first_id = draft.deck.slides[0].id.clone();
    assert!(
        draft
            .set_layout(&first_id, "other.pptx", 0, "Agent")
            .is_err()
    );
    draft.set_layout(&first_id, "Review", 0, "用户")?;
    let batch = draft.rev;
    draft.insert_slide(0, 1, false, 0, "用户")?;
    draft.undo(batch, false)?;
    assert_eq!(
        draft.deck.slides[0].layout.as_deref(),
        Some(original_layout)
    );
    assert_eq!(draft.deck.slides[1].layout.as_deref(), Some(target));
    assert_eq!(fs::read(&file)?, original);
    draft.checkpoint(&snapshot)?;
    let mut draft = Draft::open(&file)?;
    draft.recover(&snapshot)?;
    assert_eq!(draft.deck.slides[1].layout.as_deref(), Some(target));
    draft.save()?;
    draft.checkpoint(&snapshot)?;
    let mut draft = Draft::open(&file)?;
    assert_eq!(draft.deck.slides[1].layout.as_deref(), Some(target));
    draft.recover(&snapshot)?;
    assert!(!draft.dirty());
    draft.undo(batch, true)?;
    assert_eq!(draft.deck.slides[0].layout.as_deref(), Some(target));
    Ok(())
}

#[test]
fn template_settings_keep_inheritance_and_undo_after_restart() -> Result<()> {
    use document::TemplateAppearanceEdit;
    let dir = tempfile::tempdir()?;
    let file = dir.path().join("template.pptx");
    let checkpoint = dir.path().join("draft.json");
    let mut original = zip::ZipArchive::new(Cursor::new(pptx::blank_deck()?))?;
    let mut package = ZipWriter::new(Cursor::new(vec![]));
    for i in 0..original.len() {
        let mut part = original.by_index(i)?;
        let name = part.name().to_owned();
        if matches!(
            name.as_str(),
            "ppt/slides/slide1.xml" | "ppt/slideMasters/slideMaster1.xml"
        ) {
            let mut xml = String::new();
            part.read_to_string(&mut xml)?;
            if name.contains("slideMaster") {
                xml = xml.replacen("<p:spTree>", r#"<p:bg><p:bgRef idx="1001"><a:schemeClr val="bg1"/></p:bgRef></p:bg><p:spTree>"#, 1);
            } else {
                let start = xml.find("<p:bg>").unwrap();
                let end = xml.find("</p:bg>").unwrap() + "</p:bg>".len();
                xml.replace_range(start..end, "");
            }
            package.start_file(name, SimpleFileOptions::default())?;
            package.write_all(xml.as_bytes())?;
        } else {
            package.raw_copy_file(part)?;
        }
    }
    let source = package.finish()?.into_inner();
    fs::write(&file, &source)?;
    let mut draft = Draft::open(&file)?;
    let master = draft.deck.masters[0].id.clone();
    let layout = draft.deck.layouts[0].id.clone();
    let style = |name: &str, color: &str| TemplateAppearanceEdit {
        name: Some(name.into()),
        background: Some(color.into()),
        ..Default::default()
    };
    draft.set_template(&master, 0, style("AAW & \"母版\"", "335577"), "用户")?;
    let master_edit = draft.rev;
    assert_eq!(
        draft.with_display_deck(|deck| deck.slides[0].background.clone())?,
        "#335577"
    );
    assert!(
        draft
            .set_template(&master, 0, style("过期", "112233"), "Agent")
            .is_err()
    );
    draft.set_template(&layout, 0, style("新版式", "FADCB5"), "Agent")?;
    let layout_edit = draft.rev;
    assert_eq!(
        draft.with_display_deck(|deck| deck.slides[0].background.clone())?,
        "#FADCB5"
    );
    assert_eq!(fs::read(&file)?, source);
    draft.checkpoint(&checkpoint)?;
    let mut draft = Draft::open(&file)?;
    draft.recover(&checkpoint)?;
    assert_eq!(
        draft.with_display_deck(|deck| deck.layouts[0].name.clone())?,
        "新版式"
    );
    draft.save()?;
    draft.checkpoint(&checkpoint)?;
    let mut draft = Draft::open(&file)?;
    assert_eq!(draft.deck.masters[0].name, "AAW & \"母版\"");
    assert_eq!(draft.deck.slides[0].background, "#FADCB5");
    draft.recover(&checkpoint)?;
    draft.undo(layout_edit, false)?;
    assert_eq!(
        draft.with_display_deck(|deck| deck.slides[0].background.clone())?,
        "#335577"
    );
    draft.undo(master_edit, false)?;
    draft.save()?;
    assert_eq!(fs::read(&file)?, source);
    Ok(())
}

#[test]
fn template_fill_edit_preserves_background_effects() -> Result<()> {
    let dir = tempfile::tempdir()?;
    let file = dir.path().join("effects.pptx");
    let master = "ppt/slideMasters/slideMaster1.xml";
    let page = "ppt/slides/slide1.xml";
    let effects = concat!(
        r#"<d:effectLst><d:blur rad="12700" grow="0"/><d:fillOverlay blend="mult">"#,
        r#"<d:solidFill><d:schemeClr val="accent1"><d:alpha val="50000"/></d:schemeClr></d:solidFill></d:fillOverlay>"#,
        r#"<d:glow rad="152400"><d:schemeClr val="accent1"><d:alpha val="65000"/></d:schemeClr></d:glow>"#,
        r#"<d:innerShdw blurRad="19050" dist="38100" dir="16200000"><d:schemeClr val="accent1"><d:alpha val="25000"/></d:schemeClr></d:innerShdw>"#,
        r#"<d:outerShdw blurRad="19050" dist="38100" dir="5400000" sx="75000" sy="70000" algn="br" rotWithShape="0"><d:schemeClr val="accent1"><d:alpha val="80000"/></d:schemeClr></d:outerShdw>"#,
        r#"<d:softEdge rad="63500"/></d:effectLst>"#,
    );
    let mut source = zip::ZipArchive::new(Cursor::new(pptx::blank_deck()?))?;
    let mut fixture = ZipWriter::new(Cursor::new(Vec::new()));
    for index in 0..source.len() {
        let mut part = source.by_index(index)?;
        let name = part.name().to_owned();
        if ![page, master].contains(&name.as_str()) {
            fixture.raw_copy_file(part)?;
            continue;
        }
        let mut xml = String::new();
        part.read_to_string(&mut xml)?;
        if name == master {
            let background = format!(
                r#"<p:bg xmlns:d="http://schemas.openxmlformats.org/drawingml/2006/main"><p:bgPr shadeToTitle="1"><d:solidFill><d:srgbClr val="315A87"><d:alpha val="70000"/></d:srgbClr></d:solidFill>{effects}</p:bgPr></p:bg><p:spTree>"#
            );
            xml = xml.replacen("<p:spTree>", &background, 1);
            xml = xml
                .replace("xmlns:a=", "xmlns:b=")
                .replace("<a:", "<b:")
                .replace("</a:", "</b:");
        } else {
            let start = xml.find("<p:bg>").unwrap();
            let end = xml.find("</p:bg>").unwrap() + "</p:bg>".len();
            xml.replace_range(start..end, "");
        }
        fixture.start_file(name, SimpleFileOptions::default())?;
        fixture.write_all(xml.as_bytes())?;
    }
    let original = fixture.finish()?.into_inner();
    fs::write(&file, &original)?;
    let mut draft = Draft::open(&file)?;
    let overlay = draft.deck.slides[0].background_overlay.clone().unwrap();
    assert_eq!(overlay.mode, document::BackgroundBlend::Multiply);
    assert_eq!(overlay.color, "#3459D4");
    assert_eq!(overlay.opacity, 0.5);
    let shadow = draft.deck.slides[0]
        .background_inner_shadow
        .clone()
        .unwrap();
    assert_eq!(shadow.blur_radius, 2.);
    assert_eq!(shadow.distance, 4.);
    assert_eq!(shadow.angle, 270.);
    assert_eq!(shadow.color, "#3459D4");
    assert_eq!(shadow.opacity, 0.25);
    let glow = draft.deck.slides[0].background_glow.clone().unwrap();
    assert_eq!(glow.radius, 16.);
    assert_eq!(glow.paint.color.as_deref(), Some("#3459D4"));
    assert_eq!(glow.paint.opacity, 0.65);
    let outer = draft.deck.slides[0]
        .background_outer_shadow
        .clone()
        .unwrap();
    assert!(outer.offset[0].abs() < 1e-6);
    assert_eq!(outer.offset[1], 4.);
    assert_eq!(outer.scale, [0.75, 0.7]);
    assert_eq!(outer.anchor, [100, 100]);
    assert_eq!(outer.paint.color.as_deref(), Some("#3459D4"));
    assert_eq!(outer.paint.opacity, 0.8);
    assert_eq!(draft.deck.slides[0].background_opacity, Some(0.7));
    let edges = draft.deck.slides[0].background_edges;
    assert_eq!(edges.blur_radius, 12700. / 9525.);
    assert_eq!(edges.soft_edge_radius, 63500. / 9525.);
    draft.set_template(
        master,
        0,
        document::TemplateAppearanceEdit {
            background: Some("CC8899".into()),
            ..Default::default()
        },
        "用户",
    )?;
    let change = draft.rev;
    assert_eq!(fs::read(&file)?, original);
    draft.save()?;
    let saved = fs::read(&file)?;
    let mut zip = zip::ZipArchive::new(Cursor::new(saved))?;
    let mut xml = String::new();
    zip.by_name(master)?.read_to_string(&mut xml)?;
    assert!(xml.contains(effects) && xml.contains(r#"shadeToTitle="1""#));
    let reopened = Draft::open(&file)?;
    assert_eq!(reopened.deck.slides[0].background, "#CC8899");
    assert_eq!(reopened.deck.slides[0].background_overlay, Some(overlay));
    assert_eq!(
        reopened.deck.slides[0].background_inner_shadow,
        Some(shadow.clone())
    );
    assert_eq!(reopened.deck.slides[0].background_edges, edges);
    assert_eq!(reopened.deck.slides[0].background_glow, Some(glow.clone()));
    assert_eq!(
        reopened.deck.slides[0].background_outer_shadow,
        Some(outer.clone())
    );
    draft.undo(change, false)?;
    draft.save()?;
    assert_eq!(fs::read(&file)?, original);

    let version = draft.deck.masters[0].appearance.version;
    let edit = || document::TemplateAppearanceEdit {
        background_edges: Some(document::BackgroundEdgeEdit {
            blur_radius: Some(16.),
            soft_edge_radius: Some(0.),
        }),
        ..Default::default()
    };
    assert!(
        draft
            .set_template(master, version + 1, edit(), "用户")
            .is_err()
    );
    draft.set_template(master, version, edit(), "用户")?;
    let edit_rev = draft.rev;
    assert_eq!(fs::read(&file)?, original);
    let changed = document::BackgroundEdges {
        blur_radius: 16.,
        ..Default::default()
    };
    assert_eq!(
        draft.with_display_deck(|deck| deck.slides[0].background_edges)?,
        changed
    );
    draft.save()?;
    let checkpoint = dir.path().join("draft.json");
    draft.checkpoint(&checkpoint)?;
    let saved = fs::read(&file)?;
    let mut zip = zip::ZipArchive::new(Cursor::new(saved))?;
    xml.clear();
    zip.by_name(master)?.read_to_string(&mut xml)?;
    assert!(xml.contains(r#"<d:blur rad="152400" grow="0"/>"#));
    assert!(xml.contains(r#"<d:fillOverlay blend="mult">"#));
    assert!(!xml.contains("softEdge"));
    let mut reopened = Draft::open(&file)?;
    assert_eq!(reopened.deck.slides[0].background_edges, changed);
    assert_eq!(reopened.deck.slides[0].background_glow, Some(glow));
    assert_eq!(reopened.deck.slides[0].background_outer_shadow, Some(outer));
    assert_eq!(reopened.deck.slides[0].background_opacity, Some(0.7));
    assert_eq!(
        reopened.deck.slides[0].background_inner_shadow,
        Some(shadow)
    );
    reopened.recover(&checkpoint)?;
    reopened.undo(edit_rev, false)?;
    assert_eq!(
        reopened.with_display_deck(|deck| deck.slides[0].background_edges)?,
        edges
    );
    reopened.save()?;
    assert_eq!(fs::read(&file)?, original);
    let version = reopened.deck.masters[0].appearance.version;
    reopened.set_template(
        master,
        version,
        document::TemplateAppearanceEdit {
            background_outer_shadow: Some(document::BackgroundShadowEdit {
                blur_radius: Some(6.),
                distance: Some(9.),
                angle: Some(-30.),
                opacity: Some(0.7),
                ..Default::default()
            }),
            background_glow: Some(document::BackgroundGlowEdit {
                radius: Some(20.),
                opacity: Some(0.5),
                ..Default::default()
            }),
            background_shadow: Some(document::BackgroundShadowEdit {
                distance: Some(8.),
                angle: Some(-135.),
                opacity: Some(0.4),
                ..Default::default()
            }),
            background_overlay: Some(document::BackgroundOverlayEdit {
                mode: Some(document::BackgroundBlend::Overlay),
                opacity: Some(0.75),
                ..Default::default()
            }),
            ..Default::default()
        },
        "用户",
    )?;
    let shadow_rev = reopened.rev;
    assert_eq!(fs::read(&file)?, original);
    reopened.save()?;
    let saved = fs::read(&file)?;
    let mut zip = zip::ZipArchive::new(Cursor::new(saved))?;
    xml.clear();
    zip.by_name(master)?.read_to_string(&mut xml)?;
    assert!(xml.contains(r#"<d:glow rad="190500"><d:schemeClr val="accent1"><d:alpha val="50000"/></d:schemeClr></d:glow>"#));
    assert!(xml.contains(r#"<d:innerShdw blurRad="19050" dist="76200" dir="13500000">"#));
    assert!(xml.contains(r#"<d:schemeClr val="accent1"><d:alpha val="40000"/></d:schemeClr>"#));
    assert!(xml.contains(r#"<d:blur rad="12700" grow="0"/>"#));
    assert!(xml.contains(r#"<d:softEdge rad="63500"/>"#));
    assert!(xml.contains(r#"<d:fillOverlay blend="over"><d:solidFill><d:schemeClr val="accent1"><d:alpha val="75000"/></d:schemeClr>"#));
    let parsed = Draft::open(&file)?;
    let Some(document::TemplateOuterShadow::Enabled {
        shadow: changed_outer,
    }) = &parsed.deck.masters[0].appearance.background_outer_shadow
    else {
        panic!("缺少保存后的母版外阴影");
    };
    assert_eq!(changed_outer.shadow.blur_radius, 6.);
    assert_eq!(changed_outer.shadow.distance, 9.);
    assert_eq!(changed_outer.shadow.angle, 330.);
    assert_eq!(changed_outer.shadow.opacity, 0.7);
    assert!(changed_outer.shadow.binding.is_some());
    assert_eq!(changed_outer.scale, [0.75, 0.7]);
    assert_eq!(changed_outer.anchor, [100, 100]);
    assert_eq!(changed_outer.rotate_with_shape, Some(false));
    assert!(xml.contains(r#"<d:outerShdw blurRad="57150" dist="85725" dir="19800000" sx="75000" sy="70000" algn="br" rotWithShape="0">"#));
    let changed_glow = parsed.deck.slides[0].background_glow.as_ref().unwrap();
    assert_eq!(changed_glow.radius, 20.);
    assert_eq!(changed_glow.paint.opacity, 0.5);
    assert_eq!(changed_glow.paint.color.as_deref(), Some("#3459D4"));
    assert!(changed_glow.paint.binding.is_some());
    let changed_shadow = parsed.deck.slides[0]
        .background_inner_shadow
        .as_ref()
        .unwrap();
    assert_eq!(changed_shadow.color, "#3459D4");
    assert!(changed_shadow.binding.is_some());
    assert_eq!(changed_shadow.opacity, 0.4);
    let changed_overlay = parsed.deck.slides[0].background_overlay.as_ref().unwrap();
    assert_eq!(changed_overlay.color, "#3459D4");
    assert!(changed_overlay.binding.is_some());
    assert_eq!(changed_overlay.opacity, 0.75);
    reopened.undo(shadow_rev, false)?;
    reopened.save()?;
    assert_eq!(fs::read(&file)?, original);

    reopened.set_template(
        page,
        reopened.deck.slides[0].appearance.version,
        document::TemplateAppearanceEdit {
            background: Some("315A87".into()),
            background_outer_shadow: Some(document::BackgroundShadowEdit {
                color: Some("CC6633".into()),
                distance: Some(8.),
                ..Default::default()
            }),
            background_glow: Some(document::BackgroundGlowEdit {
                radius: Some(12.),
                color: Some("CC6633".into()),
                opacity: Some(0.45),
                ..Default::default()
            }),
            background_edges: Some(document::BackgroundEdgeEdit {
                soft_edge_radius: Some(8.),
                ..Default::default()
            }),
            ..Default::default()
        },
        "用户",
    )?;
    assert_eq!(fs::read(&file)?, original);
    let edit = reopened.rev;
    reopened.undo(edit, false)?;
    assert_eq!(
        reopened
            .with_display_deck(|deck| deck.slides[0].background_glow.clone())?
            .unwrap()
            .radius,
        16.
    );
    reopened.undo(edit, true)?;
    reopened.save()?;
    let mut parsed = Draft::open(&file)?;
    let glow = parsed.deck.slides[0].background_glow.as_ref().unwrap();
    assert_eq!(glow.radius, 12.);
    assert_eq!(glow.paint.color.as_deref(), Some("#CC6633"));
    assert_eq!(glow.paint.opacity, 0.45);
    let shadow = parsed.deck.slides[0]
        .background_outer_shadow
        .as_ref()
        .unwrap();
    assert_eq!(shadow.paint.color.as_deref(), Some("#CC6633"));
    assert!((shadow.offset[0].hypot(shadow.offset[1]) - 8.).abs() < 1e-6);

    parsed.set_template(
        page,
        parsed.deck.slides[0].appearance.version,
        document::TemplateAppearanceEdit {
            background_outer_shadow: Some(document::BackgroundShadowEdit {
                enabled: Some(false),
                ..Default::default()
            }),
            background_glow: Some(document::BackgroundGlowEdit {
                enabled: Some(false),
                ..Default::default()
            }),
            ..Default::default()
        },
        "用户",
    )?;
    parsed.save()?;
    let parsed = Draft::open(&file)?;
    assert!(parsed.deck.slides[0].background_glow.is_none());
    assert!(parsed.deck.slides[0].background_outer_shadow.is_none());
    assert_eq!(parsed.deck.slides[0].background_edges.soft_edge_radius, 8.);
    Ok(())
}

#[test]
fn template_background_references_resolve_theme_gradient_and_recover_original_part() -> Result<()> {
    verify_template_background_reference(1, "fillStyleLst", false)?;
    verify_template_background_reference(1001, "bgFillStyleLst", false)
}

#[test]
fn template_background_references_resolve_theme_pattern_and_recover_original_part() -> Result<()> {
    verify_template_background_reference(1, "fillStyleLst", true)?;
    verify_template_background_reference(1001, "bgFillStyleLst", true)
}

fn verify_template_background_reference(
    reference: u32,
    style_list: &str,
    pattern: bool,
) -> Result<()> {
    let dir = tempfile::tempdir()?;
    let file = dir.path().join("theme-background.pptx");
    let checkpoint = dir.path().join("draft.json");
    let master = "ppt/slideMasters/slideMaster1.xml";
    let theme = "ppt/theme/theme1.xml";
    let page = "ppt/slides/slide1.xml";
    let mut source = zip::ZipArchive::new(Cursor::new(pptx::blank_deck()?))?;
    let mut fixture = ZipWriter::new(Cursor::new(vec![]));
    for index in 0..source.len() {
        let mut part = source.by_index(index)?;
        let name = part.name().to_owned();
        if ![master, theme, page].contains(&name.as_str()) {
            fixture.raw_copy_file(part)?;
            continue;
        }
        let mut xml = String::new();
        part.read_to_string(&mut xml)?;
        if name == master {
            xml = xml.replacen("<p:spTree>", &format!(r#"<p:bg><p:bgRef idx="{reference}"><a:schemeClr val="accent1"/></p:bgRef></p:bg><p:spTree>"#), 1);
        } else if name == theme {
            let doc = roxmltree::Document::parse(&xml)?;
            let span = doc
                .descendants()
                .find(|node| node.has_tag_name(style_list))
                .unwrap()
                .first_element_child()
                .unwrap()
                .range();
            let fill = if pattern {
                r#"<a:pattFill prst="diagCross"><a:fgClr><a:schemeClr val="phClr"/></a:fgClr><a:bgClr><a:srgbClr val="FFEEDD"/></a:bgClr></a:pattFill>"#
            } else {
                r#"<a:gradFill><a:gsLst><a:gs pos="0"><a:schemeClr val="phClr"/></a:gs><a:gs pos="100000"><a:srgbClr val="FFEEDD"/></a:gs></a:gsLst><a:lin ang="5400000" scaled="1"/></a:gradFill>"#
            };
            xml.replace_range(span, fill);
        } else {
            let start = xml.find("<p:bg>").unwrap();
            let end = xml.find("</p:bg>").unwrap() + "</p:bg>".len();
            xml.replace_range(start..end, "");
        }
        fixture.start_file(name, SimpleFileOptions::default())?;
        fixture.write_all(xml.as_bytes())?;
    }
    let original = fixture.finish()?.into_inner();
    fs::write(&file, &original)?;
    let mut draft = Draft::open(&file)?;
    let original_background = &draft.deck.slides[0];
    let original_gradient = original_background.background_gradient.clone();
    let original_pattern = original_background.background_pattern.clone();
    if pattern {
        let fill = original_pattern.as_ref().unwrap();
        assert_eq!(fill.preset, "diagCross");
        assert_eq!(fill.foreground.color.as_deref(), Some("#3459D4"));
        assert_eq!(fill.background.color.as_deref(), Some("#FFEEDD"));
    } else {
        let gradient = original_gradient.as_ref().unwrap();
        assert_eq!(gradient.angle, 90.);
        assert_eq!(gradient.stops[0].color, "#3459D4");
        assert_eq!(gradient.stops[1].color, "#FFEEDD");
    }
    assert!(matches!(
        draft.deck.masters[0].appearance.background,
        document::TemplateBackground::Native
    ));
    let mut edited_pattern = original_pattern.clone();
    if let Some(fill) = edited_pattern.as_mut() {
        fill.preset = "weave".into();
    }
    draft.set_template(
        master,
        0,
        document::TemplateAppearanceEdit {
            background: (!pattern).then(|| "CC8899".into()),
            background_pattern: edited_pattern,
            ..Default::default()
        },
        "用户",
    )?;
    let change = draft.rev;
    assert_eq!(fs::read(&file)?, original);
    draft.save()?;
    draft.checkpoint(&checkpoint)?;
    let mut restored = Draft::open(&file)?;
    assert!(restored.deck.slides[0].background_gradient.is_none());
    if pattern {
        let fill = restored.deck.slides[0].background_pattern.as_ref().unwrap();
        assert_eq!(fill.preset, "weave");
        assert_eq!(fill.foreground.color.as_deref(), Some("#3459D4"));
    }
    restored.recover(&checkpoint)?;
    restored.undo(change, false)?;
    assert_eq!(
        restored.with_display_deck(|deck| deck.slides[0].background_gradient.clone())?,
        original_gradient
    );
    assert_eq!(
        restored.with_display_deck(|deck| deck.slides[0].background_pattern.clone())?,
        original_pattern
    );
    restored.save()?;
    assert_eq!(fs::read(&file)?, original);
    Ok(())
}

#[test]
fn grayscale_background_inherits_and_preserves_source_image() -> Result<()> {
    use document::{TemplateAppearanceEdit, TemplatePictureEdit};
    let dir = tempfile::tempdir()?;
    let file = dir.path().join("grayscale-background.pptx");
    let checkpoint = dir.path().join("draft.json");
    let mut draft = Draft::create(&file)?;
    let master = draft.deck.masters[0].id.clone();
    let page = draft.deck.slides[0].id.clone();
    draft.set_template(
        &page,
        0,
        TemplateAppearanceEdit {
            background: Some("inherit".into()),
            ..Default::default()
        },
        "用户",
    )?;
    draft.set_template_picture(
        &master,
        0,
        TemplateAppearanceEdit {
            background_picture: Some(TemplatePictureEdit {
                opacity: Some(45000),
                crop: Some([12500, 0, 0, 0]),
                ..Default::default()
            }),
            ..Default::default()
        },
        PNG_PIXEL.to_vec(),
        "用户",
    )?;
    draft.save()?;

    let original = fs::read(&file)?;
    let mut draft = Draft::open(&file)?;
    let preview = |draft: &Draft| {
        draft.with_display_deck(|deck| deck.slides[0].background_picture.clone().unwrap())
    };
    assert!(!preview(&draft)?.grayscale);
    draft.set_template(
        &master,
        0,
        TemplateAppearanceEdit {
            background_picture: Some(TemplatePictureEdit {
                grayscale: Some(true),
                ..Default::default()
            }),
            ..Default::default()
        },
        "Agent",
    )?;
    let change = draft.rev;
    assert!(preview(&draft)?.grayscale);
    draft.undo(change, false)?;
    assert!(!preview(&draft)?.grayscale);
    draft.undo(change, true)?;
    assert_eq!(fs::read(&file)?, original);
    draft.checkpoint(&checkpoint)?;
    let mut draft = Draft::open(&file)?;
    draft.recover(&checkpoint)?;
    assert!(preview(&draft)?.grayscale);
    draft.save()?;

    let changed = fs::read(&file)?;
    let reopened = Draft::open(&file)?;
    let picture = preview(&reopened)?;
    assert!(picture.grayscale);
    assert_eq!(picture.opacity, 45000);
    assert_eq!(picture.image.crop, [12500, 0, 0, 0]);
    assert_eq!(
        pptx::picture_bytes(&changed, &picture.image.part)?.1,
        PNG_PIXEL
    );
    let mut archive = zip::ZipArchive::new(Cursor::new(&changed))?;
    let mut xml = String::new();
    archive.by_name(&master)?.read_to_string(&mut xml)?;
    let document = roxmltree::Document::parse(&xml)?;
    assert!(document.descendants().any(|node| node.has_tag_name((
        "http://schemas.openxmlformats.org/drawingml/2006/main",
        "grayscl"
    ))));
    Ok(())
}

#[test]
fn imported_duotone_preserves_theme_color_and_effect_order() -> Result<()> {
    use document::{PaintBinding, TemplateAppearanceEdit, TemplatePictureEdit};
    let dir = tempfile::tempdir()?;
    let file = dir.path().join("duotone.pptx");
    let mut draft = Draft::create(&file)?;
    let page = draft.deck.slides[0].id.clone();
    draft.set_template_picture(
        &page,
        0,
        TemplateAppearanceEdit {
            background_picture: Some(TemplatePictureEdit {
                duotone: Some([Some("#102030".into()), Some("#F1D092".into())]),
                grayscale: Some(true),
                ..Default::default()
            }),
            ..Default::default()
        },
        PNG_PIXEL.to_vec(),
        "用户",
    )?;
    draft.save()?;
    let original = fs::read(&file)?;

    let mut archive = zip::ZipArchive::new(Cursor::new(&original))?;
    let mut native = ZipWriter::new(Cursor::new(Vec::new()));
    for index in 0..archive.len() {
        let mut part = archive.by_index(index)?;
        if part.name() == page {
            let mut xml = String::new();
            part.read_to_string(&mut xml)?;
            let parsed = roxmltree::Document::parse(&xml)?;
            let tone = parsed
                .descendants()
                .find(|node| node.has_tag_name("duotone"))
                .unwrap();
            let previous = tone.prev_sibling_element().unwrap();
            assert!(previous.has_tag_name("grayscl"));
            let effects = previous.range().start..tone.range().end;
            xml.replace_range(effects, r#"<a:lum bright="20000" contrast="-50000"/><a:biLevel thresh="42.5%"/><a:duotone><a:schemeClr val="accent1"/><a:srgbClr val="F1D092"/></a:duotone><a:grayscl/>"#);
            native.start_file(&page, SimpleFileOptions::default())?;
            use std::io::Write;
            native.write_all(xml.as_bytes())?;
        } else {
            native.raw_copy_file(part)?;
        }
    }
    fs::write(&file, native.finish()?.into_inner())?;
    let mut draft = Draft::open(&file)?;
    let imported = draft.deck.slides[0].background_picture.as_ref().unwrap();
    assert!(imported.grayscale_after_duotone);
    assert!(imported.bilevel_before_duotone);
    assert_eq!(imported.bilevel_threshold, Some(42500));
    assert_eq!(
        (
            imported.image.appearance.brightness,
            imported.image.appearance.contrast
        ),
        (20000, -50000)
    );
    let dark = imported.duotone.as_ref().unwrap()[0].clone();
    assert!(matches!(&dark.binding, Some(PaintBinding::Scheme { name, .. }) if name == "accent1"));
    draft.set_template(
        &page,
        0,
        TemplateAppearanceEdit {
            background_picture: Some(TemplatePictureEdit {
                duotone: Some([None, Some("#E8B651".into())]),
                ..Default::default()
            }),
            ..Default::default()
        },
        "Agent",
    )?;
    draft.save()?;
    let reopened = Draft::open(&file)?;
    let picture = reopened.deck.slides[0].background_picture.as_ref().unwrap();
    assert!(picture.grayscale && picture.grayscale_after_duotone);
    assert!(picture.bilevel_before_duotone);
    assert_eq!(picture.bilevel_threshold, Some(42500));
    assert_eq!(
        (
            picture.image.appearance.brightness,
            picture.image.appearance.contrast
        ),
        (20000, -50000)
    );
    let [saved_dark, light] = picture.duotone.as_ref().unwrap();
    assert_eq!(*saved_dark, dark);
    assert_eq!(light.color.as_deref(), Some("#E8B651"));
    assert_eq!(reopened.media(&picture.image.asset)?.1, PNG_PIXEL);
    Ok(())
}

#[test]
fn deleted_template_picture_recovers_for_undo_after_restart() -> Result<()> {
    use document::{TemplateAppearanceEdit, TemplateBackground, TemplatePictureEdit};
    let dir = tempfile::tempdir()?;
    let file = dir.path().join("background.pptx");
    let checkpoint = dir.path().join("draft.json");
    let mut draft = Draft::create(&file)?;
    draft.save()?;
    let original = fs::read(&file)?;
    let master = draft.deck.masters[0].id.clone();
    draft.set_template_picture(
        &master,
        0,
        TemplateAppearanceEdit {
            background_picture: Some(TemplatePictureEdit {
                opacity: Some(45000),
                ..Default::default()
            }),
            ..Default::default()
        },
        PNG_PIXEL.to_vec(),
        "用户",
    )?;
    let TemplateBackground::Picture { picture } = &draft.deck.masters[0].appearance.background
    else {
        panic!("缺少母版图片背景")
    };
    let picture = picture.clone();
    draft.set_template(
        &master,
        draft.rev,
        TemplateAppearanceEdit {
            background: Some("inherit".into()),
            ..Default::default()
        },
        "Agent",
    )?;
    let reset = draft.rev;
    assert_eq!(fs::read(&file)?, original);
    draft.checkpoint(&checkpoint)?;
    let mut restored = Draft::open(&file)?;
    restored.recover(&checkpoint)?;
    restored.undo(reset, false)?;
    restored.save()?;
    let changed = fs::read(&file)?;
    assert_eq!(pptx::picture_bytes(&changed, &picture.part)?.1, PNG_PIXEL);
    let mut archive = zip::ZipArchive::new(Cursor::new(&changed))?;
    let mut types = String::new();
    archive
        .by_name("[Content_Types].xml")?
        .read_to_string(&mut types)?;
    let types = roxmltree::Document::parse(&types)?;
    let asset = format!("/{}", picture.part);
    assert!(
        types
            .root_element()
            .children()
            .any(|node| node.has_tag_name((
                "http://schemas.openxmlformats.org/package/2006/content-types",
                "Override"
            )) && node.attribute("PartName") == Some(asset.as_str())
                && node.attribute("ContentType") == Some("image/png"))
    );
    assert_eq!(
        Draft::open(&file)?.deck.masters[0].appearance.background,
        TemplateBackground::Picture { picture }
    );
    Ok(())
}

#[test]
fn template_picture_can_recover_using_an_asset_already_in_the_source() -> Result<()> {
    use document::TemplateAppearanceEdit;
    let dir = tempfile::tempdir()?;
    let file = dir.path().join("template-picture.pptx");
    let checkpoint = dir.path().join("draft.json");
    let mut draft = Draft::create(&file)?;
    let master = draft.deck.masters[0].id.clone();
    let insert = || TemplateAppearanceEdit {
        insert_picture: true,
        ..Default::default()
    };
    draft.set_template_picture(&master, 0, insert(), PNG_PIXEL.to_vec(), "用户")?;
    draft.save()?;
    let original = fs::read(&file)?;

    let mut draft = Draft::open(&file)?;
    let layout = draft.deck.layouts[0].id.clone();
    draft.set_template_picture(&layout, 0, insert(), PNG_PIXEL.to_vec(), "Agent")?;
    let rev = draft.rev;
    draft.checkpoint(&checkpoint)?;
    let mut restored = Draft::open(&file)?;
    restored.recover(&checkpoint)?;
    let layout_asset = |draft: &Draft| {
        draft.with_display_deck(|deck| {
            deck.template_scene(&layout)
                .and_then(|scene| scene.shapes.iter().find_map(|shape| shape.picture.as_ref()))
                .map(|picture| picture.asset.clone())
        })
    };
    assert_eq!(
        restored.picture(&layout_asset(&restored)?.unwrap())?.1,
        PNG_PIXEL
    );
    restored.undo(rev, false)?;
    assert!(layout_asset(&restored)?.is_none());
    restored.undo(rev, true)?;
    assert!(layout_asset(&restored)?.is_some());
    assert_eq!(fs::read(&file)?, original);
    restored.save()?;
    let saved = Draft::open(&file)?;
    assert!(layout_asset(&saved)?.is_some());
    Ok(())
}

#[test]
fn template_stack_order_survives_save_and_undo_after_restart() -> Result<()> {
    use document::{TemplateAppearanceEdit, TemplateInsertObject, TemplateOrderEdit};

    let dir = tempfile::tempdir()?;
    let file = dir.path().join("template-order.pptx");
    let checkpoint = dir.path().join("draft.json");
    let mut draft = Draft::create(&file)?;
    draft.save()?;
    let part = draft.deck.layouts[0].id.clone();
    let mut add = |name: &str| -> Result<u32> {
        let version = draft
            .deck
            .part_appearances()
            .find(|(id, _)| *id == part)
            .unwrap()
            .1
            .version;
        draft
            .set_template(
                &part,
                version,
                TemplateAppearanceEdit {
                    insert_object: Some(TemplateInsertObject {
                        text: name.into(),
                        ..Default::default()
                    }),
                    ..Default::default()
                },
                "用户",
            )?
            .context("模板对象未添加")
    };
    let first = add("第一层")?;
    let second = add("第二层")?;
    let move_version = draft.rev;
    let edit = || TemplateAppearanceEdit {
        reorder_object: Some(TemplateOrderEdit {
            object: first,
            order: "front".into(),
        }),
        ..Default::default()
    };
    assert!(
        draft
            .set_template(&part, move_version - 1, edit(), "Agent")
            .is_err()
    );
    draft.set_template(&part, move_version, edit(), "Agent")?;
    let batch = draft.rev;
    let order = |draft: &Draft| {
        draft.with_display_deck(|deck| deck.template_scene(&part).unwrap().grouping.roots.clone())
    };
    assert!(order(&draft)?.ends_with(&[second, first]));
    draft.save()?;
    draft.checkpoint(&checkpoint)?;
    let mut restored = Draft::open(&file)?;
    assert!(order(&restored)?.ends_with(&[second, first]));
    restored.recover(&checkpoint)?;
    restored.undo(batch, false)?;
    assert!(order(&restored)?.ends_with(&[first, second]));
    restored.undo(batch, true)?;
    assert!(order(&restored)?.ends_with(&[second, first]));
    assert!(!restored.dirty());
    Ok(())
}

#[test]
fn template_objects_keep_their_identity_after_undo_and_restart() -> Result<()> {
    use document::{GeometryKind, TemplateAppearanceEdit, TemplateInsertObject};
    let dir = tempfile::tempdir()?;
    let file = dir.path().join("template-objects.pptx");
    let checkpoint = dir.path().join("draft.json");
    let mut draft = Draft::create(&file)?;
    draft.save()?;
    let source = fs::read(&file)?;
    let master = draft.deck.masters[0].id.clone();
    let insert = |kind| TemplateAppearanceEdit {
        insert_object: Some(TemplateInsertObject {
            text: String::new(),
            kind,
            gradient: None,
            fill: None,
            arrows: None,
            placeholder: None,
            table: None,
            chart: None,
        }),
        ..Default::default()
    };
    let text = draft
        .set_template(&master, 0, insert(None), "用户")?
        .unwrap();
    let first = draft.rev;
    draft.undo(first, false)?;
    assert!(!draft.dirty());
    let circle = draft
        .set_template(
            &master,
            draft.rev,
            insert(Some(GeometryKind::Ellipse)),
            "Agent",
        )?
        .unwrap();
    assert!(circle > text);
    let second = draft.rev;
    let layout = draft.deck.layouts[0].id.clone();
    let textbox = draft
        .set_template(&layout, 0, insert(None), "用户")?
        .unwrap();
    assert_eq!(fs::read(&file)?, source);
    draft.save()?;
    let saved = fs::read(&file)?;
    assert_ne!(saved, source);
    draft.checkpoint(&checkpoint)?;
    let mut draft = Draft::open(&file)?;
    assert!(
        draft
            .deck
            .template_objects(&layout)
            .unwrap()
            .iter()
            .any(|shape| shape.object == textbox)
    );
    draft.recover(&checkpoint)?;
    let has_circle = |d: &Draft| {
        d.with_display_deck(|deck| {
            deck.template_objects(&master)
                .unwrap()
                .iter()
                .any(|shape| shape.object == circle)
        })
    };
    assert!(has_circle(&draft)?);
    draft.undo(second, false)?;
    assert!(!has_circle(&draft)?);
    assert_eq!(fs::read(&file)?, saved);
    draft.undo(second, true)?;
    assert!(has_circle(&draft)?);
    assert!(!draft.dirty());
    Ok(())
}

#[test]
fn template_placeholders_preserve_dependent_slides_and_round_trip() -> Result<()> {
    use document::{TemplateAppearanceEdit, TemplateInsertObject, TemplatePlaceholderKind::*};
    let dir = tempfile::tempdir()?;
    let file = dir.path().join("template-placeholders.pptx");
    let checkpoint = dir.path().join("template-draft.json");
    let mut draft = Draft::create(&file)?;
    draft.save()?;
    let original = fs::read(&file)?;
    let master = draft.deck.masters[0].id.clone();
    let layout = draft.deck.layouts[0].id.clone();
    let insert = |kind| TemplateAppearanceEdit {
        insert_object: Some(TemplateInsertObject {
            placeholder: Some(kind),
            ..Default::default()
        }),
        ..Default::default()
    };
    let remove = |id| TemplateAppearanceEdit {
        remove_object: Some(id),
        ..Default::default()
    };
    let master_id = draft
        .set_template(&master, 0, insert(Body), "用户")?
        .unwrap();
    let master_version = draft.rev;
    assert!(
        draft
            .set_template(&master, master_version, insert(Body), "Agent")
            .is_err()
    );
    let used = draft
        .set_template(&layout, 0, insert(Body), "用户")?
        .unwrap();
    let extra = draft
        .set_template(&layout, draft.rev, insert(Title), "Agent")?
        .unwrap();
    let layout_version = draft.rev;
    assert!(
        draft
            .set_template(&master, master_version, remove(master_id), "Agent")
            .unwrap_err()
            .to_string()
            .contains("仍被版式使用")
    );
    let slide_object = draft.insert_placeholder(
        0,
        draft.order_version,
        draft::PlaceholderRequest {
            selector: used.to_string(),
            text: "版式正文".into(),
            name: None,
            date_format: None,
            date_language: None,
            layout_version: None,
        },
        "用户",
    )?;
    let insertion = draft.rev;
    draft.undo(insertion, false)?;
    draft.undo(insertion, true)?;
    assert!(
        draft
            .set_template(&layout, layout_version, remove(used), "Agent")
            .unwrap_err()
            .to_string()
            .contains("仍被幻灯片使用")
    );
    assert_eq!(fs::read(&file)?, original);
    draft.remove_object(&slide_object, draft.rev, "用户")?;
    let hide = draft.rev;
    draft.set_template(&layout, layout_version, remove(used), "Agent")?;
    let drop_slot = draft.rev;
    draft.checkpoint(&checkpoint)?;
    let mut draft = Draft::open(&file)?;
    draft.recover(&checkpoint)?;
    assert!(
        draft
            .undo(hide, false)
            .unwrap_err()
            .to_string()
            .contains("请先恢复版式")
    );
    draft.undo(drop_slot, false)?;
    draft.undo(hide, false)?;
    assert_eq!(draft.shape(&slide_object)?.text, "版式正文");
    draft.save()?;

    let mut draft = Draft::open(&file)?;
    let saved = fs::read(&file)?;
    let slots = |draft: &Draft| {
        draft.with_display_deck(|deck| {
            deck.template_placeholders(&layout)
                .unwrap()
                .iter()
                .map(|slot| (slot.index, slot.native_id, slot.kind.clone()))
                .collect::<Vec<_>>()
        })
    };
    assert_eq!(
        slots(&draft)?,
        [(used, used, "body".into()), (extra, extra, "title".into())]
    );
    draft.set_template(&layout, 0, remove(extra), "用户")?;
    let removed = draft.rev;
    assert_eq!(slots(&draft)?, [(used, used, "body".into())]);
    draft.undo(removed, false)?;
    assert_eq!(slots(&draft)?.len(), 2);
    draft.undo(removed, true)?;
    assert_eq!(slots(&draft)?.len(), 1);
    assert_eq!(fs::read(&file)?, saved);
    draft.save()?;
    let reopened = Draft::open(&file)?;
    assert_eq!(slots(&reopened)?, [(used, used, "body".into())]);
    assert!(reopened.deck.slides[0].has_placeholder(used));
    Ok(())
}

#[test]
fn staged_graphic_template_slots_fill_and_reopen_without_touching_source() -> Result<()> {
    use document::{TemplateAppearanceEdit, TemplateInsertObject, TemplatePlaceholderKind::*};
    let dir = tempfile::tempdir()?;
    let file = dir.path().join("graphic-template-slots.pptx");
    let checkpoint = dir.path().join("draft.json");
    let mut draft = Draft::create(&file)?;
    draft.save()?;
    let original = fs::read(&file)?;
    let layout = draft.deck.layouts[0].id.clone();
    let mut version = 0;
    let mut slots = Vec::new();
    for kind in [Picture, Chart, Table] {
        let id = draft
            .set_template(
                &layout,
                version,
                TemplateAppearanceEdit {
                    insert_object: Some(TemplateInsertObject {
                        placeholder: Some(kind),
                        ..Default::default()
                    }),
                    ..Default::default()
                },
                "用户",
            )?
            .unwrap();
        slots.push(id);
        version = draft.rev;
    }
    let [picture_slot, chart_slot, table_slot] = slots[..] else {
        unreachable!()
    };
    let layout_version = draft.deck.slides[0].layout_version;
    assert_ne!(layout_version, 0);
    let picture = draft.fill_picture_slot(
        0,
        0,
        draft::PictureSlotRequest {
            selector: picture_slot.to_string(),
            layout_version,
            name: None,
        },
        PNG_PIXEL.to_vec(),
        "用户",
    )?;
    let chart = draft.insert_chart(
        0,
        0,
        None,
        pptx::chart::ChartRequest {
            placeholder: Some(chart_slot.to_string()),
            layout_version: Some(layout_version),
            ..Default::default()
        },
        "Agent",
    )?;
    let table = draft.insert_table(
        0,
        0,
        None,
        pptx::TableSpec {
            placeholder: Some(table_slot.to_string()),
            layout_version: Some(layout_version),
            ..Default::default()
        },
        "Agent",
    )?;
    let table_edit = draft.rev;
    draft.undo(table_edit, false)?;
    draft.undo(table_edit, true)?;
    for id in slots {
        assert!(
            draft
                .set_template(
                    &layout,
                    version,
                    TemplateAppearanceEdit {
                        remove_object: Some(id),
                        ..Default::default()
                    },
                    "Agent"
                )
                .unwrap_err()
                .to_string()
                .contains("仍被幻灯片使用")
        );
    }
    assert_eq!(fs::read(&file)?, original);
    draft.checkpoint(&checkpoint)?;
    let mut draft = Draft::open(&file)?;
    draft.recover(&checkpoint)?;
    assert_eq!(
        draft.shape(&picture)?.placeholder_index(),
        Some(picture_slot)
    );
    assert_eq!(draft.shape(&chart)?.placeholder_index(), Some(chart_slot));
    assert_eq!(
        draft.table(&table)?.placeholder.as_ref().unwrap().index,
        table_slot
    );
    assert_eq!(fs::read(&file)?, original);
    draft.save()?;
    let reopened = Draft::open(&file)?;
    assert_eq!(
        reopened.deck.layouts[0].picture_slots[0].index,
        picture_slot
    );
    assert_eq!(reopened.deck.layouts[0].chart_slots[0].index, chart_slot);
    assert_eq!(reopened.deck.layouts[0].table_slots[0].index, table_slot);
    assert_eq!(
        reopened.shape(&picture)?.placeholder_index(),
        Some(picture_slot)
    );
    assert_eq!(
        reopened.shape(&chart)?.placeholder_index(),
        Some(chart_slot)
    );
    assert_eq!(
        reopened.table(&table)?.placeholder.as_ref().unwrap().index,
        table_slot
    );
    Ok(())
}

#[test]
fn template_text_orientation_survives_save_recovery_and_reset() -> Result<()> {
    use document::{TemplateAppearanceEdit, TemplateInsertObject, TemplateTextBodyEdit};
    let dir = tempfile::tempdir()?;
    let path = dir.path().join("template-orientation.pptx");
    let checkpoint = dir.path().join("template.json");
    let mut draft = Draft::create(&path)?;
    draft.save()?;
    let original = fs::read(&path)?;
    let part = draft.deck.masters[0].id.clone();
    let object = draft
        .set_template(
            &part,
            0,
            TemplateAppearanceEdit {
                insert_object: Some(TemplateInsertObject {
                    text: "母版文字".into(),
                    kind: None,
                    gradient: None,
                    fill: None,
                    arrows: None,
                    placeholder: None,
                    table: None,
                    chart: None,
                }),
                ..Default::default()
            },
            "用户",
        )?
        .unwrap();
    let change = |value: &str| TemplateAppearanceEdit {
        text_orientation: Some(TemplateTextBodyEdit {
            key: object.to_string(),
            value: value.into(),
        }),
        ..Default::default()
    };
    draft.set_template(&part, draft.rev, change("vert270"), "Agent")?;
    let revision = draft.rev;
    assert_eq!(fs::read(&path)?, original);
    draft.save()?;
    draft.checkpoint(&checkpoint)?;
    let mut readback = Draft::open(&path)?;
    readback.recover(&checkpoint)?;
    let current = |draft: &Draft| {
        draft.with_display_deck(|deck| {
            let scene = deck.template_scene(&part).unwrap();
            let shape = scene
                .shapes
                .iter()
                .find(|shape| document::object_number(&shape.id) == Some(object))
                .unwrap();
            assert_eq!(shape.text, "母版文字");
            shape.textbox_body.as_ref().unwrap().orientation
        })
    };
    assert_eq!(current(&readback)?.native(), "vert270");
    readback.undo(revision, false)?;
    assert_eq!(current(&readback)?.native(), "horz");
    readback.undo(revision, true)?;
    assert_eq!(current(&readback)?.native(), "vert270");
    readback.set_template(&part, readback.rev, change("inherit"), "用户")?;
    readback.save()?;
    assert_eq!(current(&Draft::open(&path)?)?.native(), "horz");
    Ok(())
}

#[test]
fn connector_presets_accept_ui_names_and_round_trip_native_names() -> Result<()> {
    use document::GeometryKind;
    for kind in std::iter::once(GeometryKind::Line).chain(GeometryKind::ROUTED_CONNECTORS) {
        let ui = serde_json::to_value(kind)?;
        assert_eq!(
            GeometryKind::connector_preset(ui.as_str().unwrap()),
            Some(kind)
        );
        assert_eq!(
            GeometryKind::connector_preset(kind.native_connector_preset()),
            Some(kind)
        );
    }
    assert_eq!(GeometryKind::connector_preset("ellipse"), None);
    Ok(())
}

#[test]
fn template_connectors_use_native_preset_and_keep_separate_selectors() -> Result<()> {
    let dir = tempfile::tempdir()?;
    let file = dir.path().join("template-connectors.pptx");
    let mut draft = Draft::create(&file)?;
    draft.save()?;
    let source = fs::read(&file)?;

    for (target, geometry) in [
        ("/slideMaster[1]", "line"),
        ("/slideMaster[1]/slideLayout[1]", "elbow3"),
    ] {
        let edit = json!({
            "op": "insertShape", "path": target, "version": 0, "geometry": geometry,
            "arrows": [
                {"kind": "diamond", "width": "sm", "length": "med"},
                {"kind": "none", "width": "med", "length": "med"},
            ],
        });
        let inserted = dispatch(&mut draft, edit, true)?;
        let path = format!("{target}/connector[1]");
        let object = draft.with_display_deck(|deck| get_deck_path(&draft, deck, &path))??;
        assert_eq!(object["is_connector"], true);
        assert_eq!(object["geometry"]["kind"], geometry);
        assert_eq!(object["geometry"]["arrows"][0]["kind"], "diamond");
        assert_eq!(
            inserted["insertedObject"],
            json!(format!(
                "{}#{}",
                object["part"].as_str().unwrap(),
                object["object"]
            ))
        );
        dispatch(
            &mut draft,
            json!({
                "op": "setTemplate", "path": path, "version": object["version"],
                "bounds": [125, null, null, null, null],
            }),
            false,
        )?;
        let moved = draft.with_display_deck(|deck| get_deck_path(&draft, deck, &path))??;
        assert_eq!(moved["x"], 125.);
        dispatch(
            &mut draft,
            json!({
                "op": "setTemplate", "path": path, "version": moved["version"],
                "paint": {"arrows": ["none", "triangle,lg,sm"]},
            }),
            false,
        )?;
        let styled_rev = draft.rev;
        let read =
            |draft: &Draft| draft.with_display_deck(|deck| get_deck_path(draft, deck, &path))?;
        assert_eq!(read(&draft)?["geometry"]["arrows"][0]["kind"], "none");
        assert_eq!(read(&draft)?["geometry"]["arrows"][1]["kind"], "triangle");
        draft.undo(styled_rev, false)?;
        assert_eq!(read(&draft)?["geometry"]["arrows"][0]["kind"], "diamond");
        draft.undo(styled_rev, true)?;
        let version = read(&draft)?["version"].clone();
        dispatch(
            &mut draft,
            json!({
                "op": "removeObject", "path": path, "version": version,
            }),
            true,
        )?;
        let removal = draft.rev;
        assert!(
            draft
                .with_display_deck(|deck| get_deck_path(&draft, deck, &path))?
                .is_err()
        );
        draft.undo(removal, false)?;
        assert_eq!(fs::read(&file)?, source);
        assert_eq!(
            draft.with_display_deck(|deck| get_deck_path(&draft, deck, &path))??["x"],
            125.
        );
    }
    draft.save()?;
    let saved = Draft::open(&file)?;
    let mut package = zip::ZipArchive::new(Cursor::new(fs::read(&file)?))?;
    for (path, preset) in [
        ("/slideMaster[1]/connector[1]", "straightConnector1"),
        (
            "/slideMaster[1]/slideLayout[1]/connector[1]",
            "bentConnector3",
        ),
    ] {
        let connector = get_path(&saved, path)?;
        let mut xml = String::new();
        package
            .by_name(connector["part"].as_str().unwrap())?
            .read_to_string(&mut xml)?;
        let document = roxmltree::Document::parse(&xml)?;
        let connector = document
            .descendants()
            .find(|node| node.has_tag_name("cxnSp"))
            .unwrap();
        assert!(
            connector
                .descendants()
                .any(|node| node.attribute("prst") == Some(preset))
        );
        assert!(connector.descendants().any(|node| {
            node.has_tag_name("tailEnd") && node.attribute("type") == Some("triangle")
        }));
    }
    assert_eq!(get_path(&saved, "/slideMaster[1]/connector[1]")?["x"], 125.);
    assert!(saved.deck.slides[0].shapes.is_empty());
    Ok(())
}

#[test]
fn template_connector_can_detach_and_release_target_saved_in_source() -> Result<()> {
    let dir = tempfile::tempdir()?;
    let file = dir.path().join("template-attachment.pptx");
    let mut draft = Draft::create(&file)?;
    draft.save()?;
    let template = "/slideMaster[1]";
    let line = format!("{template}/connector[1]");
    for geometry in ["rect", "line"] {
        let version = get_path(&draft, template)?["appearance"]["version"].clone();
        dispatch(
            &mut draft,
            json!({
                "op": "insertShape", "path": template, "version": version, "geometry": geometry,
            }),
            true,
        )?;
    }
    let host = draft.with_display_deck(|deck| get_deck_path(&draft, deck, template))??;
    let object = host["objects"]
        .as_array()
        .unwrap()
        .iter()
        .find(|object| object["name"].as_str().unwrap().starts_with("矩形"))
        .unwrap();
    let target = format!("{template}/shape[{}]", object["number"]);
    let connections = json!([{"target": object["object"], "site": 1}, null]);
    let edit = |connections: Value, version: Value| {
        json!({
            "op":"setTemplate", "path":line, "version": version, "paint":{"connections":connections},
        })
    };
    let read_line =
        |draft: &Draft| draft.with_display_deck(|deck| get_deck_path(draft, deck, &line))?;
    let before = read_line(&draft)?;
    dispatch(
        &mut draft,
        edit(connections.clone(), before["version"].clone()),
        true,
    )?;
    let bound = read_line(&draft)?;
    assert_eq!(bound["connections"], connections);
    assert_ne!(bound["endpoints"], before["endpoints"]);
    draft.save()?;

    let mut draft = Draft::open(&file)?;
    let source = fs::read(&file)?;
    let bound = get_path(&draft, &line)?;
    let target_before = get_path(&draft, &target)?;
    let flip = json!({
        "op":"setTemplate", "path":target, "version":target_before["version"],
        "flips":[true, null],
    });
    dispatch(&mut draft, flip.clone(), true)?;
    assert!(dispatch(&mut draft, flip, false).is_err());
    let flipped = draft.with_display_deck(|deck| get_deck_path(&draft, deck, &target))??;
    assert_eq!(flipped["flips"], json!([true, false]));
    assert_eq!(flipped["bounds"], target_before["bounds"]);
    let attached = read_line(&draft)?;
    assert_eq!(attached["connections"], connections);
    assert_ne!(attached["endpoints"][0], bound["endpoints"][0]);
    assert_eq!(attached["endpoints"][1], bound["endpoints"][1]);
    let revision = draft.rev;
    draft.undo(revision, false)?;
    let before_preset = read_line(&draft)?;
    dispatch(
        &mut draft,
        json!({
            "op":"setTemplate", "path":target, "version":before_preset["version"],
            "paint":{"preset":"ellipse"},
        }),
        false,
    )?;
    let elliptical = draft.with_display_deck(|deck| get_deck_path(&draft, deck, &target))??;
    assert_eq!(elliptical["geometry"]["kind"], "ellipse");
    assert_eq!(elliptical["bounds"], target_before["bounds"]);
    let adjusted = read_line(&draft)?;
    assert_eq!(adjusted["connections"], connections);
    assert_ne!(adjusted["endpoints"], before_preset["endpoints"]);
    let revision = draft.rev;
    draft.undo(revision, false)?;
    assert_eq!(read_line(&draft)?["endpoints"], before_preset["endpoints"]);
    let bound = read_line(&draft)?;
    let remove = |version: Value| json!({"op": "removeObject", "path": target, "version": version});
    assert!(dispatch(&mut draft, remove(bound["version"].clone()), true).is_err());
    dispatch(
        &mut draft,
        edit(json!([null, null]), bound["version"].clone()),
        false,
    )?;
    let unbound = read_line(&draft)?;
    assert_eq!(unbound["connections"], json!([null, null]));
    assert_eq!(unbound["endpoints"], bound["endpoints"]);
    dispatch(&mut draft, remove(unbound["version"].clone()), true)?;
    assert_eq!(fs::read(&file)?, source);
    draft.save()?;
    let saved = Draft::open(&file)?;
    assert_eq!(get_path(&saved, &line)?["connections"], json!([null, null]));
    assert!(
        !get_path(&saved, template)?["objects"]
            .as_array()
            .unwrap()
            .iter()
            .any(|item| item["object"] == object["object"])
    );
    Ok(())
}

#[test]
fn theme_settings_recover_color_only_drafts_and_preserve_font_names() -> Result<()> {
    let dir = tempfile::tempdir()?;
    let file = dir.path().join("theme.pptx");
    let snapshot = dir.path().join("draft.json");
    let mut draft = Draft::create(&file)?;
    draft.save()?;
    let part = draft.deck.slides[0].theme.clone().unwrap();
    let original_fonts = draft.deck.themes[&part].fonts.clone();
    draft.set_theme(
        &part,
        0,
        [("accent1".into(), "334477".into())].into(),
        "用户",
    )?;
    let color = draft.rev;
    draft.checkpoint(&snapshot)?;
    let mut legacy: Value = serde_json::from_slice(&fs::read(&snapshot)?)?;
    legacy["themes"][&part]
        .as_object_mut()
        .unwrap()
        .remove("fonts");
    fs::write(&snapshot, serde_json::to_vec(&legacy)?)?;
    let mut draft = Draft::open(&file)?;
    draft.recover(&snapshot)?;
    assert_eq!(draft.deck.themes[&part].fonts, original_fonts);
    draft.undo(color, false)?;
    assert!(!draft.dirty());

    let face = "Fonts & 'Co' \"Studio\"";
    let version = draft.deck.themes[&part].version;
    draft.set_theme(
        &part,
        version,
        [
            ("headingFont".into(), face.into()),
            ("headingFont.ea".into(), String::new()),
        ]
        .into(),
        "Agent",
    )?;
    let fonts = draft.rev;
    assert!(draft.undo(color, true).is_err());
    draft.save()?;
    draft.checkpoint(&snapshot)?;
    let mut draft = Draft::open(&file)?;
    assert_eq!(draft.deck.themes[&part].fonts["headingFont"], face);
    assert_eq!(draft.deck.themes[&part].fonts["headingFont.ea"], "");
    draft.recover(&snapshot)?;
    assert!(!draft.dirty());
    draft.undo(fonts, false)?;
    draft.save()?;
    assert_eq!(Draft::open(&file)?.deck.themes[&part].fonts, original_fonts);
    Ok(())
}

#[test]
fn shared_palette_stages_native_changes_and_restores_system_colors() -> Result<()> {
    let dir = tempfile::tempdir()?;
    let path = dir.path().join("palette.pptx");
    let checkpoint = dir.path().join("draft.json");
    let theme = "ppt/theme/theme1.xml";
    let page = "ppt/slides/slide1.xml";
    let native_color = r#"<a:sysClr val="windowText" lastClr="202124"/>"#;
    let source = pptx::blank_deck()?;
    let mut entries = zip::ZipArchive::new(Cursor::new(source))?;
    let mut fixture = ZipWriter::new(Cursor::new(Vec::new()));
    for index in 0..entries.len() {
        let mut file = entries.by_index(index)?;
        let name = file.name().to_owned();
        let mut xml = String::new();
        file.read_to_string(&mut xml)?;
        if name == theme {
            xml = xml.replace(r#"<a:srgbClr val="202124"/>"#, native_color);
        } else if name == page {
            xml = xml.replace(
                r#"<a:srgbClr val="FFFFFF"/>"#,
                r#"<a:schemeClr val="dk1"/>"#,
            );
        }
        fixture.start_file(name, SimpleFileOptions::default())?;
        fixture.write_all(xml.as_bytes())?;
    }
    let original = fixture.finish()?.into_inner();
    fs::write(&path, &original)?;
    let mut draft = Draft::open(&path)?;
    assert_eq!(draft.deck.slides[0].background, "#202124");
    assert!(
        draft
            .set_theme(
                theme,
                0,
                [("dk1".into(), "no-color".into())].into(),
                "Agent"
            )
            .is_err()
    );
    assert!(draft.history.is_empty());
    draft.set_theme(theme, 0, [("dk1".into(), "bbaacc".into())].into(), "用户")?;
    let color_edit = draft.rev;
    assert!(
        draft
            .set_theme(theme, 0, [("dk1".into(), "225566".into())].into(), "Agent")
            .is_err()
    );
    assert_eq!(
        draft.with_display_deck(|deck| deck.slides[0].background.clone())?,
        "#BBAACC"
    );
    assert_eq!(fs::read(&path)?, original);
    draft.save()?;
    draft.checkpoint(&checkpoint)?;
    let mut restarted = Draft::open(&path)?;
    assert_eq!(restarted.deck.themes[theme].colors["dk1"], "#BBAACC");
    restarted.recover(&checkpoint)?;
    assert!(!restarted.dirty());
    restarted.undo(color_edit, false)?;
    restarted.save()?;
    let theme_xml = |bytes| -> Result<String> {
        let mut archive = zip::ZipArchive::new(Cursor::new(bytes))?;
        let mut xml = String::new();
        archive.by_name(theme)?.read_to_string(&mut xml)?;
        Ok(xml)
    };
    let restored = theme_xml(fs::read(&path)?)?;
    assert!(restored.contains(native_color));
    assert_eq!(restored, theme_xml(original)?);
    restarted.undo(color_edit, true)?;
    restarted.save()?;
    assert_eq!(Draft::open(&path)?.deck.slides[0].background, "#BBAACC");
    Ok(())
}

#[test]
fn pptx_theme_paint_preserves_the_native_style_after_undo_and_restart() -> Result<()> {
    use crate::document::{Field, PaintBinding, Tone};
    use std::io::Read;
    let tmp = tempfile::tempdir()?;
    let path = tmp.path().join("theme.pptx");
    let checkpoint = tmp.path().join("draft.json");
    let blank = crate::pptx::blank_deck()?;
    let mut source = zip::ZipArchive::new(Cursor::new(blank))?;
    let mut fixture = ZipWriter::new(Cursor::new(Vec::new()));
    let slide_path = "ppt/slides/slide1.xml";
    let shape = r#"<p:sp><p:nvSpPr><p:cNvPr id="2" name="Themed"/><p:cNvSpPr/><p:nvPr/></p:nvSpPr><p:spPr><a:xfrm><a:off x="0" y="0"/><a:ext cx="952500" cy="952500"/></a:xfrm><a:prstGeom prst="rect"><a:avLst/></a:prstGeom></p:spPr><p:style><a:lnRef idx="2"><a:schemeClr val="accent3"><a:shade val="15000"/><a:lumMod val="65000"/><a:lumOff val="35000"/></a:schemeClr></a:lnRef><a:fillRef idx="1"><a:schemeClr val="accent1"/></a:fillRef></p:style></p:sp>"#;
    for i in 0..source.len() {
        let mut part = source.by_index(i)?;
        let mut xml = String::new();
        part.read_to_string(&mut xml)?;
        if part.name() == slide_path {
            xml = xml.replace("</p:spTree>", &format!("{shape}</p:spTree>"));
            xml = xml.replace(
                "<a:masterClrMapping/>",
                r#"<a:overrideClrMapping accent1="accent2"/>"#,
            );
        }
        fixture.start_file(part.name(), SimpleFileOptions::default())?;
        fixture.write_all(xml.as_bytes())?;
    }
    let original = fixture.finish()?.into_inner();
    fs::write(&path, &original)?;
    let mut draft = Draft::open(&path)?;
    let rendered = &draft.deck.slides[0].shapes[0];
    let id = rendered.id.clone();
    let before = rendered.geometry.clone().unwrap();
    assert_eq!(before.fill.as_deref(), Some("#008576"));
    let stroke_binding = PaintBinding::Scheme {
        name: "accent3".into(),
        tones: vec![
            Tone::Shade(15000),
            Tone::Transform { name: "lumMod".into(), value: Some(65000) },
            Tone::Transform { name: "lumOff".into(), value: Some(35000) },
        ],
    };
    assert_eq!(before.line_binding.as_ref(), Some(&stroke_binding));
    assert_eq!(before.line_width, 2.);
    draft.set(
        "Agent",
        &[
            Change {
                property: Field::Stroke,
                ..edit(&id, 0, r#"{"opacity":0.75}"#)
            },
            Change {
                property: Field::Fill,
                ..edit(&id, 0, r#"{"color":"008576"}"#)
            },
        ],
    )?;
    assert_eq!(fs::read(&path)?, original);
    let edited_binding = draft.shape(&id)?.geometry.as_ref().unwrap().line_binding.clone();
    let revision = draft.rev;
    draft.save()?;
    draft.checkpoint(&checkpoint)?;
    let mut reopened = Draft::open(&path)?;
    let styled = reopened.shape(&id)?.geometry.as_ref().unwrap();
    assert_eq!(styled.line_binding, edited_binding);
    assert_eq!(styled.line_opacity, 0.75);
    assert_eq!(styled.fill_binding, None);
    reopened.recover(&checkpoint)?;
    reopened.undo(revision, false)?;
    reopened.save()?;
    assert_eq!(
        Draft::open(&path)?.shape(&id)?.geometry.as_ref().unwrap(),
        &before
    );
    let slide = |bytes: Vec<u8>| -> Result<String> {
        let mut package = zip::ZipArchive::new(Cursor::new(bytes))?;
        let mut xml = String::new();
        package.by_name(slide_path)?.read_to_string(&mut xml)?;
        Ok(xml)
    };
    assert_eq!(slide(fs::read(&path)?)?, slide(original)?);
    Ok(())
}

#[test]
fn patterned_shape_fill_round_trips_and_restores_original_fill() -> Result<()> {
    use crate::document::{Field, FillStyle, GeometryKind};
    let dir = tempfile::tempdir()?;
    let path = dir.path().join("patterned.pptx");
    let mut draft = Draft::create(&path)?;
    let id = draft.insert_shape(0, 0, None, GeometryKind::Diamond.into(), "用户")?;
    draft.save()?;
    let bytes = fs::read(&path)?;
    let initial = draft.shape(&id)?.geometry.as_ref().unwrap().clone();
    let fill = |version, patch: &str| Change {
        property: Field::Fill,
        ..edit(&id, version, patch)
    };
    let pattern = r#"{"pattern":{"preset":"pct25","foreground":{"color":"aa7711","opacity":0.831236},"background":{"color":"225577","opacity":0.5}}}"#;
    draft.set("Agent", &[fill(draft.shape(&id)?.fill_version, pattern)])?;
    let edited = draft.shape(&id)?.geometry.as_ref().unwrap();
    let FillStyle::Pattern(rendered) = edited.fill_style() else {
        panic!("图案填充丢失");
    };
    assert_eq!(rendered.foreground.color.as_deref(), Some("#AA7711"));
    assert_eq!(rendered.foreground.opacity, 0.83124);
    assert_eq!(rendered.background.opacity, 0.5);
    assert_eq!(edited.stroke_style(), initial.stroke_style());
    let revision = draft.rev;
    draft.undo(revision, false)?;
    assert_eq!(draft.shape(&id)?.geometry.as_ref().unwrap(), &initial);
    draft.undo(revision, true)?;
    assert_eq!(fs::read(&path)?, bytes);
    draft.save()?;
    let mut reopened = Draft::open(&path)?;
    assert_eq!(
        reopened.shape(&id)?.geometry.as_ref().unwrap().fill_style(),
        FillStyle::Pattern(rendered.clone())
    );
    assert!(
        reopened
            .set("Agent", &[fill(0, r#"{"opacity":0.75}"#)])
            .is_err()
    );
    reopened.set("用户", &[fill(0, r#"{"color":"E0C080"}"#)])?;
    let converted = reopened.rev;
    assert!(
        reopened
            .shape(&id)?
            .geometry
            .as_ref()
            .unwrap()
            .fill_pattern
            .is_none()
    );
    reopened.undo(converted, false)?;
    assert_eq!(
        reopened.shape(&id)?.geometry.as_ref().unwrap().fill_style(),
        FillStyle::Pattern(rendered)
    );
    Ok(())
}

#[test]
fn new_shape_keeps_a_pattern_through_draft_recovery_and_save() -> Result<()> {
    use crate::document::{FillStyle, GeometryKind, PatternFill};
    let dir = tempfile::tempdir()?;
    let path = dir.path().join("new-pattern.pptx");
    let checkpoint = dir.path().join("new-pattern.json");
    let mut draft = Draft::create(&path)?;
    draft.save()?;
    let bytes = fs::read(&path)?;
    let mut pattern = PatternFill::default();
    pattern.preset = "pct50".into();
    pattern.foreground.color = Some("#224466".into());
    pattern.background.color = Some("#DDBB77".into());
    let expected = FillStyle::Pattern(pattern);
    let geometry = crate::draft::InsertGeometry {
        fill: Some(expected.clone()),
        ..GeometryKind::Ellipse.into()
    };
    let id = draft.insert_shape(0, 0, None, geometry, "Agent")?;
    draft.checkpoint(&checkpoint)?;
    assert_eq!(fs::read(&path)?, bytes);
    let fill = |draft: &Draft| -> Result<FillStyle> {
        Ok(draft.shape(&id)?.geometry.as_ref().unwrap().fill_style())
    };
    let mut recovered = Draft::open(&path)?;
    recovered.recover(&checkpoint)?;
    assert_eq!(fill(&recovered)?, expected);
    recovered.save()?;
    assert_eq!(fill(&Draft::open(&path)?)?, expected);
    Ok(())
}

fn exercise_paint() -> Result<()> {
    use crate::document::{Field, GeometryKind, LineCap, LineDash};
    let dir = tempfile::tempdir()?;
    let path = dir.path().join("paint.pptx");
    let mut draft = Draft::create(&path)?;
    draft.save()?;
    let source = fs::read(&path)?;
    let id = draft.insert_shape(0, 0, None, GeometryKind::Diamond.into(), "用户")?;
    let style = draft.shape(&id)?.geometry.clone().unwrap();
    let version = draft.shape(&id)?.fill_version;
    let field = |property, revision, value| Change {
        property,
        ..edit(&id, revision, value)
    };
    let fill = field(
        Field::Fill,
        version,
        r#"{"color":"81b726","opacity":0.613}"#,
    );
    let wrong = field(Field::Stroke, version, r#"{"width":-1}"#);
    assert!(draft.set("Agent", &[fill.clone(), wrong]).is_err());
    assert_eq!(draft.shape(&id)?.geometry.as_ref().unwrap(), &style);
    draft.set("Agent", &[fill.clone()])?;
    let fill_revision = draft.rev;
    assert!(draft.set("用户", &[fill]).is_err());
    draft.set(
        "用户",
        &[field(
            Field::Stroke,
            version,
            r#"{"color":"5F346B","opacity":0.47,"width":5,"dash":"dashDot","cap":"round"}"#,
        )],
    )?;
    let updated = draft.shape(&id)?.geometry.clone().unwrap();
    assert_eq!(updated.fill.as_deref(), Some("#81B726"));
    assert_eq!(updated.line.as_deref(), Some("#5F346B"));
    assert_eq!(updated.line_dash, LineDash::DashDot);
    assert_eq!(updated.line_cap, LineCap::Round);
    assert!((updated.fill_opacity - 0.613).abs() < 1. / 65536.);
    assert!((updated.line_opacity - 0.47).abs() < 1. / 65536.);
    draft.insert_slide(0, 1, false, 0, "用户")?;
    let copied = draft.deck.slides[1].shapes.last().unwrap().id.clone();
    let snapshot = dir.path().join("paint.json");
    draft.checkpoint(&snapshot)?;
    assert_eq!(fs::read(&path)?, source);
    let mut recovered = Draft::open(&path)?;
    recovered.recover(&snapshot)?;
    recovered.save()?;
    recovered.checkpoint(&snapshot)?;
    let mut reopened = Draft::open(&path)?;
    assert_eq!(reopened.shape(&id)?.geometry.as_ref().unwrap(), &updated);
    assert_eq!(
        reopened.shape(&copied)?.geometry.as_ref().unwrap(),
        &updated
    );
    reopened.recover(&snapshot)?;
    reopened.undo(fill_revision, false)?;
    assert_eq!(
        reopened.shape(&id)?.geometry.as_ref().unwrap().fill_style(),
        style.fill_style()
    );
    assert_eq!(
        reopened
            .shape(&id)?
            .geometry
            .as_ref()
            .unwrap()
            .stroke_style(),
        updated.stroke_style()
    );
    reopened.save()?;
    let saved = Draft::open(&path)?;
    assert_eq!(
        saved.shape(&id)?.geometry.as_ref().unwrap().fill_style(),
        style.fill_style()
    );
    assert_eq!(saved.shape(&copied)?.geometry.as_ref().unwrap(), &updated);
    Ok(())
}

#[test]
fn pptx_attachment_transactions_preserve_native_links() -> Result<()> {
    exercise_attachments()
}

fn exercise_attachments() -> Result<()> {
    use crate::document::{Connection, Field, GeometryKind, object_number};
    let dir = tempfile::tempdir()?;
    let path = dir.path().join("linked.pptx");
    let mut draft = Draft::create(&path)?;
    draft.save()?;
    let source = fs::read(&path)?;
    let original = draft.insert_shape(0, 0, None, GeometryKind::Rect.into(), "用户")?;
    let insertion = draft.rev;
    let line = draft.insert_shape(0, 0, None, GeometryKind::Curve3.into(), "用户")?;
    let link = Some(Connection {
        target: object_number(&original).unwrap(),
        site: 3,
    });
    let binding = |draft: &Draft, ends| -> Result<Change> {
        Ok(Change {
            property: Field::Connections,
            ..edit(
                &line,
                draft.shape(&line)?.connections_version,
                &serde_json::json!(ends).to_string(),
            )
        })
    };
    let target = draft.shape(&original)?;
    let x = target.x;
    let geometry_version = target.geometry_versions[0];
    let bind = binding(&draft, [link, None])?;
    draft.set("Agent", &[bind.clone()])?;
    assert!(draft.undo(insertion, false).is_err());

    assert!(draft.set("Agent", &[bind]).is_err());
    let anchor = draft.shape(&line)?.endpoints.unwrap();
    assert!((anchor[0] - (x + draft.shape(&original)?.w)).abs() < 0.18);
    let target = draft.shape(&original)?;
    let expected_after_turn = [
        target.x + target.w / 2.,
        target.y + (target.h + target.w) / 2.,
    ];
    draft.set(
        "用户",
        &[Change {
            property: Field::Rotation,
            ..edit(&original, target.rotation_version, "90")
        }],
    )?;
    let turned = draft.rev;
    let turned_points = draft.shape(&line)?.endpoints.unwrap();
    assert!(
        turned_points[..2]
            .iter()
            .zip(expected_after_turn)
            .all(|(actual, expected)| (actual - expected).abs() < 0.18)
    );
    let target = draft.shape(&original)?;
    draft.set(
        "用户",
        &[Change {
            property: Field::Width,
            ..edit(
                &original,
                target.geometry_versions[2],
                &(target.w + 24.).to_string(),
            )
        }],
    )?;
    let widened = draft.rev;
    assert!(
        draft.shape(&line)?.endpoints.unwrap()[..2]
            .iter()
            .zip(turned_points)
            .all(|(actual, previous)| (actual - previous - 12.).abs() < 0.18)
    );
    draft.undo(widened, false)?;
    draft.undo(turned, false)?;
    assert_eq!(draft.shape(&line)?.endpoints, Some(anchor));
    let position = Change {
        property: Field::X,
        ..edit(&original, geometry_version, &(x + 72.).to_string())
    };
    draft.set("用户", &[position])?;
    let moved = draft.rev;
    let points = draft.shape(&line)?.endpoints.unwrap();
    assert!((points[0] - anchor[0] - 72.).abs() < 0.18);
    assert!((points[2] - anchor[2]).abs() < 0.18);
    draft.undo(moved, false)?;
    assert_eq!(draft.shape(&line)?.endpoints, Some(anchor));
    draft.undo(moved, true)?;
    assert_eq!(draft.shape(&line)?.endpoints, Some(points));
    let invalid = Some(Connection {
        target: object_number(&original).unwrap(),
        site: 99,
    });
    assert!(
        draft
            .set("尝试", &[binding(&draft, [invalid, None])?])
            .is_err()
    );
    assert_eq!(draft.shape(&line)?.connections, [link, None]);
    draft.set("用户", &[binding(&draft, [None, None])?])?;
    let detached = draft.rev;
    draft.remove_object(&original, draft.rev, "用户")?;
    assert!(draft.undo(detached, false).is_err());
    let snapshot = dir.path().join("draft.json");
    draft.checkpoint(&snapshot)?;
    assert_eq!(fs::read(&path)?, source);
    let mut recovered = Draft::open(&path)?;
    recovered.recover(&snapshot)?;
    recovered.save()?;
    let mut reopened = Draft::open(&path)?;
    assert!(reopened.shape(&original).is_err());
    assert_eq!(reopened.shape(&line)?.connections, [None, None]);
    recovered.checkpoint(&snapshot)?;
    reopened.recover(&snapshot)?;
    reopened.undo(draft.rev, false)?;
    reopened.undo(detached, false)?;
    reopened.save()?;
    assert_eq!(Draft::open(&path)?.shape(&line)?.connections, [link, None]);
    Ok(())
}

#[test]
fn pptx_paragraph_tabs_inherit_and_survive_text_edit() -> Result<()> {
    use document::{ParagraphTab, TabAlignment};

    let dir = fixture_with(
        r#"<p:sp xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main">
      <p:nvSpPr><p:cNvPr id="7" name="制表位"/><p:cNvSpPr txBox="1"/><p:nvPr/></p:nvSpPr>
      <p:spPr><a:xfrm><a:off x="0" y="0"/><a:ext cx="6400000" cy="680000"/></a:xfrm></p:spPr>
      <p:txBody><a:bodyPr/><a:lstStyle><a:lvl1pPr defTabSz="635000"><a:tabLst><a:tab pos="812800" algn="r"/></a:tabLst></a:lvl1pPr></a:lstStyle>
        <a:p><a:pPr defTabSz="800100"><a:tabLst><a:tab pos="1041400" algn="l"/><a:tab pos="2514600" algn="ctr"/><a:tab pos="4191000" algn="r"/><a:tab pos="5867400" algn="dec"/></a:tabLst></a:pPr><a:r><a:t>A&#9;Left&#9;Center&#9;Right&#9;12.34</a:t></a:r></a:p>
        <a:p><a:pPr><a:tabLst/></a:pPr><a:r><a:t>Inherit&#9;spacing</a:t></a:r></a:p>
        <a:p><a:r><a:t>Inherit&#9;both</a:t></a:r></a:p>
      </p:txBody></p:sp>"#,
    )?;
    let path = dir.path().join("demo.pptx");
    let id = "ppt/slides/x.xml#7";
    let original = fs::read(&path)?;
    let mut draft = Draft::open(&path)?;
    let assert_tabs = |draft: &Draft, prefix| -> Result<()> {
        let shape = draft.shape(id)?;
        let paragraphs = shape.flow_paragraphs();
        let text: String = paragraphs[0]
            .runs
            .iter()
            .map(|run| run.text.as_str())
            .collect();
        assert!(text.starts_with(prefix), "实际段落内容：{text:?}");
        let first = paragraphs[0].tabs.as_ref().unwrap();
        assert_eq!(first.spacing, Some(800100));
        assert_eq!(
            first.stops,
            [
                ParagraphTab(1041400, TabAlignment::Left),
                ParagraphTab(2514600, TabAlignment::Center),
                ParagraphTab(4191000, TabAlignment::Right),
                ParagraphTab(5867400, TabAlignment::Decimal),
            ]
        );
        let second = paragraphs[1].tabs.as_ref().unwrap();
        assert_eq!(second.spacing, Some(635000));
        assert!(second.stops.is_empty());
        assert_eq!(
            paragraphs[2].tabs.as_ref().unwrap().stops,
            [ParagraphTab(812800, TabAlignment::Right)]
        );
        Ok(())
    };
    assert_tabs(&draft, "A\t")?;
    draft.replace_text_flow(id, 0..2, draft.shape(id)?.version, "AB\t", "用户")?;
    assert_tabs(&draft, "AB\t")?;
    let snapshot = dir.path().join("draft.json");
    draft.checkpoint(&snapshot)?;
    assert_eq!(fs::read(&path)?, original);
    let mut recovered = Draft::open(&path)?;
    recovered.recover(&snapshot)?;
    recovered.save()?;
    assert_tabs(&Draft::open(&path)?, "AB\t")?;
    Ok(())
}

#[test]
fn pptx_plain_line_ports_follow_chains_and_keep_native_site_indices() -> Result<()> {
    use document::{Connection, Field};

    let line = |id, preset, bounds: [u32; 4], binding: Option<(u32, u32)>| {
        let [x, y, w, h] = bounds.map(|value| value * 9525);
        let end = binding.map_or_else(String::new, |(target, site)| {
            format!(r#"<a:stCxn id="{target}" idx="{site}"/>"#)
        });
        format!(
            r#"<p:cxnSp xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main"><p:nvCxnSpPr><p:cNvPr id="{id}" name="连线 {id}"/><p:cNvCxnSpPr>{end}</p:cNvCxnSpPr><p:nvPr/></p:nvCxnSpPr><p:spPr><a:xfrm><a:off x="{x}" y="{y}"/><a:ext cx="{w}" cy="{h}"/></a:xfrm><a:prstGeom prst="{preset}"><a:avLst/></a:prstGeom><a:ln><a:solidFill><a:srgbClr val="4F6699"/></a:solidFill></a:ln></p:spPr></p:cxnSp>"#
        )
    };
    let dir = fixture_with(&format!(
        "{}{}{}{}{}",
        line(9, "curvedConnector5", [100, 80, 250, 20], Some((8, 0))),
        line(8, "line", [100, 80, 150, 80], Some((7, 1))),
        line(7, "line", [20, 30, 80, 50], None),
        line(6, "straightConnector1", [150, 160, 250, 10], None),
        line(10, "line", [20, 30, 80, 50], None)
            .replace("p:cxnSp", "p:sp")
            .replace("p:nvCxnSpPr", "p:nvSpPr")
            .replace("p:cNvCxnSpPr", "p:cNvSpPr"),
    ))?;
    let source = dir.path().join("demo.pptx");
    let mut draft = Draft::open(&source)?;
    let id = |number| format!("ppt/slides/x.xml#{number}");
    let ends = |draft: &Draft, number| {
        Ok::<_, anyhow::Error>(draft.shape(&id(number))?.endpoints.unwrap())
    };
    let bind = |draft: &Draft, number, target, site| {
        Ok::<_, anyhow::Error>(Change {
            property: Field::Connections,
            ..edit(
                &id(number),
                draft.shape(&id(number))?.connections_version,
                &json!([{"target":target,"site":site},null]).to_string(),
            )
        })
    };
    assert_eq!(draft.shape(&id(7))?.ports.len(), 2);
    assert!(draft.deck.warnings.is_empty());
    assert!(draft.shape(&id(6))?.ports.is_empty());
    let original = fs::read(&source)?;
    draft.set(
        "用户",
        &[Change {
            property: Field::Endpoints,
            ..edit(
                &id(7),
                draft.shape(&id(7))?.endpoints_version,
                "[20,30,140,110]",
            )
        }],
    )?;
    let moved = draft.rev;
    assert_eq!(ends(&draft, 8)?, [140., 110., 250., 160.]);
    assert_eq!(ends(&draft, 9)?, [140., 110., 350., 100.]);
    draft.set("用户", &[bind(&draft, 7, 8, 1)?])?;
    assert_eq!(
        draft.shape(&id(7))?.connections[0],
        Some(Connection { target: 8, site: 1 })
    );
    let reciprocal = draft.rev;
    draft.undo(reciprocal, false)?;
    assert!(draft.set("用户", &[bind(&draft, 9, 6, 0)?]).is_err());
    draft.undo(moved, false)?;
    assert_eq!(ends(&draft, 9)?, [100., 80., 350., 100.]);
    draft.undo(moved, true)?;
    draft.set(
        "用户",
        &[Change {
            property: Field::Endpoints,
            ..edit(&id(10), draft.shape(&id(10))?.endpoints_version, "[20,30,140,110]")
        }],
    )?;
    let group = draft.group_objects(0, draft.rev, &[6, 7], None, "用户")?;
    let x = draft.deck.slides[0]
        .grouping
        .groups
        .iter()
        .find(|item| item.id == group)
        .unwrap()
        .transform
        .unwrap()
        .bounds[0] as f64
        / document::EMU_PER_PIXEL;
    draft.transform_group(
        0,
        draft.rev,
        group,
        draft::GroupGeometry {
            x: Some(x + 20.),
            ..Default::default()
        },
        "用户",
    )?;
    assert_eq!(ends(&draft, 8)?, [160., 110., 250., 160.]);
    assert_eq!(ends(&draft, 9)?, [160., 110., 350., 100.]);
    let snapshot = dir.path().join("draft.json");
    draft.checkpoint(&snapshot)?;
    assert_eq!(fs::read(&source)?, original);
    let mut recovered = Draft::open(&source)?;
    recovered.recover(&snapshot)?;
    recovered.save()?;
    let reopened = Draft::open(&source)?;
    assert_eq!(ends(&reopened, 10)?, [20., 30., 140., 110.]);
    assert_eq!(ends(&reopened, 9)?, [160., 110., 350., 100.]);
    assert_eq!(
        reopened.shape(&id(8))?.connections[0],
        Some(Connection { target: 7, site: 1 })
    );
    Ok(())
}

#[test]
fn pptx_connector_route_undo_and_copy_preserve_adjustments() -> Result<()> {
    exercise_connector_route()
}

fn exercise_connector_route() -> Result<()> {
    use crate::document::{Field, GeometryKind};
    let dir = tempfile::tempdir()?;
    let file = dir.path().join("curve.pptx");
    let mut draft = Draft::create(&file)?;
    draft.save()?;
    let snapshot = dir.path().join("route.json");
    let original = fs::read(&file)?;
    let id = draft.insert_shape(0, 0, None, GeometryKind::Curve5.into(), "用户")?;
    let initial = draft.shape(&id)?.endpoints.unwrap();
    let version = draft.shape(&id)?.route_version;
    let change = |property, value| Change {
        property,
        ..edit(&id, version, value)
    };
    let endpoints = change(Field::Endpoints, "[100,60,310,170]");
    assert!(
        draft
            .set(
                "Agent",
                &[endpoints.clone(), change(Field::Route, "[0.3,0.6]")]
            )
            .is_err()
    );
    assert_eq!(draft.shape(&id)?.endpoints, Some(initial));
    assert_eq!(draft.shape(&id)?.route_version, version);
    draft.set(
        "Agent",
        &[endpoints, change(Field::Route, "[-0.1,0.6,1.2]")],
    )?;
    let modified = draft.rev;
    assert!(
        draft
            .set("Agent", &[change(Field::Route, "[0.3,0.6,0.9]")])
            .is_err()
    );
    draft.set("用户", &[change(Field::TailEnd, "triangle")])?;
    draft.insert_slide(0, 1, false, 0, "用户")?;
    let copied = draft.deck.slides[1].shapes.last().unwrap().id.clone();
    draft.checkpoint(&snapshot)?;
    assert_eq!(fs::read(&file)?, original);

    let mut recovered = Draft::open(&file)?;
    recovered.recover(&snapshot)?;
    recovered.save()?;
    recovered.checkpoint(&snapshot)?;
    let mut reopened = Draft::open(&file)?;
    let target = Field::Route.value(reopened.shape(&id)?).0;
    assert_eq!(target, "[-0.1,0.6,1.2]");
    assert_eq!(Field::Route.value(reopened.shape(&copied)?).0, target);
    reopened.recover(&snapshot)?;
    reopened.undo(modified, false)?;
    assert_eq!(Field::Route.value(reopened.shape(&id)?).0, "[0.5,0.5,0.5]");
    assert_eq!(reopened.shape(&id)?.endpoints, Some(initial));
    assert_eq!(Field::Route.value(reopened.shape(&copied)?).0, target);
    reopened.save()?;
    Ok(())
}

fn exercise_native_geometry() -> Result<()> {
    use crate::document::{Field, Geometry, GeometryKind};
    let dir = tempfile::tempdir()?;
    let saved = dir.path().join("shape.pptx");
    let snapshot = dir.path().join("draft.json");
    let mut draft = Draft::create(&saved)?;
    draft.save()?;
    let initial = fs::read(&saved)?;
    let id = draft.insert_shape(0, 0, None, GeometryKind::Diamond.into(), "用户")?;
    assert_eq!(
        query::query(&draft, "slide[1] > shape[geometry=diamond]")?["matches"][0]["id"],
        id
    );
    let at = draft.rev;
    draft.set(
        "Agent",
        &[
            Change {
                property: Field::X,
                ..edit(&id, at, "114")
            },
            edit(&id, at, "菱形正文"),
        ],
    )?;
    let move_revision = draft.rev;
    assert!(draft.undo(at, false).is_err());
    draft.insert_slide(0, 1, false, 0, "用户")?;
    let copied = draft.deck.slides[1].shapes.last().unwrap().id.clone();
    assert_ne!(copied, id);
    assert_eq!(fs::read(&saved)?, initial);
    draft.checkpoint(&snapshot)?;
    let mut opened = Draft::open(&saved)?;
    opened.recover(&snapshot)?;
    opened.save()?;
    opened.checkpoint(&snapshot)?;
    let mut native = Draft::open(&saved)?;
    for target in [&id, &copied] {
        let shape = native.shape(target)?;
        assert_eq!(shape.geometry, Some(Geometry::new(GeometryKind::Diamond)));
        assert_eq!(shape.x, 114.);
        assert_eq!(shape.text, "菱形正文");
    }
    native.recover(&snapshot)?;
    native.undo(move_revision, false)?;
    native.undo(at, false)?;
    native.save()?;
    let reopened = Draft::open(&saved)?;
    assert!(reopened.shape(&id).is_err());
    assert_eq!(reopened.shape(&copied)?.x, 114.);
    assert_eq!(reopened.shape(&copied)?.text, "菱形正文");
    Ok(())
}

#[test]
fn ordinary_pptx_textbox_creates_native_paragraphs() -> Result<()> {
    exercise_plain_textbox_flow()
}

#[test]
fn multiline_pptx_keeps_color_from_the_text_list_style() -> Result<()> {
    let temp = fixture_with(
        r#"<sp xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main"><cNvPr id="7"/><off x="0" y="0"/><ext cx="100" cy="100"/><p:txBody>
      <a:lstStyle><a:lvl1pPr><a:defRPr sz="2400"><a:solidFill><a:srgbClr val="202124"/></a:solidFill></a:defRPr></a:lvl1pPr></a:lstStyle>
      <a:p><a:r><a:t>初稿</a:t></a:r></a:p></p:txBody></sp>"#,
    )?;
    let file = temp.path().join("demo.pptx");
    let id = "ppt/slides/x.xml#7";
    let mut draft = Draft::open(&file)?;
    draft.set(
        "Agent",
        &[
            Change {
                property: document::Field::Color,
                ..edit(id, 0, "#225588")
            },
            edit(id, 0, "定稿\n第二段"),
        ],
    )?;
    draft.save()?;
    let saved = Draft::open(&file)?;
    assert!(
        saved
            .shape(id)?
            .paragraphs
            .iter()
            .all(|p| p.runs[0].color.as_deref() == Some("#225588"))
    );
    Ok(())
}

fn exercise_plain_textbox_flow() -> Result<()> {
    use crate::document::Field;
    let dir = tempfile::tempdir()?;
    let file = dir.path().join("flow.pptx");
    let snapshot = dir.path().join("draft.json");
    let mut draft = Draft::create(&file)?;
    draft.save()?;
    let original = fs::read(&file)?;
    let id = draft.insert_text_box(0, 0, None, String::new(), "用户")?;
    let version = draft.shape(&id)?.version;
    let color = Change {
        property: Field::Color,
        ..edit(&id, version, "#316499")
    };
    let text = edit(&id, version, "已核对😀\r\n\r\n交付");
    let bad_geometry = Change {
        property: Field::Width,
        ..edit(&id, version, "-1")
    };
    assert!(
        draft
            .set("Agent", &[color.clone(), text.clone(), bad_geometry])
            .is_err()
    );
    assert_eq!(draft.shape(&id)?.text, "");
    draft.set("Agent", &[color, text.clone()])?;
    assert!(draft.set("Agent", &[text]).is_err());
    let flow_revision = draft.rev;
    assert_eq!(draft.shape(&id)?.paragraphs.len(), 3);
    draft.undo(flow_revision, false)?;
    assert!(draft.shape(&id)?.paragraphs.is_empty());
    assert_eq!(draft.shape(&id)?.text, "");
    assert_eq!(draft.shape(&id)?.color, "#202124");
    draft.undo(flow_revision, true)?;
    draft.insert_slide(0, 1, false, 0, "用户")?;
    assert_eq!(fs::read(&file)?, original);
    draft.save()?;
    draft.checkpoint(&snapshot)?;
    let mut reopened = Draft::open(&file)?;
    assert_eq!(reopened.shape(&id)?.text, "已核对😀\n\n交付");
    let ps = &reopened.shape(&id)?.paragraphs;
    assert_eq!(ps.len(), 3);
    assert_eq!(ps[2].runs[0].color.as_deref(), Some("#316499"));
    assert_eq!(ps[2].runs[0].size, Some(32.));
    assert_eq!(
        reopened.deck.slides[1].shapes.last().unwrap().text,
        "已核对😀\n\n交付"
    );
    reopened.recover(&snapshot)?;
    reopened.undo(flow_revision, false)?;
    assert!(reopened.shape(&id)?.paragraphs.is_empty());
    reopened.save()?;
    let mut plain = Draft::open(&file)?;
    let version = plain.shape(&id)?.version;
    plain.replace_text_flow(&id, 0..0, version, "重新打开\n仍可编辑", "用户")?;
    plain.save()?;
    assert_eq!(Draft::open(&file)?.shape(&id)?.text, "重新打开\n仍可编辑");
    Ok(())
}

#[test]
fn advanced_run_typography_roundtrips_and_restores_legacy_drafts() -> Result<()> {
    let temp = fixture_with(
        r#"<sp xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main"><cNvPr id="7"/><off x="0" y="0"/><ext cx="100" cy="100"/><p:txBody>
      <a:p><a:r><a:rPr u="dash" strike="sngStrike" spc="75" baseline="-25000" kern="1200"/><a:t>甲乙</a:t></a:r><a:r><a:t>正文</a:t></a:r></a:p>
      </p:txBody></sp>"#,
    )?;
    let file = temp.path().join("demo.pptx");
    let checkpoint = temp.path().join("draft.json");
    let original = fs::read(&file)?;
    let id = "ppt/slides/x.xml#7";
    let mut d = Draft::open(&file)?;
    d.replace_text_flow(id, 1..1, 0, "中", "用户")?;
    d.checkpoint(&checkpoint)?;
    let mut old: Value = serde_json::from_slice(&fs::read(&checkpoint)?)?;
    let strip = |value: &mut Value| -> Result<()> {
        let mut flow: Value = serde_json::from_str(value.as_str().context("缺少文字结构")?)?;
        for paragraph in flow["paragraphs"].as_array_mut().unwrap() {
            for run in paragraph["runs"].as_array_mut().unwrap() {
                let run = run.as_object_mut().unwrap();
                for key in ["underline_style", "strike", "spacing", "baseline", "kern"] {
                    run.remove(key);
                }
            }
        }
        *value = json!(flow.to_string());
        Ok(())
    };
    for change in old["changes"].as_array_mut().unwrap() {
        if change["property"] == "textFlow" {
            strip(&mut change["text"])?;
        }
    }
    for edit in old["history"][0]["values"].as_array_mut().unwrap() {
        if edit[1] == "textFlow" {
            strip(&mut edit[2])?;
            strip(&mut edit[3])?;
        }
    }
    fs::write(&checkpoint, old.to_string())?;
    let mut d = Draft::open(&file)?;
    d.recover(&checkpoint)?;
    let runs = &d.shape(id)?.paragraphs[0].runs;
    assert_eq!(runs[1].text, "中");
    assert_eq!(runs[1].baseline, Some(-25.));
    assert_eq!(runs[1].underline_style.as_deref(), Some("dash"));
    assert_eq!(runs[1].spacing, Some(0.75));
    assert_eq!(runs[1].kern, Some(1200));
    d.undo(1, false)?;
    d.undo(1, true)?;
    let version = d.shape(id)?.paragraphs[0].runs[0].version;
    dispatch(
        &mut d,
        json!({
            "op":"setRun", "object":id, "target":[0,0], "version":version,
            "style":{"underline_style":"wavy","strike":"double","spacing":-0.75,"baseline":30.,"kern":0}
        }),
        false,
    )?;
    assert_eq!(fs::read(&file)?, original);
    d.save()?;
    let native = Draft::open(&file)?;
    let runs = &native.shape(id)?.paragraphs[0].runs;
    assert_eq!(runs[0].underline_style.as_deref(), Some("wavy"));
    assert_eq!(runs[0].strike.as_deref(), Some("dblStrike"));
    assert_eq!(runs[0].spacing, Some(-0.75));
    assert_eq!(runs[0].baseline, Some(30.));
    assert_eq!(runs[0].kern, Some(0));
    assert_eq!(runs[1].baseline, Some(-25.));
    assert_eq!(runs[1].underline_style.as_deref(), Some("dash"));
    Ok(())
}

#[test]
fn whole_word_replace_keeps_punctuation_and_unicode_neighbors() -> Result<()> {
    let temp = tempfile::tempdir()?;
    let mut draft = Draft::create(&temp.path().join("全字.pptx"))?;
    let text = "C++ C++17 中C++ C++中 (.NET) x.NET .NET6 C++";
    let id = draft.insert_text_box(0, 0, None, text.into(), "用户")?;
    let query = json!({"find":"C++","caseSensitive":true,"wholeWord":true,"notes":false});
    let result = dispatch(&mut draft, json!({"op":"findText","query":query}), true)?;
    assert_eq!(result["hits"].as_array().unwrap().len(), 2);
    let version = draft.rev;
    let all = json!({"op":"replaceText","version":version,"query":query,"all":true,"replace":"Rust"});
    assert_eq!(dispatch(&mut draft, all, true)?["matches"], 2);
    assert_eq!(draft.shape(&id)?.text, "Rust C++17 中C++ C++中 (.NET) x.NET .NET6 Rust");
    let args = ["--find", ".NET", "--replace", "CLI", "--whole-word"].map(String::from);
    let edit = parse_find_edit(&args)?.unwrap();
    let op = json!({"op":"findEdit","path":"/","version":draft.rev,"edit":edit});
    assert_eq!(dispatch(&mut draft, op, false)?["matches"], 1);
    assert_eq!(draft.shape(&id)?.text, "Rust C++17 中C++ C++中 (CLI) x.NET .NET6 Rust");
    Ok(())
}

#[test]
fn editor_find_counts_utf16_spans_and_rejects_stale_replacements() -> Result<()> {
    let temp = tempfile::tempdir()?;
    let path = temp.path().join("编辑器查找.pptx");
    let mut draft = Draft::create(&path)?;
    let shape = draft.insert_text_box(0, 0, None, "📖 Item item Items".into(), "用户")?;
    let slide = draft.deck.slides[0].id.clone();
    draft.set_notes("用户", &slide, 0, "Item")?;
    let query = json!({"find":"Item","caseSensitive":false,"wholeWord":true,"notes":false});
    let find = |draft: &mut Draft, query: &Value| {
        dispatch(draft, json!({"op":"findText", "query":query}), true)
    };
    let version = draft.rev;
    let results = find(&mut draft, &query)?;
    assert_eq!(results["hits"].as_array().unwrap().len(), 2);
    assert_eq!(results["hits"][0]["start"], 3);
    assert_eq!(results["hits"][0]["end"], 7);
    assert_eq!(draft.rev, version);
    let replace = json!({
        "op":"replaceText","version":version,"query":query,
        "target":results["hits"][1],"replace":"$1"
    });
    let mut wrong = replace.clone();
    wrong["target"]["start"] = json!(1);
    assert!(dispatch(&mut draft, wrong, true).is_err());
    assert_eq!(dispatch(&mut draft, replace.clone(), true)?["matches"], 1);
    assert_eq!(draft.shape(&shape)?.text, "📖 Item $1 Items");
    assert!(dispatch(&mut draft, replace, true).is_err());
    let mut notes_query = query.clone();
    notes_query["notes"] = json!(true);
    notes_query["caseSensitive"] = json!(true);
    let results = find(&mut draft, &notes_query)?;
    assert_eq!(results["hits"].as_array().unwrap().len(), 2);
    assert_eq!(results["hits"][1]["notes"], true);
    let all = json!({
        "op":"replaceText","version":draft.rev,"query":notes_query,
        "all":true,"replace":"新"
    });
    assert_eq!(dispatch(&mut draft, all, true)?["matches"], 2);
    assert_eq!(draft.shape(&shape)?.text, "📖 新 $1 Items");
    assert_eq!(draft.deck.slides[0].notes.text, "新");
    draft.undo(draft.rev, false)?;
    assert_eq!(draft.shape(&shape)?.text, "📖 Item $1 Items");
    assert_eq!(draft.deck.slides[0].notes.text, "Item");
    Ok(())
}

#[test]
fn find_edit_is_atomic_for_text_objects_tables_and_notes() -> Result<()> {
    let temp = tempfile::tempdir()?;
    let path = temp.path().join("查找替换.pptx");
    let snapshot = temp.path().join("草稿.json");
    let mut draft = Draft::create(&path)?;
    let shape = draft.insert_text_box(0, 0, None, "Item 12".into(), "用户")?;
    let table = draft.insert_table(
        0,
        0,
        None,
        pptx::TableSpec {
            data: vec![vec!["Item 34 & Item 56".into(), "其他".into()]],
            rows: Some(1),
            cols: Some(2),
            ..Default::default()
        },
        "用户",
    )?;
    let slide = draft.deck.slides[0].id.clone();
    draft.set_notes("用户", &slide, 0, "Item 78")?;
    draft.save()?;
    let original = fs::read(&path)?;
    let mut draft = Draft::open(&path)?;
    let cell = format!("{table}/cell[1,1]");
    let operation = |edit: FindEdit| json!({"op":"findEdit", "path":"/", "version":0, "edit":edit});
    let replace = |find: &str, regex, text: &str| FindEdit {
        find: find.into(),
        regex,
        whole_word: false,
        replace: Some(text.into()),
        style: Default::default(),
    };
    let mut invalid = operation(replace("Item", false, "标签"));
    invalid["edit"]["style"]["highlight"] = json!("rgb(300,0,0)");
    assert!(dispatch(&mut draft, invalid, false).is_err());
    assert!(dispatch(&mut draft, operation(replace("(", true, "Invalid")), false).is_err());
    assert_eq!(draft.rev, 0);
    assert_eq!(
        dispatch(&mut draft, operation(replace("^", true, ">")), false)?["matches"],
        0
    );
    assert_eq!(
        dispatch(&mut draft, operation(replace("item", false, ">")), false)?["matches"],
        0
    );
    assert_eq!(
        dispatch(&mut draft, operation(replace("Item", false, "Item")), false)?["matches"],
        4
    );
    assert_eq!(draft.rev, 0);
    let op = operation(replace(r"Item (\d+)", true, "${1}号"));
    let result = dispatch(&mut draft, op.clone(), false)?;
    assert_eq!(result["matches"], 4);
    let batch = draft.rev;
    assert_eq!(draft.history.len(), 1);
    assert_eq!(draft.shape(&shape)?.text, "12号");
    assert_eq!(draft.shape(&cell)?.text, "34号 & 56号");
    assert_eq!(draft.deck.slides[0].notes.text, "78号");
    assert!(dispatch(&mut draft, op, false).is_err());
    draft.checkpoint(&snapshot)?;
    assert_eq!(fs::read(&path)?, original);
    let mut draft = Draft::open(&path)?;
    draft.recover(&snapshot)?;
    draft.undo(batch, false)?;
    assert_eq!(draft.shape(&shape)?.text, "Item 12");
    assert_eq!(draft.shape(&cell)?.text, "Item 34 & Item 56");
    assert_eq!(draft.deck.slides[0].notes.text, "Item 78");
    draft.undo(batch, true)?;
    draft.save()?;
    let reopened = Draft::open(&path)?;
    assert_eq!(reopened.shape(&shape)?.text, "12号");
    assert_eq!(reopened.shape(&cell)?.text, "34号 & 56号");
    assert_eq!(reopened.deck.slides[0].notes.text, "78号");
    Ok(())
}

#[test]
fn find_edit_combines_replacement_and_style_without_restyling_unmatched_text() -> Result<()> {
    let temp = fixture_with(
        r#"<sp xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main"><cNvPr id="7"/><off x="0" y="0"/><ext cx="100" cy="100"/><p:txBody>
        <a:p><a:r><a:rPr sz="2800" b="1"/><a:t>甲Item</a:t></a:r><a:r><a:rPr sz="1400" i="1"/><a:t> 12尾</a:t></a:r></a:p>
        </p:txBody></sp>"#,
    )?;
    let path = temp.path().join("demo.pptx");
    let id = "ppt/slides/x.xml#7";
    let mut draft = Draft::open(&path)?;
    let result = dispatch(
        &mut draft,
        json!({
            "op":"findEdit", "path":"/slide[1]/shape[@id=7]/paragraph[1]", "version":0,
            "edit":{"find":"Item (\\d+)","regex":true,"replace":"${1}前\n${1}后","style":{"color":"red"}}
        }),
        false,
    )?;
    assert_eq!(result["matches"], 1);
    draft.save()?;
    let reopened = Draft::open(&path)?;
    let shape = reopened.shape(id)?;
    assert_eq!(shape.text, "甲12前\n12后尾");
    let fragments: Vec<_> = shape
        .paragraphs
        .iter()
        .flat_map(|p| &p.runs)
        .map(|r| (r.text.as_str(), r.bold, r.italic, r.color.as_deref()))
        .collect();
    assert_eq!(
        fragments,
        [
            ("甲", true, false, None),
            ("12前", true, false, Some("#FF0000")),
            ("12后", true, false, Some("#FF0000")),
            ("尾", false, true, None),
        ]
    );
    Ok(())
}

#[test]
fn font_mixed_script_edits_survive_save_and_reopen() -> Result<()> {
    let temp = fixture_with(
        r#"<sp xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main"><cNvPr id="7"/><off x="0" y="0"/><ext cx="100" cy="100"/><p:txBody>
        <a:p><a:r><a:rPr><a:latin typeface="Calibri"/><a:ea typeface="Old EA"/><a:cs typeface="Missing CS"/></a:rPr><a:t>你好AB</a:t></a:r></a:p>
        </p:txBody></sp>"#,
    )?;
    let path = temp.path().join("demo.pptx");
    let id = "ppt/slides/x.xml#7";
    let mut draft = Draft::open(&path)?;
    for face in ["微软雅黑", "Arial"] {
        let version = draft.shape(id)?.version;
        draft.format_range(id, None, 0..4, version, document::RunStyle {
            font: Some(face.into()), ..Default::default()
        }, "用户")?;
    }
    draft.save()?;
    let native = Draft::open(&path)?;
    let flow = native.shape(id)?.flow_paragraphs();
    let run = &flow[0].runs[0];
    assert_eq!(run.font.as_deref(), Some("Arial"));
    assert_eq!(run.script_fonts, [Some("微软雅黑".into()), Some("Missing CS".into())]);
    Ok(())
}

#[test]
fn range_styles_preserve_automatic_fields_and_manual_breaks() -> Result<()> {
    let temp = fixture_with(
        r#"<sp xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main"><cNvPr id="7"/><off x="0" y="0"/><ext cx="100" cy="100"/><p:txBody>
        <a:p><a:r><a:t>甲乙</a:t></a:r><a:br/><a:fld id="{11111111-1111-1111-1111-111111111111}" type="slidenum"><a:t>1</a:t></a:fld><a:r><a:t>末尾</a:t></a:r></a:p>
        </p:txBody></sp>"#,
    )?;
    let path = temp.path().join("demo.pptx");
    let id = "ppt/slides/x.xml#7";
    let mut draft = Draft::open(&path)?;
    let style = document::RunStyle {
        bold: Some(true),
        ..Default::default()
    };
    assert!(
        draft
            .format_range(id, Some(0), 2..4, 0, style.clone(), "用户")
            .is_err()
    );
    draft.format_range(id, Some(0), 1..5, 0, style, "用户")?;
    draft.save()?;
    let native = Draft::open(&path)?;
    let fragments: Vec<_> = native.shape(id)?.paragraphs[0]
        .runs
        .iter()
        .map(|r| (r.text.as_str(), r.bold, r.editable))
        .collect();
    assert_eq!(
        fragments,
        [
            ("甲", false, true),
            ("乙", true, true),
            ("\n", false, false),
            ("1", false, false),
            ("末", true, true),
            ("尾", false, true),
        ]
    );
    Ok(())
}

#[test]
fn selection_formatting_preserves_utf16_boundaries_and_unselected_runs() -> Result<()> {
    use document::RunStyle;
    let dir = tempfile::tempdir()?;
    let path = dir.path().join("选区样式.pptx");
    let snapshot = dir.path().join("草稿.json");
    let mut draft = Draft::create(&path)?;
    let id = draft.insert_table(
        0,
        0,
        None,
        pptx::TableSpec {
            rows: Some(1),
            cols: Some(2),
            data: vec![vec!["A😀BC\nDEF".into(), "相邻格".into()]],
            ..Default::default()
        },
        "用户",
    )?;
    draft.save()?;
    let original = fs::read(&path)?;
    let mut draft = Draft::open(&path)?;
    let cell = format!("{id}/cell[1,1]");
    let neighbor = format!("{id}/cell[1,2]");
    let style = RunStyle {
        italic: Some(true),
        color: Some("184C86".into()),
        ..Default::default()
    };
    assert!(
        draft
            .format_range(&cell, None, 2..8, 0, style.clone(), "用户")
            .is_err()
    );
    assert_eq!(draft.rev, 0);
    draft.format_range(&cell, None, 1..8, 0, style.clone(), "用户")?;
    let selected = draft.rev;
    assert!(
        draft
            .format_range(&cell, Some(0), 1..3, 0, style.clone(), "Agent")
            .is_err()
    );
    assert_eq!(draft.shape(&cell)?.text, "A😀BC\nDEF");
    draft.edit_run(
        &neighbor,
        [0, 0],
        0,
        RunStyle {
            bold: Some(true),
            ..Default::default()
        },
        None,
        "Agent",
    )?;
    draft.undo(selected, false)?;
    assert_eq!(draft.shape(&cell)?.paragraphs[0].runs.len(), 1);
    assert!(draft.shape(&neighbor)?.flow_paragraphs()[0].runs[0].bold);
    draft.undo(selected, true)?;
    draft.checkpoint(&snapshot)?;
    assert_eq!(fs::read(&path)?, original);
    let mut draft = Draft::open(&path)?;
    draft.recover(&snapshot)?;
    draft.save()?;
    let reopened = Draft::open(&path)?;
    let paragraphs = &reopened.shape(&cell)?.paragraphs;
    let fragments: Vec<_> = paragraphs
        .iter()
        .flat_map(|p| &p.runs)
        .map(|r| (r.text.as_str(), r.italic, r.color.as_deref()))
        .collect();
    assert_eq!(
        fragments,
        [
            ("A", false, Some("#26384C")),
            ("😀BC", true, Some("#184C86")),
            ("DE", true, Some("#184C86")),
            ("F", false, Some("#26384C")),
        ]
    );
    assert!(reopened.shape(&neighbor)?.flow_paragraphs()[0].runs[0].bold);
    Ok(())
}

#[test]
fn cli_table_text_returns_only_the_effective_runs_after_formatting_and_reopen() -> Result<()> {
    let dir = tempfile::tempdir()?;
    let path = dir.path().join("表格字号.pptx");
    let mut draft = Draft::create(&path)?;
    draft.insert_table(
        0,
        0,
        None,
        pptx::TableSpec {
            rows: Some(1),
            cols: Some(2),
            data: vec![vec!["abcd".into(), "abcd".into()]],
            ..Default::default()
        },
        "用户",
    )?;
    draft.save()?;
    let mut draft = Draft::open(&path)?;
    let target = "/slide[1]/table[1]/cell[1,1]";
    let neighbor = "/slide[1]/table[1]/cell[1,2]";
    let read = |draft: &mut Draft, request: Value| -> Result<Value> {
        let mut response = dispatch(draft, request, false)?;
        normalize_cli_text(&mut response);
        Ok(response)
    };
    let get = |draft: &mut Draft, path: &str| read(draft, json!({"op":"get","path":path}));
    let initial = get(&mut draft, target)?;
    let id = initial["id"].as_str().unwrap();
    let size = initial["plainFlow"]["runs"][0]["size"].clone();
    let original_neighbor = get(&mut draft, neighbor)?;
    let format = |start, end, version, size| {
        json!({
            "op":"formatRange","path":target,"object":id,"start":start,"end":end,
            "version":version,"style":{"size":size}
        })
    };

    let mut written = dispatch(&mut draft, format(1, 3, 0, 21), false)?;
    normalize_cli_text(&mut written);
    let partial = get(&mut draft, target)?;
    assert_eq!(partial, read(&mut draft, json!({"op":"get","object":id}))?);
    assert!(partial.get("plainFlow").is_none());
    assert!(partial.get("hasPlainFlow").is_none());
    let runs = &partial["paragraphs"][0]["runs"];
    assert_eq!(runs[0]["size"], size);
    assert_eq!(runs[1]["text"], "bc");
    assert_eq!(runs[1]["size"], 28.0);
    assert_eq!(runs[2]["size"], size);
    assert_eq!(
        written["deck"]["slides"][0]["tables"][0]["rows"][0][0]["paragraphs"][0]["runs"],
        *runs
    );

    let error = dispatch(&mut draft, format(0, 4, 0, 24), false)
        .unwrap_err()
        .to_string();
    assert!(error.contains(id) && error.contains("提交 0，当前 1"));
    dispatch(&mut draft, format(0, 4, 1, 24), false)?;
    draft.save()?;
    let mut reopened = Draft::open(&path)?;
    let saved = get(&mut reopened, target)?;
    let runs = saved["paragraphs"][0]["runs"]
        .as_array()
        .or_else(|| saved["plainFlow"]["runs"].as_array())
        .unwrap();
    assert!(runs.iter().all(|run| run["size"] == 32.0));
    let untouched = get(&mut reopened, neighbor)?;
    assert_eq!(untouched["id"], original_neighbor["id"]);
    assert_eq!(untouched["text"], original_neighbor["text"]);
    assert_eq!(
        untouched["plainFlow"]["runs"],
        original_neighbor["plainFlow"]["runs"]
    );
    Ok(())
}

#[test]
fn empty_cells_keep_typing_style_through_save_and_undo() -> Result<()> {
    use document::RunStyle;
    let temp = tempfile::tempdir()?;
    let path = temp.path().join("空格样式.pptx");
    let snapshot = temp.path().join("草稿.json");
    let mut draft = Draft::create(&path)?;
    let table = draft.insert_table(
        0,
        0,
        None,
        pptx::TableSpec {
            rows: Some(1),
            cols: Some(2),
            ..Default::default()
        },
        "用户",
    )?;
    draft.save()?;
    let original = fs::read(&path)?;
    let mut draft = Draft::open(&path)?;
    let empty = format!("{table}/cell[1,1]");
    let typed = format!("{table}/cell[1,2]");
    assert!(
        draft.shape(&empty)?.flow_paragraphs()[0].runs[0]
            .text
            .is_empty()
    );
    draft.edit_run(
        &empty,
        [0, 0],
        0,
        RunStyle {
            bold: Some(true),
            size: Some(28.),
            ..Default::default()
        },
        None,
        "Agent",
    )?;
    let style_edit = draft.rev;
    draft.edit_run(
        &typed,
        [0, 0],
        0,
        RunStyle {
            color: Some("264C86".into()),
            italic: Some(true),
            ..Default::default()
        },
        Some("  & 原样  "),
        "用户",
    )?;
    draft.undo(style_edit, false)?;
    assert!(!draft.shape(&empty)?.flow_paragraphs()[0].runs[0].bold);
    assert_eq!(draft.shape(&typed)?.text, "  & 原样  ");
    draft.undo(style_edit, true)?;
    assert_eq!(fs::read(&path)?, original);
    draft.save()?;
    draft.checkpoint(&snapshot)?;

    let mut archived = zip::ZipArchive::new(Cursor::new(fs::read(&path)?))?;
    let mut xml = String::new();
    archived
        .by_name(table.split_once('#').unwrap().0)?
        .read_to_string(&mut xml)?;
    let document = roxmltree::Document::parse(&xml)?;
    let blank = document
        .descendants()
        .find(|node| node.has_tag_name("tc"))
        .unwrap();
    let end = blank
        .descendants()
        .find(|node| node.has_tag_name("endParaRPr"))
        .unwrap();
    assert_eq!(end.attribute("sz"), Some("2800"));
    assert_eq!(end.attribute("b"), Some("1"));
    assert!(!blank.descendants().any(|node| node.has_tag_name("r")));
    let mut recovered = Draft::open(&path)?;
    recovered.recover(&snapshot)?;
    recovered.undo(style_edit, false)?;
    assert!(!recovered.shape(&empty)?.flow_paragraphs()[0].runs[0].bold);
    assert_eq!(recovered.shape(&typed)?.text, "  & 原样  ");
    let mut reopened = Draft::open(&path)?;
    let cell_path = "/slide[1]/table[1]/cell[1,1]/paragraph[1]/run[1]";
    dispatch(
        &mut reopened,
        json!({
            "op": "set",
            "path": cell_path,
            "changes": [{"object":"","property":"text","version":0,"text":"PowerPoint 之前的空格"}]
        }),
        false,
    )?;
    reopened.save()?;
    let reopened = Draft::open(&path)?;
    let run = get_path(&reopened, cell_path)?;
    assert_eq!(run["text"], "PowerPoint 之前的空格");
    assert_eq!(run["sizePt"], 28.);
    assert_eq!(run["bold"], true);
    Ok(())
}

#[test]
fn cell_styles_reflow_rows_and_survive_grid_undo_and_restart() -> Result<()> {
    use document::RunStyle;
    use pptx::{TableOp, TableSpec};
    let temp = tempfile::tempdir()?;
    let path = temp.path().join("单元格样式.pptx");
    let snapshot = temp.path().join("草稿.json");
    let mut draft = Draft::create(&path)?;
    let id = draft.insert_table(
        0,
        0,
        None,
        TableSpec {
            rows: Some(2),
            cols: Some(2),
            data: vec![vec!["甲".into(), "乙".into()], vec!["合并".into()]],
            ..TableSpec::default()
        },
        "用户",
    )?;
    draft.change_table(
        &id,
        draft.table(&id)?.structure_version,
        TableOp::Merge {
            row: 2,
            col: 1,
            rows: 1,
            cols: 2,
        },
        "用户",
    )?;
    draft.save()?;
    let original = fs::read(&path)?;
    let mut draft = Draft::open(&path)?;
    let title = format!("{id}/cell[1,1]");
    let neighbor = format!("{id}/cell[1,2]");
    let initial = draft.shape(&title)?.h;
    let merged_y = draft.table(&id)?.rows[1][0].y;
    draft.edit_run(
        &title,
        [0, 0],
        0,
        RunStyle {
            size: Some(72.),
            ..Default::default()
        },
        None,
        "用户",
    )?;
    let title_edit = draft.rev;
    assert!(draft.shape(&title)?.h > initial);
    assert_eq!(draft.shape(&title)?.h, draft.shape(&neighbor)?.h);
    assert!(draft.table(&id)?.rows[1][0].y > merged_y);
    draft.edit_run(
        &neighbor,
        [0, 0],
        0,
        RunStyle {
            color: Some("#184C86".into()),
            ..Default::default()
        },
        None,
        "Agent",
    )?;
    draft.undo(title_edit, false).context("独立撤销字号")?;
    assert_eq!(draft.shape(&title)?.h, initial);
    assert_eq!(draft.shape(&neighbor)?.color, "#184C86");
    draft.undo(title_edit, true).context("独立重做字号")?;
    let styled = draft.shape(&title)?.h;
    assert!(styled > initial);
    draft.change_table(
        &id,
        draft.table(&id)?.structure_version,
        TableOp::InsertRow {
            at: 1,
            size: None,
            values: vec![],
        },
        "用户",
    )?;
    let grid_edit = draft.rev;
    assert_eq!(draft.table(&id)?.rows[1][0].size, 96.);
    assert_eq!(
        draft.table(&id)?.rows[2][0].cell.as_ref().unwrap().col_span,
        2
    );
    draft.checkpoint(&snapshot)?;
    assert_eq!(fs::read(&path)?, original);
    let mut draft = Draft::open(&path)?;
    draft.recover(&snapshot)?;
    draft.undo(grid_edit, false).context("恢复插行前表格")?;
    assert_eq!(draft.shape(&title)?.h, styled);
    assert_eq!(draft.shape(&neighbor)?.color, "#184C86");
    draft
        .undo(title_edit, false)
        .context("恢复表格后撤销字号")?;
    assert_eq!(draft.shape(&title)?.h, initial);
    draft.undo(title_edit, true).context("恢复表格后重做字号")?;
    draft.save()?;
    draft.checkpoint(&snapshot)?;
    let mut reopened = Draft::open(&path)?;
    assert_eq!(reopened.shape(&title)?.size, 96.);
    assert_eq!(reopened.shape(&neighbor)?.color, "#184C86");
    assert!(
        reopened.table(&id)?.rows[1][1]
            .cell
            .as_ref()
            .unwrap()
            .covered
    );
    reopened.recover(&snapshot)?;
    assert!(!reopened.dirty());
    reopened
        .undo(title_edit, false)
        .context("保存后重启撤销字号")?;
    assert_eq!(reopened.shape(&title)?.h, initial);
    assert_eq!(reopened.shape(&neighbor)?.color, "#184C86");
    reopened.save()?;
    let persisted = Draft::open(&path)?;
    assert_eq!(persisted.shape(&title)?.h, initial);
    assert_eq!(persisted.shape(&neighbor)?.color, "#184C86");
    Ok(())
}

#[test]
fn patterned_text_outline_preserves_stroke_and_round_trips() -> Result<()> {
    let temp = fixture_with(
        r#"<sp xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main"><cNvPr id="7"/><off x="0" y="0"/><ext cx="100" cy="100"/><p:txBody>
        <a:p><a:r><a:rPr><a:ln w="50800" cap="rnd" cmpd="dbl"><a:pattFill prst="pct50"><a:fgClr><a:srgbClr val="FF0000"/></a:fgClr><a:bgClr><a:srgbClr val="0000FF"><a:alpha val="60000"/></a:srgbClr></a:bgClr></a:pattFill><a:prstDash val="dash"/><a:bevel/></a:ln></a:rPr><a:t>甲乙</a:t></a:r><a:r><a:t>相邻</a:t></a:r></a:p>
        </p:txBody></sp>"#,
    )?;
    let file = temp.path().join("demo.pptx");
    let id = "ppt/slides/x.xml#7";
    let original = fs::read(&file)?;
    let mut draft = Draft::open(&file)?;
    let mut expected = draft.shape(id)?.paragraphs[0].runs[0]
        .outline
        .clone()
        .unwrap();
    assert_eq!(expected.width, Some(50800));
    assert_eq!(expected.dash, document::LineDash::Dash);
    assert_eq!(expected.compound, document::LineCompound::Double);
    let mut pattern = expected.pattern.clone().unwrap();
    assert_eq!(pattern.background.opacity, 0.6);
    pattern.preset = "ltHorz".into();
    pattern.foreground.color = Some("#206040".into());
    draft.edit_run(
        id,
        [0, 0],
        0,
        document::RunStyle {
            outline_pattern: Some(pattern.clone()),
            ..Default::default()
        },
        None,
        "用户",
    )?;
    expected.pattern = Some(pattern);
    assert_eq!(
        draft.shape(id)?.paragraphs[0].runs[0].outline,
        Some(expected.clone())
    );
    let checkpoint = temp.path().join("draft.json");
    draft.checkpoint(&checkpoint)?;
    let mut draft = Draft::open(&file)?;
    draft.recover(&checkpoint)?;
    assert_eq!(fs::read(&file)?, original);
    draft.save()?;
    let mut reopened = Draft::open(&file)?;
    let runs = &reopened.shape(id)?.paragraphs[0].runs;
    assert_eq!(runs[0].outline, Some(expected));
    assert!(runs[1].outline.is_none());
    reopened.edit_run(
        id,
        [0, 0],
        0,
        document::RunStyle {
            outline_color: Some("#228833".into()),
            ..Default::default()
        },
        None,
        "用户",
    )?;
    reopened.save()?;
    let solid = Draft::open(&file)?;
    let outline = solid.shape(id)?.paragraphs[0].runs[0]
        .outline
        .as_ref()
        .unwrap();
    assert!(outline.pattern.is_none());
    assert_eq!(
        outline.paint.as_ref().unwrap().color.as_deref(),
        Some("#228833")
    );
    Ok(())
}

#[test]
fn text_outline_gradient_saves_and_can_be_replaced_by_solid() -> Result<()> {
    let temp = fixture_with(
        r##"<sp xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main"><cNvPr id="7"/><off x="0" y="0"/><ext cx="100" cy="100"/><p:txBody>
        <a:p><a:r><a:rPr><a:ln w="25400" cmpd="dbl"><a:solidFill><a:srgbClr val="7030A0"/></a:solidFill><a:prstDash val="dash"/></a:ln></a:rPr><a:t>甲乙</a:t></a:r><a:r><a:t>相邻</a:t></a:r></a:p>
        </p:txBody></sp>"##,
    )?;
    let file = temp.path().join("demo.pptx");
    let id = "ppt/slides/x.xml#7";
    let original = fs::read(&file)?;
    let mut draft = Draft::open(&file)?;
    let gradient: document::Gradient = serde_json::from_value(serde_json::json!({
        "angle": 35,
        "scaled": true,
        "rotateWithShape": false,
        "stops": [
            {"position": 0, "color": "gold", "opacity": 0.5},
            {"position": 1, "color": "152060", "opacity": 1}
        ],
    }))?;
    draft.edit_run(
        id,
        [0, 0],
        0,
        document::RunStyle {
            outline_gradient: Some(gradient),
            ..Default::default()
        },
        None,
        "用户",
    )?;
    assert_eq!(fs::read(&file)?, original);
    let expected = draft.shape(id)?.paragraphs[0].runs[0].outline.clone();
    let outline = expected.as_ref().unwrap();
    assert_eq!(outline.width, Some(25400));
    assert_eq!(outline.compound, document::LineCompound::Double);
    assert_eq!(outline.dash, document::LineDash::Dash);
    let stop = &outline
        .paint
        .as_ref()
        .unwrap()
        .gradient
        .as_ref()
        .unwrap()
        .stops[0];
    assert_eq!(stop.color, "#FFD700");
    assert_eq!(stop.opacity, 0.5);
    let checkpoint = temp.path().join("draft.json");
    draft.checkpoint(&checkpoint)?;
    let mut draft = Draft::open(&file)?;
    draft.recover(&checkpoint)?;
    assert_eq!(draft.shape(id)?.paragraphs[0].runs[0].outline, expected);
    let version = draft.shape(id)?.paragraphs[0].runs[0].version;
    draft.edit_run(
        id,
        [0, 0],
        version,
        document::RunStyle {
            outline_color: Some("#228833".into()),
            ..Default::default()
        },
        None,
        "Agent",
    )?;
    draft.undo(2, false)?;
    assert_eq!(draft.shape(id)?.paragraphs[0].runs[0].outline, expected);
    draft.save()?;
    let mut reopened = Draft::open(&file)?;
    assert_eq!(reopened.shape(id)?.paragraphs[0].runs[0].outline, expected);
    assert!(reopened.shape(id)?.paragraphs[0].runs[1].outline.is_none());
    reopened.edit_run(
        id,
        [0, 0],
        0,
        document::RunStyle {
            outline_color: Some("#228833".into()),
            ..Default::default()
        },
        None,
        "Agent",
    )?;
    reopened.save()?;
    let saved = Draft::open(&file)?;
    let paint = saved.shape(id)?.paragraphs[0].runs[0]
        .outline
        .as_ref()
        .unwrap()
        .paint
        .as_ref()
        .unwrap();
    assert_eq!(paint.color.as_deref(), Some("#228833"));
    assert!(paint.gradient.is_none());
    Ok(())
}

#[test]
fn text_outline_edits_keep_native_line_details_and_override_inheritance() -> Result<()> {
    let temp = fixture_with(
        r##"<sp xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main"><cNvPr id="7"/><off x="0" y="0"/><ext cx="100" cy="100"/><p:txBody>
        <a:p><a:pPr><a:defRPr><a:ln w="19050" cap="rnd"><a:solidFill><a:srgbClr val="FF0000"><a:alpha val="50000"/></a:srgbClr></a:solidFill><a:prstDash val="dot"/><a:round/></a:ln></a:defRPr></a:pPr>
        <a:r><a:t>甲乙</a:t></a:r><a:r><a:t>正文</a:t></a:r><a:r><a:t>未改</a:t></a:r></a:p>
        </p:txBody></sp>
        <sp xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main"><cNvPr id="8"/><off x="0" y="0"/><ext cx="100" cy="100"/><p:txBody>
        <a:p><a:r><a:rPr><a:ln w="9525"><a:solidFill><a:srgbClr val="7030A0"/></a:solidFill></a:ln><a:solidFill><a:srgbClr val="202124"/></a:solidFill></a:rPr><a:t>单段</a:t></a:r></a:p>
        </p:txBody></sp>"##,
    )?;
    let file = temp.path().join("demo.pptx");
    let checkpoint = temp.path().join("draft.json");
    let original = fs::read(&file)?;
    let id = "ppt/slides/x.xml#7";
    let mut d = Draft::open(&file)?;
    let outline = d.shape(id)?.paragraphs[0].runs[0].outline.clone().unwrap();
    assert_eq!(outline.width, Some(19050));
    assert_eq!(outline.dash, document::LineDash::Dot);
    assert_eq!(outline.cap, Some(document::LineCap::Round));
    assert_eq!(outline.join, Some(document::LineJoin::Round));
    assert_eq!(outline.paint.unwrap().opacity, 0.5);
    d.edit_run(
        id,
        [0, 0],
        0,
        document::RunStyle {
            outline_width: Some(25400),
            ..Default::default()
        },
        None,
        "用户",
    )?;
    assert!(
        d.edit_run(
            id,
            [0, 0],
            0,
            document::RunStyle {
                outline_color: Some("gold".into()),
                ..Default::default()
            },
            None,
            "Agent",
        )
        .is_err()
    );
    let second_version = d.shape(id)?.paragraphs[0].runs[1].version;
    d.edit_run(
        id,
        [0, 1],
        second_version,
        document::RunStyle {
            outline_color: Some("none".into()),
            ..Default::default()
        },
        None,
        "Agent",
    )?;
    d.checkpoint(&checkpoint)?;
    assert_eq!(fs::read(&file)?, original);
    let mut d = Draft::open(&file)?;
    d.recover(&checkpoint)?;
    d.undo(2, false)?;
    assert_eq!(
        d.shape(id)?.paragraphs[0].runs[1]
            .outline
            .as_ref()
            .unwrap()
            .paint
            .as_ref()
            .unwrap()
            .color
            .as_deref(),
        Some("#FF0000")
    );
    d.undo(2, true)?;
    let version = d.shape(id)?.paragraphs[0].runs[0].version;
    d.edit_run(
        id,
        [0, 0],
        version,
        document::RunStyle {
            outline_dash: Some(document::LineDash::LgDash),
            outline_compound: Some(document::LineCompound::Triple),
            ..Default::default()
        },
        None,
        "Agent",
    )?;
    assert_eq!(fs::read(&file)?, original);
    let plain = "ppt/slides/x.xml#8";
    assert_eq!(d.shape(plain)?.color, "#202124");
    d.set(
        "用户",
        &[Change {
            object: plain.into(),
            property: document::Field::Color,
            text: "#245183".into(),
            version: 0,
        }],
    )?;
    d.save()?;
    let mut archive = zip::ZipArchive::new(Cursor::new(fs::read(&file)?))?;
    let mut xml = String::new();
    archive
        .by_name("ppt/slides/x.xml")?
        .read_to_string(&mut xml)?;
    let doc = roxmltree::Document::parse(&xml)?;
    let rich = doc
        .descendants()
        .find(|node| node.has_tag_name("cNvPr") && node.attribute("id") == Some("7"))
        .unwrap()
        .parent()
        .unwrap();
    let lines: Vec<_> = rich
        .descendants()
        .filter(|node| {
            node.has_tag_name("ln") && node.parent().is_some_and(|p| p.has_tag_name("rPr"))
        })
        .collect();
    assert_eq!(lines.len(), 2);
    assert_eq!(lines[0].attribute("w"), Some("25400"));
    assert_eq!(lines[0].attribute("cap"), Some("rnd"));
    assert_eq!(lines[0].attribute("cmpd"), Some("tri"));
    for (name, attr, value) in [("prstDash", "val", "lgDash"), ("alpha", "val", "50000")] {
        assert!(
            lines[0]
                .descendants()
                .any(|node| node.has_tag_name(name) && node.attribute(attr) == Some(value))
        );
    }
    assert!(lines[0].children().any(|node| node.has_tag_name("round")));
    assert!(lines[1].children().any(|node| node.has_tag_name("noFill")));
    let native = Draft::open(&file)?;
    let runs = &native.shape(id)?.paragraphs[0].runs;
    assert_eq!(runs[0].outline.as_ref().unwrap().width, Some(25400));
    assert_eq!(
        runs[0].outline.as_ref().unwrap().dash,
        document::LineDash::LgDash
    );
    assert_eq!(
        runs[0].outline.as_ref().unwrap().compound,
        document::LineCompound::Triple
    );
    assert_eq!(
        runs[1].outline.as_ref().unwrap().paint,
        Some(document::Paint::default())
    );
    assert_eq!(runs[2].outline.as_ref().unwrap().width, Some(19050));
    assert_eq!(
        runs[2].outline.as_ref().unwrap().dash,
        document::LineDash::Dot
    );
    let plain = native.shape(plain)?;
    assert_eq!(plain.color, "#245183");
    assert_eq!(
        plain.flow_paragraphs()[0].runs[0]
            .outline
            .as_ref()
            .unwrap()
            .paint
            .as_ref()
            .unwrap()
            .color
            .as_deref(),
        Some("#7030A0")
    );
    Ok(())
}

#[test]
fn inserted_charts_keep_independent_workbooks_after_copy_and_recovery() -> Result<()> {
    let temp = tempfile::tempdir()?;
    let path = temp.path().join("新图表.pptx");
    let snapshot = temp.path().join("草稿.json");
    Draft::create(&path)?.save()?;
    let original = fs::read(&path)?;
    let mut draft = Draft::open(&path)?;
    let chart = pptx::chart::ChartRequest::default();
    let first = draft.insert_chart(0, 0, None, chart, "用户")?;
    let insertion = draft.rev;
    draft.undo(insertion, false)?;
    assert!(draft.shape(&first).is_err());
    draft.undo(insertion, true)?;
    let set_first_value = |draft: &mut Draft, id: &str, value| -> Result<()> {
        let chart = draft.shape(id)?.chart.as_ref().unwrap();
        draft.set(
            "Agent",
            &[Change {
                object: id.into(),
                property: document::Field::ChartData,
                version: chart.version,
                text: json!({"series":{"1":{"name":"计划","values":[value,6,5]}}}).to_string(),
            }],
        )
    };
    set_first_value(&mut draft, &first, 8.)?;
    draft.insert_slide(0, 1, false, draft.order_version, "用户")?;
    let second = draft.deck.slides[1].shapes[0].id.clone();
    set_first_value(&mut draft, &second, 11.)?;
    assert_eq!(fs::read(&path)?, original);
    draft.checkpoint(&snapshot)?;
    let mut draft = Draft::open(&path)?;
    draft.recover(&snapshot)?;
    draft.save()?;
    let reopened = Draft::open(&path)?;
    for (id, value) in [(first, 8.), (second, 11.)] {
        let chart = reopened.shape(&id)?.chart.as_ref().unwrap();
        assert!(chart.can_edit_data);
        assert_eq!(chart.data.series[0].name, "计划");
        assert_eq!(chart.data.series[0].values[0], Some(value));
    }
    let bytes = fs::read(path)?;
    let zip = zip::ZipArchive::new(Cursor::new(bytes))?;
    assert_eq!(
        zip.file_names()
            .filter(|name| name.starts_with("ppt/embeddings/") && name.ends_with(".xlsx"))
            .count(),
        2
    );
    Ok(())
}

#[test]
fn chart_style_and_data_share_an_atomic_batch_and_restore_native_markup() -> Result<()> {
    let temp = tempfile::tempdir()?;
    let path = temp.path().join("样式.pptx");
    let snapshot = temp.path().join("草稿.json");
    let mut draft = Draft::create(&path)?;
    let id = draft.insert_chart(0, 0, None, pptx::chart::ChartRequest::default(), "用户")?;
    draft.save()?;
    let original = fs::read(&path)?;
    let mut draft = Draft::open(&path)?;
    let changes = [
        Change {
            object: id.clone(),
            property: document::Field::ChartStyle,
            version: 0,
            text: json!({
                "title":"验收", "legend":"right", "legendOverlay":true, "colors":["#7E5AAF"],
                "legendLayout": {"inner": false, "bounds": [0.48, 0.12, 0.32, 0.64], "edge": [true,true,false,false]},
            }).to_string(),
        },
        Change {
            object: id.clone(),
            property: document::Field::ChartData,
            version: 0,
            text: json!({"series":{"1":{"name":"验收","values":[8,6,5]}}}).to_string(),
        },
    ];
    draft.set("Agent", &changes)?;
    assert_eq!(draft.shape(&id)?.text, "验收");
    let rev = draft.rev;
    assert_eq!(fs::read(&path)?, original);
    draft.save()?;
    draft.checkpoint(&snapshot)?;
    let mut draft = Draft::open(&path)?;
    draft.recover(&snapshot)?;
    let active = draft.shape(&id)?.chart.as_ref().unwrap();
    assert_eq!(active.style.title, "验收");
    assert!(active.style.legend_overlay);
    assert_eq!(
        active.style.legend_layout.as_ref().unwrap().bounds,
        [Some(0.48), Some(0.12), Some(0.32), Some(0.64)]
    );
    assert_eq!(active.data.series[0].values[0], Some(8.));
    draft.undo(rev, false)?;
    draft.save()?;
    assert_eq!(fs::read(&path)?, original);
    draft.undo(rev, true)?;
    assert_eq!(draft.shape(&id)?.text, "验收");
    Ok(())
}

#[test]
fn chart_overlap_survives_legacy_chart_style_drafts_and_explicit_reset() -> Result<()> {
    let temp = tempfile::tempdir()?;
    let path = temp.path().join("系列重叠.pptx");
    let snapshot = temp.path().join("草稿.json");
    let mut initial = Draft::create(&path)?;
    let object = initial.insert_chart(
        0,
        0,
        None,
        pptx::chart::ChartRequest {
            overlap: Some(-50),
            ..Default::default()
        },
        "用户",
    )?;
    initial.save()?;
    let mut draft = Draft::open(&path)?;
    let change = |draft: &mut Draft, version, value: serde_json::Value| {
        draft.set(
            "用户",
            &[Change {
                object: object.clone(),
                property: document::Field::ChartStyle,
                version,
                text: value.to_string(),
            }],
        )
    };
    change(&mut draft, 0, json!({"title":"复盘"}))?;
    draft.checkpoint(&snapshot)?;
    let mut legacy: serde_json::Value = serde_json::from_slice(&fs::read(&snapshot)?)?;
    let strip = |value: &mut serde_json::Value| -> Result<()> {
        let mut style: serde_json::Value = serde_json::from_str(value.as_str().unwrap())?;
        style.as_object_mut().unwrap().remove("overlap");
        *value = json!(style.to_string());
        Ok(())
    };
    strip(&mut legacy["changes"][0]["text"])?;
    strip(&mut legacy["history"][0]["values"][0][2])?;
    strip(&mut legacy["history"][0]["values"][0][3])?;
    fs::write(&snapshot, legacy.to_string())?;
    let mut recovered = Draft::open(&path)?;
    recovered.recover(&snapshot)?;
    let chart = recovered.shape(&object)?.chart.as_ref().unwrap();
    assert_eq!(chart.style.overlap, Some(-50));
    assert_eq!(chart.style.title, "复盘");
    let version = chart.style_version;
    change(&mut recovered, version, json!({"overlap":null}))?;
    recovered.checkpoint(&snapshot)?;
    let mut resumed = Draft::open(&path)?;
    resumed.recover(&snapshot)?;
    assert_eq!(
        resumed
            .shape(&object)?
            .chart
            .as_ref()
            .unwrap()
            .style
            .overlap,
        None
    );
    resumed.save()?;
    assert_eq!(
        Draft::open(&path)?
            .shape(&object)?
            .chart
            .as_ref()
            .unwrap()
            .style
            .overlap,
        None
    );
    Ok(())
}

#[test]
fn legacy_line_style_checkpoint_keeps_marker_style_when_restored_and_undone() -> Result<()> {
    let temp = tempfile::tempdir()?;
    let path = temp.path().join("趋势.pptx");
    let snapshot = temp.path().join("草稿.json");
    let mut draft = Draft::create(&path)?;
    let id = draft.insert_chart(
        0,
        0,
        None,
        pptx::chart::ChartRequest {
            kind: document::ChartKind::Line,
            ..Default::default()
        },
        "用户",
    )?;
    draft.save()?;
    let mut draft = Draft::open(&path)?;
    draft.set(
        "用户",
        &[Change {
            object: id.clone(),
            property: document::Field::ChartStyle,
            version: 0,
            text: json!({"title":"进展","colors":["#2D5375"]}).to_string(),
        }],
    )?;
    draft.checkpoint(&snapshot)?;
    let revision = draft.rev;
    let mut old: serde_json::Value = serde_json::from_slice(&fs::read(&snapshot)?)?;
    let downgrade = |value: &mut serde_json::Value| -> Result<()> {
        let mut style: serde_json::Value = serde_json::from_str(value.as_str().unwrap())?;
        style.as_object_mut().unwrap().remove("lineStyles");
        *value = json!(style.to_string());
        Ok(())
    };
    for change in old["changes"].as_array_mut().unwrap() {
        if change["property"] == "chartStyle" {
            downgrade(&mut change["text"])?;
        }
    }
    for values in old["history"].as_array_mut().unwrap()[0]["values"]
        .as_array_mut()
        .unwrap()
    {
        downgrade(&mut values[2])?;
        downgrade(&mut values[3])?;
    }
    fs::write(&snapshot, old.to_string())?;
    let mut restored = Draft::open(&path)?;
    restored.recover(&snapshot)?;
    let chart = restored.shape(&id)?.chart.as_ref().unwrap();
    assert_eq!(chart.style.title, "进展");
    assert_eq!(chart.style.line_styles[0].color.as_deref(), Some("#2D5375"));
    restored.undo(revision, false)?;
    let chart = restored.shape(&id)?.chart.as_ref().unwrap();
    assert_eq!(chart.style.line_styles[0].symbol, "circle");
    assert_eq!(
        chart.style.line_styles[0].color,
        Some(chart.style.colors[0].clone())
    );
    Ok(())
}

#[test]
fn new_chart_with_indexed_point_labels_restores_from_draft_checkpoint() -> Result<()> {
    let temp = tempfile::tempdir()?;
    let path = temp.path().join("单点标签.pptx");
    let snapshot = temp.path().join("草稿.json");
    let mut draft = Draft::create(&path)?;
    draft.save()?;
    let request: pptx::chart::ChartRequest = serde_json::from_value(json!({
        "labelOptions": {"pointLabels":{"1":{"2":{"text":"已复核","x":0.32}}}}
    }))?;
    let id = draft.insert_chart(0, 0, None, request, "用户")?;
    draft.checkpoint(&snapshot)?;
    let mut recovered = Draft::open(&path)?;
    recovered.recover(&snapshot)?;
    let chart = recovered.shape(&id)?.chart.as_ref().unwrap();
    let point = &chart.style.data_labels.series[&1].points[&2];
    assert_eq!(point.text.as_deref(), Some("已复核"));
    assert_eq!(point.layout.as_ref().unwrap().bounds[0], Some(0.32));
    recovered.save()?;
    let saved = Draft::open(&path)?;
    let chart = saved.shape(&id)?.chart.as_ref().unwrap();
    assert_eq!(
        chart.style.data_labels.series[&1].points[&2]
            .text
            .as_deref(),
        Some("已复核")
    );
    Ok(())
}

#[test]
fn clearing_inherited_highlight_is_local_and_round_trips() -> Result<()> {
    let temp = fixture_with(
        r#"<sp xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main"><cNvPr id="7"/><off x="0" y="0"/><ext cx="100" cy="100"/><p:txBody>
        <a:p><a:pPr><a:defRPr><a:highlight><a:srgbClr val="FFFF00"/></a:highlight></a:defRPr></a:pPr><a:r><a:t>甲乙</a:t></a:r></a:p>
        </p:txBody></sp>"#,
    )?;
    let file = temp.path().join("demo.pptx");
    let checkpoint = temp.path().join("draft.json");
    let original = fs::read(&file)?;
    let id = "ppt/slides/x.xml#7";
    let mut draft = Draft::open(&file)?;
    draft.format_range(
        id,
        Some(0),
        0..1,
        0,
        document::RunStyle {
            highlight: Some("none".into()),
            ..Default::default()
        },
        "用户",
    )?;
    let revision = draft.rev;
    let check = |draft: &Draft| -> Result<()> {
        let paragraphs = draft.shape(id)?.flow_paragraphs();
        let runs = &paragraphs[0].runs;
        assert_eq!(runs[0].text, "甲");
        assert!(runs[0].highlight.is_none());
        assert_eq!(runs[1].text, "乙");
        assert_eq!(
            runs[1].highlight.as_ref().unwrap().color.as_deref(),
            Some("#FFFF00")
        );
        Ok(())
    };
    check(&draft)?;
    draft.checkpoint(&checkpoint)?;
    let mut draft = Draft::open(&file)?;
    draft.recover(&checkpoint)?;
    check(&draft)?;
    draft.undo(revision, false)?;
    assert_eq!(
        draft.shape(id)?.flow_paragraphs()[0].runs[0]
            .highlight
            .as_ref()
            .unwrap()
            .color
            .as_deref(),
        Some("#FFFF00")
    );
    draft.undo(revision, true)?;
    check(&draft)?;
    assert_eq!(fs::read(&file)?, original);
    draft.save()?;
    check(&Draft::open(&file)?)
}

#[test]
fn run_style_and_text_share_one_recoverable_edit() -> Result<()> {
    let temp = fixture_with(
        r#"<sp xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main"><cNvPr id="7"/><off x="0" y="0"/><ext cx="100" cy="100"/><p:txBody>
      <a:p><a:r><a:rPr b="1" sz="2800" lang="zh-CN"/><a:t>标题</a:t></a:r><a:r><a:rPr i="1" sz="1600"/><a:t>正文</a:t></a:r></a:p>
      </p:txBody></sp>"#,
    )?;
    let file = temp.path().join("demo.pptx");
    let checkpoint = temp.path().join("draft.json");
    let original = fs::read(&file)?;
    let id = "ppt/slides/x.xml#7";
    let mut d = Draft::open(&file)?;
    let command = json!({
        "op":"setRun","path":"/slide[1]/shape[@id=7]/paragraph[1]/run[1]",
        "object":id,"version":0,"text":"更新",
        "style":{"font":"Arial","size":21.5,"color":"#789abe","bold":false,"italic":true,"underline":true}
    });
    dispatch(&mut d, command.clone(), false)?;
    assert!(dispatch(&mut d, command, false).is_err());
    assert_eq!(d.history.len(), 1);
    let row = &d.shape(id)?.paragraphs[0].runs;
    assert_eq!(row[0].text, "更新");
    assert_eq!(row[0].size, Some(2150. / 75.));
    assert_eq!(row[0].font.as_deref(), Some("Arial"));
    assert_eq!(row[0].color.as_deref(), Some("#789ABE"));
    assert!(!row[0].bold && row[0].italic && row[0].underline);
    assert_eq!(row[1].text, "正文");
    assert!(row[1].italic);
    assert_eq!(fs::read(&file)?, original);
    d.checkpoint(&checkpoint)?;
    let mut d = Draft::open(&file)?;
    d.recover(&checkpoint)?;
    d.save()?;
    let native = Draft::open(&file)?;
    assert!(native.shape(id)?.paragraphs[0].same_styled_text(&d.shape(id)?.paragraphs[0]));
    d.checkpoint(&checkpoint)?;
    let mut d = Draft::open(&file)?;
    d.recover(&checkpoint)?;
    d.undo(1, false)?;
    let restored = &d.shape(id)?.paragraphs[0].runs[0];
    assert_eq!(restored.text, "标题");
    assert!(restored.bold && !restored.italic && !restored.underline);
    d.undo(1, true)?;
    assert_eq!(d.shape(id)?.text, "更新正文");
    Ok(())
}

#[test]
fn matching_run_insertion_splits_styled_text_and_can_be_recovered() -> Result<()> {
    let temp = fixture_with(
        r#"<sp xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main"><cNvPr id="7"/><off x="0" y="0"/><ext cx="100" cy="100"/><p:txBody>
      <a:p><a:r><a:rPr b="1" sz="2800"/><a:t>甲😀</a:t></a:r><a:r><a:rPr i="1" sz="1600"/><a:t>乙77甲😀乙</a:t></a:r></a:p>
      <a:p><a:r><a:t>第二段77</a:t></a:r></a:p>
      <a:p><a:fld id="{A53823E6-A442-4BB8-8C0B-2E3B52FBA72D}" type="custom"><a:t>字段甲乙</a:t></a:fld></a:p></p:txBody></sp>"#,
    )?;
    let file = temp.path().join("demo.pptx");
    let checkpoint = temp.path().join("draft.json");
    let original = fs::read(&file)?;
    let id = "ppt/slides/x.xml#7";
    let mut draft = Draft::open(&file)?;
    let mut command = json!({
        "op":"insertRun","path":"/slide[1]/shape[@id=7]","object":id,
        "version":0,"anchor":{"needle":"😀乙","after":false,"regex":false},"text":"〔新〕"
    });
    dispatch(&mut draft, command.clone(), false)?;
    assert!(dispatch(&mut draft, command.clone(), false).is_err());
    let first = draft.shape(id)?;
    assert_eq!(first.text, "甲〔新〕😀乙77甲😀乙\n第二段77\n字段甲乙");
    assert_eq!(first.paragraphs[0].runs[1].text, "〔新〕");
    assert!(first.paragraphs[0].runs[1].bold);
    assert!(first.paragraphs[0].runs.last().unwrap().italic);
    command["path"] = json!("/slide[1]/shape[@id=7]/paragraph[2]");
    command["version"] = json!(draft.rev);
    command["anchor"] = json!({"needle":r"\d+","after":true,"regex":true});
    command["text"] = json!("〔限定〕");
    dispatch(&mut draft, command.clone(), false)?;
    assert_eq!(
        draft.shape(id)?.text,
        "甲〔新〕😀乙77甲😀乙\n第二段77〔限定〕\n字段甲乙"
    );
    command["path"] = json!("/slide[1]/shape[@id=7]/paragraph[3]");
    command["version"] = json!(draft.rev);
    command["anchor"] = json!({"needle":"段甲","after":false,"regex":false});
    assert!(dispatch(&mut draft, command.clone(), false).is_err());
    command["anchor"] = json!({"needle":"[","after":false,"regex":true});
    assert!(dispatch(&mut draft, command, false).is_err());
    assert_eq!(draft.rev, 2);
    assert_eq!(fs::read(&file)?, original);
    draft.checkpoint(&checkpoint)?;
    let mut draft = Draft::open(&file)?;
    draft.recover(&checkpoint)?;
    draft.undo(2, false)?;
    assert_eq!(
        draft.shape(id)?.text,
        "甲〔新〕😀乙77甲😀乙\n第二段77\n字段甲乙"
    );
    draft.undo(2, true)?;
    draft.save()?;
    let saved = Draft::open(&file)?;
    assert_eq!(saved.shape(id)?.text, draft.shape(id)?.text);
    assert!(!saved.shape(id)?.paragraphs[2].runs[0].editable);
    Ok(())
}

#[test]
fn replacing_across_paragraphs_survives_save_and_recovery() -> Result<()> {
    let temp = fixture_with(
        r#"<sp xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main"><cNvPr id="7"/><off x="0" y="0"/><ext cx="100" cy="100"/><p:txBody>
      <a:p><a:pPr algn="ctr"/><a:r><a:rPr b="1"/><a:t>A😀C</a:t></a:r></a:p>
      <a:p><a:pPr algn="r"/><a:r><a:rPr i="1" sz="1200"/><a:t>XYZ</a:t></a:r></a:p>
      <a:p><a:r><a:t>原末段</a:t></a:r></a:p></p:txBody></sp>"#,
    )?;
    let file = temp.path().join("demo.pptx");
    let snapshot = temp.path().join("draft.json");
    let original = fs::read(&file)?;
    let id = "ppt/slides/x.xml#7";
    let mut draft = Draft::open(&file)?;
    assert!(
        draft
            .replace_text_flow(id, 2..6, 0, "错位", "用户")
            .is_err()
    );
    let command = json!({
        "op":"replace", "path":"/slide[1]/shape[@id=7]", "object":id,
        "start":3, "end":6, "version":0, "text":"一\n二🚀"
    });
    dispatch(&mut draft, command.clone(), true)?;
    assert!(dispatch(&mut draft, command, false).is_err());
    assert_eq!(draft.shape(id)?.text, "A😀一\n二🚀YZ\n原末段");
    let second = &draft.shape(id)?.paragraphs[1];
    assert_eq!(second.align, "ctr");
    assert!(second.runs[0].bold);
    assert!(second.runs[1].italic);
    assert_eq!(second.runs[1].size, Some(16.));
    let run_update = Change {
        property: document::Field::RunText {
            paragraph: 1,
            run: 1,
        },
        ..edit(id, 1, "保留原斜体")
    };
    draft.set("Agent", &[run_update])?;
    assert!(draft.undo(1, false).is_err());
    draft.undo(2, false)?;
    assert_eq!(fs::read(&file)?, original);
    draft.insert_slide(0, 1, false, 0, "用户")?;
    draft.save()?;
    draft.checkpoint(&snapshot)?;
    let mut recovered = Draft::open(&file)?;
    assert_eq!(recovered.shape(id)?.text, "A😀一\n二🚀YZ\n原末段");
    recovered.recover(&snapshot)?;
    recovered.undo(1, false)?;
    assert_eq!(recovered.shape(id)?.text, "A😀C\nXYZ\n原末段");
    recovered.undo(1, true)?;
    recovered.undo(2, true)?;
    recovered.save()?;
    let saved = Draft::open(&file)?;
    assert_eq!(saved.shape(id)?.text, "A😀一\n二🚀保留原斜体\n原末段");
    assert_eq!(saved.deck.slides[1].shapes[2].text, "A😀一\n二🚀YZ\n原末段");
    Ok(())
}

#[test]
fn cross_paragraph_merge_with_distinct_defaults_preserves_styles_and_history() -> Result<()> {
    let temp = fixture_with(
        r#"<sp xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main"><cNvPr id="7"/><off x="0" y="0"/><ext cx="100" cy="100"/><p:txBody>
      <a:p><a:pPr><a:defRPr b="1" sz="2800"><a:solidFill><a:srgbClr val="17395D"/></a:solidFill><a:latin typeface="Arial"/></a:defRPr></a:pPr><a:r><a:t>甲乙</a:t></a:r></a:p>
      <a:p><a:r><a:t>丙丁</a:t></a:r></a:p></p:txBody></sp>"#,
    )?;
    let file = temp.path().join("demo.pptx");
    let original = fs::read(&file)?;
    let id = "ppt/slides/x.xml#7";
    let mut draft = Draft::open(&file)?;
    draft.replace_text_flow(id, 1..4, 0, "合", "用户")?;
    assert_eq!(draft.shape(id)?.text, "甲合丁");
    let rev = draft.rev;
    assert_eq!(fs::read(&file)?, original);
    let snapshot = temp.path().join("draft.json");
    draft.save()?;
    draft.checkpoint(&snapshot)?;
    let mut reopened = Draft::open(&file)?;
    let visible = &reopened.shape(id)?.paragraphs[0].runs;
    assert!(visible[0].bold && visible[1].bold && !visible[2].bold);
    assert_eq!(visible[1].font.as_deref(), Some("Arial"));
    assert_eq!(visible[1].size, Some(2800. / 75.));
    assert_eq!(visible[1].color.as_deref(), Some("#17395D"));
    assert_eq!(visible[2].size, None);
    assert_eq!(visible[2].color, None);
    reopened.recover(&snapshot)?;
    reopened.undo(rev, false)?;
    assert_eq!(reopened.shape(id)?.text, "甲乙\n丙丁");
    reopened.undo(rev, true)?;
    assert_eq!(reopened.shape(id)?.text, "甲合丁");
    assert!(!reopened.dirty());
    Ok(())
}

#[test]
fn replacing_rich_selection_keeps_right_style_and_is_one_undo_batch() -> Result<()> {
    let temp = fixture_with(
        r#"<sp xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main"><cNvPr id="7"/><off x="0" y="0"/><ext cx="100" cy="100"/><p:txBody>
      <a:p><a:r><a:rPr b="1"/><a:t>Ab😀</a:t></a:r><a:r><a:rPr i="1"/><a:t> / </a:t></a:r><a:r><a:rPr sz="1200"/><a:t>Tail</a:t></a:r></a:p>
      <a:p><a:r><a:t>X</a:t></a:r><a:br/><a:r><a:t>Y</a:t></a:r></a:p></p:txBody></sp>"#,
    )?;
    let file = temp.path().join("demo.pptx");
    let hash = fs::read(&file)?;
    let id = "ppt/slides/x.xml#7";
    let mut d = Draft::open(&file)?;
    assert!(d.replace_range(id, 0, 3..4, 0, "误选", "用户").is_err());
    assert!(d.replace_range(id, 1, 0..3, 0, "误选换行", "用户").is_err());
    assert_eq!(d.rev, 0);
    let result = dispatch(
        &mut d,
        json!({"op":"replace","path":"/slide[1]/shape[@id=7]/paragraph[1]","object":id,
        "start":1,"end":8,"version":0,"text":"新\n行🚀"}),
        true,
    )?;
    assert_eq!(d.history.len(), 1);
    assert_eq!(
        result["deck"]["slides"][0]["shapes"][2]["text"],
        "A新\n行🚀ail\nX\nY"
    );
    assert_eq!(d.shape(id)?.paragraphs[0].runs[0].text, "A新\n行🚀");
    assert_eq!(d.shape(id)?.paragraphs[0].runs[1].text, "");
    assert_eq!(d.shape(id)?.paragraphs[0].runs[2].text, "ail");
    assert!(d.replace_range(id, 0, 0..1, 0, "", "Agent").is_err());
    d.undo(1, false)?;
    assert_eq!(d.shape(id)?.text, "Ab😀 / Tail\nX\nY");
    d.undo(1, true)?;
    assert_eq!(fs::read(&file)?, hash);
    d.save()?;
    let mut reopen = Draft::open(&file)?;
    let paragraphs = &reopen.shape(id)?.paragraphs;
    assert!(paragraphs[0].runs[0].bold);
    assert_eq!(paragraphs[0].runs[2].size, Some(16.));
    assert_eq!(paragraphs[0].runs[2].text, "ail");
    assert_eq!(paragraphs[1].runs[1].text, "\n");
    let len = paragraphs[0]
        .runs
        .iter()
        .map(|r| r.text.encode_utf16().count())
        .sum();
    reopen.replace_range(id, 0, 0..len, 0, "", "Agent")?;
    assert_eq!(reopen.shape(id)?.text, "\nX\nY");
    reopen.save()?;
    assert_eq!(Draft::open(&file)?.shape(id)?.text, "\nX\nY");
    Ok(())
}

#[test]
fn new_deck_saves_atomically_and_recovers_before_first_save() -> Result<()> {
    let dir = tempfile::tempdir()?;
    let stem = dir.path().join("项目计划");
    let file = stem.with_extension("pptx");
    let snapshot = dir.path().join("draft.json");
    let mut draft = Draft::create(&stem)?;
    assert!(draft.dirty());
    assert_eq!(draft.deck.slides.len(), 1);
    assert_eq!((draft.deck.width, draft.deck.height), (1280.0, 720.0));
    draft.insert_slide(0, 1, true, 0, "用户")?;
    draft.checkpoint(&snapshot)?;
    assert!(!file.exists());
    let mut recovered = Draft::create(&file)?;
    recovered.recover(&snapshot)?;
    assert_eq!(recovered.deck.slides.len(), 2);
    assert!(dispatch(&mut recovered, json!({"op":"save"}), false).is_err());
    assert!(!file.exists());
    let competing = "另一个程序抢先创建的文件".as_bytes();
    fs::write(&file, competing)?;
    assert!(recovered.save().is_err());
    assert_eq!(fs::read(&file)?, competing);
    let other = dir.path().join("占用备份.pptx");
    fs::rename(&file, other)?;
    recovered.save()?;
    recovered.checkpoint(&snapshot)?;
    let mut disk = Draft::open(&file)?;
    disk.recover(&snapshot)?;
    assert_eq!(disk.deck.slides.len(), 2);
    assert!(!disk.dirty());
    assert!(Draft::create(&file).is_err());
    assert!(Draft::create(&file.with_extension("ppt")).is_err());
    Ok(())
}

#[test]
fn inserted_boxes_copy_current_text_and_survive_save_and_history() -> Result<()> {
    exercise_inserted_boxes()
}

fn exercise_inserted_boxes() -> Result<()> {
    let dir = tempfile::tempdir()?;
    let snapshot = dir.path().join("boxes.json");
    let file = dir.path().join("boxes.pptx");
    let mut draft = Draft::create(&file)?;
    draft.save()?;
    let source = fs::read(&file)?;
    let id = draft.insert_text_box(0, 0, None, "原始".into(), "用户")?;
    let insert = draft.rev;
    draft.set(
        "Agent",
        &[edit(&id, draft.shape(&id)?.version, "  <项目> & 测试")],
    )?;
    let edit_version = draft.rev;
    assert!(draft.undo(insert, false).is_err());
    draft.insert_slide(0, 1, false, 0, "用户")?;
    let copied = draft.deck.slides[1].shapes.last().unwrap().id.clone();
    assert_ne!(id, copied);
    assert_eq!(draft.shape(&copied)?.text, "  <项目> & 测试");
    draft.undo(edit_version, false)?;
    draft.undo(insert, false)?;
    assert!(draft.shape(&id).is_err());
    assert_eq!(fs::read(&file)?, source);
    draft.checkpoint(&snapshot)?;
    let mut reopened = Draft::open(&file)?;
    reopened.recover(&snapshot)?;
    reopened.save()?;
    reopened.checkpoint(&snapshot)?;
    let mut saved = Draft::open(&file)?;
    assert!(saved.shape(&id).is_err());
    assert_eq!(saved.shape(&copied)?.text, "  <项目> & 测试");
    saved.recover(&snapshot)?;
    saved.undo(insert, true)?;
    saved.undo(edit_version, true)?;
    saved.save()?;
    saved.checkpoint(&snapshot)?;
    let mut saved = Draft::open(&file)?;
    assert_eq!(saved.shape(&id)?.text, "  <项目> & 测试");
    saved.recover(&snapshot)?;
    saved.undo(edit_version, false)?;
    saved.undo(insert, false)?;
    assert!(saved.dirty());
    saved.save()?;
    assert!(Draft::open(&file)?.shape(&id).is_err());
    let mut draft = Draft::open(&file)?;
    let empty = draft.insert_text_box(0, 0, None, String::new(), "用户")?;
    draft.save()?;
    let mut opened = Draft::open(&file)?;
    assert_eq!(opened.shape(&empty)?.text, "");
    opened.set("Agent", &[edit(&empty, 0, "交付 ✅")])?;
    opened.save()?;
    assert_eq!(Draft::open(&file)?.shape(&empty)?.text, "交付 ✅");
    Ok(())
}
const PNG_PIXEL: &[u8] = &[
    0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 0x0d, 0x49, 0x48, 0x44, 0x52, 0, 0, 0,
    1, 0, 0, 0, 1, 8, 2, 0, 0, 0, 0x90, 0x77, 0x53, 0xde, 0, 0, 0, 0x0c, 0x49, 0x44, 0x41, 0x54,
    0x78, 0x9c, 0x63, 0x60, 0x64, 0x62, 6, 0, 0, 0x0e, 0, 7, 0xd7, 0x6f, 0xe4, 0x78, 0, 0, 0, 0,
    0x49, 0x45, 0x4e, 0x44, 0xae, 0x42, 0x60, 0x82,
];

#[test]
fn initial_textbox_paragraphs_are_editable_and_native() -> Result<()> {
    let dir = tempfile::tempdir()?;
    let file = dir.path().join("new-rich.pptx");
    let checkpoint = dir.path().join("draft.json");
    let mut draft = Draft::create(&file)?;
    draft.save()?;
    let original = fs::read(&file)?;
    let initial = "标题🚀\n\n保留 ]]> & <";
    let id = draft.insert_text_box(0, 0, None, initial.replace('\n', "\r\n"), "Agent")?;
    let insertion = draft.rev;
    let box_shape = draft.shape(&id)?;
    assert_eq!(box_shape.text, initial);
    assert_eq!(box_shape.paragraphs.len(), 3);
    let version = box_shape.version;
    draft.format_range(
        &id,
        Some(0),
        0..2,
        version,
        document::RunStyle {
            bold: Some(true),
            ..Default::default()
        },
        "用户",
    )?;
    assert!(
        draft
            .format_range(
                &id,
                Some(0),
                0..2,
                version,
                document::RunStyle {
                    italic: Some(true),
                    ..Default::default()
                },
                "Agent"
            )
            .is_err()
    );
    let format = draft.rev;
    assert!(draft.undo(insertion, false).is_err());
    assert_eq!(fs::read(&file)?, original);
    draft.checkpoint(&checkpoint)?;
    let mut reopened = Draft::open(&file)?;
    reopened.recover(&checkpoint)?;
    reopened.undo(format, false)?;
    assert!(!reopened.shape(&id)?.paragraphs[0].runs[0].bold);
    reopened.undo(insertion, false)?;
    assert!(reopened.shape(&id).is_err());
    reopened.undo(insertion, true)?;
    reopened.undo(format, true)?;
    reopened.insert_slide(0, 1, false, 0, "用户")?;
    reopened.save()?;
    let saved = Draft::open(&file)?;
    for page in saved.deck.slides {
        let shape = &page.shapes[0];
        assert_eq!(shape.text, initial);
        assert_eq!(shape.paragraphs.len(), 3);
        assert!(shape.paragraphs[0].runs[0].bold);
        assert!(!shape.paragraphs[0].runs[1].bold);
    }
    Ok(())
}

#[test]
fn inserted_picture_survives_copy_recovery_and_native_save() -> Result<()> {
    let png = PNG_PIXEL;
    let dir = tempfile::tempdir()?;
    let file = dir.path().join("images.pptx");
    let snapshot = dir.path().join("images.json");
    let mut draft = Draft::create(&file)?;
    draft.save()?;
    let before = fs::read(&file)?;
    draft.insert_slide(0, 1, true, 0, "用户")?;
    let version = draft.order_version;
    assert!(
        draft
            .insert_picture(1, 0, None, png.to_vec(), "Agent")
            .is_err()
    );
    assert!(
        draft
            .insert_picture(1, version, None, png[..24].to_vec(), "Agent")
            .is_err()
    );
    let id = draft.insert_picture(1, version, None, png.to_vec(), "用户")?;
    let insertion = draft.rev;
    let asset = draft.shape(&id)?.picture.as_ref().unwrap().asset.clone();
    assert_eq!(draft.media(&asset)?.1, png);
    draft.undo(insertion, false)?;
    assert!(draft.shape(&id).is_err());
    assert!(draft.media(&asset).is_err());
    draft.undo(insertion, true)?;
    draft.set(
        "Agent",
        &[Change {
            object: id.clone(),
            property: crate::document::Field::Crop,
            version: draft.shape(&id)?.picture.as_ref().unwrap().version,
            text: "[8000,0,5000,0]".into(),
        }],
    )?;
    let crop = draft.rev;
    draft.insert_slide(1, 2, false, version, "用户")?;
    let copy = draft.deck.slides[2].shapes[0].id.clone();
    assert_ne!(copy, id);
    assert_eq!(fs::read(&file)?, before);
    draft.checkpoint(&snapshot)?;
    assert_eq!(
        fs::read_dir(dir.path())?
            .filter_map(|f| f.ok())
            .filter(|f| f.path().extension().is_some_and(|e| e == "image"))
            .count(),
        1
    );
    let mut recovered = Draft::open(&file)?;
    recovered.recover(&snapshot)?;
    assert_eq!(recovered.media(&asset)?.1, png);
    assert_eq!(
        recovered.shape(&copy)?.picture.as_ref().unwrap().crop,
        [8000, 0, 5000, 0]
    );
    recovered.save()?;
    recovered.checkpoint(&snapshot)?;
    let mut saved = Draft::open(&file)?;
    assert_eq!(saved.media(&asset)?.1, png);
    assert_eq!(saved.shape(&copy)?.picture.as_ref().unwrap().asset, asset);
    assert_eq!(saved.shape(&id)?.picture.as_ref().unwrap().asset, asset);
    saved.recover(&snapshot)?;
    assert_eq!(
        saved.shape(&copy)?.picture.as_ref().unwrap().crop,
        [8000, 0, 5000, 0]
    );
    assert!(!saved.dirty());
    saved.undo(crop, false)?;
    saved.undo(insertion, false)?;
    assert!(saved.dirty());
    saved.save()?;
    let saved = Draft::open(&file)?;
    assert!(saved.shape(&id).is_err());
    assert_eq!(saved.shape(&copy)?.picture.as_ref().unwrap().asset, asset);
    assert_eq!(saved.media(&asset)?.1, png);
    Ok(())
}
#[test]
fn picture_appearance_preserves_crop_and_undo_across_native_save() -> Result<()> {
    use crate::document::{Field, PictureAppearance};
    let dir = tempfile::tempdir()?;
    let path = dir.path().join("picture.pptx");
    let snapshot = dir.path().join("picture.json");
    let mut draft = Draft::create(&path)?;
    let id = draft.insert_picture(0, 0, None, PNG_PIXEL.to_vec(), "用户")?;
    let model = draft.shape(&id)?.picture.as_ref().unwrap();
    let appearance = PictureAppearance {
        image_opacity: 33300,
        stretch_inset: [9500, -3000, 0, 4500],
        grayscale: true,
        bilevel_threshold: Some(43750),
        brightness: -23400,
        contrast: 14500,
        duotone: Some([
            crate::document::Paint {
                color: Some("#102030".into()),
                ..Default::default()
            },
            crate::document::Paint {
                color: Some("#D0E0F0".into()),
                ..Default::default()
            },
        ]),
    };
    draft.set(
        "Agent",
        &[Change {
            object: id.clone(),
            property: Field::PictureAppearance,
            version: model.appearance_version,
            text: serde_json::json!({
                "image_opacity": 33300,
                "stretch_inset": [9500, -3000, 0, 4500],
                "grayscale": true,
                "bilevel_threshold": 43750,
                "brightness": -23400,
                "contrast": 14500,
                "duotone": ["#102030", "#D0E0F0"],
            })
            .to_string(),
        }],
    )?;
    let appearance_edit = draft.rev;
    let crop_version = draft.shape(&id)?.picture.as_ref().unwrap().version;
    assert!(crop_version < appearance_edit);
    draft.set(
        "用户",
        &[Change {
            object: id.clone(),
            property: Field::Crop,
            version: crop_version,
            text: "[10000,5000,0,0]".into(),
        }],
    )?;
    assert!(!path.exists());
    draft.checkpoint(&snapshot)?;
    let mut draft = Draft::create(&path)?;
    draft.recover(&snapshot)?;
    let picture = draft.shape(&id)?.picture.as_ref().unwrap();
    assert_eq!(picture.appearance, appearance);
    assert_eq!(picture.crop, [10000, 5000, 0, 0]);
    draft.save()?;
    draft.checkpoint(&snapshot)?;
    let mut draft = Draft::open(&path)?;
    assert_eq!(
        draft.shape(&id)?.picture.as_ref().unwrap().appearance,
        appearance
    );
    draft.recover(&snapshot)?;
    draft.undo(appearance_edit, false)?;
    draft.save()?;
    let reopened = Draft::open(&path)?;
    let picture = reopened.shape(&id)?.picture.as_ref().unwrap();
    assert_eq!(picture.appearance, PictureAppearance::default());
    assert_eq!(picture.crop, [10000, 5000, 0, 0]);
    assert_eq!(reopened.media(&picture.asset)?.1, PNG_PIXEL);
    Ok(())
}

#[test]
fn picture_fill_switch_preserves_source_and_restores_insets() -> Result<()> {
    use crate::document::{Field, PictureTile};
    let dir = tempfile::tempdir()?;
    let path = dir.path().join("picture-fill.pptx");
    let mut draft = Draft::create(&path)?;
    let id = draft.insert_picture(0, 0, None, PNG_PIXEL.to_vec(), "用户")?;
    fn edit(draft: &Draft, id: &str, property: Field, text: &str) -> Result<Change> {
        Ok(Change {
            object: id.to_owned(),
            property,
            version: property.value(draft.shape(id)?).1,
            text: text.into(),
        })
    }
    draft.set(
        "用户",
        &[
            edit(
                &draft,
                &id,
                Field::PictureAppearance,
                r#"{"stretch_inset":[15000,0,0,0],"image_opacity":75000}"#,
            )?,
            edit(&draft, &id, Field::Crop, "[10000,0,0,0]")?,
        ],
    )?;
    draft.save()?;
    let bytes = fs::read(&path)?;
    let tile = PictureTile {
        scale: [40000, 50000],
        ..Default::default()
    };
    let payload = serde_json::to_string(&tile)?;
    let stale = edit(
        &draft,
        &id,
        Field::PictureAppearance,
        r#"{"stretch_inset":[6000,0,0,0]}"#,
    )?;
    draft.set("Agent", &[edit(&draft, &id, Field::PictureTile, &payload)?])?;
    let switched = draft.rev;
    assert!(draft.set("用户", &[stale]).is_err());
    assert_eq!(fs::read(&path)?, bytes);
    draft.undo(switched, false)?;
    assert_eq!(
        draft
            .shape(&id)?
            .picture
            .as_ref()
            .unwrap()
            .appearance
            .stretch_inset,
        [15000, 0, 0, 0]
    );
    draft.undo(switched, true)?;
    draft.save()?;
    let mut draft = Draft::open(&path)?;
    let picture = draft.shape(&id)?.picture.as_ref().unwrap();
    assert_eq!(picture.tile, Some(tile));
    assert_eq!(picture.appearance.stretch_inset, [0; 4]);
    assert_eq!(picture.appearance.image_opacity, 75000);
    assert_eq!(picture.crop, [10000, 0, 0, 0]);
    assert_eq!(draft.media(&picture.asset)?.1, PNG_PIXEL);
    draft.set("用户", &[edit(&draft, &id, Field::PictureTile, "null")?])?;
    let stretched = draft.rev;
    draft.set(
        "Agent",
        &[edit(
            &draft,
            &id,
            Field::PictureAppearance,
            r#"{"stretch_inset":[0,15000,0,0]}"#,
        )?],
    )?;
    assert!(draft.undo(stretched, false).is_err());
    draft.save()?;
    let reopened = Draft::open(&path)?;
    let picture = reopened.shape(&id)?.picture.as_ref().unwrap();
    assert_eq!(picture.tile, None);
    assert_eq!(picture.appearance.stretch_inset, [0, 15000, 0, 0]);
    assert_eq!(picture.appearance.image_opacity, 75000);
    assert_eq!(picture.crop, [10000, 0, 0, 0]);
    assert_eq!(reopened.media(&picture.asset)?.1, PNG_PIXEL);
    Ok(())
}

#[test]
fn removes_native_objects_and_restores_shared_media_after_reopen() -> Result<()> {
    let dir = tempfile::tempdir()?;
    let file = dir.path().join("native.pptx");
    let snapshot = dir.path().join("draft.json");
    let mut fixture = Draft::create(&file)?;
    let a = fixture.insert_picture(0, 0, None, PNG_PIXEL.to_vec(), "用户")?;
    let b = fixture.insert_picture(0, 0, None, PNG_PIXEL.to_vec(), "用户")?;
    let text = fixture.insert_text_box(0, 0, None, "保持原样".into(), "用户")?;
    fixture.save()?;
    let original = fs::read(&file)?;
    let mut draft = Draft::open(&file)?;
    let old_crop = draft.shape(&a)?.picture.as_ref().unwrap().version;
    draft.set(
        "Agent",
        &[Change {
            object: a.clone(),
            property: crate::document::Field::Crop,
            version: old_crop,
            text: "[5000,0,0,0]".into(),
        }],
    )?;
    assert!(draft.remove_object(&a, 0, "Agent").is_err());
    draft.remove_object(&a, draft.rev, "用户")?;
    let deletion = draft.rev;
    let new_text = draft.insert_text_box(0, 0, None, "新形状".into(), "用户")?;
    assert_ne!(new_text, a);
    draft.insert_slide(0, 1, false, 0, "用户")?;
    let copy = draft.deck.slides[1]
        .shapes
        .iter()
        .find(|shape| shape.picture.is_some())
        .unwrap()
        .id
        .clone();
    assert_eq!(
        draft.deck.slides[1]
            .shapes
            .iter()
            .filter(|s| s.picture.is_some())
            .count(),
        1
    );
    assert_eq!(fs::read(&file)?, original);
    draft.save()?;
    draft.checkpoint(&snapshot)?;

    let asset = draft.shape(&b)?.picture.as_ref().unwrap().asset.clone();
    let media_part = draft.shape(&b)?.picture.as_ref().unwrap().part.clone();
    let mut disk = Draft::open(&file)?;
    assert!(disk.shape(&a).is_err());
    assert_eq!(disk.shape(&text)?.text, "保持原样");
    assert_eq!(disk.media(&asset)?.1, PNG_PIXEL);
    disk.recover(&snapshot)?;
    disk.undo(deletion, false)?;
    let restored = disk.shape(&a)?.picture.as_ref().unwrap();
    assert_eq!(restored.crop, [5000, 0, 0, 0]);
    assert!(restored.version > old_crop);
    disk.undo(deletion, true)?;
    disk.remove_object(&b, disk.rev, "Agent")?;
    disk.remove_object(&copy, disk.rev, "用户")?;
    let last = disk.rev;
    disk.save()?;
    disk.checkpoint(&snapshot)?;
    let zip = zip::ZipArchive::new(Cursor::new(fs::read(&file)?))?;
    assert!(zip.index_for_name(&media_part).is_none());
    let mut disk = Draft::open(&file)?;
    disk.recover(&snapshot)?;
    disk.undo(last, false)?;
    disk.save()?;
    let disk = Draft::open(&file)?;
    assert!(disk.shape(&a).is_err() && disk.shape(&b).is_err());
    assert_eq!(disk.media(&asset)?.1, PNG_PIXEL);
    Ok(())
}

#[test]
fn removing_slide_prunes_private_parts_but_keeps_shared_media_and_undo() -> Result<()> {
    let dir = tempfile::tempdir()?;
    let path = dir.path().join("shared.pptx");
    let mut z = ZipWriter::new(Cursor::new(Vec::new()));
    for (name, body) in [
        (
            "ppt/presentation.xml",
            r#"<p xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><sldSz cx="96000" cy="54000"/><sldIdLst><sldId id="256" r:id="a"/><sldId id="257" r:id="b"/></sldIdLst><section><sldIdLst><sldId id="256"/><sldId id="257"/></sldIdLst></section></p>"#,
        ),
        (
            "ppt/_rels/presentation.xml.rels",
            r#"<rels><rel Id="a" Target="slides/a.xml"/><rel Id="b" Target="slides/b.xml"/></rels>"#,
        ),
        ("ppt/slides/a.xml", "<spTree/>"),
        ("ppt/slides/b.xml", "<spTree/>"),
        (
            "ppt/slides/_rels/a.xml.rels",
            r#"<rels><rel Id="media" Target="../media/shared.png"/><rel Id="private" Target="../notes/n.xml"/></rels>"#,
        ),
        (
            "ppt/slides/_rels/b.xml.rels",
            r#"<rels><rel Id="media" Target="../media/shared.png"/></rels>"#,
        ),
        ("ppt/notes/n.xml", "<notes/>"),
        (
            "ppt/notes/_rels/n.xml.rels",
            r#"<rels><rel Id="back" Target="../slides/a.xml"/></rels>"#,
        ),
        ("ppt/media/shared.png", "shared payload"),
        (
            "[Content_Types].xml",
            r#"<Types><Override PartName="/ppt/notes/n.xml"/><Override PartName="/ppt/slides/a.xml"/><Override PartName="/ppt/slides/b.xml"/></Types>"#,
        ),
    ] {
        z.start_file(name, SimpleFileOptions::default())?;
        z.write_all(body.as_bytes())?;
    }
    let source = z.finish()?.into_inner();
    fs::write(&path, &source)?;
    let mut draft = Draft::open(&path)?;
    draft.remove_slide(0, 0, "用户")?;
    assert!(draft.remove_slide(0, 1, "Agent").is_err());
    assert_eq!(fs::read(&path)?, source);
    draft.save()?;
    let bytes = fs::read(&path)?;
    let mut saved = zip::ZipArchive::new(Cursor::new(bytes))?;
    for gone in [
        "ppt/slides/a.xml",
        "ppt/notes/n.xml",
        "ppt/slides/_rels/a.xml.rels",
        "ppt/notes/_rels/n.xml.rels",
    ] {
        assert!(saved.index_for_name(gone).is_none(), "{gone}");
    }
    assert!(saved.index_for_name("ppt/media/shared.png").is_some());
    let mut xml = String::new();
    saved
        .by_name("ppt/presentation.xml")?
        .read_to_string(&mut xml)?;
    assert!(!xml.contains("256"));
    let checkpoint = dir.path().join("save.json");
    draft.checkpoint(&checkpoint)?;
    let mut recovered = Draft::open(&path)?;
    recovered.recover(&checkpoint)?;
    recovered.undo(1, false)?;
    recovered.save()?;
    assert_eq!(fs::read(&path)?, source);
    Ok(())
}
fn fixture_with(extra: &str) -> Result<tempfile::TempDir> {
    let temp = tempfile::tempdir()?;
    let mut z = ZipWriter::new(Cursor::new(Vec::new()));
    let shapes=["甲","乙"].iter().enumerate().map(|(i,t)|format!(r#"<sp><cNvPr id="{}"/><off x="0" y="0"/><ext cx="100" cy="100"/><a:t>{t}</a:t></sp>"#,i+1)).collect::<String>();
    for (name,body) in [("ppt/presentation.xml",r#"<p xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><sldSz cx="100" cy="100"/><sldIdLst><sldId id="256" r:id="r"/></sldIdLst></p>"#.to_owned()),
    ("ppt/_rels/presentation.xml.rels",r#"<Relationships><Relationship Id="r" Target="slides/x.xml"/></Relationships>"#.into()),
    ("[Content_Types].xml",r#"<Types><Override PartName="/ppt/slides/x.xml" ContentType="application/vnd.openxmlformats-officedocument.presentationml.slide+xml"/></Types>"#.into()),
    ("ppt/slides/x.xml",format!(r#"<spTree xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main">{shapes}{extra}</spTree>"#)),("docProps/custom.xml","<custom>属性</custom>".into())]{
        z.start_file(name,SimpleFileOptions::default())?;z.write_all(body.as_bytes())?;
    }
    fs::write(temp.path().join("demo.pptx"), z.finish()?.into_inner())?;
    Ok(temp)
}

#[test]
fn slide_numbers_follow_page_order_through_recovery_undo_and_save() -> Result<()> {
    let dir = fixture_with(
        r#"<sp xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main"><cNvPr id="7"/><off x="0" y="0"/><ext cx="100" cy="100"/><p:txBody>
        <a:p><a:r><a:t>Page </a:t></a:r><a:fld id="{11111111-1111-1111-1111-111111111111}" type="slidenum"/><a:r><a:t> date </a:t></a:r><a:fld id="{22222222-2222-2222-2222-222222222222}" type="custom"><a:t>2026-12-02</a:t></a:fld></a:p>
        </p:txBody></sp>"#,
    )?;
    let file = dir.path().join("demo.pptx");
    let checkpoint = dir.path().join("draft.json");
    let original = fs::read(&file)?;
    let id = "ppt/slides/x.xml#7";
    let assert_field = |draft: &Draft, object: &str, number: u32| -> Result<()> {
        let shape = draft.shape(object)?;
        assert!(shape.text.ends_with(&format!(" {number} date 2026-12-02")));
        let run = shape.paragraphs[0]
            .runs
            .iter()
            .find(|run| {
                matches!(
                    run.automatic_field,
                    Some(document::AutomaticField::SlideNumber(_))
                )
            })
            .context("页码字段丢失")?;
        assert!(!run.editable);
        Ok(())
    };
    let mut draft = Draft::open(&file)?;
    assert_field(&draft, id, 1)?;
    draft.replace_text_flow(id, 0..4, 0, "Slide", "用户")?;
    let edit_id = draft.rev;
    assert_eq!(draft.shape(id)?.text, "Slide 1 date 2026-12-02");
    draft.insert_slide(0, 1, false, 0, "用户")?;
    let copied = format!("{}#7", draft.deck.slides[1].id);
    assert_field(&draft, &copied, 2)?;
    draft.move_slide("ppt/slides/x.xml", 1, draft.order_version, "用户")?;
    let move_id = draft.rev;
    draft.remove_object(id, draft.rev, "用户")?;
    let removal_id = draft.rev;
    draft.undo(move_id, false)?;
    draft.undo(removal_id, false)?;
    assert_field(&draft, id, 1)?;
    draft.undo(move_id, true)?;
    assert_field(&draft, id, 2)?;
    assert_field(&draft, &copied, 1)?;
    assert!(
        draft
            .replace_text_flow(id, 0..5, edit_id, "Stale", "Agent")
            .is_err()
    );
    draft.undo(edit_id, false)?;
    assert_eq!(draft.shape(id)?.text, "Page 2 date 2026-12-02");
    draft.undo(edit_id, true)?;
    assert_eq!(draft.shape(id)?.text, "Slide 2 date 2026-12-02");
    let range = draft.shape(id)?.paragraphs[0].version();
    assert!(
        draft
            .replace_range(id, 0, 6..7, range, "9", "Agent")
            .is_err()
    );
    assert_eq!(fs::read(&file)?, original);
    draft.checkpoint(&checkpoint)?;
    let mut draft = Draft::open(&file)?;
    draft.recover(&checkpoint)?;
    assert_field(&draft, id, 2)?;
    draft.save()?;
    let bytes = fs::read(&file)?;
    let mut zip = zip::ZipArchive::new(Cursor::new(&bytes))?;
    let mut slide = String::new();
    std::io::Read::read_to_string(&mut zip.by_name("ppt/slides/x.xml")?, &mut slide)?;
    let doc = roxmltree::Document::parse(&slide)?;
    let field = doc
        .descendants()
        .find(|node| node.attribute("type") == Some("slidenum"))
        .unwrap();
    assert_eq!(
        field.attribute("id"),
        Some("{11111111-1111-1111-1111-111111111111}")
    );
    assert_eq!(
        field.first_element_child().and_then(|text| text.text()),
        Some("2")
    );
    assert_field(&Draft::open(&file)?, &copied, 1)?;
    Ok(())
}

#[cfg(windows)]
#[test]
fn automatic_date_text_survives_neighboring_edits_and_source_cache_stays_native() -> Result<()> {
    let dir = fixture_with(
        r#"<sp xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main"><cNvPr id="7"/><off x="0" y="0"/><ext cx="100" cy="100"/><p:txBody>
        <a:p><a:r><a:t>Before </a:t></a:r><a:fld id="{22222222-2222-2222-2222-222222222222}" type="datetime2"><a:rPr lang="en-US"/><a:t>Expired date</a:t></a:fld></a:p>
        </p:txBody></sp>"#,
    )?;
    let file = dir.path().join("demo.pptx");
    let snapshot = dir.path().join("draft.json");
    let original = fs::read(&file)?;
    let id = "ppt/slides/x.xml#7";
    let mut draft = Draft::open(&file)?;
    let current_date = draft.shape(id)?.paragraphs[0].runs[1].text.clone();
    assert_ne!(current_date, "Expired date");
    assert!(current_date.contains(','));
    draft.replace_text_flow(id, 0..6, 0, "Updated", "用户")?;
    assert_eq!(draft.shape(id)?.text, format!("Updated {current_date}"));
    assert_eq!(fs::read(&file)?, original);
    draft.checkpoint(&snapshot)?;
    let mut draft = Draft::open(&file)?;
    draft.recover(&snapshot)?;
    draft.undo(1, false)?;
    assert_eq!(draft.shape(id)?.text, format!("Before {current_date}"));
    draft.undo(1, true)?;
    draft.save()?;
    let bytes = fs::read(&file)?;
    let mut zip = zip::ZipArchive::new(Cursor::new(&bytes))?;
    let mut markup = String::new();
    std::io::Read::read_to_string(&mut zip.by_name("ppt/slides/x.xml")?, &mut markup)?;
    assert!(markup.contains(r#"type="datetime2"><a:rPr lang="en-US"/><a:t>Expired date</a:t>"#));
    assert_eq!(
        Draft::open(&file)?.shape(id)?.text,
        format!("Updated {current_date}")
    );
    Ok(())
}

#[cfg(windows)]
#[test]
fn editing_an_existing_date_keeps_its_field_identity_and_native_style() -> Result<()> {
    let dir = fixture_with(
        r#"<p:sp xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main">
        <p:nvSpPr><p:cNvPr id="7"/><p:cNvSpPr/><p:nvPr><p:ph type="dt" idx="11"/></p:nvPr></p:nvSpPr>
        <p:spPr><a:xfrm><a:off x="0" y="0"/><a:ext cx="952500" cy="952500"/></a:xfrm></p:spPr>
        <p:txBody><a:bodyPr/><a:lstStyle/><a:p><a:fld id="{22222222-2222-2222-2222-222222222222}" type="datetime2"><a:rPr lang="en-US" b="1" sz="1200"><a:solidFill><a:srgbClr val="286CB0"/></a:solidFill></a:rPr><a:t>Original cache</a:t></a:fld></a:p></p:txBody></p:sp>"#,
    )?;
    let file = dir.path().join("demo.pptx");
    let checkpoint = dir.path().join("draft.json");
    let original = fs::read(&file)?;
    let id = "ppt/slides/x.xml#7";
    let mut draft = Draft::open(&file)?;
    let old = draft.shape(id)?.text.clone();
    draft.set_date(id, 0, Some(4), None, "", "用户")?;
    assert_eq!(draft.date_settings(id)?["format"], 4);
    assert_eq!(draft.date_settings(id)?["language"], "en-US");
    assert!(draft.set_date(id, 0, Some(3), None, "", "Agent").is_err());
    assert_eq!(fs::read(&file)?, original);
    draft.save()?;
    let bytes = fs::read(&file)?;
    let mut zip = zip::ZipArchive::new(Cursor::new(&bytes))?;
    let mut markup = String::new();
    std::io::Read::read_to_string(&mut zip.by_name("ppt/slides/x.xml")?, &mut markup)?;
    let doc = roxmltree::Document::parse(&markup)?;
    let native = doc
        .descendants()
        .find(|node| node.has_tag_name("fld"))
        .unwrap();
    assert_eq!(
        native.attribute("id"),
        Some("{22222222-2222-2222-2222-222222222222}")
    );
    assert_eq!(native.attribute("type"), Some("datetime4"));
    let style = native.first_element_child().unwrap();
    assert_eq!(style.attribute("b"), Some("1"));
    assert_eq!(style.attribute("sz"), Some("1200"));
    assert_eq!(
        style
            .descendants()
            .find(|node| node.has_tag_name("srgbClr"))
            .and_then(|node| node.attribute("val")),
        Some("286CB0")
    );
    draft.checkpoint(&checkpoint)?;
    let mut draft = Draft::open(&file)?;
    draft.recover(&checkpoint)?;
    draft.undo(1, false)?;
    assert_eq!(draft.shape(id)?.text, old);
    assert_eq!(draft.date_settings(id)?["format"], 2);
    Ok(())
}

#[test]
fn notes_created_after_a_print_edit_inherit_the_saved_master_fields() -> Result<()> {
    use pptx::print_fields::Target;
    let dir = tempfile::tempdir()?;
    let file = dir.path().join("notes.pptx");
    let mut draft = Draft::create(&file)?;
    draft.save()?;
    let initial = fs::read(&file)?;
    let settings = json!({
        "header": "Notes & review",
        "showHeader": true,
        "showPageNumber": true,
    });
    draft.set_print_fields(
        Target::Notes,
        0,
        settings.as_object().unwrap().clone(),
        "用户",
    )?;
    assert_eq!(fs::read(&file)?, initial);
    draft.save()?;
    let mut draft = Draft::open(&file)?;
    assert_eq!(
        draft.deck.print_masters[&Target::Notes].settings.header,
        "Notes & review"
    );
    draft.insert_slide(0, 1, true, draft.order_version, "用户")?;
    draft.save()?;
    let native = Draft::open(&file)?;
    assert_eq!(native.deck.slides.len(), 2);
    for slide in &native.deck.slides {
        assert!(slide.notes.text.is_empty());
        let notes = slide.notes.xml.as_deref().context("缺少原生备注页")?;
        assert!(notes.contains("Notes &amp; review"));
        assert!(notes.contains("type=\"sldImg\""));
        assert!(notes.contains("type=\"slidenum\""));
    }
    Ok(())
}

#[test]
fn copies_keep_current_edits_and_can_be_restored_after_save() -> Result<()> {
    let t = fixture()?;
    let path = t.path().join("demo.pptx");
    let before = fs::read(&path)?;
    let backup = t.path().join("draft.json");
    let mut d = Draft::open(&path)?;
    let src = d.deck.slides[0].shapes[0].id.clone();
    d.set("用户", &[edit(&src, 0, "待保存的新标题")])?;
    d.insert_slide(0, 1, false, 0, "Agent")?;
    let copy_id = d.deck.slides[1].shapes[0].id.clone();
    let insertion = d.order_version;
    assert_ne!(copy_id, src);
    assert_eq!(d.shape(&copy_id)?.text, "待保存的新标题");
    assert!(d.insert_slide(0, 1, true, 0, "用户").is_err());
    d.set(
        "Agent",
        &[edit(&copy_id, d.shape(&copy_id)?.version, "仅副本")],
    )?;
    d.insert_slide(1, 2, true, insertion, "用户")?;
    let blank = d.order_version;
    assert_eq!(d.deck.slides[2].objects().count(), 0);
    d.undo(blank, false)?;
    d.undo(insertion, false)?;
    d.undo(insertion, true)?;
    assert_eq!(d.shape(&copy_id)?.text, "仅副本");
    d.undo(blank, true)?;
    d.checkpoint(&backup)?;
    let mut active = Draft::open(&path)?;
    active.recover(&backup)?;
    assert_eq!(fs::read(&path)?, before);
    active.save()?;
    assert_eq!(Draft::open(&path)?.shape(&src)?.text, "待保存的新标题");
    assert_eq!(Draft::open(&path)?.shape(&copy_id)?.text, "仅副本");
    active.checkpoint(&backup)?;
    let mut after = Draft::open(&path)?;
    after.recover(&backup)?;
    after.undo(blank, false)?;
    after.undo(insertion, false)?;
    after.save()?;
    assert_eq!(Draft::open(&path)?.deck.slides.len(), 1);
    after.undo(insertion, true)?;
    after.insert_slide(1, 2, false, after.order_version, "Agent")?;
    after.save()?;
    let reopened = Draft::open(&path)?;
    assert_eq!(reopened.deck.slides[2].shapes[0].text, "仅副本");
    Ok(())
}
#[test]
fn table_cells_share_transactions_and_keep_merged_cells_intact() -> Result<()> {
    let temp = fixture_with(
        r#"<graphicFrame><cNvPr id="8" name="进度"><ext uri="test"/></cNvPr><xfrm><off x="0" y="0"/><ext cx="952500" cy="952500"/></xfrm><tbl><tblGrid><gridCol w="1"/><gridCol w="1"/></tblGrid><tr h="1"><tc gridSpan="2"><txBody><p><r><t>标题</t></r></p></txBody></tc><tc hMerge="1"><txBody><p/></txBody></tc></tr><tr h="1"><tc><txBody><p><endParaRPr lang="zh-CN"/></p></txBody></tc><tc><txBody><p><r><t>邻格</t></r></p></txBody></tc></tr></tbl></graphicFrame>"#,
    )?;
    let path = temp.path().join("demo.pptx");
    let mut d = Draft::open(&path)?;
    let cell = get_path(&d, "/slide[1]/table[@name=进度]/tr[2]/tc[1]")?["id"]
        .as_str()
        .unwrap()
        .to_owned();
    let merged = get_path(&d, "/slide[1]/table[@id=8]/tr[1]/tc[2]")?["id"]
        .as_str()
        .unwrap()
        .to_owned();
    assert_eq!(get_path(&d, "/slide[1]/table[1]/cell[1,2]")?["id"], merged);
    assert!(get_path(&d, "/slide[1]/table[1]/cell[0,1]").is_err());
    assert!(
        d.set(
            "Agent",
            &[edit(&cell, 0, "不应写入"), edit(&merged, 0, "被覆盖的格")]
        )
        .is_err()
    );
    assert!(d.edits().is_empty());
    d.set("Agent", &[edit(&cell, 0, "<交付> 🟢")])?;
    d.set("用户", &[edit("ppt/slides/x.xml#1", 0, "图形")])?;
    let snapshot = temp.path().join("恢复.json");
    d.checkpoint(&snapshot)?;
    let mut recovered = Draft::open(&path)?;
    recovered.recover(&snapshot)?;
    recovered.undo(1, false)?;
    assert_eq!(recovered.shape(&cell)?.text, "");
    assert_eq!(recovered.shape("ppt/slides/x.xml#1")?.text, "图形");
    recovered.undo(1, true)?;
    recovered.save()?;
    let deck = Draft::open(&path)?;
    let rows = &deck.deck.slides[0].tables[0].rows;
    assert_eq!(rows[1][0].text, "<交付> 🟢");
    assert_eq!(rows[1][1].text, "邻格");
    assert_eq!(rows[0][0].w, rows[1][0].w * 2.);
    assert!(rows[0][1].cell.as_ref().unwrap().covered);
    Ok(())
}
#[test]
fn moving_slides_checks_positions_and_only_conflicts_with_other_moves() -> Result<()> {
    let temp = fixture()?;
    let mut d = Draft::open(&temp.path().join("demo.pptx"))?;
    let first = d.deck.slides[0].id.clone();
    for id in ["second", "third"] {
        d.deck.slides.push(document::Slide {
            unavailable: vec![],
            appearance: Default::default(),
            notes: document::SpeakerNotes::default(),
            transition: Default::default(),
            transition_version: 0,
            transition_sound: None,
            hidden_in_show: false,
            visibility_version: 0,
            name: String::new(),
            name_version: 0,
            show_animations: vec![],
            animation_version: 0,
            animation_native: None,
            id: id.into(),
            theme: None,
            layout: None,
            layout_version: 0,
            show_master_shapes: true,
            other_placeholder_indices: vec![],
            graphic_slot_sources: Default::default(),
            tables: vec![],
            grouping: document::Grouping::default(),
            grouping_version: 0,
            background: String::new(),
            background_gradient: None,
            background_picture: None,
            background_pattern: None,
            background_overlay: None,
            background_inner_shadow: None,
            background_glow: None,
            background_outer_shadow: None,
            background_reflection: None,
            background_opacity: None,
            background_edges: Default::default(),
            shapes: vec![],
        });
    }
    assert!(d.move_slide(&first, 3, 0, "用户").is_err());
    d.move_slide(&first, 0, 0, "用户")?;
    assert!(d.history.is_empty());
    d.move_slide(&first, 2, 0, "用户")?;
    d.set("Agent", &[edit("ppt/slides/x.xml#1", 0, "跨页内容")])?;
    d.move_slide("third", 0, 1, "Agent")?;
    assert!(d.undo(1, false).is_err());
    d.undo(3, false)?;
    d.undo(1, false)?;
    assert_eq!(d.deck.slides[0].id, first);
    assert_eq!(d.deck.slides[0].shapes[0].text, "跨页内容");
    Ok(())
}
#[test]
fn selectors_follow_draft_edits_and_resolve_named_objects() -> Result<()> {
    let temp = fixture_with(
        r#"<sp><cNvPr id="5" name="!!Q1/Roadmap"/><off x="0" y="0"/><ext cx="914400" cy="457200"/><a:t>A and B] (Q1)</a:t></sp>"#,
    )?;
    let mut draft = Draft::open(&temp.path().join("demo.pptx"))?;
    let target = get_path(&draft, "/slide[1]/shape[@name=q1/ROADMAP]")?;
    let id = target["id"].as_str().unwrap();
    for selector in [
        r#"slide[1] > shape[text~="A and B]"][width>=2.54cm][height<=36pt]"#,
        r#"textbox[name~="roadmap" and not(id=3)]"#,
        r#"shape[(id=5 or id=2) and width=1in]"#,
        r#"shape:contains("(q1)")"#,
    ] {
        let result = query::query(&draft, selector)?;
        assert_eq!(result["matches"].as_array().unwrap().len(), 1, "{selector}");
        assert_eq!(result["matches"][0]["id"], id);
    }
    for malformed in [
        "shape[]",
        "shape[name=]",
        "shape[width>=bad]",
        "shape[width!=NaN]",
        "shape:contains(\"abc)",
        "slide[0] > shape",
        "shape[not(id=1]",
    ] {
        assert!(query::query(&draft, malformed).is_err(), "{malformed}");
    }
    draft.set("人", &[edit(id, 0, "Changed")])?;
    draft.insert_slide(0, 1, false, 0, "Agent")?;
    let result = query::query(&draft, "slide[2] > shape[text=changed]")?;
    assert_eq!(result["matches"].as_array().unwrap().len(), 1);
    assert_ne!(result["matches"][0]["id"], id);
    assert_eq!(result["orderVersion"], draft.order_version);
    Ok(())
}
#[test]
fn slide_names_round_trip_without_changing_slide_text_or_copy_identity() -> Result<()> {
    let temp = tempfile::tempdir()?;
    let file = temp.path().join("页面名称.pptx");
    let checkpoint = temp.path().join("草稿.json");
    let mut draft = Draft::create(&file)?;
    draft.insert_text_box(0, 0, None, "正文保持原样".into(), "用户")?;
    draft.save()?;
    let original = fs::read(&file)?;
    let mut draft = Draft::open(&file)?;
    let first = draft.deck.slides[0].id.clone();
    let name = "Q4 / 复盘 & '核对' \"草稿\"";
    dispatch(
        &mut draft,
        json!({"op":"renameSlide","path":"/slide[1]","name":name,"version":0}),
        false,
    )?;
    let batch = draft.rev;
    assert!(draft.rename_slide(&first, "旧请求", 0, "Agent").is_err());
    let hits = query::query(&draft, "slide[name~=Q4]")?;
    assert_eq!(hits["matches"][0]["id"], first);
    assert_eq!(hits["matches"][0]["nameVersion"], batch);
    draft.insert_slide(0, 1, false, draft.order_version, "用户")?;
    draft.insert_slide(0, 2, true, draft.order_version, "用户")?;
    let names = |d: &Draft| {
        d.deck
            .slides
            .iter()
            .map(|s| s.name.clone())
            .collect::<Vec<_>>()
    };
    assert_eq!(names(&draft), [name, name, ""]);
    assert_eq!(fs::read(&file)?, original);
    draft.checkpoint(&checkpoint)?;
    let mut draft = Draft::open(&file)?;
    draft.recover(&checkpoint)?;
    assert_eq!(names(&draft), [name, name, ""]);
    draft.undo(batch, false)?;
    assert_eq!(names(&draft), ["", name, ""]);
    draft.undo(batch, true)?;
    draft.save()?;
    let mut reopened = Draft::open(&file)?;
    assert_eq!(names(&reopened), [name, name, ""]);
    assert_eq!(reopened.deck.slides[0].shapes[0].text, "正文保持原样");
    let next = reopened.deck.slides[1].id.clone();
    reopened.rename_slide(&next, "", 0, "Agent")?;
    reopened.save()?;
    assert_eq!(names(&Draft::open(&file)?), [name, "", ""]);
    Ok(())
}

#[test]
fn slide_visibility_survives_copies_recovery_and_native_save() -> Result<()> {
    let temp = tempfile::tempdir()?;
    let file = temp.path().join("放映可见性.pptx");
    let checkpoint = temp.path().join("草稿.json");
    Draft::create(&file)?.save()?;
    let initial = fs::read(&file)?;
    let mut draft = Draft::open(&file)?;
    let first = draft.deck.slides[0].id.clone();
    dispatch(
        &mut draft,
        json!({"op":"setSlideVisibility","path":"/slide[1]","version":0,"hidden":true}),
        false,
    )?;
    let edit = draft.rev;
    assert!(draft.deck.slides[0].hidden_in_show);
    assert!(
        draft
            .set_slide_visibility(&first, false, 0, "Agent")
            .is_err()
    );
    draft.insert_slide(0, 1, false, draft.order_version, "用户")?;
    draft.insert_slide(0, 2, true, draft.order_version, "用户")?;
    let visibility = |draft: &Draft| {
        draft
            .deck
            .slides
            .iter()
            .map(|s| s.hidden_in_show)
            .collect::<Vec<_>>()
    };
    assert_eq!(visibility(&draft), [true, true, false]);
    assert!(
        dispatch(
            &mut draft,
            json!({"op":"setSlideVisibility","path":"/slide[1]","version":edit,"hidden":false}),
            false,
        )
        .is_err()
    );
    assert_eq!(fs::read(&file)?, initial);
    draft.checkpoint(&checkpoint)?;
    let mut recovered = Draft::open(&file)?;
    recovered.recover(&checkpoint)?;
    assert_eq!(visibility(&recovered), [true, true, false]);
    recovered.undo(edit, false)?;
    assert_eq!(visibility(&recovered), [false, true, false]);
    recovered.undo(edit, true)?;
    recovered.save()?;
    assert_eq!(visibility(&Draft::open(&file)?), [true, true, false]);
    recovered.checkpoint(&checkpoint)?;
    let mut reopened = Draft::open(&file)?;
    reopened.recover(&checkpoint)?;
    reopened.undo(edit, false)?;
    reopened.save()?;
    assert_eq!(visibility(&Draft::open(&file)?), [false, true, false]);
    Ok(())
}

#[test]
fn nested_selectors_resolve_cells_and_chart_series_in_the_live_draft() -> Result<()> {
    let temp = tempfile::tempdir()?;
    let path = temp.path().join("查询对象.pptx");
    Draft::create(&path)?.save()?;
    let original = fs::read(&path)?;
    let mut draft = Draft::open(&path)?;
    let table = draft.insert_table(
        0,
        0,
        None,
        pptx::TableSpec {
            data: vec![vec!["计划".into(), "已完成 > 70%".into()]],
            rows: Some(1),
            cols: Some(2),
            ..Default::default()
        },
        "用户",
    )?;
    let chart_id = draft.insert_chart(0, 0, None, pptx::chart::ChartRequest::default(), "用户")?;
    let chart = draft.shape(&chart_id)?.chart.as_ref().unwrap();
    let name = chart.data.series[0].name.clone();
    let query = |draft: &Draft, selector| -> Result<Vec<Value>> {
        Ok(query::query(draft, selector)?["matches"]
            .as_array()
            .unwrap()
            .clone())
    };
    let found = query(
        &draft,
        r#"slide[1] > table[width>1px][1] > cell[text~="> 70%"]"#,
    )?;
    assert_eq!(found.len(), 1);
    let hit = &found[0];
    assert_eq!(hit["id"], format!("{table}/cell[1,2]"));
    let result = get_path(&draft, hit["path"].as_str().unwrap())?;
    assert_eq!(result["text"], hit["text"]);
    assert_eq!(result["version"], hit["version"]);
    draft.set(
        "Agent",
        &[edit(
            hit["id"].as_str().unwrap(),
            hit["version"].as_u64().unwrap(),
            "验收完成",
        )],
    )?;
    assert!(query(&draft, "table > cell:contains(70%)")?.is_empty());
    assert_eq!(query(&draft, "slide[1] > cell[2][text=验收完成]")?.len(), 1);

    let path_of = |hit: &Value| hit["path"].as_str().unwrap().to_owned();
    let selector = format!("slide[1] > chart[1] > series[1][name=\"{name}\"]");
    let found = query(&draft, &selector)?;
    assert_eq!(found.len(), 1);
    let stable = path_of(&found[0]);
    assert!(stable.ends_with("/series[@id=0]"));
    assert_eq!(
        query(&draft, "slide[1] > chart > series[@id=0]")?[0]["path"],
        stable
    );
    let chart = get_path(&draft, &stable)?;
    assert_eq!(chart["object"], chart_id);
    assert_eq!(chart["id"], 0);
    assert_eq!(chart["version"], found[0]["version"]);
    assert!(query(&draft, "slide[2] > chart > series")?.is_empty());
    for invalid in [
        "slide[1] > table > series",
        "chart > series > cell",
        "cell[0]",
        "slide[1] >",
    ] {
        assert!(query(&draft, invalid).is_err(), "{invalid}");
    }
    assert_eq!(fs::read(&path)?, original);
    draft.save()?;
    let reopened = Draft::open(&path)?;
    assert_eq!(get_path(&reopened, &stable)?["object"], chart_id);
    assert_eq!(query(&reopened, "cell:text")?.len(), 2);
    Ok(())
}

#[test]
fn ordinal_read_resolves_to_a_stable_draft_object() -> Result<()> {
    let t = fixture()?;
    let mut d = Draft::open(&t.path().join("demo.pptx"))?;
    let shape = get_path(&d, "/slide[1]/shape[2]")?;
    d.set("Agent", &[edit(shape["id"].as_str().unwrap(), 0, "新标题")])?;
    assert_eq!(get_path(&d, "/slide[1]")?["shapes"][1]["text"], "新标题");
    let q = dispatch(
        &mut d,
        json!({"op":"query","selector":"shape:contains(新标)"}),
        false,
    )?;
    assert_eq!(q["matches"].as_array().unwrap().len(), 1);
    assert_eq!(q["matches"][0]["path"], "/slide[1]/shape[2]");
    assert_eq!(
        get_path(&d, "/slide[1]/shape[@id=2]")?["id"],
        q["matches"][0]["id"]
    );
    assert!((length_px("2.54cm")? - 96.).abs() < 1e-8);
    assert_eq!(length_px("2")?, 2. / 9525.);
    for bad in [
        "/slide[0]",
        "/slide[2]",
        "/slide[1]/shape[0]",
        "/slide[1]/shape[2]/run[1]",
    ] {
        assert!(get_path(&d, bad).is_err());
    }
    Ok(())
}

#[test]
fn connector_selector_keeps_original_shape_ordinals_and_uses_stable_ids() -> Result<()> {
    use document::GeometryKind;
    let temp = tempfile::tempdir()?;
    let path = temp.path().join("connectors.pptx");
    let mut draft = Draft::create(&path)?;
    let shape = draft.insert_shape(0, 0, None, GeometryKind::Ellipse.into(), "用户")?;
    let connector = draft.insert_shape(0, 0, None, GeometryKind::Line.into(), "用户")?;
    assert_eq!(get_path(&draft, "/slide[1]/shape[1]")?["id"], shape);
    assert_eq!(get_path(&draft, "/slide[1]/shape[2]")?["id"], connector);
    assert_eq!(get_path(&draft, "/slide[1]/connector[1]")?["id"], connector);
    assert!(get_path(&draft, "/slide[1]/connector[2]").is_err());

    let found = query::query(&draft, "slide[1] > connector")?;
    assert_eq!(found["matches"].as_array().unwrap().len(), 1);
    let selector = found["matches"][0]["path"].as_str().unwrap();
    assert!(selector.contains("/connector[@id="));
    assert_eq!(get_path(&draft, selector)?["id"], connector);

    draft.save()?;
    let mut reopened = Draft::open(&path)?;
    assert_eq!(get_path(&reopened, selector)?["id"], connector);
    let original = fs::read(&path)?;
    dispatch(
        &mut reopened,
        json!({"op":"removeObject","path":selector,"object":connector,"version":0}),
        false,
    )?;
    assert!(get_path(&reopened, selector).is_err());
    assert_eq!(get_path(&reopened, "/slide[1]/shape[1]")?["id"], shape);
    assert_eq!(fs::read(&path)?, original);
    let mut reopened = Draft::open(&path)?;
    dispatch(
        &mut reopened,
        json!({"op":"groupObjects","path":"/slide[1]","shapes":format!("/slide[1]/shape[1],{selector}"),"version":0}),
        false,
    )?;
    assert_eq!(
        get_path(&reopened, "/slide[1]/group[1]/connector[1]")?["id"],
        connector
    );
    reopened.save()?;
    let saved_group = Draft::open(&path)?;
    assert_eq!(
        get_path(&saved_group, "/slide[1]/group[1]/connector[1]")?["id"],
        connector
    );
    Ok(())
}

#[test]
fn pie_series_is_readable_and_editable_by_sparse_native_id() -> Result<()> {
    let temp = tempfile::tempdir()?;
    let path = temp.path().join("pie.pptx");
    let mut draft = Draft::create(&path)?;
    let request = pptx::chart::ChartRequest {
        kind: document::ChartKind::Pie,
        ..Default::default()
    };
    let id = draft.insert_chart(0, 0, None, request, "用户")?;
    let number = document::object_number(&id).unwrap();
    let chart = format!("/slide[1]/chart[@id={number}]");
    assert_eq!(
        get_path(&draft, &format!("{chart}/series[@id=0]"))?["id"],
        0
    );
    draft.save()?;

    let mut source = zip::ZipArchive::new(Cursor::new(fs::read(&path)?))?;
    let mut fixture = ZipWriter::new(Cursor::new(Vec::new()));
    let mut replaced = false;
    for index in 0..source.len() {
        let mut entry = source.by_index(index)?;
        if !entry.is_file() {
            continue;
        }
        let name = entry.name().to_owned();
        let mut contents = Vec::new();
        entry.read_to_end(&mut contents)?;
        if name.starts_with("ppt/charts/") && name.ends_with(".xml") {
            let xml = String::from_utf8(contents)?;
            let changed = xml.replacen(r#"<c:idx val="0"/>"#, r#"<c:idx val="17"/>"#, 1);
            replaced |= changed != xml;
            contents = changed.into_bytes();
        }
        fixture.start_file(name, SimpleFileOptions::default())?;
        fixture.write_all(&contents)?;
    }
    assert!(replaced);
    fs::write(&path, fixture.finish()?.into_inner())?;
    let mut reopened = Draft::open(&path)?;
    let selector = format!("{chart}/series[@id=17]");
    let series = get_path(&reopened, &selector)?;
    assert_eq!(series["id"], 17);
    assert_eq!(series["index"], 1);
    assert_eq!(series["values"], json!([4.0, 6.0, 5.0]));
    assert!(series["color"].is_null());
    assert_eq!(get_path(&reopened, &format!("{chart}/series[1]"))?, series);
    assert_eq!(
        get_path(&reopened, &format!("{chart}/series[@name=系列 1]"))?,
        series
    );
    assert!(get_path(&reopened, &format!("{chart}/series[@id=0]")).is_err());
    assert_eq!(series["object"], id);
    let original = fs::read(&path)?;
    let edit = json!({"op":"setChartSeries","path":selector,"object":id,
        "version":series["version"],"properties":{"name":"评审后:金额","values":"6,,8"}});
    let saved_version = dispatch(&mut reopened, edit.clone(), false)?["rev"]
        .as_u64()
        .unwrap();
    assert_eq!(fs::read(&path)?, original);
    assert_eq!(
        get_path(&reopened, &selector)?["values"],
        json!([6., null, 8.])
    );
    assert!(dispatch(&mut reopened, edit, false).is_err());
    reopened.undo(saved_version, false)?;
    assert_eq!(get_path(&reopened, &selector)?["values"], series["values"]);
    reopened.undo(saved_version, true)?;
    reopened.save()?;
    let series = get_path(&Draft::open(&path)?, &selector)?;
    assert_eq!(series["id"], 17);
    assert_eq!(series["name"], "评审后:金额");
    assert_eq!(series["values"], json!([6., null, 8.]));
    Ok(())
}

#[test]
fn chart_series_bubble_data_writes_atomically_to_selected_series() -> Result<()> {
    let temp = tempfile::tempdir()?;
    let path = temp.path().join("bubble.pptx");
    let mut draft = Draft::create(&path)?;
    draft.insert_chart(
        0,
        0,
        None,
        pptx::chart::ChartRequest {
            kind: document::ChartKind::Bubble,
            ..Default::default()
        },
        "用户",
    )?;
    draft.save()?;
    let mut draft = Draft::open(&path)?;
    let other = "/slide[1]/chart[1]/series[1]";
    let selector = "/slide[1]/chart[1]/series[2]";
    let initial_other = get_path(&draft, other)?;
    let initial_target = get_path(&draft, selector)?;
    let edit = |properties| {
        json!({"op":"setChartSeries","path":selector,
        "object":initial_target["object"],"version":initial_target["version"],"properties":properties})
    };
    assert!(
        dispatch(
            &mut draft,
            edit(json!({"x":"1,2,3","bubbleSize":"9,16"})),
            false
        )
        .is_err()
    );
    assert_eq!(get_path(&draft, selector)?, initial_target);
    dispatch(
        &mut draft,
        edit(json!({"x":"7,8,9","bubbleSize":"4,9,16"})),
        false,
    )?;
    draft.save()?;
    let saved = Draft::open(&path)?;
    assert_eq!(get_path(&saved, other)?, initial_other);
    let updated = get_path(&saved, selector)?;
    assert_eq!(updated["xValues"], json!([7., 8., 9.]));
    assert_eq!(updated["bubbleSizes"], json!([4., 9., 16.]));
    assert_eq!(updated["values"], initial_target["values"]);
    Ok(())
}

#[test]
fn chart_series_style_and_data_share_an_atomic_undo_batch() -> Result<()> {
    let temp = tempfile::tempdir()?;
    let path = temp.path().join("line-series.pptx");
    let mut draft = Draft::create(&path)?;
    draft.insert_chart(
        0,
        0,
        None,
        pptx::chart::ChartRequest {
            kind: document::ChartKind::Line,
            ..Default::default()
        },
        "用户",
    )?;
    draft.save()?;
    let mut draft = Draft::open(&path)?;
    let original = fs::read(&path)?;
    let first = "/slide[1]/chart[1]/series[@id=0]";
    let second = "/slide[1]/chart[1]/series[@id=1]";
    let first_before = get_path(&draft, first)?;
    let before = get_path(&draft, second)?;
    let mut edit = json!({"op":"setChartSeries","path":second,"object":before["object"],
        "version":before["version"],"properties":{"name":"本期","color":"225588",
        "marker":"diamond","markerSize":"11","markerColor":"114477","smooth":"true"}});
    assert!(dispatch(&mut draft, edit.clone(), false).is_err());
    edit["styleVersion"] = json!(111);
    assert!(dispatch(&mut draft, edit.clone(), false).is_err());
    assert_eq!(get_path(&draft, second)?, before);
    edit["styleVersion"] = before["styleVersion"].clone();
    let edit = dispatch(&mut draft, edit, false)?;
    let updated = get_path(&draft, second)?;
    assert_eq!(updated["name"], "本期");
    assert_eq!(updated["color"], "#225588");
    assert_eq!(
        updated["marker"],
        json!({"symbol":"diamond","size":11,"color":"#114477","smooth":true})
    );
    assert_eq!(fs::read(&path)?, original);
    let batch = edit["rev"].as_u64().unwrap();
    draft.undo(batch, false)?;
    assert_eq!(get_path(&draft, second)?["name"], before["name"]);
    assert_eq!(get_path(&draft, second)?["marker"], before["marker"]);
    draft.undo(batch, true)?;
    draft.save()?;
    let saved = Draft::open(&path)?;
    assert_eq!(get_path(&saved, first)?, first_before);
    let reopened = get_path(&saved, second)?;
    assert_eq!(reopened["name"], updated["name"]);
    assert_eq!(reopened["color"], updated["color"]);
    assert_eq!(reopened["marker"], updated["marker"]);
    Ok(())
}

#[test]
fn chart_series_axis_switch_targets_one_combination_line() -> Result<()> {
    let temp = tempfile::tempdir()?;
    let path = temp.path().join("combination-series.pptx");
    let mut draft = Draft::create(&path)?;
    let request: pptx::chart::ChartRequest = serde_json::from_value(json!({
        "columnCount":1, "secondarySeries":[3]
    }))?;
    draft.insert_chart(0, 0, None, request, "用户")?;
    draft.save()?;
    let mut draft = Draft::open(&path)?;
    let column = "/slide[1]/chart[1]/series[1]";
    let line = "/slide[1]/chart[1]/series[2]";
    let existing = "/slide[1]/chart[1]/series[3]";
    let edit = |path| {
        json!({"op":"setChartSeries","path":path,
        "version":0,"properties":{"secondaryAxis":"true","dataLabels.numFmt":"0.0%",
            "dataLabels.separator":" / "}})
    };
    assert_eq!(get_path(&draft, line)?["secondaryAxis"], false);
    assert!(dispatch(&mut draft, edit(column), false).is_err());
    dispatch(&mut draft, edit(line), false)?;
    draft.save()?;
    let reopened = Draft::open(&path)?;
    assert!(get_path(&reopened, column)?["secondaryAxis"].is_null());
    assert_eq!(get_path(&reopened, line)?["secondaryAxis"], true);
    assert_eq!(get_path(&reopened, existing)?["secondaryAxis"], true);
    let settings = &get_path(&reopened, line)?["dataLabels"]["settings"];
    assert_eq!(
        settings["numberFormat"],
        json!({"code":"0.0%","sourceLinked":false})
    );
    assert_eq!(settings["separator"], " / ");
    assert!(get_path(&reopened, existing)?["dataLabels"].is_null());
    Ok(())
}

#[test]
fn chart_axis_subpath_updates_only_the_selected_scatter_axis() -> Result<()> {
    let temp = tempfile::tempdir()?;
    let file = temp.path().join("scatter-axis.pptx");
    let mut draft = Draft::create(&file)?;
    let id = draft.insert_chart(
        0,
        0,
        None,
        pptx::chart::ChartRequest {
            kind: document::ChartKind::Scatter,
            ..Default::default()
        },
        "用户",
    )?;
    draft.save()?;
    let mut draft = Draft::open(&file)?;
    let original = fs::read(&file)?;
    let category = "/slide[1]/chart[1]/axis[@role=category]";
    let value = "/slide[1]/chart[1]/axis[@role=value]";
    let before_y = get_path(&draft, value)?;
    let edit = |properties| {
        json!({"op":"setChartAxis","path":category,
        "object":id,"version":0,"properties":properties})
    };
    assert!(
        dispatch(
            &mut draft,
            edit(json!({"title":"不能部分写入","min":"20","max":"5"})),
            false
        )
        .is_err()
    );
    assert_eq!(get_path(&draft, category)?["title"], "");
    let request = edit(json!({"title":"日期序号","min":"2","max":"20",
        "majorUnit":"2","axisOrientation":"maxMin","majorGridlines":"true","format":"0.0"}));
    dispatch(&mut draft, request.clone(), false)?;
    assert!(dispatch(&mut draft, request, false).is_err());
    assert_eq!(get_path(&draft, value)?["min"], before_y["min"]);
    assert_eq!(get_path(&draft, value)?["axisOrientation"], "minMax");
    assert_eq!(fs::read(&file)?, original);
    draft.save()?;
    let saved = Draft::open(&file)?;
    let x = get_path(&saved, category)?;
    assert_eq!(x["title"], "日期序号");
    assert_eq!(
        [&x["min"], &x["max"], &x["majorUnit"]],
        [&json!(2.), &json!(20.), &json!(2.)]
    );
    assert_eq!(x["axisOrientation"], "maxMin");
    assert_eq!(x["majorGridlines"], true);
    assert_eq!(x["format"], "0.0");
    assert_eq!(get_path(&saved, value)?, before_y);
    assert!(get_path(&saved, "/slide[1]/chart[1]/axis[@role=value2]").is_err());
    Ok(())
}

#[test]
fn chart_axis_subpath_reads_and_writes_secondary_value_axis() -> Result<()> {
    let temp = tempfile::tempdir()?;
    let file = temp.path().join("secondary-axis.pptx");
    let mut draft = Draft::create(&file)?;
    let request: pptx::chart::ChartRequest = serde_json::from_value(json!({"columnCount":1,
        "secondarySeries":[2]}))?;
    draft.insert_chart(0, 0, None, request, "用户")?;
    draft.save()?;
    let mut draft = Draft::open(&file)?;
    let value = "/slide[1]/chart[1]/axis[@role=value]";
    let secondary = "/slide[1]/chart[1]/axis[@role=value2]";
    let before = get_path(&draft, value)?;
    let target = get_path(&draft, secondary)?;
    dispatch(
        &mut draft,
        json!({"op":"setChartAxis","path":secondary,"object":target["object"],
        "version":target["version"],"properties":{"axisMin":"-5","axisMax":"15","majorUnit":"5",
        "title":"次轴","axisNumFmt":"0.0","dispUnits":"thousands"}}),
        false,
    )?;
    draft.save()?;
    let saved = Draft::open(&file)?;
    assert_eq!(get_path(&saved, value)?, before);
    let changed = get_path(&saved, secondary)?;
    assert_eq!(changed["title"], "次轴");
    assert_eq!(changed["min"], -5.0);
    assert_eq!(changed["max"], 15.0);
    assert_eq!(changed["majorUnit"], 5.0);
    assert_eq!(changed["format"], "0.0");
    assert_eq!(changed["dispUnits"], "thousands");
    Ok(())
}

#[test]
fn display_units_round_trip_without_scaling_chart_data() -> Result<()> {
    let temp = tempfile::tempdir()?;
    let file = temp.path().join("units.pptx");
    let mut draft = Draft::create(&file)?;
    let request: pptx::chart::ChartRequest = serde_json::from_value(json!({
        "axisOptions":{"displayUnit":"millions"}
    }))?;
    let id = draft.insert_chart(0, 0, None, request, "用户")?;
    draft.save()?;
    let mut draft = Draft::open(&file)?;
    let initial = fs::read(&file)?;
    let chart = "/slide[1]/chart[1]";
    let axis = "/slide[1]/chart[1]/axis[@role=value]";
    assert_eq!(get_path(&draft, axis)?["dispUnits"], "millions");
    let data = get_path(&draft, chart)?["chart"]["data"].clone();
    let edit = json!({"op":"setChartAxis","path":axis,"object":id,"version":0,
        "properties":{"dispUnits":"250"}});
    dispatch(&mut draft, edit, false)?;
    assert_eq!(get_path(&draft, axis)?["dispUnits"], 250.0);
    assert_eq!(fs::read(&file)?, initial);
    draft.save()?;
    let mut saved = Draft::open(&file)?;
    assert_eq!(get_path(&saved, axis)?["dispUnits"], 250.0);
    assert_eq!(get_path(&saved, chart)?["chart"]["data"], data);
    dispatch(
        &mut saved,
        json!({"op":"setChartAxis","path":axis,"version":0,
        "properties":{"dispUnits":"none"}}),
        false,
    )?;
    saved.save()?;
    let saved = Draft::open(&file)?;
    assert!(get_path(&saved, axis)?["dispUnits"].is_null());
    assert_eq!(get_path(&saved, chart)?["chart"]["data"], data);
    Ok(())
}

#[test]
fn chart_ex_funnel_round_trips_shared_draft_and_workbook() -> Result<()> {
    let dir = tempfile::tempdir()?;
    let file = dir.path().join("funnel.pptx");
    let mut draft = Draft::create(&file)?;
    let request = serde_json::from_value(json!({
        "kind":"funnel", "title":"Pipeline",
        "data":{"categories":["First","Next","Last"], "series":{"1":{"name":"Stages","values":[90,null,28]}}},
        "funnelOptions":{"funnelGap":0.12,"funnelPointFillEdits":{"2":"C26B22"}}
    }))?;
    let id = draft.insert_chart(0, 0, None, request, "用户")?;
    draft.save().context("保存新建漏斗图")?;
    let baseline = fs::read(&file)?;
    let mut package = zip::ZipArchive::new(Cursor::new(&baseline))?;
    let rels = package
        .file_names()
        .find(|name| name.starts_with("ppt/charts/_rels/chart-"))
        .context("缺少漏斗图部件关系")?
        .to_owned();
    let mut chart_rels = String::new();
    package.by_name(&rels)?.read_to_string(&mut chart_rels)?;
    assert!(chart_rels.contains("/chartStyle") && chart_rels.contains("/chartColorStyle"));
    assert!(
        package
            .file_names()
            .any(|name| name.starts_with("ppt/charts/style-"))
    );
    assert!(
        package
            .file_names()
            .any(|name| name.starts_with("ppt/charts/colors-"))
    );
    let mut draft = Draft::open(&file)?;
    let chart = draft.shape(&id)?.chart.as_ref().unwrap();
    assert_eq!(chart.kind, document::ChartKind::Funnel);
    assert!(chart.can_edit_data && !chart.can_edit_series_structure);
    assert_eq!(chart.style.funnel_gap, Some(0.12));
    draft.set("用户", &[
        Change { object: id.clone(), property: document::Field::ChartStyle, version: chart.style_version,
            text: json!({"title":"Changed","colors":["#33AACC"],"chartFill":"EFF2F4","funnelCategoryLabels":false,
                "funnelPointFillEdits":{"2":"auto","1":"AA3344"},"dataLabels":["value","category"]}).to_string() },
        Change { object: id.clone(), property: document::Field::ChartData, version: chart.version,
            text: json!({"categories":["First","Between","Last"],"series":{"1":{"name":"Updated","values":[100,55,null]}}}).to_string() },
    ])?;
    let checkpoint = dir.path().join("draft.json");
    draft.checkpoint(&checkpoint)?;
    assert_eq!(baseline, fs::read(&file)?);
    let mut draft = Draft::open(&file)?;
    draft.recover(&checkpoint)?;
    draft.save().context("保存修改后的漏斗图")?;
    let draft = Draft::open(&file)?;
    let chart = draft.shape(&id)?.chart.as_ref().unwrap();
    assert_eq!(chart.style.title, "Changed");
    assert_eq!(chart.style.colors, ["#33AACC"]);
    assert_eq!(chart.style.funnel_category_labels, Some(false));
    assert!(chart.style.funnel_point_fills.contains_key(&1));
    assert!(!chart.style.funnel_point_fills.contains_key(&2));
    assert_eq!(chart.style.data_labels.chart.settings.category, Some(true));
    assert_eq!(chart.data.series[0].values, [Some(100.), Some(55.), None]);
    assert_eq!(chart.data.series[0].name, "Updated");
    assert_eq!(chart.data.categories[1], "Between");
    Ok(())
}

#[test]
fn chart_ex_waterfall_round_trips_data_totals_roles_and_shared_draft() -> Result<()> {
    let dir = tempfile::tempdir()?;
    let path = dir.path().join("waterfall.pptx");
    let mut draft = Draft::create(&path)?;
    let request = serde_json::from_value(json!({
        "kind":"waterfall","title":"Bridge",
        "data":{"categories":["Open","Add","Loss","End"],"series":{"1":{"name":"Flow","values":[25,15,-50,-10]}}},
        "waterfallOptions":{"waterfallTotals":[0,3],"waterfallRoleFillEdits":{"increase":"226644"}},
        "labelOptions":{"dataLabels":["value"]}
    }))?;
    let id = draft.insert_chart(0, 0, None, request, "用户")?;
    draft.save().context("保存新建瀑布图")?;
    let original = fs::read(&path)?;
    let mut draft = Draft::open(&path)?;
    let chart = draft.shape(&id)?.chart.as_ref().unwrap();
    assert!(chart.can_edit_data && !chart.can_edit_series_structure);
    assert_eq!(chart.style.waterfall.as_ref().unwrap().totals, [0, 3]);
    assert_eq!(chart.style.legend.as_deref(), Some("t"));
    assert_eq!(
        chart.style.data_labels.chart.settings.position.as_deref(),
        Some("outEnd")
    );
    draft.set("用户", &[
        Change { object: id.clone(), property: document::Field::ChartStyle, version: chart.style_version,
            text: json!({"title":"Changed","waterfallTotals":[3,1],"waterfallConnectors":false,"waterfallGapWidth":0.8,
                "waterfallValueLabels":false,"gridlines":false,"axisMin":-40,"axisMax":120,"majorUnit":20,
                "legend":"l","labelPos":"inEnd","waterfallRoleFillEdits":{"increase":"auto","total":"102045"},
                "waterfallPointFillEdits":{"0":"CC6111"}}).to_string() },
        Change { object: id.clone(), property: document::Field::ChartData, version: chart.version,
            text: json!({"series":{"1":{"name":"Updated","values":[25,15,null,-5]}}}).to_string() },
    ])?;
    let checkpoint = dir.path().join("draft.json");
    draft.checkpoint(&checkpoint)?;
    assert_eq!(original, fs::read(&path)?);
    let mut draft = Draft::open(&path)?;
    draft.recover(&checkpoint)?;
    draft.save().context("保存修改后的瀑布图")?;
    let draft = Draft::open(&path)?;
    let chart = draft.shape(&id)?.chart.as_ref().unwrap();
    let model = chart.style.waterfall.as_ref().unwrap();
    assert_eq!(
        chart.data.series[0].values,
        [Some(25.), Some(15.), None, Some(-5.)]
    );
    assert_eq!(model.totals, [1, 3]);
    assert_eq!(model.gap_width, 0.8);
    assert!(!model.connectors && !model.value_labels);
    assert_eq!(chart.style.legend.as_deref(), Some("l"));
    assert_eq!(
        chart.style.data_labels.chart.settings.position.as_deref(),
        Some("inEnd")
    );
    assert_eq!(chart.style.bounds, [Some(-40.), Some(120.)]);
    assert_eq!(chart.style.major_unit, Some(20.));
    assert!(!chart.style.gridlines);
    assert!(model.point_fills.contains_key(&0));
    assert!(!model.role_fills.contains_key("increase"));
    assert!(matches!(
        model.role_fills.get("total"),
        Some(document::ChartFill::Paint(paint)) if paint.color.as_deref() == Some("#102045")
    ));
    Ok(())
}

#[test]
fn waterfall_cli_inlines_categories_and_validates_terminal_total_modes() -> Result<()> {
    let model = |total: &[&str]| {
        let mut args: Vec<String> = [
            "add",
            "/slide[1]",
            "--type",
            "chart",
            "--prop",
            "data=Bridge:Open:120,Cost:-30,Missing:,Close:999",
            "--prop",
            "chartType=wf",
        ]
        .into_iter()
        .map(str::to_owned)
        .collect();
        for value in total {
            args.extend(["--prop".into(), (*value).into()]);
        }
        super::parse_chart_request(&args)?
            .model()
            .map(|inserted| inserted.model)
    };
    let automatic = model(&["waterfallTotal=true"])?;
    assert_eq!(
        automatic.data.categories,
        ["Open", "Cost", "Missing", "Close"]
    );
    assert_eq!(
        automatic.data.series[0].values,
        [Some(120.), Some(-30.), None, Some(90.)]
    );
    assert_eq!(automatic.style.waterfall.unwrap().totals, [0, 3]);
    let directional = model(&["waterfallTotal=false"])?;
    assert_eq!(directional.data.series[0].values[3], Some(999.));
    assert_eq!(directional.style.waterfall.unwrap().totals, [0]);
    let explicit = model(&["waterfallTotals=2"])?;
    assert_eq!(explicit.data.series[0].values[3], Some(999.));
    assert_eq!(explicit.style.waterfall.unwrap().totals, [1]);
    assert!(model(&["waterfallTotal=true", "waterfallTotals=1,4"]).is_err());
    Ok(())
}

#[test]
fn chart_ex_hierarchy_preserves_styled_nodes_when_workbook_paths_move() -> Result<()> {
    for kind in ["treemap", "sunburst"] {
        let dir = tempfile::tempdir()?;
        let path = dir.path().join(format!("{kind}.pptx"));
        let mut draft = Draft::create(&path)?;
        let request = serde_json::from_value(json!({
            "kind":kind,"title":"Groups",
            "hierarchyPaths":[["North","Common","Shared"],["North","Common","Growth"],["South","Common","Shared"],["South","Other","Tail"]],
            "data":{"series":{"1":{"name":"Amount","values":[56,24,28,4]}}},
            "labelOptions":{"dataLabels":["category"],"labelPos":"center"},
            "colors":["#225577","#AA6C33"]
        }))?;
        let id = draft.insert_chart(0, 0, None, request, "用户")?;
        draft.save().with_context(|| format!("保存新建 {kind}"))?;
        let original = fs::read(&path)?;
        let mut draft = Draft::open(&path)?;
        let chart = draft.shape(&id)?.chart.as_ref().unwrap();
        assert!(chart.can_edit_data && !chart.can_edit_series_structure);
        assert_eq!(
            chart.style.hierarchy.as_ref().unwrap().palette,
            ["#225577", "#AA6C33"]
        );
        let leaf = |chart: &document::Chart| {
            chart
                .data
                .hierarchy_nodes
                .iter()
                .find(|node| node.path == ["South", "Common", "Shared"])
                .unwrap()
                .index
        };
        let previous = leaf(chart);
        draft.set(
            "用户",
            &[Change {
                object: id.clone(),
                property: document::Field::ChartStyle,
                version: chart.style_version,
                text: json!({"hierarchyPointFillEdits":{previous.to_string():"B754A7"},
                "areaFillEdits":{"0":"119944"},"colors":["#335588","#BB6D44","#7F3033"]})
                .to_string(),
            }],
        )?;
        let chart = draft.shape(&id)?.chart.as_ref().unwrap();
        let mut paths = chart.data.hierarchy_paths.clone().unwrap();
        paths[1][0] = "New North".into();
        draft.set("用户", &[Change { object:id.clone(), property:document::Field::ChartData,
            version:chart.version, text:json!({"hierarchyPaths":paths,"series":{"1":{"name":"Amount","values":[56,20,28,4]}}}).to_string() }])?;
        let chart = draft.shape(&id)?.chart.as_ref().unwrap();
        let next = leaf(chart);
        assert_ne!(previous, next);
        assert!(
            chart
                .style
                .hierarchy
                .as_ref()
                .unwrap()
                .point_fills
                .contains_key(&next)
        );
        draft.set(
            "用户",
            &[Change {
                object: id.clone(),
                property: document::Field::ChartStyle,
                version: chart.style_version,
                text: json!({"title":"Changed"}).to_string(),
            }],
        )?;
        let checkpoint = dir.path().join("draft.json");
        draft.checkpoint(&checkpoint)?;
        assert_eq!(original, fs::read(&path)?);
        let mut draft = Draft::open(&path)?;
        draft.recover(&checkpoint)?;
        draft
            .save()
            .with_context(|| format!("保存编辑后的 {kind}"))?;
        let draft = Draft::open(&path)?;
        let chart = draft.shape(&id)?.chart.as_ref().unwrap();
        assert_eq!(chart.style.title, "Changed");
        assert_eq!(chart.data.hierarchy_paths.as_ref().unwrap(), &paths);
        assert_eq!(
            chart.data.series[0].values,
            [Some(56.), Some(20.), Some(28.), Some(4.)]
        );
        assert!(
            matches!(chart.style.hierarchy.as_ref().unwrap().point_fills.get(&leaf(chart)),
            Some(document::ChartFill::Paint(paint)) if paint.color.as_deref() == Some("#B754A7"))
        );
        let hierarchy = chart.style.hierarchy.as_ref().unwrap();
        assert_eq!(hierarchy.palette, ["#335588", "#BB6D44", "#7F3033"]);
        assert!(matches!(&hierarchy.series_fill,
            Some(document::ChartFill::Paint(paint)) if paint.color.as_deref() == Some("#119944")));
    }
    Ok(())
}

#[test]
fn chart_series_removal_keeps_native_ids_and_workbook_and_can_undo_after_save() -> Result<()> {
    let temp = tempfile::tempdir()?;
    let file = temp.path().join("series-structure.pptx");
    let checkpoint = temp.path().join("draft.json");
    let mut draft = Draft::create(&file)?;
    let request: pptx::chart::ChartRequest = serde_json::from_value(json!({
        "hiddenLegendEntries":[1],
        "data":{"series":{"1":{"name":"原计划","values":[120,150,180]},
                          "2":{"name":"原完成","values":[88,102,110]}}},
        "colors":["#334455","#116644"]
    }))?;
    let chart = draft.insert_chart(0, 0, None, request, "用户")?;
    draft.save()?;
    let original = fs::read(&file)?;
    let workbook = |bytes: &[u8]| -> Result<Vec<u8>> {
        let mut archive = zip::ZipArchive::new(Cursor::new(bytes))?;
        let name = archive
            .file_names()
            .find(|name| name.starts_with("ppt/embeddings/") && name.ends_with(".xlsx"))
            .context("缺少内嵌工作簿")?
            .to_owned();
        let mut data = Vec::new();
        archive.by_name(&name)?.read_to_end(&mut data)?;
        Ok(data)
    };
    let mut draft = Draft::open(&file)?;
    let first = "/slide[1]/chart[1]/series[@id=0]";
    let retained = "/slide[1]/chart[1]/series[@id=1]";
    let before = get_path(&draft, retained)?;
    let remove =
        |path, version| json!({"op":"removeObject","path":path,"object":chart,"version":version});
    assert!(dispatch(&mut draft, remove(first, 99), false).is_err());
    let deleted = dispatch(&mut draft, remove(first, 0), false)?["rev"]
        .as_u64()
        .unwrap();
    assert!(get_path(&draft, first).is_err());
    assert!(dispatch(&mut draft, remove(retained, deleted), false).is_err());
    assert_eq!(get_path(&draft, retained)?["index"], 1);
    assert_eq!(get_path(&draft, retained)?["color"], before["color"]);
    assert_eq!(fs::read(&file)?, original);
    draft.save()?;
    let trimmed = fs::read(&file)?;
    assert_eq!(workbook(&original)?, workbook(&trimmed)?);
    draft.checkpoint(&checkpoint)?;
    let mut reopened = Draft::open(&file)?;
    reopened.recover(&checkpoint)?;
    assert!(get_path(&reopened, first).is_err());
    let current = get_path(&reopened, retained)?;
    assert_eq!(current["id"], before["id"]);
    assert_eq!(current["values"], before["values"]);
    reopened.undo(deleted, false)?;
    assert_eq!(get_path(&reopened, first)?["name"], "原计划");
    reopened.undo(deleted, true)?;
    let target = get_path(&reopened, retained)?;
    dispatch(
        &mut reopened,
        json!({"op":"setChartSeries","path":retained,"object":chart,
        "version":target["version"],"properties":{"values":"95,105,115"}}),
        false,
    )?;
    reopened.save()?;
    let saved = Draft::open(&file)?;
    assert_eq!(
        get_path(&saved, retained)?["values"],
        json!([95., 105., 115.])
    );
    assert!(get_path(&saved, first).is_err());
    Ok(())
}

#[test]
fn chart_category_and_series_can_be_appended_in_same_draft() -> Result<()> {
    let temp = tempfile::tempdir()?;
    let file = temp.path().join("append-category.pptx");
    let checkpoint = temp.path().join("append-category.json");
    let mut source = Draft::create(&file)?;
    let id = source.insert_chart(0, 0, None, pptx::chart::ChartRequest::default(), "用户")?;
    source.save()?;
    let original = fs::read(&file)?;
    let mut draft = Draft::open(&file)?;
    let first = draft.shape(&id)?.chart.clone().context("missing chart")?;
    draft.set(
        "用户",
        &[Change {
            object: id.clone(),
            property: document::Field::ChartData,
            version: first.version,
            text: json!({"appendCategory":"四月"}).to_string(),
        }],
    )?;
    let batch = draft.rev;
    let current = draft.shape(&id)?.chart.as_ref().context("missing chart")?;
    assert_eq!(
        current.data.categories.last().map(String::as_str),
        Some("四月")
    );
    let extra = draft.add_chart_series(
        &id,
        document::ChartSeriesSeed {
            name: "第三组".into(),
            values: vec![Some(3.), None, Some(5.), Some(41.)],
            x: None,
            bubble_size: None,
            group: None,
        },
        draft.rev,
        "用户",
    )?;
    let series_batch = draft.rev;
    assert_eq!(fs::read(&file)?, original);
    draft.save()?;
    draft.checkpoint(&checkpoint)?;

    let mut reopened = Draft::open(&file)?;
    reopened.recover(&checkpoint)?;
    let chart = reopened
        .shape(&id)?
        .chart
        .as_ref()
        .context("missing chart")?;
    assert_eq!(
        chart.data.categories.last().map(String::as_str),
        Some("四月")
    );
    assert_eq!(chart.series_ids.last(), Some(&Some(extra)));
    assert_eq!(
        chart.data.series.last().unwrap().values.last(),
        Some(&Some(41.))
    );
    reopened.undo(series_batch, false)?;
    reopened.undo(batch, false)?;
    reopened.save()?;
    let final_draft = Draft::open(&file)?;
    assert_eq!(
        final_draft
            .shape(&id)?
            .chart
            .as_ref()
            .context("missing chart")?
            .data,
        first.data
    );
    Ok(())
}

#[test]
fn chart_series_append_writes_independent_workbook_column_and_can_be_undone_after_save()
-> Result<()> {
    let temp = tempfile::tempdir()?;
    let file = temp.path().join("append-series.pptx");
    let checkpoint = temp.path().join("append-series.json");
    let mut draft = Draft::create(&file)?;
    let id = draft.insert_chart(0, 0, None, pptx::chart::ChartRequest::default(), "用户")?;
    draft.save()?;
    let original = fs::read(&file)?;
    let worksheet = |bytes: &[u8]| -> Result<String> {
        let mut archive = zip::ZipArchive::new(Cursor::new(bytes))?;
        let name = archive
            .file_names()
            .find(|name| name.starts_with("ppt/embeddings/") && name.ends_with(".xlsx"))
            .context("缺少内嵌工作簿")?
            .to_owned();
        let mut workbook = Vec::new();
        archive.by_name(&name)?.read_to_end(&mut workbook)?;
        let mut workbook = zip::ZipArchive::new(Cursor::new(workbook))?;
        let mut xml = String::new();
        workbook
            .by_name("xl/worksheets/sheet1.xml")?
            .read_to_string(&mut xml)?;
        Ok(xml)
    };
    let mut draft = Draft::open(&file)?;
    let chart = "/slide[1]/chart[1]";
    let existing = get_path(&draft, &format!("{chart}/series[@id=1]"))?;
    let command = |values| {
        json!({"op":"addChartSeries","path":chart,"object":id,
        "version":0,"series":{"name":"第三组","values":values}})
    };
    assert!(dispatch(&mut draft, command(json!([12])), false).is_err());
    let state = dispatch(&mut draft, command(json!([12, null, 18])), false)?;
    let batch = state["rev"].as_u64().unwrap();
    let number = state["insertedSeries"].as_u64().unwrap();
    let selector = format!("{chart}/series[@id={number}]");
    assert_eq!(
        get_path(&draft, &selector)?["values"],
        json!([12., null, 18.])
    );
    assert_eq!(fs::read(&file)?, original);
    draft.save()?;
    let xml = worksheet(&fs::read(&file)?)?;
    assert!(xml.contains(r#"r="D1" t="inlineStr""#) && xml.contains(">第三组</t>"));
    assert!(xml.contains(r#"r="D2"><v>12</v>"#));
    assert!(xml.contains(r#"r="D4"><v>18</v>"#));
    draft.checkpoint(&checkpoint)?;
    let mut reopened = Draft::open(&file)?;
    reopened.recover(&checkpoint)?;
    assert_eq!(
        get_path(&reopened, &format!("{chart}/series[@id=1]"))?["values"],
        existing["values"]
    );
    reopened.undo(batch, false)?;
    assert!(get_path(&reopened, &selector).is_err());
    reopened.save()?;
    assert_eq!(worksheet(&fs::read(&file)?)?, worksheet(&original)?);
    reopened.undo(batch, true)?;
    assert_eq!(get_path(&reopened, &selector)?["name"], "第三组");
    Ok(())
}

#[test]
fn xy_series_structure_round_trips_through_the_embedded_workbook() -> Result<()> {
    let temp = tempfile::tempdir()?;
    for kind in [document::ChartKind::Scatter, document::ChartKind::Bubble] {
        let file = temp.path().join(format!("{kind:?}.pptx"));
        let mut draft = Draft::create(&file)?;
        let id = draft.insert_chart(
            0,
            0,
            None,
            pptx::chart::ChartRequest {
                kind,
                ..Default::default()
            },
            "用户",
        )?;
        draft.save()?;
        let original = fs::read(&file)?;
        let mut draft = Draft::open(&file)?;
        let old = draft.shape(&id)?.chart.clone().unwrap();
        let count = old.data.categories.len();
        let x = vec![Some(1.5); count];
        let y = vec![Some(42.); count];
        let sizes = (kind == document::ChartKind::Bubble).then(|| vec![Some(7.); count]);
        let number = draft.add_chart_series(
            &id,
            document::ChartSeriesSeed {
                name: "新系列".into(),
                values: y.clone(),
                x: Some(x.clone()),
                bubble_size: sizes.clone(),
                group: None,
            },
            0,
            "Agent",
        )?;
        assert_eq!(fs::read(&file)?, original);
        draft.save()?;
        let mut reopened = Draft::open(&file)?;
        let chart = reopened.shape(&id)?.chart.as_ref().unwrap();
        assert_eq!(chart.series_ids.last(), Some(&Some(number)));
        assert_eq!(chart.data.series.last().unwrap().values, y);
        assert_eq!(chart.data.x_values.as_ref().unwrap().last(), Some(&x));
        assert_eq!(
            chart
                .data
                .bubble_sizes
                .as_ref()
                .and_then(|sizes| sizes.last()),
            sizes.as_ref()
        );
        assert_eq!(&chart.data.series[..old.data.series.len()], old.data.series);
        let mut shared = chart.clone();
        shared.style.scatter.as_mut().unwrap().x_groups[1] = 0;
        let coordinates = shared.data.x_values.as_mut().unwrap();
        coordinates[1] = coordinates[0].clone();
        shared.remove_series(0)?;
        let groups = &shared.style.scatter.as_ref().unwrap().x_groups;
        assert_eq!(groups[0], 0);
        assert_eq!(groups.last(), Some(&(groups.len() - 1)));
        reopened.remove_chart_series(&id, 0, 0, "用户")?;
        reopened.save()?;
        let reopened = Draft::open(&file)?;
        let chart = reopened.shape(&id)?.chart.as_ref().unwrap();
        assert_eq!(chart.series_ids.last(), Some(&Some(number)));
        assert_eq!(chart.data.x_values.as_ref().unwrap().last(), Some(&x));
        assert_eq!(
            chart
                .data
                .bubble_sizes
                .as_ref()
                .and_then(|sizes| sizes.last()),
            sizes.as_ref()
        );
    }
    Ok(())
}

#[test]
fn doughnut_ring_structure_preserves_category_legend_and_other_ring_style() -> Result<()> {
    let temp = tempfile::tempdir()?;
    let file = temp.path().join("doughnut.pptx");
    let mut draft = Draft::create(&file)?;
    let id = draft.insert_chart(
        0,
        0,
        None,
        pptx::chart::ChartRequest {
            kind: document::ChartKind::Doughnut,
            colors: vec!["235586".into(), "C65B36".into()],
            hidden_legend_entries: vec![0],
            ..Default::default()
        },
        "用户",
    )?;
    draft.save()?;
    let original = fs::read(&file)?;
    let mut draft = Draft::open(&file)?;
    let old = draft.shape(&id)?.chart.clone().unwrap();
    let baseline = old.style.radial.as_ref().unwrap();
    let number = draft.add_chart_series(
        &id,
        document::ChartSeriesSeed {
            name: "新增圆环".into(),
            values: vec![Some(12.); old.data.categories.len()],
            x: None,
            bubble_size: None,
            group: None,
        },
        0,
        "Agent",
    )?;
    assert_eq!(fs::read(&file)?, original);
    draft.save()?;
    let mut reopened = Draft::open(&file)?;
    let chart = reopened.shape(&id)?.chart.as_ref().unwrap();
    let radial = chart.style.radial.as_ref().unwrap();
    assert_eq!(chart.series_ids.last(), Some(&Some(number)));
    assert_eq!(chart.style.hidden_legend_entries, [0]);
    assert_eq!(radial.slice_colors.last(), Some(&baseline.slice_colors[0]));
    reopened.remove_chart_series(&id, 0, 0, "用户")?;
    reopened.save()?;
    let reopened_chart = Draft::open(&file)?.shape(&id)?.chart.clone().unwrap();
    let radial = reopened_chart.style.radial.as_ref().unwrap();
    assert_eq!(
        radial.slice_colors,
        [
            baseline.slice_colors[1].clone(),
            baseline.slice_colors[0].clone()
        ]
    );
    assert_eq!(reopened_chart.style.hidden_legend_entries, [0]);
    assert_eq!(reopened_chart.series_ids, [old.series_ids[1], Some(number)]);
    assert_eq!(reopened_chart.data.series[0], old.data.series[1]);
    draft.undo(1, false)?;
    assert_eq!(
        draft.shape(&id)?.chart.as_ref().unwrap().style.radial,
        old.style.radial
    );
    Ok(())
}

#[test]
fn combination_series_can_add_and_remove_without_losing_remaining_axes() -> Result<()> {
    let temp = tempfile::tempdir()?;
    let file = temp.path().join("combination.pptx");
    let mut draft = Draft::create(&file)?;
    let id = draft.insert_chart(
        0,
        0,
        None,
        pptx::chart::ChartRequest {
            column_count: Some(1),
            ..Default::default()
        },
        "用户",
    )?;
    draft.save()?;
    let original = fs::read(&file)?;
    let mut draft = Draft::open(&file)?;
    assert!(draft.remove_chart_series(&id, 0, 0, "Agent").is_err());
    let number = draft.add_chart_series(
        &id,
        document::ChartSeriesSeed {
            name: "次轴预测".into(),
            values: vec![Some(12.), None, Some(18.)],
            x: None,
            bubble_size: None,
            group: Some(document::ChartSeriesGroup::SecondaryLine),
        },
        0,
        "Agent",
    )?;
    assert_eq!(fs::read(&file)?, original);
    draft.save()?;
    let mut reopened = Draft::open(&file)?;
    let chart = reopened.shape(&id)?.chart.as_ref().unwrap();
    let combo = chart.style.combination.as_ref().unwrap();
    assert_eq!(chart.series_ids.last(), Some(&Some(number)));
    assert!(!combo.line_uses_secondary_axis(0));
    assert!(combo.line_uses_secondary_axis(1));
    reopened.remove_chart_series(&id, 1, 0, "用户")?;
    reopened.save()?;
    let mut reopened = Draft::open(&file)?;
    let chart = reopened.shape(&id)?.chart.as_ref().unwrap();
    let combo = chart.style.combination.as_ref().unwrap();
    assert_eq!(chart.series_ids.last(), Some(&Some(number)));
    assert_eq!(chart.data.series[1].values, [Some(12.), None, Some(18.)]);
    assert!(combo.line_uses_secondary_axis(0));
    assert!(combo.secondary_lines.is_none());
    assert!(reopened.remove_chart_series(&id, 1, 0, "用户").is_err());
    let primary = reopened.add_chart_series(
        &id,
        document::ChartSeriesSeed {
            name: "主轴实绩".into(),
            values: vec![Some(2.), Some(4.), Some(8.)],
            x: None,
            bubble_size: None,
            group: Some(document::ChartSeriesGroup::Line),
        },
        0,
        "Agent",
    )?;
    reopened.remove_chart_series(&id, 1, 1, "用户")?;
    reopened.save()?;
    let final_chart = Draft::open(&file)?.shape(&id)?.chart.clone().unwrap();
    assert_eq!(final_chart.series_ids.last(), Some(&Some(primary)));
    assert!(
        final_chart
            .style
            .combination
            .unwrap()
            .secondary_axis
            .is_none()
    );
    Ok(())
}

fn edit(id: &str, version: u64, text: &str) -> Change {
    Change {
        property: document::Field::Text,
        object: id.into(),
        version,
        text: text.into(),
    }
}

#[test]
fn title_orientation_can_override_and_restore_layout_default() -> Result<()> {
    use document::{Field, TextBodyOrientation};
    let fixture = fixture_with(
        r#"<p:sp xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main">
        <p:nvSpPr><p:cNvPr id="3"/><p:nvPr><p:ph type="title"/></p:nvPr></p:nvSpPr>
        <p:spPr><a:xfrm><a:off x="0" y="0"/><a:ext cx="952500" cy="952500"/></a:xfrm></p:spPr>
        <p:txBody><a:bodyPr/><a:p><a:r><a:t>标题</a:t></a:r></a:p></p:txBody></p:sp>"#,
    )?;
    let file = fixture.path().join("demo.pptx");
    let mut draft = Draft::open(&file)?;
    let id = "ppt/slides/x.xml#3";
    let set = |draft: &mut Draft, text: &str| {
        let version = draft.shape(id)?.text_orientation_version;
        draft.set(
            "用户",
            &[Change {
                object: id.into(),
                property: Field::TextOrientation,
                version,
                text: text.into(),
            }],
        )
    };
    assert_eq!(draft.shape(id)?.text_orientation_value(), "inherit");
    set(&mut draft, "horz")?;
    draft.save()?;
    let slot = Draft::open(&file)?.shape(id)?.placeholder.clone().unwrap();
    assert_eq!(
        slot.local_text_orientation,
        Some(TextBodyOrientation::Horizontal)
    );
    set(&mut draft, "inherit")?;
    draft.save()?;
    let reopened = Draft::open(&file)?;
    assert_eq!(reopened.shape(id)?.text_orientation_value(), "inherit");
    assert_eq!(reopened.shape(id)?.text, "标题");
    Ok(())
}

#[test]
fn previous_placeholder_axis_history_survives_new_frame_edits() -> Result<()> {
    let fixture = fixture_with(
        r#"<p:sp xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main">
        <p:nvSpPr><p:cNvPr id="3"/><p:nvPr><p:ph type="title"/></p:nvPr></p:nvSpPr>
        <p:spPr><a:xfrm><a:off x="0" y="0"/><a:ext cx="952500" cy="952500"/></a:xfrm></p:spPr>
        <p:txBody><a:bodyPr/><a:p><a:r><a:t>标题</a:t></a:r></a:p></p:txBody></p:sp>"#,
    )?;
    let file = fixture.path().join("demo.pptx");
    let checkpoint = fixture.path().join("axis-history.json");
    let mut draft = Draft::open(&file)?;
    let id = "ppt/slides/x.xml#3";
    let change = |property, version, text: &str| Change {
        property,
        version,
        object: id.into(),
        text: text.into(),
    };
    draft.set("用户", &[change(document::Field::X, 0, "80")])?;
    draft.checkpoint(&checkpoint)?;
    let mut legacy: Value = serde_json::from_reader(fs::File::open(&checkpoint)?)?;
    legacy["changes"] = json!([change(document::Field::X, 1, "80")]);
    legacy["history"][0]["values"] = json!([[id, "x", "0", "80"]]);
    serde_json::to_writer(fs::File::create(&checkpoint)?, &legacy)?;

    let mut draft = Draft::open(&file)?;
    draft.recover(&checkpoint)?;
    assert_eq!(draft.shape(id)?.x, 80.);
    let version = draft.shape(id)?.placeholder.as_ref().unwrap().frame_version;
    draft.set("Agent", &[change(document::Field::Y, version, "30")])?;
    assert!(draft.undo(1, false).is_err());
    draft.undo(2, false)?;
    draft.undo(1, false)?;
    assert_eq!(draft.shape(id)?.x, 0.);
    draft.undo(1, true)?;
    draft.save()?;
    let reopened = Draft::open(&file)?;
    assert_eq!([reopened.shape(id)?.x, reopened.shape(id)?.y], [80., 0.]);
    Ok(())
}

#[test]
fn shared_draft_conflict_undo_and_explicit_save() -> Result<()> {
    let temp = fixture()?;
    let path = temp.path().join("demo.pptx");
    let original = fs::read(&path)?;
    let mut d = Draft::open(&path)?;
    let (a, b) = ("ppt/slides/x.xml#1", "ppt/slides/x.xml#2");
    d.set("Agent", &[edit(a, 0, "变长 & <标题>")])?;
    d.set("用户", &[edit(b, 0, "独立编辑")])?;
    assert!(
        d.set("Agent", &[edit(b, 2, "不应写入"), edit(a, 0, "过时")])
            .is_err()
    );
    assert_eq!(d.shape(b)?.text, "独立编辑");
    d.undo(1, false)?;
    assert_eq!(d.shape(a)?.text, "甲");
    assert_eq!(d.shape(b)?.text, "独立编辑");
    d.undo(1, true)?;
    assert!(dispatch(&mut d, json!({"op":"save"}), false).is_err());
    assert_eq!(fs::read(&path)?, original);
    d.save()?;
    let saved = Draft::open(&path)?;
    assert_eq!(saved.shape(a)?.text, "变长 & <标题>");
    assert_eq!(saved.shape(b)?.text, "独立编辑");
    let mut z = zip::ZipArchive::new(Cursor::new(fs::read(&path)?))?;
    let mut prop = String::new();
    z.by_name("docProps/custom.xml")?
        .read_to_string(&mut prop)?;
    assert_eq!(prop, "<custom>属性</custom>");
    Ok(())
}
#[test]
fn external_write_preserves_disk_and_draft() -> Result<()> {
    let t = fixture()?;
    let p = t.path().join("demo.pptx");
    let mut d = Draft::open(&p)?;
    d.set("用户", &[edit("ppt/slides/x.xml#1", 0, "新值")])?;
    fs::write(&p, b"external")?;
    d.prepare_file_fingerprint();
    assert!(d.save().is_err());
    assert_eq!(fs::read(p)?, b"external");
    assert!(!d.edits().is_empty());
    Ok(())
}
#[test]
fn invalid_geometry_batch_keeps_original_bounds_and_history() -> Result<()> {
    let t = fixture()?;
    let mut d = Draft::open(&t.path().join("demo.pptx"))?;
    let id = d.deck.slides[0].shapes[0].id.clone();
    let x = d.shape(&id)?.x;
    let batch = |object: &str, width: &str| {
        json!({"op":"set","path":"/slide[1]/shape[1]","changes":[
            {"object":object,"property":"x","version":0,"text":"240"},
            {"object":object,"property":"width","version":0,"text":width}
        ]})
    };
    for bad in ["0", "NaN", "-1", "bad"] {
        assert!(dispatch(&mut d, batch(&id, bad), false).is_err());
    }
    assert!(dispatch(&mut d, batch("other-id", "200"), false).is_err());
    assert_eq!(d.shape(&id)?.x, x);
    assert!(d.history.is_empty());
    assert!(d.edits().is_empty());
    dispatch(&mut d, batch(&id, "200"), false)?;
    d.set("用户", &[edit(&id, 0, "移动后改字")])?;
    d.undo(1, false)?;
    assert_eq!(d.shape(&id)?.x, x);
    assert_eq!(d.shape(&id)?.text, "移动后改字");
    Ok(())
}
#[test]
fn recovering_unsaved_edits_preserves_undo_and_checks_source() -> Result<()> {
    let t = fixture()?;
    let p = t.path().join("demo.pptx");
    let snapshot = t.path().join("draft.json");
    let mut d = Draft::open(&p)?;
    let id = "ppt/slides/x.xml#1";
    d.set("Agent", &[edit(id, 0, "待保存")])?;
    d.checkpoint(&snapshot)?;
    let mut reopened = Draft::open(&p)?;
    reopened.recover(&snapshot)?;
    assert_eq!(reopened.shape(id)?.text, "待保存");
    reopened.undo(1, false)?;
    assert!(reopened.edits().is_empty());
    d.save()?;
    assert!(Draft::open(&p)?.recover(&snapshot).is_err());
    Ok(())
}
#[test]
fn draft_conflict_preserves_matching_version_and_restores_an_independent_copy() -> Result<()> {
    let t = fixture()?;
    let path = t.path().join("demo.pptx");
    let checkpoint = t.path().join("draft.json");
    let copy = t.path().join("recovered.pptx");
    let object = "ppt/slides/x.xml#1";
    let mut editor = Draft::open(&path)?;
    editor.set("用户", &[edit(object, 0, "先前已保存的版本")])?;
    editor.save()?;
    let version = editor.shape(object)?.version;
    editor.set("用户", &[edit(object, version, "旧草稿中的文字")])?;
    editor.checkpoint(&checkpoint)?;
    let mut external = Draft::open(&path)?;
    external.set("用户", &[edit(object, 0, "磁盘上的新版")])?;
    external.save()?;
    let original = fs::read(&path)?;
    let conflicts = draft::DraftConflicts::new(&checkpoint);
    let mut latest = Draft::open(&path)?;
    conflicts.recover_on_open(&mut latest)?;
    assert_eq!(latest.shape(object)?.text, "磁盘上的新版");
    assert!(!latest.dirty() && !checkpoint.exists());
    let entries = conflicts.list()?;
    let id = Uuid::parse_str(entries[0]["id"].as_str().unwrap())?;
    assert_eq!(conflicts.details(id, &latest.path)?["canRestore"], true);
    assert!(conflicts.restore_copy(id, &latest.path, &path).is_err());
    conflicts.restore_copy(id, &latest.path, &copy)?;
    assert_eq!(Draft::open(&copy)?.shape(object)?.text, "旧草稿中的文字");
    assert!(conflicts.restore_copy(id, &latest.path, &copy).is_err());
    assert_eq!(fs::read(&path)?, original);

    latest.set("用户", &[edit(object, 0, "新版人工修改")])?;
    latest.checkpoint(&checkpoint)?;
    assert_eq!(conflicts.list()?, entries);
    let mut reopened = Draft::open(&path)?;
    conflicts.recover_on_open(&mut reopened)?;
    assert_eq!(reopened.shape(object)?.text, "新版人工修改");
    reopened.save()?;
    conflicts.clear_after_save()?;
    assert_eq!(conflicts.list()?, json!([]));
    assert!(copy.exists());
    Ok(())
}

#[test]
fn legacy_draft_conflict_without_original_still_shows_the_text_changes() -> Result<()> {
    let t = fixture()?;
    let path = t.path().join("demo.pptx");
    let checkpoint = t.path().join("draft.json");
    let object = "ppt/slides/x.xml#1";
    let mut old = Draft::open(&path)?;
    old.set("用户", &[edit(object, 0, "历史文字")])?;
    old.checkpoint(&checkpoint)?;
    let mut snapshot: Value = serde_json::from_slice(&fs::read(&checkpoint)?)?;
    fs::remove_file(checkpoint.with_extension(format!("{}.original", snapshot["fingerprint"].as_str().unwrap())))?;
    snapshot.as_object_mut().unwrap().remove("has_unsaved_edits");
    fs::write(&checkpoint, serde_json::to_vec(&snapshot)?)?;
    let mut external = Draft::open(&path)?;
    external.set("用户", &[edit(object, 0, "已被外部更新")])?;
    external.save()?;
    let mut latest = Draft::open(&path)?;
    let conflicts = draft::DraftConflicts::new(&checkpoint);
    conflicts.recover_on_open(&mut latest)?;
    let entries = conflicts.list()?;
    let id = Uuid::parse_str(entries[0]["id"].as_str().unwrap())?;
    let details = conflicts.details(id, &latest.path)?;
    assert_eq!(details["canRestore"], false);
    assert!(details["changes"].as_array().unwrap().iter().any(|change| change["text"] == "历史文字"));
    assert!(conflicts.restore_copy(id, &latest.path, &t.path().join("missing.pptx")).is_err());
    assert_eq!(conflicts.list()?, entries);
    Ok(())
}
#[test]
#[ignore = "需要提供真实《项目复盘.pptx》样本及独立的验证输出目录"]
fn real_roundtrip() -> Result<()> {
    let base = PathBuf::from(env::var("AAW_PPT_FIXTURES")?);
    let out = PathBuf::from(env::var("AAW_PPT_RESULTS")?);
    fs::create_dir_all(&out)?;
    let name = "项目复盘.pptx";
    let p = out.join(name);
    ensure!(!p.exists(), "验证副本已存在");
    fs::copy(base.join(name), &p)?;
    let original = fs::read(&p)?;
    let mut d = Draft::open(&p)?;
    assert_eq!(d.deck.slides.len(), 3);
    let id = d.deck.slides[1]
        .shapes
        .iter()
        .find(|s| s.text == "本周交付")
        .context("找不到第二页标题")?
        .id
        .clone();
    let geometry = json!({"op":"set","path":"/slide[2]/shape[2]","changes":[
        {"object":id,"property":"x","text":"120","version":0},{"object":id,"property":"y","text":"156","version":0},
        {"object":id,"property":"width","text":"720","version":0},{"object":id,"property":"height","text":"84","version":0}]});
    d.set("Agent", &[edit(&id, 0, "本周已完成交付")])?;
    dispatch(&mut d, geometry.clone(), false)?;
    assert!(dispatch(&mut d, geometry, false).is_err());
    d.undo(2, false)?;
    d.undo(2, true)?;
    let color = Change {
        property: document::Field::Color,
        ..edit(&id, 0, "#123456")
    };
    d.set("用户", &[color])?;
    d.undo(1, false)?;
    assert_eq!(d.shape(&id)?.color, "#123456");
    d.undo(1, true)?;
    let movement = json!({"op":"move","path":"/slide[2]","to":1,"version":0});
    let moved = dispatch(&mut d, movement.clone(), false)?;
    assert_eq!(moved["deck"]["slides"][0]["shapes"][1]["id"], id);
    assert!(dispatch(&mut d, movement, false).is_err());
    let move_id = d.order_version;
    d.undo(move_id, false)?;
    assert!(!d.order_changed());
    d.undo(move_id, true)?;
    assert!(dispatch(&mut d,json!({"op":"set","path":"/slide[2]/shape[2]","changes":[{"object":"","property":"text","version":0,"text":"错误页面"}]}),false).is_err());
    let backup = out.join("order-pptx.json");
    d.checkpoint(&backup)?;
    let mut recovery = Draft::open(&p)?;
    recovery.recover(&backup)?;
    assert_eq!(recovery.deck.slides[0].id, d.deck.slides[0].id);
    assert_eq!(recovery.order_version, d.order_version);
    recovery.undo(move_id, false)?;
    assert!(!recovery.order_changed());
    assert_eq!(fs::read(&p)?, original);
    d.save()?;
    let reopened = Draft::open(&p)?;
    assert_eq!(reopened.deck.slides[0].shapes[1].id, id);
    assert_eq!(reopened.shape(&id)?.text, "本周已完成交付");
    let shape = reopened.shape(&id)?;
    assert_eq!(
        [shape.x, shape.y, shape.w, shape.h],
        [120., 156., 720., 84.]
    );
    assert_eq!(reopened.shape(&id)?.color, "#123456");
    let rotated_path = out.join("旋转后.pptx");
    fs::copy(&p, &rotated_path)?;
    let mut rotated = Draft::open(&rotated_path)?;
    let angle = Change {
        property: document::Field::Rotation,
        ..edit(&id, 0, "-285")
    };
    rotated.set("用户", std::slice::from_ref(&angle))?;
    assert_eq!(rotated.shape(&id)?.rotation, 75.);
    assert!(rotated.set("Agent", &[angle]).is_err());
    rotated.undo(1, false)?;
    assert_eq!(rotated.shape(&id)?.rotation, 0.);
    rotated.undo(1, true)?;
    assert_eq!(fs::read(&rotated_path)?, fs::read(&p)?);
    rotated.save()?;
    let reopened_angle = Draft::open(&rotated_path)?;
    assert_eq!(reopened_angle.shape(&id)?.rotation, 75.);
    let deletion_path = out.join("删除后.pptx");
    fs::copy(&p, &deletion_path)?;
    let mut deletion = Draft::open(&deletion_path)?;
    let deleted = deletion.deck.slides[0].id.clone();
    deletion.set("用户", &[edit(&id, 0, "删除前的修改")])?;
    let remove = json!({"op":"remove","path":"/slide[1]","version":0});
    dispatch(&mut deletion, remove.clone(), false)?;
    let batch = deletion.rev;
    assert!(dispatch(&mut deletion, remove, false).is_err());
    assert!(deletion.shape(&id).is_err());
    assert_eq!(fs::read(&p)?, fs::read(&deletion_path)?);
    deletion.save()?;
    assert_eq!(Draft::open(&deletion_path)?.deck.slides.len(), 2);
    let bytes = fs::read(&deletion_path)?;
    let z = zip::ZipArchive::new(Cursor::new(bytes))?;
    assert!(z.index_for_name(&deleted).is_none());
    let checkpoint = out.join("delete-pptx.json");
    deletion.checkpoint(&checkpoint)?;
    let mut restored = Draft::open(&deletion_path)?;
    restored.recover(&checkpoint)?;
    restored.undo(batch, false)?;
    assert_eq!(restored.shape(&id)?.text, "删除前的修改");
    restored.save()?;
    assert_eq!(
        Draft::open(&deletion_path)?.shape(&id)?.text,
        "删除前的修改"
    );
    restored.undo(batch, true)?;
    restored.save()?;
    Ok(())
}
#[test]
#[ignore = "由 test:presentation-perf 指定独立样本目录"]
fn build_history_perf_fixtures() -> Result<()> {
    let root = PathBuf::from(std::env::var_os("AAW_SLIDES_PERF_DIR").context("缺少性能测试目录")?);
    // 保持每页复杂度和当前画布一致，单独测量分隔栏拖动随总页数增长的开销。
    let divider = root.join("divider.pptx");
    let mut sample = Draft::create(&divider)?;
    for i in 0..20 {
        sample.insert_text_box_with_frame(
            0, sample.order_version, None, format!("交付进度 {i}"),
            ([Some(32. + 215. * (i % 4) as f64), Some(40. + 80. * (i / 4) as f64),
              Some(180.), Some(48.)], false), "用户",
        )?;
    }
    sample.insert_shape(0, sample.order_version, None, document::GeometryKind::Triangle.into(), "用户")?;
    sample.save()?;
    for pages in [3, 30, 100] {
        let mut deck = Draft::open(&divider)?;
        for i in deck.deck.slides.len()..pages {
            deck.insert_slide(0, i, false, deck.order_version, "用户")?;
        }
        deck.save()?;
        fs::copy(&divider, root.join(format!("divider-{pages}.pptx")))?;
    }
    for (count, pages) in [(83, 3), (286, 1)] {
        let dir = root.join(count.to_string());
        fs::create_dir(&dir)?;
        let file = dir.join("sample.pptx");
        let mut draft = Draft::create(&file)?;
        for index in 1..pages {
            draft.insert_slide(0, index, true, draft.order_version, "用户")?;
        }
        // 保留足够的同页对象，让整页重绘也反映在点击到下一帧的时间里。
        for index in 0..48 {
            let x = 16. + 150. * (index % 6) as f64;
            let y = 12. + 40. * (index / 6) as f64;
            draft.insert_text_box_with_frame(
                0, draft.order_version, None, format!("汇报指标 {index}"),
                ([Some(x), Some(y), Some(140.), Some(32.)], false), "用户",
            )?;
        }
        draft.insert_text_box_with_frame(
            0, draft.order_version, None, "跨倍率排版 PowerPoint 123 测试文字".into(),
            ([Some(740.), Some(350.), Some(156.), Some(152.)], false), "用户",
        )?;
        for kind in [document::GeometryKind::Triangle, document::GeometryKind::Elbow3] {
            draft.insert_shape(0, draft.order_version, None, kind.into(), "用户")?;
        }
        draft.insert_table(0, draft.order_version, None, pptx::TableSpec {
            x: Some(16.), y: Some(350.),
            data: vec![vec!["进度".into(); 6]; 3],
            ..Default::default()
        }, "用户")?;
        draft.save()?;
        let mut draft = Draft::open(&file)?;
        let id = draft.deck.slides[0].tables[0].id.clone();
        for index in 0..count {
            let width = 952500 + 9525 * (index % 2);
            draft.change_table(
                &id, draft.table(&id)?.structure_version,
                pptx::TableOp::ResizeColumn { col: 1, width }, "用户",
            )?;
        }
        assert_eq!(draft.history.len(), count as usize);
        draft.checkpoint(&dir.join("history.json"))?;
    }
    Ok(())
}

#[test]
#[ignore = "requires an isolated PPTX benchmark fixture"]
fn profile_open_phases() -> anyhow::Result<()> {
    use sha2::{Digest, Sha256};
    use std::time::Instant;

    let path = std::env::var_os("AAW_PPTX_PROFILE_FIXTURE").expect("provide an isolated PPTX");
    for _ in 0..3 {
        let start = Instant::now();
        let bytes = std::fs::read(&path)?;
        let read_ms = start.elapsed().as_millis();
        let start = Instant::now();
        let deck = crate::document::read(&bytes)?;
        let parse_ms = start.elapsed().as_millis();
        let start = Instant::now();
        let hash = Sha256::digest(&bytes);
        let hash_ms = start.elapsed().as_millis();
        println!(
            "{}",
            serde_json::json!({
                "pages": deck.slides.len(),
                "bytes": bytes.len(),
                "sha256": format!("{hash:x}"),
                "readMs": read_ms,
                "parseMs": parse_ms,
                "hashMs": hash_ms,
            })
        );
    }
    Ok(())
}
#[test]
fn agent_pptx_draft_creation_undo_and_save_copy_require_user_writes() -> Result<()> {
    let work = tempfile::tempdir()?;
    let target = work.path().join("汇报.pptx");
    let copy = work.path().join("汇报副本.pptx");
    let mut draft = Draft::create(&target)?;
    let version = draft.order_version;
    dispatch(
        &mut draft,
        json!({
            "op": "textbox", "path": "/slide[1]", "version": version, "text": "Agent 新增的文字"
        }),
        false,
    )?;
    assert!(!target.exists());
    assert!(dispatch(&mut draft, json!({"op":"save"}), false).is_err());
    let batch = draft.history.last().unwrap().id;
    dispatch(&mut draft, json!({"op":"undo","id":batch}), true)?;
    assert!(
        !draft.deck.slides[0]
            .shapes
            .iter()
            .any(|shape| shape.text == "Agent 新增的文字")
    );
    dispatch(&mut draft, json!({"op":"redo","id":batch}), true)?;
    let rev = draft.rev;
    let export = json!({"op":"saveCopy","path":copy,"version":rev,"autoFitScales":{}});
    assert!(dispatch(&mut draft, export.clone(), false).is_err());
    assert!(!copy.exists());
    dispatch(&mut draft, export.clone(), true)?;
    assert!(!target.exists());
    assert!(dispatch(&mut draft, export, true).is_err());
    dispatch(&mut draft, json!({"op":"save"}), true)?;
    for path in [&target, &copy] {
        assert!(
            Draft::open(path)?.deck.slides[0]
                .shapes
                .iter()
                .any(|shape| shape.text == "Agent 新增的文字")
        );
    }
    Ok(())
}

#[test]
fn textbox_insert_commits_final_frame_and_text_in_one_undo_step() -> Result<()> {
    let work = tempfile::tempdir()?;
    let path = work.path().join("标题.pptx");
    let mut draft = Draft::create(&path)?;
    let rejected = json!({
        "op": "textbox", "path": "/slide[1]", "version": 0,
        "text": "标题", "frame": [100.0, 200.0, 0.0, 150.0],
    });
    assert!(dispatch(&mut draft, rejected, false).is_err());
    assert!(draft.history.is_empty());
    assert!(draft.deck.slides[0].shapes.is_empty());

    let inserted = dispatch(
        &mut draft,
        json!({
            "op": "textbox", "path": "/slide[1]", "version": 0,
            "text": "openEuler GTA 系列项目软件安全扫描汇报", "frame": [100.0, 200.0, 1080.0, 150.0],
            "vertical": true,
        }),
        false,
    )?;
    let id = inserted["insertedObject"].as_str().unwrap();
    let assert_frame = |draft: &Draft| {
        let shape = draft.deck.slides[0]
            .shapes
            .iter()
            .find(|shape| shape.id == id)
            .unwrap();
        assert_eq!(
            [shape.x, shape.y, shape.w, shape.h],
            [100.0, 200.0, 1080.0, 150.0]
        );
        assert_eq!(shape.text, "openEuler GTA 系列项目软件安全扫描汇报");
        assert_eq!(shape.textbox_body.as_ref().unwrap().orientation.native(), "eaVert");
    };
    assert_frame(&draft);
    assert_eq!(draft.history.len(), 1);
    let batch = draft.history[0].id;
    draft.undo(batch, false)?;
    assert!(draft.deck.slides[0].shapes.is_empty());
    draft.undo(batch, true)?;
    assert_frame(&draft);
    assert!(!path.exists());
    draft.save()?;
    assert_frame(&Draft::open(&path)?);
    Ok(())
}

#[test]
fn page_size_is_one_recoverable_edit_for_shapes_groups_and_tables() -> Result<()> {
    let work = tempfile::tempdir()?;
    let path = work.path().join("页面设置.pptx");
    let checkpoint = work.path().join("draft.json");
    let mut draft = Draft::create(&path)?;
    let first = draft.insert_text_box(0, 0, None, "第一项".into(), "用户")?;
    let second = draft.insert_text_box(0, 0, None, "第二项".into(), "用户")?;
    let top = draft.insert_text_box(0, 0, None, "独立标题".into(), "用户")?;
    let pair = [first.as_str(), second.as_str()].map(|id| document::object_number(id).unwrap());
    let group = draft.group_objects(0, draft.rev, &pair, None, "用户")?;
    let table = draft.insert_table(0, 0, None, pptx::TableSpec::default(), "用户")?;
    draft.save()?;
    let original = fs::read(&path)?;
    let [width, height] = [draft.deck.width, draft.deck.height];
    let original_x = draft.shape(&top)?.x;
    let original_extent = draft.table(&table)?.frame_extent;
    let history_len = draft.history.len();
    draft.resize_deck(draft.rev, width / 2., height / 2., true, "用户")?;
    assert_eq!(draft.history.len(), history_len + 1);
    assert_eq!(draft.deck.width, width / 2.);
    assert!((draft.shape(&top)?.x - original_x / 2.).abs() < 1e-4);
    assert!((draft.table(&table)?.frame_extent[0] - original_extent[0] / 2.).abs() < 1e-4);
    assert!(
        draft.deck.slides[0]
            .grouping
            .groups
            .iter()
            .any(|entry| entry.id == group && entry.transform.is_some())
    );
    let batch = draft.rev;
    draft.checkpoint(&checkpoint)?;
    let mut restored = Draft::open(&path)?;
    restored.recover(&checkpoint)?;
    assert_eq!(restored.deck.width, width / 2.);
    restored.undo(batch, false)?;
    assert_eq!(restored.deck.width, width);
    assert_eq!(restored.shape(&top)?.x, original_x);
    restored.undo(batch, true)?;
    assert_eq!(fs::read(&path)?, original);
    restored.save()?;
    let saved = Draft::open(&path)?;
    assert_eq!(saved.deck.width, width / 2.);
    assert!((saved.shape(&top)?.x - original_x / 2.).abs() < 1e-4);
    let mut keep = saved;
    let keep_x = keep.shape(&top)?.x;
    keep.resize_deck(keep.rev, width, height, false, "用户")?;
    assert_eq!(keep.shape(&top)?.x, keep_x);
    Ok(())
}

#[test]
fn import_warning_preserves_opaque_object_and_allows_unrelated_text_edit() -> Result<()> {
    let tmp = tempfile::tempdir()?;
    let path = tmp.path().join("mixed.pptx");
    let mut draft = Draft::create(&path)?;
    draft.insert_text_box(0, 0, None, "Before".into(), "用户")?;
    draft.save()?;
    let slide = "ppt/slides/slide1.xml";
    let original = fs::read(&path)?;
    let mut archive = zip::ZipArchive::new(Cursor::new(&original))?;
    // Glow on a rectangle is now editable. Use an unknown geometry preset
    // to keep exercising the opaque-object protection and byte comparison.
    let opaque = r#"<p:sp><p:nvSpPr><p:cNvPr id="128" name="Unsupported"/><p:cNvSpPr/><p:nvPr/></p:nvSpPr><p:spPr><a:xfrm><a:off x="0" y="0"/><a:ext cx="952500" cy="952500"/></a:xfrm><a:prstGeom prst="futureGeometry"><a:avLst/></a:prstGeom><a:effectLst><a:glow rad="10000"><a:srgbClr val="FF0000"/></a:glow></a:effectLst></p:spPr></p:sp>"#;
    use std::io::Read as _;
    let mut fixture = ZipWriter::new(Cursor::new(Vec::new()));
    for index in 0..archive.len() {
        let mut part = archive.by_index(index)?;
        if part.name() == slide {
            let mut xml = String::new();
            part.read_to_string(&mut xml)?;
            fixture.start_file(slide, SimpleFileOptions::default())?;
            fixture.write_all(xml.replace("</p:spTree>", &format!("{opaque}</p:spTree>")).as_bytes())?;
        } else {
            fixture.raw_copy_file(part)?;
        }
    }
    let original = fixture.finish()?.into_inner();
    fs::write(&path, &original)?;

    let mut draft = Draft::open(&path)?;
    assert_eq!(draft.deck.warnings.len(), 1);
    let blocked = format!("{slide}#128");
    assert!(draft.remove_object(&blocked, draft.rev, "用户").is_err());
    let shape = draft.deck.slides[0].shapes.iter().find(|shape| shape.text == "Before").unwrap();
    draft.replace_text_flow(&shape.id.clone(), 0..6, shape.version, "After", "用户")?;
    assert_eq!(fs::read(&path)?, original);
    draft.save()?;

    let saved = fs::read(&path)?;
    let mut zip = zip::ZipArchive::new(Cursor::new(&saved))?;
    let mut xml = String::new();
    zip.by_name(slide)?.read_to_string(&mut xml)?;
    assert!(xml.contains(opaque));
    let reopened = Draft::open(&path)?;
    assert_eq!(reopened.deck.warnings, draft.deck.warnings);
    assert!(reopened.deck.slides[0].shapes.iter().any(|shape| shape.text == "After"));
    Ok(())
}

#[test]
fn empty_textbox_stroke_uses_white_without_rewriting_source() -> Result<()> {
    let dir = fixture_with(
        r#"<sp><nvSpPr><cNvPr id="7"/><cNvSpPr txBox="1"/></nvSpPr><spPr>
        <a:xfrm><a:off x="0" y="0"/><a:ext cx="100" cy="100"/></a:xfrm>
        <a:prstGeom prst="rect"><a:avLst/></a:prstGeom><a:ln><a:solidFill/></a:ln>
        </spPr><txBody><a:bodyPr/><a:p><a:r><a:t>文字</a:t></a:r></a:p></txBody></sp>"#,
    )?;
    let mut draft = Draft::open(&dir.path().join("demo.pptx"))?;
    let geometry = draft.shape("ppt/slides/x.xml#7")?.geometry.as_ref().context("缺少形状几何")?;
    assert_eq!(geometry.line.as_deref(), Some("#FFFFFF"));
    draft.set("用户", &[edit("ppt/slides/x.xml#7", 0, "已修改")])?;
    draft.save()?;
    let bytes = fs::read(dir.path().join("demo.pptx"))?;
    let mut archive = zip::ZipArchive::new(Cursor::new(bytes))?;
    let mut xml = String::new();
    archive.by_name("ppt/slides/x.xml")?.read_to_string(&mut xml)?;
    assert!(xml.contains("<a:ln><a:solidFill/></a:ln>"));
    Ok(())
}

#[test]
fn automatic_table_rows_survive_text_edits_and_explicit_resize() -> Result<()> {
    for raw in ["0", "-254000"] {
        let temp = fixture_with(&format!(r#"<graphicFrame><cNvPr id="8"/><xfrm><off x="0" y="0"/><ext cx="952500" cy="952500"/></xfrm><tbl><tblGrid><gridCol w="0"/></tblGrid><tr h="{raw}"><tc><txBody><p><r><t>原文</t></r></p></txBody></tc></tr></tbl></graphicFrame>"#))?;
        let file = temp.path().join("demo.pptx");
        let mut draft = Draft::open(&file)?;
        let id = "ppt/slides/x.xml#8";
        let cell = &draft.table(id)?.rows[0][0];
        assert!((cell.w * 0.75 - 16.4).abs() < 0.01 && cell.h > 0.);
        draft.set("用户", &[edit(&cell.id, 0, "改字")])?;
        draft.save()?;
        let mut draft = Draft::open(&file)?;
        let table = draft.table(id)?;
        assert_eq!(table.rows[0][0].text, "改字");
        let xml = &table.native.as_ref().unwrap().xml;
        assert!(xml.contains(r#"h="0""#) && xml.contains(r#"w="208280""#));
        draft.change_table(id, table.structure_version, pptx::TableOp::ResizeRow { row: 1, height: 762000 }, "用户")?;
        draft.save()?;
        let reopened = Draft::open(&file)?;
        assert_eq!(reopened.table(id)?.rows[0][0].h, 80.);
    }
    Ok(())
}

#[test]
fn broken_objects_keep_their_xml_while_a_neighbor_is_edited() -> Result<()> {
    for object in [
        r#"<p:graphicFrame><p:nvGraphicFramePr><p:cNvPr id="8"/></p:nvGraphicFramePr><p:xfrm><a:off x="0" y="0"/><a:ext cx="952500" cy="952500"/></p:xfrm><a:tbl><a:tblGrid/></a:tbl></p:graphicFrame>"#,
        r#"<p:pic><p:nvPicPr><p:cNvPr id="8"/></p:nvPicPr><p:spPr><a:xfrm><a:off x="0" y="0"/><a:ext cx="952500" cy="952500"/></a:xfrm></p:spPr></p:pic>"#,
        r#"<p:sp><p:nvSpPr><p:cNvPr id="8"/></p:nvSpPr><p:spPr><a:xfrm rot="bad"><a:off x="0" y="0"/><a:ext cx="952500" cy="952500"/></a:xfrm></p:spPr></p:sp>"#,
        r#"<p:graphicFrame><p:nvGraphicFramePr><p:cNvPr id="8"/></p:nvGraphicFramePr><p:xfrm><a:off x="0" y="0"/><a:ext cx="952500" cy="952500"/></p:xfrm><a:graphicData><c:chart xmlns:c="http://schemas.openxmlformats.org/drawingml/2006/chart" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships" r:id="rMissing"/></a:graphicData></p:graphicFrame>"#,
    ] {
        let xml = object.replacen(">", r#" xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main">"#, 1);
        let temp = fixture_with(&xml)?;
        let path = temp.path().join("demo.pptx");
        let mut d = Draft::open(&path)?;
        assert_eq!(d.deck.slides[0].unavailable.len(), 1, "{xml}");
        d.set("用户", &[edit("ppt/slides/x.xml#1", 0, "正常编辑")])?;
        d.save()?;
        let d = Draft::open(&path)?;
        assert_eq!(d.shape("ppt/slides/x.xml#1")?.text, "正常编辑");
        assert_eq!(d.deck.slides[0].unavailable.len(), 1);
        let mut zip = zip::ZipArchive::new(fs::File::open(&path)?)?;
        let mut slide = String::new();
        std::io::Read::read_to_string(&mut zip.by_name("ppt/slides/x.xml")?, &mut slide)?;
        assert!(slide.contains(&xml));
    }
    Ok(())
}

#[test]
fn zero_rows_wrap_chinese_and_keep_neighbors_after_grid_edits() -> Result<()> {
    let temp = fixture_with(r#"<graphicFrame><cNvPr id="8"/><xfrm><off x="0" y="0"/><ext cx="2032000" cy="600000"/></xfrm><tbl xmlns="http://schemas.openxmlformats.org/drawingml/2006/main"><tblGrid><gridCol w="1016000"/><gridCol w="1016000"/></tblGrid><tr h="0"><tc><txBody><bodyPr/><lstStyle/><p><r><t>多行测试</t></r></p><p><r><t>第二行</t></r></p><p><r><t>第三行</t></r></p></txBody></tc><tc><txBody><bodyPr/><lstStyle/><p/></txBody></tc></tr><tr h="0"><tc><txBody><bodyPr/><lstStyle/><p/></txBody></tc><tc><txBody><bodyPr/><lstStyle/><p/></txBody></tc></tr></tbl></graphicFrame>"#)?;
    let file = temp.path().join("demo.pptx");
    let mut draft = Draft::open(&file)?;
    let id = "ppt/slides/x.xml#8";
    let table = draft.table(id)?;
    assert!((table.rows[0][0].h * 0.75 - 93.6).abs() < 0.01, "{:?}", table.rows[0][0]);
    draft.change_table(id, 0, pptx::TableOp::InsertRow { at: 2, size: None, values: Vec::new() }, "用户")?;
    draft.save()?;
    let reopened = Draft::open(&file)?;
    assert_eq!(reopened.table(id)?.rows.len(), 3);
    Ok(())
}

#[test]
fn incomplete_table_keeps_existing_cells_without_dropping_columns() -> Result<()> {
    let temp = fixture_with(r#"<graphicFrame><cNvPr id="8"/><xfrm><off x="0" y="0"/><ext cx="952500" cy="952500"/></xfrm><tbl><tblGrid><gridCol w="952500"/><gridCol w="952500"/></tblGrid><tr h="0"><tc><txBody><p><r><t>保留</t></r></p></txBody></tc></tr></tbl></graphicFrame>"#)?;
    let file = temp.path().join("demo.pptx");
    let mut d = Draft::open(&file)?;
    let id = "ppt/slides/x.xml#8";
    let table = d.table(id)?;
    assert_eq!(table.rows[0].len(), 2);
    assert!(!table.rows[0][1].editable);
    d.set("用户", &[edit("ppt/slides/x.xml#1", 0, "旁边")])?;
    d.save()?;
    let reopened = Draft::open(&file)?;
    assert_eq!(reopened.table(id)?.rows[0][0].text, "保留");
    Ok(())
}

#[test]
fn empty_table_with_grid_has_one_visible_row() -> Result<()> {
    let temp = fixture_with(r#"<graphicFrame><cNvPr id="8"/><xfrm><off x="0" y="0"/><ext cx="952500" cy="952500"/></xfrm><tbl><tblGrid><gridCol w="952500"/></tblGrid></tbl></graphicFrame>"#)?;
    let d = Draft::open(&temp.path().join("demo.pptx"))?;
    let table = d.table("ppt/slides/x.xml#8")?;
    assert_eq!(table.rows.len(), 1);
    assert!(table.rows[0][0].h > 0.);
    assert!(!table.rows[0][0].editable);
    Ok(())
}

#[test]
fn object_effects_native_save_reopen_batch_undo_and_stale_version() -> Result<()> {
    let temp = tempfile::tempdir()?;
    let path = temp.path().join("效果.pptx");
    let mut d = Draft::create(&path)?;
    let rect = d.insert_shape(0, 0, None, document::GeometryKind::Rect.into(), "用户")?;
    let pic = d.insert_picture(0, 0, None, PNG_PIXEL.to_vec(), "用户")?;
    let text = d.insert_text_box(0, 0, None, "格式".into(), "用户")?;
    d.save()?;
    let original = fs::read(&path)?;
    let mut d = Draft::open(&path)?;
    let shape = json!({"shadow":{"kind":"perspective","size":110,"skew":-15,"angle":315,"distance":8,"blur":3,"color":"#334455","transparency":23,"rotate":true},
        "reflection":{"transparency":44,"blur":2,"distance":5,"size":60},
        "glow":{"radius":9,"color":"#FF4400","transparency":10},"softEdge":2.5,
        "format3d":{"top":"circle","topWidth":4,"topHeight":5,"bottom":"hardEdge","bottomWidth":2,"bottomHeight":4,"depth":6,"depthColor":"#003366","contour":1,"contourColor":"#ABCDEF","material":"plastic","lighting":"balanced","lightAngle":25},
        "rotation3d":{"camera":"perspectiveFront","x":20,"y":15,"z":30,"perspective":40}});
    let text_style = json!({"shadow":{"kind":"inner","distance":2},"fill":{"color":"#AA2200","transparency":12},
        "outline":{"width":1.25,"dash":"dash","color":"#123456"},"glow":{"radius":7},"softEdge":1,
        "rotation3d":{"camera":"orthographicFront","x":5},"format3d":{"depth":2,"lighting":"soft"}});
    let change = |id: &str, v: Value| json!({"property":"effects","object":id,"version":0,"text":v.to_string()});
    let batch = json!({"op":"set","changes":[change(&rect,json!({"shape":shape})),change(&pic,json!({"shape":{"shadow":{"kind":"outer","distance":2}}})),change(&text,json!({"text":text_style}))]});
    let mut invalid = batch.clone();
    invalid["changes"][1]["version"] = json!(9);
    assert!(dispatch(&mut d, invalid, true).is_err());
    assert_eq!(d.rev, 0);
    dispatch(&mut d, batch.clone(), true)?;
    let rev = d.rev;
    assert!(dispatch(&mut d, batch, true).is_err());
    assert_eq!(fs::read(&path)?, original);
    d.undo(rev, false)?;
    assert!(d.edits().is_empty());
    d.undo(rev, true)?;
    d.save()?;
    let mut reopened = Draft::open(&path)?;
    let style = reopened.shape(&rect)?.effects.display();
    assert_eq!(style["shape"]["shadow"]["kind"], "perspective");
    assert_eq!(style["shape"]["format3d"]["lighting"], "balanced");
    assert_eq!(style["shape"]["format3d"]["contourColor"], "#ABCDEF");
    assert_eq!(
        style["shape"]["rotation3d"]["perspective"].as_f64(),
        Some(40.)
    );
    assert_eq!(style["shape"]["reflection"]["size"].as_f64(), Some(60.));
    assert_eq!(style["shape"]["glow"]["radius"].as_f64(), Some(9.));
    assert_eq!(style["shape"]["softEdge"].as_f64(), Some(2.5));
    let t = reopened.shape(&text)?.effects.display();
    assert_eq!(t["text"]["shadow"]["kind"], "inner");
    assert_eq!(t["text"]["fill"]["color"], "#AA2200");
    assert_eq!(t["text"]["outline"]["width"].as_f64(), Some(1.25));
    assert_eq!(t["text"]["format3d"]["depth"].as_f64(), Some(2.));
    assert_eq!(
        reopened.shape(&pic)?.effects.display()["shape"]["shadow"]["kind"],
        "outer"
    );
    dispatch(
        &mut reopened,
        json!({"op":"set","changes":[change(&rect,json!({"shape":null})),change(&text,json!({"text":null}))]}),
        true,
    )?;
    reopened.save()?;
    let reset = Draft::open(&path)?;
    let reset_rect = reset.shape(&rect)?.effects.display();
    let reset_text = reset.shape(&text)?.effects.display();
    assert!(reset_rect["shape"].is_null(), "{reset_rect}");
    assert_eq!(reset_rect["text"], style["text"]);
    assert!(reset_text["text"].is_null(), "{reset_text}");
    assert_eq!(reset_text["shape"], t["shape"]);
    Ok(())
}

#[test]
fn object_effects_group_cli_and_member_checkpoint() -> Result<()> {
    let temp = tempfile::tempdir()?;
    let path = temp.path().join("组合效果.pptx");
    let mut d = Draft::create(&path)?;
    let rect = d.insert_shape(0, 0, None, document::GeometryKind::Rect.into(), "用户")?;
    let text = d.insert_text_box(0, 0, None, "成员".into(), "用户")?;
    let ids = [&rect, &text].map(|id| document::object_number(id).unwrap());
    d.group_objects(0, d.rev, &ids, None, "用户")?;
    d.save()?;
    let mut d = Draft::open(&path)?;
    let group = get_path(&d, "/slide[1]/group[1]")?;
    dispatch(
        &mut d,
        json!({"op":"set","path":"/slide[1]/group[1]","changes":[{"property":"effects","version":group["effects_version"],"object":group["object"],"text":json!({"shape":{"glow":{"radius":6,"color":"#ACDCAC"},"rotation3d":{"x":24}}}).to_string()}]}),
        false,
    )?;
    let rev = d.rev;
    d.undo(rev, false)?;
    d.undo(rev, true)?;
    d.save()?;
    let checkpoint = temp.path().join("group.json");
    d.checkpoint(&checkpoint)?;
    let mut restored = Draft::open(&path)?;
    restored.recover(&checkpoint)?;
    restored.undo(rev, false)?;
    assert!(get_path(&restored, "/slide[1]/group[1]")?["effects"].is_null());
    restored.undo(rev, true)?;
    let recovered = Draft::open(&path)?;
    let g = get_path(&recovered, "/slide[1]/group[1]")?;
    assert_eq!(g["effects"]["shape"]["glow"]["color"], "#ACDCAC");
    assert_eq!(g["effects"]["shape"]["rotation3d"]["x"].as_f64(), Some(24.));
    Ok(())
}

#[test]
fn object_effects_text_fill_yields_to_range_color_and_undo() -> Result<()> {
    let tmp = tempfile::tempdir()?;
    let path = tmp.path().join("色彩.pptx");
    let mut d = Draft::create(&path)?;
    let id = d.insert_text_box(0, 0, None, "局部".into(), "用户")?;
    d.save()?;
    let mut d = Draft::open(&path)?;
    dispatch(
        &mut d,
        json!({"op":"set","changes":[{
            "object":id,"property":"effects","version":0,
            "text":json!({"text":{"fill":{"color":"#123456","transparency":20}}}).to_string()
        }]}),
        true,
    )?;
    let style = document::RunStyle {
        color: Some("#224466".into()),
        ..Default::default()
    };
    d.format_range(&id, None, 0..1, 0, style, "用户")?;
    let rev = d.rev;
    assert!(d.shape(&id)?.effects.display()["text"]["fill"]["color"].is_null());
    d.undo(rev, false)?;
    assert_eq!(
        d.shape(&id)?.effects.display()["text"]["fill"]["color"],
        "#123456"
    );
    d.undo(rev, true)?;
    d.save()?;
    let saved = Draft::open(&path)?;
    let text = saved.shape(&id)?;
    assert_eq!(text.paragraphs[0].runs[0].color.as_deref(), Some("#224466"));
    assert_eq!(text.paragraphs[0].runs[1].color.as_deref(), Some("#123456"));
    assert_eq!(
        text.effects.display()["text"]["fill"]["transparency"].as_f64(),
        Some(20.)
    );
    Ok(())
}
