use super::mp4_boxes;
use std::{collections::BTreeMap, ops::Range};
mod mp3;
pub(super) mod webm;

const MAX_METADATA: usize = 32 * 1024 * 1024;

type ReadAt<'a> = dyn FnMut(usize, &mut [u8]) -> anyhow::Result<()> + 'a;

pub(crate) fn probe(
    mime: &str,
    size: usize,
    mut read: impl FnMut(usize, &mut [u8]) -> anyhow::Result<()>,
) -> Option<u64> {
    match mime {
        "audio/wav" => wave(size, &mut read),
        "audio/mpeg" => mp3::duration(size, &mut read),
        "audio/aac" => adts(size, &mut read),
        "audio/aiff" => Some(super::aiff::inspect(size, &mut read)?.duration_ms()),
        "video/webm" => webm::inspect(size, &mut read)?.duration_ms,
        "video/mp4" | "audio/mp4" | "video/quicktime" | "video/3gpp" | "video/3gpp2"
        | "audio/3gpp" | "audio/3gpp2" => movie(size, &mut read),
        _ => None,
    }
}

fn adts(size: usize, read: &mut ReadAt<'_>) -> Option<u64> {
    const RATES: [u32; 13] = [
        96000, 88200, 64000, 48000, 44100, 32000, 24000, 22050, 16000, 12000, 11025, 8000, 7350,
    ];
    let (mut offset, mut samples, mut rate) = (0_usize, 0_u64, None);
    while offset < size {
        let mut header = [0; 7];
        read(offset, &mut header).ok()?;
        if header[0] != 0xff || header[1] & 0xf6 != 0xf0 {
            return None;
        }
        let current_rate = *RATES.get(usize::from((header[2] >> 2) & 0x0f))?;
        if *rate.get_or_insert(current_rate) != current_rate {
            return None;
        }
        let length = (usize::from(header[3] & 3) << 11)
            | (usize::from(header[4]) << 3)
            | usize::from(header[5] >> 5);
        let header_length = if header[1] & 1 == 0 { 9 } else { 7 };
        offset = offset.checked_add(length)?;
        if length <= header_length || offset > size {
            return None;
        }
        samples += (u64::from(header[6] & 3) + 1) * 1024;
    }
    milliseconds(samples, rate?)
}

#[test]
fn counts_adts_blocks_and_rejects_incomplete_frames() {
    // 48 kHz，第一帧带 CRC 并含一个块，第二帧含两个块。
    let first = [0xff, 0xf0, 0x4c, 0x80, 1, 0x5f, 0xfc, 0, 0, 0];
    let second = [0xff, 0xf1, 0x4c, 0x80, 1, 0x1f, 0xfd, 0];
    let mut bytes = [first.as_slice(), second.as_slice()].concat();
    let measure = |bytes: &[u8]| {
        probe("audio/aac", bytes.len(), |offset, out| {
            let data = bytes
                .get(offset..offset + out.len())
                .context("读取超出帧边界")?;
            out.copy_from_slice(data);
            Ok(())
        })
    };
    use anyhow::Context;
    assert_eq!(measure(&bytes), Some(64));
    assert_eq!(measure(&bytes[..bytes.len() - 1]), None);
    bytes[first.len() + 2] |= 0x3c;
    assert_eq!(measure(&bytes), None);
}

