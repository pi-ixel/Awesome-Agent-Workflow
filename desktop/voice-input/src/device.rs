#[repr(C, packed(2))]
struct Format {
    tag: u16,
    ch: u16,
    rate: u32,
    bytes: u32,
    align: u16,
    bits: u16,
    extra: u16,
}
#[repr(C)]
struct Header {
    data: *mut i16,
    len: u32,
    recorded: u32,
    user: usize,
    flags: u32,
    loops: u32,
    next: usize,
    res: usize,
}
#[link(name = "winmm")]
unsafe extern "system" {
    fn waveInOpen(
        h: *mut usize,
        id: u32,
        f: *const Format,
        callback: usize,
        instance: usize,
        flags: u32,
    ) -> u32;
    fn waveInPrepareHeader(h: usize, p: *mut Header, n: u32) -> u32;
    fn waveInAddBuffer(h: usize, p: *mut Header, n: u32) -> u32;
    fn waveInStart(h: usize) -> u32;
    fn waveInReset(h: usize) -> u32;
    fn waveInUnprepareHeader(h: usize, p: *mut Header, n: u32) -> u32;
    fn waveInClose(h: usize) -> u32;
}
#[repr(C)]
#[derive(Default)]
struct Caps {
    manufacturer: u16,
    product: u16,
    version: u32,
    name: [u16; 32],
    formats: u32,
    channels: u16,
    reserved: u16,
}
unsafe extern "system" {
    fn waveInGetNumDevs() -> u32;
    fn waveInGetDevCapsW(id: usize, out: *mut Caps, size: u32) -> u32;
}
pub fn devices() -> Vec<serde_json::Value> {
    unsafe {
        (0..waveInGetNumDevs()).filter_map(|id|{
let mut caps=Caps::default();
(waveInGetDevCapsW(id as usize,&mut caps,std::mem::size_of::<Caps>() as u32)==0).then(||serde_json::json!({"id":id,"name":String::from_utf16_lossy(&caps.name).trim_end_matches('\0')}))
}).collect()
    }
}
use std::{
    sync::{
        atomic::{AtomicU8, Ordering},
        mpsc::SyncSender,
    },
    time::{Duration, Instant},
};
pub fn record(
    id: u32,
    tx: SyncSender<Vec<f32>>,
    stop: &AtomicU8,
    timeout: u64,
    gate: f32,
) -> Result<(), &'static str> {
    unsafe {
        let fmt = Format {
            tag: 1,
            ch: 1,
            rate: 16000,
            bytes: 32000,
            align: 2,
            bits: 16,
            extra: 0,
        };
        let mut h = 0;
        let n = std::mem::size_of::<Header>() as u32;
        let rc = waveInOpen(&mut h, id, &fmt, 0, 0, 0);
        if rc != 0 {
            return Err(match rc {
                4 => "busy",
                8 => "permission",
                _ => "noDevice",
            });
        }
        let mut buffers = vec![[0i16; 320]; 32];
        let mut hdrs: Vec<Header> = buffers
            .iter_mut()
            .map(|x| Header {
                data: x.as_mut_ptr(),
                len: 640,
                recorded: 0,
                user: 0,
                flags: 0,
                loops: 0,
                next: 0,
                res: 0,
            })
            .collect();
        let mut prepared = 0;
        let result = (|| {
            for q in &mut hdrs {
                if waveInPrepareHeader(h, q, n) != 0 {
                    return Err("device");
                }
                prepared += 1;
                if waveInAddBuffer(h, q, n) != 0 {
                    return Err("device");
                }
            }
            if waveInStart(h) != 0 {
                return Err("permission");
            }
            tx.send(vec![]).map_err(|_| "closed")?;
            let mut k = 0;
            let mut tick = Instant::now();
            let mut quiet = 0;
            while stop.load(Ordering::Acquire) == 0 {
                let q = &raw mut hdrs[k];
                if std::ptr::read_volatile(&raw const (*q).flags) & 1 == 0 {
                    if tick.elapsed().as_secs() >= 2 {
                        return Err("disconnected");
                    }
                    std::thread::sleep(Duration::from_millis(5));
                    continue;
                }
                tick = Instant::now();
                if (*q).recorded != 640 {
                    return Err("disconnected");
                }
                let mut frame = buffers[k].map(|v| v as f32 / 32768.);
                if waveInAddBuffer(h, q, n) != 0 {
                    return Err("disconnected");
                }
                k = (k + 1) % hdrs.len();
                let rms = (frame.iter().map(|x| x * x).sum::<f32>() / 320.).sqrt();
                if rms < gate {
                    frame.fill(0.)
                }
                if frame.iter().any(|v| v.abs() > 0.009) {
                    quiet = 0
                } else {
                    quiet += 20
                }
                tx.try_send(frame.to_vec()).map_err(|_| "overload")?;
                if timeout > 0 && quiet >= timeout * 1000 {
                    break;
                }
            }
            Ok(())
        })();
        waveInReset(h);
        for q in hdrs.iter_mut().take(prepared) {
            waveInUnprepareHeader(h, q, n);
        }
        waveInClose(h);
        result
    }
}
