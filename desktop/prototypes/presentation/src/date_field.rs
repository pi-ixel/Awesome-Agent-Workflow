use serde::{Deserialize, Serialize};

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub(crate) struct DateField {
    pub format: u8,
    pub language: String,
}

impl DateField {
    pub const FORMATS: std::ops::RangeInclusive<u8> = 1..=21;

    pub fn parse(field_type: &str, language: Option<&str>) -> Option<Self> {
        let format = if let Some(suffix) = field_type.strip_prefix("uaqdatetime") {
            let index: u8 = suffix.parse().ok()?;
            (1..=7).contains(&index).then(|| index + 14)?
        } else {
            let suffix = field_type.strip_prefix("datetime")?;
            if suffix.eq_ignore_ascii_case("FigureOut") {
                14
            } else {
                let index = suffix.parse().ok()?;
                if !(1..=14).contains(&index) {
                    return None;
                }
                index
            }
        };
        Some(Self {
            format,
            language: language.unwrap_or_default().into(),
        })
    }

    pub fn field_type(&self) -> String {
        match self.format {
            14 => "datetimeFigureOut".into(),
            15..=21 => format!("uaqdatetime{}", self.format - 14),
            _ => format!("datetime{}", self.format),
        }
    }
}

#[test]
fn alternate_field_names_round_trip() {
    for (format, name) in [
        (14, "datetimeFigureOut"),
        (15, "uaqdatetime1"),
        (21, "uaqdatetime7"),
    ] {
        let field = DateField::parse(name, Some("ar-SA")).unwrap();
        assert_eq!(field.format, format);
        assert_eq!(field.field_type(), name);
    }
    for name in [
        "datetime15",
        "uaqdatetime0",
        "uaqdatetime8",
        "uaqdatetime255",
    ] {
        assert!(DateField::parse(name, None).is_none());
    }
}

#[cfg(windows)]
pub(crate) use windows::DateClock;

#[cfg(not(windows))]
#[derive(Clone)]
pub(crate) struct DateClock;

#[cfg(not(windows))]
impl DateClock {
    pub fn now() -> Self {
        Self
    }

    pub fn locale() -> String {
        String::new()
    }

    pub fn short_date_pattern() -> Option<String> {
        None
    }

    pub fn render(&self, _field: &DateField) -> Option<String> {
        None
    }
}

#[cfg(windows)]
mod windows {
    use super::DateField;
    use std::ptr::{null, null_mut};
    use windows_sys::Win32::{
        Foundation::SYSTEMTIME,
        Globalization::{
            CAL_HIJRI, CAL_SMONTHNAME1, DATE_USE_ALT_CALENDAR, GetCalendarInfoEx, GetDateFormatEx,
            GetLocaleInfoEx, GetTimeFormatEx, GetUserDefaultLocaleName, LOCALE_SSHORTDATE,
        },
        System::SystemInformation::GetLocalTime,
    };

    #[derive(Clone)]
    pub(crate) struct DateClock(SYSTEMTIME);

    impl DateClock {
        pub fn now() -> Self {
            let mut time = SYSTEMTIME::default();
            // GetLocalTime 写入完整的 SYSTEMTIME。
            unsafe { GetLocalTime(&mut time) };
            Self(time)
        }

        pub fn locale() -> String {
            let mut name = [0; 85];
            // Win32 要求缓冲区足以容纳最长区域名称及终止符。
            let len = unsafe { GetUserDefaultLocaleName(name.as_mut_ptr(), name.len() as i32) };
            if len > 1 {
                String::from_utf16_lossy(&name[..len as usize - 1])
            } else {
                String::new()
            }
        }

        pub fn short_date_pattern() -> Option<String> {
            formatted(|buffer, len| {
                // NULL selects the current user's locale and its short-date override.
                unsafe { GetLocaleInfoEx(null(), LOCALE_SSHORTDATE, buffer, len) }
            })
            .map(|pattern| pattern.replace('\'', "\""))
        }

        pub fn render(&self, field: &DateField) -> Option<String> {
            let language = if field.language.is_empty() {
                Self::locale()
            } else {
                field.language.clone()
            };
            let regional = language.to_ascii_lowercase();
            let locale = wide(match regional.as_str() {
                "zh-hant" => "zh-TW",
                _ => &language,
            });
            let locale = if language.is_empty() {
                null()
            } else {
                locale.as_ptr()
            };
            match (regional.as_str(), field.format) {
                ("ar-sa" | "ar-eg", _) => return self.arabic_date(&regional, locale, field.format),
                ("he-il", _) => return self.hebrew_date(locale, field.format),
                ("fa-ir", _) => return self.persian_date(locale, field.format),
                ("hi-in", _) => return self.hindi_date(locale, field.format),
                ("ja-jp", 3 | 6 | 7) => return self.japanese_era(locale, field.format),
                ("fi-fi", 2 | 4) => {
                    let weekday = if field.format == 2 {
                        self.date(locale, 0, "dddd ")?
                    } else {
                        String::new()
                    };
                    return Some(format!(
                        "{weekday}{}. {} {}",
                        self.0.wDay,
                        self.date(locale, 0, "MMMM")?,
                        self.0.wYear,
                    ));
                }
                ("fi-fi", 7) => {
                    let with_day = self.date(locale, 0, "d MMM")?;
                    let (_, month) = with_day.split_once(' ')?;
                    return Some(format!("{month}-{:02}", self.0.wYear % 100).replace(".-", "-"));
                }
                ("hr-hr", 6) => {
                    let dated_month = self.date(locale, 0, "d MMMM yy")?;
                    return Some(dated_month.split_once(' ')?.1.to_owned());
                }
                ("ko-kr", 3 | 7) => {
                    let mut text = format!(
                        "단기 {}년 {}월",
                        u32::from(self.0.wYear) + 2333,
                        self.0.wMonth
                    );
                    if field.format == 3 {
                        text.push_str(&format!(" {}일", self.0.wDay));
                    }
                    return Some(text);
                }
                ("zh-tw" | "zh-hant", 6..=9) => {
                    let mut text = format!(
                        "{}年{}月{}日",
                        localized_digits(&self.0.wYear.to_string(), "○一二三四五六七八九"),
                        kanji_number(self.0.wMonth),
                        kanji_number(self.0.wDay)
                    );
                    if field.format != 8 {
                        text.push_str(&self.date(locale, 0, "dddd")?);
                    }
                    return Some(text);
                }
                _ => {}
            }
            let patterns = regional_patterns(&regional);
            let regional_short_date = patterns.is_some()
                || matches!(
                    regional.as_str(),
                    "ja-jp" | "ko-kr" | "zh-tw" | "zh-hant" | "th-th" | "vi-vn"
                );
            let (date, time, separator) = if field.format == 14 && !regional_short_date {
                (Some(""), None, "")
            } else {
                let index = if field.format == 14 {
                    0
                } else {
                    usize::from(field.format.checked_sub(1)?)
                };
                let patterns = match regional.as_str() {
                    "zh-cn" | "zh-hans" => &ZH_CN,
                    "zh-tw" | "zh-hant" => &ZH_TW,
                    "ja-jp" => &JA_JP,
                    "ko-kr" => &KO_KR,
                    "th-th" => &TH_TH,
                    "en-us" => &EN_US,
                    "en-gb" => &EN_GB,
                    "fr-fr" => &FR_FR,
                    "de-de" => &DE_DE,
                    "es-es" => &ES_ES,
                    "pt-br" => &PT_BR,
                    "vi-vn" => &VI_VN,
                    _ => patterns.as_ref()?,
                };
                *patterns.get(index)?
            };
            let mut text = String::new();
            if let Some(date) = date {
                text = self.date(locale, 0, date)?;
            }
            if let Some(time) = time {
                text.push_str(separator);
                text.push_str(&self.time(locale, time)?);
            }
            if regional == "th-th" && (8..=13).contains(&field.format) {
                text = localized_digits(&text, "๐๑๒๓๔๕๖๗๘๙");
            }
            if regional == "fi-fi" && field.format == 5 {
                text = text.replace(".-", "-");
            }
            if matches!(
                (regional.as_str(), field.format),
                ("ru-ru", 6) | ("uk-ua", 7)
            ) {
                text = text.to_lowercase();
            }
            Some(text)
        }

