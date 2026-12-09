use crate::{document::Media, draft::MediaScratch, header, pptx};
use anyhow::{Context, Result, ensure};
use std::{
    io::{self, Cursor, Read},
    ops::Range,
    sync::{
        Arc, OnceLock,
        atomic::{AtomicBool, Ordering},
    },
};
use tiny_http::{Method, Request, Response, StatusCode};
use zip::{CompressionMethod, ZipArchive};

pub(crate) struct Clip {
    mime: &'static str,
    size: usize,
    storage: Storage,
    stopped: Arc<AtomicBool>,
}

enum Storage {
    Memory(Arc<Vec<u8>>, usize),
    Wave {
        source: Box<Clip>,
        pcm: pptx::aiff::Pcm,
        header: [u8; 44],
    },
    Compressed {
        source: Arc<Vec<u8>>,
        part: String,
        extracted: OnceLock<Result<Arc<MediaScratch>, String>>,
    },
}

struct WaveSamples {
    reader: Box<dyn Read>,
    stride: usize,
    samples: Cursor<Vec<u8>>,
    remaining: usize,
}

impl Read for WaveSamples {
    fn read(&mut self, buffer: &mut [u8]) -> io::Result<usize> {
        let mut written = 0;
        while written < buffer.len() {
            let count = self.samples.read(&mut buffer[written..])?;
            written += count;
            if written == buffer.len() || self.remaining == 0 {
                break;
            }
            let capacity = 4096 / self.stride * self.stride;
            let count = self.remaining.min(capacity);
            let samples = self.samples.get_mut();
            samples.resize(count, 0);
            self.reader.read_exact(samples)?;
            if self.stride == 1 {
                for byte in samples {
                    *byte ^= 0x80;
                }
            } else {
                for sample in samples.chunks_exact_mut(self.stride) {
                    sample.reverse();
                }
            }
            self.samples.set_position(0);
            self.remaining -= count;
        }
        Ok(written)
    }
}

fn wave_range(
    source: &Clip,
    pcm: &pptx::aiff::Pcm,
    header: &[u8; 44],
    range: Range<usize>,
) -> Result<Box<dyn Read>> {
    let head =
        Cursor::new(header[range.start.min(header.len())..range.end.min(header.len())].to_vec());
    let start = range.start.saturating_sub(header.len());
    let end = range.end.saturating_sub(header.len());
    let data_end = end.min(pcm.bytes as usize);
    let data: Box<dyn Read> = if start >= data_end {
        Box::new(io::empty())
    } else if pcm.little_endian && pcm.bits != 8 {
        source.read(pcm.offset + start..pcm.offset + data_end)?
    } else {
        let stride = usize::from(pcm.bits / 8);
        let aligned_start = start / stride * stride;
        let aligned_end = data_end.div_ceil(stride) * stride;
        let mut reader = WaveSamples {
            reader: source.read(pcm.offset + aligned_start..pcm.offset + aligned_end)?,
            stride,
            samples: Cursor::new(Vec::new()),
            remaining: aligned_end - aligned_start,
        };
        reader.read_exact(&mut [0; 4][..start - aligned_start])?;
        Box::new(reader.take((data_end - start) as u64))
    };
    Ok(Box::new(head.chain(data).chain(
        io::repeat(0).take(end.saturating_sub(start.max(data_end)) as u64),
    )))
}

struct Slice {
    bytes: Arc<Vec<u8>>,
    range: Range<usize>,
}

impl AsRef<[u8]> for Slice {
    fn as_ref(&self) -> &[u8] {
        &self.bytes[self.range.clone()]
    }
}

struct FileSlice {
    file: Arc<MediaScratch>,
    position: u64,
    remaining: usize,
}

impl Read for FileSlice {
    fn read(&mut self, buffer: &mut [u8]) -> io::Result<usize> {
        let limit = self.remaining.min(buffer.len());
        if limit == 0 {
            return Ok(0);
        }
        let size = self.file.read_at(self.position, &mut buffer[..limit])?;
        self.position += size as u64;
        self.remaining -= size;
        Ok(size)
    }
}

struct Cancellable<R> {
    reader: R,
    stopped: Arc<AtomicBool>,
}

impl<R: Read> Read for Cancellable<R> {
    fn read(&mut self, buffer: &mut [u8]) -> io::Result<usize> {
        if self.stopped.load(Ordering::Relaxed) {
            return Err(io::Error::new(
                io::ErrorKind::ConnectionAborted,
                "媒体预览已停止",
            ));
        }
        self.reader.read(buffer)
    }
}