fn wave(size: usize, read: &mut ReadAt<'_>) -> Option<u64> {
    let mut header = [0; 12];
    read(0, &mut header).ok()?;
    if &header[..4] != b"RIFF" || &header[8..] != b"WAVE" {
        return None;
    }
    let end = 8_usize.checked_add(u32::from_le_bytes(header[4..8].try_into().ok()?) as usize)?;
    if end > size {
        return None;
    }
    let (mut format, mut fact, mut data) = (None, None, None);
    let mut offset = 12;
    while offset < end {
        let mut header = [0; 8];
        read(offset, &mut header).ok()?;
        let len = u32::from_le_bytes(header[4..].try_into().ok()?) as usize;
        let start = offset.checked_add(8)?;
        offset = start.checked_add(len)?.checked_add(len % 2)?;
        if offset > end {
            return None;
        }
        match &header[..4] {
            b"fmt " if len >= 16 => {
                let mut values = [0; 16];
                read(start, &mut values).ok()?;
                let mut encoding = u16::from_le_bytes(values[..2].try_into().ok()?);
                if encoding == 0xfffe && len >= 40 {
                    let mut extension = [0; 24];
                    read(start + 16, &mut extension).ok()?;
                    if extension[12..] == [0, 0, 0x10, 0, 0x80, 0, 0, 0xaa, 0, 0x38, 0x9b, 0x71] {
                        let subtype = u32::from_le_bytes(extension[8..12].try_into().ok()?);
                        encoding = u16::try_from(subtype).unwrap_or(encoding);
                    }
                }
                format = Some((
                    encoding,
                    u32::from_le_bytes(values[4..8].try_into().ok()?),
                    u32::from_le_bytes(values[8..12].try_into().ok()?),
                ));
            }
            b"fact" if len >= 4 => {
                let mut count = [0; 4];
                read(start, &mut count).ok()?;
                fact = Some(u64::from(u32::from_le_bytes(count)));
            }
            b"data" => {
                data = Some(len as u64);
                if let Some((encoding, _, byte_rate)) = format
                    && matches!(encoding, 1 | 3)
                {
                    return milliseconds(len as u64, byte_rate);
                }
            }
            _ => {}
        }
    }
    let (encoding, sample_rate, byte_rate) = format?;
    let data = data?;
    if matches!(encoding, 1 | 3) {
        milliseconds(data, byte_rate)
    } else {
        milliseconds(fact?, sample_rate)
    }
}

fn milliseconds(ticks: u64, rate: u32) -> Option<u64> {
    let rate = u128::from(rate);
    let ticks = u128::from(ticks);
    let value = (ticks * 1000 + rate / 2).checked_div(rate)?;
    u64::try_from(value).ok().filter(|&ms| ms > 0)
}

fn box_range(
    read: &mut ReadAt<'_>,
    offset: &mut usize,
    end: usize,
) -> Option<([u8; 4], Range<usize>)> {
    let start = *offset;
    let mut header = [0; 8];
    read(start, &mut header).ok()?;
    let short = u32::from_be_bytes(header[..4].try_into().ok()?);
    let kind = header[4..].try_into().ok()?;
    let mut body = start.checked_add(8)?;
    let len = match short {
        0 => end.checked_sub(start)?,
        1 => {
            let mut size = [0; 8];
            read(body, &mut size).ok()?;
            body = body.checked_add(8)?;
            usize::try_from(u64::from_be_bytes(size)).ok()?
        }
        value => value as usize,
    };
    let next = start.checked_add(len)?;
    if body > next || next > end {
        return None;
    }
    *offset = next;
    Some((kind, body..next))
}

fn metadata(read: &mut ReadAt<'_>, range: Range<usize>) -> Option<Vec<u8>> {
    if range.len() > MAX_METADATA {
        return None;
    }
    let mut data = vec![0; range.len()];
    read(range.start, &mut data).ok()?;
    Some(data)
}

fn box_data<'a>(boxes: &'a [u8], name: &[u8; 4]) -> Option<&'a [u8]> {
    mp4_boxes(boxes).find_map(|(kind, body)| (kind == name).then_some(body))
}

fn word(data: &[u8], offset: usize) -> Option<u32> {
    Some(u32::from_be_bytes(
        data.get(offset..offset.checked_add(4)?)?.try_into().ok()?,
    ))
}

fn wide(data: &[u8], offset: usize) -> Option<u64> {
    Some(u64::from_be_bytes(
        data.get(offset..offset.checked_add(8)?)?.try_into().ok()?,
    ))
}