        fn hindi_date(&self, locale: *const u16, format: u8) -> Option<String> {
            const SAKA_MONTHS: [&str; 12] = [
                "चैत्र",
                "वैशाख",
                "ज्येष्ठ",
                "आषाढ़",
                "श्रावण",
                "भाद्र",
                "आश्विन",
                "कार्तिक",
                "अग्रहायन",
                "पौष",
                "माघ",
                "फाल्गुन",
            ];
            const GREGORIAN_MONTHS: [&str; 12] = [
                "जनवरी",
                "फरवरी",
                "मार्च",
                "अप्रैल",
                "मई",
                "जून",
                "जुलाई",
                "अगस्त",
                "सितम्बर",
                "अक्टूबर",
                "नवम्बर",
                "दिसम्बर",
            ];
            let time = |pattern| self.time(locale, pattern);
            let weekday = || self.date(locale, 0, "dddd");
            let period = if self.0.wHour < 12 {
                "पूर्वाह्न"
            } else {
                "अपराह्न"
            };
            let day = self.0.wDay;
            let year = self.0.wYear;
            let gregorian_month =
                GREGORIAN_MONTHS.get(usize::from(self.0.wMonth.checked_sub(1)?))?;
            let gregorian_short = || self.date(locale, 0, "dd/MM/yy");
            let (saka_year, month, saka_day) = saka_date(year, self.0.wMonth, day)?;
            let saka_month = SAKA_MONTHS[usize::from(month - 1)];
            let (value, devanagari) = match format {
                1 | 14 => (
                    format!("{}, {saka_day} {saka_month} {saka_year}", weekday()?),
                    false,
                ),
                2 => (format!("{saka_day} {saka_month} {saka_year}"), false),
                3 => (format!("{saka_day:02}/{month:02}/{saka_year}"), true),
                4 => (format!("{saka_day}-{saka_month}-{saka_year}"), false),
                5 => (format!("{saka_day} {saka_month}. {saka_year}"), true),
                6 => (
                    format!(
                        "{saka_day:02}/{month:02}/{:02} {}",
                        saka_year % 100,
                        time("HH:mm")?
                    ),
                    true,
                ),
                7 => (format!("{} {period}", time("HH:mm")?), true),
                8 => (gregorian_short()?, true),
                9 => (
                    format!("{}, {day} {gregorian_month} {year}", weekday()?),
                    false,
                ),
                10 => (format!("{day}-{gregorian_month}-{year}"), false),
                11 => (format!("{gregorian_month}-{:02}", year % 100), true),
                12 => (format!("{} {}", gregorian_short()?, time("HH:mm")?), true),
                13 => (format!("{} {period}", time("HH:mm:ss")?), true),
                _ => return None,
            };
            Some(if devanagari {
                localized_digits(&value, "०१२३४५६७८९")
            } else {
                value
            })
        }

        fn date(&self, locale: *const u16, flags: u32, pattern: &str) -> Option<String> {
            let picture = wide(pattern);
            let picture = if pattern.is_empty() {
                null()
            } else {
                picture.as_ptr()
            };
            formatted(|buffer, len| {
                // 日期、语言和格式在调用期间有效。长度与输出缓冲区配套。
                unsafe { GetDateFormatEx(locale, flags, &self.0, picture, buffer, len, null()) }
            })
        }

        fn time(&self, locale: *const u16, pattern: &str) -> Option<String> {
            let picture = wide(pattern);
            formatted(|buffer, len| {
                // 时间、语言、格式与输出缓冲区在调用期间有效。
                unsafe { GetTimeFormatEx(locale, 0, &self.0, picture.as_ptr(), buffer, len) }
            })
        }

        fn arabic_date(&self, regional: &str, locale: *const u16, format: u8) -> Option<String> {
            if (8..=13).contains(&format) {
                let syrian = wide("ar-SY");
                let pattern = [
                    "dd MMMM'، 'yy",
                    "d MMMM yyyy",
                    "dddd'، 'dd MMMM'، 'yyyy",
                    "MMMM-yy",
                    "dd/MM/yyyy",
                    "d-MMMM-yy",
                ][usize::from(format - 8)];
                let mut date = self.date(syrian.as_ptr(), 0, pattern)?;
                if format == 12 {
                    date.push(' ');
                    date.push_str(&self.time(locale, "hh:mm tt")?);
                }
                return Some(date);
            }
            let format = match format {
                1..=7 => format,
                14 => 1,
                15..=21 => format - 14,
                _ => return None,
            };
            let (day, month, year, name) = if regional == "ar-eg" {
                let (year, month, day) = egyptian_hijri_date(&self.0)?;
                (
                    day,
                    month,
                    year,
                    EGYPTIAN_HIJRI_MONTHS[(month - 1) as usize].to_owned(),
                )
            } else {
                let date = self.date(locale, 0, "dd'|'MM'|'yyyy'|'MMMM")?;
                let mut parts = date.split('|');
                (
                    parts.next()?.parse().ok()?,
                    parts.next()?.parse().ok()?,
                    parts.next()?.parse().ok()?,
                    parts.next()?.into(),
                )
            };
            let short_year = year % 100;
            Some(match format {
                1 => format!("{day:02}/{month:02}/{year}"),
                2 => format!("{}، {day} {name}، {year}", self.date(locale, 0, "dddd")?),
                3 => format!("{day} {name}، {year}"),
                4 => format!("{day:02}/{month:02}/{short_year:02}"),
                5 => format!("{year}-{month:02}-{day:02}"),
                6 => format!("{day}-{name}-{short_year:02}"),
                _ => format!("{day} {name} {year}"),
            })
        }

