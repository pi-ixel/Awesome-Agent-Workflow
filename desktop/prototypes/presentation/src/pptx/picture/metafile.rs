use anyhow::{Result, ensure};
use std::{
    ffi::c_void,
    ptr::{null, null_mut},
};
use windows_sys::{
    Win32::{
        Graphics::GdiPlus::{
            GdipBitmapSetResolution, GdipCreateBitmapFromScan0, GdipCreateMetafileFromStream,
            GdipDeleteGraphics, GdipDisposeImage, GdipDrawImageRectI, GdipGetImageGraphicsContext,
            GdipGetImageHeight, GdipGetImageHorizontalResolution, GdipGetImageVerticalResolution,
            GdipGetImageWidth, GdipGraphicsClear, GdipSaveImageToStream, GdiplusShutdown,
            GdiplusStartup, GdiplusStartupInput, GpGraphics, GpImage, Ok as GDI_OK, Status,
        },
        UI::Shell::SHCreateMemStream,
    },
    core::GUID,
};

const MAX_EDGE: u32 = 2048;
const ARGB32: i32 = 0x0026200a;
const PNG_ENCODER: GUID = GUID::from_u128(0x557cf406_1a04_11d3_9a73_0000f81ef32e);

pub(super) fn dimensions(mime: &str, bytes: &[u8]) -> Result<[f64; 2]> {
    load(mime, bytes, |image| {
        let (pixels, density) = image.metrics()?;
        Ok(std::array::from_fn(|axis| {
            f64::from(pixels[axis]) * 96. / f64::from(density[axis])
        }))
    })
}

pub(super) fn preview(mime: &str, bytes: &[u8]) -> Result<Vec<u8>> {
    // The loaded image and its source stream stay alive until encoding finishes.
    load(mime, bytes, |image| unsafe {
        let ([width, height], [dpi_x, dpi_y]) = image.metrics()?;
        let longest = width.max(height);
        let scale = f64::from(longest.clamp(512, MAX_EDGE)) / f64::from(longest);
        let [w, h] = [width, height].map(|n| (f64::from(n) * scale).round().max(1.) as i32);
        let mut bitmap = null_mut();
        check(
            GdipCreateBitmapFromScan0(w, h, 0, ARGB32, null(), &mut bitmap),
            "创建位图",
        )?;
        let bitmap = Image(bitmap.cast());
        check(
            GdipBitmapSetResolution(bitmap.0.cast(), dpi_x * scale as f32, dpi_y * scale as f32),
            "设置预览分辨率",
        )?;
        {
            let mut graphics = null_mut();
            check(
                GdipGetImageGraphicsContext(bitmap.0, &mut graphics),
                "创建绘图上下文",
            )?;
            let graphics = Graphics(graphics);
            check(GdipGraphicsClear(graphics.0, 0), "清空位图")?;
            check(
                GdipDrawImageRectI(graphics.0, image.0, 0, 0, w, h),
                "绘制图元文件",
            )?;
        }
        let output = Stream::new(&[])?;
        check(
            GdipSaveImageToStream(bitmap.0, output.0, &PNG_ENCODER, null()),
            "编码预览",
        )?;
        output.bytes()
    })
}

fn load<T>(mime: &str, bytes: &[u8], use_image: impl FnOnce(&Image) -> Result<T>) -> Result<T> {
    ensure!(has_signature(mime, bytes), "图元文件编码与扩展名不一致");
    let mut token = 0;
    let options = GdiplusStartupInput {
        GdiplusVersion: 1,
        SuppressExternalCodecs: 1,
        ..Default::default()
    };
    // The GDI+ objects are dropped before shutdown. The source stream outlives its image.
    unsafe {
        check(GdiplusStartup(&mut token, &options, null_mut()), "初始化")?;
        let _gdi = Gdi(token);
        let source = Stream::new(bytes)?;
        let mut metafile = null_mut();
        check(
            GdipCreateMetafileFromStream(source.0, &mut metafile),
            "读取图元文件",
        )?;
        let image = Image(metafile.cast());
        use_image(&image)
    }
}

pub(super) fn has_signature(mime: &str, bytes: &[u8]) -> bool {
    match mime {
        "image/emf" => bytes.starts_with(&[1, 0, 0, 0]) && bytes.get(40..44) == Some(b" EMF"),
        "image/wmf" => {
            bytes.starts_with(&[0xd7, 0xcd, 0xc6, 0x9a])
                || matches!(bytes.get(..6), Some([1 | 2, 0, 9, 0, 0, 1 | 3]))
        }
        _ => false,
    }
}