fn clock(data: &[u8]) -> Option<(u32, u64)> {
    match *data.first()? {
        0 => Some((word(data, 12)?, u64::from(word(data, 16)?))),
        1 => Some((word(data, 20)?, wide(data, 24)?)),
        _ => None,
    }
}

struct Track {
    rate: u32,
    default_duration: u32,
    next_decode: u64,
    presentation_end: u64,
}

fn movie(size: usize, read: &mut ReadAt<'_>) -> Option<u64> {
    let mut offset = 0;
    let movie = loop {
        let (kind, range) = box_range(read, &mut offset, size)?;
        if &kind == b"moov" {
            break metadata(read, range)?;
        }
    };
    let (rate, duration) = clock(box_data(&movie, b"mvhd")?)?;
    if duration > 0 && duration != u64::MAX && duration != u64::from(u32::MAX) {
        return milliseconds(duration, rate);
    }
    let extends = box_data(&movie, b"mvex")?;
    if let Some(header) = box_data(extends, b"mehd") {
        let duration = match header.first() {
            Some(0) => word(header, 4).map(u64::from),
            Some(1) => wide(header, 4),
            _ => None,
        };
        if let Some(ms) = duration.and_then(|duration| milliseconds(duration, rate)) {
            return Some(ms);
        }
    }
    let mut tracks = BTreeMap::new();
    for (_, track) in mp4_boxes(&movie).filter(|(kind, _)| *kind == b"trak") {
        let header = box_data(track, b"tkhd")?;
        let id = word(header, if header.first() == Some(&1) { 20 } else { 12 })?;
        let (rate, _) = clock(box_data(box_data(track, b"mdia")?, b"mdhd")?)?;
        let default_duration = mp4_boxes(extends)
            .find(|(kind, data)| *kind == b"trex" && word(data, 4) == Some(id))
            .and_then(|(_, data)| word(data, 12))
            .unwrap_or_default();
        tracks.insert(
            id,
            Track {
                rate,
                default_duration,
                next_decode: 0,
                presentation_end: 0,
            },
        );
    }
    while offset < size {
        let (kind, range) = box_range(read, &mut offset, size)?;
        if &kind != b"moof" {
            continue;
        }
        let fragment = metadata(read, range)?;
        for (_, run) in mp4_boxes(&fragment).filter(|(kind, _)| *kind == b"traf") {
            let header = box_data(run, b"tfhd")?;
            let track = tracks.get_mut(&word(header, 4)?)?;
            let flags = word(header, 0)? & 0x00ff_ffff;
            let initial =
                8 + if flags & 1 != 0 { 8 } else { 0 } + if flags & 2 != 0 { 4 } else { 0 };
            let default_duration = if flags & 8 != 0 {
                word(header, initial)?
            } else {
                track.default_duration
            };
            if let Some(decode_time) = box_data(run, b"tfdt") {
                track.next_decode = match decode_time.first() {
                    Some(0) => u64::from(word(decode_time, 4)?),
                    Some(1) => wide(decode_time, 4)?,
                    _ => return None,
                };
            }
            for (_, data) in mp4_boxes(run).filter(|(kind, _)| *kind == b"trun") {
                track_run(track, default_duration, data)?;
            }
        }
    }
    tracks
        .values()
        .filter_map(|track| milliseconds(track.presentation_end, track.rate))
        .max()
}

