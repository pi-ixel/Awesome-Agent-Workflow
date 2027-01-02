use super::ReadAt;
use std::ops::Range;

const EBML: u32 = 0x1A45DFA3;
const SEGMENT: u32 = 0x18538067;
const INFO: u32 = 0x1549A966;
const TRACKS: u32 = 0x1654AE6B;
const CLUSTER: u32 = 0x1F43B675;
const TRACK_ENTRY: u32 = 0xAE;
const VIDEO: u32 = 0xE0;

pub(crate) struct Metadata {
    pub dimensions: Option<[f64; 2]>,
    pub duration_ms: Option<u64>,
    pub has_cluster: bool,
}

struct Element {
    id: u32,
    body: Range<usize>,
    unknown_size: bool,
}

fn element(range: &mut Range<usize>, read: &mut ReadAt<'_>) -> Option<Element> {
    let mut header = [0; 12];
    let length = range.len().min(header.len());
    if length < 2 {
        return None;
    }
    read(range.start, &mut header[..length]).ok()?;
    let id_length = header[0].leading_zeros() as usize + 1;
    if !(1..=4).contains(&id_length) || id_length >= length {
        return None;
    }
    let id = header[..id_length]
        .iter()
        .fold(0, |id, byte| (id << 8) | u32::from(*byte));
    let size_first = header[id_length];
    let size_length = size_first.leading_zeros() as usize + 1;
    let header_end = id_length + size_length;
    if size_length > 8 || header_end > length {
        return None;
    }
    let leading_mask = 0xff_u8 >> size_length.min(7);
    let head = if size_length == 8 {
        0
    } else {
        size_first & leading_mask
    };
    let bytes = header[id_length + 1..header_end]
        .iter()
        .fold(u64::from(head), |size, byte| (size << 8) | u64::from(*byte));
    let unknown_size = bytes == (1_u64 << (size_length * 7)) - 1;
    let start = range.start.checked_add(header_end)?;
    let end = if unknown_size {
        if !matches!(id, SEGMENT | CLUSTER) {
            return None;
        }
        range.end
    } else {
        start.checked_add(usize::try_from(bytes).ok()?)?
    };
    if end > range.end {
        return None;
    }
    range.start = end;
    Some(Element {
        id,
        body: start..end,
        unknown_size,
    })
}

fn unsigned(range: Range<usize>, read: &mut ReadAt<'_>) -> Option<u64> {
    if range.len() > 8 {
        return None;
    }
    let mut value = [0; 8];
    read(range.start, &mut value[8 - range.len()..]).ok()?;
    Some(u64::from_be_bytes(value))
}

fn info(mut range: Range<usize>, read: &mut ReadAt<'_>) -> Option<u64> {
    let mut scale = 1_000_000;
    let mut ticks = None;
    while !range.is_empty() {
        let next = element(&mut range, read)?;
        match next.id {
            0x2AD7B1 => scale = unsigned(next.body, read)?,
            0x4489 if matches!(next.body.len(), 4 | 8) => {
                let mut raw = [0; 8];
                let length = next.body.len();
                read(next.body.start, &mut raw[..length]).ok()?;
                ticks = Some(if length == 4 {
                    f64::from(f32::from_be_bytes(raw[..4].try_into().ok()?))
                } else {
                    f64::from_be_bytes(raw)
                });
            }
            _ => {}
        }
    }
    let duration = (ticks? * scale as f64 / 1_000_000.).round();
    (duration.is_finite() && duration > 0. && duration < u64::MAX as f64).then_some(duration as u64)
}

fn video_size(mut range: Range<usize>, read: &mut ReadAt<'_>) -> Option<[f64; 2]> {
    let (mut width, mut height) = (0, 0);
    let (mut display_width, mut display_height, mut unit) = (None, None, 0);
    let mut crop = [0; 4];
    while !range.is_empty() {
        let next = element(&mut range, read)?;
        match next.id {
            0xB0 => width = unsigned(next.body, read)?,
            0xBA => height = unsigned(next.body, read)?,
            0x54B0 => display_width = Some(unsigned(next.body, read)?),
            0x54BA => display_height = Some(unsigned(next.body, read)?),
            0x54B2 => unit = unsigned(next.body, read)?,
            0x54CC => crop[0] = unsigned(next.body, read)?,
            0x54DD => crop[1] = unsigned(next.body, read)?,
            0x54BB => crop[2] = unsigned(next.body, read)?,
            0x54AA => crop[3] = unsigned(next.body, read)?,
            _ => {}
        }
    }
    let width = width.checked_sub(crop[0])?.checked_sub(crop[1])?;
    let height = height.checked_sub(crop[2])?.checked_sub(crop[3])?;
    if width == 0 || height == 0 {
        return None;
    }
    let [width, height] = match (unit, display_width, display_height) {
        (0, w, h) => [w.unwrap_or(width) as f64, h.unwrap_or(height) as f64],
        (1..=3, Some(w), Some(h)) if w > 0 && h > 0 => {
            [height as f64 * w as f64 / h as f64, height as f64]
        }
        _ => [width as f64, height as f64],
    };
    (width > 0. && height > 0. && width <= u32::MAX as f64 && height <= u32::MAX as f64)
        .then_some([width, height])
}

