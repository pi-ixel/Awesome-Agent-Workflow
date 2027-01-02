#[cfg(test)]
use crate::{recent_fonts as recent, remember_font as remember};
use serde::Serialize;
use std::sync::OnceLock;

#[derive(Serialize)]
pub struct Family {
    pub name: String,
    display: String,
    east: bool,
    complex: bool,
    arabic: bool,
    hebrew: bool,
}

pub fn installed() -> &'static [Family] {
    static FONTS: OnceLock<Vec<Family>> = OnceLock::new();
    FONTS.get_or_init(|| {
        #[cfg(windows)]
        {
            enumerate()
        }
        #[cfg(not(windows))]
        {
            vec![]
        }
    })
}

pub fn find(name: &str) -> Option<&'static Family> {
    installed()
        .iter()
        .find(|f| f.name.eq_ignore_ascii_case(name) || f.display.eq_ignore_ascii_case(name))
}

// A Latin substitution must not erase independent East Asian and complex-script faces.
pub fn slots(name: &str, text: &str) -> [bool; 3] {
    if let Some(f) = find(name) {
        let complex = f.complex
            || text.chars().any(|c| match c {
                '\u{0590}'..='\u{05ff}' => f.hebrew,
                '\u{0600}'..='\u{06ff}' => f.arabic,
                _ => false,
            });
        [true, f.east, complex]
    } else {
        [true, name.chars().any(|c| matches!(c, '一'..='鿿')), false]
    }
}

#[cfg(windows)]
fn enumerate() -> Vec<Family> {
    use std::ptr::null_mut;
    use windows_sys::Win32::Graphics::{Gdi::*, GdiPlus as gp};
    let mut out = Vec::new();
    // GDI+ supplies localized family aliases. Query actual glyphs without font linking.
    unsafe {
        let mut token = 0;
        let options = gp::GdiplusStartupInput {
            GdiplusVersion: 1,
            SuppressExternalCodecs: 1,
            ..Default::default()
        };
        if gp::GdiplusStartup(&mut token, &options, null_mut()) != gp::Ok {
            return out;
        }
        let mut collection = null_mut();
        let mut count = 0;
        if gp::GdipNewInstalledFontCollection(&mut collection) == gp::Ok
            && gp::GdipGetFontCollectionFamilyCount(collection, &mut count) == gp::Ok
        {
            let mut families = vec![null_mut(); count as usize];
            let dc = CreateCompatibleDC(null_mut());
            if gp::GdipGetFontCollectionFamilyList(
                collection,
                count,
                families.as_mut_ptr(),
                &mut count,
            ) == gp::Ok
            {
                for family in families.into_iter().take(count as usize) {
                    let read = |lang| {
                        let mut buf = [0u16; 32];
                        gp::GdipGetFamilyName(family, buf.as_mut_ptr(), lang);
                        String::from_utf16_lossy(
                            &buf[..buf.iter().position(|v| *v == 0).unwrap_or(32)],
                        )
                    };
                    let mut name = read(0x409);
                    let mut display = read(0x804);
                    if name.is_empty() {
                        name = read(0);
                    }
                    if display.is_empty() {
                        display.clone_from(&name);
                    }
                    gp::GdipDeleteFontFamily(family);
                    if name.is_empty() || name.starts_with('@') {
                        continue;
                    }
                    let mut lf = LOGFONTW {
                        lfCharSet: DEFAULT_CHARSET,
                        ..Default::default()
                    };
                    for (dest, src) in lf.lfFaceName[..31].iter_mut().zip(display.encode_utf16()) {
                        *dest = src;
                    }
                    let font = CreateFontIndirectW(&lf);
                    let mut glyphs = [u16::MAX; 7];
                    if !font.is_null() {
                        let old = SelectObject(dc, font);
                        let sample = [
                            '中' as u16,
                            'あ' as u16,
                            '한' as u16,
                            'क' as u16,
                            'ก' as u16,
                            'ع' as u16,
                            'א' as u16,
                        ];
                        GetGlyphIndicesW(
                            dc,
                            sample.as_ptr(),
                            sample.len() as i32,
                            glyphs.as_mut_ptr(),
                            GGI_MARK_NONEXISTING_GLYPHS,
                        );
                        SelectObject(dc, old);
                        DeleteObject(font);
                    }
                    let has = |v: &u16| *v != 0 && *v != u16::MAX;
                    out.push(Family {
                        name,
                        display,
                        east: glyphs[..3].iter().any(has),
                        hebrew: has(&glyphs[6]),
                        arabic: has(&glyphs[5]),
                        complex: !glyphs[..3].iter().any(has) && glyphs[3..5].iter().any(has),
                    });
                }
            }
            DeleteDC(dc);
        }
        gp::GdiplusShutdown(token);
    }
    out
}

#[cfg(all(test, windows))]
#[test]
fn font_aliases_and_history() -> anyhow::Result<()> {
    assert!(installed().len() > 10);
    assert!(!slots("Arial", "Hello")[1]);
    if let Some(f) = find("Microsoft YaHei") {
        assert_eq!(f.display, "微软雅黑");
        assert!(slots("微软雅黑", "你好")[1]);
    }
    let dir = tempfile::tempdir()?;
    for f in installed().iter().take(12) {
        remember(dir.path(), &f.name)?;
    }
    remember(dir.path(), &installed()[3].display)?;
    assert_eq!(recent(dir.path()).len(), 10);
    assert_eq!(recent(dir.path())[0], installed()[3].name);
    Ok(())
}