fn track_run(track: &mut Track, default_duration: u32, data: &[u8]) -> Option<()> {
    let flags = word(data, 0)? & 0x00ff_ffff;
    let count = word(data, 4)? as usize;
    let fields = [0x100, 0x200, 0x400, 0x800].map(|flag| usize::from(flags & flag != 0));
    let mut offset = 8 + 4 * (usize::from(flags & 1 != 0) + usize::from(flags & 4 != 0));
    let stride = 4 * fields.iter().sum::<usize>();
    if offset.checked_add(count.checked_mul(stride)?)? > data.len() {
        return None;
    }
    if fields[0] == 0 && fields[3] == 0 {
        track.next_decode = track
            .next_decode
            .checked_add(u64::from(default_duration).checked_mul(count as u64)?)?;
        track.presentation_end = track.presentation_end.max(track.next_decode);
        return Some(());
    }
    for _ in 0..count {
        let duration = if fields[0] > 0 {
            word(data, offset)?
        } else {
            default_duration
        };
        let composition = if fields[3] > 0 {
            let sample = word(data, offset + stride - 4)?;
            if data[0] == 1 {
                i64::from(sample as i32)
            } else {
                i64::from(sample)
            }
        } else {
            0
        };
        track.next_decode = track.next_decode.checked_add(u64::from(duration))?;
        track.presentation_end = track.presentation_end.max(
            track
                .next_decode
                .checked_add_signed(composition)
                .unwrap_or_default(),
        );
        offset += stride;
    }
    Some(())
}

#[cfg(test)]
mod tests {
    use super::*;

    fn atom(kind: &[u8; 4], parts: &[&[u8]]) -> Vec<u8> {
        let length = 8 + parts.iter().map(|part| part.len()).sum::<usize>();
        let mut encoded = (length as u32).to_be_bytes().to_vec();
        encoded.extend_from_slice(kind);
        for part in parts {
            encoded.extend_from_slice(part);
        }
        encoded
    }

    #[test]
    fn reads_a_movie_header_after_media_without_reading_samples() {
        let media = atom(b"mdat", &[&[0; 1024]]);
        let mut header = [0; 32];
        header[0] = 1;
        header[20..24].copy_from_slice(&1000_u32.to_be_bytes());
        header[24..32].copy_from_slice(&1925_u64.to_be_bytes());
        let movie = atom(b"moov", &[&atom(b"mvhd", &[&header])]);
        let data = [&media[..], &movie[..]].concat();
        let result = probe("video/mp4", data.len(), |at, output| {
            assert!(at < 8 || at >= media.len());
            output.copy_from_slice(&data[at..at + output.len()]);
            Ok(())
        });
        assert_eq!(result, Some(1925));
    }

    #[test]
    fn fragmented_movie_uses_decode_time_and_signed_composition_offsets() {
        let mut header = [0; 20];
        header[12..16].copy_from_slice(&1000_u32.to_be_bytes());
        let mut track = [0; 16];
        track[12..16].copy_from_slice(&1_u32.to_be_bytes());
        let movie = atom(
            b"moov",
            &[
                &atom(b"mvhd", &[&header]),
                &atom(
                    b"trak",
                    &[
                        &atom(b"tkhd", &[&track]),
                        &atom(b"mdia", &[&atom(b"mdhd", &[&header])]),
                    ],
                ),
                &atom(b"mvex", &[]),
            ],
        );
        let mut run = [0; 24];
        run[..4].copy_from_slice(&0x0100_0900_u32.to_be_bytes());
        run[4..8].copy_from_slice(&2_u32.to_be_bytes());
        run[8..12].copy_from_slice(&500_u32.to_be_bytes());
        run[12..16].copy_from_slice(&80_i32.to_be_bytes());
        run[16..20].copy_from_slice(&500_u32.to_be_bytes());
        run[20..24].copy_from_slice(&(-20_i32).to_be_bytes());
        let fragment = atom(
            b"moof",
            &[&atom(
                b"traf",
                &[
                    &atom(b"tfhd", &[&[0; 4], &1_u32.to_be_bytes()]),
                    &atom(b"tfdt", &[&[0; 4], &200_u32.to_be_bytes()]),
                    &atom(b"trun", &[&run]),
                ],
            )],
        );
        let data = [&movie[..], &fragment[..], &atom(b"mdat", &[b"sample"])].concat();
        let result = probe("video/mp4", data.len(), |at, output| {
            output.copy_from_slice(&data[at..at + output.len()]);
            Ok(())
        });
        assert_eq!(result, Some(1180));
    }
}