fn track_size(mut range: Range<usize>, read: &mut ReadAt<'_>) -> Option<[f64; 2]> {
    while !range.is_empty() {
        let track = element(&mut range, read)?;
        if track.id != TRACK_ENTRY {
            continue;
        }
        let mut body = track.body;
        let (mut kind, mut enabled, mut dimensions) = (None, true, None);
        while !body.is_empty() {
            let next = element(&mut body, read)?;
            match next.id {
                0x83 => kind = unsigned(next.body, read),
                0xB9 => enabled = unsigned(next.body, read)? != 0,
                VIDEO => dimensions = video_size(next.body, read),
                _ => {}
            }
        }
        if kind == Some(1) && enabled && dimensions.is_some() {
            return dimensions;
        }
    }
    None
}

pub(crate) fn inspect(size: usize, read: &mut ReadAt<'_>) -> Option<Metadata> {
    let mut file = 0..size;
    let ebml = element(&mut file, read)?;
    if ebml.id != EBML {
        return None;
    }
    let mut header = ebml.body;
    let mut doc_type = false;
    while !header.is_empty() {
        let next = element(&mut header, read)?;
        if next.id == 0x4282 && next.body.len() == 4 {
            let mut value = [0; 4];
            read(next.body.start, &mut value).ok()?;
            doc_type = &value == b"webm";
        }
    }
    if !doc_type {
        return None;
    }
    let mut segment = loop {
        let next = element(&mut file, read)?;
        if next.id == SEGMENT {
            break next.body;
        }
    };
    let mut result = Metadata {
        dimensions: None,
        duration_ms: None,
        has_cluster: false,
    };
    while !segment.is_empty() {
        let next = element(&mut segment, read)?;
        match next.id {
            INFO => result.duration_ms = info(next.body, read),
            TRACKS => result.dimensions = track_size(next.body, read),
            CLUSTER => {
                result.has_cluster |= !next.body.is_empty();
                if next.unknown_size {
                    break;
                }
            }
            _ => {}
        }
        if result.dimensions.is_some() && result.duration_ms.is_some() && result.has_cluster {
            break;
        }
    }
    Some(result)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn packet(id: &[u8], body: &[u8]) -> Vec<u8> {
        assert!(body.len() < 127);
        [id, &[0x80 | body.len() as u8], body].concat()
    }

    fn fixture(document: &[u8], track_type: u8) -> Vec<u8> {
        let ebml = packet(&EBML.to_be_bytes(), &packet(&[0x42, 0x82], document));
        let video = [
            packet(&[0xb0], &[200]),
            packet(&[0xba], &[1, 64]),
            packet(&[0x54, 0xcc], &[10]),
            packet(&[0x54, 0xdd], &[10]),
        ]
        .concat();
        let track = [packet(&[0x83], &[track_type]), packet(&[0xe0], &video)].concat();
        let timing = [
            packet(&[0x2a, 0xd7, 0xb1], &[0x1e, 0x84, 0x80]),
            packet(&[0x44, 0x89], &1000_f64.to_be_bytes()),
        ]
        .concat();
        [
            ebml,
            SEGMENT.to_be_bytes().to_vec(),
            vec![0xff],
            packet(&INFO.to_be_bytes(), &timing),
            packet(&TRACKS.to_be_bytes(), &packet(&[0xae], &track)),
            packet(&CLUSTER.to_be_bytes(), &[0xe7, 0x81, 0]),
        ]
        .concat()
    }

    fn load(bytes: &[u8]) -> Option<Metadata> {
        inspect(bytes.len(), &mut |at, out| {
            out.copy_from_slice(
                bytes
                    .get(at..at + out.len())
                    .ok_or_else(|| anyhow::anyhow!("outside fixture"))?,
            );
            Ok(())
        })
    }

    #[test]
    fn reads_video_geometry_and_timestamp_scale_from_an_unknown_size_segment() {
        let bytes = fixture(b"webm", 1);
        let metadata = load(&bytes).unwrap();
        assert_eq!(metadata.dimensions, Some([180., 320.]));
        assert_eq!(metadata.duration_ms, Some(2000));
        assert!(metadata.has_cluster);
        assert!(load(&bytes[..bytes.len() - 1]).is_none());
    }

    #[test]
    fn distinguishes_webm_video_from_matroska_and_audio_only() {
        assert!(load(&fixture(b"matroska", 1)).is_none());
        assert_eq!(load(&fixture(b"webm", 2)).unwrap().dimensions, None);
    }
}