        fn persian_date(&self, locale: *const u16, format: u8) -> Option<String> {
            if (8..=13).contains(&format) {
                let pattern = [
                    "dd MMMM yy",
                    "dd'،'MM'،'yy",
                    "dddd'، 'dd MMMM yyyy",
                    "MMMM-yy",
                    "dd/MM/yyyy",
                    "d-MMMM-yy",
                ][usize::from(format - 8)];
                // fa-IR 的替代 NLS 日历提供波斯语公历月名。
                let mut date = self.date(locale, DATE_USE_ALT_CALENDAR, pattern)?;
                if format == 12 {
                    date.push(' ');
                    date.push_str(&self.time(locale, "hh:mm tt")?.replace('.', "،"));
                }
                return Some(date);
            }
            let (format, flags) = match format {
                1..=7 => (format, DATE_USE_ALT_CALENDAR),
                14 => (1, DATE_USE_ALT_CALENDAR),
                15..=21 => (format - 14, 0),
                _ => return None,
            };
            // 波斯语日期字段读取回历数值；UAQ 字段改用乌姆古拉历。
            let saudi = wide("ar-SA");
            let native = self.date(saudi.as_ptr(), flags, "dd'|'MM'|'yyyy")?;
            let mut fields = native.split('|');
            let day: u32 = fields.next()?.parse().ok()?;
            let month: u32 = fields.next()?.parse().ok()?;
            let year: u32 = fields.next()?.parse().ok()?;
            let short = year % 100;
            let month_name = || {
                let index = CAL_SMONTHNAME1 + month.checked_sub(1)?;
                formatted(|buffer, len| {
                    // CAL_HIJRI 为这两套回历字段提供同一组波斯语月名。
                    unsafe {
                        GetCalendarInfoEx(locale, CAL_HIJRI, null(), index, buffer, len, null_mut())
                    }
                })
            };
            Some(match format {
                1 => format!("{day:02}/{month:02}/{year}"),
                2 => format!(
                    "{}، {day} {} {year}",
                    self.date(locale, 0, "dddd")?,
                    month_name()?
                ),
                3 => format!("{day} {} {year}", month_name()?),
                4 => format!("{day:02}/{month:02}/{short:02}"),
                5 => format!("{year}-{month:02}-{day:02}"),
                6 => format!("{day}-{}-{short:02}", month_name()?),
                _ => format!("{day:02}،{month:02}،{short:02}"),
            })
        }

        fn hebrew_date(&self, locale: *const u16, format: u8) -> Option<String> {
            let (flags, date, time) = match format {
                1 | 5 | 7 | 14 => (
                    DATE_USE_ALT_CALENDAR,
                    "dd/MMMM/yyyy",
                    match format {
                        5 => Some("HH:mm"),
                        7 => Some("HH:mm:ss"),
                        _ => None,
                    },
                ),
                2 => (DATE_USE_ALT_CALENDAR, "dddd dd MMMM yyyy", None),
                3 => (DATE_USE_ALT_CALENDAR, "dd MMMM yyyy", None),
                4 => (DATE_USE_ALT_CALENDAR, "dd.MMMM.yyyy", None),
                6 => (DATE_USE_ALT_CALENDAR, "dd-MMMM-yyyy", None),
                8 => (0, "dd MMMM yy", None),
                9 => (0, "d MMMM', 'yyyy", None),
                10 => (0, "MMMM yy", None),
                11 | 16 => (0, "dddd dd MMMM yyyy", None),
                12 | 19 => (0, "dd/MM/yyyy", Some("HH:mm")),
                13 | 18 => (0, "dd.MM.yyyy", None),
                15 => (0, "dd/MM/yyyy", None),
                17 => (0, "dd MMMM yyyy", None),
                20 => (0, "d-MMMM-yy", None),
                21 => (0, "dd/MM/yyyy", Some("HH:mm:ss")),
                _ => return None,
            };
            let mut value = self.date(locale, flags, date)?;
            if let Some(pattern) = time {
                value.push(' ');
                value.push_str(&self.time(locale, pattern)?);
            }
            Some(value)
        }

        fn japanese_era(&self, locale: *const u16, format: u8) -> Option<String> {
            let date = self.date(locale, DATE_USE_ALT_CALENDAR, "gg'|'yyyy")?;
            let (era, year) = date.split_once('|')?;
            let year: u16 = if year == "元" { 1 } else { year.parse().ok()? };
            let year = match (year, format) {
                (1, _) => "元".into(),
                (_, 7) => kanji_number(year),
                _ => year.to_string(),
            };
            let month = self.0.wMonth;
            let day = self.0.wDay;
            Some(match format {
                6 => format!("{era}{year}年{month}月"),
                7 => format!(
                    "{era}{year}年{}月{}日",
                    kanji_number(month),
                    kanji_number(day)
                ),
                _ => format!("{era}{year}年{month}月{day}日"),
            })
        }
    }

    const EGYPTIAN_HIJRI_MONTHS: [&str; 12] = [
        "محرم",
        "صفر",
        "ربيع الأول",
        "ربيع الآخرة",
        "جمادى الأولى",
        "جمادى الآخرة",
        "رجب",
        "شعبان",
        "رمضان",
        "شوال",
        "ذو القعدة",
        "ذو الحجة",
    ];

    fn egyptian_hijri_date(time: &SYSTEMTIME) -> Option<(i32, i32, i32)> {
        let year = i32::from(time.wYear);
        let previous_year = year - 1;
        let elapsed_months = usize::from(time.wMonth.checked_sub(1)?);
        let month_starts = [0, 31, 59, 90, 120, 151, 181, 212, 243, 273, 304, 334];
        let leap_day =
            i32::from(elapsed_months >= 2 && year % 4 == 0 && (year % 100 != 0 || year % 400 == 0));
        let day = 365 * previous_year + previous_year / 4 - previous_year / 100
            + previous_year / 400
            + month_starts.get(elapsed_months)?
            + leap_day
            + i32::from(time.wDay)
            - 1;
        // 0001-01-01 与表算回历纪元之间的天数。沙特的 Umm al-Qura 使用独立历表。
        let day = day.checked_sub(227_013).filter(|day| *day >= 0)?;
        let year = (30 * day + 10646) / 10631;
        let day = day - (354 * (year - 1) + (3 + 11 * year) / 30);
        let month = (day / 59 * 2 + i32::from(day % 59 >= 30) + 1).min(12);
        Some((year, month, day - (59 * (month - 1) + 1) / 2 + 1))
    }