fn check(status: Status, operation: &str) -> Result<()> {
    ensure!(status == GDI_OK, "无法{operation}（GDI+ {status}）");
    Ok(())
}

struct Gdi(usize);
impl Drop for Gdi {
    fn drop(&mut self) {
        unsafe { GdiplusShutdown(self.0) }
    }
}

struct Image(*mut GpImage);
impl Image {
    fn metrics(&self) -> Result<([u32; 2], [f32; 2])> {
        unsafe {
            let [mut width, mut height] = [0; 2];
            check(GdipGetImageWidth(self.0, &mut width), "读取宽度")?;
            check(GdipGetImageHeight(self.0, &mut height), "读取高度")?;
            ensure!(width > 0 && height > 0, "图元文件没有有效尺寸");

            let [mut dpi_x, mut dpi_y] = [96.; 2];
            check(
                GdipGetImageHorizontalResolution(self.0, &mut dpi_x),
                "读取横向分辨率",
            )?;
            check(
                GdipGetImageVerticalResolution(self.0, &mut dpi_y),
                "读取纵向分辨率",
            )?;
            let density = [dpi_x, dpi_y].map(|dpi| {
                if dpi.is_finite() && dpi > 0. {
                    dpi
                } else {
                    96.
                }
            });
            Ok(([width, height], density))
        }
    }
}
impl Drop for Image {
    fn drop(&mut self) {
        unsafe { GdipDisposeImage(self.0) };
    }
}

struct Graphics(*mut GpGraphics);
impl Drop for Graphics {
    fn drop(&mut self) {
        unsafe { GdipDeleteGraphics(self.0) };
    }
}

// The initial IUnknown, ISequentialStream, and IStream vtable entries used here.
#[repr(C)]
struct StreamVTable {
    query_interface: *const c_void,
    add_ref: *const c_void,
    release: unsafe extern "system" fn(*mut c_void) -> u32,
    read: unsafe extern "system" fn(*mut c_void, *mut u8, u32, *mut u32) -> i32,
    write: *const c_void,
    seek: unsafe extern "system" fn(*mut c_void, i64, u32, *mut u64) -> i32,
}

struct Stream(*mut c_void);
impl Stream {
    fn new(bytes: &[u8]) -> Result<Self> {
        let len = u32::try_from(bytes.len())?;
        let data = if bytes.is_empty() {
            null()
        } else {
            bytes.as_ptr()
        };
        // SHCreateMemStream owns a copy of the input.
        let ptr = unsafe { SHCreateMemStream(data, len) };
        ensure!(!ptr.is_null(), "无法创建图元文件内存流");
        Ok(Self(ptr))
    }

    fn vtable(&self) -> &StreamVTable {
        // SAFETY: The owned, non-null SHCreateMemStream result implements IStream.
        unsafe { &**self.0.cast::<*const StreamVTable>() }
    }

    fn bytes(&self) -> Result<Vec<u8>> {
        let stream = self.vtable();
        let mut len = 0_u64;
        unsafe {
            ensure!(
                (stream.seek)(self.0, 0, 2, &mut len) >= 0,
                "无法读取预览大小"
            );
            ensure!(len <= u64::from(MAX_EDGE).pow(2) * 5, "图元文件预览过大");
            ensure!((stream.seek)(self.0, 0, 0, null_mut()) >= 0, "无法定位预览");
            let mut png = vec![0_u8; len as usize];
            let mut read = 0;
            ensure!(
                (stream.read)(self.0, png.as_mut_ptr(), len as u32, &mut read) >= 0
                    && u64::from(read) == len,
                "图元文件预览未写完整"
            );
            Ok(png)
        }
    }
}
impl Drop for Stream {
    fn drop(&mut self) {
        unsafe { (self.vtable().release)(self.0) };
    }
}

#[test]
fn malformed_metafile_is_rejected() {
    let mut header = vec![0; 44];
    header[0] = 1;
    header[40..44].copy_from_slice(b" EMF");
    assert!(preview("image/wmf", &header).is_err());
    assert!(preview("image/emf", &header).is_err());
}