impl Clip {
    pub fn memory(mime: &'static str, data: Arc<Vec<u8>>) -> Self {
        Self {
            mime,
            size: data.len(),
            storage: Storage::Memory(data, 0),
            stopped: Default::default(),
        }
    }

    pub fn embedded(source: Arc<Vec<u8>>, clip: &Media) -> Result<Self> {
        let part = clip.part.as_deref().context("媒体不可预览")?;
        let mime = pptx::clip_mime(part, clip.kind).context("媒体编码不支持预览")?;
        let (size, stored, offset) = {
            let mut archive = ZipArchive::new(Cursor::new(source.as_slice()))?;
            let entry = archive.by_name(part)?;
            (
                usize::try_from(entry.size())?,
                entry.compression() == CompressionMethod::Stored,
                usize::try_from(entry.data_start())?,
            )
        };
        ensure!(size > 0, "媒体内容为空");
        let storage = if stored {
            ensure!(
                offset
                    .checked_add(size)
                    .is_some_and(|end| end <= source.len()),
                "无效的媒体位置"
            );
            Storage::Memory(source, offset)
        } else {
            Storage::Compressed {
                source,
                part: part.to_owned(),
                extracted: OnceLock::new(),
            }
        };
        Ok(Self {
            mime,
            size,
            storage,
            stopped: Default::default(),
        })
    }

    pub fn for_browser(mut self) -> Result<Self> {
        self.mime = match self.mime {
            "video/3gpp" | "video/3gpp2" => "video/mp4",
            "audio/3gpp" | "audio/3gpp2" => "audio/mp4",
            mime => mime,
        };
        if self.mime != "audio/aiff" {
            return Ok(self);
        }
        let pcm = self
            .read_metadata(|read| pptx::aiff::inspect(self.size, read))
            .context("AIFF 需要完整的 PCM 音频")?;
        let header = pcm.wave_header().context("AIFF 超出 WAV 预览范围")?;
        Ok(Self {
            mime: "audio/wav",
            size: header.len() + pcm.bytes as usize + (pcm.bytes % 2) as usize,
            stopped: self.stopped.clone(),
            storage: Storage::Wave {
                source: Box::new(self),
                pcm,
                header,
            },
        })
    }

    #[cfg(test)]
    pub fn mime(&self) -> &'static str {
        self.mime
    }

    #[cfg(test)]
    pub fn size(&self) -> usize {
        self.size
    }

    pub fn read(&self, range: Range<usize>) -> Result<Box<dyn Read>> {
        ensure!(!self.stopped.load(Ordering::Relaxed), "媒体预览已停止");
        ensure!(
            range.start <= range.end && range.end <= self.size,
            "媒体读取范围无效"
        );
        let reader: Box<dyn Read> = match &self.storage {
            Storage::Wave {
                source,
                pcm,
                header,
            } => wave_range(source, pcm, header, range)?,
            Storage::Memory(bytes, offset) => Box::new(Cursor::new(Slice {
                bytes: bytes.clone(),
                range: offset + range.start..offset + range.end,
            })),
            Storage::Compressed {
                source,
                part,
                extracted,
            } => {
                let extract = || -> Result<Arc<MediaScratch>> {
                    let mut archive = ZipArchive::new(Cursor::new(source.as_slice()))?;
                    let entry = archive.by_name(part)?;
                    let mut reader = Cancellable {
                        reader: entry,
                        stopped: self.stopped.clone(),
                    };
                    Ok(Arc::new(MediaScratch::collect(
                        &mut reader,
                        self.size as u64,
                    )?))
                };
                let file = extracted
                    .get_or_init(|| extract().map_err(|err| err.to_string()))
                    .as_ref()
                    .map_err(|err| anyhow::anyhow!("{err}"))?;
                Box::new(FileSlice {
                    file: file.clone(),
                    position: range.start as u64,
                    remaining: range.len(),
                })
            }
        };
        Ok(Box::new(Cancellable {
            reader,
            stopped: self.stopped.clone(),
        }))
    }

    pub fn duration_ms(&self) -> Option<u64> {
        if let Storage::Wave { pcm, .. } = &self.storage {
            return Some(pcm.duration_ms());
        }
        self.read_metadata(|read| pptx::clip_duration(self.mime, self.size, read))
    }

    fn read_metadata<T>(
        &self,
        inspect: impl FnOnce(&mut dyn FnMut(usize, &mut [u8]) -> Result<()>) -> Option<T>,
    ) -> Option<T> {
        match &self.storage {
            Storage::Wave { .. } => unreachable!("仅原始媒体需要读取元数据"),
            Storage::Memory(_, _) => inspect(&mut |at, buffer| {
                self.read(at..at.checked_add(buffer.len()).context("无效的媒体位置")?)?
                    .read_exact(buffer)?;
                Ok(())
            }),
            Storage::Compressed { source, part, .. } => {
                let mut zip = ZipArchive::new(Cursor::new(source.as_slice())).ok()?;
                let mut entry = zip.by_name(part).ok()?;
                let mut position = 0_usize;
                inspect(&mut |at, buffer| {
                    let skip = at.checked_sub(position).context("媒体元数据读取顺序无效")?;
                    let skipped = io::copy(&mut (&mut entry).take(skip as u64), &mut io::sink())?;
                    ensure!(skipped == skip as u64, "媒体内容不完整");
                    entry.read_exact(buffer)?;
                    position = at.checked_add(buffer.len()).context("媒体元数据位置无效")?;
                    Ok(())
                })
            }
        }
    }
}