    fn saka_date(mut year: u16, month: u16, day: u16) -> Option<(u16, u16, u16)> {
        let leap = |year| year % 4 == 0 && (year % 100 != 0 || year % 400 == 0);
        let month_start = [0, 31, 59, 90, 120, 151, 181, 212, 243, 273, 304, 334];
        let ordinal = month_start.get(usize::from(month.checked_sub(1)?))?
            + day.checked_sub(1)?
            + u16::from(month > 2 && leap(year));
        // 公历闰年提早一天进入萨卡新年，年内日序仍然是 80（从零开始）。
        let mut elapsed = if ordinal >= 80 {
            ordinal - 80
        } else {
            year = year.checked_sub(1)?;
            ordinal + 365 + u16::from(leap(year)) - 80
        };
        let mut lengths = [30, 31, 31, 31, 31, 31, 30, 30, 30, 30, 30, 30];
        lengths[0] += u16::from(leap(year));
        for (index, length) in lengths.into_iter().enumerate() {
            if elapsed < length {
                return Some((year.checked_sub(78)?, index as u16 + 1, elapsed + 1));
            }
            elapsed -= length;
        }
        None
    }

    #[test]
    fn saka_year_and_month_boundaries_follow_gregorian_leap_year() {
        for (year, month, day, expected) in [
            (2026, 1, 21, (1947, 11, 1)),
            (2026, 3, 21, (1947, 12, 30)),
            (2026, 3, 22, (1948, 1, 1)),
            (2026, 4, 21, (1948, 2, 1)),
            (2026, 12, 7, (1948, 9, 16)),
            (2026, 12, 22, (1948, 10, 1)),
            (2024, 3, 20, (1945, 12, 30)),
            (2024, 3, 21, (1946, 1, 1)),
            (2024, 4, 20, (1946, 1, 31)),
            (2100, 3, 22, (2022, 1, 1)),
        ] {
            assert_eq!(saka_date(year, month, day), Some(expected));
        }
    }

    fn localized_digits(text: &str, alphabet: &str) -> String {
        let digits: Vec<_> = alphabet.chars().collect();
        text.chars()
            .map(|ch| match ch {
                '0'..='9' => digits[(ch as u8 - b'0') as usize],
                _ => ch,
            })
            .collect()
    }

    fn kanji_number(number: u16) -> String {
        let mut text = String::new();
        let digits = ['零', '一', '二', '三', '四', '五', '六', '七', '八', '九'];
        for (place, unit) in [(1000, "千"), (100, "百"), (10, "十"), (1, "")] {
            let digit = number / place % 10;
            if digit > 0 {
                if digit != 1 || place == 1 {
                    text.push(digits[digit as usize]);
                }
                text.push_str(unit);
            }
        }
        text
    }

    fn wide(text: &str) -> Vec<u16> {
        text.encode_utf16().chain([0]).collect()
    }

    fn formatted(write: impl Fn(*mut u16, i32) -> i32) -> Option<String> {
        let count = write(null_mut(), 0);
        if count <= 1 {
            return None;
        }
        let mut out = vec![0; count as usize];
        let written = write(out.as_mut_ptr(), count);
        (written > 1 && written <= count)
            .then(|| String::from_utf16_lossy(&out[..written as usize - 1]))
    }

