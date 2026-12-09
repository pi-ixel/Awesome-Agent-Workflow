use super::*;
use std::collections::BTreeMap;
pub(crate) mod aiff;
mod autoplay;
mod duration;
mod removal;
mod replacement;
pub(crate) use duration::probe as probe_duration;
pub(crate) use removal::{collapse_empty_timing, timing_spans as removal_timing_spans};
pub(crate) use replacement::apply as replace_parts;

const A: &str = "http://schemas.openxmlformats.org/drawingml/2006/main";
const P: &str = "http://schemas.openxmlformats.org/presentationml/2006/main";
const P14: &str = "http://schemas.microsoft.com/office/powerpoint/2010/main";
const MEDIA_REL: &str = "http://schemas.microsoft.com/office/2007/relationships/media";
pub(crate) const MAX_INSERT_MEDIA: usize = 64 * 1024 * 1024;
pub(crate) const DEFAULT_MEDIA_POSTER: &[u8] = &[
    0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 0x0d, 0x49, 0x48, 0x44, 0x52, 0, 0, 0,
    1, 0, 0, 0, 1, 8, 2, 0, 0, 0, 0x90, 0x77, 0x53, 0xde, 0, 0, 0, 0x0c, 0x49, 0x44, 0x41, 0x54,
    0x78, 0x9c, 0x63, 0x60, 0x64, 0x62, 6, 0, 0, 0x0e, 0, 7, 0xd7, 0x6f, 0xe4, 0x78, 0, 0, 0, 0,
    0x49, 0x45, 0x4e, 0x44, 0xae, 0x42, 0x60, 0x82,
];

pub(crate) struct MediaInfo {
    pub dimensions: [f64; 2],
    pub duration_ms: Option<u32>,
}

fn mp4_boxes(mut bytes: &[u8]) -> impl Iterator<Item = (&[u8], &[u8])> {
    std::iter::from_fn(move || {
        let size = u32::from_be_bytes(bytes.get(..4)?.try_into().ok()?);
        let (size, header) = match size {
            0 => (bytes.len(), 8),
            1 => (
                usize::try_from(u64::from_be_bytes(bytes.get(8..16)?.try_into().ok()?)).ok()?,
                16,
            ),
            size => (size as usize, 8),
        };
        if size < header {
            return None;
        }
        let kind = bytes.get(4..8)?;
        let data = bytes.get(header..size)?;
        bytes = &bytes[size..];
        Some((kind, data))
    })
}

fn movie_tracks(bytes: &[u8]) -> impl Iterator<Item = (&[u8], &[u8])> {
    let moov = mp4_boxes(bytes)
        .find(|(kind, _)| *kind == b"moov")
        .map_or(&[][..], |(_, body)| body);
    mp4_boxes(moov)
        .filter(|(kind, _)| *kind == b"trak")
        .filter_map(|(_, track)| {
            let mdia = mp4_boxes(track).find(|(kind, _)| *kind == b"mdia")?.1;
            let handler = mp4_boxes(mdia).find(|(kind, _)| *kind == b"hdlr")?.1;
            Some((handler.get(8..12)?, track))
        })
}

fn mp4_dimensions(bytes: &[u8]) -> Option<[f64; 2]> {
    movie_tracks(bytes)
        .filter(|(kind, _)| *kind == b"vide")
        .find_map(|(_, track)| {
            let tkhd = mp4_boxes(track).find(|(kind, _)| *kind == b"tkhd")?.1;
            let (width, height) = match *tkhd.first()? {
                0 => (76, 80),
                1 => (88, 92),
                _ => return None,
            };
            let fixed = |offset| {
                Some(
                    i32::from_be_bytes(tkhd.get(offset..offset + 4)?.try_into().ok()?) as f64
                        / 65536.,
                )
            };
            let [a, b, c, d] = [width - 36, width - 32, width - 24, width - 20]
                .map(|offset| fixed(offset).unwrap_or_default().abs());
            let mut size = [fixed(width)?, fixed(height)?];
            if b > a && c > d {
                size.swap(0, 1);
            }
            size.iter().all(|&dimension| dimension > 0.).then_some(size)
        })
}