pub(crate) struct Playback {
    pub asset: String,
    pub clip: Arc<Clip>,
}

impl Drop for Playback {
    fn drop(&mut self) {
        self.clip.stopped.store(true, Ordering::Relaxed);
    }
}

#[derive(Debug, PartialEq, Eq)]
enum Requested {
    Full,
    Bytes(Range<usize>),
    Unsatisfiable,
}

fn requested(range: Option<&str>, size: usize) -> Requested {
    let Some((start, end)) = range
        .and_then(|range| range.strip_prefix("bytes="))
        .filter(|value| !value.contains(','))
        .and_then(|range| range.split_once('-'))
    else {
        return Requested::Full;
    };
    if size == 0 {
        return Requested::Unsatisfiable;
    }
    if start.is_empty() {
        return match end.parse::<u64>() {
            Ok(0) => Requested::Unsatisfiable,
            Ok(length) => Requested::Bytes(
                size.saturating_sub(usize::try_from(length).unwrap_or(usize::MAX))..size,
            ),
            Err(_) => Requested::Full,
        };
    }
    let Ok(start) = start.parse::<u64>() else {
        return Requested::Full;
    };
    let end = if end.is_empty() {
        size as u64 - 1
    } else {
        let Ok(end) = end.parse::<u64>() else {
            return Requested::Full;
        };
        end
    };
    if start >= size as u64 || end < start {
        Requested::Unsatisfiable
    } else {
        Requested::Bytes(start as usize..end.min(size as u64 - 1) as usize + 1)
    }
}