    type Pattern = (Option<&'static str>, Option<&'static str>, &'static str);

    const fn d(value: &'static str) -> Pattern {
        (Some(value), None, "")
    }
    const fn t(value: &'static str) -> Pattern {
        (None, Some(value), "")
    }
    const fn dt(date: &'static str, time: &'static str, separator: &'static str) -> Pattern {
        (Some(date), Some(time), separator)
    }

    // 需处理年号或数字写法的格式在调用 Win32 之前分流。
    const REGIONAL: Pattern = (None, None, "");
    const JA_JP: [Pattern; 13] = [
        d("yyyy/M/d"),
        d("yyyy'年'M'月'd'日('ddd')'"),
        REGIONAL,
        d("yyyy'年'M'月'd'日'"),
        d("yyyy/MM/dd"),
        REGIONAL,
        REGIONAL,
        dt("yy/M/d", "H'時'm'分'", " "),
        dt("yy/M/d", "H'時'm'分's'秒'", " "),
        t("HH:mm"),
        t("HH:mm:ss"),
        t("H'時'm'分'"),
        t("H'時'm'分's'秒'"),
    ];
    const KO_KR: [Pattern; 13] = [
        d("yyyy-MM-dd"),
        d("yyyy'년 'M'월 'd'일 'dddd"),
        REGIONAL,
        d("yyyy'년 'M'월 'd'일'"),
        d("yyyy/M/d"),
        d("yyyy'년 'M'월'"),
        REGIONAL,
        dt("yy'년 'M'월 'd'일'", "H'시 'm'분 's'초'", " "),
        dt("yyyy'년 'M'월 'd'일'", "tt h'시 'm'분'", " "),
        t("HH:mm"),
        t("HH:mm:ss"),
        t("tt h'시 'm'분'"),
        t("tt h'시 'm'분 's'초'"),
    ];
    const ZH_TW: [Pattern; 13] = [
        d("yyyy/M/d"),
        d("yyyy'年'M'月'd'日'"),
        d("yyyy'年'M'月'd'日'"),
        d("yyyy'年'M'月'd'日'dddd"),
        d("yyyy'年'M'月'd'日'dddd"),
        REGIONAL,
        REGIONAL,
        REGIONAL,
        REGIONAL,
        t("HH:mm"),
        t("HH:mm:ss"),
        t("h:mm tt"),
        t("h:mm:ss tt"),
    ];
    const TH_TH: [Pattern; 13] = [
        d("dd/MM/yy"),
        d("'วัน'dddd'ที่ 'd MMMM' พ.ศ. 'yyyy"),
        d("d MMMM yyyy"),
        d("dd MMM yy"),
        d("MMMM yy"),
        dt("dd/MM/yy", "HH:mm' น.'", " "),
        dt("dd/MM/yy", "HH:mm:ss' น.'", " "),
        d("dd/MM/yy"),
        d("'วัน'dddd'ที่ 'd MMMM' พ.ศ. 'yyyy"),
        d("d MMMM yyyy"),
        d("d MMM yy"),
        dt("dd/MM/yy", "HH:mm' น.'", " "),
        dt("dd/MM/yyyy", "HH:mm:ss' น.'", " "),
    ];

    #[test]
    fn regional_date_formats_use_native_calendar_and_digits() {
        let render = |time, language: &str, format| {
            DateClock(time)
                .render(&DateField {
                    format,
                    language: language.into(),
                })
                .unwrap()
        };
        let clock = SYSTEMTIME {
            wYear: 2026,
            wMonth: 12,
            wDay: 3,
            wDayOfWeek: 4,
            wHour: 8,
            wMinute: 35,
            wSecond: 58,
            wMilliseconds: 0,
        };
        for (language, format, expected) in [
            ("ja-JP", 2, "2026年12月3日(木)"),
            ("ja-JP", 3, "令和8年12月3日"),
            ("ja-JP", 7, "令和八年十二月三日"),
            ("ja-JP", 9, "26/12/3 8時35分58秒"),
            ("ko-KR", 3, "단기 4359년 12월 3일"),
            ("ko-KR", 8, "26년 12월 3일 8시 35분 58초"),
            ("ko-KR", 9, "2026년 12월 3일 오전 8시 35분"),
            ("zh-TW", 6, "二○二六年十二月三日星期四"),
            ("zh-Hant", 8, "二○二六年十二月三日"),
            ("zh-TW", 13, "8:35:58 上午"),
            ("th-TH", 2, "วันพฤหัสบดีที่ 3 ธันวาคม พ.ศ. 2569"),
            ("th-TH", 9, "วันพฤหัสบดีที่ ๓ ธันวาคม พ.ศ. ๒๕๖๙"),
            ("th-TH", 13, "๐๓/๑๒/๒๕๖๙ ๐๘:๓๕:๕๘ น."),
            ("ar-SA", 2, "الخميس، 23 جمادى\u{a0}الثانية، 1448"),
            ("ar-EG", 2, "الخميس، 23 جمادى الآخرة، 1448"),
            ("ar-EG", 12, "03/12/2026 08:35 ص"),
            ("ar-SA", 20, "23-جمادى\u{a0}الثانية-48"),
            ("he-IL", 7, "כ\"ג/כסלו/תשפ\"ז 08:35:58"),
            ("he-IL", 21, "03/12/2026 08:35:58"),
        ] {
            assert_eq!(
                render(clock, language, format),
                expected,
                "{language} {format}"
            );
        }
        let before = SYSTEMTIME {
            wYear: 2019,
            wMonth: 4,
            wDay: 30,
            ..clock
        };
        let after = SYSTEMTIME {
            wYear: 2019,
            wMonth: 5,
            wDay: 1,
            ..clock
        };
        assert_eq!(render(before, "ja-JP", 3), "平成31年4月30日");
        assert_eq!(render(after, "ja-JP", 3), "令和元年5月1日");
    }

    #[test]
    fn regional_european_dates_preserve_month_forms_and_clock_markers() {
        let clock = DateClock(SYSTEMTIME {
            wYear: 2026,
            wMonth: 12,
            wDay: 7,
            wDayOfWeek: 1,
            wHour: 22,
            wMinute: 32,
            wSecond: 7,
            wMilliseconds: 0,
        });
        for (language, format, expected) in [
            ("ro-RO", 13, "10:32:07 p.m."),
            ("hu-HU", 6, "’26 december"),
            ("hu-HU", 13, "du. 10:32:07"),
            ("sk-SK", 4, "7. decembra 2026"),
            ("sl-SI", 4, "7. december 2026"),
            ("hr-HR", 5, "7-pro.-26"),
            ("hr-HR", 6, "prosinca 26"),
            ("hr-HR", 7, "pro.-26"),
            ("bg-BG", 4, "07 декември 2026 г."),
            ("sr-Latn-RS", 4, "7. decembar 2026."),
        ] {
            assert_eq!(
                clock
                    .render(&DateField {
                        format,
                        language: language.into()
                    })
                    .as_deref(),
                Some(expected),
                "{language} {format}"
            );
        }
    }

    #[test]
    fn vietnamese_date_fields_match_powerpoint_formats() {
        let clock = DateClock(SYSTEMTIME {
            wYear: 2026,
            wMonth: 12,
            wDay: 8,
            wDayOfWeek: 2,
            wHour: 1,
            wMinute: 25,
            wSecond: 2,
            ..SYSTEMTIME::default()
        });
        let expected = [
            "08/12/2026",
            "Thư\u{301} Ba, 08 Tha\u{301}ng Mươ\u{300}i Hai 2026",
            "08 Tha\u{301}ng Mươ\u{300}i Hai 2026",
            "08/12/26",
            "8-Thg12-26",
            "8-Tha\u{301}ng Mươ\u{300}i Hai-26",
            "Thg12-26",
            "08/12/2026 1:25 SA",
            "08/12/2026 1:25:02 SA",
            "1:25 SA",
            "1:25:02 SA",
            "01:25",
            "01:25:02",
            "08/12/2026",
        ];
        for (format, expected) in (1..=14).zip(expected) {
            assert_eq!(
                clock
                    .render(&DateField {
                        format,
                        language: "vi-VN".into()
                    })
                    .as_deref(),
                Some(expected),
                "vi-VN {format}"
            );
        }
    }

    #[test]
    fn persian_date_fields_follow_native_lunar_and_gregorian_patterns() {
        let clock = DateClock(SYSTEMTIME {
            wYear: 2026,
            wMonth: 12,
            wDay: 8,
            wHour: 12,
            wMinute: 27,
            ..SYSTEMTIME::default()
        });
        let expected = [
            "28/06/1448",
            "سه\u{a0}شنبه، 28 جمادی الثانی 1448",
            "28 جمادی الثانی 1448",
            "28/06/48",
            "1448-06-28",
            "28-جمادی الثانی-48",
            "28،06،48",
            "08 دسامبر 26",
            "08،12،26",
            "سه\u{a0}شنبه، 08 دسامبر 2026",
            "دسامبر-26",
            "08/12/2026 12:27 ب،ظ",
            "8-دسامبر-26",
            "28/06/1448",
        ];
        let render = |clock: &DateClock, format| {
            clock.render(&DateField {
                format,
                language: "fa-IR".into(),
            })
        };
        for (format, expected) in
            DateField::FORMATS.zip(expected.into_iter().chain(expected[..7].iter().copied()))
        {
            assert_eq!(
                render(&clock, format).as_deref(),
                Some(expected),
                "fa-IR format {format}"
            );
        }
        let rollover = DateClock(SYSTEMTIME {
            wYear: 2026,
            wMonth: 2,
            wDay: 17,
            wHour: 8,
            wMinute: 35,
            ..SYSTEMTIME::default()
        });
        assert_eq!(render(&rollover, 1).as_deref(), Some("01/09/1447"));
        assert_eq!(render(&rollover, 15).as_deref(), Some("29/08/1447"));
        assert_eq!(
            render(&rollover, 12).as_deref(),
            Some("17/02/2026 08:35 ق،ظ")
        );
    }

    #[test]
    fn arabic_calendars_roll_over_on_different_days() {
        let expected = [
            (2026, 2, 17, "01/09/1447", "29/08/1447"),
            (2026, 2, 18, "02/09/1447", "01/09/1447"),
            (2027, 6, 5, "01/01/1449", "30/12/1448"),
        ];
        for (year, month, day, egyptian, saudi) in expected {
            let clock = DateClock(SYSTEMTIME {
                wYear: year,
                wMonth: month,
                wDay: day,
                ..SYSTEMTIME::default()
            });
            for (language, date) in [("ar-EG", egyptian), ("ar-SA", saudi)] {
                assert_eq!(
                    clock
                        .render(&DateField {
                            format: 1,
                            language: language.into()
                        })
                        .as_deref(),
                    Some(date),
                );
            }
        }
    }

    const ZH_CN: [Pattern; 13] = [
        d("yyyy/M/d"),
        d("yyyy'年'M'月'd'日'"),
        d("yyyy'年'M'月'd'日'dddd"),
        d("yyyy'年'M'月'd'日'dddd"),
        d("yyyy/M/d"),
        d("yyyy'年'M'月'"),
        d("yy.M.d"),
        dt("yyyy'年'M'月'd'日'", "H'时'm'分'", ""),
        dt("yyyy'年'M'月'd'日'dddd", "H'时'm'分's'秒'", ""),
        t("HH:mm"),
        t("HH:mm:ss"),
        t("tth'时'm'分'"),
        t("tth'时'm'分's'秒'"),
    ];
    const EN_US: [Pattern; 13] = [
        d("M/d/yyyy"),
        d("dddd, MMMM d, yyyy"),
        d("d MMMM yyyy"),
        d("MMMM d, yyyy"),
        d("d-MMM-yy"),
        d("MMMM yy"),
        d("MMM-yy"),
        dt("M/d/yyyy", "h:mm tt", " "),
        dt("M/d/yyyy", "h:mm:ss tt", " "),
        t("HH:mm"),
        t("HH:mm:ss"),
        t("h:mm tt"),
        t("h:mm:ss tt"),
    ];
    const EN_GB: [Pattern; 13] = [
        d("dd/MM/yyyy"),
        d("dddd, dd MMMM yyyy"),
        d("d MMMM, yyyy"),
        d("dd MMMM yyyy"),
        d("d-MMM-yy"),
        d("MMMM yy"),
        d("MMM-yy"),
        dt("dd/MM/yyyy", "HH:mm", " "),
        dt("dd/MM/yyyy", "HH:mm:ss", " "),
        t("HH:mm"),
        t("HH:mm:ss"),
        t("h:mm tt"),
        t("h:mm:ss tt"),
    ];
    const FR_FR: [Pattern; 13] = [
        d("dd/MM/yyyy"),
        d("dddd d MMMM yyyy"),
        d("dd.MM.yy"),
        d("d MMMM yyyy"),
        d("d-MMM-yy"),
        d("MMMM yy"),
        d("MMM-yy"),
        dt("dd/MM/yyyy", "HH:mm", " "),
        dt("dd/MM/yyyy", "HH:mm:ss", " "),
        t("HH:mm"),
        t("HH:mm:ss"),
        t("h:mm"),
        t("h:mm:ss"),
    ];
    const DE_DE: [Pattern; 13] = [
        d("dd.MM.yyyy"),
        d("dddd, d. MMMM yyyy"),
        d("dd/MM/yy"),
        d("d. MMMM yyyy"),
        d("yy-MM-dd"),
        d("MMMM yy"),
        d("MMM-yy"),
        dt("dd.MM.yyyy", "HH:mm", " "),
        dt("dd.MM.yyyy", "HH:mm:ss", " "),
        t("HH:mm"),
        t("HH:mm:ss"),
        t("h:mm"),
        t("h:mm:ss"),
    ];
    const ES_ES: [Pattern; 13] = [
        d("dd/MM/yyyy"),
        d("dddd, d 'de' MMMM 'de' yyyy"),
        d("dd.MM.yy"),
        d("d 'de' MMMM 'de' yyyy"),
        d("d-MMM-yy"),
        d("MMMM 'de' yyyy"),
        d("MMM-yy"),
        dt("dd/MM/yyyy", "H:mm", " "),
        dt("dd/MM/yyyy", "H:mm:ss", " "),
        t("HH:mm"),
        t("HH:mm:ss"),
        t("h:mm"),
        t("h:mm:ss"),
    ];
    const PT_BR: [Pattern; 13] = [
        d("dd/MM/yyyy"),
        d("dddd, d 'de' MMMM 'de' yyyy"),
        d("dd.MM.yy"),
        d("d 'de' MMMM 'de' yyyy"),
        d("d-MMM-yy"),
        d("MMMM yy"),
        d("MMM-yy"),
        dt("dd/MM/yyyy", "HH:mm", " "),
        dt("dd/MM/yyyy", "HH:mm:ss", " "),
        t("HH:mm"),
        t("HH:mm:ss"),
        t("h:mm"),
        t("h:mm:ss"),
    ];
    const VI_VN: [Pattern; 13] = [
        d("dd/MM/yyyy"),
        d("dddd, dd MMMM yyyy"),
        d("dd MMMM yyyy"),
        d("dd/MM/yy"),
        d("d-MMM-yy"),
        d("d-MMMM-yy"),
        d("MMM-yy"),
        dt("dd/MM/yyyy", "h:mm tt", " "),
        dt("dd/MM/yyyy", "h:mm:ss tt", " "),
        t("h:mm tt"),
        t("h:mm:ss tt"),
        t("HH:mm"),
        t("HH:mm:ss"),
    ];

    fn regional_patterns(language: &str) -> Option<[Pattern; 13]> {
        let dates = match language {
            "fr-ca" => [
                "yyyy-MM-dd",
                "dddd, d MMMM yyyy",
                "yy/MM/dd",
                "d MMMM yyyy",
                "yy-MMM-d",
                "MMMM yy",
                "MMM-yy",
            ],
            "es-mx" => [
                "dd/MM/yyyy",
                "dddd, d 'de' MMMM 'de' yyyy",
                "dd.MM.yy",
                "d 'de' MMMM 'de' yyyy",
                "d-MMM-yy",
                "MMMM 'de' yyyy",
                "MMM-yy",
            ],
            "en-au" => [
                "d/MM/yyyy",
                "dddd, d MMMM yyyy",
                "d MMMM, yyyy",
                "d MMMM yyyy",
                "d-MMM-yy",
                "MMMM yy",
                "MMM-yy",
            ],
            "en-ca" => [
                "yyyy-MM-dd",
                "dddd, MMMM d, yyyy",
                "d MMMM yyyy",
                "MMMM d, yyyy",
                "yy-MMM-d",
                "MMMM yy",
                "MMM-yy",
            ],
            "de-ch" => [
                "dd.MM.yyyy",
                "dddd, d. MMMM yyyy",
                "dd/MM/yy",
                "d. MMMM yyyy",
                "yy-MM-dd",
                "MMMM yy",
                "MMM-yy",
            ],
            "fr-ch" => [
                "dd.MM.yyyy",
                "dddd, d MMMM yyyy",
                "dd/MM/yy",
                "d MMMM yyyy",
                "d-MMM-yy",
                "MMMM yy",
                "MMM-yy",
            ],
            "cs-cz" => [
                "dd.MM.yyyy",
                "dddd d. MMMM yyyy",
                "dd/MM/yy",
                "d. MMMM yyyy",
                "d-MMM-yy",
                "MMMM '’'yy",
                "MMM-yy",
            ],
            "da-dk" => [
                "dd-MM-yyyy",
                "d. MMMM yyyy",
                "dd.MM.yyyy",
                "yy-MM-dd",
                "MMMM yyyy",
                "d.M.yyyy",
                "dd/MM yyyy",
            ],
            "nb-no" => [
                "dd.MM.yyyy",
                "dddd d. MMMM yyyy",
                "yyyy.MM.dd",
                "d. MMMM yyyy",
                "d. MMM yyyy",
                "MMMM yy",
                "d. MMM",
            ],
            "fi-fi" => ["d.M.yyyy", "", "d/M/yy", "", "d-MMM-yy", "MMMM yy", ""],
            "el-gr" => [
                "d/MM/yyyy",
                "dddd, d MMMM yyyy",
                "d.M.yy",
                "d MMMM yyyy",
                "d-MMM-yy",
                "MMMM yy",
                "MMM-yy",
            ],
            "id-id" => [
                "dd/MM/yyyy",
                "dddd, dd MMMM yyyy",
                "dd.MM.yy",
                "dd MMMM yyyy",
                "d-MMM-yy",
                "MMMM yy",
                "MMM-yy",
            ],
            "ro-ro" => [
                "dd.MM.yyyy",
                "dddd, d MMMM yyyy",
                "dd/MM/yy",
                "d MMMM yyyy",
                "d-MMM-yy",
                "MMMM yy",
                "MMM-yy",
            ],
            "hu-hu" => [
                "yyyy. MM. dd.",
                "yyyy. MMMM d., dddd",
                "'’'yy MMM",
                "yyyy. MMMM d.",
                "yy-MMM-d",
                "'’'yy MMMM",
                "MMM-yy",
            ],
            "sk-sk" => [
                "d. M. yyyy",
                "dddd d. MMMM yyyy",
                "d/M/yy",
                "d. MMMM yyyy",
                "d-MMM-yy",
                "MMMM yy",
                "MMM-yy",
            ],
            "sl-si" => [
                "d. M. yyyy",
                "dddd, d. MMMM yyyy",
                "d/M/yy",
                "d. MMMM yyyy",
                "d-MMM-yy",
                "MMMM yy",
                "MMM-yy",
            ],
            "hr-hr" => [
                "d.M.yyyy.",
                "dddd, d. MMMM yyyy.",
                "d/M/yy",
                "d. MMMM yyyy.",
                "d-MMM.-yy",
                "",
                "MMM.-yy",
            ],
            "sr-latn-rs" => [
                "d.M.yyyy.",
                "dddd, d. MMMM yyyy.",
                "d/M/yy",
                "d. MMMM yyyy.",
                "d-MMM-yy",
                "MMMM yy",
                "MMM-yy",
            ],
            "bg-bg" => [
                "d.M.yyyy' г.'",
                "dddd, dd MMMM yyyy' г.'",
                "d/M/yy",
                "dd MMMM yyyy' г.'",
                "d-MMM-yy",
                "MMMM yy' г'",
                "MMM-yy",
            ],
            "et-ee" => [
                "dd.MM.yyyy",
                "dddd, d. MMMM yyyy",
                "dd/MM/yy",
                "d. MMMM yyyy",
                "d-MMM-yy",
                "MMMM yy",
                "MMM-yy",
            ],
            "lv-lv" => [
                "dd.MM.yyyy",
                "dddd, yyyy'. gada' d. MMMM",
                "dd/MM/yy",
                "yyyy'. gada' d. MMMM",
                "d-MMM-yy",
                "yy MMMM",
                "MMM-yy",
            ],
            "lt-lt" => [
                "yyyy-MM-dd",
                "yyyy' m.' MMMM d' d., 'dddd",
                "yy/MM/dd",
                "yyyy' m.' MMMM d' d.'",
                "yy-MMM-d",
                "yy' m.' MMMM",
                "MMM-yy",
            ],
            "it-it" => [
                "dd/MM/yyyy",
                "dddd d MMMM yyyy",
                "MMM'. ’'yy",
                "d MMMM yyyy",
                "d'-'MM'.-'yy",
                "MMMM' ’'yy",
                "MMM-yy",
            ],
            "nl-nl" => [
                "d-M-yyyy",
                "dddd d MMMM yyyy",
                "d/M/yy",
                "d MMMM yyyy",
                "d-MMM-yy",
                "MMMM' ’'yy",
                "MMM-yy",
            ],
            "ru-ru" => [
                "dd.MM.yyyy",
                "dddd, d MMMM yyyy' г.'",
                "dd/MM/yy",
                "d MMMM yyyy' г.'",
                "d-MMM-yy",
                "MMMM yy",
                "MMM-yy",
            ],
            "pl-pl" => [
                "d.MM.yyyy",
                "dddd, d MMMM yyyy",
                "d/MM/yy",
                "d MMMM yyyy",
                "d-MMM-yy",
                "MMMM yy",
                "MMM-yy",
            ],
            "uk-ua" => [
                "dd.MM.yyyy",
                "dddd, d MMMM yyyy' р.'",
                "dd/MM/yy",
                "d MMMM yyyy' р.'",
                "d-MMM-yy",
                "MMMM yy' р'",
                "MMM-yy",
            ],
            "tr-tr" => [
                "d.MM.yyyy",
                "d MMMM yyyy dddd",
                "d/MM/yy",
                "d MMMM yyyy",
                "d-MMM-yy",
                "MMMM yy",
                "MMM-yy",
            ],
            "sv-se" => [
                "yyyy-MM-dd",
                "dddd' den 'd MMMM yyyy",
                "yy-MM-dd",
                "d MMMM yyyy",
                "d MMM' -'yy",
                "MMMM yyyy",
                "'den 'd MMMM yyyy",
            ],
            "pt-pt" => [
                "dd/MM/yyyy",
                "dddd, d 'de' MMMM 'de' yyyy",
                "dd.MM.yy",
                "d 'de' MMMM 'de' yyyy",
                "d-MMM-yy",
                "MMMM 'de' yy",
                "MMM-yy",
            ],
            _ => return None,
        };
        let [short, long, third, fourth, fifth, sixth, seventh] = dates;
        let combined_minutes = match language {
            "en-au" | "en-ca" | "el-gr" => "h:mm tt",
            "es-mx" => "hh:mm tt",
            "fi-fi" | "id-id" => "HH.mm",
            _ => "HH:mm",
        };
        let (combined_seconds, time12, time12_seconds) = match language {
            "en-au" | "en-ca" | "el-gr" => (dt(short, "h:mm:ss tt", " "), "h:mm tt", "h:mm:ss tt"),
            "es-mx" => (dt(short, "hh:mm:ss tt", " "), "h:mm tt", "h:mm:ss tt"),
            "sv-se" => (dt(third, "hh:mm", " "), "h'.'mm' '", "h'.'mm"),
            "pl-pl" | "tr-tr" | "de-ch" | "fr-ch" | "cs-cz" | "nb-no" | "ro-ro" | "sk-sk"
            | "sl-si" | "sr-latn-rs" | "et-ee" | "lv-lv" | "lt-lt" => {
                (dt(short, "HH:mm:ss", " "), "h:mm tt", "h:mm:ss tt")
            }
            "hu-hu" => (dt(short, "HH:mm:ss", " "), "tt h:mm", "tt h:mm:ss"),
            "fi-fi" | "id-id" => (dt(short, "HH.mm.ss", " "), "h.mm tt", "h.mm.ss tt"),
            _ => (dt(short, "HH:mm:ss", " "), "h:mm' '", "h:mm:ss' '"),
        };
        let (time24, time24_seconds) = match language {
            "fi-fi" | "id-id" => ("HH.mm", "HH.mm.ss"),
            _ => ("HH:mm", "HH:mm:ss"),
        };
        Some([
            d(short),
            d(long),
            d(third),
            d(fourth),
            d(fifth),
            d(sixth),
            d(seventh),
            dt(short, combined_minutes, " "),
            combined_seconds,
            t(time24),
            t(time24_seconds),
            t(time12),
            t(time12_seconds),
        ])
    }

    #[test]
    fn baltic_fields_match_powerpoint_samples() {
        let clock = DateClock(SYSTEMTIME {
            wYear: 2026,
            wMonth: 12,
            wDay: 8,
            wDayOfWeek: 2,
            wHour: 7,
            wMinute: 49,
            wSecond: 19,
            ..SYSTEMTIME::default()
        });
        for (language, expected) in [
            (
                "et-EE",
                [
                    "08.12.2026",
                    "teisipäev, 8. detsember 2026",
                    "08/12/26",
                    "8. detsember 2026",
                    "8-dets-26",
                    "detsember 26",
                    "dets-26",
                    "08.12.2026 07:49",
                    "08.12.2026 07:49:19",
                    "07:49",
                    "07:49:19",
                    "7:49 AM",
                    "7:49:19 AM",
                    "08.12.2026",
                ],
            ),
            (
                "lv-LV",
                [
                    "08.12.2026",
                    "otrdiena, 2026. gada 8. decembris",
                    "08/12/26",
                    "2026. gada 8. decembris",
                    "8-dec.-26",
                    "26 decembris",
                    "dec.-26",
                    "08.12.2026 07:49",
                    "08.12.2026 07:49:19",
                    "07:49",
                    "07:49:19",
                    "7:49 priekšp.",
                    "7:49:19 priekšp.",
                    "08.12.2026",
                ],
            ),
            (
                "lt-LT",
                [
                    "2026-12-08",
                    "2026 m. gruodžio 8 d., antradienis",
                    "26/12/08",
                    "2026 m. gruodžio 8 d.",
                    "26-gruod.-8",
                    "26 m. gruodis",
                    "gruod.-26",
                    "2026-12-08 07:49",
                    "2026-12-08 07:49:19",
                    "07:49",
                    "07:49:19",
                    "7:49 priešpiet",
                    "7:49:19 priešpiet",
                    "2026-12-08",
                ],
            ),
        ] {
            for (format, expected) in (1..=14).zip(expected) {
                let field = DateField {
                    format,
                    language: language.into(),
                };
                assert_eq!(
                    clock.render(&field).as_deref(),
                    Some(expected),
                    "{language} {format}"
                );
            }
        }
    }

    #[test]
    fn european_fields_match_powerpoint_samples() {
        let clock = DateClock(SYSTEMTIME {
            wYear: 2026,
            wMonth: 12,
            wDay: 4,
            wDayOfWeek: 5,
            wHour: 15,
            wMinute: 38,
            wSecond: 13,
            ..SYSTEMTIME::default()
        });
        let render = |language: &str, format| {
            clock.render(&DateField {
                format,
                language: language.into(),
            })
        };
        for (language, format, expected) in [
            ("it-IT", 3, "dic. ’26"),
            ("it-IT", 5, "4-12.-26"),
            ("nl-NL", 6, "december ’26"),
            ("ru-RU", 4, "4 декабря 2026 г."),
            ("ru-RU", 6, "декабрь 26"),
            ("pl-PL", 13, "3:38:13 PM"),
            ("uk-UA", 7, "гру-26"),
            ("tr-TR", 13, "3:38:13 ÖS"),
            ("sv-SE", 9, "26-12-04 03:38"),
            ("sv-SE", 12, "3.38 "),
            ("sv-SE", 13, "3.38"),
            ("pt-PT", 13, "3:38:13 "),
        ] {
            assert_eq!(
                render(language, format).as_deref(),
                Some(expected),
                "{language} {format}"
            );
            assert_eq!(render(language, 14), render(language, 1), "{language}");
            assert!(render(language, 15).is_none(), "{language}");
        }
    }

    #[test]
    fn formats_match_native_english_and_chinese_samples() {
        assert!(!DateClock::locale().is_empty());
        let clock = DateClock(SYSTEMTIME {
            wYear: 2026,
            wMonth: 12,
            wDay: 2,
            wDayOfWeek: 3,
            wHour: 6,
            wMinute: 43,
            wSecond: 4,
            wMilliseconds: 0,
        });
        let expected = [
            (
                "zh-CN",
                "2026/12/2",
                "2026年12月2日",
                "2026年12月2日星期三6时43分4秒",
                "上午6时43分4秒",
            ),
            (
                "en-US",
                "12/2/2026",
                "Wednesday, December 2, 2026",
                "12/2/2026 6:43:04 AM",
                "6:43:04 AM",
            ),
            (
                "en-GB",
                "02/12/2026",
                "Wednesday, 02 December 2026",
                "02/12/2026 06:43:04",
                "6:43:04 AM",
            ),
        ];
        for (language, short, long, combined, time) in expected {
            for (format, value) in [(1, short), (2, long), (9, combined), (13, time)] {
                let field = DateField {
                    format,
                    language: language.into(),
                };
                assert_eq!(
                    clock.render(&field).as_deref(),
                    Some(value),
                    "{language} {format}"
                );
            }
        }
    }
}