fn wav_duration(bytes: &[u8]) -> Option<u32> {
    let size = u32::from_le_bytes(bytes.get(4..8)?.try_into().ok()?) as usize;
    let mut chunks = bytes.get(12..size.checked_add(8)?)?;
    let (mut rate, mut samples) = (None, None);
    while !chunks.is_empty() {
        let len = u32::from_le_bytes(chunks.get(4..8)?.try_into().ok()?) as usize;
        let data = chunks.get(8..8 + len)?;
        match chunks.get(..4)? {
            b"fmt " if data.len() >= 16 => {
                rate = Some(u32::from_le_bytes(data[8..12].try_into().ok()?) as u64);
            }
            b"data" if !data.is_empty() => samples = Some(len as u64),
            _ => {}
        }
        chunks = chunks.get(8 + len + len % 2..)?;
    }
    let duration = (samples? * 1000).checked_div(rate?)?;
    u32::try_from(duration.max(1)).ok()
}

fn read_media_bytes(bytes: &[u8], at: usize, out: &mut [u8]) -> Result<()> {
    let end = at.checked_add(out.len()).context("媒体读取越界")?;
    out.copy_from_slice(bytes.get(at..end).context("媒体读取越界")?);
    Ok(())
}

fn upload_duration(format: MediaFormat, bytes: &[u8]) -> Option<u32> {
    probe_duration(format.mime(), bytes.len(), |at, out| {
        read_media_bytes(bytes, at, out)
    })
    .and_then(|ms| u32::try_from(ms).ok())
}

fn has_quicktime_brand(bytes: &[u8]) -> bool {
    // QuickTime files from before the introduction of ftyp can omit it.
    mp4_boxes(bytes)
        .find(|(kind, _)| *kind == b"ftyp")
        .is_none_or(|(_, data)| {
            data.get(8..).is_some_and(|compatible| {
                data.starts_with(b"qt  ")
                    || compatible.chunks_exact(4).any(|brand| brand == b"qt  ")
            })
        })
}

fn has_mobile_brand(bytes: &[u8], prefix: &[u8; 3]) -> bool {
    mp4_boxes(bytes)
        .find(|(kind, _)| *kind == b"ftyp")
        .is_some_and(|(_, data)| {
            data.get(8..).is_some_and(|compatible| {
                data.starts_with(prefix)
                    || compatible
                        .chunks_exact(4)
                        .any(|brand| brand.starts_with(prefix))
            })
        })
}

pub(crate) fn inspect_upload(format: MediaFormat, bytes: &[u8]) -> Result<MediaInfo> {
    ensure!(bytes.len() <= MAX_INSERT_MEDIA, "媒体不能超过 64 MiB");
    match format {
        MediaFormat::Webm => {
            let metadata = duration::webm::inspect(bytes.len(), &mut |at, out| {
                read_media_bytes(bytes, at, out)
            })
            .filter(|movie| movie.has_cluster)
            .context("无效的 WebM 媒体内容")?;
            Ok(MediaInfo {
                dimensions: metadata
                    .dimensions
                    .context("WebM 文件不包含可识别的视频轨道")?,
                duration_ms: metadata.duration_ms.and_then(|ms| u32::try_from(ms).ok()),
            })
        }
        MediaFormat::Mp4
        | MediaFormat::M4v
        | MediaFormat::M4a
        | MediaFormat::Mov
        | MediaFormat::ThreeGp
        | MediaFormat::ThreeG2 => {
            let file_type = match format {
                MediaFormat::Mov => has_quicktime_brand(bytes),
                MediaFormat::ThreeGp => has_mobile_brand(bytes, b"3gp"),
                MediaFormat::ThreeG2 => has_mobile_brand(bytes, b"3g2"),
                _ => bytes.get(4..8) == Some(b"ftyp"),
            };
            ensure!(
                file_type
                    && mp4_boxes(bytes).any(|(kind, data)| kind == b"mdat" && !data.is_empty()),
                "无效的 {} 媒体内容",
                format.extension().to_ascii_uppercase(),
            );
            if format.kind() == MediaKind::Video {
                return Ok(MediaInfo {
                    dimensions: mp4_dimensions(bytes).with_context(|| {
                        format!(
                            "{} 文件不包含可识别的视频轨道",
                            format.extension().to_ascii_uppercase()
                        )
                    })?,
                    duration_ms: matches!(
                        format,
                        MediaFormat::Mov | MediaFormat::ThreeGp | MediaFormat::ThreeG2
                    )
                    .then(|| upload_duration(format, bytes))
                    .flatten(),
                });
            }
            ensure!(
                movie_tracks(bytes).any(|(kind, _)| kind == b"soun")
                    && !movie_tracks(bytes).any(|(kind, _)| kind == b"vide"),
                "M4A 需要只包含音频的 MPEG-4 文件"
            );
            let duration = upload_duration(format, bytes).context("无法读取 M4A 音频时长")?;
            Ok(MediaInfo {
                dimensions: [96., 96.],
                duration_ms: Some(duration),
            })
        }
        MediaFormat::Aiff | MediaFormat::Aif | MediaFormat::Aifc => Ok(MediaInfo {
            dimensions: [96., 96.],
            duration_ms: Some(upload_duration(format, bytes).context("AIFF 需要完整的 PCM 音频")?),
        }),
        MediaFormat::Mp3 => Ok(MediaInfo {
            dimensions: [96., 96.],
            duration_ms: Some(upload_duration(format, bytes).context("MP3 不包含完整的音频帧")?),
        }),
        MediaFormat::Aac => Ok(MediaInfo {
            dimensions: [96., 96.],
            duration_ms: Some(
                upload_duration(format, bytes).context("AAC 不包含完整的 ADTS 音频帧")?,
            ),
        }),
        MediaFormat::Wav => {
            ensure!(
                bytes.starts_with(b"RIFF") && bytes.get(8..12) == Some(b"WAVE"),
                "无效的 WAV 媒体内容"
            );
            Ok(MediaInfo {
                dimensions: [96., 96.],
                duration_ms: Some(wav_duration(bytes).context("WAV 不包含可识别的音频数据")?),
            })
        }
    }
}

