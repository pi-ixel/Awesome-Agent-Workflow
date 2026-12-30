use anyhow::Result;

pub(crate) struct Pcm {
    pub offset: usize,
    pub bytes: u32,
    pub channels: u16,
    pub bits: u16,
    pub rate: u32,
    pub little_endian: bool,
}

impl Pcm {
    pub fn duration_ms(&self) -> u64 {
        let block = u64::from(self.channels) * u64::from(self.bits / 8);
        u64::from(self.bytes) / block * 1000 / u64::from(self.rate)
    }

    pub fn wave_header(&self) -> Option<[u8; 44]> {
        let block = self.channels.checked_mul(self.bits / 8)?;
        let mut header = [0; 44];
        header[..4].copy_from_slice(b"RIFF");
        header[4..8].copy_from_slice(&self.bytes.checked_add(36 + self.bytes % 2)?.to_le_bytes());
        header[8..16].copy_from_slice(b"WAVEfmt ");
        header[16..20].copy_from_slice(&16_u32.to_le_bytes());
        header[20..22].copy_from_slice(&1_u16.to_le_bytes());
        header[22..24].copy_from_slice(&self.channels.to_le_bytes());
        header[24..28].copy_from_slice(&self.rate.to_le_bytes());
        header[28..32].copy_from_slice(&self.rate.checked_mul(u32::from(block))?.to_le_bytes());
        header[32..34].copy_from_slice(&block.to_le_bytes());
        header[34..36].copy_from_slice(&self.bits.to_le_bytes());
        header[36..40].copy_from_slice(b"data");
        header[40..44].copy_from_slice(&self.bytes.to_le_bytes());
        Some(header)
    }
}

pub(crate) fn inspect(
    size: usize,
    mut read: impl FnMut(usize, &mut [u8]) -> Result<()>,
) -> Option<Pcm> {
    let mut form = [0; 12];
    read(0, &mut form).ok()?;
    if &form[..4] != b"FORM" {
        return None;
    }
    let extended = match &form[8..] {
        b"AIFF" => false,
        b"AIFC" => true,
        _ => return None,
    };
    let end = (u32::from_be_bytes(form[4..8].try_into().ok()?) as usize).checked_add(8)?;
    if end > size || end < 12 {
        return None;
    }
    let mut at = 12_usize;
    let mut info = None;
    let mut sound = None;
    while at.checked_add(8)? <= end {
        let mut chunk = [0; 8];
        read(at, &mut chunk).ok()?;
        let length = u32::from_be_bytes(chunk[4..].try_into().ok()?) as usize;
        let start = at + 8;
        let finish = start.checked_add(length)?;
        at = finish.checked_add(length % 2)?;
        if at > end {
            return None;
        }
        match &chunk[..4] {
            b"COMM" if length >= if extended { 22 } else { 18 } => {
                let mut common = [0; 22];
                read(start, &mut common[..if extended { 22 } else { 18 }]).ok()?;
                let channels = u16::from_be_bytes(common[..2].try_into().ok()?);
                let frames = u32::from_be_bytes(common[2..6].try_into().ok()?);
                let bits = u16::from_be_bytes(common[6..8].try_into().ok()?);
                let exponent = u16::from_be_bytes(common[8..10].try_into().ok()?);
                let fraction = u64::from_be_bytes(common[10..18].try_into().ok()?);
                let shift = 16446_u16.checked_sub(exponent)?;
                let rate = u32::try_from(fraction.checked_shr(u32::from(shift))?).ok()?;
                if !(1..=8).contains(&channels)
                    || !matches!(bits, 8 | 16 | 24 | 32)
                    || rate == 0
                    || frames == 0
                    || fraction >> 63 == 0
                {
                    return None;
                }
                let little_endian = match (extended, &common[18..22]) {
                    (false, _) | (true, b"NONE" | b"twos") => false,
                    (true, b"sowt") => true,
                    _ => return None,
                };
                let bytes = frames.checked_mul(u32::from(channels) * u32::from(bits / 8))?;
                info = Some((channels, bits, rate, little_endian, bytes));
            }
            b"SSND" if length >= 8 => {
                let mut header = [0; 8];
                read(start, &mut header).ok()?;
                let skip = u32::from_be_bytes(header[..4].try_into().ok()?) as usize;
                let offset = (start + 8).checked_add(skip)?;
                sound = Some((offset, finish.checked_sub(offset)?));
            }
            _ => {}
        }
        if let (Some((channels, bits, rate, little_endian, bytes)), Some((offset, available))) =
            (info, sound)
        {
            if bytes as usize > available {
                return None;
            }
            let pcm = Pcm {
                offset,
                bytes,
                channels,
                bits,
                rate,
                little_endian,
            };
            pcm.wave_header()?;
            return Some(pcm);
        }
    }
    None
}