pub(crate) fn respond(req: Request, clip: Arc<Clip>) {
    let head = req.method() == &Method::Head;
    let range = if head {
        None
    } else {
        req.headers()
            .iter()
            .find(|h| h.field.equiv("Range"))
            .map(|h| h.value.as_str())
    };
    let mut headers = vec![
        header(b"Content-Type", clip.mime.as_bytes()),
        header(b"Accept-Ranges", b"bytes"),
        header(b"Cache-Control", b"no-store"),
        header(b"Cross-Origin-Resource-Policy", b"same-origin"),
        header(b"X-Content-Type-Options", b"nosniff"),
    ];
    let (status, range) = match requested(range, clip.size) {
        Requested::Full => (200, 0..clip.size),
        Requested::Bytes(range) => {
            let value = format!("bytes {}-{}/{}", range.start, range.end - 1, clip.size);
            headers.push(header(b"Content-Range", value.as_bytes()));
            (206, range)
        }
        Requested::Unsatisfiable => {
            let value = format!("bytes */{}", clip.size);
            headers.push(header(b"Content-Range", value.as_bytes()));
            (416, 0..0)
        }
    };
    let length = range.len();
    let reader: Box<dyn Read> = if head || range.is_empty() {
        Box::new(io::empty())
    } else {
        match clip.read(range) {
            Ok(reader) => reader,
            Err(_) => {
                let _ = req.respond(Response::empty(500));
                return;
            }
        }
    };
    let response = Response::new(StatusCode(status), headers, reader, Some(length), None)
        .with_chunked_threshold(usize::MAX);
    let _ = req.respond(response);
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::document::{MediaKind, MediaPlayback};
    use std::io::Write;
    use zip::{ZipWriter, write::SimpleFileOptions};

    #[test]
    fn wave_preview_preserves_padding_and_converts_unaligned_pcm_ranges() -> Result<()> {
        let mono = pptx::aiff::Pcm {
            offset: 2,
            bytes: 3,
            channels: 1,
            bits: 8,
            rate: 8000,
            little_endian: false,
        };
        let source = Clip::memory("audio/aiff", Arc::new(vec![9, 9, 128, 0, 127]));
        let header = mono.wave_header().context("缺少 WAV 头部")?;
        assert_eq!(&header[4..8], &40_u32.to_le_bytes());
        let mut data = Vec::new();
        wave_range(&source, &mono, &header, 42..48)?.read_to_end(&mut data)?;
        assert_eq!(data, [0, 0, 0, 128, 255, 0]);
        data.clear();
        wave_range(&source, &mono, &header, 47..48)?.read_to_end(&mut data)?;
        assert_eq!(data, [0]);

        let pcm = pptx::aiff::Pcm {
            offset: 0,
            bytes: 6,
            bits: 24,
            ..mono
        };
        let source = Clip::memory("audio/aiff", Arc::new(vec![1, 2, 3, 4, 5, 6]));
        let header = pcm.wave_header().context("缺少 WAV 头部")?;
        data.clear();
        wave_range(&source, &pcm, &header, 45..49)?.read_to_end(&mut data)?;
        assert_eq!(data, [2, 1, 6, 5]);
        Ok(())
    }

    #[test]
    fn handles_closed_open_and_suffix_byte_ranges() {
        assert_eq!(requested(None, 10), Requested::Full);
        assert_eq!(requested(Some("bytes=3-6"), 10), Requested::Bytes(3..7));
        assert_eq!(requested(Some("bytes=7-"), 10), Requested::Bytes(7..10));
        assert_eq!(requested(Some("bytes=7-100"), 10), Requested::Bytes(7..10));
        assert_eq!(requested(Some("bytes=-4"), 10), Requested::Bytes(6..10));
        assert_eq!(requested(Some("bytes=-40"), 10), Requested::Bytes(0..10));
        assert_eq!(requested(Some("bytes=10-"), 10), Requested::Unsatisfiable);
        assert_eq!(requested(Some("bytes=4-1"), 10), Requested::Unsatisfiable);
        assert_eq!(requested(Some("bytes=0-1,4-5"), 10), Requested::Full);
    }

    #[test]
    fn compressed_media_is_extracted_once_and_active_reads_stop_on_release() -> Result<()> {
        let mut archive = ZipWriter::new(Cursor::new(Vec::new()));
        let part = "ppt/media/test.wav";
        archive.start_file(
            part,
            SimpleFileOptions::default().compression_method(CompressionMethod::Deflated),
        )?;
        archive.write_all(b"0123456789")?;
        let clip = Arc::new(Clip::embedded(
            Arc::new(archive.finish()?.into_inner()),
            &Media {
                kind: MediaKind::Audio,
                part: Some(part.into()),
                asset: None,
                playback: MediaPlayback::default(),
                can_trim: false,
                can_edit_playback: false,
                can_edit_autoplay: false,
                version: 0,
            },
        )?);
        let Storage::Compressed { extracted, .. } = &clip.storage else {
            anyhow::bail!("预期使用压缩媒体");
        };
        assert!(extracted.get().is_none());
        let grant = Playback {
            asset: String::new(),
            clip: clip.clone(),
        };
        let mut first = clip.read(2..6)?;
        let mut second = clip.read(7..10)?;
        assert!(extracted.get().is_some());
        let mut bytes = [0; 2];
        first.read_exact(&mut bytes)?;
        assert_eq!(&bytes, b"23");
        second.read_exact(&mut bytes)?;
        assert_eq!(&bytes, b"78");
        first.read_exact(&mut bytes)?;
        assert_eq!(&bytes, b"45");
        drop(grant);
        assert_eq!(
            second.read(&mut bytes).unwrap_err().kind(),
            io::ErrorKind::ConnectionAborted
        );
        assert!(clip.read(0..3).is_err());
        Ok(())
    }
}