pub(super) fn markup(clip: &InsertedMedia, rid: &str) -> (String, String) {
    let kind = clip.format.kind();
    let file_element = match kind {
        MediaKind::Video => "videoFile",
        MediaKind::Audio => "audioFile",
    };
    (
        format!(
            r#"<a:{file_element} r:link="{rid}-legacy"/><p:extLst><p:ext uri="{{DAA4B4D4-6D71-4841-9C94-3DE7FCFB9230}}"><p14:media xmlns:p14="{P14}" r:embed="{rid}"/></p:ext></p:extLst>"#
        ),
        native_links(kind, &clip.part(), rid, true),
    )
}

fn native_links(kind: MediaKind, path: &str, rid: &str, legacy: bool) -> String {
    let rel = insert::REL;
    let mut result =
        format!(r#"<Relationship xmlns="{rel}" Id="{rid}" Type="{MEDIA_REL}" Target="/{path}"/>"#);
    if legacy {
        let kind = kind.name();
        result.push_str(&format!(
            r#"<Relationship xmlns="{rel}" Id="{rid}-legacy" Type="{R}/{kind}" Target="/{path}"/>"#
        ));
    }
    result
}

pub(super) fn append_timing(xml: &mut String, clips: &[(u32, &InsertedMedia)]) -> Result<()> {
    if clips.is_empty() {
        return Ok(());
    }
    let doc = Document::parse(xml)?;
    let timing = doc
        .root_element()
        .children()
        .find(|node| node.has_tag_name((P, "timing")));
    let list = timing.and_then(|node| node.children().find(|node| node.has_tag_name((P, "tnLst"))));
    let root = list.and_then(|node| {
        node.children()
            .filter(|node| node.is_element())
            .find_map(|candidate| {
                candidate.children().find(|node| {
                    node.has_tag_name((P, "cTn")) && node.attribute("nodeType") == Some("tmRoot")
                })
            })
    });
    let max = timing
        .into_iter()
        .flat_map(|node| node.descendants())
        .filter(|node| node.has_tag_name((P, "cTn")))
        .filter_map(|node| node.attribute("id")?.parse::<u32>().ok())
        .max()
        .unwrap_or_default();
    let root_id = max.checked_add(1).context("已用尽媒体计时编号")?;
    let mut next = root_id;
    let mut nodes = String::new();
    let volume = (MediaPlayback::default().volume * 100_000.) as u32;
    for &(shape, clip) in clips {
        let kind = clip.format.kind();
        let sequence = next.checked_add(1).context("已用尽媒体计时编号")?;
        next = next.checked_add(6).context("已用尽媒体计时编号")?;
        let [group, effect, call, behavior, playback] =
            [sequence + 1, sequence + 2, sequence + 3, sequence + 4, next];
        let target = format!(r#"<p:tgtEl><p:spTgt spid="{shape}"/></p:tgtEl>"#);
        let click = format!(r#"<p:cond evt="onClick" delay="0">{target}</p:cond>"#);
        let delay = r#"<p:stCondLst><p:cond delay="0"/></p:stCondLst>"#;
        let (preset, cmd) = match kind {
            MediaKind::Video => (2, "togglePause"),
            MediaKind::Audio => (1, "playFrom(0.0)"),
        };
        let duration = clip.duration_ms.unwrap_or(1);
        let kind = kind.name();
        nodes.push_str(&format!(r#"
            <p:seq xmlns:p="{P}" concurrent="1" nextAc="seek">
              <p:cTn id="{sequence}" restart="whenNotActive" fill="hold" evtFilter="cancelBubble" nodeType="interactiveSeq">
                <p:stCondLst>{click}</p:stCondLst><p:endSync evt="end" delay="0"><p:rtn val="all"/></p:endSync>
                <p:childTnLst><p:par><p:cTn id="{group}" fill="hold">{delay}
                  <p:childTnLst><p:par><p:cTn id="{effect}" fill="hold">{delay}
                    <p:childTnLst><p:par><p:cTn id="{call}" presetID="{preset}" presetClass="mediacall" presetSubtype="0" fill="hold" nodeType="clickEffect">{delay}
                      <p:childTnLst><p:cmd type="call" cmd="{cmd}"><p:cBhvr><p:cTn id="{behavior}" dur="{duration}" fill="hold"/>{target}</p:cBhvr></p:cmd></p:childTnLst>
                    </p:cTn></p:par></p:childTnLst>
                  </p:cTn></p:par></p:childTnLst>
                </p:cTn></p:par></p:childTnLst>
              </p:cTn><p:nextCondLst>{click}</p:nextCondLst>
            </p:seq>
            <p:{kind} xmlns:p="{P}"><p:cMediaNode vol="{volume}"><p:cTn id="{playback}" fill="hold" display="0"><p:stCondLst><p:cond delay="indefinite"/></p:stCondLst></p:cTn>{target}</p:cMediaNode></p:{kind}>"#));
    }
    let parent;
    if let Some(children) = root.and_then(|node| {
        node.children()
            .find(|child| child.has_tag_name((P, "childTnLst")))
    }) {
        parent = children;
    } else if let Some(root) = root {
        parent = root;
        nodes = format!(r#"<p:childTnLst xmlns:p="{P}">{nodes}</p:childTnLst>"#);
    } else {
        nodes = format!(
            r#"<p:par xmlns:p="{P}"><p:cTn id="{root_id}" dur="indefinite" restart="never" nodeType="tmRoot"><p:childTnLst>{nodes}</p:childTnLst></p:cTn></p:par>"#
        );
        if let Some(list) = list {
            parent = list;
        } else {
            nodes = format!(r#"<p:tnLst xmlns:p="{P}">{nodes}</p:tnLst>"#);
            if let Some(timing) = timing {
                parent = timing;
            } else {
                parent = doc.root_element();
                nodes = format!(r#"<p:timing xmlns:p="{P}">{nodes}</p:timing>"#);
            }
        }
    }
    let range = parent.range();
    let before = parent
        .children()
        .find(|child| matches!(child.tag_name().name(), "extLst" | "subTnLst" | "bldLst"))
        .map(|node| node.range().start);
    insert::insert_at(xml, range, before, &nodes)
}

pub(super) fn kind(shape: Node<'_, '_>) -> Option<MediaKind> {
    if !shape.has_tag_name((P, "pic")) {
        return None;
    }
    shape.descendants().find_map(|node| {
        match (node.tag_name().namespace(), node.tag_name().name()) {
            (Some(A), "videoFile") | (_, "webVideoPr") => Some(MediaKind::Video),
            (Some(A), "audioFile" | "wavAudioFile") => Some(MediaKind::Audio),
            _ => None,
        }
    })
}

pub(super) fn links(
    z: &mut ZipArchive<Cursor<&[u8]>>,
    slide: &str,
) -> Result<BTreeMap<String, String>> {
    let path = insert::rel_path(slide)?;
    if z.index_for_name(&path).is_none() {
        return Ok(BTreeMap::new());
    }
    let raw = part(z, &path)?;
    let doc = Document::parse(&raw)?;
    doc.root_element()
        .children()
        .filter(|node| {
            node.is_element()
                && node.attribute("TargetMode") != Some("External")
                && node
                    .attribute("Type")
                    .and_then(|ty| ty.rsplit('/').next())
                    .is_some_and(|ty| matches!(ty, "media" | "audio" | "video"))
        })
        .map(|node| {
            let id = node.attribute("Id").context("媒体关系缺少 ID")?;
            let target =
                remove::target(slide, node.attribute("Target").context("媒体关系缺少目标")?)?;
            Ok((id.to_owned(), target))
        })
        .collect()
}

pub(super) fn timing<'a, 'i>(doc: Node<'a, 'i>) -> BTreeMap<&'a str, Node<'a, 'i>> {
    doc.descendants()
        .filter(|node| node.has_tag_name((P, "cMediaNode")))
        .filter_map(|node| {
            let target = node
                .children()
                .find(|child| child.has_tag_name((P, "tgtEl")))?;
            let shape = target
                .children()
                .find(|child| child.has_tag_name((P, "spTgt")))?;
            Some((shape.attribute("spid")?, node))
        })
        .collect()
}

pub(super) fn read(
    z: &mut ZipArchive<Cursor<&[u8]>>,
    shape: Node<'_, '_>,
    kind: MediaKind,
    links: &BTreeMap<String, String>,
    timing: Option<Node<'_, '_>>,
) -> Media {
    let ext = extension(shape);
    let relationship = ext
        .and_then(|node| node.attribute((R, "embed")))
        .or_else(|| {
            shape
                .descendants()
                .find(|node| {
                    matches!(
                        node.tag_name().name(),
                        "audioFile" | "wavAudioFile" | "videoFile"
                    )
                })
                .and_then(|node| {
                    node.attribute((R, "link"))
                        .or_else(|| node.attribute((R, "embed")))
                })
        });
    let target = relationship.and_then(|id| links.get(id));
    let part = target.filter(|target| playable_part(z, target, kind));
    Media {
        kind,
        part: part.cloned(),
        asset: part.map(|target| Media::embedded_asset(target)),
        playback: playback(ext, timing),
        can_trim: ext.and_then(|node| node.attribute((R, "embed"))).is_some()
            && target.is_some_and(|path| z.index_for_name(path).is_some()),
        can_edit_playback: timing.and_then(common_timing).is_some(),
        can_edit_autoplay: timing.is_some_and(autoplay::editable),
        version: 0,
    }
}

pub(super) fn playable_part(
    z: &mut ZipArchive<Cursor<&[u8]>>,
    part: &str,
    kind: MediaKind,
) -> bool {
    mime(part, kind).is_some() && z.by_name(part).is_ok_and(|entry| entry.size() > 0)
}

fn extension<'a, 'i>(shape: Node<'a, 'i>) -> Option<Node<'a, 'i>> {
    shape
        .descendants()
        .find(|node| node.has_tag_name((P14, "media")))
}

fn trim_node<'a, 'i>(ext: Node<'a, 'i>) -> Option<Node<'a, 'i>> {
    ext.children()
        .find(|child| child.has_tag_name((P14, "trim")))
}

fn common_timing<'a, 'i>(timing: Node<'a, 'i>) -> Option<Node<'a, 'i>> {
    timing
        .children()
        .find(|child| child.has_tag_name((P, "cTn")))
}

fn playback(ext: Option<Node<'_, '_>>, timing: Option<Node<'_, '_>>) -> MediaPlayback {
    let trim = ext.and_then(trim_node);
    let ms = |key| {
        trim.and_then(|node| node.attribute(key))
            .and_then(|value| value.parse().ok())
            .unwrap_or_default()
    };
    let volume = timing
        .and_then(|node| node.attribute("vol"))
        .and_then(|value| value.parse::<u32>().ok())
        .unwrap_or(100_000)
        .min(100_000) as f64
        / 100_000.;
    let repeat_count = timing
        .and_then(common_timing)
        .and_then(|node| node.attribute("repeatCount"))
        .map(str::to_owned);
    MediaPlayback {
        trim_start_ms: ms("st"),
        trim_from_end_ms: ms("end"),
        volume,
        muted: timing
            .and_then(|node| node.attribute("mute"))
            .is_some_and(|value| matches!(value, "1" | "true")),
        repeat_count,
        autoplay: timing.is_some_and(autoplay::enabled),
        authored_delay_ms: timing
            .and_then(autoplay::authored_delay)
            .and_then(|attribute| attribute.value().parse().ok()),
        click_delay_ms: timing
            .and_then(autoplay::click_delay)
            .and_then(|attribute| attribute.value().parse().ok()),
    }
}

type Span = (std::ops::Range<usize>, String);

pub(super) fn patch(
    shape: Node<'_, '_>,
    node: Option<Node<'_, '_>>,
    xml: &str,
    value: &str,
    spans: &mut Vec<Span>,
) -> Result<()> {
    let ext = extension(shape);
    let current = playback(ext, node);
    let next = MediaPlayback::decode(value)?;
    if next.autoplay != current.autoplay {
        autoplay::patch(node.context("媒体缺少放映计时")?, next.autoplay, spans)?;
    }
    if let Some(delay) = next.authored_delay_ms
        && next.autoplay
        && next.authored_delay_ms != current.authored_delay_ms
    {
        let attribute = node
            .and_then(autoplay::authored_delay)
            .context("只有单个原生开场媒体效果支持延迟")?;
        spans.push((attribute.range_value(), delay.to_string()));
    }
    if let Some(delay) = next.click_delay_ms
        && next.click_delay_ms != current.click_delay_ms
    {
        let attribute = node
            .and_then(autoplay::click_delay)
            .context("只有单个原生形状点击媒体效果支持延迟")?;
        spans.push((attribute.range_value(), delay.to_string()));
    }
    if (next.trim_start_ms, next.trim_from_end_ms)
        != (current.trim_start_ms, current.trim_from_end_ms)
    {
        let ext = ext.context("媒体缺少可编辑的剪裁部件")?;
        if let Some(trim) = trim_node(ext) {
            patch_attributes(
                trim,
                xml,
                [
                    ("st", Some(next.trim_start_ms.to_string())),
                    ("end", Some(next.trim_from_end_ms.to_string())),
                ],
                spans,
            )?;
        } else {
            let trim = format!(
                "<p14:trim xmlns:p14=\"{P14}\" st=\"{}\" end=\"{}\"/>",
                next.trim_start_ms, next.trim_from_end_ms
            );
            let end = opening_end(ext, xml)?;
            if xml.as_bytes()[end - 1] == b'/' {
                let tag = xml[ext.range().start + 1..end]
                    .split(|c: char| c.is_ascii_whitespace() || c == '/')
                    .next()
                    .context("媒体标签缺少名称")?;
                spans.push((end - 1..end + 1, format!(">{trim}</{tag}>")));
            } else {
                spans.push((end + 1..end + 1, trim));
            }
        }
    }
    let mut updated = Vec::new();
    if next.volume != current.volume {
        updated.push((
            "vol",
            Some(((next.volume * 100_000.).round() as u32).to_string()),
        ));
    }
    if next.muted != current.muted {
        updated.push(("mute", Some(u8::from(next.muted).to_string())));
    }
    if !updated.is_empty() {
        patch_attributes(node.context("媒体缺少播放设置")?, xml, updated, spans)?;
    }
    if next.repeat_count != current.repeat_count {
        let duration = node.and_then(common_timing).context("媒体缺少循环设置")?;
        patch_attributes(duration, xml, [("repeatCount", next.repeat_count)], spans)?;
    }
    Ok(())
}

pub(crate) fn mime(part: &str, kind: MediaKind) -> Option<&'static str> {
    Some(
        match (part.rsplit_once('.')?.1.to_ascii_lowercase().as_str(), kind) {
            ("mp4" | "m4v", MediaKind::Video) => "video/mp4",
            ("webm", MediaKind::Video) => "video/webm",
            ("mov", MediaKind::Video) => "video/quicktime",
            ("3gp", MediaKind::Video) => "video/3gpp",
            ("3g2", MediaKind::Video) => "video/3gpp2",
            ("3gp", MediaKind::Audio) => "audio/3gpp",
            ("3g2", MediaKind::Audio) => "audio/3gpp2",
            ("wav", MediaKind::Audio) => "audio/wav",
            ("mp3", MediaKind::Audio) => "audio/mpeg",
            ("aac", MediaKind::Audio) => "audio/aac",
            ("m4a" | "mp4", MediaKind::Audio) => "audio/mp4",
            ("ogg" | "oga", MediaKind::Audio) => "audio/ogg",
            ("aiff" | "aif" | "aifc", MediaKind::Audio) => "audio/aiff",
            _ => return None,
        },
    )
}

#[cfg(test)]
mod tests {
    use super::*;

    fn atom(kind: &[u8; 4], body: &[u8]) -> Vec<u8> {
        let mut encoded = ((body.len() + 8) as u32).to_be_bytes().to_vec();
        encoded.extend(kind);
        encoded.extend(body);
        encoded
    }

    #[test]
    fn m4a_upload_requires_audio_and_a_readable_duration() -> Result<()> {
        let movie = |handler: &[u8; 4]| {
            let mut header = [0; 20];
            header[12..16].copy_from_slice(&1000_u32.to_be_bytes());
            header[16..20].copy_from_slice(&1500_u32.to_be_bytes());
            let mut track = [0; 12];
            track[8..].copy_from_slice(handler);
            let moov = [
                atom(b"mvhd", &header),
                atom(b"trak", &atom(b"mdia", &atom(b"hdlr", &track))),
            ]
            .concat();
            [
                atom(b"ftyp", b"M4A "),
                atom(b"moov", &moov),
                atom(b"mdat", &[42]),
            ]
            .concat()
        };
        let audio = movie(b"soun");
        assert_eq!(
            inspect_upload(MediaFormat::M4a, &audio)?.duration_ms,
            Some(1500)
        );
        assert!(inspect_upload(MediaFormat::M4a, &movie(b"vide")).is_err());
        assert!(inspect_upload(MediaFormat::M4a, &audio[..audio.len() - 1]).is_err());
        assert!(inspect_upload(MediaFormat::M4v, &audio).is_err());
        assert_eq!(
            MediaFormat::from_part(&MediaFormat::M4v.part(&"a".repeat(64)))
                .unwrap()
                .0,
            MediaFormat::M4v
        );
        Ok(())
    }

    #[test]
    fn quicktime_validates_compatible_brand_and_accepts_an_older_movie_without_ftyp() -> Result<()>
    {
        let mut movie_header = [0; 20];
        movie_header[12..16].copy_from_slice(&1000_u32.to_be_bytes());
        movie_header[16..20].copy_from_slice(&2100_u32.to_be_bytes());
        let mut track_header = [0; 84];
        track_header[44..48].copy_from_slice(&65536_i32.to_be_bytes());
        track_header[52..56].copy_from_slice(&(-65536_i32).to_be_bytes());
        track_header[76..80].copy_from_slice(&(320_i32 << 16).to_be_bytes());
        track_header[80..84].copy_from_slice(&(180_i32 << 16).to_be_bytes());
        let track = [
            atom(b"tkhd", &track_header),
            atom(b"mdia", &atom(b"hdlr", b"\0\0\0\0mhlrvide")),
        ]
        .concat();
        let metadata = [atom(b"mvhd", &movie_header), atom(b"trak", &track)].concat();
        let media = [atom(b"moov", &metadata), atom(b"mdat", &[1])].concat();
        for brand in [
            None,
            Some(&b"isom\0\0\0\0qt  "[..]),
            Some(&b"qt  \0\0\0\0"[..]),
        ] {
            let mut file = brand.map_or_else(Vec::new, |brand| atom(b"ftyp", brand));
            file.extend_from_slice(&media);
            let info = inspect_upload(MediaFormat::Mov, &file)?;
            assert_eq!(info.dimensions, [180., 320.]);
            assert_eq!(info.duration_ms, Some(2100));
        }
        for brand in [b"isom\0\0\0\0mp42".as_slice(), b"qt X\0\0\0\0"] {
            let wrong = [atom(b"ftyp", brand), media.clone()].concat();
            assert!(inspect_upload(MediaFormat::Mov, &wrong).is_err());
        }
        assert!(inspect_upload(MediaFormat::Mov, &media[..media.len() - 1]).is_err());
        Ok(())
    }

    #[test]
    fn internal_media_has_priority_over_legacy_link_and_keeps_playback_settings() -> Result<()> {
        let mut archive = ZipWriter::new(Cursor::new(Vec::new()));
        archive.start_file(
            "ppt/slides/_rels/slide1.xml.rels",
            SimpleFileOptions::default(),
        )?;
        archive.write_all(br#"<Relationships><Relationship Id="legacy" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/video" Target="https://example.invalid/video.mp4" TargetMode="External"/><Relationship Id="embedded" Type="http://schemas.microsoft.com/office/2007/relationships/media" Target="../media/clip.mp4"/></Relationships>"#)?;
        archive.start_file("ppt/media/clip.mp4", SimpleFileOptions::default())?;
        archive.write_all(b"test-media-bytes")?;
        let archive = archive.finish()?.into_inner();
        let mut zip = ZipArchive::new(Cursor::new(archive.as_slice()))?;
        let links = links(&mut zip, "ppt/slides/slide1.xml")?;
        assert!(!links.contains_key("legacy"));
        let xml = format!(
            r#"<p:sld xmlns:p="{P}" xmlns:a="{A}" xmlns:r="{R}" xmlns:p14="{P14}">
          <p:pic><a:videoFile r:link="legacy"/><p14:media r:embed="embedded"><p14:trim st="125" end="450"/></p14:media></p:pic>
          <p:pic><a:videoFile r:link="legacy"/></p:pic>
          <p:cMediaNode vol="40000" mute="1"><p:cTn repeatCount="indefinite"/><p:tgtEl><p:spTgt spid="2"/></p:tgtEl></p:cMediaNode>
        </p:sld>"#
        );
        let doc = Document::parse(&xml)?;
        let root = doc.root_element();
        let mut pictures = root.children().filter(|node| node.has_tag_name((P, "pic")));
        let first = pictures.next().unwrap();
        let second = pictures.next().unwrap();
        let timing = timing(root);
        let embedded = read(
            &mut zip,
            first,
            kind(first).unwrap(),
            &links,
            timing.get("2").copied(),
        );
        assert_eq!(
            (
                embedded.playback.trim_start_ms,
                embedded.playback.trim_from_end_ms
            ),
            (125, 450)
        );
        assert_eq!(embedded.playback.volume, 0.4);
        assert!(embedded.playback.muted && embedded.can_edit_playback && embedded.can_trim);
        assert_eq!(
            embedded.playback.repeat_count.as_deref(),
            Some("indefinite")
        );
        let source = std::sync::Arc::new(archive.clone());
        let clip = crate::playback::Clip::embedded(source.clone(), &embedded)?;
        let mut bytes = Vec::new();
        clip.read(0..clip.size())?.read_to_end(&mut bytes)?;
        assert_eq!(
            (clip.mime(), bytes),
            ("video/mp4", b"test-media-bytes".to_vec())
        );
        let linked = read(&mut zip, second, kind(second).unwrap(), &links, None);
        assert!(linked.asset.is_none());
        assert!(crate::playback::Clip::embedded(source, &linked).is_err());
        Ok(())
    }

    #[test]
    fn patch_inserts_trim_into_empty_extension_and_keeps_existing_timing() -> Result<()> {
        let xml = format!(
            r#"<p:sld xmlns:p="{P}" xmlns:custom="{P14}" xmlns:r="{R}">
              <p:pic><custom:media r:embed="rid" /></p:pic>
              <p:cMediaNode><p:cTn repeatCount="2000"><p:stCondLst>
                <p:cond delay="indefinite"/>
              </p:stCondLst></p:cTn><p:tgtEl><p:spTgt spid="3"/></p:tgtEl></p:cMediaNode>
            </p:sld>"#
        );
        let d = Document::parse(&xml)?;
        let shape = named(d.root(), "pic").unwrap();
        let node = timing(d.root()).get("3").copied();
        let mut changed = playback(extension(shape), node);
        changed.volume = 0.62;
        changed.muted = true;
        changed.trim_start_ms = 125;
        let mut spans = Vec::new();
        patch(
            shape,
            node,
            &xml,
            &serde_json::to_string(&changed)?,
            &mut spans,
        )?;
        let mut xml = xml;
        spans.sort_by_key(|(range, _)| range.start);
        for (range, replacement) in spans.into_iter().rev() {
            xml.replace_range(range, &replacement);
        }
        let d = Document::parse(&xml)?;
        let shape = named(d.root(), "pic").unwrap();
        let node = timing(d.root()).get("3").copied();
        assert_eq!(playback(extension(shape), node), changed);
        assert_eq!(
            named(d.root(), "cond").unwrap().attribute("delay"),
            Some("indefinite")
        );
        Ok(())
    }
}
