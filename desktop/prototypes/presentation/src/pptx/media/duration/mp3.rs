use super::{ReadAt, milliseconds};

const MPEG1_LAYER3: [u32; 16] = [
    0, 32, 40, 48, 56, 64, 80, 96, 112, 128, 160, 192, 224, 256, 320, 0,
];
const MPEG2_LAYER3: [u32; 16] = [
    0, 8, 16, 24, 32, 40, 48, 56, 64, 80, 96, 112, 128, 144, 160, 0,
];

fn frame(header: [u8; 4]) -> Option<(usize, u32, u64)> {
    let bits = u32::from_be_bytes(header);
    if bits & 0xffe0_0000 != 0xffe0_0000 || (bits >> 17) & 3 != 1 {
        return None;
    }
    let divisor = match (bits >> 19) & 3 {
        3 => 1,
        2 => 2,
        0 => 4,
        _ => return None,
    };
    let rate = [44100, 48000, 32000].get(((bits >> 10) & 3) as usize)? / divisor;
    let bitrates = if divisor == 1 {
        MPEG1_LAYER3
    } else {
        MPEG2_LAYER3
    };
    let bitrate = bitrates[((bits >> 12) & 15) as usize];
    if bitrate == 0 {
        return None;
    }
    let samples = if divisor == 1 { 1152 } else { 576 };
    let bytes = samples * 125 * bitrate / rate + ((bits >> 9) & 1);
    Some((bytes as usize, rate, u64::from(samples)))
}

fn audio_bounds(size: usize, read: &mut ReadAt<'_>) -> Option<(usize, usize)> {
    let mut start = 0_usize;
    loop {
        let mut header = [0; 10];
        read(start, &mut header).ok()?;
        if !header.starts_with(b"ID3") {
            break;
        }
        if !(2..=4).contains(&header[3]) || header[6..].iter().any(|byte| byte & 0x80 != 0) {
            return None;
        }
        let length = header[6..]
            .iter()
            .fold(0, |length, byte| (length << 7) | usize::from(*byte));
        let footer = header[3] == 4 && header[5] & 0x10 != 0;
        start = start.checked_add(10 + length + if footer { 10 } else { 0 })?;
        if start > size {
            return None;
        }
    }
    let mut end = size;
    if end - start >= 128 {
        let mut signature = [0; 3];
        read(end - 128, &mut signature).ok()?;
        if &signature == b"TAG" {
            end -= 128;
        }
    }
    Some((start, end))
}

pub(super) fn duration(size: usize, read: &mut ReadAt<'_>) -> Option<u64> {
    let (mut offset, end) = audio_bounds(size, read)?;
    let mut window = [0; 64 * 1024];
    let mut origin = offset;
    let mut limit = origin;
    let mut rate = None;
    let mut samples = 0_u64;
    while offset < end {
        let header_end = offset.checked_add(4)?;
        if header_end > limit {
            origin = offset;
            limit = offset + window.len().min(end - offset);
            read(origin, &mut window[..limit - origin]).ok()?;
        }
        let header = window[..limit - origin].get(offset - origin..header_end - origin)?;
        let (length, frame_rate, frame_samples) = frame(header.try_into().ok()?)?;
        let clock = rate.get_or_insert(frame_rate);
        if *clock != frame_rate {
            return None;
        }
        samples = samples.checked_add(frame_samples)?;
        offset = offset.checked_add(length)?;
        if offset > end {
            return None;
        }
    }
    milliseconds(samples, rate?)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn measure(bytes: &[u8]) -> Option<u64> {
        duration(bytes.len(), &mut |at, out: &mut [u8]| {
            let source = bytes
                .get(at..at + out.len())
                .ok_or_else(|| anyhow::anyhow!("outside fixture"))?;
            out.copy_from_slice(source);
            Ok(())
        })
    }

    #[test]
    fn measures_variable_bitrate_frames_and_ignores_id3_tags() {
        let mut bytes = b"ID3\x04\0\x10\0\0\0\x03abc3DI\x04\0\x10\0\0\0\x03".to_vec();
        for bitrate in [9, 11, 10].into_iter().cycle().take(240) {
            let header = [0xff, 0xfb, bitrate << 4, 0];
            let (len, _, _) = frame(header).unwrap();
            bytes.extend(header);
            bytes.resize(bytes.len() + len - 4, 0);
        }
        let tagged = bytes.len();
        bytes.extend(b"TAG");
        bytes.resize(tagged + 128, 0);
        assert_eq!(measure(&bytes), Some(6269));
        assert_eq!(measure(&bytes[..tagged - 1]), None);
        bytes[7] = 128;
        assert_eq!(measure(&bytes), None);
    }

    #[test]
    fn uses_the_low_sample_rate_frame_clock() {
        let header = [0xff, 0xf3, 0x80, 0];
        let (len, rate, samples) = frame(header).unwrap();
        assert_eq!((len, rate, samples), (208, 22050, 576));
        let mut bytes = header.to_vec();
        bytes.resize(len, 0);
        assert_eq!(measure(&bytes), Some(26));
    }
}
