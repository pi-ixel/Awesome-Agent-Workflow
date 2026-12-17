use crate::date_field::{DateClock, DateField};
use anyhow::{Context, Result, bail, ensure};
use serde::{Deserialize, Serialize};
use std::collections::{BTreeMap, BTreeSet};

#[derive(Debug, Clone, Default, Serialize)]
pub struct Shape {
    #[serde(skip_serializing_if = "crate::pptx::object_effects::Effects::empty")]
    pub(crate) effects: crate::pptx::object_effects::Effects,
    #[serde(skip_serializing_if = "is_default")]
    pub effects_version: u64,
    pub id: String,
    pub name: String,
    #[serde(skip_serializing_if = "is_default")]
    pub name_version: u64,
    #[serde(rename = "showAction", skip_serializing_if = "Option::is_none")]
    pub show_action: Option<ShowAction>,
    #[serde(skip_serializing_if = "std::ops::Not::not")]
    pub can_edit_show_action: bool,
    #[serde(skip_serializing_if = "is_default")]
    pub show_action_version: u64,
    #[serde(rename = "showHoverAction", skip_serializing_if = "Option::is_none")]
    pub show_hover_action: Option<ShowAction>,
    #[serde(skip_serializing_if = "std::ops::Not::not")]
    pub can_edit_show_hover_action: bool,
    #[serde(skip_serializing_if = "is_default")]
    pub show_hover_action_version: u64,
    pub textbox: bool,
    #[serde(rename = "textboxBody", skip_serializing_if = "Option::is_none")]
    pub textbox_body: Option<ShapeTextBody>,
    pub text_anchor_version: u64,
    #[serde(skip_serializing_if = "is_default")]
    pub text_orientation_version: u64,
    #[serde(skip_serializing_if = "is_default")]
    pub text_rotation_version: u64,
    #[serde(skip_serializing_if = "is_default")]
    pub text_upright_version: u64,
    pub text_anchor_center_version: u64,
    pub text_edge_paragraph_spacing_version: u64,
    #[serde(skip_serializing_if = "is_default")]
    pub text_overflow_version: u64,
    #[serde(skip_serializing_if = "is_default")]
    pub text_columns_version: u64,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub(crate) text_body_layout: Option<TextBodyLayout>,
    #[serde(skip_serializing_if = "is_default")]
    pub text_body_layout_version: u64,
    #[serde(skip_serializing_if = "std::ops::Not::not")]
    pub(crate) has_geometry_text_anchor: bool,
    #[serde(skip)]
    pub(crate) covered_content: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub placeholder: Option<Placeholder>,
    pub text: String,
    #[serde(skip_serializing_if = "Vec::is_empty")]
    pub paragraphs: Vec<TextParagraph>,
    #[serde(skip)]
    pub has_text_flow: bool,
    #[serde(flatten, serialize_with = "serialize_plain_flow")]
    pub plain_flow: Option<TextParagraph>,
    pub x: f64,
    pub y: f64,
    pub w: f64,
    pub h: f64,
    pub size: f64,
    pub font: String,
    pub color: String,
    pub editable: bool,
    pub version: u64,
    pub color_version: u64,
    pub can_color: bool,
    pub geometry_versions: [u64; 4],
    pub rotation: f64,
    pub rotation_version: u64,
    #[serde(skip_serializing_if = "is_default")]
    pub text_flips: [bool; 2],
    pub layer: usize,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub cell: Option<CellStyle>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub picture: Option<Picture>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub media: Option<Media>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub chart: Option<Chart>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub geometry: Option<Geometry>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub endpoints: Option<[f64; 4]>,
    pub endpoints_version: u64,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub straight_frame: Option<StraightFrame>,
    #[serde(skip_serializing_if = "connections_empty")]
    pub connections: Connections,
    pub connections_version: u64,
    #[serde(skip_serializing_if = "<[_]>::is_empty")]
    pub ports: Vec<[f64; 2]>,
    pub route_version: u64,
    pub fill_version: u64,
    pub stroke_version: u64,
    pub arrow_versions: [u64; 2],
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(tag = "kind", rename_all = "camelCase")]
pub enum ShowAction {
    First,
    Previous,
    Next,
    Last,
    Return,
    End,
    Slide {
        target: String,
    },
    Custom {
        id: u32,
        #[serde(default, rename = "returnToCaller")]
        return_to_caller: bool,
    },
}

impl ShowAction {
    pub(crate) fn from_cli(value: &str) -> Result<Option<Self>> {
        Ok(match value {
            "none" => None,
            "first" => Some(Self::First),
            "previous" => Some(Self::Previous),
            "next" => Some(Self::Next),
            "last" => Some(Self::Last),
            "return" => Some(Self::Return),
            "end" => Some(Self::End),
            target if target.starts_with("slide:") => Some(Self::Slide {
                target: target[6..].into(),
            }),
            target if target.starts_with("custom:") => {
                let target = &target[7..];
                let (id, return_to_caller) = target
                    .strip_suffix(":return")
                    .map_or((target, false), |id| (id, true));
                Some(Self::Custom {
                    id: id.parse()?,
                    return_to_caller,
                })
            }
            _ => bail!(
                "放映动作须为 first、previous、next、last、return、end、none、slide:幻灯片ID 或 custom:演示ID[:return]"
            ),
        })
    }

    pub(crate) fn new_button(kind: GeometryKind) -> Option<Self> {
        Some(match kind {
            GeometryKind::ActionButtonHome | GeometryKind::ActionButtonBeginning => Self::First,
            GeometryKind::ActionButtonBackPrevious => Self::Previous,
            GeometryKind::ActionButtonForwardNext => Self::Next,
            GeometryKind::ActionButtonEnd => Self::Last,
            GeometryKind::ActionButtonReturn => Self::Return,
            _ => return None,
        })
    }
}

#[derive(Debug, Clone, Serialize)]
pub struct Placeholder {
    pub kind: String,
    pub index: u32,
    pub inherited_frame: bool,
    pub text_body: ShapeTextBody,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub(crate) paint: Option<Box<PlaceholderFill>>,
    pub(crate) can_edit_text_anchor: bool,
    pub(crate) local_text_anchor: Option<TextBodyAnchor>,
    #[serde(skip)]
    pub(crate) inherited_text_anchor: TextBodyAnchor,
    pub(crate) can_edit_text_orientation: bool,
    pub(crate) local_text_orientation: Option<TextBodyOrientation>,
    #[serde(skip)]
    pub(crate) inherited_text_orientation: TextBodyOrientation,
    #[serde(skip)]
    pub(crate) inherited_text_insets: [f64; 4],
    #[serde(skip)]
    pub(crate) inherited_text_wrap: bool,
    pub can_reset_frame: bool,
    pub frame_version: u64,
    #[serde(skip)]
    pub(crate) frame: Option<PlaceholderFrame>,
    #[serde(skip)]
    pub(crate) layout_frame: Option<PlaceholderFrame>,
}

#[derive(Debug, Clone, Serialize)]
pub(crate) struct PlaceholderFill {
    pub local: Option<FillStyle>,
    pub effective: Option<FillStyle>,
    pub editable: bool,
    pub version: u64,
    #[serde(skip)]
    pub inherited: Option<FillStyle>,
}

impl PlaceholderFill {
    pub(crate) fn decode(value: &str) -> Result<Option<FillStyle>> {
        let mut fill: Option<FillStyle> = serde_json::from_str(value)?;
        Self::normalize(&mut fill)?;
        Ok(fill)
    }

    pub(crate) fn normalize(fill: &mut Option<FillStyle>) -> Result<()> {
        match fill {
            Some(FillStyle::Paint(paint)) => paint.normalize_with_linear_tile(true),
            Some(fill) => fill.normalize(),
            None => Ok(()),
        }
    }

    pub(crate) fn set(&mut self, fill: Option<FillStyle>, version: u64) {
        self.effective = fill.clone().or_else(|| self.inherited.clone());
        self.local = fill;
        self.version = version;
    }
}

#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Serialize, Deserialize)]
pub(crate) struct PlaceholderFrame {
    pub origin: Option<[i64; 2]>,
    pub extent: Option<[i64; 2]>,
    pub rotation: Option<i32>,
    pub flips: [bool; 2],
}

impl PlaceholderFrame {
    pub fn from_shape(shape: &Shape) -> Self {
        let units = |values: [f64; 2]| values.map(|value| (value * EMU_PER_PIXEL).round() as i64);
        Self {
            origin: Some(units([shape.x, shape.y])),
            extent: Some(units([shape.w, shape.h])),
            rotation: Some((shape.rotation * UNITS_PER_DEGREE).round() as i32),
            flips: shape.text_flips,
        }
    }

    pub fn decode(value: &str) -> Result<Option<Self>> {
        let frame: Option<Self> = serde_json::from_str(value)?;
        anyhow::ensure!(
            frame.is_none_or(|frame| frame
                .origin
                .into_iter()
                .flatten()
                .all(|value| value.abs_diff(0) < 952_500_000_000)
                && frame
                    .extent
                    .into_iter()
                    .flatten()
                    .all(|value| (0..952_500_000_000).contains(&value))),
            "占位符变换超出范围"
        );
        Ok(frame)
    }

    pub fn set_axis(&mut self, field: Field, text: &str) -> Result<()> {
        if field == Field::Flips {
            self.flips = serde_json::from_str(text)?;
            return Ok(());
        }
        let value = text.parse::<f64>()?;
        if let Some(axis) = field.axis() {
            anyhow::ensure!(value.is_finite() && value.abs() < 1e8, "坐标超出范围");
            let units = (value * EMU_PER_PIXEL).round() as i64;
            if axis < 2 {
                self.origin.as_mut().context("缺少占位符位置")?[axis] = units;
            } else {
                anyhow::ensure!(units > 0, "占位符宽高必须大于零");
                self.extent.as_mut().context("缺少占位符尺寸")?[axis - 2] = units;
            }
        } else {
            anyhow::ensure!(value.is_finite(), "旋转角度必须为有限数值");
            self.rotation = Some(
                ((value.rem_euclid(360.) * UNITS_PER_DEGREE).round() as i32)
                    .rem_euclid(360 * UNITS_PER_DEGREE as i32),
            );
        }
        Ok(())
    }

    pub fn bounds(self) -> Option<[f64; 5]> {
        let [x, y] = self.origin?;
        let [width, height] = self.extent?;
        Some([
            x as f64 / EMU_PER_PIXEL,
            y as f64 / EMU_PER_PIXEL,
            width as f64 / EMU_PER_PIXEL,
            height as f64 / EMU_PER_PIXEL,
            f64::from(self.rotation.unwrap_or_default()) / UNITS_PER_DEGREE,
        ])
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "lowercase")]
pub enum MediaKind {
    Audio,
    Video,
}
impl MediaKind {
    pub fn name(self) -> &'static str {
        match self {
            Self::Audio => "audio",
            Self::Video => "video",
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub(crate) enum MediaFormat {
    Mp4,
    M4v,
    Mov,
    Webm,
    #[serde(rename = "3gp")]
    ThreeGp,
    #[serde(rename = "3g2")]
    ThreeG2,
    M4a,
    Aac,
    Mp3,
    Wav,
    Aiff,
    Aif,
    Aifc,
}
impl MediaFormat {
    pub fn parse_extension(ext: &str) -> Option<Self> {
        match ext.to_ascii_lowercase().as_str() {
            "mp4" => Some(Self::Mp4),
            "m4v" => Some(Self::M4v),
            "mov" => Some(Self::Mov),
            "webm" => Some(Self::Webm),
            "3gp" => Some(Self::ThreeGp),
            "3g2" => Some(Self::ThreeG2),
            "m4a" => Some(Self::M4a),
            "aac" => Some(Self::Aac),
            "mp3" => Some(Self::Mp3),
            "wav" => Some(Self::Wav),
            "aiff" => Some(Self::Aiff),
            "aif" => Some(Self::Aif),
            "aifc" => Some(Self::Aifc),
            _ => None,
        }
    }

    pub fn part(self, digest: &str) -> String {
        format!("ppt/media/aaw-{digest}.{}", self.extension())
    }

    pub fn from_part(part: &str) -> Option<(Self, &str)> {
        let (digest, ext) = part.strip_prefix("ppt/media/aaw-")?.rsplit_once('.')?;
        let format = Self::parse_extension(ext)?;
        (digest.len() == 64 && digest.bytes().all(|byte| byte.is_ascii_hexdigit()))
            .then_some((format, digest))
    }

    pub fn kind(self) -> MediaKind {
        match self {
            Self::Mp4 | Self::M4v | Self::Mov | Self::Webm | Self::ThreeGp | Self::ThreeG2 => {
                MediaKind::Video
            }
            Self::Wav | Self::M4a | Self::Aac | Self::Mp3 | Self::Aiff | Self::Aif | Self::Aifc => {
                MediaKind::Audio
            }
        }
    }

    pub fn extension(self) -> &'static str {
        match self {
            Self::Mp4 => "mp4",
            Self::M4v => "m4v",
            Self::Mov => "mov",
            Self::Webm => "webm",
            Self::ThreeGp => "3gp",
            Self::ThreeG2 => "3g2",
            Self::M4a => "m4a",
            Self::Aac => "aac",
            Self::Mp3 => "mp3",
            Self::Wav => "wav",
            Self::Aiff => "aiff",
            Self::Aif => "aif",
            Self::Aifc => "aifc",
        }
    }

    pub fn mime(self) -> &'static str {
        match self {
            Self::Mp4 | Self::M4v => "video/mp4",
            Self::Mov => "video/quicktime",
            Self::Webm => "video/webm",
            Self::ThreeGp => "video/3gpp",
            Self::ThreeG2 => "video/3gpp2",
            Self::M4a => "audio/mp4",
            Self::Aac => "audio/aac",
            Self::Mp3 => "audio/mpeg",
            Self::Wav => "audio/wav",
            Self::Aiff | Self::Aif | Self::Aifc => "audio/aiff",
        }
    }
}

#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Media {
    pub kind: MediaKind,
    #[serde(skip)]
    pub part: Option<String>,
    pub asset: Option<String>,
    #[serde(flatten)]
    pub playback: MediaPlayback,
    pub can_trim: bool,
    pub can_edit_playback: bool,
    pub can_edit_autoplay: bool,
    pub version: u64,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct MediaPlayback {
    pub trim_start_ms: u64,
    pub trim_from_end_ms: u64,
    pub volume: f64,
    pub muted: bool,
    pub repeat_count: Option<String>,
    #[serde(default)]
    pub autoplay: bool,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub authored_delay_ms: Option<u32>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub click_delay_ms: Option<u32>,
}
impl Default for MediaPlayback {
    fn default() -> Self {
        Self {
            trim_start_ms: 0,
            trim_from_end_ms: 0,
            volume: 0.8,
            muted: false,
            repeat_count: None,
            autoplay: false,
            authored_delay_ms: None,
            click_delay_ms: None,
        }
    }
}
impl MediaPlayback {
    pub fn decode(value: &str) -> anyhow::Result<Self> {
        let playback: Self = serde_json::from_str(value)?;
        playback.validate()?;
        Ok(playback)
    }

    fn validate(&self) -> anyhow::Result<()> {
        anyhow::ensure!(
            (0. ..=1.).contains(&self.volume)
                && self.trim_start_ms <= u32::MAX.into()
                && self.trim_from_end_ms <= u32::MAX.into()
                && self
                    .repeat_count
                    .as_deref()
                    .is_none_or(|count| count == "indefinite" || count.parse::<u32>().is_ok()),
            "媒体播放设置超出范围"
        );
        Ok(())
    }
}
#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub(crate) struct MediaPlaybackEdit {
    trim_start_ms: Option<u64>,
    trim_from_end_ms: Option<u64>,
    trim_end_ms: Option<u64>,
    volume: Option<f64>,
    muted: Option<bool>,
    repeat: Option<bool>,
    autoplay: Option<bool>,
    authored_delay_ms: Option<u32>,
    click_delay_ms: Option<u32>,
}
impl MediaPlaybackEdit {
    pub fn changes_trim(&self) -> bool {
        self.trim_start_ms.is_some()
            || self.trim_from_end_ms.is_some()
            || self.trim_end_ms.is_some()
    }
}

impl Media {
    pub(crate) fn embedded_asset(part: &str) -> String {
        use sha2::{Digest, Sha256};
        format!("{:x}", Sha256::digest(part.as_bytes()))
    }

    pub fn edit_playback(
        &self,
        edit: MediaPlaybackEdit,
        duration: Option<u64>,
    ) -> anyhow::Result<MediaPlayback> {
        anyhow::ensure!(self.can_trim || !edit.changes_trim(), "此媒体无法剪裁");
        anyhow::ensure!(
            edit.trim_end_ms.is_none() || edit.trim_from_end_ms.is_none(),
            "请用结束时间或末尾剪去时长其中一种方式"
        );
        anyhow::ensure!(
            self.can_edit_playback
                || (edit.volume.is_none() && edit.muted.is_none() && edit.repeat.is_none()),
            "此媒体的播放设置不可编辑"
        );
        anyhow::ensure!(
            self.can_edit_autoplay || edit.autoplay.is_none(),
            "此媒体由放映动画控制，请在 PowerPoint 中调整"
        );
        anyhow::ensure!(
            edit.authored_delay_ms.is_none()
                || (self.playback.authored_delay_ms.is_some()
                    && edit.autoplay.unwrap_or(self.playback.autoplay)),
            "只有单个原生开场媒体效果支持延迟"
        );
        anyhow::ensure!(
            edit.click_delay_ms.is_none() || self.playback.click_delay_ms.is_some(),
            "只有单个原生形状点击媒体效果支持延迟"
        );
        let mut next = self.playback.clone();
        next.trim_start_ms = edit.trim_start_ms.unwrap_or(next.trim_start_ms);
        next.trim_from_end_ms = edit.trim_from_end_ms.unwrap_or(next.trim_from_end_ms);
        if let Some(end) = edit.trim_end_ms {
            let length =
                duration.ok_or_else(|| anyhow::anyhow!("无法读取媒体时长，请使用末尾剪去时长"))?;
            anyhow::ensure!(end <= length, "结束时间超过媒体时长");
            next.trim_from_end_ms = length - end;
        }
        if edit.changes_trim()
            && let Some(length) = duration
        {
            anyhow::ensure!(
                next.trim_start_ms.saturating_add(next.trim_from_end_ms) < length,
                "结束时间须晚于开始时间"
            );
        }
        if let Some(volume) = edit.volume {
            anyhow::ensure!((0. ..=100.).contains(&volume), "音量须为 0 到 100");
            next.volume = (volume * 1000.).round() / 100_000.;
        }
        next.muted = edit.muted.unwrap_or(next.muted);
        next.autoplay = edit.autoplay.unwrap_or(next.autoplay);
        if let Some(delay) = edit.authored_delay_ms {
            next.authored_delay_ms = Some(delay);
        }
        next.click_delay_ms = edit.click_delay_ms.or(next.click_delay_ms);
        if let Some(repeat) = edit.repeat {
            next.repeat_count = if repeat {
                Some("indefinite".into())
            } else {
                next.repeat_count.filter(|count| count != "indefinite")
            };
        }
        next.validate()?;
        Ok(next)
    }

    pub fn same_content(&self, other: &Self) -> bool {
        let persisted = |clip: &Self| {
            let mut playback = clip.playback.clone();
            if !playback.autoplay {
                playback.authored_delay_ms = None;
            }
            playback
        };
        self.kind == other.kind
            && self.part == other.part
            && self.asset == other.asset
            && persisted(self) == persisted(other)
    }
}

#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum ChartKind {
    #[default]
    Column,
    Bar,
    Line,
    ColumnStacked,
    ColumnPercentStacked,
    BarStacked,
    BarPercentStacked,
    LineStacked,
    LinePercentStacked,
    Pie,
    Doughnut,
    Area,
    AreaStacked,
    AreaPercentStacked,
    Radar,
    RadarMarker,
    RadarFilled,
    Scatter,
    Bubble,
    Stock,
    Funnel,
    Waterfall,
    Treemap,
    Sunburst,
    Histogram,
    Pareto,
    BoxWhisker,
}

impl ChartKind {
    pub(crate) fn is_xy(self) -> bool {
        matches!(self, Self::Scatter | Self::Bubble)
    }

    pub(crate) fn is_chart_ex(self) -> bool {
        matches!(
            self,
            Self::Funnel | Self::Waterfall | Self::Treemap | Self::Sunburst | Self::BoxWhisker
        ) || self.is_statistical()
    }

    pub(crate) fn is_statistical(self) -> bool {
        matches!(self, Self::Histogram | Self::Pareto)
    }

    pub(crate) fn is_hierarchical(self) -> bool {
        matches!(self, Self::Treemap | Self::Sunburst)
    }
    pub(crate) fn has_axis_layout(self) -> bool {
        self.is_xy()
            || self.is_line()
            || self.is_area()
            || self.is_bar()
            || self.radar_style().is_some()
            || self == Self::Stock
    }

    pub(crate) fn default_blank_display(self) -> ChartBlankDisplay {
        match self.grouping() {
            "stacked" | "percentStacked" => ChartBlankDisplay::Zero,
            _ => ChartBlankDisplay::Gap,
        }
    }

    pub(crate) fn is_radial(self) -> bool {
        matches!(self, Self::Pie | Self::Doughnut)
    }

    pub(crate) fn is_horizontal(self) -> bool {
        matches!(self, Self::Bar | Self::BarStacked | Self::BarPercentStacked)
    }

    pub(crate) fn is_line(self) -> bool {
        matches!(
            self,
            Self::Line | Self::LineStacked | Self::LinePercentStacked
        )
    }

    pub(crate) fn is_area(self) -> bool {
        matches!(
            self,
            Self::Area | Self::AreaStacked | Self::AreaPercentStacked
        )
    }

    pub(crate) fn radar_style(self) -> Option<&'static str> {
        match self {
            Self::Radar => Some("standard"),
            Self::RadarMarker => Some("marker"),
            Self::RadarFilled => Some("filled"),
            _ => None,
        }
    }

    pub(crate) fn radar_color_slot(self) -> usize {
        usize::from(self == Self::RadarFilled)
    }

    pub(crate) fn editable_variant(self) -> Option<Self> {
        (!self.grouping().is_empty() || self.radar_style().is_some()).then_some(self)
    }

    pub(crate) fn uses_series_stroke(self) -> bool {
        self.is_line()
            || matches!(
                self,
                Self::Radar | Self::RadarMarker | Self::Scatter | Self::Stock
            )
    }

    pub(crate) fn is_bar(self) -> bool {
        self.is_horizontal()
            || matches!(
                self,
                Self::Column | Self::ColumnStacked | Self::ColumnPercentStacked
            )
    }

    pub(crate) fn with_bar_direction(self, horizontal: bool) -> Option<Self> {
        if !self.is_bar() {
            return None;
        }
        let family = if horizontal { Self::Bar } else { Self::Column };
        family.with_grouping(self.grouping())
    }

    pub(crate) fn with_grouping(self, grouping: &str) -> Option<Self> {
        let variants = if self.is_horizontal() {
            [Self::Bar, Self::BarStacked, Self::BarPercentStacked]
        } else if self.is_bar() {
            [
                Self::Column,
                Self::ColumnStacked,
                Self::ColumnPercentStacked,
            ]
        } else if self.is_line() {
            [Self::Line, Self::LineStacked, Self::LinePercentStacked]
        } else if self.is_area() {
            [Self::Area, Self::AreaStacked, Self::AreaPercentStacked]
        } else {
            return None;
        };
        variants
            .into_iter()
            .find(|kind| kind.grouping() == grouping)
    }

    pub(crate) fn grouping(self) -> &'static str {
        match self {
            Self::Column | Self::Bar => "clustered",
            Self::Line | Self::Area => "standard",
            Self::Pie
            | Self::Doughnut
            | Self::Radar
            | Self::RadarMarker
            | Self::RadarFilled
            | Self::Scatter
            | Self::Bubble
            | Self::Stock
            | Self::Funnel
            | Self::Waterfall
            | Self::Treemap
            | Self::Sunburst
            | Self::Histogram
            | Self::Pareto
            | Self::BoxWhisker => "",
            Self::ColumnStacked | Self::BarStacked | Self::LineStacked | Self::AreaStacked => {
                "stacked"
            }
            Self::ColumnPercentStacked
            | Self::BarPercentStacked
            | Self::LinePercentStacked
            | Self::AreaPercentStacked => "percentStacked",
        }
    }
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct ChartSeries {
    pub name: String,
    pub values: Vec<Option<f64>>,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub(crate) struct ChartSeriesSeed {
    pub name: String,
    pub values: Vec<Option<f64>>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub x: Option<Vec<Option<f64>>>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub bubble_size: Option<Vec<Option<f64>>>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub group: Option<ChartSeriesGroup>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub(crate) enum ChartSeriesGroup {
    Column,
    Line,
    SecondaryLine,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct ChartData {
    pub categories: Vec<String>,
    pub series: Vec<ChartSeries>,
    #[serde(
        default,
        rename = "hierarchyPaths",
        skip_serializing_if = "Option::is_none"
    )]
    pub hierarchy_paths: Option<Vec<Vec<String>>>,
    #[serde(
        default,
        rename = "hierarchyNodes",
        skip_serializing_if = "Vec::is_empty"
    )]
    pub hierarchy_nodes: Vec<ChartHierarchyNode>,
    #[serde(
        default,
        rename = "boxCategorySeries",
        skip_serializing_if = "BTreeMap::is_empty",
        deserialize_with = "deserialize_indexed"
    )]
    pub box_category_series: BTreeMap<usize, Vec<String>>,
    #[serde(default, rename = "xValues", skip_serializing_if = "Option::is_none")]
    pub x_values: Option<Vec<Vec<Option<f64>>>>,
    #[serde(
        default,
        rename = "bubbleSizes",
        skip_serializing_if = "Option::is_none"
    )]
    pub bubble_sizes: Option<Vec<Vec<Option<f64>>>>,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Chart {
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub placeholder: Option<GraphicPlaceholder>,
    pub kind: ChartKind,
    pub data: ChartData,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub series_ids: Vec<Option<usize>>,
    #[serde(
        default,
        skip_serializing_if = "BTreeMap::is_empty",
        deserialize_with = "deserialize_indexed"
    )]
    pub series_line_widths: BTreeMap<usize, u32>,
    #[serde(default, skip_serializing_if = "is_zero_version")]
    pub series_version: u64,
    #[serde(skip)]
    pub(crate) added_series: BTreeMap<usize, ChartSeriesSeed>,
    #[serde(flatten)]
    pub style: ChartStyle,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub typography: Option<ChartTypography>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub default_axis_color: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub display_unit_typography: Option<[ChartDisplayUnitTypography; 2]>,
    pub can_edit_data: bool,
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    pub can_edit_series_structure: bool,
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    pub can_append_categories: bool,
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    pub implicit_categories: bool,
    pub version: u64,
    #[serde(default)]
    pub style_version: u64,
    #[serde(
        default,
        skip_serializing_if = "BTreeMap::is_empty",
        deserialize_with = "deserialize_indexed"
    )]
    pub source_formats: std::collections::BTreeMap<usize, ChartSourceNumberFormat>,
    #[serde(
        default,
        skip_serializing_if = "BTreeMap::is_empty",
        deserialize_with = "deserialize_indexed"
    )]
    pub bubble_source_formats: BTreeMap<usize, ChartSourceNumberFormat>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub category_source_format: Option<ChartSourceNumberFormat>,
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    pub category_date_axis: bool,
    #[serde(default)]
    pub date_1904: bool,
}

fn is_zero_version(version: &u64) -> bool {
    *version == 0
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub(crate) struct ChartSeriesStructure {
    pub ids: Vec<Option<usize>>,
    #[serde(deserialize_with = "deserialize_indexed")]
    pub formats: BTreeMap<usize, ChartSourceNumberFormat>,
    #[serde(
        default,
        skip_serializing_if = "BTreeMap::is_empty",
        deserialize_with = "deserialize_indexed"
    )]
    pub bubble_formats: BTreeMap<usize, ChartSourceNumberFormat>,
    #[serde(
        default,
        skip_serializing_if = "BTreeMap::is_empty",
        deserialize_with = "deserialize_indexed"
    )]
    pub added: BTreeMap<usize, ChartSeriesSeed>,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ChartCombination {
    pub column_count: usize,
    #[serde(default)]
    pub stock_prices: bool,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub column_indices: Option<Vec<usize>>,
    pub line_labels: ChartLabels,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub secondary_axis: Option<ChartSecondaryAxis>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub secondary_lines: Option<ChartSecondaryLines>,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ChartSecondaryLines {
    pub indices: Vec<usize>,
    pub labels: ChartLabels,
}

impl ChartCombination {
    pub(crate) fn column_index(&self, index: usize) -> Option<usize> {
        if let Some(columns) = &self.column_indices {
            columns.binary_search(&index).ok()
        } else {
            (index < self.column_count).then_some(index)
        }
    }

    pub(crate) fn line_index(&self, index: usize) -> Option<usize> {
        if let Some(columns) = &self.column_indices {
            columns
                .binary_search(&index)
                .err()
                .map(|preceding| index - preceding)
        } else {
            index.checked_sub(self.column_count)
        }
    }

    pub(crate) fn set_columns(&mut self, indices: Vec<usize>) {
        self.column_count = indices.len();
        self.column_indices = (!indices.iter().copied().eq(0..indices.len())).then_some(indices);
    }

    pub(crate) fn line_uses_secondary_axis(&self, index: usize) -> bool {
        self.secondary_axis.is_some()
            && self
                .secondary_lines
                .as_ref()
                .is_none_or(|group| group.indices.binary_search(&index).is_ok())
    }

    pub(crate) fn line_label_slot(&self, index: usize) -> (bool, usize) {
        match self
            .secondary_lines
            .as_ref()
            .map(|group| group.indices.binary_search(&index))
        {
            Some(Ok(index)) => (true, index),
            Some(Err(preceding_secondary)) => (false, index - preceding_secondary),
            None => (false, index),
        }
    }

    fn remove_series(
        &mut self,
        index: usize,
        count: usize,
        columns: &mut ChartLabels,
    ) -> Result<()> {
        let remap = |slot: usize, removed: usize| {
            (slot != removed).then(|| slot - usize::from(slot > removed))
        };
        let column_indices = (0..count)
            .filter(|&slot| self.column_index(slot).is_some())
            .filter_map(|slot| remap(slot, index))
            .collect::<Vec<_>>();
        let lines = count - 1 - column_indices.len();
        ensure!(
            !column_indices.is_empty() && lines > 0,
            "组合图至少需要一个柱形和一个折线系列"
        );
        if let Some(column) = self.column_index(index) {
            retain_indexed_series(&mut columns.series, |slot| remap(slot, column));
        } else if let Some(line) = self.line_index(index) {
            let (separate, local) = self.line_label_slot(line);
            if let Some(secondary) = &mut self.secondary_lines {
                let labels = if separate {
                    &mut secondary.labels
                } else {
                    &mut self.line_labels
                };
                retain_indexed_series(&mut labels.series, |slot| remap(slot, local));
                secondary.indices = secondary
                    .indices
                    .iter()
                    .filter_map(|&slot| remap(slot, line))
                    .collect();
                if secondary.indices.is_empty() {
                    self.secondary_lines = None;
                    self.secondary_axis = None;
                } else if secondary.indices.len() == lines {
                    self.line_labels = self.secondary_lines.take().unwrap().labels;
                }
            } else {
                retain_indexed_series(&mut self.line_labels.series, |slot| remap(slot, local));
            }
        }
        self.set_columns(column_indices);
        Ok(())
    }
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ChartSecondaryAxis {
    pub bounds: [Option<f64>; 2],
    pub major_unit: Option<f64>,
    pub minor_unit: Option<f64>,
    pub axes: ChartAxes,
    pub hidden: bool,
    pub labels_hidden: bool,
    #[serde(default)]
    pub value_label_position: Option<String>,
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    pub shared_category_axis: bool,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub category_date_scale: Option<ChartDateScale>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub category: Option<ChartSecondaryCategory>,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ChartSecondaryCategory {
    pub reverse: bool,
    pub between: bool,
    pub label_position: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct ChartTypography {
    pub title: Option<f64>,
    pub legend: Option<f64>,
    pub category: Option<f64>,
    pub value: Option<f64>,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ChartScatter {
    #[serde(default)]
    pub preset: String,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub x_groups: Vec<usize>,
    pub x_bounds: [Option<f64>; 2],
    pub x_major_unit: Option<f64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub x_minor_unit: Option<f64>,
    pub x_gridlines: bool,
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    pub x_minor_gridlines: bool,
    #[serde(default)]
    pub x_gridline_styles: [Option<RunOutline>; 2],
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    pub x_labels_hidden: bool,
    pub x_reverse: bool,
    pub x_log_base: Option<f64>,
    pub connect: Vec<bool>,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ChartBubble {
    pub scale: u16,
    pub size_is_width: bool,
    pub show_negative: bool,
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    pub three_dimensional: bool,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub series_styles: Vec<ChartBubblePointStyle>,
    #[serde(default, skip_serializing_if = "BTreeMap::is_empty")]
    pub point_styles: BTreeMap<String, ChartBubblePointStyle>,
}

#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct ChartBubblePointStyle {
    pub fill: Option<ChartFill>,
    pub outline: Option<RunOutline>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub three_dimensional: Option<bool>,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ChartDateScale {
    pub base_unit: ChartDateUnit,
    pub major_time_unit: ChartDateUnit,
    pub major_unit: Option<f64>,
    #[serde(default)]
    pub minor_time_unit: Option<ChartDateUnit>,
    #[serde(default)]
    pub minor_unit: Option<f64>,
    #[serde(default)]
    pub minor_tick_mark: Option<ChartTickMark>,
    #[serde(default)]
    pub gridlines_enabled: [bool; 2],
    #[serde(default)]
    pub gridlines: [Option<RunOutline>; 2],
    #[serde(default)]
    pub bounds: [Option<f64>; 2],
    pub between_categories: bool,
    pub reverse_categories: bool,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum ChartDateUnit {
    Days,
    Months,
    Years,
}

#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct ChartAxisLayout {
    pub between_categories: bool,
    pub reverse_categories: bool,
    pub category_label_position: Option<String>,
    pub crossing: ChartAxisCrossing,
    pub blank_display: ChartBlankDisplay,
    #[serde(default)]
    pub category_crossing: ChartAxisCrossing,
    #[serde(default = "default_axis_label_position")]
    pub value_label_position: Option<String>,
}

fn default_axis_label_position() -> Option<String> {
    Some("nextTo".into())
}

impl ChartAxisLayout {
    pub(crate) fn for_kind(kind: ChartKind) -> Option<Self> {
        kind.has_axis_layout().then(|| Self {
            between_categories: kind == ChartKind::Stock || kind.is_bar(),
            category_label_position: default_axis_label_position(),
            value_label_position: default_axis_label_position(),
            blank_display: kind.default_blank_display(),
            ..Self::default()
        })
    }

    pub(crate) fn cross_between(&self) -> &'static str {
        if self.between_categories {
            "between"
        } else {
            "midCat"
        }
    }

    pub(crate) fn orientation(&self) -> &'static str {
        if self.reverse_categories {
            "maxMin"
        } else {
            "minMax"
        }
    }
}
#[derive(Debug, Clone, Copy, Default, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum ChartAxisCrossing {
    #[default]
    Auto,
    Min,
    Max,
    Value(f64),
}

#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum ChartBlankDisplay {
    #[default]
    Gap,
    Zero,
    Span,
}

impl ChartBlankDisplay {
    pub(crate) fn xml(self) -> &'static str {
        match self {
            Self::Gap => "gap",
            Self::Zero => "zero",
            Self::Span => "span",
        }
    }
}
#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct ChartSourceNumberFormat {
    pub code: Option<String>,
    #[serde(deserialize_with = "deserialize_indexed")]
    pub points: std::collections::BTreeMap<usize, String>,
    #[serde(
        default,
        skip_serializing_if = "BTreeMap::is_empty",
        deserialize_with = "deserialize_indexed"
    )]
    pub builtin_points: BTreeMap<usize, u16>,
}

// 展平样式的 JSON 键会先缓存成字符串，恢复时再解析为序号。
fn deserialize_indexed<'de, D, T>(
    deserializer: D,
) -> std::result::Result<BTreeMap<usize, T>, D::Error>
where
    D: serde::Deserializer<'de>,
    T: Deserialize<'de>,
{
    parse_indexed(BTreeMap::<String, T>::deserialize(deserializer)?)
}

fn parse_indexed<E: serde::de::Error, T>(
    source: BTreeMap<String, T>,
) -> std::result::Result<BTreeMap<usize, T>, E> {
    source
        .into_iter()
        .map(|(index, value)| index.parse().map(|key| (key, value)).map_err(E::custom))
        .collect()
}

fn deserialize_nested_indexed<'de, D, T>(
    deserializer: D,
) -> std::result::Result<BTreeMap<usize, BTreeMap<usize, T>>, D::Error>
where
    D: serde::Deserializer<'de>,
    T: Deserialize<'de>,
{
    let source = BTreeMap::<String, BTreeMap<String, T>>::deserialize(deserializer)?;
    let outer = parse_indexed::<D::Error, _>(source)?;
    outer
        .into_iter()
        .map(|(key, inner)| Ok((key, parse_indexed(inner)?)))
        .collect()
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ChartErrorBar {
    pub kind: ChartErrorKind,
    pub amount: f64,
    pub direction: ChartErrorDirection,
    pub cap: bool,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub positive: Vec<Option<f64>>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub negative: Vec<Option<f64>>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub outline: Option<RunOutline>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum ChartErrorKind {
    Fixed,
    Percent,
    StandardDeviation,
    StandardError,
    Custom,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum ChartErrorDirection {
    Both,
    Plus,
    Minus,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ChartTrendline {
    pub kind: ChartTrendlineKind,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub order: Option<u8>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub period: Option<u8>,
    pub forward: f64,
    pub backward: f64,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub intercept: Option<f64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub outline: Option<RunOutline>,
    #[serde(default)]
    pub display_equation: bool,
    #[serde(default)]
    pub display_r_squared: bool,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub label: Option<ChartTrendlineLabel>,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ChartTrendlineLabel {
    pub layout: Option<ChartManualLayout>,
    pub number_format: Option<ChartNumberFormat>,
    pub text: Option<String>,
    pub font: ChartTextFont,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum ChartTrendlineKind {
    Linear,
    Exp,
    Log,
    Poly,
    Power,
    MovingAvg,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ChartDataTable {
    pub horizontal: bool,
    pub vertical: bool,
    pub outline: bool,
    pub keys: bool,
    pub font: ChartTextFont,
    pub fill: Option<ChartFill>,
    pub stroke: Option<RunOutline>,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ChartReferenceLine {
    pub value: f64,
    pub label: String,
    pub outline: RunOutline,
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    pub on_x_axis: bool,
}

impl Default for ChartDataTable {
    fn default() -> Self {
        Self {
            horizontal: true,
            vertical: true,
            outline: true,
            keys: true,
            font: Default::default(),
            fill: None,
            stroke: None,
        }
    }
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct ChartStyle {
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub(crate) grouping_kind: Option<ChartKind>,
    #[serde(default, rename = "bar3D", skip_serializing_if = "Option::is_none")]
    pub(crate) bar_3d: Option<ChartBar3D>,
    #[serde(default, rename = "area3D", skip_serializing_if = "Option::is_none")]
    pub(crate) area_3d: Option<ChartBar3D>,
    #[serde(default, rename = "line3D", skip_serializing_if = "Option::is_none")]
    pub(crate) line_3d: Option<ChartBar3D>,
    // Outline and area colors, including the one hidden by the current radar variant.
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub(crate) radar_colors: Vec<[Option<String>; 2]>,
    #[serde(
        default,
        skip_serializing_if = "BTreeMap::is_empty",
        deserialize_with = "deserialize_indexed"
    )]
    pub(crate) radar_stroke_paints: BTreeMap<usize, Paint>,
    pub title: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub plot_visible_only: Option<bool>,
    #[serde(default)]
    pub title_overlay: bool,
    #[serde(default)]
    pub title_layout: Option<ChartManualLayout>,
    #[serde(default)]
    pub title_font: ChartTextFont,
    #[serde(default)]
    pub title_runs: Vec<Vec<ChartTitleRun>>,
    #[serde(default, skip_serializing_if = "BTreeMap::is_empty")]
    pub title_scoped_fonts: BTreeMap<String, ChartTextFont>,
    #[serde(default, skip_serializing_if = "BTreeMap::is_empty")]
    pub title_scoped_effects: BTreeMap<String, ChartTitleEffectPatch>,
    #[serde(default)]
    pub title_effects: ChartTitleEffects,
    #[serde(
        default,
        skip_serializing_if = "BTreeMap::is_empty",
        deserialize_with = "deserialize_indexed"
    )]
    pub series_shadows: BTreeMap<usize, ChartTitleShadow>,
    #[serde(
        default,
        skip_serializing_if = "BTreeMap::is_empty",
        deserialize_with = "deserialize_indexed"
    )]
    pub series_marker_shadows: BTreeMap<usize, ChartTitleShadow>,
    #[serde(
        default,
        skip_serializing_if = "BTreeMap::is_empty",
        deserialize_with = "deserialize_nested_indexed"
    )]
    pub series_point_shadows: BTreeMap<usize, BTreeMap<usize, ChartTitleShadow>>,
    pub colors: Vec<String>,
    #[serde(
        default,
        rename = "areaSeriesFills",
        deserialize_with = "deserialize_indexed"
    )]
    pub series_fills: BTreeMap<usize, ChartFill>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub funnel_category_labels: Option<bool>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub funnel_series_explicit_fill: Option<bool>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub funnel_gap: Option<f64>,
    #[serde(
        default,
        skip_serializing_if = "BTreeMap::is_empty",
        deserialize_with = "deserialize_indexed"
    )]
    pub funnel_point_fills: BTreeMap<usize, ChartFill>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub waterfall: Option<ChartWaterfall>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub hierarchy: Option<ChartHierarchy>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub statistical: Option<Box<ChartStatistical>>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub box_whisker: Option<Box<ChartBoxWhisker>>,
    #[serde(default, deserialize_with = "deserialize_nested_indexed")]
    pub bar_point_fills: BTreeMap<usize, BTreeMap<usize, ChartFill>>,
    #[serde(default)]
    pub bar_inverted: BTreeSet<usize>,
    #[serde(default, deserialize_with = "deserialize_indexed")]
    pub bar_negative_colors: BTreeMap<usize, Paint>,
    #[serde(default, deserialize_with = "deserialize_nested_indexed")]
    pub bar_point_inverted: BTreeMap<usize, BTreeMap<usize, bool>>,
    #[serde(default)]
    pub bar_borders: BTreeMap<String, RunOutline>,
    #[serde(default, deserialize_with = "deserialize_indexed")]
    pub error_bars: BTreeMap<usize, ChartErrorBar>,
    #[serde(default, deserialize_with = "deserialize_indexed")]
    pub x_error_bars: BTreeMap<usize, ChartErrorBar>,
    #[serde(default, deserialize_with = "deserialize_indexed")]
    pub trendlines: BTreeMap<usize, Vec<ChartTrendline>>,
    #[serde(default)]
    pub data_table: Option<ChartDataTable>,
    #[serde(default)]
    pub reference_lines: Vec<ChartReferenceLine>,
    pub legend: Option<String>,
    #[serde(default)]
    pub legend_font: ChartTextFont,
    #[serde(default)]
    pub legend_overlay: bool,
    #[serde(default)]
    pub legend_layout: Option<ChartManualLayout>,
    #[serde(default)]
    pub hidden_legend_entries: Vec<usize>,
    #[serde(default)]
    pub plot_layout: Option<ChartManualLayout>,
    #[serde(default, deserialize_with = "deserialize_plot_fill")]
    pub plot_fill: Option<ChartFill>,
    #[serde(default)]
    pub chart_fill: Option<ChartFill>,
    #[serde(default)]
    pub rounded_corners: bool,
    #[serde(default)]
    pub chart_border: Option<RunOutline>,
    #[serde(default)]
    pub plot_border: Option<RunOutline>,
    #[serde(default)]
    pub line_guides: [Option<RunOutline>; 2],
    #[serde(default)]
    pub series_lines: Option<RunOutline>,
    #[serde(default)]
    pub up_down_bars: Option<ChartUpDownBars>,
    #[serde(default)]
    pub category_date_scale: Option<ChartDateScale>,
    pub bounds: [Option<f64>; 2],
    pub major_unit: Option<f64>,
    pub gridlines: bool,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub minor_unit: Option<f64>,
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    pub minor_gridlines: bool,
    #[serde(default)]
    pub value_gridlines: [Option<RunOutline>; 2],
    pub gap_width: f64,
    #[serde(default)]
    pub overlap: Option<i16>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub line_styles: Vec<ChartLineStyle>,
    #[serde(
        default,
        skip_serializing_if = "BTreeMap::is_empty",
        deserialize_with = "deserialize_nested_indexed"
    )]
    pub point_markers: BTreeMap<usize, BTreeMap<usize, ChartPointMarker>>,
    #[serde(default)]
    pub data_labels: ChartLabels,
    #[serde(default)]
    pub axes: ChartAxes,
    #[serde(default, alias = "area", skip_serializing_if = "Option::is_none")]
    pub axis_layout: Option<ChartAxisLayout>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub radial: Option<ChartRadial>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub scatter: Option<ChartScatter>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub bubble: Option<ChartBubble>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub combination: Option<ChartCombination>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub(crate) struct ChartBar3D {
    pub elevation: i16,
    pub rotation: u16,
    pub depth_percent: u16,
    pub height_percent: Option<u16>,
    pub right_angle_axes: bool,
    pub perspective: u8,
    pub gap_depth: u16,
    pub shape: ChartBar3DShape,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub series_shapes: Vec<Option<ChartBar3DShape>>,
    pub depth_series: bool,
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    pub series_axis_hidden: bool,
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    pub series_labels_hidden: bool,
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    pub reverse_series: bool,
}

#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub(crate) enum ChartBar3DShape {
    #[default]
    Box,
    Cylinder,
    Cone,
    ConeToMax,
    Pyramid,
    PyramidToMax,
}

impl ChartBar3DShape {
    pub(crate) fn as_str(self) -> &'static str {
        match self {
            Self::Box => "box",
            Self::Cylinder => "cylinder",
            Self::Cone => "cone",
            Self::ConeToMax => "coneToMax",
            Self::Pyramid => "pyramid",
            Self::PyramidToMax => "pyramidToMax",
        }
    }
}

impl ChartBar3D {
    pub(crate) fn series_shape(&self, index: usize) -> Option<ChartBar3DShape> {
        self.series_shapes.get(index).copied().flatten()
    }

    pub(crate) fn trim_series_shapes(&mut self) {
        while self.series_shapes.last() == Some(&None) {
            self.series_shapes.pop();
        }
    }
}

impl Default for ChartBar3D {
    fn default() -> Self {
        Self {
            elevation: 15,
            rotation: 20,
            depth_percent: 100,
            height_percent: None,
            right_angle_axes: true,
            perspective: 30,
            gap_depth: 150,
            shape: ChartBar3DShape::Box,
            series_shapes: Vec::new(),
            depth_series: false,
            series_axis_hidden: false,
            series_labels_hidden: false,
            reverse_series: false,
        }
    }
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(untagged)]
pub enum FillStyle {
    Paint(Paint),
    Pattern(PatternFill),
}

pub type ChartFill = FillStyle;

impl From<Paint> for FillStyle {
    fn from(paint: Paint) -> Self {
        Self::Paint(paint)
    }
}

impl FillStyle {
    pub(crate) fn gradient(gradient: Gradient) -> Self {
        Self::Paint(Paint {
            gradient: Some(gradient),
            ..Paint::default()
        })
    }

    pub(crate) fn insert_fill(
        fill: Option<Self>,
        gradient: Option<Gradient>,
    ) -> Result<Option<Self>> {
        anyhow::ensure!(fill.is_none() || gradient.is_none(), "请只设置一种填充类型");
        Ok(fill.or_else(|| gradient.map(Self::gradient)))
    }

    pub(crate) fn normalize(&mut self) -> Result<()> {
        match self {
            Self::Paint(paint) => paint.normalize(),
            Self::Pattern(pattern) => {
                pattern.normalize()?;
                pattern.foreground.normalize()?;
                pattern.background.normalize()
            }
        }
    }
}

#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ChartUpDownBars {
    pub gap_width: Option<u16>,
    pub fills: [Option<ChartFill>; 2],
    pub borders: [Option<RunOutline>; 2],
}

fn deserialize_plot_fill<'de, D: serde::Deserializer<'de>>(
    decoder: D,
) -> std::result::Result<Option<ChartFill>, D::Error> {
    #[derive(Deserialize)]
    #[serde(untagged)]
    enum SavedFill {
        Fill(ChartFill),
        LegacyColor(String),
    }
    Ok(
        Option::<SavedFill>::deserialize(decoder)?.map(|fill| match fill {
            SavedFill::Fill(fill) => fill,
            SavedFill::LegacyColor(color) => ChartFill::Paint(Paint {
                color: (color != "none").then_some(color),
                ..Paint::default()
            }),
        }),
    )
}

#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct ChartManualLayout {
    pub inner: bool,
    pub bounds: [Option<f64>; 4],
    pub edge: [bool; 4],
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct ChartRadial {
    pub first_slice_angle: u16,
    pub hole_size: Option<u8>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub pie_projection: Option<ChartPieProjection>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub split_pie: Option<ChartSplitPie>,
    pub slice_colors: Vec<Vec<String>>,
    #[serde(default)]
    pub auto_title: bool,
    #[serde(default)]
    pub explosions: Vec<ChartExplosion>,
    #[serde(default)]
    pub outlines: Vec<ChartRadialOutlines>,
    #[serde(default)]
    pub point_fills: Vec<ChartRadialPointFills>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub pie_surfaces: Option<ChartPieSurfaces>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum ChartWaterfallEncoding {
    ChartEx,
    Stacked,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct ChartWaterfall {
    pub encoding: ChartWaterfallEncoding,
    pub totals: Vec<usize>,
    pub connectors: bool,
    pub gap_width: f64,
    pub category_labels: bool,
    pub value_labels: bool,
    #[serde(
        default,
        skip_serializing_if = "BTreeMap::is_empty",
        deserialize_with = "deserialize_indexed"
    )]
    pub point_fills: BTreeMap<usize, ChartFill>,
    #[serde(default, skip_serializing_if = "BTreeMap::is_empty")]
    pub role_fills: BTreeMap<String, ChartFill>,
}

#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct ChartHierarchy {
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub parent_label_layout: Option<String>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub palette: Vec<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub series_fill: Option<ChartFill>,
    #[serde(
        default,
        skip_serializing_if = "BTreeMap::is_empty",
        deserialize_with = "deserialize_indexed"
    )]
    pub point_fills: BTreeMap<usize, ChartFill>,
}

#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum ChartQuartileMethod {
    Inclusive,
    #[default]
    Exclusive,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct ChartBoxWhisker {
    pub series: Vec<ChartBoxSeries>,
    pub grouped: bool,
    pub gap_width: f64,
    pub category_labels: bool,
    pub value_labels: bool,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct ChartBoxSeries {
    pub sample_count: usize,
    pub grouped: bool,
    pub quartile_method: ChartQuartileMethod,
    pub mean_line: bool,
    pub mean_marker: bool,
    pub nonoutliers: bool,
    pub outliers: bool,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub outline: Option<RunOutline>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum ChartStatisticalMode {
    Bins,
    Category,
}

#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum ChartBinMode {
    #[default]
    Auto,
    Count,
    Width,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct ChartStatistical {
    pub mode: ChartStatisticalMode,
    pub bin_mode: ChartBinMode,
    pub interval_closed: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub bin_count: Option<u32>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub bin_width: Option<f64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub underflow: Option<f64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub overflow: Option<f64>,
    pub category_source: bool,
    pub category_labels: bool,
    pub value_labels: bool,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub line: Option<RunOutline>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct ChartHierarchyNode {
    pub index: usize,
    pub path: Vec<String>,
    pub source_indices: Vec<usize>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum ChartSplitPieKind {
    PieOfPie,
    BarOfPie,
}

#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum ChartSplitPieMode {
    #[default]
    Auto,
    Pos,
    Val,
    Percent,
    Cust,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct ChartSplitPie {
    pub kind: ChartSplitPieKind,
    pub mode: ChartSplitPieMode,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub threshold: Option<f64>,
    pub indices: Vec<usize>,
    pub gap_width: u16,
    pub second_size: u16,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub connector: Option<RunOutline>,
}

#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ChartPieSurface {
    pub contour_width: Option<u32>,
    pub contour_color: Option<Paint>,
    pub extrusion_color: Option<Paint>,
}

#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
pub struct ChartPieSurfaces {
    pub series: ChartPieSurface,
    #[serde(deserialize_with = "deserialize_indexed")]
    pub points: BTreeMap<usize, ChartPieSurface>,
}

#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
pub struct ChartRadialPointFills {
    #[serde(deserialize_with = "deserialize_indexed")]
    pub points: BTreeMap<usize, ChartFill>,
}

#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct ChartRadialOutlines {
    pub series: Option<RunOutline>,
    #[serde(deserialize_with = "deserialize_indexed")]
    pub points: BTreeMap<usize, RunOutline>,
}

impl ChartRadial {
    pub(crate) fn trim_point_fills(&mut self) {
        while self
            .point_fills
            .last()
            .is_some_and(|ring| ring.points.is_empty())
        {
            self.point_fills.pop();
        }
    }

    pub(crate) fn set_slice_color(&mut self, ring: usize, point: usize, color: String) {
        self.slice_colors[ring][point] = color;
        if let Some(fills) = self.point_fills.get_mut(ring) {
            fills.points.remove(&point);
        }
    }

    pub(crate) fn trim_outlines(&mut self) {
        while self.outlines.last() == Some(&ChartRadialOutlines::default()) {
            self.outlines.pop();
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct ChartPieProjection {
    pub elevation: i8,
    pub rotation: u16,
    pub depth: u16,
}

impl Default for ChartPieProjection {
    fn default() -> Self {
        Self {
            elevation: 30,
            rotation: 0,
            depth: 100,
        }
    }
}

#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct ChartExplosion {
    pub series: u32,
    #[serde(deserialize_with = "deserialize_indexed")]
    pub points: BTreeMap<usize, u32>,
}

#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct ChartAxes {
    pub category_title: String,
    pub value_title: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub category_title_font: Option<ChartTextFont>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub value_title_font: Option<ChartTextFont>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub category_title_runs: Vec<Vec<ChartTitleRun>>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub value_title_runs: Vec<Vec<ChartTitleRun>>,
    #[serde(default)]
    pub category_hidden: bool,
    #[serde(default)]
    pub value_hidden: bool,
    #[serde(default)]
    pub category_line: Option<RunOutline>,
    #[serde(default)]
    pub value_line: Option<RunOutline>,
    pub value_format: Option<ChartNumberFormat>,
    #[serde(default)]
    pub display_unit: Option<ChartDisplayUnit>,
    #[serde(default)]
    pub display_unit_label: Option<ChartDisplayUnitLabel>,
    #[serde(default)]
    pub category_format: Option<ChartNumberFormat>,
    #[serde(default)]
    pub category_label_rotation: Option<f64>,
    #[serde(default)]
    pub category_label_offset: Option<u16>,
    #[serde(default)]
    pub category_label_skip: Option<u32>,
    #[serde(default)]
    pub category_tick_mark: Option<ChartTickMark>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub category_minor_tick_mark: Option<ChartTickMark>,
    #[serde(default)]
    pub value_tick_marks: [Option<ChartTickMark>; 2],
    #[serde(default)]
    pub value_labels_hidden: bool,
    #[serde(default)]
    pub category_font: ChartTextFont,
    #[serde(default)]
    pub value_font: ChartTextFont,
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    pub reverse_values: bool,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub log_base: Option<f64>,
}

#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct ChartTextFont {
    pub size: Option<u32>,
    pub color: Option<String>,
    pub face: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub bold: Option<bool>,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ChartTitleRun {
    pub text: String,
    #[serde(default)]
    pub is_field: bool,
    pub font: ChartTextFont,
    #[serde(default)]
    pub effects: ChartTitleEffects,
    pub east_asian_font: Option<String>,
    pub italic: bool,
    pub underline: bool,
    pub strike: bool,
}

#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ChartTitleEffects {
    pub glow: Option<ChartTitleGlow>,
    pub shadow: Option<ChartTitleShadow>,
}

#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
pub struct ChartTitleEffectPatch {
    pub glow: Option<ChartEffectOverride<ChartTitleGlow>>,
    pub shadow: Option<ChartEffectOverride<ChartTitleShadow>>,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum ChartEffectOverride<T> {
    Set(T),
    Remove,
}

impl<T: Clone> ChartEffectOverride<T> {
    fn apply(&self, effect: &mut Option<T>) {
        *effect = match self {
            Self::Set(value) => Some(value.clone()),
            Self::Remove => None,
        };
    }
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct ChartTitleGlow {
    pub radius: u32,
    pub paint: Paint,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct ChartTitleShadow {
    pub blur: u32,
    pub angle: u32,
    pub distance: u32,
    pub paint: Paint,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(untagged)]
pub enum ChartDisplayUnit {
    BuiltIn(ChartBuiltInDisplayUnit),
    Custom(f64),
}

#[derive(Debug, Clone, Copy, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum ChartBuiltInDisplayUnit {
    Hundreds,
    Thousands,
    TenThousands,
    HundredThousands,
    Millions,
    TenMillions,
    HundredMillions,
    Billions,
    Trillions,
}

#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ChartDisplayUnitLabel {
    pub text: Option<String>,
    pub layout: Option<ChartManualLayout>,
}

#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ChartDisplayUnitTypography {
    pub font_size: Option<f64>,
    pub rotation: Option<f64>,
}

impl ChartAxes {
    pub(crate) fn value_orientation(&self) -> &'static str {
        if self.reverse_values {
            "maxMin"
        } else {
            "minMax"
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum ChartTickMark {
    In,
    Out,
    Cross,
    None,
}

impl ChartTickMark {
    pub(crate) fn xml(self) -> &'static str {
        match self {
            Self::In => "in",
            Self::Out => "out",
            Self::Cross => "cross",
            Self::None => "none",
        }
    }

    pub(crate) fn parse(value: &str) -> Option<Self> {
        match value {
            "in" | "inside" => Some(Self::In),
            "out" | "outside" => Some(Self::Out),
            "cross" => Some(Self::Cross),
            "none" => Some(Self::None),
            _ => None,
        }
    }
}

#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct ChartLabels {
    pub chart: ChartLabelGroup,
    #[serde(deserialize_with = "deserialize_indexed")]
    pub series: std::collections::BTreeMap<usize, ChartLabelGroup>,
}

#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct ChartLabelGroup {
    pub settings: ChartLabelSettings,
    #[serde(deserialize_with = "deserialize_indexed")]
    pub points: std::collections::BTreeMap<usize, ChartPointLabel>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub leader_lines: Option<bool>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub leader_stroke: Option<ChartLeaderStroke>,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct ChartLeaderStroke {
    pub color: String,
    pub width: Option<f64>,
}

#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct ChartPointLabel {
    pub settings: ChartLabelSettings,
    pub text: Option<String>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub text_runs: Vec<Vec<ChartTitleRun>>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub text_box: Option<ChartLabelTextBox>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub layout: Option<ChartLabelLayout>,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct ChartLabelTextBox {
    pub insets: [f64; 4],
    pub anchor: TextBodyAnchor,
    pub wrap: bool,
}

#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct ChartLabelLayout {
    pub bounds: [Option<f64>; 4],
    pub edge: [bool; 4],
}

#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct ChartLabelSettings {
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub legend_key: Option<bool>,
    pub value: Option<bool>,
    pub category: Option<bool>,
    pub series: Option<bool>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub percent: Option<bool>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub bubble_size: Option<bool>,
    pub deleted: Option<bool>,
    pub position: Option<String>,
    pub separator: Option<String>,
    pub font: ChartTextFont,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub fill: Option<Box<ChartFill>>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub border: Option<Box<RunOutline>>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub number_format: Option<ChartNumberFormat>,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct ChartNumberFormat {
    pub code: String,
    pub source_linked: bool,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct ChartLineStyle {
    pub symbol: String,
    pub size: u8,
    pub color: Option<String>,
    #[serde(default)]
    pub marker_fill: Option<Box<ChartFill>>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub marker_outline: Option<RunOutline>,
    pub smooth: bool,
    #[serde(
        default,
        skip_serializing_if = "Option::is_none",
        deserialize_with = "present_line_width"
    )]
    pub width: Option<Option<u32>>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub dash: Option<ChartLineDash>,
}

#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ChartPointMarker {
    pub symbol: Option<String>,
    pub size: Option<u8>,
    pub fill: Option<ChartFill>,
    pub outline: Option<RunOutline>,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(untagged)]
pub enum ChartLineDash {
    Preset(LineDash),
    Custom(Vec<[f64; 2]>),
}

fn present_line_width<'de, D: serde::Deserializer<'de>>(
    de: D,
) -> Result<Option<Option<u32>>, D::Error> {
    Option::<u32>::deserialize(de).map(Some)
}

impl Chart {
    pub(crate) fn refresh_series_structure_capability(&mut self) {
        let count = self.data.series.len();
        let ids: BTreeSet<_> = self.series_ids.iter().filter_map(|id| *id).collect();
        self.can_edit_series_structure = self.can_edit_data
            && !matches!(self.kind, ChartKind::Pie | ChartKind::Stock)
            && !self.kind.is_chart_ex()
            && !self
                .style
                .combination
                .as_ref()
                .is_some_and(|combo| combo.stock_prices)
            && self.series_ids.len() == count
            && ids.len() == count;
    }

    pub(crate) fn series_structure(&self) -> ChartSeriesStructure {
        ChartSeriesStructure {
            ids: self.series_ids.clone(),
            formats: self.source_formats.clone(),
            bubble_formats: self.bubble_source_formats.clone(),
            added: self.added_series.clone(),
        }
    }

    pub(crate) fn remove_series(&mut self, index: usize) -> Result<()> {
        let count = self.data.series.len();
        ensure!(index < count, "图表系列编号越界");
        ensure!(count > 1, "图表至少保留一个系列");
        self.refresh_series_structure_capability();
        ensure!(
            self.can_edit_series_structure,
            "此图表类型或数据来源暂不支持删除系列"
        );
        if let Some(combo) = &mut self.style.combination {
            combo.remove_series(index, count, &mut self.style.data_labels)?;
        }
        self.data.series.remove(index);
        if let Some(id) = self.series_ids.remove(index) {
            self.added_series.remove(&id);
        }
        if let Some(radial) = &mut self.style.radial {
            radial.slice_colors.remove(index);
            if index < radial.point_fills.len() {
                radial.point_fills.remove(index);
                radial.trim_point_fills();
            }
            if index < radial.outlines.len() {
                radial.outlines.remove(index);
                radial.trim_outlines();
            }
            if index < radial.explosions.len() {
                radial.explosions.remove(index);
                while radial.explosions.last() == Some(&ChartExplosion::default()) {
                    radial.explosions.pop();
                }
            }
        } else {
            self.style.colors.remove(index);
        }
        if !self.style.line_styles.is_empty() {
            self.style.line_styles.remove(index);
        }
        if !self.style.radar_colors.is_empty() {
            self.style.radar_colors.remove(index);
        }
        let remap = |slot: usize| match slot.cmp(&index) {
            std::cmp::Ordering::Less => Some(slot),
            std::cmp::Ordering::Equal => None,
            std::cmp::Ordering::Greater => Some(slot - 1),
        };
        if let Some(values) = &mut self.data.x_values {
            values.remove(index);
        }
        if let Some(sizes) = &mut self.data.bubble_sizes {
            sizes.remove(index);
        }
        if let Some(scatter) = &mut self.style.scatter {
            scatter.connect.remove(index);
            scatter.x_groups.remove(index);
            let mut groups = BTreeMap::new();
            for (position, owner) in scatter.x_groups.iter_mut().enumerate() {
                *owner = *groups.entry(*owner).or_insert(position);
            }
        }
        if let Some(view) = &mut self.style.bar_3d
            && index < view.series_shapes.len()
        {
            view.series_shapes.remove(index);
            view.trim_series_shapes();
        }
        if let Some(bubble) = &mut self.style.bubble {
            if index < bubble.series_styles.len() {
                bubble.series_styles.remove(index);
            }
            bubble.point_styles = std::mem::take(&mut bubble.point_styles)
                .into_iter()
                .filter_map(|(key, value)| {
                    let (series, point) = key.split_once('.')?;
                    let slot = remap(series.parse::<usize>().ok()?.checked_sub(1)?)?;
                    Some((format!("{}.{point}", slot + 1), value))
                })
                .collect();
        }
        if self.style.radial.is_none() {
            self.style.hidden_legend_entries = self
                .style
                .hidden_legend_entries
                .iter()
                .copied()
                .filter_map(remap)
                .collect();
        }
        if self.style.combination.is_none() {
            retain_indexed_series(&mut self.style.data_labels.series, remap);
        }
        retain_indexed_series(&mut self.source_formats, remap);
        retain_indexed_series(&mut self.bubble_source_formats, remap);
        retain_indexed_series(&mut self.style.series_fills, remap);
        retain_indexed_series(&mut self.style.series_shadows, remap);
        retain_indexed_series(&mut self.style.series_marker_shadows, remap);
        retain_indexed_series(&mut self.style.series_point_shadows, remap);
        retain_indexed_series(&mut self.style.radar_stroke_paints, remap);
        retain_indexed_series(&mut self.style.bar_point_fills, remap);
        retain_indexed_series(&mut self.style.point_markers, remap);
        retain_indexed_series(&mut self.style.error_bars, remap);
        retain_indexed_series(&mut self.style.x_error_bars, remap);
        retain_indexed_series(&mut self.style.trendlines, remap);
        retain_indexed_series(&mut self.style.bar_point_inverted, remap);
        retain_indexed_series(&mut self.style.bar_negative_colors, remap);
        self.style.bar_inverted = self
            .style
            .bar_inverted
            .iter()
            .copied()
            .filter_map(remap)
            .collect();
        self.style.bar_borders = std::mem::take(&mut self.style.bar_borders)
            .into_iter()
            .filter_map(|(key, value)| {
                let (series, suffix) = key.split_once('.').unwrap_or((&key, ""));
                let series = remap(series.parse::<usize>().ok()?.checked_sub(1)?)? + 1;
                let key = if suffix.is_empty() {
                    series.to_string()
                } else {
                    format!("{series}.{suffix}")
                };
                Some((key, value))
            })
            .collect();
        Ok(())
    }

    pub fn same_content(&self, other: &Self) -> bool {
        let mut expected_style = self.style.clone();
        expected_style.plot_visible_only = expected_style
            .plot_visible_only
            .or(other.style.plot_visible_only);
        expected_style.inherit_line_strokes(&other.style);
        if expected_style
            .waterfall
            .as_ref()
            .is_some_and(|model| model.encoding == ChartWaterfallEncoding::Stacked)
        {
            expected_style.waterfall.clone_from(&other.style.waterfall);
        }
        if let Some(font) = expected_style.title_scoped_fonts.get("1.1") {
            let title = &mut expected_style.title_font;
            title.size = font.size.or(title.size);
            title.color = font.color.clone().or_else(|| title.color.take());
            title.face = font.face.clone().or_else(|| title.face.take());
            title.bold = font.bold.or(title.bold);
        }
        expected_style.title_scoped_fonts.clear();
        if let Some(first) = expected_style.title_scoped_effects.get("1.1") {
            if let Some(glow) = &first.glow {
                glow.apply(&mut expected_style.title_effects.glow);
            }
            if let Some(shadow) = &first.shadow {
                shadow.apply(&mut expected_style.title_effects.shadow);
            }
        }
        expected_style.title_scoped_effects.clear();
        self.kind == other.kind
            && self.data == other.data
            && (self.series_ids.is_empty()
                || other.series_ids.is_empty()
                || self.series_ids == other.series_ids)
            && expected_style == other.style
            && self.placeholder == other.placeholder
    }

    pub(crate) fn initialize_line_styles(&mut self) {
        if (self.kind.uses_series_stroke()
            || self.kind.radar_style().is_some()
            || self.style.combination.is_some())
            && self.style.line_styles.is_empty()
        {
            let volume = self
                .style
                .combination
                .as_ref()
                .filter(|combo| combo.stock_prices)
                .map_or(0, |combo| combo.column_count);
            let stock = self.kind == ChartKind::Stock || volume > 0;
            let price_count = self.data.series.len() - volume;
            self.style.line_styles = self
                .style
                .colors
                .iter()
                .enumerate()
                .map(|(index, color)| {
                    if self
                        .style
                        .combination
                        .as_ref()
                        .is_some_and(|combo| combo.column_index(index).is_some())
                    {
                        return ChartLineStyle {
                            symbol: "none".into(),
                            size: 7,
                            color: None,
                            marker_fill: None,
                            marker_outline: None,
                            smooth: false,
                            width: Some(None),
                            dash: Some(ChartLineDash::Preset(LineDash::Solid)),
                        };
                    }
                    ChartLineStyle {
                        symbol: if stock && price_count == 3 && index == volume + 2 {
                            "dash"
                        } else if stock
                            || matches!(self.kind, ChartKind::Radar | ChartKind::RadarFilled)
                        {
                            "none"
                        } else {
                            "circle"
                        }
                        .into(),
                        size: 5,
                        color: Some(color.clone()),
                        marker_fill: None,
                        marker_outline: None,
                        smooth: false,
                        width: Some(Some(19050)),
                        dash: Some(ChartLineDash::Preset(LineDash::Solid)),
                    }
                })
                .collect();
        }
    }
}

impl ChartStyle {
    pub(crate) fn secondary_axis(&self) -> Option<&ChartSecondaryAxis> {
        self.combination.as_ref()?.secondary_axis.as_ref()
    }

    pub(crate) fn is_bar_series(&self, kind: ChartKind, index: usize) -> bool {
        kind.is_bar()
            && self
                .combination
                .as_ref()
                .is_none_or(|combo| combo.column_index(index).is_some())
    }
    pub(crate) fn supports_series_fill(&self, kind: ChartKind, index: usize) -> bool {
        kind.is_area()
            || kind.is_hierarchical()
            || kind.is_statistical()
            || kind == ChartKind::BoxWhisker
            || self.line_3d.is_some()
            || matches!(kind, ChartKind::RadarFilled | ChartKind::Funnel)
            || self.is_bar_series(kind, index)
    }

    pub(crate) fn inherit_line_strokes(&mut self, source: &Self) {
        for (line, original) in self.line_styles.iter_mut().zip(&source.line_styles) {
            if line.width.is_none() {
                line.width = original.width;
            }
            if line.dash.is_none() {
                line.dash.clone_from(&original.dash);
            }
        }
    }
}

fn retain_indexed_series<T>(
    values: &mut BTreeMap<usize, T>,
    remap: impl Fn(usize) -> Option<usize>,
) {
    *values = std::mem::take(values)
        .into_iter()
        .filter_map(|(slot, value)| remap(slot).map(|next| (next, value)))
        .collect();
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub(crate) struct InsertedChart {
    pub name: Option<String>,
    pub model: Chart,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
pub struct StraightFrame {
    pub bounds: [i64; 4],
    pub rotation: i32,
    pub flips: [bool; 2],
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
pub struct Connection {
    pub target: u32,
    pub site: u32,
}
pub type Connections = [Option<Connection>; 2];

fn connections_empty(connections: &Connections) -> bool {
    connections.iter().all(Option::is_none)
}

pub(crate) fn object_number(id: &str) -> Option<u32> {
    id.rsplit_once('#')?.1.parse().ok()
}
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum GeometryKind {
    Rect,
    Custom,
    Ellipse,
    Triangle,
    Diamond,
    Plus,
    Corner,
    Donut,
    Frame,
    #[serde(rename = "halfFrame", alias = "halfframe")]
    HalfFrame,
    Pie,
    Chord,
    Arc,
    #[serde(rename = "blockArc", alias = "blockarc")]
    BlockArc,
    #[serde(rename = "pieWedge", alias = "piewedge")]
    PieWedge,
    #[serde(rename = "mathPlus", alias = "mathplus")]
    MathPlus,
    #[serde(rename = "mathMinus", alias = "mathminus")]
    MathMinus,
    #[serde(rename = "mathMultiply", alias = "mathmultiply")]
    MathMultiply,
    #[serde(rename = "mathDivide", alias = "mathdivide")]
    MathDivide,
    #[serde(rename = "mathEqual", alias = "mathequal")]
    MathEqual,
    #[serde(rename = "mathNotEqual", alias = "mathnotequal")]
    MathNotEqual,
    Heart,
    #[serde(rename = "lightningBolt", alias = "lightningbolt")]
    LightningBolt,
    Moon,
    Plaque,
    Teardrop,
    Gear6,
    Gear9,
    Sun,
    #[serde(rename = "noSmoking", alias = "nosmoking")]
    NoSmoking,
    #[serde(rename = "irregularSeal1", alias = "irregularseal1")]
    IrregularSeal1,
    #[serde(rename = "irregularSeal2", alias = "irregularseal2")]
    IrregularSeal2,
    #[serde(rename = "diagStripe", alias = "diagstripe")]
    DiagStripe,
    #[serde(rename = "accentBorderCallout1", alias = "accentbordercallout1")]
    AccentBorderCallout1,
    #[serde(rename = "accentBorderCallout2", alias = "accentbordercallout2")]
    AccentBorderCallout2,
    #[serde(rename = "accentBorderCallout3", alias = "accentbordercallout3")]
    AccentBorderCallout3,
    #[serde(rename = "accentCallout1", alias = "accentcallout1")]
    AccentCallout1,
    #[serde(rename = "accentCallout2", alias = "accentcallout2")]
    AccentCallout2,
    #[serde(rename = "accentCallout3", alias = "accentcallout3")]
    AccentCallout3,
    #[serde(
        rename = "actionButtonBackPrevious",
        alias = "actionbuttonbackprevious"
    )]
    ActionButtonBackPrevious,
    #[serde(rename = "actionButtonBeginning", alias = "actionbuttonbeginning")]
    ActionButtonBeginning,
    #[serde(rename = "actionButtonBlank", alias = "actionbuttonblank")]
    ActionButtonBlank,
    #[serde(rename = "actionButtonDocument", alias = "actionbuttondocument")]
    ActionButtonDocument,
    #[serde(rename = "actionButtonEnd", alias = "actionbuttonend")]
    ActionButtonEnd,
    #[serde(rename = "actionButtonForwardNext", alias = "actionbuttonforwardnext")]
    ActionButtonForwardNext,
    #[serde(rename = "actionButtonHelp", alias = "actionbuttonhelp")]
    ActionButtonHelp,
    #[serde(rename = "actionButtonHome", alias = "actionbuttonhome")]
    ActionButtonHome,
    #[serde(rename = "actionButtonInformation", alias = "actionbuttoninformation")]
    ActionButtonInformation,
    #[serde(rename = "actionButtonMovie", alias = "actionbuttonmovie")]
    ActionButtonMovie,
    #[serde(rename = "actionButtonReturn", alias = "actionbuttonreturn")]
    ActionButtonReturn,
    #[serde(rename = "actionButtonSound", alias = "actionbuttonsound")]
    ActionButtonSound,
    Bevel,
    #[serde(rename = "borderCallout1", alias = "bordercallout1")]
    BorderCallout1,
    #[serde(rename = "borderCallout2", alias = "bordercallout2")]
    BorderCallout2,
    #[serde(rename = "borderCallout3", alias = "bordercallout3")]
    BorderCallout3,
    #[serde(rename = "bracePair", alias = "bracepair")]
    BracePair,
    #[serde(rename = "bracketPair", alias = "bracketpair")]
    BracketPair,
    Callout1,
    Callout2,
    Callout3,
    Can,
    #[serde(rename = "chartPlus", alias = "chartplus")]
    ChartPlus,
    #[serde(rename = "chartStar", alias = "chartstar")]
    ChartStar,
    #[serde(rename = "chartX", alias = "chartx")]
    ChartX,
    Cloud,
    #[serde(rename = "cloudCallout", alias = "cloudcallout")]
    CloudCallout,
    #[serde(rename = "cornerTabs", alias = "cornertabs")]
    CornerTabs,
    Cube,
    #[serde(rename = "doubleWave", alias = "doublewave")]
    DoubleWave,
    #[serde(rename = "ellipseRibbon", alias = "ellipseribbon")]
    EllipseRibbon,
    #[serde(rename = "ellipseRibbon2", alias = "ellipseribbon2")]
    EllipseRibbon2,
    #[serde(rename = "foldedCorner", alias = "foldedcorner")]
    FoldedCorner,
    Funnel,
    #[serde(rename = "horizontalScroll", alias = "horizontalscroll")]
    HorizontalScroll,
    #[serde(rename = "leftBrace", alias = "leftbrace")]
    LeftBrace,
    #[serde(rename = "leftBracket", alias = "leftbracket")]
    LeftBracket,
    #[serde(rename = "lineInv", alias = "lineinv")]
    LineInv,
    #[serde(rename = "plaqueTabs", alias = "plaquetabs")]
    PlaqueTabs,
    Ribbon,
    Ribbon2,
    #[serde(rename = "rightBrace", alias = "rightbrace")]
    RightBrace,
    #[serde(rename = "rightBracket", alias = "rightbracket")]
    RightBracket,
    #[serde(rename = "smileyFace", alias = "smileyface")]
    SmileyFace,
    #[serde(rename = "squareTabs", alias = "squaretabs")]
    SquareTabs,
    #[serde(rename = "verticalScroll", alias = "verticalscroll")]
    VerticalScroll,
    Wave,
    #[serde(rename = "roundRect", alias = "roundrect")]
    RoundRect,
    #[serde(rename = "round1Rect", alias = "round1rect")]
    Round1Rect,
    #[serde(rename = "round2DiagRect", alias = "round2diagrect")]
    Round2DiagRect,
    #[serde(rename = "round2SameRect", alias = "round2samerect")]
    Round2SameRect,
    #[serde(rename = "snip1Rect", alias = "snip1rect")]
    Snip1Rect,
    #[serde(rename = "snip2DiagRect", alias = "snip2diagrect")]
    Snip2DiagRect,
    #[serde(rename = "snip2SameRect", alias = "snip2samerect")]
    Snip2SameRect,
    #[serde(rename = "snipRoundRect", alias = "sniproundrect")]
    SnipRoundRect,
    #[serde(rename = "star4")]
    Star4,
    #[serde(rename = "star5")]
    Star5,
    #[serde(rename = "star6")]
    Star6,
    #[serde(rename = "star7")]
    Star7,
    #[serde(rename = "star8")]
    Star8,
    #[serde(rename = "star10")]
    Star10,
    #[serde(rename = "star12")]
    Star12,
    #[serde(rename = "star16")]
    Star16,
    #[serde(rename = "star24")]
    Star24,
    #[serde(rename = "star32")]
    Star32,
    #[serde(rename = "pentagon")]
    Pentagon,
    #[serde(rename = "hexagon")]
    Hexagon,
    #[serde(rename = "heptagon")]
    Heptagon,
    #[serde(rename = "octagon")]
    Octagon,
    #[serde(rename = "decagon")]
    Decagon,
    #[serde(rename = "dodecagon")]
    Dodecagon,
    #[serde(rename = "nonIsoscelesTrapezoid", alias = "nonisoscelestrapezoid")]
    NonIsoscelesTrapezoid,
    #[serde(rename = "rtTriangle", alias = "rttriangle")]
    RtTriangle,
    Parallelogram,
    Trapezoid,
    #[serde(rename = "rightArrow", alias = "rightarrow", alias = "arrow")]
    RightArrow,
    #[serde(rename = "leftArrow", alias = "leftarrow")]
    LeftArrow,
    #[serde(rename = "upArrow", alias = "uparrow")]
    UpArrow,
    #[serde(rename = "downArrow", alias = "downarrow")]
    DownArrow,
    #[serde(rename = "leftRightArrow", alias = "leftrightarrow")]
    LeftRightArrow,
    #[serde(rename = "upDownArrow", alias = "updownarrow")]
    UpDownArrow,
    Chevron,
    #[serde(rename = "homePlate", alias = "homeplate")]
    HomePlate,
    #[serde(rename = "notchedRightArrow", alias = "notchedrightarrow")]
    NotchedRightArrow,
    #[serde(rename = "quadArrow", alias = "quadarrow")]
    QuadArrow,
    #[serde(rename = "leftRightUpArrow", alias = "leftrightuparrow")]
    LeftRightUpArrow,
    #[serde(rename = "leftUpArrow", alias = "leftuparrow")]
    LeftUpArrow,
    #[serde(rename = "bentUpArrow", alias = "bentuparrow")]
    BentUpArrow,
    #[serde(rename = "bentArrow", alias = "bentarrow")]
    BentArrow,
    #[serde(rename = "uturnArrow", alias = "uturnarrow")]
    UturnArrow,
    #[serde(rename = "curvedRightArrow", alias = "curvedrightarrow")]
    CurvedRightArrow,
    #[serde(rename = "curvedLeftArrow", alias = "curvedleftarrow")]
    CurvedLeftArrow,
    #[serde(rename = "curvedUpArrow", alias = "curveduparrow")]
    CurvedUpArrow,
    #[serde(rename = "curvedDownArrow", alias = "curveddownarrow")]
    CurvedDownArrow,
    #[serde(rename = "swooshArrow", alias = "swoosharrow")]
    SwooshArrow,
    #[serde(rename = "leftRightRibbon", alias = "leftrightribbon")]
    LeftRightRibbon,
    #[serde(rename = "circularArrow", alias = "circulararrow")]
    CircularArrow,
    #[serde(rename = "leftCircularArrow", alias = "leftcirculararrow")]
    LeftCircularArrow,
    #[serde(rename = "leftRightCircularArrow", alias = "leftrightcirculararrow")]
    LeftRightCircularArrow,
    #[serde(rename = "stripedRightArrow", alias = "stripedrightarrow")]
    StripedRightArrow,
    #[serde(rename = "rightArrowCallout", alias = "rightarrowcallout")]
    RightArrowCallout,
    #[serde(rename = "leftArrowCallout", alias = "leftarrowcallout")]
    LeftArrowCallout,
    #[serde(rename = "upArrowCallout", alias = "uparrowcallout")]
    UpArrowCallout,
    #[serde(rename = "downArrowCallout", alias = "downarrowcallout")]
    DownArrowCallout,
    #[serde(rename = "leftRightArrowCallout", alias = "leftrightarrowcallout")]
    LeftRightArrowCallout,
    #[serde(rename = "upDownArrowCallout", alias = "updownarrowcallout")]
    UpDownArrowCallout,
    #[serde(rename = "quadArrowCallout", alias = "quadarrowcallout")]
    QuadArrowCallout,
    #[serde(rename = "wedgeRectCallout", alias = "wedgerectcallout")]
    WedgeRectCallout,
    #[serde(rename = "wedgeRoundRectCallout", alias = "wedgeroundrectcallout")]
    WedgeRoundRectCallout,
    #[serde(rename = "wedgeEllipseCallout", alias = "wedgeellipsecallout")]
    WedgeEllipseCallout,
    #[serde(rename = "flowChartProcess", alias = "flowchartprocess")]
    FlowChartProcess,
    #[serde(rename = "flowChartDecision", alias = "flowchartdecision")]
    FlowChartDecision,
    #[serde(rename = "flowChartInputOutput", alias = "flowchartinputoutput")]
    FlowChartInputOutput,
    #[serde(rename = "flowChartManualInput", alias = "flowchartmanualinput")]
    FlowChartManualInput,
    #[serde(
        rename = "flowChartManualOperation",
        alias = "flowchartmanualoperation"
    )]
    FlowChartManualOperation,
    #[serde(rename = "flowChartPreparation", alias = "flowchartpreparation")]
    FlowChartPreparation,
    #[serde(rename = "flowChartExtract", alias = "flowchartextract")]
    FlowChartExtract,
    #[serde(rename = "flowChartMerge", alias = "flowchartmerge")]
    FlowChartMerge,
    #[serde(
        rename = "flowChartOffpageConnector",
        alias = "flowchartoffpageconnector"
    )]
    FlowChartOffpageConnector,
    #[serde(rename = "flowChartPunchedCard", alias = "flowchartpunchedcard")]
    FlowChartPunchedCard,
    #[serde(rename = "flowChartCollate", alias = "flowchartcollate")]
    FlowChartCollate,
    #[serde(rename = "flowChartSort", alias = "flowchartsort")]
    FlowChartSort,
    #[serde(
        rename = "flowChartInternalStorage",
        alias = "flowchartinternalstorage"
    )]
    FlowChartInternalStorage,
    #[serde(
        rename = "flowChartPredefinedProcess",
        alias = "flowchartpredefinedprocess"
    )]
    FlowChartPredefinedProcess,
    #[serde(rename = "flowChartConnector", alias = "flowchartconnector")]
    FlowChartConnector,
    #[serde(rename = "flowChartTerminator", alias = "flowchartterminator")]
    FlowChartTerminator,
    #[serde(
        rename = "flowChartAlternateProcess",
        alias = "flowchartalternateprocess"
    )]
    FlowChartAlternateProcess,
    #[serde(rename = "flowChartDelay", alias = "flowchartdelay")]
    FlowChartDelay,
    #[serde(rename = "flowChartDisplay", alias = "flowchartdisplay")]
    FlowChartDisplay,
    #[serde(rename = "flowChartDocument", alias = "flowchartdocument")]
    FlowChartDocument,
    #[serde(rename = "flowChartMultidocument", alias = "flowchartmultidocument")]
    FlowChartMultidocument,
    #[serde(rename = "flowChartMagneticDisk", alias = "flowchartmagneticdisk")]
    FlowChartMagneticDisk,
    #[serde(rename = "flowChartMagneticDrum", alias = "flowchartmagneticdrum")]
    FlowChartMagneticDrum,
    #[serde(rename = "flowChartMagneticTape", alias = "flowchartmagnetictape")]
    FlowChartMagneticTape,
    #[serde(rename = "flowChartOfflineStorage", alias = "flowchartofflinestorage")]
    FlowChartOfflineStorage,
    #[serde(rename = "flowChartOnlineStorage", alias = "flowchartonlinestorage")]
    FlowChartOnlineStorage,
    #[serde(rename = "flowChartOr", alias = "flowchartor")]
    FlowChartOr,
    #[serde(rename = "flowChartPunchedTape", alias = "flowchartpunchedtape")]
    FlowChartPunchedTape,
    #[serde(
        rename = "flowChartSummingJunction",
        alias = "flowchartsummingjunction"
    )]
    FlowChartSummingJunction,
    Line,
    Elbow2,
    Elbow3,
    Elbow4,
    Elbow5,
    Curve2,
    Curve3,
    Curve4,
    Curve5,
}
impl GeometryKind {
    const CALLOUT_BOXES: [Self; 3] = [
        Self::WedgeRectCallout,
        Self::WedgeRoundRectCallout,
        Self::WedgeEllipseCallout,
    ];
    const POLYGONS: [Self; 7] = [
        Self::Pentagon,
        Self::Hexagon,
        Self::Heptagon,
        Self::Octagon,
        Self::Decagon,
        Self::Dodecagon,
        Self::NonIsoscelesTrapezoid,
    ];
    const STARS: [Self; 10] = [
        Self::Star4,
        Self::Star5,
        Self::Star6,
        Self::Star7,
        Self::Star8,
        Self::Star10,
        Self::Star12,
        Self::Star16,
        Self::Star24,
        Self::Star32,
    ];

    fn star_count(self) -> Option<usize> {
        Some(match self {
            Self::Star4 => 4,
            Self::Star5 => 5,
            Self::Star6 => 6,
            Self::Star7 => 7,
            Self::Star8 => 8,
            Self::Star10 => 10,
            Self::Star12 => 12,
            Self::Star16 => 16,
            Self::Star24 => 24,
            Self::Star32 => 32,
            _ => return None,
        })
    }

    pub(crate) fn preset_scale(self) -> Option<[f64; 2]> {
        Some(match self {
            Self::Star5 | Self::Pentagon => [1.05146, 1.10557],
            Self::Star6 => [1.15470, 1.],
            Self::Star7 | Self::Heptagon => [1.02572, 1.05210],
            Self::Star10 => [1.05146, 1.],
            Self::Hexagon => [1., 1.15470],
            Self::Decagon => [1., 1.05146],
            _ if self.star_count().is_some() => [1., 1.],
            _ => return None,
        })
    }
    pub(crate) fn preset_scale_axis(self, name: Option<&str>) -> Option<usize> {
        match (self, name) {
            (
                Self::Star5
                | Self::Star6
                | Self::Star7
                | Self::Star10
                | Self::Pentagon
                | Self::Heptagon,
                Some("hf"),
            ) => Some(0),
            (
                Self::Star5
                | Self::Star7
                | Self::Pentagon
                | Self::Hexagon
                | Self::Heptagon
                | Self::Decagon,
                Some("vf"),
            ) => Some(1),
            _ => None,
        }
    }

    const CORNER_RECTANGLES: [Self; 7] = [
        Self::Round1Rect,
        Self::Round2DiagRect,
        Self::Round2SameRect,
        Self::Snip1Rect,
        Self::Snip2DiagRect,
        Self::Snip2SameRect,
        Self::SnipRoundRect,
    ];

    const FLOWCHART_SHAPES: [Self; 29] = [
        Self::FlowChartProcess,
        Self::FlowChartDecision,
        Self::FlowChartInputOutput,
        Self::FlowChartManualInput,
        Self::FlowChartManualOperation,
        Self::FlowChartPreparation,
        Self::FlowChartExtract,
        Self::FlowChartMerge,
        Self::FlowChartOffpageConnector,
        Self::FlowChartPunchedCard,
        Self::FlowChartCollate,
        Self::FlowChartSort,
        Self::FlowChartInternalStorage,
        Self::FlowChartPredefinedProcess,
        Self::FlowChartConnector,
        Self::FlowChartTerminator,
        Self::FlowChartAlternateProcess,
        Self::FlowChartDelay,
        Self::FlowChartDisplay,
        Self::FlowChartDocument,
        Self::FlowChartMultidocument,
        Self::FlowChartMagneticDisk,
        Self::FlowChartMagneticDrum,
        Self::FlowChartMagneticTape,
        Self::FlowChartOfflineStorage,
        Self::FlowChartOnlineStorage,
        Self::FlowChartOr,
        Self::FlowChartPunchedTape,
        Self::FlowChartSummingJunction,
    ];

    pub const BLOCK_ARROWS: [Self; 32] = [
        Self::RightArrow,
        Self::LeftArrow,
        Self::UpArrow,
        Self::DownArrow,
        Self::LeftRightArrow,
        Self::UpDownArrow,
        Self::Chevron,
        Self::HomePlate,
        Self::NotchedRightArrow,
        Self::QuadArrow,
        Self::LeftRightUpArrow,
        Self::LeftUpArrow,
        Self::BentUpArrow,
        Self::BentArrow,
        Self::UturnArrow,
        Self::CurvedRightArrow,
        Self::CurvedLeftArrow,
        Self::CurvedUpArrow,
        Self::CurvedDownArrow,
        Self::SwooshArrow,
        Self::LeftRightRibbon,
        Self::CircularArrow,
        Self::LeftCircularArrow,
        Self::LeftRightCircularArrow,
        Self::StripedRightArrow,
        Self::RightArrowCallout,
        Self::LeftArrowCallout,
        Self::UpArrowCallout,
        Self::DownArrowCallout,
        Self::LeftRightArrowCallout,
        Self::UpDownArrowCallout,
        Self::QuadArrowCallout,
    ];
    pub const ROUTED_CONNECTORS: [Self; 8] = [
        Self::Elbow2,
        Self::Elbow3,
        Self::Elbow4,
        Self::Elbow5,
        Self::Curve2,
        Self::Curve3,
        Self::Curve4,
        Self::Curve5,
    ];
    pub fn route_points(self) -> Option<usize> {
        match self {
            Self::Elbow2 | Self::Curve2 => Some(0),
            Self::Elbow3 | Self::Curve3 => Some(1),
            Self::Elbow4 | Self::Curve4 => Some(2),
            Self::Elbow5 | Self::Curve5 => Some(3),
            _ => None,
        }
    }
    pub fn is_connector(self) -> bool {
        self == Self::Line || self.route_points().is_some()
    }
    pub(crate) fn connector_preset(name: &str) -> Option<Self> {
        match name {
            "straight" | "line" | "straightConnector1" => Some(Self::Line),
            "elbow2" => Some(Self::Elbow2),
            "elbow" | "elbow3" => Some(Self::Elbow3),
            "elbow4" => Some(Self::Elbow4),
            "elbow5" => Some(Self::Elbow5),
            "curve2" => Some(Self::Curve2),
            "curve" | "curve3" => Some(Self::Curve3),
            "curve4" => Some(Self::Curve4),
            "curve5" => Some(Self::Curve5),
            _ => Self::ROUTED_CONNECTORS
                .into_iter()
                .find(|kind| kind.preset() == name),
        }
    }
    pub(crate) fn native_connector_preset(self) -> &'static str {
        if self == Self::Line {
            "straightConnector1"
        } else {
            self.preset()
        }
    }
    pub fn is_block_arrow(self) -> bool {
        Self::BLOCK_ARROWS.contains(&self)
    }
    fn is_curved_arrow(self) -> bool {
        matches!(
            self,
            Self::CurvedRightArrow
                | Self::CurvedLeftArrow
                | Self::CurvedUpArrow
                | Self::CurvedDownArrow
        )
    }
    fn is_circular_arrow(self) -> bool {
        matches!(
            self,
            Self::CircularArrow | Self::LeftCircularArrow | Self::LeftRightCircularArrow
        )
    }
    fn is_arrow_callout(self) -> bool {
        matches!(
            self,
            Self::RightArrowCallout
                | Self::LeftArrowCallout
                | Self::UpArrowCallout
                | Self::DownArrowCallout
                | Self::LeftRightArrowCallout
                | Self::UpDownArrowCallout
                | Self::QuadArrowCallout
        )
    }
    const MATH_SYMBOLS: [Self; 6] = [
        Self::MathPlus,
        Self::MathMinus,
        Self::MathMultiply,
        Self::MathDivide,
        Self::MathEqual,
        Self::MathNotEqual,
    ];

    const DEFINED_SHAPES: [Self; 65] = [
        Self::AccentBorderCallout1,
        Self::AccentBorderCallout2,
        Self::AccentBorderCallout3,
        Self::AccentCallout1,
        Self::AccentCallout2,
        Self::AccentCallout3,
        Self::ActionButtonBackPrevious,
        Self::ActionButtonBeginning,
        Self::ActionButtonBlank,
        Self::ActionButtonDocument,
        Self::ActionButtonEnd,
        Self::ActionButtonForwardNext,
        Self::ActionButtonHelp,
        Self::ActionButtonHome,
        Self::ActionButtonInformation,
        Self::ActionButtonMovie,
        Self::ActionButtonReturn,
        Self::ActionButtonSound,
        Self::Bevel,
        Self::BorderCallout1,
        Self::BorderCallout2,
        Self::BorderCallout3,
        Self::BracePair,
        Self::BracketPair,
        Self::Callout1,
        Self::Callout2,
        Self::Callout3,
        Self::Can,
        Self::ChartPlus,
        Self::ChartStar,
        Self::ChartX,
        Self::Cloud,
        Self::CloudCallout,
        Self::CornerTabs,
        Self::Cube,
        Self::DoubleWave,
        Self::EllipseRibbon,
        Self::EllipseRibbon2,
        Self::FoldedCorner,
        Self::Funnel,
        Self::HorizontalScroll,
        Self::LeftBrace,
        Self::LeftBracket,
        Self::LineInv,
        Self::PlaqueTabs,
        Self::Ribbon,
        Self::Ribbon2,
        Self::RightBrace,
        Self::RightBracket,
        Self::SmileyFace,
        Self::SquareTabs,
        Self::VerticalScroll,
        Self::Wave,
        Self::Heart,
        Self::LightningBolt,
        Self::Moon,
        Self::Plaque,
        Self::Teardrop,
        Self::Gear6,
        Self::Gear9,
        Self::Sun,
        Self::NoSmoking,
        Self::IrregularSeal1,
        Self::IrregularSeal2,
        Self::DiagStripe,
    ];

    fn definition(self) -> Option<&'static crate::preset_shapes::Preset> {
        crate::preset_shapes::PRESETS.get(self.preset())
    }

    pub fn has_text_region(self) -> bool {
        self.is_block_arrow()
            || self
                .definition()
                .is_some_and(|definition| definition.text.is_some())
            || Self::MATH_SYMBOLS.contains(&self)
            || Self::CALLOUT_BOXES.contains(&self)
            || self.star_count().is_some()
            || Self::POLYGONS.contains(&self)
            || Self::CORNER_RECTANGLES.contains(&self)
            || Self::FLOWCHART_SHAPES.contains(&self)
            || matches!(
                self,
                Self::Rect
                    | Self::Ellipse
                    | Self::Triangle
                    | Self::Diamond
                    | Self::Plus
                    | Self::Corner
                    | Self::Donut
                    | Self::Frame
                    | Self::HalfFrame
                    | Self::Pie
                    | Self::Chord
                    | Self::Arc
                    | Self::BlockArc
                    | Self::PieWedge
                    | Self::RoundRect
                    | Self::RtTriangle
                    | Self::Parallelogram
                    | Self::Trapezoid
            )
    }
    pub fn closed_preset(preset: &str) -> Option<Self> {
        Self::closed_presets().find(|kind| kind.preset() == preset)
    }

    pub(crate) fn closed_presets() -> impl Iterator<Item = Self> {
        [
            Self::Rect,
            Self::Ellipse,
            Self::Triangle,
            Self::Diamond,
            Self::Plus,
            Self::Corner,
            Self::Donut,
            Self::Frame,
            Self::HalfFrame,
            Self::Pie,
            Self::Chord,
            Self::Arc,
            Self::BlockArc,
            Self::PieWedge,
            Self::RoundRect,
            Self::RtTriangle,
            Self::Parallelogram,
            Self::Trapezoid,
        ]
        .into_iter()
        .chain(Self::MATH_SYMBOLS)
        .chain(Self::DEFINED_SHAPES)
        .chain(Self::BLOCK_ARROWS)
        .chain(Self::CALLOUT_BOXES)
        .chain(Self::CORNER_RECTANGLES)
        .chain(Self::STARS)
        .chain(Self::POLYGONS)
        .chain(Self::FLOWCHART_SHAPES)
    }
    fn single_guide(self) -> bool {
        self.star_count().is_some()
            || matches!(
                self,
                Self::Chevron
                    | Self::HomePlate
                    | Self::Triangle
                    | Self::Plus
                    | Self::Donut
                    | Self::Frame
                    | Self::RoundRect
                    | Self::Round1Rect
                    | Self::Snip1Rect
                    | Self::Hexagon
                    | Self::Octagon
                    | Self::Parallelogram
                    | Self::Trapezoid
            )
    }
    pub fn guide_name(self, index: usize) -> Option<&'static str> {
        if let Some(definition) = self.definition() {
            return definition
                .adjustments
                .get(index)
                .map(|adjustment| adjustment.0.as_str());
        }
        if self.single_guide() {
            return (index == 0).then_some(if self == Self::Frame { "adj1" } else { "adj" });
        }
        ["adj1", "adj2", "adj3", "adj4", "adj5"].get(index).copied()
    }
    pub fn guide_count(self) -> Option<usize> {
        if let Some(definition) = self.definition() {
            return (!definition.adjustments.is_empty()).then_some(definition.adjustments.len());
        }
        if Self::MATH_SYMBOLS.contains(&self) {
            Some(match self {
                Self::MathDivide | Self::MathNotEqual => 3,
                Self::MathEqual => 2,
                _ => 1,
            })
        } else if self.single_guide() {
            Some(1)
        } else if self == Self::UturnArrow || self.is_circular_arrow() {
            Some(5)
        } else if self.is_arrow_callout() || self == Self::BentArrow {
            Some(4)
        } else if self.is_curved_arrow()
            || matches!(
                self,
                Self::QuadArrow
                    | Self::LeftRightUpArrow
                    | Self::LeftUpArrow
                    | Self::BentUpArrow
                    | Self::LeftRightRibbon
                    | Self::WedgeRoundRectCallout
                    | Self::BlockArc
            )
        {
            Some(3)
        } else if self.is_block_arrow()
            || Self::CALLOUT_BOXES.contains(&self)
            || Self::CORNER_RECTANGLES.contains(&self)
            || self == Self::NonIsoscelesTrapezoid
            || matches!(
                self,
                Self::Corner | Self::HalfFrame | Self::Pie | Self::Chord | Self::Arc
            )
        {
            Some(2)
        } else {
            self.route_points()
        }
    }
    pub fn default_guides(self) -> Option<Vec<f64>> {
        if let Some(definition) = self.definition() {
            return (!definition.adjustments.is_empty()).then(|| {
                definition
                    .adjustments
                    .iter()
                    .map(|(_, value, ..)| value / 100000.)
                    .collect()
            });
        }
        if Self::CALLOUT_BOXES.contains(&self) {
            let mut guides = vec![-0.20833, 0.625];
            if self == Self::WedgeRoundRectCallout {
                guides.push(0.16667);
            }
            return Some(guides);
        }
        match self {
            Self::Donut => return Some(vec![0.25]),
            Self::Frame => return Some(vec![0.125]),
            Self::HalfFrame => return Some(vec![0.33333, 0.33333]),
            Self::Pie => return Some(vec![0., 162.]),
            Self::Chord => return Some(vec![27., 162.]),
            Self::Arc => return Some(vec![162., 0.]),
            Self::MathPlus | Self::MathMinus | Self::MathMultiply => return Some(vec![0.2352]),
            Self::MathDivide => return Some(vec![0.2352, 0.0588, 0.1176]),
            Self::MathEqual => return Some(vec![0.2352, 0.1176]),
            Self::MathNotEqual => return Some(vec![0.2352, 66., 0.1176]),
            Self::BlockArc => return Some(vec![108., 0., 0.25]),
            Self::Hexagon => return Some(vec![0.25]),
            Self::Octagon => return Some(vec![0.29289]),
            Self::NonIsoscelesTrapezoid => return Some(vec![0.25, 0.25]),
            _ => {}
        }
        if self.star_count().is_some() {
            let inner = match self {
                Self::Star4 => 0.125,
                Self::Star5 => 0.19098,
                Self::Star6 => 0.28868,
                Self::Star7 => 0.34601,
                Self::Star8 => 0.375,
                Self::Star10 => 0.42533,
                Self::Star12 => 0.375,
                Self::Star16 => 0.375,
                Self::Star24 => 0.375,
                Self::Star32 => 0.375,
                _ => unreachable!("已校验星形预设"),
            };
            return Some(vec![inner]);
        }
        if Self::CORNER_RECTANGLES.contains(&self) {
            return Some(match self {
                Self::Round1Rect | Self::Snip1Rect => vec![0.16667],
                Self::Snip2DiagRect => vec![0., 0.16667],
                Self::SnipRoundRect => vec![0.16667, 0.16667],
                _ => vec![0.16667, 0.],
            });
        }
        if self.is_circular_arrow() {
            return Some(match self {
                Self::LeftCircularArrow => vec![0.125, -11.42319, 11.42319, 108., 0.125],
                Self::LeftRightCircularArrow => vec![0.125, 11.42319, 204.57681, 119.42319, 0.125],
                _ => vec![0.125, 11.42319, 204.57681, 108., 0.125],
            });
        }
        if self == Self::SwooshArrow {
            return Some(vec![0.25, 0.16667]);
        }
        if self == Self::LeftRightRibbon {
            return Some(vec![0.5, 0.5, 0.16667]);
        }
        if self.is_curved_arrow() {
            return Some(vec![0.25, 0.5, 0.25]);
        }
        if self == Self::UturnArrow {
            return Some(vec![0.25, 0.25, 0.25, 0.4375, 0.75]);
        }
        if self == Self::BentArrow {
            return Some(vec![0.25, 0.25, 0.25, 0.4375]);
        }
        if self.is_arrow_callout() {
            return Some(match self {
                Self::QuadArrowCallout => vec![0.18515, 0.18515, 0.18515, 0.48123],
                Self::LeftRightArrowCallout | Self::UpDownArrowCallout => {
                    vec![0.25, 0.25, 0.25, 0.48123]
                }
                _ => vec![0.25, 0.25, 0.25, 0.64977],
            });
        }
        let value = match self {
            Self::RoundRect => 0.16667,
            Self::Parallelogram
            | Self::Trapezoid
            | Self::Plus
            | Self::LeftRightUpArrow
            | Self::LeftUpArrow
            | Self::BentUpArrow => 0.25,
            Self::QuadArrow => 0.225,
            _ => 0.5,
        };
        self.guide_count().map(|count| vec![value; count])
    }
    pub fn preset(self) -> &'static str {
        match self {
            Self::Rect => "rect",
            Self::Custom => "custGeom",
            Self::Ellipse => "ellipse",
            Self::Triangle => "triangle",
            Self::Diamond => "diamond",
            Self::Plus => "plus",
            Self::Corner => "corner",
            Self::Donut => "donut",
            Self::Frame => "frame",
            Self::HalfFrame => "halfFrame",
            Self::Pie => "pie",
            Self::Chord => "chord",
            Self::Arc => "arc",
            Self::MathPlus => "mathPlus",
            Self::MathMinus => "mathMinus",
            Self::MathMultiply => "mathMultiply",
            Self::MathDivide => "mathDivide",
            Self::MathEqual => "mathEqual",
            Self::MathNotEqual => "mathNotEqual",
            Self::Heart => "heart",
            Self::LightningBolt => "lightningBolt",
            Self::Moon => "moon",
            Self::Plaque => "plaque",
            Self::Teardrop => "teardrop",
            Self::Gear6 => "gear6",
            Self::Gear9 => "gear9",
            Self::Sun => "sun",
            Self::NoSmoking => "noSmoking",
            Self::IrregularSeal1 => "irregularSeal1",
            Self::IrregularSeal2 => "irregularSeal2",
            Self::DiagStripe => "diagStripe",
            Self::AccentBorderCallout1 => "accentBorderCallout1",
            Self::AccentBorderCallout2 => "accentBorderCallout2",
            Self::AccentBorderCallout3 => "accentBorderCallout3",
            Self::AccentCallout1 => "accentCallout1",
            Self::AccentCallout2 => "accentCallout2",
            Self::AccentCallout3 => "accentCallout3",
            Self::ActionButtonBackPrevious => "actionButtonBackPrevious",
            Self::ActionButtonBeginning => "actionButtonBeginning",
            Self::ActionButtonBlank => "actionButtonBlank",
            Self::ActionButtonDocument => "actionButtonDocument",
            Self::ActionButtonEnd => "actionButtonEnd",
            Self::ActionButtonForwardNext => "actionButtonForwardNext",
            Self::ActionButtonHelp => "actionButtonHelp",
            Self::ActionButtonHome => "actionButtonHome",
            Self::ActionButtonInformation => "actionButtonInformation",
            Self::ActionButtonMovie => "actionButtonMovie",
            Self::ActionButtonReturn => "actionButtonReturn",
            Self::ActionButtonSound => "actionButtonSound",
            Self::Bevel => "bevel",
            Self::BorderCallout1 => "borderCallout1",
            Self::BorderCallout2 => "borderCallout2",
            Self::BorderCallout3 => "borderCallout3",
            Self::BracePair => "bracePair",
            Self::BracketPair => "bracketPair",
            Self::Callout1 => "callout1",
            Self::Callout2 => "callout2",
            Self::Callout3 => "callout3",
            Self::Can => "can",
            Self::ChartPlus => "chartPlus",
            Self::ChartStar => "chartStar",
            Self::ChartX => "chartX",
            Self::Cloud => "cloud",
            Self::CloudCallout => "cloudCallout",
            Self::CornerTabs => "cornerTabs",
            Self::Cube => "cube",
            Self::DoubleWave => "doubleWave",
            Self::EllipseRibbon => "ellipseRibbon",
            Self::EllipseRibbon2 => "ellipseRibbon2",
            Self::FoldedCorner => "foldedCorner",
            Self::Funnel => "funnel",
            Self::HorizontalScroll => "horizontalScroll",
            Self::LeftBrace => "leftBrace",
            Self::LeftBracket => "leftBracket",
            Self::LineInv => "lineInv",
            Self::PlaqueTabs => "plaqueTabs",
            Self::Ribbon => "ribbon",
            Self::Ribbon2 => "ribbon2",
            Self::RightBrace => "rightBrace",
            Self::RightBracket => "rightBracket",
            Self::SmileyFace => "smileyFace",
            Self::SquareTabs => "squareTabs",
            Self::VerticalScroll => "verticalScroll",
            Self::Wave => "wave",
            Self::BlockArc => "blockArc",
            Self::PieWedge => "pieWedge",
            Self::RoundRect => "roundRect",
            Self::Round1Rect => "round1Rect",
            Self::Round2DiagRect => "round2DiagRect",
            Self::Round2SameRect => "round2SameRect",
            Self::Snip1Rect => "snip1Rect",
            Self::Snip2DiagRect => "snip2DiagRect",
            Self::Snip2SameRect => "snip2SameRect",
            Self::SnipRoundRect => "snipRoundRect",
            Self::Star4 => "star4",
            Self::Star5 => "star5",
            Self::Star6 => "star6",
            Self::Star7 => "star7",
            Self::Star8 => "star8",
            Self::Star10 => "star10",
            Self::Star12 => "star12",
            Self::Star16 => "star16",
            Self::Star24 => "star24",
            Self::Star32 => "star32",
            Self::Pentagon => "pentagon",
            Self::Hexagon => "hexagon",
            Self::Heptagon => "heptagon",
            Self::Octagon => "octagon",
            Self::Decagon => "decagon",
            Self::Dodecagon => "dodecagon",
            Self::NonIsoscelesTrapezoid => "nonIsoscelesTrapezoid",
            Self::RtTriangle => "rtTriangle",
            Self::Parallelogram => "parallelogram",
            Self::Trapezoid => "trapezoid",
            Self::RightArrow => "rightArrow",
            Self::LeftArrow => "leftArrow",
            Self::UpArrow => "upArrow",
            Self::DownArrow => "downArrow",
            Self::LeftRightArrow => "leftRightArrow",
            Self::UpDownArrow => "upDownArrow",
            Self::Chevron => "chevron",
            Self::HomePlate => "homePlate",
            Self::NotchedRightArrow => "notchedRightArrow",
            Self::QuadArrow => "quadArrow",
            Self::LeftRightUpArrow => "leftRightUpArrow",
            Self::LeftUpArrow => "leftUpArrow",
            Self::BentUpArrow => "bentUpArrow",
            Self::BentArrow => "bentArrow",
            Self::UturnArrow => "uturnArrow",
            Self::CurvedRightArrow => "curvedRightArrow",
            Self::CurvedLeftArrow => "curvedLeftArrow",
            Self::CurvedUpArrow => "curvedUpArrow",
            Self::CurvedDownArrow => "curvedDownArrow",
            Self::SwooshArrow => "swooshArrow",
            Self::LeftRightRibbon => "leftRightRibbon",
            Self::CircularArrow => "circularArrow",
            Self::LeftCircularArrow => "leftCircularArrow",
            Self::LeftRightCircularArrow => "leftRightCircularArrow",
            Self::StripedRightArrow => "stripedRightArrow",
            Self::RightArrowCallout => "rightArrowCallout",
            Self::LeftArrowCallout => "leftArrowCallout",
            Self::UpArrowCallout => "upArrowCallout",
            Self::DownArrowCallout => "downArrowCallout",
            Self::LeftRightArrowCallout => "leftRightArrowCallout",
            Self::UpDownArrowCallout => "upDownArrowCallout",
            Self::QuadArrowCallout => "quadArrowCallout",
            Self::WedgeRectCallout => "wedgeRectCallout",
            Self::WedgeRoundRectCallout => "wedgeRoundRectCallout",
            Self::WedgeEllipseCallout => "wedgeEllipseCallout",
            Self::FlowChartProcess => "flowChartProcess",
            Self::FlowChartDecision => "flowChartDecision",
            Self::FlowChartInputOutput => "flowChartInputOutput",
            Self::FlowChartManualInput => "flowChartManualInput",
            Self::FlowChartManualOperation => "flowChartManualOperation",
            Self::FlowChartPreparation => "flowChartPreparation",
            Self::FlowChartExtract => "flowChartExtract",
            Self::FlowChartMerge => "flowChartMerge",
            Self::FlowChartOffpageConnector => "flowChartOffpageConnector",
            Self::FlowChartPunchedCard => "flowChartPunchedCard",
            Self::FlowChartCollate => "flowChartCollate",
            Self::FlowChartSort => "flowChartSort",
            Self::FlowChartInternalStorage => "flowChartInternalStorage",
            Self::FlowChartPredefinedProcess => "flowChartPredefinedProcess",
            Self::FlowChartConnector => "flowChartConnector",
            Self::FlowChartTerminator => "flowChartTerminator",
            Self::FlowChartAlternateProcess => "flowChartAlternateProcess",
            Self::FlowChartDelay => "flowChartDelay",
            Self::FlowChartDisplay => "flowChartDisplay",
            Self::FlowChartDocument => "flowChartDocument",
            Self::FlowChartMultidocument => "flowChartMultidocument",
            Self::FlowChartMagneticDisk => "flowChartMagneticDisk",
            Self::FlowChartMagneticDrum => "flowChartMagneticDrum",
            Self::FlowChartMagneticTape => "flowChartMagneticTape",
            Self::FlowChartOfflineStorage => "flowChartOfflineStorage",
            Self::FlowChartOnlineStorage => "flowChartOnlineStorage",
            Self::FlowChartOr => "flowChartOr",
            Self::FlowChartPunchedTape => "flowChartPunchedTape",
            Self::FlowChartSummingJunction => "flowChartSummingJunction",
            Self::Line => "line",
            Self::Elbow2 => "bentConnector2",
            Self::Elbow3 => "bentConnector3",
            Self::Elbow4 => "bentConnector4",
            Self::Elbow5 => "bentConnector5",
            Self::Curve2 => "curvedConnector2",
            Self::Curve3 => "curvedConnector3",
            Self::Curve4 => "curvedConnector4",
            Self::Curve5 => "curvedConnector5",
        }
    }
    pub fn label(self) -> &'static str {
        match self {
            Self::Rect => "矩形",
            Self::Custom => "自定义形状",
            Self::Ellipse => "椭圆",
            Self::Triangle => "三角形",
            Self::Diamond => "菱形",
            Self::Plus => "十字形",
            Self::Corner => "直角形",
            Self::Donut => "圆环",
            Self::Frame => "边框",
            Self::HalfFrame => "半边框",
            Self::Pie => "可调扇形",
            Self::Chord => "弦形",
            Self::Arc => "圆弧",
            Self::MathPlus => "加号",
            Self::MathMinus => "减号",
            Self::MathMultiply => "乘号",
            Self::MathDivide => "除号",
            Self::MathEqual => "等号",
            Self::MathNotEqual => "不等号",
            Self::Heart
            | Self::LightningBolt
            | Self::Moon
            | Self::Plaque
            | Self::Teardrop
            | Self::Gear6
            | Self::Gear9
            | Self::Sun
            | Self::NoSmoking
            | Self::IrregularSeal1
            | Self::IrregularSeal2
            | Self::DiagStripe
            | Self::AccentBorderCallout1
            | Self::AccentBorderCallout2
            | Self::AccentBorderCallout3
            | Self::AccentCallout1
            | Self::AccentCallout2
            | Self::AccentCallout3
            | Self::ActionButtonBackPrevious
            | Self::ActionButtonBeginning
            | Self::ActionButtonBlank
            | Self::ActionButtonDocument
            | Self::ActionButtonEnd
            | Self::ActionButtonForwardNext
            | Self::ActionButtonHelp
            | Self::ActionButtonHome
            | Self::ActionButtonInformation
            | Self::ActionButtonMovie
            | Self::ActionButtonReturn
            | Self::ActionButtonSound
            | Self::Bevel
            | Self::BorderCallout1
            | Self::BorderCallout2
            | Self::BorderCallout3
            | Self::BracePair
            | Self::BracketPair
            | Self::Callout1
            | Self::Callout2
            | Self::Callout3
            | Self::Can
            | Self::ChartPlus
            | Self::ChartStar
            | Self::ChartX
            | Self::Cloud
            | Self::CloudCallout
            | Self::CornerTabs
            | Self::Cube
            | Self::DoubleWave
            | Self::EllipseRibbon
            | Self::EllipseRibbon2
            | Self::FoldedCorner
            | Self::Funnel
            | Self::HorizontalScroll
            | Self::LeftBrace
            | Self::LeftBracket
            | Self::LineInv
            | Self::PlaqueTabs
            | Self::Ribbon
            | Self::Ribbon2
            | Self::RightBrace
            | Self::RightBracket
            | Self::SmileyFace
            | Self::SquareTabs
            | Self::VerticalScroll
            | Self::Wave => self.definition().expect("内置预设标签").label.as_str(),
            Self::BlockArc => "弧形带",
            Self::PieWedge => "四分之一扇形",
            Self::RoundRect => "圆角矩形",
            Self::Round1Rect => "单圆角矩形",
            Self::Round2DiagRect => "对角圆角矩形",
            Self::Round2SameRect => "同侧圆角矩形",
            Self::Snip1Rect => "单切角矩形",
            Self::Snip2DiagRect => "对角切角矩形",
            Self::Snip2SameRect => "同侧切角矩形",
            Self::SnipRoundRect => "圆角切角矩形",
            Self::Star4 => "4 角星",
            Self::Star5 => "5 角星",
            Self::Star6 => "6 角星",
            Self::Star7 => "7 角星",
            Self::Star8 => "8 角星",
            Self::Star10 => "10 角星",
            Self::Star12 => "12 角星",
            Self::Star16 => "16 角星",
            Self::Star24 => "24 角星",
            Self::Star32 => "32 角星",
            Self::Pentagon => "五边形",
            Self::Hexagon => "六边形",
            Self::Heptagon => "七边形",
            Self::Octagon => "八边形",
            Self::Decagon => "十边形",
            Self::Dodecagon => "十二边形",
            Self::NonIsoscelesTrapezoid => "非等腰梯形",
            Self::RtTriangle => "直角三角形",
            Self::Parallelogram => "平行四边形",
            Self::Trapezoid => "梯形",
            Self::RightArrow => "向右箭头",
            Self::LeftArrow => "向左箭头",
            Self::UpArrow => "向上箭头",
            Self::DownArrow => "向下箭头",
            Self::LeftRightArrow => "左右双向箭头",
            Self::UpDownArrow => "上下双向箭头",
            Self::Chevron => "燕尾箭头",
            Self::HomePlate => "五边形箭头",
            Self::NotchedRightArrow => "带缺口右箭头",
            Self::QuadArrow => "四向箭头",
            Self::LeftRightUpArrow => "三向箭头",
            Self::LeftUpArrow => "左上双向箭头",
            Self::BentUpArrow => "上弯箭头",
            Self::BentArrow => "弯曲右箭头",
            Self::UturnArrow => "掉头箭头",
            Self::CurvedRightArrow => "右弧形箭头",
            Self::CurvedLeftArrow => "左弧形箭头",
            Self::CurvedUpArrow => "上弧形箭头",
            Self::CurvedDownArrow => "下弧形箭头",
            Self::SwooshArrow => "扫掠箭头",
            Self::LeftRightRibbon => "双向带状箭头",
            Self::CircularArrow => "顺时针环形箭头",
            Self::LeftCircularArrow => "逆时针环形箭头",
            Self::LeftRightCircularArrow => "双向环形箭头",
            Self::StripedRightArrow => "条纹右箭头",
            Self::RightArrowCallout => "向右标注箭头",
            Self::LeftArrowCallout => "向左标注箭头",
            Self::UpArrowCallout => "向上标注箭头",
            Self::DownArrowCallout => "向下标注箭头",
            Self::LeftRightArrowCallout => "左右标注箭头",
            Self::UpDownArrowCallout => "上下标注箭头",
            Self::QuadArrowCallout => "四向标注箭头",
            Self::WedgeRectCallout => "矩形标注框",
            Self::WedgeRoundRectCallout => "圆角标注框",
            Self::WedgeEllipseCallout => "椭圆标注框",
            Self::FlowChartProcess => "流程",
            Self::FlowChartDecision => "判断",
            Self::FlowChartInputOutput => "输入输出",
            Self::FlowChartManualInput => "手动输入",
            Self::FlowChartManualOperation => "手动操作",
            Self::FlowChartPreparation => "准备",
            Self::FlowChartExtract => "提取",
            Self::FlowChartMerge => "合并",
            Self::FlowChartOffpageConnector => "跨页连接",
            Self::FlowChartPunchedCard => "穿孔卡",
            Self::FlowChartCollate => "对照",
            Self::FlowChartSort => "排序",
            Self::FlowChartInternalStorage => "内部存储",
            Self::FlowChartPredefinedProcess => "预定义流程",
            Self::FlowChartConnector => "页内连接",
            Self::FlowChartTerminator => "开始/结束",
            Self::FlowChartAlternateProcess => "替代流程",
            Self::FlowChartDelay => "延迟",
            Self::FlowChartDisplay => "显示",
            Self::FlowChartDocument => "文档",
            Self::FlowChartMultidocument => "多文档",
            Self::FlowChartMagneticDisk => "磁盘",
            Self::FlowChartMagneticDrum => "磁鼓",
            Self::FlowChartMagneticTape => "磁带",
            Self::FlowChartOfflineStorage => "离线存储",
            Self::FlowChartOnlineStorage => "联机存储",
            Self::FlowChartOr => "或",
            Self::FlowChartPunchedTape => "穿孔带",
            Self::FlowChartSummingJunction => "汇合",
            Self::Line => "直线",
            Self::Elbow2 | Self::Elbow3 | Self::Elbow4 | Self::Elbow5 => "折线",
            Self::Curve2 | Self::Curve3 | Self::Curve4 | Self::Curve5 => "曲线",
        }
    }
}
#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Geometry {
    pub kind: GeometryKind,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub(crate) custom: Option<crate::pptx::CustomGeometry>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub outer_shadow: Option<BackgroundOuterShadowStyle>,
    pub fill: Option<String>,
    pub line: Option<String>,
    pub line_width: f64,
    pub fill_opacity: f64,
    pub line_opacity: f64,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub fill_binding: Option<PaintBinding>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub fill_gradient: Option<Gradient>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub fill_pattern: Option<PatternFill>,
    #[serde(skip_serializing_if = "std::ops::Not::not")]
    pub(crate) inherits_fill: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub(crate) fill_group: Option<u32>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub(crate) picture_fill: Option<Box<SlideBackgroundPicture>>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub line_binding: Option<PaintBinding>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub line_gradient: Option<Gradient>,
    pub line_dash: LineDash,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub line_dash_pattern: Option<Vec<[f64; 2]>>,
    pub line_cap: LineCap,
    pub line_compound: LineCompound,
    pub line_join: LineJoin,
    pub line_alignment: LineAlignment,
    pub line_miter_limit: Option<f64>,
    pub flip_h: bool,
    pub flip_v: bool,
    pub has_text: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub text_body: Option<ShapeTextBody>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub arrows: Option<[ArrowEnd; 2]>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub route: Option<Vec<f64>>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub preset_scale: Option<[f64; 2]>,
}
#[derive(Debug, Clone, PartialEq, Serialize)]
pub struct ShapeTextBody {
    pub insets: [f64; 4],
    pub anchor: TextBodyAnchor,
    pub wrap: bool,
    pub orientation: TextBodyOrientation,
    #[serde(skip_serializing_if = "is_default")]
    pub rotation: i32,
    #[serde(skip_serializing_if = "std::ops::Not::not")]
    pub upright: bool,
    #[serde(skip_serializing_if = "std::ops::Not::not")]
    pub anchor_center: bool,
    #[serde(skip_serializing_if = "std::ops::Not::not")]
    pub edge_paragraph_spacing: bool,
    #[serde(skip_serializing_if = "is_default")]
    pub overflow: ShapeTextOverflow,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub auto_fit: Option<ShapeTextAutoFit>,
    #[serde(skip_serializing_if = "is_default")]
    pub columns: ShapeTextColumns,
}

#[derive(Debug, Clone, Copy, Default, PartialEq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct ShapeTextOverflow {
    pub vertical: VerticalTextOverflow,
    pub horizontal: HorizontalTextOverflow,
}

#[derive(Debug, Clone, Copy, Default, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum VerticalTextOverflow {
    #[default]
    Overflow,
    Clip,
    Ellipsis,
}

#[derive(Debug, Clone, Copy, Default, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum HorizontalTextOverflow {
    #[default]
    Overflow,
    Clip,
}

impl ShapeTextOverflow {
    pub(crate) fn from_native(vertical: Option<&str>, horizontal: Option<&str>) -> Self {
        Self {
            vertical: match vertical {
                Some("clip") => VerticalTextOverflow::Clip,
                Some("ellipsis") => VerticalTextOverflow::Ellipsis,
                _ => VerticalTextOverflow::Overflow,
            },
            horizontal: match horizontal {
                Some("clip") => HorizontalTextOverflow::Clip,
                _ => HorizontalTextOverflow::Overflow,
            },
        }
    }

    pub(crate) fn attributes(self) -> [(&'static str, &'static str); 2] {
        [
            (
                "vertOverflow",
                match self.vertical {
                    VerticalTextOverflow::Overflow => "overflow",
                    VerticalTextOverflow::Clip => "clip",
                    VerticalTextOverflow::Ellipsis => "ellipsis",
                },
            ),
            (
                "horzOverflow",
                match self.horizontal {
                    HorizontalTextOverflow::Overflow => "overflow",
                    HorizontalTextOverflow::Clip => "clip",
                },
            ),
        ]
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct ShapeTextColumns {
    pub count: u8,
    pub spacing: i32,
    pub rtl: bool,
}

impl Default for ShapeTextColumns {
    fn default() -> Self {
        Self {
            count: 1,
            spacing: 0,
            rtl: false,
        }
    }
}

impl ShapeTextColumns {
    pub(crate) fn decode(value: &str) -> Result<Self> {
        let columns: Self = serde_json::from_str(value)?;
        ensure!(
            (1..=16).contains(&columns.count) && columns.spacing >= 0,
            "文字分栏数量或间距超出范围"
        );
        Ok(columns)
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Serialize, Deserialize)]
pub struct ShapeTextAutoFit {
    pub font_scale: u32,
    pub line_reduction: u32,
}

impl ShapeTextAutoFit {
    pub(crate) fn key(id: &str) -> String {
        format!("{id}:auto-fit")
    }
}

#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Serialize, Deserialize)]
pub enum TextBodyOrientation {
    #[default]
    #[serde(rename = "horz")]
    Horizontal,
    #[serde(rename = "vert")]
    Clockwise,
    #[serde(rename = "vert270")]
    Counterclockwise,
    #[serde(rename = "eaVert")]
    EastAsian,
    #[serde(rename = "mongolianVert")]
    Mongolian,
    #[serde(rename = "wordArtVert")]
    Stacked,
    #[serde(rename = "wordArtVertRtl")]
    StackedRightToLeft,
}

impl TextBodyOrientation {
    pub(crate) fn parse(value: &str) -> Result<Self> {
        Ok(match value.trim() {
            "horizontal" | "horz" => Self::Horizontal,
            "vert" => Self::Clockwise,
            "vert270" => Self::Counterclockwise,
            "eaVert" => Self::EastAsian,
            "mongolianVert" => Self::Mongolian,
            "wordArtVert" => Self::Stacked,
            "wordArtVertRtl" => Self::StackedRightToLeft,
            _ => bail!("无法识别文字方向"),
        })
    }

    pub(crate) fn parse_edit(value: &str) -> Result<Option<Self>> {
        if value.trim() == "inherit" {
            Ok(None)
        } else {
            Self::parse(value).map(Some)
        }
    }

    pub(crate) const fn native(self) -> &'static str {
        match self {
            Self::Horizontal => "horz",
            Self::Clockwise => "vert",
            Self::Counterclockwise => "vert270",
            Self::EastAsian => "eaVert",
            Self::Mongolian => "mongolianVert",
            Self::Stacked => "wordArtVert",
            Self::StackedRightToLeft => "wordArtVertRtl",
        }
    }
}

#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum TextBodyAnchor {
    #[default]
    Top,
    Center,
    Bottom,
}

impl TextBodyAnchor {
    pub(crate) fn parse(value: &str) -> Result<Self> {
        Ok(match value.trim() {
            "top" | "t" => Self::Top,
            "center" | "ctr" => Self::Center,
            "bottom" | "b" => Self::Bottom,
            _ => bail!("纵向对齐应为 top、center 或 bottom"),
        })
    }

    pub(crate) fn parse_edit(value: &str) -> Result<Option<Self>> {
        if value.trim() == "inherit" {
            Ok(None)
        } else {
            Self::parse(value).map(Some)
        }
    }

    pub(crate) const fn native(self) -> &'static str {
        match self {
            Self::Top => "t",
            Self::Center => "ctr",
            Self::Bottom => "b",
        }
    }
}

fn circular_arrow_ports(kind: GeometryKind, w: f64, h: f64, guides: [f64; 5]) -> Vec<[f64; 2]> {
    let [shaft, sweep, end, start, head] = guides;
    let short = w.min(h);
    let head = head.clamp(0., 0.25) * short;
    let half_shaft = (shaft.max(0.) * short / 2.).min(head);
    let direction = if kind == GeometryKind::LeftCircularArrow {
        -1.
    } else {
        1.
    };
    let angle = |value: f64| value * std::f64::consts::TAU / 216.;
    let start = angle(start.clamp(0., 215.99999));
    let end = angle(end.clamp(0.00001, 215.99999));
    let mid = [w / 2. - head, h / 2. - head];
    let outer = mid.map(|axis| axis + half_shaft);
    let inner = mid.map(|axis| (axis - half_shaft).max(short * 1e-9));
    // DrawingML 的角度是从中心指向椭圆的射线角，并非椭圆参数角。
    let radial = |[rx, ry]: [f64; 2], angle: f64| {
        let (sin, cos) = angle.sin_cos();
        let scale = (cos / rx).hypot(sin / ry).recip();
        [cos * scale, sin * scale]
    };
    let base = radial(mid, end);
    let tail = radial(mid, start);
    let limit = (inner[0].min(inner[1]) / base[0].hypot(base[1]))
        .min(1.)
        .asin();
    let sweep = if direction < 0. {
        sweep.abs()
    } else {
        sweep.max(0.)
    };
    let offset = angle(sweep).min(limit);
    let tip_angle = end + direction * offset;
    let tip = radial(mid, tip_angle);
    // 缩放成单位圆后求箭头底边与环的交点，取最接近对应翼尖的一侧。
    let axis = [tip_angle.cos(), tip_angle.sin()];
    let shift = |point: [f64; 2], axis: [f64; 2], distance: f64| {
        [point[0] + axis[0] * distance, point[1] + axis[1] * distance]
    };
    let intersection = |[rx, ry]: [f64; 2], side| {
        let vector = [axis[0] / rx, axis[1] / ry];
        let origin = [base[0] / rx, base[1] / ry];
        let length_sq = vector[0].powi(2) + vector[1].powi(2);
        let nearest = -(origin[0] * vector[0] + origin[1] * vector[1]) / length_sq;
        let foot = shift(origin, vector, nearest);
        let spread = ((1. - foot[0].powi(2) - foot[1].powi(2)).max(0.) / length_sq).sqrt();
        let wing = head * side;
        shift(base, axis, nearest + spread.copysign(wing - nearest))
    };
    let outer_wing = intersection(outer, 1.);
    let inner_wing = intersection(inner, -1.);
    let wide = (outer_wing[0] - inner_wing[0]).hypot(outer_wing[1] - inner_wing[1]) > 2. * head;
    let right_outer = if wide {
        outer_wing
    } else {
        shift(base, axis, head)
    };
    let right_inner = if wide {
        inner_wing
    } else {
        shift(base, axis, -head)
    };
    let ports = if kind == GeometryKind::LeftRightCircularArrow {
        let left_angle = start - offset;
        let left_axis = [left_angle.cos(), left_angle.sin()];
        let angle_of = |[x, y]: [f64; 2]| y.atan2(x);
        let left_outer = if wide {
            radial(
                outer,
                start - (angle_of(outer_wing) - end).rem_euclid(std::f64::consts::TAU),
            )
        } else {
            shift(tail, left_axis, head)
        };
        let left_inner = if wide {
            radial(
                inner,
                start + (end - angle_of(inner_wing)).rem_euclid(std::f64::consts::TAU),
            )
        } else {
            shift(tail, left_axis, -head)
        };
        vec![
            radial(mid, left_angle),
            left_outer,
            right_outer,
            tip,
            right_inner,
            left_inner,
        ]
    } else {
        vec![tail, right_outer, tip, right_inner]
    };
    ports.into_iter().map(|[x, y]| [x / w, y / h]).collect()
}

impl Geometry {
    pub(crate) fn has_text_region(&self) -> bool {
        self.kind.has_text_region()
            || self
                .custom
                .as_ref()
                .is_some_and(|definition| definition.text.is_some())
    }

    fn native_ports(&self, w: f64, h: f64, guides: Option<&[f64]>) -> Option<Vec<[f64; 2]>> {
        use GeometryKind::*;
        if let Some(custom) = &self.custom {
            return custom.ports(w, h);
        }
        if let Some(definition) = self.kind.definition() {
            return Some(definition.ports(w, h, guides));
        }
        if GeometryKind::MATH_SYMBOLS.contains(&self.kind) {
            let guides = guides?;
            let extent = 0.36745;
            let cross =
                |vertical| vec![[extent, 0.], [0., vertical], [-extent, 0.], [0., -vertical]];
            return Some(match self.kind {
                MathPlus => cross(extent),
                MathMinus => cross(guides[0].clamp(0., 1.) / 2.),
                MathMultiply => {
                    let d = 0.51965 / 2.;
                    vec![[-d, -d], [d, -d], [d, d], [-d, d]]
                }
                MathDivide => {
                    let bar = guides[0].clamp(0.01, extent);
                    let max_radius = ((2. * extent - bar) / 4.).min(extent * w / h);
                    let radius = guides[2].max(0.01).min(max_radius);
                    let gap = guides[1].clamp(0., (2. * extent - 4. * radius - bar).max(0.));
                    cross(bar / 2. + gap + 2. * radius)
                }
                MathEqual | MathNotEqual => {
                    let unequal = self.kind == MathNotEqual;
                    let bar = guides[0].clamp(0., if unequal { 0.5 } else { extent });
                    let gap = guides[if unequal { 2 } else { 1 }].clamp(0., 1. - 2. * bar);
                    let y = (gap + bar) / 2.;
                    let top = if unequal {
                        let angle = (guides[1].clamp(42., 66.) / 0.6 - 90.).to_radians();
                        let slope = angle.tan();
                        let bevel_x = bar * angle.cos();
                        let width = bar / angle.cos();
                        [
                            h / w * (slope + slope.signum() * (bevel_x - width)) / 2.,
                            bar * angle.sin().abs() / 2. - 0.5,
                        ]
                    } else {
                        [0., -gap / 2. - bar]
                    };
                    vec![
                        [extent, -y],
                        [extent, y],
                        [-top[0], -top[1]],
                        [-extent, -y],
                        [-extent, y],
                        top,
                    ]
                }
                _ => unreachable!("已校验运算符预设"),
            });
        }
        if self.kind == Pie {
            return Some(vec![[0.5, 0.], [0., 0.5], [-0.5, 0.], [0., -0.5]]);
        }
        if self.kind == PieWedge {
            return Some(vec![[0.5, 0.], [0., 0.5]]);
        }
        if matches!(self.kind, Chord | BlockArc | Arc) {
            let guides = guides?;
            let thickness = if self.kind == BlockArc {
                guides[2].clamp(0., 0.5) * w.min(h)
            } else {
                0.
            };
            let position = |guide: f64, inset: f64| {
                let angle = guide.clamp(0., 215.99999) * std::f64::consts::TAU / 216.;
                let (sin, cos) = angle.sin_cos();
                let rx = w / 2. - inset;
                let ry = h / 2. - inset;
                if rx <= 0. || ry <= 0. {
                    return [0., 0.];
                }
                let scale = (cos / rx).hypot(sin / ry).recip();
                [cos * scale / w, sin * scale / h]
            };
            let start = position(guides[0], 0.);
            let end = position(guides[1], 0.);
            let midpoint = |a: [f64; 2], b: [f64; 2]| [(a[0] + b[0]) / 2., (a[1] + b[1]) / 2.];
            return Some(if self.kind == Chord {
                vec![start, end, midpoint(start, end)]
            } else if self.kind == Arc {
                vec![start, [0., 0.], end]
            } else {
                vec![
                    midpoint(start, position(guides[0], thickness)),
                    midpoint(end, position(guides[1], thickness)),
                    [0., 0.],
                ]
            });
        }
        if self.kind == HalfFrame {
            let guides = guides?;
            let short = w.min(h);
            let width = (short * guides[1]).clamp(0., w);
            let height = (short * guides[0]).clamp(0., h * (1. - width / w));
            return Some(vec![
                [0.5 - height / (2. * h), height / (2. * h) - 0.5],
                [width / (2. * w) - 0.5, 0.5 - width / (2. * w)],
                [-0.5, 0.],
                [0., -0.5],
            ]);
        }
        if self.kind == Triangle {
            let apex = guides
                .and_then(|g| g.first())
                .copied()
                .unwrap_or(0.5)
                .clamp(0., 1.);
            return Some(vec![
                [apex - 0.5, -0.5],
                [apex / 2. - 0.5, 0.],
                [-0.5, 0.5],
                [apex - 0.5, 0.5],
                [0.5, 0.5],
                [apex / 2., 0.],
            ]);
        }
        if GeometryKind::CALLOUT_BOXES.contains(&self.kind) {
            let tip = [guides?[0], guides?[1]];
            if self.kind == WedgeEllipseCallout {
                let d = std::f64::consts::FRAC_1_SQRT_2 / 2.;
                return Some(vec![
                    [0., -0.5],
                    [-d, -d],
                    [-0.5, 0.],
                    [-d, d],
                    [0., 0.5],
                    [d, d],
                    [0.5, 0.],
                    [d, -d],
                    tip,
                ]);
            }
            return Some(vec![[0., -0.5], [-0.5, 0.], [0., 0.5], [0.5, 0.], tip]);
        }
        if GeometryKind::POLYGONS.contains(&self.kind) {
            let short = w.min(h);
            let ports = match self.kind {
                Pentagon | Heptagon => {
                    let [sx, sy] = self.preset_scale?;
                    let count = if self.kind == Pentagon { 5 } else { 7 };
                    let vertex = |i: i32| {
                        let angle = std::f64::consts::TAU * f64::from(i) / f64::from(count);
                        [sx * angle.sin() / 2., (sy * (1. - angle.cos()) - 1.) / 2.]
                    };
                    if count == 5 {
                        vec![
                            vertex(0),
                            vertex(4),
                            vertex(3),
                            [0., 0.5],
                            vertex(2),
                            vertex(1),
                        ]
                    } else {
                        (1..=7).map(vertex).collect()
                    }
                }
                Hexagon => {
                    let edge = (guides?[0].max(0.) * short / w).min(0.5);
                    let drop = self.preset_scale?[1] * 3_f64.sqrt() / 4.;
                    vec![
                        [0.5, 0.],
                        [0.5 - edge, drop],
                        [edge - 0.5, drop],
                        [-0.5, 0.],
                        [edge - 0.5, -drop],
                        [0.5 - edge, -drop],
                    ]
                }
                Octagon => {
                    let cut = guides?[0].clamp(0., 0.5) * short;
                    let dx = cut / w;
                    let dy = cut / h;
                    vec![
                        [0.5, dy - 0.5],
                        [0.5, 0.5 - dy],
                        [0.5 - dx, 0.5],
                        [dx - 0.5, 0.5],
                        [-0.5, 0.5 - dy],
                        [-0.5, dy - 0.5],
                        [dx - 0.5, -0.5],
                        [0.5 - dx, -0.5],
                    ]
                }
                Decagon => {
                    let sy = self.preset_scale?[1];
                    (0..10)
                        .map(|i| {
                            let angle = std::f64::consts::TAU * f64::from(i - 1) / 10.;
                            [angle.cos() / 2., sy * angle.sin() / 2.]
                        })
                        .collect()
                }
                Dodecagon => {
                    let a = 7906. / 21600. - 0.5;
                    let b = 2894. / 21600. - 0.5;
                    vec![
                        [-b, b],
                        [0.5, a],
                        [0.5, -a],
                        [-b, -b],
                        [-a, 0.5],
                        [a, 0.5],
                        [b, -b],
                        [-0.5, -a],
                        [-0.5, a],
                        [b, b],
                        [a, -0.5],
                        [-a, -0.5],
                    ]
                }
                NonIsoscelesTrapezoid => {
                    let left = (guides?[0].max(0.) * short / w).min(0.5) / 2.;
                    let right = (guides?[1].max(0.) * short / w).min(0.5) / 2.;
                    vec![[0.5 - right, 0.], [0., 0.5], [left - 0.5, 0.], [0., -0.5]]
                }
                _ => unreachable!("已校验多边形预设"),
            };
            return Some(ports);
        }
        if let Some(count) = self.kind.star_count() {
            let [sx, sy] = self.preset_scale?;
            if matches!(count, 4 | 24 | 32) {
                return Some(vec![[0., -0.5], [-0.5, 0.], [0., 0.5], [0.5, 0.]]);
            }
            let first = if count <= 7 { 1 } else { 2 };
            return Some(
                (0..count)
                    .map(|index| {
                        let i = if count == 5 {
                            (count - index) % count
                        } else {
                            (first + index) % count
                        };
                        let angle = std::f64::consts::TAU * i as f64 / count as f64;
                        [
                            angle.sin() * sx / 2.,
                            if i == 0 {
                                -0.5
                            } else {
                                (sy * (1. - angle.cos()) - 1.) / 2.
                            },
                        ]
                    })
                    .collect(),
            );
        }
        if GeometryKind::CORNER_RECTANGLES.contains(&self.kind) {
            let mut ports = vec![[0., -0.5], [-0.5, 0.], [0., 0.5], [0.5, 0.]];
            if self.kind != Round1Rect {
                ports.reverse();
            }
            return Some(ports);
        }
        if GeometryKind::FLOWCHART_SHAPES.contains(&self.kind) {
            let ports = match self.kind {
                FlowChartInputOutput => vec![
                    [0.1, -0.5],
                    [0., -0.5],
                    [-0.4, 0.],
                    [-0.1, 0.5],
                    [0., 0.5],
                    [0.4, 0.],
                ],
                FlowChartManualInput => vec![[0., -0.4], [-0.5, 0.], [0., 0.5], [0.5, 0.]],
                FlowChartManualOperation => vec![[0., -0.5], [-0.4, 0.], [0., 0.5], [0.4, 0.]],
                FlowChartExtract | FlowChartMerge => {
                    vec![[0., -0.5], [-0.25, 0.], [0., 0.5], [0.25, 0.]]
                }
                FlowChartCollate => vec![[0., -0.5], [0., 0.], [0., 0.5]],
                FlowChartDocument => vec![
                    [0., -0.5],
                    [-0.5, 0.],
                    [0., 20172. / 21600. - 0.5],
                    [0.5, 0.],
                ],
                FlowChartMultidocument => vec![
                    [12286. / 21600. - 0.5, -0.5],
                    [-0.5, 0.],
                    [9298. / 21600. - 0.5, 20782. / 21600. - 0.5],
                    [0.5, 0.],
                ],
                FlowChartMagneticDisk => {
                    vec![[0., -1. / 6.], [0., -0.5], [-0.5, 0.], [0., 0.5], [0.5, 0.]]
                }
                FlowChartMagneticDrum => {
                    vec![[0., -0.5], [-0.5, 0.], [0., 0.5], [1. / 6., 0.], [0.5, 0.]]
                }
                FlowChartOfflineStorage => vec![[0.25, 0.], [0., 0.5], [-0.25, 0.], [0., -0.5]],
                FlowChartOnlineStorage => vec![[0., -0.5], [-0.5, 0.], [0., 0.5], [1. / 3., 0.]],
                FlowChartPunchedTape => vec![[0., -0.4], [-0.5, 0.], [0., 0.4], [0.5, 0.]],
                FlowChartConnector | FlowChartOr | FlowChartSummingJunction => {
                    let d = std::f64::consts::FRAC_1_SQRT_2 / 2.;
                    vec![
                        [0., -0.5],
                        [-d, -d],
                        [-0.5, 0.],
                        [-d, d],
                        [0., 0.5],
                        [d, d],
                        [0.5, 0.],
                        [d, -d],
                    ]
                }
                _ => vec![[0., -0.5], [-0.5, 0.], [0., 0.5], [0.5, 0.]],
            };
            return Some(ports);
        }
        if self.kind == Plus {
            return Some(vec![[0., -0.5], [-0.5, 0.], [0., 0.5], [0.5, 0.]]);
        }
        if self.kind == Corner {
            let [bottom, left] = guides? else {
                return None;
            };
            let short = w.min(h);
            let bottom = (bottom.max(0.) * short / h).min(1.);
            let left = (left.max(0.) * short / w).min(1.);
            return Some(vec![
                [0.5, 0.5 - bottom / 2.],
                [0., 0.5],
                [-0.5, 0.],
                [left / 2. - 0.5, -0.5],
            ]);
        }
        if self.kind == RtTriangle {
            return Some(vec![
                [-0.5, -0.5],
                [-0.5, 0.],
                [-0.5, 0.5],
                [0., 0.5],
                [0.5, 0.5],
                [0., 0.],
            ]);
        }
        if self.kind.is_circular_arrow() {
            let [shaft, sweep, end, start, head] = guides? else {
                return None;
            };
            return Some(circular_arrow_ports(
                self.kind,
                w,
                h,
                [*shaft, *sweep, *end, *start, *head],
            ));
        }
        if self.kind == SwooshArrow {
            let [shaft, depth] = guides? else {
                return None;
            };
            let short = w.min(h);
            let shaft = h * shaft.clamp(0.00001, 0.75);
            let depth = (short * depth.max(0.)).min(w * 0.7);
            let tangent = (std::f64::consts::PI / 28.).tan();
            let lip = short / 8.;
            let upper = w - depth - lip * tangent;
            let lower = w - depth + (shaft + lip) * tangent;
            let bottom = lip * 2. + shaft;
            let tip = bottom / 2. - h / 20.;
            return Some(vec![
                [-0.5, 0.5],
                [upper / w - 0.5, -0.5],
                [0.5, tip / h - 0.5],
                [lower / w - 0.5, bottom / h - 0.5],
            ]);
        }
        if self.kind == LeftRightRibbon {
            let [_, depth, fold] = guides? else {
                return None;
            };
            let fold = fold.clamp(0., 0.33333);
            let edge = 0.5 - (w.min(h) * depth.max(0.) / w).min(15. / 32.);
            return Some(vec![
                [0.5, fold / 2.],
                [edge, 0.5],
                [-edge, 0.5 - fold],
                [-0.5, -fold / 2.],
                [-edge, -0.5],
                [edge, fold - 0.5],
            ]);
        }
        if self.kind.is_curved_arrow() {
            let [shaft, span, depth] = guides? else {
                return None;
            };
            let vertical = matches!(self.kind, CurvedUpArrow | CurvedDownArrow);
            let (length, breadth) = if vertical { (h, w) } else { (w, h) };
            let short = w.min(h);
            let head = (span.max(0.) * short).min(breadth / 2.);
            let thickness = (shaft.max(0.) * short).min(head);
            let radius = breadth / 2. - (head + thickness) / 4.;
            let crossing = (thickness / (2. * radius)).clamp(0., 1.);
            let depth = (depth.max(0.) * short).min(length * (1. - crossing * crossing).sqrt());
            let rise = radius * (1. - (depth / length).powi(2)).max(0.).sqrt();
            let shoulder = length - depth;
            let tail = [0., radius + thickness / 2.];
            let lower = [shoulder, radius + rise + (head + thickness) / 2.];
            let tip = [length, breadth - head / 2.];
            let upper = [shoulder, radius + rise - (head - thickness) / 2.];
            let back = [length, thickness / 2.];
            let points = match self.kind {
                CurvedRightArrow => [tail, lower, tip, upper, back],
                CurvedLeftArrow => [back, upper, tip, lower, tail],
                CurvedUpArrow => [tip, upper, back, tail, lower],
                CurvedDownArrow => [tail, back, upper, tip, lower],
                _ => unreachable!("已校验弧形箭头"),
            };
            return Some(
                points
                    .into_iter()
                    .map(|[x, y]| {
                        let [x, y] = match self.kind {
                            CurvedLeftArrow => [w - x, y],
                            CurvedUpArrow => [y, h - x],
                            CurvedDownArrow => [y, x],
                            _ => [x, y],
                        };
                        [x / w - 0.5, y / h - 0.5]
                    })
                    .collect(),
            );
        }
        if matches!(self.kind, BentArrow | UturnArrow) {
            let [shaft, span, depth, ..] = guides? else {
                return None;
            };
            let short = w.min(h);
            let uturn = self.kind == UturnArrow;
            let half_head = short * span.clamp(0., if uturn { 0.25 } else { 0.5 });
            let thickness = (short * shaft.max(0.)).min(2. * half_head);
            let overhang = half_head - thickness / 2.;
            let points = if uturn {
                let head = (short * depth.max(0.)).min(h - thickness);
                let tip = (h * guides?[4]).clamp(head + thickness, h);
                let shoulder = tip - head;
                let inner = w - 2. * half_head + overhang;
                vec![
                    [w - 2. * half_head, shoulder],
                    [w - half_head, tip],
                    [w, shoulder],
                    [(thickness + inner) / 2., 0.],
                    [thickness / 2., h],
                ]
            } else {
                let head = short * depth.clamp(0., 0.5);
                vec![
                    [w - head, 0.],
                    [w - head, 2. * half_head],
                    [thickness / 2., h],
                    [w, half_head],
                ]
            };
            return Some(
                points
                    .into_iter()
                    .map(|[x, y]| [x / w - 0.5, y / h - 0.5])
                    .collect(),
            );
        }
        if matches!(
            self.kind,
            QuadArrow | LeftRightArrowCallout | UpDownArrowCallout | QuadArrowCallout
        ) {
            return Some(vec![[0., -0.5], [-0.5, 0.], [0., 0.5], [0.5, 0.]]);
        }
        if self.kind.is_arrow_callout() {
            let [_, _, head, body] = guides? else {
                return None;
            };
            let vertical = matches!(self.kind, UpArrowCallout | DownArrowCallout);
            let length = if vertical { h } else { w };
            let head = (w.min(h) * head.max(0.)).min(length);
            let body = (length * body.max(0.)).min(length - head) / length;
            let (top_bottom, left_right) = match self.kind {
                RightArrowCallout => (body / 2. - 0.5, 0.),
                LeftArrowCallout => (0.5 - body / 2., 0.),
                UpArrowCallout => (0., 0.5 - body),
                DownArrowCallout => (0., body / 2. - 0.5),
                _ => unreachable!("已校验标注箭头"),
            };
            return Some(vec![
                [top_bottom, -0.5],
                [-0.5, left_right],
                [top_bottom, 0.5],
                [0.5, left_right],
            ]);
        }
        if let [shaft, width, depth] = guides? {
            let short = w.min(h);
            if self.kind == BentUpArrow {
                let thickness = short * shaft.clamp(0., 0.5);
                let span = short * width.clamp(0., 0.5);
                let head = short * depth.clamp(0., 0.5);
                let head_x = w - span;
                let outer = head_x + thickness / 2.;
                return Some(
                    [
                        [head_x, 0.],
                        [w - 2. * span, head],
                        [0., h - thickness / 2.],
                        [outer / 2., h],
                        [outer, (head + h) / 2.],
                        [w, head],
                    ]
                    .into_iter()
                    .map(|[x, y]| [x / w - 0.5, y / h - 0.5])
                    .collect(),
                );
            }
            let head = width.clamp(0., 0.5);
            let span = short * head;
            let neck = short * (shaft / 2.).clamp(0., head);
            let y = h - span;
            let ports = match self.kind {
                LeftRightUpArrow => vec![[w / 2., 0.], [0., y], [w / 2., y + neck], [w, y]],
                LeftUpArrow => {
                    let x = w - span;
                    let tip = short * depth.clamp(0., 1. - 2. * head);
                    vec![
                        [x, 0.],
                        [w - 2. * span, tip],
                        [tip, h - 2. * span],
                        [0., y],
                        [tip, h],
                        [(tip + x + neck) / 2., y + neck],
                        [x + neck, (tip + y + neck) / 2.],
                        [w, tip],
                    ]
                }
                _ => return None,
            };
            return Some(
                ports
                    .into_iter()
                    .map(|[x, y]| [x / w - 0.5, y / h - 0.5])
                    .collect(),
            );
        }
        if let [depth] = guides? {
            let head = (w.min(h) * depth.max(0.) / w).min(1.);
            let center = -head / 2.;
            return match self.kind {
                Chevron => Some(vec![
                    [center, -0.5],
                    [head - 0.5, 0.],
                    [center, 0.5],
                    [0.5, 0.],
                ]),
                HomePlate => Some(vec![
                    [center, -0.5],
                    [-0.5, 0.],
                    [0.5 - head, 0.5],
                    [0.5, 0.],
                ]),
                Parallelogram => {
                    let side = (0.5 / head).min(1.);
                    Some(vec![
                        [0., 0.5 - side],
                        [-center, -0.5],
                        [0.5 + center, 0.],
                        [center, 0.5],
                        [0., side - 0.5],
                        [-0.5 - center, 0.],
                    ])
                }
                Trapezoid => {
                    let inset = head.min(0.5) / 2.;
                    Some(vec![
                        [0., -0.5],
                        [inset - 0.5, 0.],
                        [0., 0.5],
                        [0.5 - inset, 0.],
                    ])
                }
                _ => None,
            };
        }
        let [shaft, depth] = guides? else { return None };
        let horizontal = matches!(
            self.kind,
            LeftArrow | RightArrow | LeftRightArrow | NotchedRightArrow | StripedRightArrow
        );
        let length = if horizontal { w } else { h };
        let double = matches!(
            self.kind,
            GeometryKind::LeftRightArrow | GeometryKind::UpDownArrow
        );
        let limit = if double {
            0.5
        } else if self.kind == StripedRightArrow {
            27. / 32.
        } else {
            1.
        };
        let head = (w.min(h) * depth.max(0.) / length).min(limit);
        let neck = shaft.clamp(0., 1.) / 2.;
        let inside = head - 0.5;
        let outside = -inside;
        // 按 DrawingML 的原生连接点顺序返回，连接索引也会写入 PPTX。
        Some(match self.kind {
            RightArrow | StripedRightArrow => {
                vec![[outside, -0.5], [-0.5, 0.], [outside, 0.5], [0.5, 0.]]
            }
            NotchedRightArrow => vec![
                [outside, -0.5],
                [head * (neck * 2.) - 0.5, 0.],
                [outside, 0.5],
                [0.5, 0.],
            ],
            LeftArrow => vec![[inside, -0.5], [-0.5, 0.], [inside, 0.5], [0.5, 0.]],
            UpArrow => vec![[0., -0.5], [-0.5, inside], [0., 0.5], [0.5, inside]],
            DownArrow => vec![[0., -0.5], [-0.5, outside], [0., 0.5], [0.5, outside]],
            LeftRightArrow => vec![
                [0.5, 0.],
                [outside, 0.5],
                [inside, 0.5],
                [-0.5, 0.],
                [inside, -0.5],
                [outside, -0.5],
            ],
            UpDownArrow => vec![
                [0., -0.5],
                [-0.5, inside],
                [-neck, 0.],
                [-0.5, outside],
                [0., 0.5],
                [0.5, outside],
                [neck, 0.],
                [0.5, inside],
            ],
            _ => return None,
        })
    }
    pub fn new(kind: GeometryKind) -> Self {
        Self {
            kind,
            custom: None,
            outer_shadow: None,
            fill: (!kind.is_connector()
                && !matches!(
                    kind,
                    GeometryKind::Arc
                        | GeometryKind::LineInv
                        | GeometryKind::LeftBrace
                        | GeometryKind::RightBrace
                        | GeometryKind::LeftBracket
                        | GeometryKind::RightBracket
                        | GeometryKind::BracePair
                        | GeometryKind::BracketPair
                ))
            .then(|| "#3C78BD".into()),
            line: Some("#285683".into()),
            line_width: 2.,
            fill_opacity: 1.,
            line_opacity: 1.,
            fill_binding: None,
            fill_gradient: None,
            fill_pattern: None,
            inherits_fill: false,
            fill_group: None,
            picture_fill: None,
            line_binding: None,
            line_gradient: None,
            line_dash: LineDash::Solid,
            line_dash_pattern: None,
            line_cap: LineCap::Flat,
            line_compound: LineCompound::Single,
            line_join: LineJoin::Miter,
            line_alignment: LineAlignment::Center,
            line_miter_limit: None,
            flip_h: false,
            flip_v: false,
            has_text: kind.has_text_region(),
            text_body: kind.has_text_region().then_some(ShapeTextBody {
                insets: [9.6, 4.8, 9.6, 4.8],
                anchor: TextBodyAnchor::Center,
                orientation: TextBodyOrientation::default(),
                rotation: 0,
                upright: false,
                anchor_center: false,
                edge_paragraph_spacing: false,
                overflow: ShapeTextOverflow::default(),
                wrap: true,
                auto_fit: None,
                columns: ShapeTextColumns::default(),
            }),
            arrows: kind.is_connector().then_some([ArrowEnd::default(); 2]),
            route: kind.default_guides(),
            preset_scale: kind.preset_scale(),
        }
    }
    pub fn fill_style(&self) -> FillStyle {
        if let Some(pattern) = &self.fill_pattern {
            return FillStyle::Pattern(pattern.clone());
        }
        FillStyle::Paint(Paint {
            color: self.fill.clone(),
            opacity: self.fill_opacity,
            binding: self.fill_binding.clone(),
            gradient: self.fill_gradient.clone(),
        })
    }
    pub fn stroke_style(&self) -> Stroke {
        Stroke {
            paint: Paint {
                color: self.line.clone(),
                opacity: self.line_opacity,
                binding: self.line_binding.clone(),
                gradient: self.line_gradient.clone(),
            },
            width: self.line_width,
            dash: self.line_dash,
            dash_pattern: self.line_dash_pattern.clone(),
            cap: self.line_cap,
            compound: self.line_compound,
            join: self.line_join,
            alignment: self.line_alignment,
            miter_limit: self.line_miter_limit,
        }
    }
    pub fn set_fill(&mut self, fill: impl Into<FillStyle>) {
        let (paint, pattern) = match fill.into() {
            FillStyle::Paint(paint) => (paint, None),
            FillStyle::Pattern(pattern) => (Paint::default(), Some(pattern)),
        };
        self.fill = paint.color;
        self.fill_opacity = paint.opacity;
        self.fill_binding = paint.binding;
        self.fill_gradient = paint.gradient;
        self.fill_pattern = pattern;
    }
    pub fn set_stroke(&mut self, line: Stroke) {
        self.line = line.paint.color;
        self.line_opacity = line.paint.opacity;
        self.line_binding = line.paint.binding;
        self.line_gradient = line.paint.gradient;
        self.line_width = line.width;
        self.line_dash = line.dash;
        self.line_dash_pattern = line.dash_pattern;
        self.line_cap = line.cap;
        self.line_compound = line.compound;
        self.line_join = line.join;
        self.line_alignment = line.alignment;
        self.line_miter_limit = line.miter_limit;
    }
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct Paint {
    pub color: Option<String>,
    pub opacity: f64,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub binding: Option<PaintBinding>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub gradient: Option<Gradient>,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PatternFill {
    pub preset: String,
    pub foreground: Paint,
    pub background: Paint,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct BackgroundOverlay {
    pub mode: BackgroundBlend,
    pub color: String,
    pub opacity: f64,
    #[serde(
        rename = "afterInnerShadow",
        default,
        skip_serializing_if = "std::ops::Not::not"
    )]
    pub after_inner_shadow: bool,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub binding: Option<PaintBinding>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub gradient: Option<Gradient>,
}

#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
#[serde(tag = "mode", rename_all = "camelCase")]
pub enum TemplateOverlay {
    #[default]
    Disabled,
    Enabled {
        overlay: BackgroundOverlay,
    },
}

impl TemplateOverlay {
    pub(crate) fn stored(&self) -> Self {
        let mut value = self.clone();
        if let Self::Enabled { overlay } = &mut value {
            if overlay.binding.is_some() {
                overlay.color = "#000000".into();
            }
            if let Some(gradient) = &mut overlay.gradient {
                gradient.clear_resolved_colors();
            }
        }
        value
    }

    pub(crate) fn apply(&mut self, edit: BackgroundOverlayEdit) -> Result<()> {
        if edit.enabled == Some(false) {
            anyhow::ensure!(
                edit.mode.is_none()
                    && edit.color.is_none()
                    && edit.opacity.is_none()
                    && edit.gradient.is_none(),
                "关闭背景混色时不能同时设置参数"
            );
            *self = Self::Disabled;
            return Ok(());
        }
        let mut overlay = match self {
            Self::Enabled { overlay } => overlay.clone(),
            Self::Disabled => BackgroundOverlay {
                mode: BackgroundBlend::Multiply,
                color: "#000000".into(),
                opacity: 0.5,
                after_inner_shadow: false,
                binding: None,
                gradient: None,
            },
        };
        if let Some(mode) = edit.mode {
            overlay.mode = mode;
        }
        if let Some(color) = edit.color {
            anyhow::ensure!(edit.gradient.is_none(), "请选择纯色或渐变混色");
            overlay.color = crate::pptx::text_rgb(&color)?;
            overlay.binding = None;
            overlay.gradient = None;
        }
        if let Some(mut gradient) = edit.gradient {
            anyhow::ensure!(edit.opacity.is_none(), "请使用各渐变色标的不透明度");
            gradient.normalize_with_linear_tile(true)?;
            overlay.color = "#000000".into();
            overlay.opacity = 1.;
            overlay.binding = None;
            overlay.gradient = Some(gradient);
        }
        if let Some(opacity) = edit.opacity {
            anyhow::ensure!(overlay.gradient.is_none(), "请使用各渐变色标的不透明度");
            anyhow::ensure!(
                (0. ..=1.).contains(&opacity),
                "背景混色不透明度必须在 0% 到 100% 之间"
            );
            overlay.opacity = (opacity * 100000.).round() / 100000.;
        }
        *self = Self::Enabled { overlay };
        Ok(())
    }
}

#[derive(Debug, Default, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct BackgroundOverlayEdit {
    pub enabled: Option<bool>,
    pub mode: Option<BackgroundBlend>,
    pub color: Option<String>,
    pub opacity: Option<f64>,
    pub gradient: Option<Gradient>,
}
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct BackgroundGlow {
    pub radius: f64,
    pub paint: Paint,
    #[serde(
        default,
        rename = "afterBlur",
        skip_serializing_if = "std::ops::Not::not"
    )]
    pub after_blur: bool,
    #[serde(
        default,
        rename = "castsShadow",
        skip_serializing_if = "std::ops::Not::not"
    )]
    pub casts_shadow: bool,
    #[serde(
        default,
        rename = "afterOuterShadow",
        skip_serializing_if = "std::ops::Not::not"
    )]
    pub after_outer_shadow: bool,
}

#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
#[serde(tag = "mode", rename_all = "camelCase")]
pub enum TemplateGlow {
    #[default]
    Disabled,
    Enabled {
        glow: BackgroundGlow,
    },
}

impl TemplateGlow {
    pub(crate) fn stored(&self) -> Self {
        let mut value = self.clone();
        if let Self::Enabled { glow } = &mut value {
            glow.after_blur = false;
            glow.casts_shadow = false;
            glow.after_outer_shadow = false;
            if glow.paint.binding.is_some() {
                glow.paint.color = None;
            }
        }
        value
    }

    pub(crate) fn apply(&mut self, edit: BackgroundGlowEdit) -> Result<()> {
        if edit.enabled == Some(false) {
            anyhow::ensure!(
                edit.radius.is_none() && edit.color.is_none() && edit.opacity.is_none(),
                "关闭发光时不能同时设置参数"
            );
            *self = Self::Disabled;
            return Ok(());
        }
        let mut glow = match self {
            Self::Enabled { glow } => glow.clone(),
            Self::Disabled => BackgroundGlow {
                radius: 8.,
                after_blur: false,
                casts_shadow: false,
                after_outer_shadow: false,
                paint: Paint {
                    color: Some("#FFFFFF".into()),
                    opacity: 0.6,
                    binding: None,
                    gradient: None,
                },
            },
        };
        if let Some(radius) = edit.radius {
            let emu = (radius * 9525.).round();
            anyhow::ensure!(
                (1. ..=BackgroundEdges::MAX_RADIUS * 9525.).contains(&emu),
                "发光半径超出范围"
            );
            glow.radius = emu / 9525.;
        }
        if let Some(opacity) = edit.opacity {
            anyhow::ensure!(
                (0. ..=1.).contains(&opacity),
                "发光不透明度必须在 0% 到 100% 之间"
            );
            glow.paint.opacity = (opacity * 100000.).round() / 100000.;
        }
        if let Some(color) = edit.color {
            glow.paint.color = Some(crate::pptx::text_rgb(&color)?);
            glow.paint.binding = None;
        }
        *self = Self::Enabled { glow };
        Ok(())
    }
}

#[derive(Debug, Default, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct BackgroundGlowEdit {
    pub enabled: Option<bool>,
    pub radius: Option<f64>,
    pub color: Option<String>,
    pub opacity: Option<f64>,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct BackgroundOuterShadowStyle {
    #[serde(flatten)]
    pub shadow: BackgroundShadow,
    pub scale: [f64; 2],
    pub skew: [f64; 2],
    pub anchor: [u8; 2],
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub rotate_with_shape: Option<bool>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub preset: Option<u8>,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct BackgroundReflection {
    pub blur_radius: f64,
    pub distance: f64,
    pub angle: f64,
    pub fade_angle: f64,
    pub opacity: [f64; 2],
    pub positions: [f64; 2],
    pub scale: [f64; 2],
    pub skew: [f64; 2],
    pub anchor: [u8; 2],
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub rotate_with_shape: Option<bool>,
}

#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
#[serde(tag = "mode", rename_all = "camelCase")]
pub enum TemplateReflection {
    #[default]
    Disabled,
    Enabled {
        reflection: BackgroundReflection,
    },
}

impl TemplateReflection {
    pub(crate) fn apply(&mut self, edit: BackgroundReflectionEdit) -> Result<()> {
        let changes = [
            edit.blur_radius,
            edit.distance,
            edit.angle,
            edit.fade_angle,
            edit.start_opacity,
            edit.end_opacity,
            edit.start_position,
            edit.end_position,
        ];
        if edit.enabled == Some(false) {
            ensure!(
                changes.iter().all(Option::is_none),
                "关闭背景倒影时不能同时修改其属性"
            );
            *self = Self::Disabled;
            return Ok(());
        }
        let mut reflection = match self {
            Self::Enabled { reflection } => reflection.clone(),
            Self::Disabled => BackgroundReflection {
                blur_radius: 0.,
                distance: 0.,
                angle: 0.,
                fade_angle: 90.,
                opacity: [0.65, 0.],
                positions: [0., 1.],
                scale: [1., -1.],
                skew: [0., 0.],
                anchor: [50, 50],
                rotate_with_shape: None,
            },
        };
        let [start_opacity, end_opacity] = &mut reflection.opacity;
        let [start_position, end_position] = &mut reflection.positions;
        for (index, (target, value)) in [
            (&mut reflection.blur_radius, edit.blur_radius),
            (&mut reflection.distance, edit.distance),
            (&mut reflection.angle, edit.angle),
            (&mut reflection.fade_angle, edit.fade_angle),
            (start_opacity, edit.start_opacity),
            (end_opacity, edit.end_opacity),
            (start_position, edit.start_position),
            (end_position, edit.end_position),
        ]
        .into_iter()
        .enumerate()
        {
            if let Some(value) = value {
                let encoded = match index {
                    0 | 1 => {
                        ensure!(
                            (0. ..=BackgroundEdges::MAX_RADIUS).contains(&value),
                            "背景倒影半径和距离越界"
                        );
                        (value * 9525.).round() / 9525.
                    }
                    2 | 3 => {
                        ensure!(value.is_finite(), "背景倒影角度无效");
                        (value.rem_euclid(360.) * 60000.)
                            .round()
                            .rem_euclid(21600000.)
                            / 60000.
                    }
                    _ => {
                        ensure!(
                            (0. ..=1.).contains(&value),
                            "背景倒影比例须在 0% 到 100% 之间"
                        );
                        (value * 100000.).round() / 100000.
                    }
                };
                *target = encoded;
            }
        }
        ensure!(
            reflection.positions[0] <= reflection.positions[1],
            "背景倒影起点不能在终点之后"
        );
        *self = Self::Enabled { reflection };
        Ok(())
    }
}

#[derive(Debug, Default, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct BackgroundReflectionEdit {
    pub enabled: Option<bool>,
    pub blur_radius: Option<f64>,
    pub distance: Option<f64>,
    pub angle: Option<f64>,
    pub fade_angle: Option<f64>,
    pub start_opacity: Option<f64>,
    pub end_opacity: Option<f64>,
    pub start_position: Option<f64>,
    pub end_position: Option<f64>,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct BackgroundOuterShadow {
    pub blur_radius: f64,
    pub offset: [f64; 2],
    pub scale: [f64; 2],
    pub skew: [f64; 2],
    pub anchor: [u8; 2],
    pub paint: Paint,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub secondary: Option<BackgroundShadowLayer>,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct BackgroundShadowLayer {
    pub offset: [f64; 2],
    pub paint: Paint,
}

impl BackgroundOuterShadowStyle {
    pub(crate) fn rendered(self) -> BackgroundOuterShadow {
        let direction = self.shadow.angle.to_radians();
        let distance = self.shadow.distance;
        let offset = [distance * direction.cos(), distance * direction.sin()];
        let secondary = match self.preset {
            Some(13) => Some(2.),
            Some(17 | 18) => Some(-1.),
            _ => None,
        }
        .and_then(|factor| {
            let rgb = self.shadow.color.strip_prefix('#')?;
            let channel = |index| {
                u8::from_str_radix(rgb.get(index..index + 2)?, 16)
                    .ok()
                    .map(|value| value.saturating_add(102))
            };
            let (r, g, b) = (channel(0)?, channel(2)?, channel(4)?);
            Some(BackgroundShadowLayer {
                offset: offset.map(|component| component * factor),
                paint: Paint {
                    color: Some(format!("#{r:02X}{g:02X}{b:02X}")),
                    opacity: self.shadow.opacity,
                    ..Paint::default()
                },
            })
        });
        BackgroundOuterShadow {
            blur_radius: self.shadow.blur_radius,
            offset,
            scale: self.scale,
            skew: self.skew,
            anchor: self.anchor,
            paint: Paint {
                color: Some(self.shadow.color),
                opacity: self.shadow.opacity,
                binding: self.shadow.binding,
                gradient: None,
            },
            secondary,
        }
    }
}

#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
#[serde(tag = "mode", rename_all = "camelCase")]
pub enum TemplateOuterShadow {
    #[default]
    Disabled,
    Enabled {
        shadow: BackgroundOuterShadowStyle,
    },
}

impl TemplateOuterShadow {
    pub(crate) fn stored(&self) -> Self {
        let mut value = self.clone();
        if let Self::Enabled { shadow } = &mut value {
            shadow.shadow.clear_resolved_color();
        }
        value
    }

    pub(crate) fn apply(&mut self, edit: BackgroundShadowEdit) -> Result<()> {
        if edit.enabled == Some(false) {
            edit.check_disable()?;
            *self = Self::Disabled;
            return Ok(());
        }
        let mut shadow = match self {
            Self::Enabled { shadow } => shadow.clone(),
            Self::Disabled => BackgroundOuterShadowStyle {
                shadow: BackgroundShadow::default(),
                scale: [1., 1.],
                skew: [0., 0.],
                anchor: [50, 100],
                rotate_with_shape: None,
                preset: None,
            },
        };
        shadow.shadow.apply(edit)?;
        if shadow.shadow.blur_radius != 0. {
            ensure!(
                !matches!(shadow.preset, Some(13 | 17 | 18)),
                "双层预设外阴影不支持模糊"
            );
            shadow.preset = None;
        }
        *self = Self::Enabled { shadow };
        Ok(())
    }
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct BackgroundShadow {
    pub blur_radius: f64,
    pub distance: f64,
    pub angle: f64,
    pub color: String,
    pub opacity: f64,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub binding: Option<PaintBinding>,
}

#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
#[serde(tag = "mode", rename_all = "camelCase")]
pub enum TemplateShadow {
    #[default]
    Disabled,
    Enabled {
        shadow: BackgroundShadow,
    },
}

impl TemplateShadow {
    pub(crate) fn stored(&self) -> Self {
        let mut value = self.clone();
        if let Self::Enabled { shadow } = &mut value {
            shadow.clear_resolved_color();
        }
        value
    }

    pub(crate) fn apply(&mut self, edit: BackgroundShadowEdit) -> Result<()> {
        if edit.enabled == Some(false) {
            edit.check_disable()?;
            *self = Self::Disabled;
            return Ok(());
        }
        let mut shadow = match self {
            Self::Enabled { shadow } => shadow.clone(),
            Self::Disabled => BackgroundShadow::default(),
        };
        shadow.apply(edit)?;
        *self = Self::Enabled { shadow };
        Ok(())
    }
}

impl Default for BackgroundShadow {
    fn default() -> Self {
        Self {
            blur_radius: 4.,
            distance: 4.,
            angle: 45.,
            color: "#000000".into(),
            opacity: 0.5,
            binding: None,
        }
    }
}

impl BackgroundShadow {
    fn clear_resolved_color(&mut self) {
        if self.binding.is_some() {
            self.color = "#000000".into();
        }
    }

    fn apply(&mut self, edit: BackgroundShadowEdit) -> Result<()> {
        for (current, supplied) in [
            (&mut self.blur_radius, edit.blur_radius),
            (&mut self.distance, edit.distance),
        ] {
            if let Some(value) = supplied {
                anyhow::ensure!(
                    (0. ..=BackgroundEdges::MAX_RADIUS).contains(&value),
                    "阴影距离或模糊半径超出范围"
                );
                *current = (value * 9525.).round() / 9525.;
            }
        }
        if let Some(angle) = edit.angle {
            anyhow::ensure!(angle.is_finite(), "阴影角度无效");
            self.angle = ((angle.rem_euclid(360.) * 60000.).round() / 60000.).rem_euclid(360.);
        }
        if let Some(opacity) = edit.opacity {
            anyhow::ensure!(
                (0. ..=1.).contains(&opacity),
                "阴影不透明度必须在 0% 到 100% 之间"
            );
            self.opacity = (opacity * 100000.).round() / 100000.;
        }
        if let Some(color) = edit.color {
            self.color = crate::pptx::text_rgb(&color)?;
            self.binding = None;
        }
        Ok(())
    }
}

#[derive(Debug, Default, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct BackgroundShadowEdit {
    pub enabled: Option<bool>,
    pub blur_radius: Option<f64>,
    pub distance: Option<f64>,
    pub angle: Option<f64>,
    pub color: Option<String>,
    pub opacity: Option<f64>,
}
impl BackgroundShadowEdit {
    fn check_disable(&self) -> Result<()> {
        anyhow::ensure!(
            self.blur_radius.is_none()
                && self.distance.is_none()
                && self.angle.is_none()
                && self.color.is_none()
                && self.opacity.is_none(),
            "关闭阴影时不能同时设置参数"
        );
        Ok(())
    }
}

#[derive(Debug, Clone, Copy, Default, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct BackgroundEdges {
    pub blur_radius: f64,
    pub soft_edge_radius: f64,
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    pub blur_before_soft_edge: bool,
}

impl BackgroundEdges {
    pub const MAX_RADIUS: f64 = 27273042316900. / 9525.;

    pub fn is_empty(&self) -> bool {
        self.blur_radius == 0. && self.soft_edge_radius == 0.
    }

    pub fn apply(&mut self, edit: BackgroundEdgeEdit) -> Result<()> {
        for (next, value) in [
            (&mut self.blur_radius, edit.blur_radius),
            (&mut self.soft_edge_radius, edit.soft_edge_radius),
        ] {
            if let Some(value) = value {
                anyhow::ensure!(
                    (0. ..=Self::MAX_RADIUS).contains(&value),
                    "背景特效半径超出范围"
                );
                *next = (value * 9525.).round() / 9525.;
            }
        }
        Ok(())
    }
}

#[derive(Debug, Default, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct BackgroundEdgeEdit {
    pub blur_radius: Option<f64>,
    pub soft_edge_radius: Option<f64>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum BackgroundBlend {
    Darken,
    Lighten,
    #[serde(alias = "mult")]
    Multiply,
    #[serde(alias = "over")]
    Overlay,
    Screen,
}

pub(crate) const PATTERN_PRESETS: &str = include_str!("../pattern-presets.json");

impl Default for PatternFill {
    fn default() -> Self {
        let paint = |color: &str| Paint {
            color: Some(color.into()),
            opacity: 1.,
            ..Paint::default()
        };
        Self {
            preset: "pct5".into(),
            foreground: paint("#000000"),
            background: paint("#FFFFFF"),
        }
    }
}

impl PatternFill {
    pub(crate) fn normalize(&mut self) -> anyhow::Result<()> {
        #[derive(Deserialize)]
        struct Preset {
            preset: String,
        }
        static PRESETS: std::sync::OnceLock<Vec<Preset>> = std::sync::OnceLock::new();
        let preset = PRESETS
            .get_or_init(|| serde_json::from_str(PATTERN_PRESETS).expect("valid pattern catalog"))
            .iter()
            .find(|item| item.preset.eq_ignore_ascii_case(&self.preset))
            .ok_or_else(|| anyhow::anyhow!("未知背景图案 {}", self.preset))?;
        self.preset.clone_from(&preset.preset);
        for paint in [&mut self.foreground, &mut self.background] {
            anyhow::ensure!(paint.gradient.is_none(), "图案颜色不能使用渐变");
            anyhow::ensure!((0. ..=1.).contains(&paint.opacity), "图案颜色不透明度无效");
            paint.color = Some(crate::pptx::text_rgb(
                paint.color.as_deref().unwrap_or("#000000"),
            )?);
        }
        Ok(())
    }
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Gradient {
    pub angle: f64,
    pub scaled: bool,
    pub rotate_with_shape: bool,
    pub stops: Vec<GradientStop>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub path: Option<GradientPath>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub tile: Option<GradientTile>,
}

#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum TileFlip {
    #[default]
    None,
    X,
    Y,
    Xy,
}

impl TileFlip {
    pub fn name(self) -> &'static str {
        match self {
            Self::None => "none",
            Self::X => "x",
            Self::Y => "y",
            Self::Xy => "xy",
        }
    }
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct GradientTile {
    pub insets: [f64; 4],
    #[serde(default)]
    pub flip: TileFlip,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum GradientPathKind {
    Circle,
    Rect,
    Shape,
}
impl GradientPathKind {
    pub fn name(self) -> &'static str {
        match self {
            Self::Circle => "circle",
            Self::Rect => "rect",
            Self::Shape => "shape",
        }
    }
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct GradientPath {
    pub kind: GradientPathKind,
    pub insets: [f64; 4],
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct GradientStop {
    pub position: f64,
    pub color: String,
    pub opacity: f64,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub binding: Option<PaintBinding>,
}

impl Gradient {
    pub(crate) fn clear_resolved_colors(&mut self) {
        for stop in &mut self.stops {
            if stop.binding.is_some() {
                stop.color = "#000000".into();
            }
        }
    }

    pub fn normalize(&mut self) -> Result<()> {
        self.normalize_with_linear_tile(false)
    }

    pub(crate) fn normalize_with_linear_tile(&mut self, allow_linear_tile: bool) -> Result<()> {
        anyhow::ensure!(self.angle.is_finite(), "渐变角度须为有限数值");
        let units = 60000.;
        self.angle = ((self.angle.rem_euclid(360.) * units).round() / units).rem_euclid(360.);
        if let Some(path) = &mut self.path {
            let [left, top, right, bottom] = path.insets;
            anyhow::ensure!(
                path.insets.iter().all(|v| (0. ..=1.).contains(v))
                    && left + right <= 1.
                    && top + bottom <= 1.,
                "渐变焦点矩形超出范围"
            );
            let step = 100000.;
            for [start, end] in [[0, 2], [1, 3]] {
                let first = (path.insets[start] * step).round();
                let last = (path.insets[end] * step).round().min(step - first);
                path.insets[start] = first / step;
                path.insets[end] = last / step;
            }
            self.angle = 0.;
            self.scaled = true;
        }
        if let Some(tile) = &mut self.tile {
            anyhow::ensure!(
                self.path.is_some() || allow_linear_tile,
                "平铺只支持路径渐变"
            );
            let limit = f64::from(i32::MAX);
            let units = tile.insets.map(|inset| (inset * 100000.).round());
            anyhow::ensure!(
                units.iter().all(|value| (-limit..=limit).contains(value))
                    && units[0] + units[2] < 100000.
                    && units[1] + units[3] < 100000.,
                "渐变平铺矩形须有正的宽高"
            );
            tile.insets = units.map(|value| value / 100000.);
            if tile.insets == [0.; 4] && tile.flip == TileFlip::None {
                self.tile = None;
            }
        }
        anyhow::ensure!(
            (2..=64).contains(&self.stops.len()),
            "渐变须有 2 至 64 个色标"
        );
        for stop in &mut self.stops {
            anyhow::ensure!((0. ..=1.).contains(&stop.position), "色标位置超出范围");
            let mut paint = Paint {
                color: Some(stop.color.clone()),
                opacity: stop.opacity,
                binding: stop.binding.clone(),
                gradient: None,
            };
            paint.normalize()?;
            stop.color = paint.color.unwrap();
            stop.opacity = paint.opacity;
            stop.position = (stop.position * 100000.).round() / 100000.;
        }
        self.stops.sort_by(|a, b| a.position.total_cmp(&b.position));
        Ok(())
    }
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum PaintBinding {
    Scheme { name: String, tones: Vec<Tone> },
    Direct { model: String, attributes: Vec<(String, String)>, tones: Vec<Tone> },
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum Tone {
    Tint(u32),
    Shade(u32),
    Transform { name: String, value: Option<i32> },
}
impl Default for Paint {
    fn default() -> Self {
        Self {
            color: None,
            opacity: 1.,
            binding: None,
            gradient: None,
        }
    }
}
impl Paint {
    pub fn normalize(&mut self) -> Result<()> {
        self.normalize_with_linear_tile(false)
    }

    fn normalize_with_linear_tile(&mut self, allow_linear_tile: bool) -> Result<()> {
        if let Some(gradient) = &mut self.gradient {
            gradient.normalize_with_linear_tile(allow_linear_tile)?;
            self.color = None;
            self.binding = None;
            self.opacity = 1.;
            return Ok(());
        }
        if let Some(color) = &mut self.color {
            let hex = color.strip_prefix('#').unwrap_or(color);
            anyhow::ensure!(
                hex.len() == 6 && hex.bytes().all(|byte| byte.is_ascii_hexdigit()),
                "颜色须为六位 RGB"
            );
            *color = format!("#{}", hex.to_ascii_uppercase());
            anyhow::ensure!(
                (0. ..=1.).contains(&self.opacity),
                "不透明度须在 0 到 1 之间"
            );
            let scale = 100000.;
            self.opacity = (self.opacity * scale).round() / scale;
        } else {
            self.opacity = 1.;
            self.binding = None;
        }
        if let Some(binding) = &mut self.binding {
            anyhow::ensure!(
                crate::pptx::drawing_color::valid_binding(binding),
                "无效的主题色绑定"
            );
            crate::pptx::drawing_color::normalize_opacity(binding, self.opacity);
        }
        Ok(())
    }
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct Stroke {
    #[serde(flatten)]
    pub paint: Paint,
    pub width: f64,
    pub dash: LineDash,
    #[serde(
        default,
        skip_serializing_if = "Option::is_none",
        rename = "dashPattern"
    )]
    pub dash_pattern: Option<Vec<[f64; 2]>>,
    pub cap: LineCap,
    #[serde(default, skip_serializing_if = "is_default")]
    pub compound: LineCompound,
    #[serde(default, skip_serializing_if = "is_default")]
    pub join: LineJoin,
    #[serde(default, skip_serializing_if = "is_default")]
    pub alignment: LineAlignment,
    #[serde(
        default,
        skip_serializing_if = "Option::is_none",
        rename = "miterLimit"
    )]
    pub miter_limit: Option<f64>,
}

fn is_default<T: Default + PartialEq>(value: &T) -> bool {
    *value == T::default()
}

impl Stroke {
    pub fn normalize(&mut self) -> Result<()> {
        if let Some(pattern) = &mut self.dash_pattern {
            normalize_dash_pattern(pattern)?;
            self.dash = LineDash::Solid;
        }
        self.paint.normalize()?;
        anyhow::ensure!((0. ..=2112.).contains(&self.width), "描边宽度超出范围");
        self.width = (self.width * 9525.).round() / 9525.;
        if let Some(limit) = &mut self.miter_limit {
            anyhow::ensure!((0. ..=32767.).contains(limit), "斜接限制超出范围");
            let units = 100000.;
            *limit = (*limit * units).round() / units;
        }
        if self.join != LineJoin::Miter {
            self.miter_limit = None;
        }
        Ok(())
    }
}

pub fn normalize_dash_pattern(pattern: &mut [[f64; 2]]) -> Result<()> {
    anyhow::ensure!(
        (1..=32).contains(&pattern.len()),
        "自定义虚线需要 1 至 32 组线段和间隔"
    );
    for pair in pattern {
        for length in pair.iter_mut() {
            anyhow::ensure!((0. ..=21474.83647).contains(length), "虚线长度超出范围");
            *length = (*length * 100000.).round() / 100000.;
        }
        anyhow::ensure!(pair[0] > 0. || pair[1] > 0., "线段和间隔不能同时为零");
    }
    Ok(())
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum LineCompound {
    #[default]
    Single,
    Double,
    ThickThin,
    ThinThick,
    Triple,
}
impl LineCompound {
    pub fn parse(value: &str) -> Result<Self> {
        match value.to_ascii_lowercase().as_str() {
            "sng" | "single" => Ok(Self::Single),
            "dbl" | "double" => Ok(Self::Double),
            "thickthin" => Ok(Self::ThickThin),
            "thinthick" => Ok(Self::ThinThick),
            "tri" | "triple" => Ok(Self::Triple),
            _ => bail!("未知的复合描边 {value}"),
        }
    }
    pub fn native_name(self) -> &'static str {
        match self {
            Self::Single => "sng",
            Self::Double => "dbl",
            Self::ThickThin => "thickThin",
            Self::ThinThick => "thinThick",
            Self::Triple => "tri",
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Default, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum LineJoin {
    #[default]
    Miter,
    Bevel,
    Round,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Default, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum LineAlignment {
    #[default]
    Center,
    Inset,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum LineDash {
    #[default]
    Solid,
    SysDash,
    SysDot,
    SysDashDot,
    SysDashDotDot,
    Dot,
    Dash,
    LgDash,
    DashDot,
    LgDashDot,
    LgDashDotDot,
}
impl LineDash {
    pub fn parse(value: &str) -> Result<Self> {
        let dash = match value.to_ascii_lowercase().as_str() {
            "solid" => Self::Solid,
            "dot" => Self::Dot,
            "dash" => Self::Dash,
            "dashdot" => Self::DashDot,
            "lgdash" | "longdash" => Self::LgDash,
            "lgdashdot" | "longdashdot" => Self::LgDashDot,
            "lgdashdotdot" | "longdashdotdot" => Self::LgDashDotDot,
            "sysdash" => Self::SysDash,
            "sysdot" => Self::SysDot,
            "sysdashdot" => Self::SysDashDot,
            "sysdashdotdot" => Self::SysDashDotDot,
            _ => bail!("未知的描边线型 {value}"),
        };
        Ok(dash)
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Default, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum LineCap {
    Round,
    Square,
    #[default]
    Flat,
}

#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum ArrowKind {
    #[default]
    None,
    Triangle,
    Stealth,
    Diamond,
    Oval,
    Arrow,
}

#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum ArrowSize {
    Sm,
    #[default]
    Med,
    Lg,
}

#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Serialize, Deserialize)]
pub struct ArrowEnd {
    pub kind: ArrowKind,
    pub width: ArrowSize,
    pub length: ArrowSize,
}
impl ArrowEnd {
    pub fn edited(mut self, value: &str) -> Result<Self> {
        let mut parts = value.split(',').map(str::trim);
        self.kind = Self::parse(parts.next(), self.kind)?;
        self.width = Self::parse(parts.next(), self.width)?;
        self.length = Self::parse(parts.next(), self.length)?;
        anyhow::ensure!(parts.next().is_none(), "箭头参数应为 样式,宽度,长度");
        Ok(self)
    }
    pub fn parse<T: serde::de::DeserializeOwned>(value: Option<&str>, default: T) -> Result<T> {
        match value {
            Some(value) => Ok(serde_json::from_value(value.into())?),
            None => Ok(default),
        }
    }
    pub fn encode(self) -> String {
        serde_json::json!(self).to_string()
    }
}
fn serialize_plain_flow<S: serde::Serializer>(
    paragraph: &Option<TextParagraph>,
    serializer: S,
) -> Result<S::Ok, S::Error> {
    use serde::ser::SerializeMap;
    let mut fields = serializer.serialize_map(Some(if paragraph.is_some() { 2 } else { 0 }))?;
    if let Some(paragraph) = paragraph {
        fields.serialize_entry("hasPlainFlow", &true)?;
        fields.serialize_entry("plainFlow", paragraph)?;
    }
    fields.end()
}
#[derive(Debug, Clone, Serialize, PartialEq)]
pub struct Picture {
    #[serde(skip)]
    pub part: String,
    #[serde(skip)]
    pub fallback_part: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub mask: Option<PresetOutline>,
    pub mask_version: u64,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub outline: Option<Stroke>,
    pub asset: String,
    pub crop: [i32; 4],
    #[serde(skip_serializing_if = "Option::is_none")]
    pub tile: Option<PictureTile>,
    pub tile_version: u64,
    #[serde(flatten)]
    pub appearance: PictureAppearance,
    pub appearance_version: u64,
    pub version: u64,
    pub flip_h: bool,
    pub flip_v: bool,
}
impl Picture {
    pub fn new(part: String, version: u64) -> Self {
        use sha2::{Digest, Sha256};
        let asset = format!("{:x}", Sha256::digest(part.as_bytes()));
        Self {
            part,
            fallback_part: None,
            mask: None,
            mask_version: version,
            outline: None,
            asset,
            crop: [0; 4],
            tile: None,
            tile_version: version,
            appearance: PictureAppearance::default(),
            appearance_version: version,
            version,
            flip_h: false,
            flip_v: false,
        }
    }

    pub fn parse_crop(value: &str) -> Result<[i32; 4]> {
        Self::validate_crop(serde_json::from_str(value)?)
    }

    pub(crate) fn validate_crop([left, top, right, bottom]: [i32; 4]) -> Result<[i32; 4]> {
        anyhow::ensure!(
            [left, top, right, bottom]
                .into_iter()
                .all(|v| (-100000..100000).contains(&v))
                && left + right < 100000
                && top + bottom < 100000,
            "裁切后图片必须保留可见区域"
        );
        Ok([left, top, right, bottom])
    }
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct PresetOutline {
    pub kind: GeometryKind,
    pub route: Option<Vec<f64>>,
    pub preset_scale: Option<[f64; 2]>,
}

impl PresetOutline {
    pub(crate) fn new(kind: GeometryKind) -> Self {
        Self {
            kind,
            route: kind.default_guides(),
            preset_scale: kind.preset_scale(),
        }
    }

    pub(crate) fn decode_picture_mask(text: &str) -> Result<Option<Self>> {
        let outline: Option<Self> = serde_json::from_str(text)?;
        if let Some(mask) = &outline {
            anyhow::ensure!(
                !matches!(mask.kind, GeometryKind::Rect | GeometryKind::LineInv)
                    && GeometryKind::closed_preset(mask.kind.preset()).is_some(),
                "图片轮廓须为封闭图形"
            );
            anyhow::ensure!(
                mask.kind.guide_count() == mask.route.as_ref().map(Vec::len)
                    && mask.kind.preset_scale().is_some() == mask.preset_scale.is_some()
                    && mask
                        .route
                        .iter()
                        .flatten()
                        .chain(mask.preset_scale.iter().flatten())
                        .all(|n| (*n * 100000.).round().abs() <= f64::from(i32::MAX)),
                "图片轮廓调整值无效"
            );
        }
        Ok(outline)
    }

    pub(crate) fn editable_kind(preset: &str) -> Option<GeometryKind> {
        Self::editable_kinds().find(|kind| kind.preset() == preset)
    }

    pub(crate) fn editable_kinds() -> impl Iterator<Item = GeometryKind> {
        GeometryKind::closed_presets().filter(|kind| !kind.is_connector() && kind.has_text_region())
    }

    pub(crate) fn decode_shape(text: &str) -> Result<Self> {
        let outline: Self = serde_json::from_str(text)?;
        anyhow::ensure!(
            Self::editable_kind(outline.kind.preset()) == Some(outline.kind)
                && outline.kind.guide_count() == outline.route.as_ref().map(Vec::len)
                && outline.kind.preset_scale().is_some() == outline.preset_scale.is_some()
                && outline
                    .route
                    .iter()
                    .flatten()
                    .chain(outline.preset_scale.iter().flatten())
                    .all(|n| (*n * 100000.).round().abs() <= f64::from(i32::MAX)),
            "形状预设或调整点无效"
        );
        Ok(outline)
    }
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct PictureAppearance {
    pub stretch_inset: [i32; 4],
    pub image_opacity: u32,
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    pub grayscale: bool,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub bilevel_threshold: Option<u32>,
    #[serde(default)]
    pub duotone: Option<[Paint; 2]>,
    #[serde(default)]
    pub brightness: i32,
    #[serde(default)]
    pub contrast: i32,
}
impl Default for PictureAppearance {
    fn default() -> Self {
        Self {
            stretch_inset: [0; 4],
            image_opacity: 100000,
            grayscale: false,
            bilevel_threshold: None,
            duotone: None,
            brightness: 0,
            contrast: 0,
        }
    }
}
impl PictureAppearance {
    pub(crate) fn decode(text: &str) -> Result<Self> {
        serde_json::from_str::<Self>(text)?.validate()
    }

    pub(crate) fn decode_against(text: &str, previous: &Self) -> Result<Self> {
        let json: serde_json::Value = serde_json::from_str(text)?;
        let has_duotone = json.get("duotone").is_some();
        let has_brightness = json.get("brightness").is_some();
        let has_contrast = json.get("contrast").is_some();
        let mut appearance = serde_json::from_value::<Self>(json)?;
        if !has_duotone {
            appearance.duotone.clone_from(&previous.duotone);
        }
        if !has_brightness {
            appearance.brightness = previous.brightness;
        }
        if !has_contrast {
            appearance.contrast = previous.contrast;
        }
        appearance.validate()
    }

    pub(crate) fn validate(mut self) -> Result<Self> {
        Picture::validate_crop(self.stretch_inset)?;
        anyhow::ensure!(self.image_opacity <= 100000, "图片不透明度超出范围");
        anyhow::ensure!(
            (-100000..=100000).contains(&self.brightness)
                && (-100000..=100000).contains(&self.contrast),
            "图片亮度和对比度须在 -100% 到 100% 之间"
        );
        anyhow::ensure!(
            self.bilevel_threshold
                .is_none_or(|threshold| threshold <= 100000),
            "图片黑白阈值超出范围"
        );
        for color in self.duotone.iter_mut().flatten() {
            anyhow::ensure!(
                color.gradient.is_none() && color.color.is_some(),
                "图片双色端点须为实色"
            );
            color.normalize()?;
        }
        Ok(self)
    }

    pub(crate) fn edit(&self, edit: PictureAppearanceEdit) -> Result<Self> {
        anyhow::ensure!(
            !edit.clear_bilevel || edit.bilevel_threshold.is_none(),
            "不能同时设置和清除图片黑白阈值"
        );
        anyhow::ensure!(
            !edit.clear_duotone || edit.duotone.is_none(),
            "不能同时设置和清除图片双色效果"
        );
        let duotone = if let Some([dark, light]) = edit.duotone {
            let endpoint = |color: Option<String>, index: usize| {
                color
                    .map(|color| Paint {
                        color: Some(color),
                        ..Paint::default()
                    })
                    .or_else(|| {
                        self.duotone
                            .as_ref()
                            .map(|endpoints| endpoints[index].clone())
                    })
                    .context("图片双色效果需要暗部和亮部颜色")
            };
            Some([endpoint(dark, 0)?, endpoint(light, 1)?])
        } else if edit.clear_duotone {
            None
        } else {
            self.duotone.clone()
        };
        Self {
            stretch_inset: edit.stretch_inset.unwrap_or(self.stretch_inset),
            image_opacity: edit.image_opacity.unwrap_or(self.image_opacity),
            grayscale: edit.grayscale.unwrap_or(self.grayscale),
            bilevel_threshold: if edit.clear_bilevel {
                None
            } else {
                edit.bilevel_threshold.or(self.bilevel_threshold)
            },
            duotone,
            brightness: edit.brightness.unwrap_or(self.brightness),
            contrast: edit.contrast.unwrap_or(self.contrast),
        }
        .validate()
    }
}
#[derive(Debug, Default, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub(crate) struct PictureAppearanceEdit {
    stretch_inset: Option<[i32; 4]>,
    image_opacity: Option<u32>,
    grayscale: Option<bool>,
    bilevel_threshold: Option<u32>,
    #[serde(default)]
    clear_bilevel: bool,
    duotone: Option<[Option<String>; 2]>,
    #[serde(default)]
    clear_duotone: bool,
    brightness: Option<i32>,
    contrast: Option<i32>,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct BackgroundPicture {
    pub part: String,
    pub crop: [i32; 4],
    pub inset: [i32; 4],
    pub opacity: u32,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub rotate_with_shape: Option<bool>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub alpha_replacement: Option<u32>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub opacity_before_replacement: Option<u32>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub transparent_color: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub replacement_color: Option<Paint>,
    #[serde(default)]
    pub brightness: i32,
    #[serde(default)]
    pub contrast: i32,
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    pub grayscale: bool,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub duotone: Option<[Paint; 2]>,
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    pub grayscale_after_duotone: bool,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub bilevel_threshold: Option<u32>,
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    pub bilevel_before_duotone: bool,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub tile: Option<PictureTile>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub dpi: Option<u32>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub local_dpi: Option<bool>,
}

impl BackgroundPicture {
    pub(crate) fn new(part: String) -> Self {
        Self {
            part,
            crop: [0; 4],
            inset: [0; 4],
            opacity: 100000,
            rotate_with_shape: None,
            alpha_replacement: None,
            opacity_before_replacement: None,
            transparent_color: None,
            replacement_color: None,
            brightness: 0,
            contrast: 0,
            grayscale: false,
            duotone: None,
            grayscale_after_duotone: false,
            bilevel_threshold: None,
            bilevel_before_duotone: false,
            tile: None,
            dpi: None,
            local_dpi: None,
        }
    }

    pub(crate) fn view(&self) -> SlideBackgroundPicture {
        let mut image = Picture::new(self.part.clone(), 0);
        image.crop = self.crop;
        image.appearance.brightness = self.brightness;
        image.appearance.contrast = self.contrast;
        SlideBackgroundPicture {
            image,
            inset: self.inset,
            opacity: self.opacity,
            rotate_with_shape: self.rotate_with_shape,
            alpha_replacement: self.alpha_replacement,
            opacity_before_replacement: self.opacity_before_replacement,
            transparent_color: self.transparent_color.clone(),
            replacement_color: self.replacement_color.clone(),
            grayscale: self.grayscale,
            duotone: self.duotone.clone(),
            grayscale_after_duotone: self.grayscale_after_duotone,
            bilevel_threshold: self.bilevel_threshold,
            bilevel_before_duotone: self.bilevel_before_duotone,
            tile: self.tile.clone(),
        }
    }
}

#[derive(Debug, Clone, Serialize, PartialEq)]
pub struct SlideBackgroundPicture {
    #[serde(flatten)]
    pub image: Picture,
    pub inset: [i32; 4],
    pub opacity: u32,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub rotate_with_shape: Option<bool>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub alpha_replacement: Option<u32>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub opacity_before_replacement: Option<u32>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub transparent_color: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub replacement_color: Option<Paint>,
    #[serde(skip_serializing_if = "std::ops::Not::not")]
    pub grayscale: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub duotone: Option<[Paint; 2]>,
    #[serde(skip_serializing_if = "std::ops::Not::not")]
    pub grayscale_after_duotone: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub bilevel_threshold: Option<u32>,
    #[serde(skip_serializing_if = "std::ops::Not::not")]
    pub bilevel_before_duotone: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub tile: Option<PictureTile>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(default, deny_unknown_fields)]
pub struct PictureTile {
    pub scale: [u32; 2],
    pub offset: [i64; 2],
    pub alignment: RectangleAlignment,
    pub flip: TileFlip,
}

impl Default for PictureTile {
    fn default() -> Self {
        Self {
            scale: [100000; 2],
            offset: [0; 2],
            alignment: RectangleAlignment::Tl,
            flip: TileFlip::None,
        }
    }
}

impl PictureTile {
    pub(crate) fn decode(text: &str) -> Result<Option<Self>> {
        let tile: Option<Self> = serde_json::from_str(text)?;
        if let Some(tile) = &tile {
            tile.validate()?;
        }
        Ok(tile)
    }

    pub(crate) fn validate(&self) -> Result<()> {
        anyhow::ensure!(
            self.scale
                .iter()
                .all(|&value| (1..=i32::MAX as u32).contains(&value)),
            "图片平铺缩放必须大于零且在原生范围内"
        );
        anyhow::ensure!(
            self.offset
                .iter()
                .all(|value| (-27273042329600..=27273042316900).contains(value)),
            "图片平铺偏移超出原生范围"
        );
        Ok(())
    }
}

pub(crate) fn length_px(value: &str) -> Result<f64> {
    for (unit, scale) in [
        ("emu", 1. / 9525.),
        ("cm", 96. / 2.54),
        ("mm", 96. / 25.4),
        ("in", 96.),
        ("pt", 96. / 72.),
        ("pc", 16.),
        ("pi", 16.),
        ("px", 1.),
        ("", 1. / 9525.),
    ] {
        if let Some(number) = value.strip_suffix(unit) {
            return Ok(number.trim().parse::<f64>()? * scale);
        }
    }
    unreachable!()
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum RectangleAlignment {
    Tl,
    T,
    Tr,
    L,
    Ctr,
    R,
    Bl,
    B,
    Br,
}

impl RectangleAlignment {
    pub(crate) fn name(self) -> &'static str {
        match self {
            Self::Tl => "tl",
            Self::T => "t",
            Self::Tr => "tr",
            Self::L => "l",
            Self::Ctr => "ctr",
            Self::R => "r",
            Self::Bl => "bl",
            Self::B => "b",
            Self::Br => "br",
        }
    }
}
#[derive(Debug, Clone, Default, Serialize, Deserialize)]
pub struct TextParagraph {
    pub source: usize,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub source_defaults: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub end_size: Option<f64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub layout: Option<ParagraphLayout>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub tabs: Option<ParagraphTabs>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub list_style: Option<ParagraphListStyle>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub(crate) marker_size_override: Option<MarkerSize>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub(crate) marker_image_override: Option<MarkerImage>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub(crate) marker_choice_override: Option<MarkerChoiceOverride>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub(crate) indent_override: Option<ParagraphIndent>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub(crate) spacing_override: Option<ParagraphSpacing>,
    pub align: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub(crate) align_override: Option<ParagraphAlign>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub rtl: Option<bool>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub(crate) rtl_override: Option<bool>,
    pub runs: Vec<TextRun>,
}
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ParagraphListStyle {
    pub level: u8,
    pub margin_left: i32,
    pub margin_right: i32,
    pub indent: i32,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub marker: Option<ParagraphMarker>,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ParagraphMarker {
    #[serde(flatten)]
    pub kind: ParagraphMarkerKind,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub scale: Option<f64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub size: Option<f64>,
    pub font: Option<String>,
    pub color: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(tag = "kind", rename_all = "camelCase")]
pub enum ParagraphMarkerKind {
    Character { text: String },
    Numbered { scheme: String, start: Option<u32> },
    Picture { asset: String },
}

#[derive(Debug, Clone, Copy, PartialEq, Serialize, Deserialize)]
pub struct ParagraphLayout {
    pub font_size: f64,
    pub line_height: f64,
    pub space_before: f64,
    pub space_after: f64,
    #[serde(default)]
    pub relative_spacing: [Option<f64>; 3],
}
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct ParagraphTabs {
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub spacing: Option<u32>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub stops: Vec<ParagraphTab>,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct ParagraphTab(pub i32, pub TabAlignment);

#[derive(Debug, Clone, Copy, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum TabAlignment {
    Left,
    Center,
    Right,
    Decimal,
}
#[derive(Debug, Clone, Copy, PartialEq, Serialize, Deserialize)]
pub(crate) enum MarkerSize {
    FollowText,
    Percentage(u32),
    Points(u32),
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub(crate) struct MarkerImage {
    pub image: InsertedImage,
    pub set_indent: bool,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub(crate) struct MarkerChoiceOverride {
    pub choice: MarkerChoice,
    pub set_indent: bool,
    pub retained: Option<ParagraphMarker>,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub(crate) enum MarkerChoice {
    Clear,
    Character(String),
    Number { scheme: String, start: Option<u32> },
}

impl MarkerChoice {
    pub(crate) fn parse(raw: &str) -> Result<Self> {
        match raw {
            "none" => return Ok(Self::Clear),
            "bullet" => return Ok(Self::Character("•".into())),
            _ => {}
        }
        if let Some(value) = raw.strip_prefix("char:") {
            anyhow::ensure!(
                value.chars().count() == 1
                    && value.chars().all(|c| !c.is_whitespace()
                        && !c.is_control()
                        && !matches!(c, '\u{fffe}' | '\u{ffff}')),
                "请输入一个可见字符"
            );
            return Ok(Self::Character(value.into()));
        }
        let (scheme, start) = match raw.split_once(':') {
            Some((scheme, start)) => {
                let start = start.parse::<u32>().context("编号起始值无效")?;
                anyhow::ensure!(
                    (1..=32767).contains(&start),
                    "编号起始值须在 1 至 32767 之间"
                );
                (scheme, Some(start))
            }
            None => (raw, None),
        };
        let common = [
            "arabic",
            "alphaLc",
            "alphaUc",
            "romanLc",
            "romanUc",
            "thaiAlpha",
            "thaiNum",
        ];
        let supported = common.iter().any(|prefix| {
            scheme
                .strip_prefix(prefix)
                .is_some_and(|suffix| matches!(suffix, "Period" | "ParenR" | "ParenBoth"))
        }) || matches!(
            scheme,
            "arabicPlain"
                | "circleNumDbPlain"
                | "ea1ChsPlain"
                | "ea1ChsPeriod"
                | "ea1ChtPlain"
                | "ea1ChtPeriod"
                | "arabicDbPlain"
                | "arabicDbPeriod"
                | "circleNumWdWhitePlain"
                | "circleNumWdBlackPlain"
                | "ea1JpnKorPlain"
                | "ea1JpnKorPeriod"
                | "ea1JpnChsDbPeriod"
                | "arabic1Minus"
                | "arabic2Minus"
                | "hebrew2Minus"
                | "hindiAlphaPeriod"
                | "hindiAlpha1Period"
                | "hindiNumPeriod"
                | "hindiNumParenR"
        );
        anyhow::ensure!(supported, "未支持此编号格式");
        Ok(Self::Number {
            scheme: scheme.into(),
            start,
        })
    }

    pub(crate) fn kind(&self) -> Option<ParagraphMarkerKind> {
        match self {
            Self::Clear => None,
            Self::Character(text) => Some(ParagraphMarkerKind::Character { text: text.clone() }),
            Self::Number { scheme, start } => Some(ParagraphMarkerKind::Numbered {
                scheme: scheme.clone(),
                start: *start,
            }),
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Serialize, Deserialize)]
pub(crate) struct ParagraphIndent {
    pub left: i32,
    pub first: i32,
}

impl ParagraphIndent {
    pub(crate) fn parse(raw: &str) -> Result<Self> {
        let (left, first) = raw
            .split_once(',')
            .context("请输入左缩进和首行缩进，用逗号分隔")?;
        let units = |value: &str| -> Result<i32> {
            let value = length_px(value.trim())? * EMU_PER_PIXEL;
            anyhow::ensure!(
                (-51206400. ..=51206400.).contains(&value),
                "段落缩进超出 PPTX 范围"
            );
            Ok(value.round() as i32)
        };
        let (left, first) = (units(left)?, units(first)?);
        anyhow::ensure!(
            left >= 0 && left + first >= 0,
            "段落缩进不能使文字超出左边界"
        );
        Ok(Self { left, first })
    }

    pub(crate) const HANGING: Self = Self {
        left: MarkerImage::INDENT,
        first: -MarkerImage::INDENT,
    };
}

impl MarkerImage {
    pub(crate) const INDENT: i32 = 228600;

    pub(crate) fn relation_id(&self) -> String {
        format!("rId-aaw-bullet-{}", self.image.digest)
    }

    pub(crate) fn asset(&self) -> String {
        Picture::new(self.image.part(), 0).asset
    }
}

impl MarkerSize {
    pub(crate) fn parse(value: &str) -> Result<Self> {
        let value = value.trim();
        if value.eq_ignore_ascii_case("text") {
            return Ok(Self::FollowText);
        }
        let (number, percent) = if let Some(number) = value.strip_suffix('%') {
            (number, true)
        } else if let Some(number) = value.strip_suffix("pt") {
            (number, false)
        } else {
            anyhow::bail!("项目符号字号请用 text、百分比或 pt");
        };
        let number: f64 = number.trim().parse().context("项目符号字号无效")?;
        if percent {
            anyhow::ensure!(
                (25.0..=400.0).contains(&number),
                "项目符号字号须在 25% 至 400% 之间"
            );
            Ok(Self::Percentage((number * 1000.).round() as u32))
        } else {
            anyhow::ensure!(
                (1.0..=4000.0).contains(&number),
                "项目符号字号须在 1 至 4000 pt 之间"
            );
            Ok(Self::Points((number * 100.).round() as u32))
        }
    }

    pub(crate) fn display_size(self) -> (Option<f64>, Option<f64>) {
        match self {
            Self::FollowText => (Some(1.), None),
            Self::Percentage(value) => (Some(f64::from(value) / 100000.), None),
            Self::Points(value) => (None, Some(f64::from(value) / 75.)),
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Serialize, Deserialize)]
pub(crate) enum SpacingAmount {
    Percent(u32),
    Points(u32),
}

impl SpacingAmount {
    pub(crate) fn calculated(self, font_size: f64) -> (Option<f64>, f64) {
        match self {
            Self::Percent(value) => {
                let scale = 1.2 * f64::from(value) / 100_000.;
                (Some(scale), font_size * scale)
            }
            Self::Points(value) => (None, f64::from(value) / 75.),
        }
    }
}

#[derive(Debug, Clone, Copy, Default, PartialEq, Serialize, Deserialize)]
pub(crate) struct ParagraphSpacing(pub [Option<SpacingAmount>; 3]);

impl ParagraphSpacing {
    pub(crate) fn parse(raw: &str) -> Result<Self> {
        let items: Vec<_> = raw.split(',').collect();
        anyhow::ensure!(items.len() == 3, "请按行距、段前、段后填写，以逗号分隔");
        let mut edits = [None; 3];
        for (index, item) in items.into_iter().enumerate() {
            let item = item.trim();
            if item.is_empty() {
                continue;
            }
            let (number, percent) = if let Some(number) = item.strip_suffix('%') {
                (number, true)
            } else if let Some(number) = item.strip_suffix("pt") {
                (number, false)
            } else {
                anyhow::bail!("间距请使用 pt 或 %");
            };
            let number: f64 = number.trim().parse().context("间距值无效")?;
            let max = if percent { 1000. } else { 1584. };
            let scale = if percent { 1000. } else { 100. };
            anyhow::ensure!((0. ..=max).contains(&number), "间距值超出范围");
            let units = (number * scale).round() as u32;
            anyhow::ensure!(index != 0 || units > 0, "行距须大于零");
            edits[index] = Some(if percent {
                SpacingAmount::Percent(units)
            } else {
                SpacingAmount::Points(units)
            });
        }
        anyhow::ensure!(edits.iter().any(Option::is_some), "至少填写一个段落间距");
        Ok(Self(edits))
    }

    pub(crate) fn apply(self, layout: &mut ParagraphLayout) {
        for (index, (edit, target)) in self
            .0
            .into_iter()
            .zip([
                &mut layout.line_height,
                &mut layout.space_before,
                &mut layout.space_after,
            ])
            .enumerate()
        {
            if let Some(edit) = edit {
                (layout.relative_spacing[index], *target) = edit.calculated(layout.font_size);
            }
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Serialize, Deserialize)]
pub(crate) enum ParagraphAlign {
    Left,
    Center,
    Right,
    Justify,
    Distribute,
}

impl ParagraphAlign {
    pub(crate) fn parse(value: &str) -> Result<Self> {
        Ok(match value.trim().to_ascii_lowercase().as_str() {
            "left" | "l" => Self::Left,
            "center" | "ctr" => Self::Center,
            "right" | "r" => Self::Right,
            "justify" | "just" => Self::Justify,
            "distribute" | "dist" => Self::Distribute,
            _ => bail!("段落对齐应为 left、center、right、justify 或 distribute"),
        })
    }

    pub(crate) const fn native(self) -> &'static str {
        match self {
            Self::Left => "l",
            Self::Center => "ctr",
            Self::Right => "r",
            Self::Justify => "just",
            Self::Distribute => "dist",
        }
    }
}

impl TextParagraph {
    pub(crate) fn fit_font(&mut self, fallback: f64) {
        if let Some(layout) = self.layout.as_mut() {
            layout.font_size = self
                .runs
                .iter()
                .filter_map(|run| run.size)
                .reduce(f64::max)
                .or(self.end_size)
                .unwrap_or(fallback);
            for (value, scale) in [
                &mut layout.line_height,
                &mut layout.space_before,
                &mut layout.space_after,
            ]
            .into_iter()
            .zip(layout.relative_spacing)
            {
                if let Some(scale) = scale {
                    *value = layout.font_size * scale;
                }
            }
        }
    }
    pub fn version(&self) -> u64 {
        self.runs
            .iter()
            .map(|run| run.version)
            .max()
            .unwrap_or_default()
    }
    pub fn same_styled_text(&self, other: &Self) -> bool {
        self.align == other.align
            && self.rtl.unwrap_or_default() == other.rtl.unwrap_or_default()
            && self.list_style == other.list_style
            && (self.layout == other.layout || self.runs.iter().any(|run| run.text.is_empty()))
            && self.styled_chars().eq(other.styled_chars())
    }
    fn styled_chars(
        &self,
    ) -> impl Iterator<
        Item = (
            char,
            (Option<&str>, &[Option<String>; 2]),
            Option<f64>,
            (Option<&str>, Option<&Paint>),
            bool,
            bool,
            &str,
            &str,
            f64,
            f64,
            u32,
            Option<&RunOutline>,
        ),
    > {
        self.runs.iter().flat_map(|run| {
            run.text.chars().map(move |ch| {
                (
                    ch,
                    (run.font.as_deref(), &run.script_fonts),
                    run.size,
                    (run.color.as_deref(), run.highlight.as_ref()),
                    run.bold,
                    run.italic,
                    run.underline_style.as_deref().unwrap_or(if run.underline {
                        "sng"
                    } else {
                        "none"
                    }),
                    run.strike.as_deref().unwrap_or("noStrike"),
                    run.spacing.unwrap_or(0.),
                    run.baseline.unwrap_or(0.),
                    run.kern.unwrap_or(1),
                    run.outline.as_ref().filter(|outline| {
                        outline.width.is_some()
                            || outline.pattern.is_some()
                            || outline.paint.as_ref().is_some_and(|paint| {
                                paint.color.is_some() || paint.gradient.is_some()
                            })
                    }),
                )
            })
        })
    }
}
#[derive(Debug, Clone, Default, Serialize, Deserialize)]
pub struct TextRun {
    pub source: [usize; 2],
    pub text: String,
    pub version: u64,
    pub editable: bool,
    #[serde(skip)]
    pub(crate) automatic_field: Option<AutomaticField>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub(crate) date_override: Option<DateOverride>,
    pub font: Option<String>,
    #[serde(default, skip_serializing_if = "script_fonts_empty")]
    pub script_fonts: [Option<String>; 2],
    pub size: Option<f64>,
    pub color: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub highlight: Option<Paint>,
    pub bold: bool,
    pub italic: bool,
    pub underline: bool,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub underline_style: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub strike: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub spacing: Option<f64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub baseline: Option<f64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub kern: Option<u32>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub outline: Option<RunOutline>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub style_override: Option<RunStyle>,
}

#[derive(Clone, Debug)]
pub(crate) enum AutomaticField {
    SlideNumber(String),
    Date(DateField, String),
}

#[derive(Clone, Debug, Serialize, Deserialize)]
pub(crate) enum DateOverride {
    Fixed,
    Automatic {
        field: DateField,
        cache: String,
        id: [u8; 16],
    },
}

impl TextRun {
    pub(crate) fn date(&self) -> Option<&DateField> {
        match &self.date_override {
            Some(DateOverride::Fixed) => None,
            Some(DateOverride::Automatic { field, .. }) => Some(field),
            None => match &self.automatic_field {
                Some(AutomaticField::Date(field, _)) => Some(field),
                _ => None,
            },
        }
    }
}

impl AutomaticField {
    fn source_text(&self) -> &str {
        match self {
            Self::SlideNumber(text) | Self::Date(_, text) => text,
        }
    }
}
fn script_fonts_empty(fonts: &[Option<String>; 2]) -> bool {
    fonts.iter().all(Option::is_none)
}
#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
pub struct RunOutline {
    pub width: Option<u32>,
    pub paint: Option<Paint>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub pattern: Option<PatternFill>,
    #[serde(default, skip_serializing_if = "is_default")]
    pub dash: LineDash,
    #[serde(
        default,
        skip_serializing_if = "Option::is_none",
        rename = "dashPattern"
    )]
    pub dash_pattern: Option<Vec<[f64; 2]>>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub cap: Option<LineCap>,
    #[serde(default, skip_serializing_if = "is_default")]
    pub compound: LineCompound,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub join: Option<LineJoin>,
    #[serde(default, skip_serializing_if = "is_default")]
    pub alignment: LineAlignment,
    #[serde(
        default,
        skip_serializing_if = "Option::is_none",
        rename = "miterLimit"
    )]
    pub miter_limit: Option<f64>,
}
impl RunOutline {
    pub const MAX_WIDTH: u32 = 20_116_800;
}
#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
#[serde(default, deny_unknown_fields)]
pub struct RunStyle {
    #[serde(skip_serializing_if = "script_fonts_empty")]
    pub script_fonts: [Option<String>; 2],
    #[serde(skip_serializing_if = "Option::is_none")]
    pub font: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub size: Option<f64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub color: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub highlight: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub bold: Option<bool>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub italic: Option<bool>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub underline: Option<bool>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub underline_style: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub strike: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub spacing: Option<f64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub baseline: Option<f64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub kern: Option<u32>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub outline_width: Option<u32>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub outline_color: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub outline_gradient: Option<Gradient>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub outline_pattern: Option<PatternFill>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub outline_dash: Option<LineDash>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub outline_compound: Option<LineCompound>,
}
impl RunStyle {
    pub(crate) fn edits_outline(&self) -> bool {
        self.outline_width.is_some()
            || self.outline_color.is_some()
            || self.outline_gradient.is_some()
            || self.outline_pattern.is_some()
            || self.outline_dash.is_some()
            || self.outline_compound.is_some()
    }
}
#[derive(Serialize, Deserialize)]
pub struct TextFlow {
    pub active: bool,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub plain_text: Option<String>,
    pub paragraphs: Vec<TextParagraph>,
}
impl TextFlow {
    pub fn encode(mut self) -> String {
        for run in self.paragraphs.iter_mut().flat_map(|p| &mut p.runs) {
            run.version = 0;
            match &run.date_override {
                Some(DateOverride::Automatic { cache, .. }) => run.text.clone_from(cache),
                Some(DateOverride::Fixed) => (),
                None => {
                    if let Some(field) = &run.automatic_field {
                        run.text = field.source_text().into();
                    }
                }
            }
        }
        serde_json::to_string(&self).expect("文字结构可序列化")
    }
}
impl Shape {
    fn shape_text_body(&self) -> Option<&ShapeTextBody> {
        self.textbox_body
            .as_ref()
            .or_else(|| self.geometry.as_ref()?.text_body.as_ref())
            .or_else(|| self.placeholder.as_ref().map(|slot| &slot.text_body))
    }

    fn shape_text_body_mut(&mut self) -> Option<&mut ShapeTextBody> {
        self.textbox_body
            .as_mut()
            .or_else(|| self.geometry.as_mut()?.text_body.as_mut())
            .or_else(|| self.placeholder.as_mut().map(|slot| &mut slot.text_body))
    }

    pub(crate) fn text_auto_fit(&self) -> Option<ShapeTextAutoFit> {
        self.shape_text_body()?.auto_fit
    }

    pub(crate) fn set_text_auto_fit(&mut self, fit: ShapeTextAutoFit) {
        self.shape_text_body_mut()
            .expect("已校验文字适配目标")
            .auto_fit = Some(fit);
    }

    pub(crate) fn text_columns(&self) -> Option<ShapeTextColumns> {
        if self.cell.is_some() || self.text_orientation().is_none() {
            return None;
        }
        Some(self.shape_text_body()?.columns)
    }

    pub(crate) fn set_text_columns(&mut self, columns: ShapeTextColumns, version: u64) {
        self.shape_text_body_mut().expect("已校验分栏目标").columns = columns;
        self.text_columns_version = version;
    }

    fn editable_shape_text_body(&self) -> Option<&ShapeTextBody> {
        if self.cell.is_some() || self.placeholder.is_some() || self.text_orientation().is_none() {
            return None;
        }
        self.shape_text_body()
    }

    pub(crate) fn text_rotation(&self) -> Option<i32> {
        Some(self.editable_shape_text_body()?.rotation)
    }

    pub(crate) fn text_upright(&self) -> Option<bool> {
        Some(self.editable_shape_text_body()?.upright)
    }

    pub(crate) fn text_anchor_center(&self) -> Option<bool> {
        Some(self.editable_shape_text_body()?.anchor_center)
    }

    pub(crate) fn text_edge_paragraph_spacing(&self) -> Option<bool> {
        Some(self.editable_shape_text_body()?.edge_paragraph_spacing)
    }

    pub(crate) fn text_overflow(&self) -> Option<ShapeTextOverflow> {
        Some(self.editable_shape_text_body()?.overflow)
    }

    pub(crate) fn set_text_rotation(&mut self, rotation: i32, version: u64) {
        self.shape_text_body_mut()
            .expect("已校验文字体旋转目标")
            .rotation = rotation;
        self.text_rotation_version = version;
    }

    pub(crate) fn set_text_upright(&mut self, upright: bool, version: u64) {
        self.shape_text_body_mut()
            .expect("已校验文字直立目标")
            .upright = upright;
        self.text_upright_version = version;
    }

    pub(crate) fn set_text_anchor_center(&mut self, centered: bool, version: u64) {
        self.shape_text_body_mut()
            .expect("已校验文字块对齐目标")
            .anchor_center = centered;
        self.text_anchor_center_version = version;
    }

    pub(crate) fn set_text_edge_paragraph_spacing(&mut self, spacing: bool, version: u64) {
        self.shape_text_body_mut()
            .expect("已校验首尾段落间距目标")
            .edge_paragraph_spacing = spacing;
        self.text_edge_paragraph_spacing_version = version;
    }

    pub(crate) fn set_text_overflow(&mut self, overflow: ShapeTextOverflow, version: u64) {
        self.shape_text_body_mut()
            .expect("已校验文字溢出目标")
            .overflow = overflow;
        self.text_overflow_version = version;
    }

    pub(crate) fn set_text_body_layout(&mut self, layout: TextBodyLayout, version: u64) {
        let (inherited_insets, inherited_wrap) = self
            .placeholder
            .as_ref()
            .map_or(([9.6, 4.8, 9.6, 4.8], true), |slot| {
                (slot.inherited_text_insets, slot.inherited_text_wrap)
            });
        let insets = std::array::from_fn(|side| {
            layout.insets[side].map_or(inherited_insets[side], |emu| f64::from(emu) / EMU_PER_PIXEL)
        });
        if let Some(cell) = &mut self.cell {
            cell.padding = [1, 2, 3, 0].map(|side| insets[side]);
        } else {
            let body = if let Some(slot) = &mut self.placeholder {
                &mut slot.text_body
            } else {
                self.shape_text_body_mut().expect("已校验文字体")
            };
            body.insets = insets;
            body.wrap = layout.wrap.unwrap_or(inherited_wrap);
        }
        self.text_body_layout = Some(layout);
        self.text_body_layout_version = version;
    }

    pub(crate) fn text_orientation(&self) -> Option<TextBodyOrientation> {
        if let Some(cell) = &self.cell {
            return (!cell.covered).then_some(cell.orientation);
        }
        if let Some(slot) = &self.placeholder {
            return slot
                .can_edit_text_orientation
                .then_some(slot.text_body.orientation);
        }
        self.textbox_body
            .as_ref()
            .or_else(|| {
                self.has_geometry_text_anchor.then_some(())?;
                self.geometry.as_ref()?.text_body.as_ref()
            })
            .map(|body| body.orientation)
    }

    pub(crate) fn text_orientation_value(&self) -> &'static str {
        if let Some(slot) = self
            .placeholder
            .as_ref()
            .filter(|slot| slot.can_edit_text_orientation)
        {
            return slot
                .local_text_orientation
                .map_or("inherit", TextBodyOrientation::native);
        }
        self.text_orientation().expect("已校验文字方向").native()
    }

    pub(crate) fn set_text_orientation(
        &mut self,
        orientation: Option<TextBodyOrientation>,
        version: u64,
    ) {
        if let Some(slot) = &mut self.placeholder {
            slot.local_text_orientation = orientation;
            slot.text_body.orientation = orientation.unwrap_or(slot.inherited_text_orientation);
        } else if let Some(orientation) = orientation {
            if let Some(cell) = &mut self.cell {
                cell.orientation = orientation;
            } else if let Some(body) = self
                .textbox_body
                .as_mut()
                .or_else(|| self.geometry.as_mut()?.text_body.as_mut())
            {
                body.orientation = orientation;
            }
        }
        self.text_orientation_version = version;
    }

    pub(crate) fn text_anchor(&self) -> Option<TextBodyAnchor> {
        if let Some(cell) = &self.cell {
            return (!cell.covered)
                .then(|| TextBodyAnchor::parse(&cell.anchor).ok())
                .flatten();
        }
        if let Some(slot) = &self.placeholder {
            return slot.can_edit_text_anchor.then_some(slot.text_body.anchor);
        }
        self.textbox_body
            .as_ref()
            .or_else(|| {
                self.has_geometry_text_anchor.then_some(())?;
                self.geometry.as_ref()?.text_body.as_ref()
            })
            .map(|body| body.anchor)
    }

    pub(crate) fn text_anchor_value(&self) -> &'static str {
        if let Some(slot) = self
            .placeholder
            .as_ref()
            .filter(|slot| slot.can_edit_text_anchor)
        {
            return slot
                .local_text_anchor
                .map_or("inherit", TextBodyAnchor::native);
        }
        self.text_anchor().expect("已校验文字纵向对齐").native()
    }

    pub(crate) fn set_text_anchor(&mut self, anchor: Option<TextBodyAnchor>, version: u64) {
        if let Some(slot) = &mut self.placeholder {
            slot.local_text_anchor = anchor;
            slot.text_body.anchor = anchor.unwrap_or(slot.inherited_text_anchor);
        } else if let Some(anchor) = anchor {
            if let Some(cell) = &mut self.cell {
                cell.anchor = anchor.native().into();
            } else if let Some(body) = self
                .textbox_body
                .as_mut()
                .or_else(|| self.geometry.as_mut()?.text_body.as_mut())
            {
                body.anchor = anchor;
            }
        }
        self.text_anchor_version = version;
    }

    pub(crate) fn is_blank_content_slot(&self) -> bool {
        self.placeholder
            .as_ref()
            .is_some_and(|slot| slot.kind == "obj")
            && self.picture.is_none()
            && self.chart.is_none()
            && self.media.is_none()
            && self.text.is_empty()
            && self
                .paragraphs
                .iter()
                .chain(self.plain_flow.iter())
                .flat_map(|paragraph| &paragraph.runs)
                .all(|run| run.editable && run.text.is_empty())
    }

    pub(crate) fn placeholder_index(&self) -> Option<u32> {
        self.placeholder
            .as_ref()
            .map(|slot| slot.index)
            .or_else(|| Some(self.chart.as_ref()?.placeholder.as_ref()?.index))
    }
    pub(crate) fn set_placeholder_frame(&mut self, frame: Option<PlaceholderFrame>, version: u64) {
        let placeholder = self.placeholder.as_mut().expect("已校验占位符");
        let fallback = placeholder.layout_frame.unwrap_or_default();
        let effective = frame.unwrap_or(fallback);
        if let Some([x, y]) = effective.origin.or(fallback.origin) {
            [self.x, self.y] = [x, y].map(|value| value as f64 / EMU_PER_PIXEL);
        }
        if let Some([width, height]) = effective.extent.or(fallback.extent) {
            [self.w, self.h] = [width, height].map(|value| value as f64 / EMU_PER_PIXEL);
        }
        self.rotation =
            (f64::from(effective.rotation.unwrap_or_default()) / UNITS_PER_DEGREE).rem_euclid(360.);
        self.text_flips = effective.flips;
        if let Some(picture) = &mut self.picture {
            [picture.flip_h, picture.flip_v] = effective.flips;
        }
        placeholder.inherited_frame =
            frame.is_none_or(|frame| frame.origin.is_none() || frame.extent.is_none());
        placeholder.can_reset_frame = frame.is_some() && placeholder.layout_frame.is_some();
        placeholder.frame = frame;
        self.touch_placeholder_frame(version);
    }

    pub(crate) fn touch_placeholder_frame(&mut self, version: u64) {
        if let Some(placeholder) = &mut self.placeholder {
            placeholder.frame_version = version;
            self.rotation_version = version;
            self.geometry_versions = [version; 4];
        }
    }
    pub fn selector_kind(&self) -> &'static str {
        if let Some(clip) = &self.media {
            clip.kind.name()
        } else if self.picture.is_some() {
            "picture"
        } else if self.chart.is_some() {
            "chart"
        } else {
            "shape"
        }
    }
    pub(crate) fn matches_selector_kind(&self, kind: &str) -> bool {
        if kind == "connector" {
            self.endpoints.is_some()
        } else {
            self.selector_kind() == kind
        }
    }
    pub(crate) fn flips(&self) -> [bool; 2] {
        self.geometry
            .as_ref()
            .map(|model| [model.flip_h, model.flip_v])
            .or_else(|| {
                self.picture
                    .as_ref()
                    .map(|picture| [picture.flip_h, picture.flip_v])
            })
            .unwrap_or(self.text_flips)
    }
    pub(crate) fn set_flips(&mut self, [horizontal, vertical]: [bool; 2]) {
        if let Some(geometry) = &mut self.geometry {
            [geometry.flip_h, geometry.flip_v] = [horizontal, vertical];
        } else if let Some(picture) = &mut self.picture {
            [picture.flip_h, picture.flip_v] = [horizontal, vertical];
        } else {
            self.text_flips = [horizontal, vertical];
        }
    }
    pub(crate) fn write_text(&mut self, field: Field, text: String, version: u64) {
        match field {
            Field::Text => self.text = text,
            Field::RunText { paragraph, run } => {
                let run = &mut self.paragraphs[paragraph].runs[run];
                run.text = text;
                run.version = version;
                self.refresh_text();
            }
            Field::TextFlow => {
                let mut flow: TextFlow = serde_json::from_str(&text).expect("已校验文字结构");
                let fields: BTreeMap<_, _> = self
                    .paragraphs
                    .iter()
                    .flat_map(|paragraph| &paragraph.runs)
                    .filter(|run| run.automatic_field.is_some())
                    .map(|run| (run.source, run))
                    .collect();
                for run in flow.paragraphs.iter_mut().flat_map(|p| &mut p.runs) {
                    if let Some(current) = fields.get(&run.source) {
                        run.automatic_field.clone_from(&current.automatic_field);
                        if run.date_override.is_none()
                            && current.date_override.is_none()
                            && !run.editable
                        {
                            run.text.clone_from(&current.text);
                        }
                    }
                    run.version = version;
                }
                self.paragraphs = flow.paragraphs;
                self.has_text_flow = flow.active;
                if self
                    .placeholder
                    .as_ref()
                    .is_some_and(|slot| slot.kind == "dt")
                {
                    self.editable = if self.paragraphs.is_empty() {
                        self.plain_flow.is_some()
                    } else {
                        self.paragraphs
                            .iter()
                            .flat_map(|p| &p.runs)
                            .any(|run| run.editable)
                    };
                }
                if let Some(text) = flow.plain_text {
                    self.text = text;
                } else {
                    self.refresh_text();
                }
            }
            _ => unreachable!(),
        }
        self.version = self.version.max(version);
    }
    pub(crate) fn editable_preset(&self) -> Option<PresetOutline> {
        let geometry = self.geometry.as_ref()?;
        (self.placeholder.is_none()
            && self.picture.is_none()
            && self.endpoints.is_none()
            && PresetOutline::editable_kind(geometry.kind.preset()) == Some(geometry.kind))
        .then(|| PresetOutline {
            kind: geometry.kind,
            route: geometry.route.clone(),
            preset_scale: geometry.preset_scale,
        })
    }

    pub(crate) fn set_preset(&mut self, outline: PresetOutline) {
        let geometry = self.geometry.as_mut().expect("已校验形状");
        geometry.kind = outline.kind;
        geometry.route = outline.route;
        geometry.preset_scale = outline.preset_scale;
        self.update_ports();
    }

    pub(crate) fn update_ports(&mut self) {
        if self.endpoints.is_some() || self.cell.is_some() {
            return;
        }
        let kind = self.geometry.as_ref().map(|geometry| geometry.kind);
        if let Some(ports) = self
            .geometry
            .as_ref()
            .and_then(|geometry| geometry.native_ports(self.w, self.h, geometry.route.as_deref()))
        {
            self.ports = ports;
            return;
        }
        const DIAGONAL: f64 = std::f64::consts::FRAC_1_SQRT_2 / 2.;
        let ports: &[[f64; 2]] = match kind {
            Some(GeometryKind::Ellipse | GeometryKind::Donut) => &[
                [0., -0.5],
                [-DIAGONAL, -DIAGONAL],
                [-0.5, 0.],
                [-DIAGONAL, DIAGONAL],
                [0., 0.5],
                [DIAGONAL, DIAGONAL],
                [0.5, 0.],
                [DIAGONAL, -DIAGONAL],
            ],
            _ => &RECTANGLE_PORTS,
        };
        self.ports = ports.to_vec();
    }
    pub(crate) fn connection_site_with_guides(
        &self,
        site: u32,
        bounds: [f64; 5],
        guides: Option<&[f64]>,
        frame: Option<GroupTransform>,
    ) -> Option<[f64; 2]> {
        let [x, y, w, h, rotation] = bounds;
        let mut placement = [x, y, w, h];
        let mut angle = rotation;
        let mut flips = self
            .geometry
            .as_ref()
            .map(|g| [g.flip_h, g.flip_v])
            .or_else(|| self.picture.as_ref().map(|p| [p.flip_h, p.flip_v]))
            .unwrap_or_default();
        if let Some(frame) = frame {
            (placement, angle, flips) = frame.member(placement, angle, flips).ok()?;
        }
        let [x, y, w, h] = placement;
        let ports = self
            .geometry
            .as_ref()
            .and_then(|geometry| geometry.native_ports(w, h, guides.or(geometry.route.as_deref())));
        let [rx, ry] = *ports.as_deref().unwrap_or(&self.ports).get(site as usize)?;
        let [flip_h, flip_v] = flips;
        let dx = w * if flip_h { -rx } else { rx };
        let dy = h * if flip_v { -ry } else { ry };
        let (sin, cos) = angle.to_radians().sin_cos();
        Some([
            x + w / 2. + dx * cos - dy * sin,
            y + h / 2. + dx * sin + dy * cos,
        ])
    }
    pub(crate) fn set_endpoints(&mut self, points: [f64; 4], version: u64) {
        [self.x, self.y, self.w, self.h] = line_bounds(points);
        self.endpoints = Some(points);
        self.endpoints_version = version;
        self.geometry_versions = [version; 4];
    }
    pub(crate) fn is_line_connection_target(&self) -> bool {
        self.endpoints.is_some() && self.ports.len() == 2
    }
    pub(crate) fn line_connection_site(
        &self,
        site: u32,
        endpoints: Option<[f64; 4]>,
        frame: Option<GroupTransform>,
    ) -> Option<[f64; 2]> {
        self.ports.get(site as usize)?;
        let points = endpoints.or(self.endpoints)?;
        let points = if let Some(frame) = frame {
            let rotation = self
                .straight_frame
                .filter(|_| endpoints.is_none())
                .map_or(self.rotation, |native| {
                    f64::from(native.rotation) / UNITS_PER_DEGREE
                });
            frame.project_connector(points, rotation).ok()?
        } else {
            points
        };
        let index = site as usize * 2;
        Some([points[index], points[index + 1]])
    }
    pub fn text_flow(&self) -> TextFlow {
        TextFlow {
            active: self.has_text_flow,
            plain_text: self.paragraphs.is_empty().then(|| self.text.clone()),
            paragraphs: self.paragraphs.clone(),
        }
    }
    pub fn flow_paragraphs(&self) -> std::borrow::Cow<'_, [TextParagraph]> {
        if !self.paragraphs.is_empty() {
            return std::borrow::Cow::Borrowed(&self.paragraphs);
        }
        let mut paragraphs: Vec<_> = self.plain_flow.iter().cloned().collect();
        if let Some(run) = paragraphs.first_mut().and_then(|p| p.runs.first_mut()) {
            run.text = self.text.clone();
            run.version = self.version;
        }
        std::borrow::Cow::Owned(paragraphs)
    }
    pub(crate) fn touch(&mut self, version: u64) {
        self.version = version;
        self.name_version = version;
        self.effects_version = version;
        self.color_version = version;
        self.rotation_version = version;
        self.text_anchor_version = version;
        self.endpoints_version = version;
        self.text_orientation_version = version;
        self.text_columns_version = version;
        self.text_body_layout_version = version;
        self.arrow_versions = [version; 2];
        self.connections_version = version;
        self.route_version = version;
        self.fill_version = version;
        self.stroke_version = version;
        self.geometry_versions = [version; 4];
        self.touch_placeholder_frame(version);
        if let Some(paint) = self
            .placeholder
            .as_mut()
            .and_then(|slot| slot.paint.as_mut())
        {
            paint.version = version;
        }
        if let Some(picture) = &mut self.picture {
            picture.version = version;
            picture.appearance_version = version;
            picture.mask_version = version;
            picture.tile_version = version;
        }
        if let Some(media) = &mut self.media {
            media.version = version;
        }
        if let Some(chart) = &mut self.chart {
            chart.version = version;
            chart.style_version = version;
        }
        for run in self.paragraphs.iter_mut().flat_map(|p| &mut p.runs) {
            run.version = version;
        }
    }
    pub fn fields(&self) -> impl Iterator<Item = Field> + '_ {
        Field::ALL
            .into_iter()
            .filter(|f| match f {
                _ if self.cell.is_some() => {
                    *f == Field::Text && self.editable && self.paragraphs.is_empty()
                }
                _ if self.endpoints.is_some() => false,
                _ if self.placeholder.is_some() && f.is_frame_axis() => false,
                Field::Text => {
                    self.paragraphs.is_empty()
                        && self.picture.is_none()
                        && self.media.is_none()
                        && self.chart.is_none()
                        && self.geometry.as_ref().is_none_or(|g| g.has_text)
                }
                Field::Color => {
                    self.picture.is_none() && self.chart.is_none() && self.media.is_none()
                }
                _ => true,
            })
            .chain(
                self.placeholder
                    .is_some()
                    .then_some(Field::PlaceholderFrame),
            )
            .chain(
                self.placeholder
                    .as_ref()
                    .and_then(|slot| slot.paint.as_ref())
                    .is_some_and(|paint| paint.editable)
                    .then_some(Field::PlaceholderFill),
            )
            .chain(self.has_text_flow.then_some(Field::TextFlow))
            .chain(self.cell.is_none().then_some(Field::ObjectName))
            .chain((self.cell.is_none() && self.media.is_none() && self.chart.is_none()).then_some(Field::Effects))
            .chain(self.can_edit_show_action.then_some(Field::ShowAction))
            .chain(
                self.can_edit_show_hover_action
                    .then_some(Field::ShowHoverAction),
            )
            .chain(self.text_anchor().is_some().then_some(Field::TextAnchor))
            .chain(
                self.text_rotation()
                    .is_some()
                    .then_some(Field::TextRotation),
            )
            .chain(self.text_upright().is_some().then_some(Field::TextUpright))
            .chain(
                self.text_anchor_center()
                    .is_some()
                    .then_some(Field::TextAnchorCenter),
            )
            .chain(
                self.text_edge_paragraph_spacing()
                    .is_some()
                    .then_some(Field::TextEdgeParagraphSpacing),
            )
            .chain(
                self.text_overflow()
                    .is_some()
                    .then_some(Field::TextOverflow),
            )
            .chain(self.text_columns().is_some().then_some(Field::TextColumns))
            .chain(
                self.text_body_layout
                    .is_some()
                    .then_some(Field::TextBodyLayout),
            )
            .chain(
                self.text_orientation()
                    .is_some()
                    .then_some(Field::TextOrientation),
            )
            .chain(
                self.paragraphs
                    .iter()
                    .enumerate()
                    .flat_map(|(paragraph, p)| {
                        p.runs
                            .iter()
                            .enumerate()
                            .filter(|(_, run)| run.editable && !self.has_text_flow)
                            .map(move |(run, _)| Field::RunText { paragraph, run })
                    }),
            )
            .chain(
                self.picture
                    .as_ref()
                    .filter(|_| self.media.is_none())
                    .into_iter()
                    .flat_map(|_| {
                        [
                            Field::Crop,
                            Field::PictureAppearance,
                            Field::PictureMask,
                            Field::PictureTile,
                        ]
                    }),
            )
            .chain(
                self.media
                    .as_ref()
                    .filter(|clip| clip.can_trim || clip.can_edit_playback)
                    .map(|_| Field::MediaPlayback),
            )
            .chain(
                self.media
                    .as_ref()
                    .filter(|clip| clip.can_trim && clip.part.is_some())
                    .map(|_| Field::MediaSource),
            )
            .chain(
                self.chart
                    .as_ref()
                    .filter(|chart| chart.can_edit_data)
                    .map(|_| Field::ChartData),
            )
            .chain(self.chart.as_ref().map(|_| Field::ChartStyle))
            .chain(self.chart.as_ref().map(|_| Field::ChartStructure))
            .chain(
                self.geometry
                    .as_ref()
                    .filter(|geometry| geometry.kind.route_points().is_some())
                    .map(|_| Field::Rotation),
            )
            .chain(self.endpoints.as_ref().map(|_| Field::Endpoints))
            .chain(
                (self.endpoints.is_some()
                    && self
                        .geometry
                        .as_ref()
                        .is_some_and(|model| model.route.is_none()))
                .then_some(Field::StraightFrame),
            )
            .chain(self.endpoints.as_ref().map(|_| Field::Connections))
            .chain(
                self.geometry
                    .as_ref()
                    .filter(|g| !g.kind.is_connector() && !g.inherits_fill)
                    .map(|_| Field::Fill),
            )
            .chain(self.geometry.as_ref().map(|_| Field::Stroke))
            .chain(self.editable_preset().map(|_| Field::ShapePreset))
            .chain(
                self.geometry
                    .as_ref()
                    .and_then(|g| g.route.as_ref())
                    .filter(|route| !route.is_empty())
                    .map(|_| Field::Route),
            )
            .chain(
                self.geometry
                    .as_ref()
                    .and_then(|g| g.custom.as_ref())
                    .map(|_| Field::CustomPoints),
            )
            .chain(
                self.geometry
                    .as_ref()
                    .and_then(|g| g.custom.as_ref())
                    .map(|_| Field::CustomArcs),
            )
            .chain(
                self.geometry
                    .as_ref()
                    .and_then(|g| g.custom.as_ref())
                    .map(|_| Field::CustomCommands),
            )
            .chain(
                (self.endpoints.is_some()
                    && self.geometry.as_ref().is_some_and(|g| g.arrows.is_some()))
                .then_some(Field::ARROW_ENDS)
                .into_iter()
                .flatten(),
            )
    }
    pub fn refresh_text(&mut self) {
        self.text = self
            .paragraphs
            .iter()
            .map(|p| p.runs.iter().map(|r| r.text.as_str()).collect::<String>())
            .collect::<Vec<_>>()
            .join("\n");
    }

    pub(crate) fn refresh_slide_number(&mut self, number: &str, version: u64) {
        let mut changed = false;
        for run in self.paragraphs.iter_mut().flat_map(|p| &mut p.runs) {
            if matches!(&run.automatic_field, Some(AutomaticField::SlideNumber(_)))
                && run.text != number
            {
                run.text = number.to_owned();
                run.version = run.version.max(version);
                changed = true;
            }
        }
        if changed {
            self.refresh_text();
            self.version = self.version.max(version);
        }
    }

    pub(crate) fn refresh_dates(&mut self, clock: &DateClock) {
        let mut changed = false;
        for run in self.paragraphs.iter_mut().flat_map(|p| &mut p.runs) {
            if let Some(field) = run.date()
                && let Some(text) = clock.render(field)
                && run.text != text
            {
                run.text = text;
                changed = true;
            }
        }
        if changed {
            self.refresh_text();
        }
    }
}
#[derive(Clone, Copy, Default, Debug, PartialEq, Eq, PartialOrd, Ord, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum Field {
    #[default]
    Text,
    Color,
    Rotation,
    Flips,
    X,
    Y,
    Width,
    Height,
    Crop,
    PictureAppearance,
    PictureTile,
    PictureMask,
    MediaPlayback,
    MediaSource,
    Endpoints,
    StraightFrame,
    PlaceholderFrame,
    PlaceholderFill,
    Connections,
    Fill,
    Stroke,
    ShapePreset,
    Route,
    CustomPoints,
    CustomArcs,
    #[serde(alias = "customNode")]
    CustomCommands,
    ShowAction,
    ShowHoverAction,
    ObjectName,
    Effects,
    HeadEnd,
    TailEnd,
    TextFlow,
    TextAnchor,
    TextOrientation,
    TextRotation,
    TextUpright,
    TextAnchorCenter,
    TextEdgeParagraphSpacing,
    TextOverflow,
    TextColumns,
    TextBodyLayout,
    ChartData,
    ChartStyle,
    ChartStructure,
    RunText {
        paragraph: usize,
        run: usize,
    },
}
impl Field {
    pub(crate) fn is_frame_axis(self) -> bool {
        self.axis().is_some() || matches!(self, Self::Rotation | Self::Flips)
    }
    pub const ARROW_ENDS: [Self; 2] = [Self::HeadEnd, Self::TailEnd];
    pub fn arrow_end(self) -> Option<usize> {
        Self::ARROW_ENDS.iter().position(|&field| field == self)
    }
    pub const ALL: [Self; 8] = [
        Self::Text,
        Self::Color,
        Self::Rotation,
        Self::Flips,
        Self::X,
        Self::Y,
        Self::Width,
        Self::Height,
    ];
    pub fn axis(self) -> Option<usize> {
        match self {
            Self::X => Some(0),
            Self::Y => Some(1),
            Self::Width => Some(2),
            Self::Height => Some(3),
            _ => None,
        }
    }
    pub fn key(self, id: &str) -> String {
        match self {
            Self::Text => id.into(),
            Self::Color => format!("{id}:color"),
            Self::Rotation => format!("{id}:rotation"),
            Self::Flips => format!("{id}:flips"),
            Self::X => format!("{id}:x"),
            Self::Y => format!("{id}:y"),
            Self::Width => format!("{id}:width"),
            Self::Height => format!("{id}:height"),
            Self::Crop => format!("{id}:crop"),
            Self::PictureAppearance => format!("{id}:picture-appearance"),
            Self::PictureTile => format!("{id}:picture-tile"),
            Self::PictureMask => format!("{id}:picture-mask"),
            Self::MediaPlayback => format!("{id}:media-playback"),
            Self::MediaSource => format!("{id}:media-source"),
            Self::Endpoints => format!("{id}:endpoints"),
            Self::StraightFrame => format!("{id}:straight-frame"),
            Self::PlaceholderFrame => format!("{id}:placeholder-frame"),
            Self::PlaceholderFill => format!("{id}:placeholder-fill"),
            Self::Connections => format!("{id}:connections"),
            Self::Fill => format!("{id}:fill"),
            Self::Stroke => format!("{id}:stroke"),
            Self::ShapePreset => format!("{id}:shape-preset"),
            Self::Route => format!("{id}:route"),
            Self::CustomPoints => format!("{id}:custom-points"),
            Self::CustomArcs => format!("{id}:custom-arcs"),
            Self::CustomCommands => format!("{id}:custom-commands"),
            Self::ShowAction => format!("{id}:show-action"),
            Self::ShowHoverAction => format!("{id}:show-hover-action"),
            Self::Effects => format!("{id}:effects"),
            Self::ObjectName => format!("{id}:object-name"),
            Self::HeadEnd => format!("{id}:headEnd"),
            Self::TailEnd => format!("{id}:tailEnd"),
            Self::TextFlow => format!("{id}:flow"),
            Self::TextAnchor => format!("{id}:text-anchor"),
            Self::TextOrientation => format!("{id}:text-orientation"),
            Self::TextRotation => format!("{id}:text-rotation"),
            Self::TextUpright => format!("{id}:text-upright"),
            Self::TextAnchorCenter => format!("{id}:text-anchor-center"),
            Self::TextEdgeParagraphSpacing => format!("{id}:text-edge-paragraph-spacing"),
            Self::TextOverflow => format!("{id}:text-overflow"),
            Self::TextColumns => format!("{id}:text-columns"),
            Self::TextBodyLayout => format!("{id}:text-body-layout"),
            Self::ChartData => format!("{id}:chart-data"),
            Self::ChartStyle => format!("{id}:chart-style"),
            Self::ChartStructure => format!("{id}:chart-series"),
            Self::RunText { paragraph, run } => format!("{id}:p{paragraph}:r{run}"),
        }
    }
    pub fn value(self, s: &Shape) -> (String, u64) {
        match self {
            Self::Text => (s.text.clone(), s.version),
            Self::Effects => (s.effects.encoded(), s.effects_version),
            Self::ObjectName => (s.name.clone(), s.name_version),
            Self::Color => (s.color.clone(), s.color_version),
            Self::Rotation => (s.rotation.to_string(), s.rotation_version),
            Self::Flips => (serde_json::json!(s.flips()).to_string(), s.rotation_version),
            Self::Crop => {
                let p = s.picture.as_ref().expect("已校验图片");
                (serde_json::json!(p.crop).to_string(), p.version)
            }
            Self::PictureAppearance => {
                let p = s.picture.as_ref().expect("已校验图片");
                (
                    serde_json::json!(p.appearance).to_string(),
                    p.appearance_version,
                )
            }
            Self::PictureTile => {
                let p = s.picture.as_ref().expect("已校验图片平铺");
                (serde_json::json!(p.tile).to_string(), p.tile_version)
            }
            Self::PictureMask => {
                let p = s.picture.as_ref().expect("已校验图片");
                (serde_json::json!(p.mask).to_string(), p.mask_version)
            }
            Self::MediaPlayback => {
                let clip = s.media.as_ref().expect("已校验媒体");
                (serde_json::json!(clip.playback).to_string(), clip.version)
            }
            Self::MediaSource => {
                let clip = s.media.as_ref().expect("已校验媒体");
                (clip.part.clone().expect("已校验内嵌媒体"), clip.version)
            }
            Self::Endpoints => (
                serde_json::json!(s.endpoints).to_string(),
                s.endpoints_version,
            ),
            Self::StraightFrame => (
                serde_json::json!(s.straight_frame).to_string(),
                s.endpoints_version,
            ),
            Self::PlaceholderFrame => {
                let placeholder = s.placeholder.as_ref().expect("已校验占位符");
                (
                    serde_json::json!(placeholder.frame).to_string(),
                    placeholder.frame_version,
                )
            }
            Self::PlaceholderFill => {
                let paint = s
                    .placeholder
                    .as_ref()
                    .and_then(|slot| slot.paint.as_ref())
                    .expect("已校验占位符填充");
                (serde_json::json!(paint.local).to_string(), paint.version)
            }
            Self::Connections => (
                serde_json::json!(s.connections).to_string(),
                s.connections_version,
            ),
            Self::Fill => (
                serde_json::json!(s.geometry.as_ref().unwrap().fill_style()).to_string(),
                s.fill_version,
            ),
            Self::Stroke => (
                serde_json::json!(s.geometry.as_ref().unwrap().stroke_style()).to_string(),
                s.stroke_version,
            ),
            Self::ShapePreset => (
                serde_json::json!(s.editable_preset()).to_string(),
                s.route_version,
            ),
            Self::Route => (
                serde_json::json!(s.geometry.as_ref().and_then(|g| g.route.as_ref())).to_string(),
                s.route_version,
            ),
            Self::CustomPoints => (
                serde_json::json!(
                    s.geometry
                        .as_ref()
                        .unwrap()
                        .custom
                        .as_ref()
                        .unwrap()
                        .points()
                )
                .to_string(),
                s.route_version,
            ),
            Self::CustomArcs => (
                serde_json::json!(s.geometry.as_ref().unwrap().custom.as_ref().unwrap().arcs())
                    .to_string(),
                s.route_version,
            ),
            Self::CustomCommands => (
                serde_json::json!(
                    s.geometry
                        .as_ref()
                        .unwrap()
                        .custom
                        .as_ref()
                        .unwrap()
                        .commands()
                )
                .to_string(),
                s.route_version,
            ),
            Self::ShowAction => (
                serde_json::json!(s.show_action).to_string(),
                s.show_action_version,
            ),
            Self::ShowHoverAction => (
                serde_json::json!(s.show_hover_action).to_string(),
                s.show_hover_action_version,
            ),
            f @ (Self::HeadEnd | Self::TailEnd) => {
                let i = f.arrow_end().unwrap();
                (
                    s.geometry
                        .as_ref()
                        .and_then(|g| g.arrows)
                        .expect("已校验箭头")[i]
                        .encode(),
                    s.arrow_versions[i],
                )
            }
            Self::TextFlow => (s.text_flow().encode(), s.version),
            Self::TextAnchor => (s.text_anchor_value().into(), s.text_anchor_version),
            Self::TextOrientation => (
                s.text_orientation_value().into(),
                s.text_orientation_version,
            ),
            Self::TextRotation => (
                s.text_rotation().expect("已校验文字体旋转目标").to_string(),
                s.text_rotation_version,
            ),
            Self::TextUpright => (
                s.text_upright().expect("已校验文字直立目标").to_string(),
                s.text_upright_version,
            ),
            Self::TextAnchorCenter => (
                s.text_anchor_center()
                    .expect("已校验文字块对齐目标")
                    .to_string(),
                s.text_anchor_center_version,
            ),
            Self::TextEdgeParagraphSpacing => (
                s.text_edge_paragraph_spacing()
                    .expect("已校验首尾段落间距目标")
                    .to_string(),
                s.text_edge_paragraph_spacing_version,
            ),
            Self::TextOverflow => (
                serde_json::json!(s.text_overflow().expect("已校验文字溢出目标")).to_string(),
                s.text_overflow_version,
            ),
            Self::TextColumns => (
                serde_json::json!(s.text_columns().expect("已校验分栏目标")).to_string(),
                s.text_columns_version,
            ),
            Self::TextBodyLayout => (
                serde_json::json!(s.text_body_layout.expect("已校验文字体")).to_string(),
                s.text_body_layout_version,
            ),
            Self::ChartData => {
                let chart = s.chart.as_ref().expect("已校验图表");
                (serde_json::json!(chart.data).to_string(), chart.version)
            }
            Self::ChartStyle => {
                let chart = s.chart.as_ref().expect("已校验图表");
                (
                    serde_json::json!(chart.style).to_string(),
                    chart.style_version,
                )
            }
            Self::ChartStructure => {
                let chart = s.chart.as_ref().expect("已校验图表");
                (
                    serde_json::json!(chart.series_structure()).to_string(),
                    chart.series_version,
                )
            }
            Self::RunText { paragraph, run } => {
                let r = &s.paragraphs[paragraph].runs[run];
                (r.text.clone(), r.version)
            }
            f => {
                let i = f.axis().unwrap();
                ([s.x, s.y, s.w, s.h][i].to_string(), s.geometry_versions[i])
            }
        }
    }
}
#[derive(Debug, Clone, Copy, Serialize, Deserialize, PartialEq, Eq, PartialOrd, Ord)]
#[serde(rename_all = "camelCase")]
pub(crate) enum TableBorderSide {
    Top,
    Right,
    Bottom,
    Left,
    DiagonalDown,
    DiagonalUp,
}

impl TableBorderSide {
    pub(crate) const ALL: [Self; 6] = [
        Self::Top,
        Self::Right,
        Self::Bottom,
        Self::Left,
        Self::DiagonalDown,
        Self::DiagonalUp,
    ];

    pub(crate) fn xml(self) -> &'static str {
        match self {
            Self::Top => "lnT",
            Self::Right => "lnR",
            Self::Bottom => "lnB",
            Self::Left => "lnL",
            Self::DiagonalDown => "lnTlToBr",
            Self::DiagonalUp => "lnBlToTr",
        }
    }
}

#[derive(Debug, Clone, Serialize, PartialEq)]
pub struct CellStyle {
    pub covered: bool,
    pub row_span: usize,
    pub col_span: usize,
    pub fill: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub(crate) fill_style: Option<FillStyle>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub(crate) fill_picture: Option<SlideBackgroundPicture>,
    #[serde(skip_serializing_if = "std::ops::Not::not")]
    pub(crate) direct_fill: bool,
    pub bold: bool,
    pub align: String,
    pub anchor: String,
    pub orientation: TextBodyOrientation,
    pub padding: [f64; 4],
    #[serde(skip_serializing_if = "BTreeMap::is_empty")]
    pub(crate) border_gradients: BTreeMap<TableBorderSide, Gradient>,
    #[serde(skip_serializing_if = "BTreeMap::is_empty")]
    pub(crate) border_colors: BTreeMap<TableBorderSide, (String, f64)>,
    #[serde(skip_serializing_if = "Vec::is_empty")]
    pub(crate) direct_borders: Vec<TableBorderSide>,
    #[serde(skip_serializing_if = "BTreeMap::is_empty")]
    pub(crate) border_strokes: BTreeMap<TableBorderSide, TableBorderStroke>,
    pub clip_horizontal: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub plain_layout: Option<ParagraphLayout>,
}
#[derive(Debug, Clone, Serialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct TableBorderStyle {
    #[serde(skip)]
    pub(crate) priority: u8,
    pub width: f64,
    pub color: Option<String>,
    pub opacity: f64,
    #[serde(skip)]
    pub(crate) binding: Option<PaintBinding>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub gradient: Option<Gradient>,
    pub dash: LineDash,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub dash_pattern: Option<Vec<[f64; 2]>>,
    pub cap: LineCap,
    pub compound: LineCompound,
}

#[derive(Debug, Clone, Copy, Serialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub(crate) struct TableBorderStroke {
    pub width: f64,
    pub dash: LineDash,
    pub custom_dash: bool,
    pub cap: LineCap,
    pub compound: LineCompound,
}
#[derive(Debug, Clone, Serialize)]
pub struct TableBorder {
    pub points: [f64; 4],
    #[serde(flatten)]
    pub style: TableBorderStyle,
}
#[derive(Debug, Clone, Serialize)]
pub struct Table {
    #[serde(skip_serializing_if = "Option::is_none")]
    pub placeholder: Option<GraphicPlaceholder>,
    pub id: String,
    pub name: String,
    pub bounds: [f64; 4],
    pub rotation: f64,
    pub frame_extent: [f64; 2],
    pub flips: [bool; 2],
    pub ports: [[f64; 2]; 4],
    pub rows: Vec<Vec<Shape>>,
    pub borders: Vec<TableBorder>,
    pub structure_version: u64,
    pub style_id: Option<String>,
    pub style_flags: [bool; 6],
    #[serde(skip_serializing_if = "Option::is_none")]
    pub style_background: Option<Paint>,
    pub can_edit_structure: bool,
    #[serde(skip_serializing_if = "std::ops::Not::not")]
    pub can_resize_grid: bool,
    #[serde(skip)]
    pub(crate) native: Option<crate::pptx::NativeTable>,
}

pub(crate) const RECTANGLE_PORTS: [[f64; 2]; 4] = [[0., -0.5], [-0.5, 0.], [0., 0.5], [0.5, 0.]];

#[derive(Clone, Copy)]
pub(crate) enum ConnectionTarget<'a> {
    Shape(&'a Shape),
    Table(&'a Table),
}

impl<'a> ConnectionTarget<'a> {
    pub fn id(self) -> &'a String {
        match self {
            Self::Shape(shape) => &shape.id,
            Self::Table(table) => &table.id,
        }
    }
    pub fn ports(self) -> &'a [[f64; 2]] {
        match self {
            Self::Shape(shape) => &shape.ports,
            Self::Table(table) => &table.ports,
        }
    }
    pub fn bounds(self) -> [f64; 5] {
        match self {
            Self::Shape(shape) => [shape.x, shape.y, shape.w, shape.h, shape.rotation],
            Self::Table(table) => {
                let [x, y, w, h] = table.bounds;
                [x, y, w, h, table.rotation]
            }
        }
    }
    pub fn projected_site(
        self,
        site: u32,
        bounds: [f64; 5],
        guides: Option<&[f64]>,
        frame: Option<GroupTransform>,
    ) -> Option<[f64; 2]> {
        match self {
            Self::Shape(shape) if shape.is_line_connection_target() => {
                shape.line_connection_site(site, None, frame)
            }
            Self::Shape(shape) => shape.connection_site_with_guides(site, bounds, guides, frame),
            Self::Table(table) => {
                let [rx, ry] = *table.ports.get(site as usize)?;
                let [x, y, w, h, rotation] = bounds;
                let ([x, y, _, _], rotation) = if let Some(frame) = frame {
                    let [cx, cy] = table.frame_extent;
                    let (bounds, rotation, _) =
                        frame.member([x, y, cx, cy], rotation, table.flips).ok()?;
                    (bounds, rotation)
                } else {
                    ([x, y, w, h], rotation)
                };
                let (sin, cos) = rotation.to_radians().sin_cos();
                let [dx, dy] = [w * rx, h * ry];
                Some([
                    x + w / 2. + dx * cos - dy * sin,
                    y + h / 2. + dx * sin + dy * cos,
                ])
            }
        }
    }
}
impl Table {
    pub(crate) fn layout(&self) -> Option<&str> {
        self.native.as_ref().map(|native| native.xml.as_str())
    }
    pub(crate) fn text_values(&self) -> impl Iterator<Item = (String, String)> + '_ {
        self.rows.iter().flatten().flat_map(|cell| {
            cell.fields()
                .map(move |field| (field.key(&cell.id), field.value(cell).0))
        })
    }
    pub fn same_borders(&self, other: &Self) -> bool {
        self.borders.len() == other.borders.len()
            && self.borders.iter().zip(&other.borders).all(|(a, b)| {
                a.style == b.style
                    && a.points
                        .into_iter()
                        .zip(b.points)
                        .all(|(x, y)| (x - y).abs() < 0.00001)
            })
    }
    pub(crate) fn layout_key(&self) -> String {
        format!("{}:table-layout", self.id)
    }
}
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct ObjectGroup {
    #[serde(default, skip_serializing_if = "serde_json::Value::is_null")]
    pub(crate) effects: serde_json::Value,
    pub id: u32,
    pub name: String,
    pub parent: Option<u32>,
    pub children: Vec<u32>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub transform: Option<GroupTransform>,
}
impl ObjectGroup {
    pub fn matrix(&self) -> Option<[f64; 6]> {
        let matrix = self.transform?.matrix();
        (matrix != [1., 0., 0., 1., 0., 0.]).then_some(matrix)
    }
}

pub(crate) const EMU_PER_PIXEL: f64 = 9525.;
pub(crate) const UNITS_PER_DEGREE: f64 = 60000.;

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
pub struct GroupTransform {
    pub bounds: [i64; 4],
    pub child_bounds: [i64; 4],
    pub rotation: i32,
    pub flip_h: bool,
    pub flip_v: bool,
}
impl GroupTransform {
    pub(crate) fn project_connector(self, points: [f64; 4], rotation: f64) -> Result<[f64; 4]> {
        let (bounds, flips) = connector_frame(points, rotation);
        let (bounds, rotation, flips) = self.member(bounds, rotation, flips)?;
        Ok(line_points(bounds, flips[0], flips[1], rotation))
    }

    pub(crate) fn local_connector(
        self,
        [x1, y1, x2, y2]: [f64; 4],
        rotation: f64,
    ) -> Result<[f64; 4]> {
        let [a, b, c, d, tx, ty] = self.matrix();
        let det = a * d - b * c;
        anyhow::ensure!(det.is_finite() && det != 0., "连线所在组合的坐标不可逆");
        let x = (x1 + x2) / 2. - tx;
        let y = (y1 + y2) / 2. - ty;
        let center = [(d * x - c * y) / det, (a * y - b * x) / det];
        let angle = f64::from(self.rotation) / UNITS_PER_DEGREE
            + if self.flip_h ^ self.flip_v {
                -rotation
            } else {
                rotation
            };
        let (sin, cos) = angle.to_radians().sin_cos();
        let (dx, dy) = ((x1 - x2) / 2., (y1 - y2) / 2.);
        let dx_local = (dx * cos + dy * sin) / a.hypot(b) * if self.flip_h { -1. } else { 1. };
        let dy_local = (-dx * sin + dy * cos) / c.hypot(d) * if self.flip_v { -1. } else { 1. };
        let (sin, cos) = rotation.to_radians().sin_cos();
        let (dx, dy) = (
            dx_local * cos - dy_local * sin,
            dx_local * sin + dy_local * cos,
        );
        Ok([
            center[0] + dx,
            center[1] + dy,
            center[0] - dx,
            center[1] - dy,
        ])
    }
    pub fn identity(bounds: [i64; 4]) -> Self {
        Self {
            bounds,
            child_bounds: bounds,
            rotation: 0,
            flip_h: false,
            flip_v: false,
        }
    }

    pub fn matrix(self) -> [f64; 6] {
        let [x, y, w, h] = self.bounds.map(|value| value as f64);
        let [child_x, child_y, child_w, child_h] = self.child_bounds.map(|value| value as f64);
        let scale = |extent: f64, child: f64, flip| {
            let magnitude = if extent == child { 1. } else { extent / child };
            if flip { -magnitude } else { magnitude }
        };
        let (sin, cos) = (f64::from(self.rotation.rem_euclid(21_600_000)) / UNITS_PER_DEGREE)
            .to_radians()
            .sin_cos();
        let sx = scale(w, child_w, self.flip_h);
        let sy = scale(h, child_h, self.flip_v);
        let (a, b, c, d) = (cos * sx, sin * sx, -sin * sy, cos * sy);
        let (cx, cy) = (child_x + child_w / 2., child_y + child_h / 2.);
        [
            a,
            b,
            c,
            d,
            (x + w / 2. - a * cx - c * cy) / EMU_PER_PIXEL,
            (y + h / 2. - b * cx - d * cy) / EMU_PER_PIXEL,
        ]
    }

    pub(crate) fn member(
        self,
        [x, y, w, h]: [f64; 4],
        rotation: f64,
        flips: [bool; 2],
    ) -> Result<([f64; 4], f64, [bool; 2])> {
        let [a, b, c, d, tx, ty] = self.matrix();
        let (cx, cy) = (x + w / 2., y + h / 2.);
        let width = w * a.hypot(b);
        let height = h * c.hypot(d);
        let bounds = [
            a * cx + c * cy + tx - width / 2.,
            b * cx + d * cy + ty - height / 2.,
            width,
            height,
        ]
        .map(|value| (value * EMU_PER_PIXEL).round() / EMU_PER_PIXEL);
        anyhow::ensure!(
            bounds
                .iter()
                .all(|value| value.is_finite() && value.abs() < 1e8),
            "组合成员的尺寸超出范围"
        );
        let local = if self.flip_h ^ self.flip_v {
            -rotation
        } else {
            rotation
        };
        let inherited = (f64::from(self.rotation) + local * UNITS_PER_DEGREE)
            .round()
            .rem_euclid(360. * UNITS_PER_DEGREE)
            / UNITS_PER_DEGREE;
        Ok((
            bounds,
            inherited,
            [self.flip_h ^ flips[0], self.flip_v ^ flips[1]],
        ))
    }
}

pub(crate) fn rotated_enclosure([x, y, w, h]: [f64; 4], rotation: f64) -> [f64; 4] {
    let (sin, cos) = rotation.to_radians().sin_cos();
    let rx = (w * cos.abs() + h * sin.abs()) / 2.;
    let ry = (w * sin.abs() + h * cos.abs()) / 2.;
    [
        x + w / 2. - rx,
        y + h / 2. - ry,
        x + w / 2. + rx,
        y + h / 2. + ry,
    ]
}

#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
pub struct Grouping {
    pub groups: Vec<ObjectGroup>,
    pub roots: Vec<u32>,
}
impl Grouping {
    pub(crate) fn placement(&self, mut object: u32) -> Result<Option<GroupTransform>> {
        let mut frames = Vec::new();
        while let Some(group) = self.parent(object) {
            frames.extend(group.transform);
            object = group.id;
        }
        frames
            .into_iter()
            .rev()
            .try_fold(None, |parent: Option<GroupTransform>, mut local| {
                if let Some(parent) = parent {
                    let (bounds, rotation, [flip_h, flip_v]) = parent.member(
                        local.bounds.map(|value| value as f64 / EMU_PER_PIXEL),
                        f64::from(local.rotation) / UNITS_PER_DEGREE,
                        [local.flip_h, local.flip_v],
                    )?;
                    local.bounds = bounds.map(|value| (value * EMU_PER_PIXEL).round() as i64);
                    local.rotation = (rotation * UNITS_PER_DEGREE).round() as i32;
                    local.flip_h = flip_h;
                    local.flip_v = flip_v;
                }
                Ok(Some(local))
            })
    }
    pub fn parent(&self, object: u32) -> Option<&ObjectGroup> {
        self.groups
            .iter()
            .find(|group| group.children.contains(&object))
    }

    pub fn siblings(&self, object: u32) -> &[u32] {
        self.parent(object)
            .map_or(self.roots.as_slice(), |group| &group.children)
    }

    pub fn zorder(&self, object: u32) -> Option<usize> {
        self.siblings(object)
            .iter()
            .position(|&id| id == object)
            .map(|index| index + 1)
    }
}

#[derive(Debug, Clone, Default, Serialize)]
pub struct SpeakerNotes {
    pub text: String,
    pub version: u64,
    #[serde(skip_serializing_if = "Vec::is_empty")]
    pub paragraphs: Vec<TextParagraph>,
    #[serde(skip)]
    pub(crate) xml: Option<String>,
}

#[derive(Clone, Serialize, Deserialize)]
#[serde(untagged)]
pub(crate) enum NoteValue {
    Native { xml: Option<String> },
    Plain(String),
}

impl SpeakerNotes {
    pub(crate) fn value(&self) -> NoteValue {
        NoteValue::Native {
            xml: self.xml.clone(),
        }
    }

    pub(crate) fn field(&self) -> String {
        serde_json::to_string(&self.value()).expect("备注可以序列化")
    }

    pub(crate) fn matches(&self, value: &NoteValue) -> bool {
        match value {
            NoteValue::Native { xml } => {
                crate::pptx::print_fields::same_notes_body(self.xml.as_deref(), xml.as_deref())
            }
            NoteValue::Plain(text) => &self.text == text,
        }
    }
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SlideTransition {
    pub effect: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub direction: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub orientation: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub spokes: Option<u32>,
    #[serde(default, skip_serializing_if = "is_default")]
    pub through_black: bool,
    #[serde(default, skip_serializing_if = "is_default")]
    pub prism_content: bool,
    #[serde(default, skip_serializing_if = "is_default")]
    pub prism_inverted: bool,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub glitter_pattern: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub shred_pattern: Option<String>,
    #[serde(default, skip_serializing_if = "is_default")]
    pub flythrough_bounce: bool,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub morph_option: Option<String>,
    pub advance_click: bool,
    pub advance_time: Option<u32>,
    pub transition_duration: Option<u32>,
    pub transition_speed: Option<String>,
}

impl Default for SlideTransition {
    fn default() -> Self {
        Self {
            effect: None,
            direction: None,
            orientation: None,
            spokes: None,
            through_black: false,
            prism_content: false,
            prism_inverted: false,
            glitter_pattern: None,
            shred_pattern: None,
            flythrough_bounce: false,
            morph_option: None,
            advance_click: true,
            advance_time: None,
            transition_duration: None,
            transition_speed: None,
        }
    }
}

impl SlideTransition {
    pub(crate) const WHEEL_SPOKES: [u32; 5] = [1, 2, 3, 4, 8];

    pub(crate) fn supports_direction(&self, direction: &str) -> bool {
        match self.effect.as_deref() {
            Some("push" | "wipe") => matches!(direction, "l" | "r" | "u" | "d"),
            Some("cover" | "pull") => {
                matches!(direction, "l" | "r" | "u" | "d" | "lu" | "ru" | "ld" | "rd")
            }
            Some("split" | "zoom" | "box" | "warp" | "flythrough" | "shred") => {
                matches!(direction, "in" | "out")
            }
            Some("blinds" | "checker" | "comb" | "randomBar" | "doors" | "window") => {
                matches!(direction, "horz" | "vert")
            }
            Some("strips") => matches!(direction, "lu" | "ru" | "ld" | "rd"),
            Some("ripple") => matches!(direction, "center" | "lu" | "ru" | "ld" | "rd"),
            Some("pan" | "prism" | "vortex" | "glitter") => {
                matches!(direction, "l" | "r" | "u" | "d")
            }
            Some("conveyor" | "gallery" | "reveal" | "switch" | "flip" | "ferris") => {
                matches!(direction, "l" | "r")
            }
            _ => false,
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize, Default)]
pub struct SlideTransitionValue {
    #[serde(rename = "transition", skip_serializing_if = "Option::is_none")]
    pub settings: Option<SlideTransition>,
    #[serde(rename = "transitionXml", default)]
    pub(crate) native: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub(crate) sound_part: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(tag = "action", rename_all = "camelCase")]
pub enum TransitionSound {
    Start { name: Option<String>, clip: Media },
    Stop,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub(crate) enum TransitionSoundEdit {
    None,
    Stop,
    Once,
    Loop,
    #[serde(skip)]
    Import {
        part: String,
        name: String,
        looping: bool,
    },
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum ShowAnimationKind {
    Appear,
    Disappear,
    FadeIn,
    FadeOut,
    BounceIn,
    FloatIn,
    AscendIn,
    AscendOut,
    DescendIn,
    DescendOut,
    WipeIn,
    WipeOut,
    FlyIn,
    FlyOut,
    CrawlIn,
    CrawlOut,
    PeekIn,
    PeekOut,
    StretchIn,
    StretchOut,
    SwivelIn,
    SwivelOut,
    FadedSwivelIn,
    FadedSwivelOut,
    CreditsIn,
    CreditsOut,
    EaseIn,
    EaseOut,
    RiseIn,
    RiseOut,
    CenterRevolveIn,
    CenterRevolveOut,
    ArcIn,
    ArcOut,
    ExpandIn,
    ExpandOut,
    GrowAndTurnIn,
    GrowAndTurnOut,
    PinwheelIn,
    PinwheelOut,
    SpinnerIn,
    SpinnerOut,
    StretchyIn,
    StretchyOut,
    FadedZoomIn,
    FadedZoomOut,
    GlideIn,
    GlideOut,
    FoldIn,
    FoldOut,
    ThinLineIn,
    ThinLineOut,
    WhipIn,
    WhipOut,
    SlingIn,
    SlingOut,
    ZipIn,
    ZipOut,
    ArcUpIn,
    ArcUpOut,
    FlashBulb,
    Teeter,
    Wave,
    Shimmer,
    Blast,
    GrowWithColor,
    VerticalGrow,
    BrushOnColor,
    ColorBlend,
    ColorWave,
    ComplementaryColor,
    ComplementaryColor2,
    ContrastingColor,
    Darken,
    Desaturate,
    Flicker,
    Lighten,
    ChangeFont,
    ChangeFontSize,
    ChangeFontStyle,
    BoldFlash,
    BoldReveal,
    Underline,
    StyleEmphasis,
    ColorRevealIn,
    ColorRevealOut,
    RandomEffectIn,
    RandomEffectOut,
    SpiralIn,
    SpiralOut,
    BounceOut,
    FlashOnceIn,
    FlashOnceOut,
    LightSpeedIn,
    LightSpeedOut,
    SwingIn,
    SwingOut,
    FlipIn,
    FlipOut,
    BoomerangIn,
    BoomerangOut,
    FloatOut,
    BoxIn,
    BoxOut,
    CircleIn,
    CircleOut,
    DiamondIn,
    DiamondOut,
    BlindsIn,
    BlindsOut,
    CheckerIn,
    CheckerOut,
    DissolveIn,
    DissolveOut,
    RandomBarsIn,
    RandomBarsOut,
    StripsIn,
    StripsOut,
    PlusIn,
    PlusOut,
    WedgeIn,
    WedgeOut,
    WheelIn,
    WheelOut,
    SplitIn,
    SplitOut,
    ZoomIn,
    ZoomOut,
    GrowShrink,
    Spin,
    Transparency,
    FontColor,
    FillColor,
    LineColor,
    MotionPath,
}
#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(tag = "command", content = "points")]
pub enum MotionPathCommand {
    M([f64; 2]),
    L([f64; 2]),
    C([f64; 6]),
    Z,
}
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum MotionPathOrigin {
    Layout,
    Parent,
}
impl MotionPathOrigin {
    pub(crate) fn as_xml(self) -> &'static str {
        match self {
            Self::Layout => "layout",
            Self::Parent => "parent",
        }
    }
}
#[derive(Debug, Clone, PartialEq, Serialize)]
pub struct ShowMotionPath {
    #[serde(rename = "presetId", skip_serializing_if = "Option::is_none")]
    pub preset_id: Option<u32>,
    pub commands: Vec<MotionPathCommand>,
    pub origin: MotionPathOrigin,
    pub rotation: f64,
    #[serde(rename = "rotationCenter", skip_serializing_if = "Option::is_none")]
    pub rotation_center: Option<[f64; 2]>,
    pub hold: bool,
    pub accelerate: u32,
    pub decelerate: u32,
}
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub enum ShowWipeDirection {
    Up,
    Right,
    Down,
    Left,
}
#[derive(Debug, Clone, Copy, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub enum ShowZoomAnchor {
    Center,
    Bottom,
}

#[derive(Debug, Clone, PartialEq, Serialize)]
pub struct ShowZoom {
    // The bottom-anchored preset calculates its scale from the object's area.
    pub scale: Option<f64>,
    pub anchor: Option<ShowZoomAnchor>,
}
#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ShowAnimation {
    #[serde(skip_serializing_if = "Option::is_none")]
    pub timing_id: Option<u32>,
    pub target: u32,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub paragraph_range: Option<[u32; 2]>,
    #[serde(skip_serializing_if = "is_default")]
    pub background: bool,
    pub kind: ShowAnimationKind,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub hide_after: Option<ShowHideAfter>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub dim_on_next_click: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub wipe_direction: Option<ShowWipeDirection>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub fly_edge: Option<[i8; 2]>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub stretch_edge: Option<[i8; 2]>,
    #[serde(skip_serializing_if = "Vec::is_empty")]
    pub trajectory: Vec<ShowTrajectoryTrack>,
    #[serde(skip_serializing_if = "is_default")]
    pub trajectory_letter_delay_ms: f64,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub zoom: Option<ShowZoom>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub scale_emphasis: Option<ShowScaleEmphasis>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub spin: Option<ShowSpin>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub opacity: Option<f64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub color_emphasis: Option<ShowColorEmphasis>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub color_reveal: Option<ShowColorReveal>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub text_emphasis: Option<ShowTextEmphasis>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub composite_color: Option<ShowCompositeColor>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub reveal_inward: Option<bool>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub reveal_vertical: Option<bool>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub strip_edge: Option<[i8; 2]>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub wheel_spokes: Option<u8>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub motion_path: Option<ShowMotionPath>,
    pub offset_ms: u32,
    pub delay_ms: u32,
    pub duration_ms: u32,
    #[serde(skip_serializing_if = "is_default")]
    pub repeat: ShowAnimationRepeat,
    #[serde(skip_serializing_if = "is_default")]
    pub speed: ShowAnimationSpeed,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub relative: Option<AnimationReference>,
    #[serde(skip)]
    pub(crate) local_offset_ms: u32,
    #[serde(skip)]
    pub(crate) native_order: usize,
}
#[derive(Debug, Clone, Copy, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub enum ShowHideAfter {
    AnimationEnd,
    NextClick,
}
#[derive(Debug, Clone, Copy, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ShowScaleEmphasis {
    pub factor: [f64; 2],
    pub hold: bool,
    pub auto_reverse: bool,
}
#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ShowColorEmphasis {
    pub color: Option<String>,
    pub hold: bool,
    pub auto_reverse: bool,
}

#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ShowColorReveal {
    pub text: Option<[String; 2]>,
    pub fill: Option<[String; 2]>,
    pub letter_interval: f64,
}

#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ShowCompositeColor {
    pub tracks: Vec<ShowCompositeColorTrack>,
    pub delay_ms: u32,
    pub duration_ms: u32,
    pub speed: ShowAnimationSpeed,
    #[serde(skip_serializing_if = "Vec::is_empty")]
    pub time_filter: Vec<[f64; 2]>,
    pub letter_delay_ms: f64,
    pub auto_reverse: bool,
    pub hold: bool,
}

#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ShowCompositeColorTrack {
    pub property: &'static str,
    pub target: Option<String>,
    pub hsl_delta: Option<[f64; 3]>,
    pub discrete: bool,
}

#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ShowTextEmphasis {
    pub tracks: Vec<ShowTextEmphasisTrack>,
    pub letter_delay_ms: f64,
}

#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ShowTextEmphasisTrack {
    pub property: &'static str,
    pub frames: Vec<(f64, String)>,
    pub hold: bool,
}

#[derive(Debug, Clone, Copy, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ShowSpin {
    pub degrees: f64,
    pub hold: bool,
    pub auto_reverse: bool,
}
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AnimationReference {
    pub timing_id: u32,
    pub after_end: bool,
}
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields, default)]
pub struct ShowAnimationRepeat {
    pub count_thousandths: Option<u32>,
    pub duration_ms: Option<u32>,
    pub indefinite: bool,
}

#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ShowAnimationSpeed {
    pub accelerate: u32,
    pub decelerate: u32,
}

#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ShowTrajectoryTrack {
    pub property: &'static str,
    pub offset: f64,
    pub span: f64,
    pub speed: ShowAnimationSpeed,
    pub auto_reverse: bool,
    pub samples: Vec<[f64; 6]>,
    #[serde(skip_serializing_if = "Vec::is_empty")]
    pub time_filter: Vec<[f64; 2]>,
    #[serde(skip_serializing_if = "Vec::is_empty")]
    pub commands: Vec<MotionPathCommand>,
}

impl ShowAnimation {
    pub(crate) fn playback_duration_ms(&self) -> u32 {
        let duration = if matches!(self.kind, ShowAnimationKind::RandomEffectIn | ShowAnimationKind::RandomEffectOut)
            && self.duration_ms == 1
        {
            500
        } else {
            self.duration_ms
        };
        let cycle = if self.scale_emphasis.is_some_and(|scale| scale.auto_reverse)
            || self.spin.is_some_and(|spin| spin.auto_reverse)
            || self.color_emphasis.as_ref().is_some_and(|font| font.auto_reverse)
            || self.trajectory.is_empty() && self.composite_color.as_ref().is_some_and(|color| color.auto_reverse)
        {
            duration.saturating_mul(2)
        } else {
            duration
        };
        if cycle == 0 || self.repeat == ShowAnimationRepeat::default() {
            return cycle;
        }
        let by_count = self.repeat.count_thousandths.map_or(u32::MAX, |count| {
            (u64::from(cycle) * u64::from(count))
                .div_ceil(1000)
                .min(u64::from(u32::MAX)) as u32
        });
        by_count.min(self.repeat.duration_ms.unwrap_or(u32::MAX))
    }
    pub(crate) fn duration_id(&self) -> Option<u32> {
        (!matches!(
            self.kind,
            ShowAnimationKind::Appear | ShowAnimationKind::Disappear | ShowAnimationKind::Transparency
                | ShowAnimationKind::ChangeFont | ShowAnimationKind::ChangeFontStyle | ShowAnimationKind::BoldReveal
        ))
        .then_some(self.timing_id)
        .flatten()
    }
}

#[derive(Clone, Copy, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", from = "AnimationTimingInput")]
pub(crate) struct AnimationTiming {
    #[serde(skip_serializing_if = "Option::is_none")]
    pub duration_ms: Option<u32>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub delay_ms: Option<u32>,
}

#[derive(Deserialize)]
#[serde(untagged)]
enum AnimationTimingInput {
    Duration(u32),
    Properties {
        #[serde(rename = "durationMs")]
        duration_ms: Option<u32>,
        #[serde(rename = "delayMs")]
        delay_ms: Option<u32>,
    },
}

impl From<AnimationTimingInput> for AnimationTiming {
    fn from(input: AnimationTimingInput) -> Self {
        match input {
            AnimationTimingInput::Duration(duration) => Self {
                duration_ms: Some(duration),
                delay_ms: None,
            },
            AnimationTimingInput::Properties {
                duration_ms,
                delay_ms,
            } => Self {
                duration_ms,
                delay_ms,
            },
        }
    }
}
#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ShowAnimationStep {
    pub on_click: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub trigger: Option<u32>,
    #[serde(skip_serializing_if = "std::ops::Not::not")]
    pub can_move_earlier: bool,
    #[serde(skip_serializing_if = "std::ops::Not::not")]
    pub can_move_later: bool,
    pub effects: Vec<ShowAnimation>,
}

#[derive(Debug, Clone, Serialize)]
pub struct Slide {
    #[serde(
        serialize_with = "serialize_transition_settings",
        skip_serializing_if = "transition_is_absent"
    )]
    pub transition: SlideTransitionValue,
    pub transition_version: u64,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub transition_sound: Option<TransitionSound>,
    pub hidden_in_show: bool,
    pub visibility_version: u64,
    pub name: String,
    pub name_version: u64,
    #[serde(skip_serializing_if = "Vec::is_empty")]
    pub show_animations: Vec<ShowAnimationStep>,
    pub animation_version: u64,
    #[serde(skip)]
    pub(crate) animation_native: Option<String>,
    pub id: String,
    pub theme: Option<String>,
    pub layout: Option<String>,
    pub layout_version: u64,
    pub appearance: TemplateAppearance,
    pub show_master_shapes: bool,
    pub other_placeholder_indices: Vec<u32>,
    #[serde(skip)]
    pub graphic_slot_sources: BTreeMap<u32, u32>,
    pub background: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub background_gradient: Option<Gradient>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub background_picture: Option<SlideBackgroundPicture>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub background_pattern: Option<PatternFill>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub background_overlay: Option<BackgroundOverlay>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub background_inner_shadow: Option<BackgroundShadow>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub background_glow: Option<BackgroundGlow>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub background_outer_shadow: Option<BackgroundOuterShadow>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub background_reflection: Option<BackgroundReflection>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub background_opacity: Option<f64>,
    #[serde(default, skip_serializing_if = "BackgroundEdges::is_empty")]
    pub background_edges: BackgroundEdges,
    #[serde(serialize_with = "serialize_visible_shapes")]
    pub shapes: Vec<Shape>,
    pub tables: Vec<Table>,
    #[serde(skip_serializing_if = "Vec::is_empty")]
    pub unavailable: Vec<UnavailableObject>,
    #[serde(flatten)]
    pub grouping: Grouping,
    pub grouping_version: u64,
    pub notes: SpeakerNotes,
}
fn transition_is_absent(value: &SlideTransitionValue) -> bool {
    value.settings.is_none()
}

fn serialize_transition_settings<S: serde::Serializer>(
    value: &SlideTransitionValue,
    serializer: S,
) -> Result<S::Ok, S::Error> {
    value.settings.serialize(serializer)
}

fn serialize_visible_shapes<S: serde::Serializer>(
    shapes: &[Shape],
    serializer: S,
) -> Result<S::Ok, S::Error> {
    use serde::ser::SerializeSeq;
    let shape_count = shapes.iter().filter(|shape| !shape.covered_content).count();
    let mut seq = serializer.serialize_seq(Some(shape_count))?;
    for shape in shapes.iter().filter(|shape| !shape.covered_content) {
        seq.serialize_element(shape)?;
    }
    seq.end()
}
impl Slide {
    pub(crate) fn connection_targets(&self) -> impl Iterator<Item = ConnectionTarget<'_>> {
        self.visible_shapes()
            .map(ConnectionTarget::Shape)
            .chain(self.tables.iter().map(ConnectionTarget::Table))
    }
    pub(crate) fn filled_graphic_slots(&self) -> impl Iterator<Item = u32> + '_ {
        self.shapes
            .iter()
            .filter(|shape| {
                shape.picture.is_some() || shape.chart.is_some() || shape.media.is_some()
            })
            .filter_map(Shape::placeholder_index)
            .chain(
                self.tables
                    .iter()
                    .filter_map(|table| table.placeholder.as_ref().map(|slot| slot.index)),
            )
    }
    pub(crate) fn update_content_slots(&mut self) {
        let filled: std::collections::BTreeSet<_> = self.filled_graphic_slots().collect();
        for shape in &mut self.shapes {
            shape.covered_content = shape.is_blank_content_slot()
                && shape
                    .placeholder
                    .as_ref()
                    .is_some_and(|slot| filled.contains(&slot.index));
        }
    }

    pub(crate) fn can_fill_graphic_slot(&self, index: u32) -> bool {
        let mut occupants = self
            .visible_shapes()
            .filter(|shape| shape.placeholder_index() == Some(index));
        let has_space = occupants
            .next()
            .is_none_or(|shape| shape.is_blank_content_slot() && self.is_top_level(shape))
            && occupants.next().is_none();
        !self.other_placeholder_indices.contains(&index)
            && !self.tables.iter().any(|table| {
                table
                    .placeholder
                    .as_ref()
                    .is_some_and(|slot| slot.index == index)
            })
            && has_space
    }

    pub(crate) fn visible_shapes(&self) -> impl Iterator<Item = &Shape> {
        self.shapes.iter().filter(|shape| !shape.covered_content)
    }
    pub(crate) fn blank_content(&self, index: u32) -> Option<&Shape> {
        self.shapes
            .iter()
            .find(|shape| shape.placeholder_index() == Some(index) && shape.is_blank_content_slot())
    }

    pub(crate) fn replaced_slot_number(&self, index: u32) -> Option<u32> {
        self.blank_content(index)
            .and_then(|shape| object_number(&shape.id))
            .or_else(|| self.graphic_slot_sources.get(&index).copied())
    }
    pub(crate) fn retarget_connectors(&mut self, from: u32, to: u32, version: u64) {
        for shape in &mut self.shapes {
            for end in shape.connections.iter_mut().flatten() {
                if end.target == from {
                    end.target = to;
                    shape.connections_version = version;
                }
            }
        }
    }

    pub(crate) fn has_placeholder(&self, index: u32) -> bool {
        self.other_placeholder_indices.contains(&index)
            || self
                .visible_shapes()
                .any(|shape| shape.placeholder_index() == Some(index))
            || self.tables.iter().any(|table| {
                table
                    .placeholder
                    .as_ref()
                    .is_some_and(|slot| slot.index == index)
            })
    }
    pub fn top_level_shapes_in_stack(&self) -> impl Iterator<Item = &Shape> {
        self.shapes_in_stack()
            .into_iter()
            .filter(|shape| self.is_top_level(shape))
    }

    pub fn is_top_level(&self, shape: &Shape) -> bool {
        object_number(&shape.id).is_some_and(|id| {
            !self
                .grouping
                .groups
                .iter()
                .any(|group| group.children.contains(&id))
        })
    }

    pub fn notes_key(&self) -> String {
        format!("{}#notes", self.id)
    }

    pub fn group_layout_key(&self) -> String {
        format!("{}#group-layout", self.id)
    }

    pub fn visible_grouping(&self) -> Grouping {
        let mut layout = self.grouping.clone();
        let mut objects: Vec<_> = self
            .visible_shapes()
            .filter_map(|shape| Some((shape.layer, object_number(&shape.id)?)))
            .chain(self.tables.iter().filter_map(|table| {
                Some((
                    table.rows.first()?.first()?.layer,
                    object_number(&table.id)?,
                ))
            }))
            .collect();
        objects.sort_unstable();
        let ids: std::collections::BTreeSet<_> = objects
            .iter()
            .map(|&(_, id)| id)
            .chain(layout.groups.iter().map(|g| g.id))
            .collect();
        layout.roots.retain(|id| ids.contains(id));
        let mut assigned: std::collections::BTreeSet<_> = layout.roots.iter().copied().collect();
        for group in &mut layout.groups {
            group.children.retain(|id| ids.contains(id));
            assigned.extend(group.children.iter().copied());
        }
        for (_, id) in objects {
            if assigned.insert(id) {
                layout.roots.push(id);
            }
        }
        layout.groups.sort_by_key(|group| group.id);
        layout
    }

    pub fn shapes_in_stack(&self) -> Vec<&Shape> {
        let mut shapes: Vec<_> = self.visible_shapes().collect();
        if self.grouping_version > 0 {
            let ranks = self.stack_ranks();
            shapes.sort_by_key(|shape| {
                (
                    object_number(&shape.id)
                        .and_then(|id| ranks.get(&id))
                        .copied()
                        .unwrap_or(usize::MAX),
                    shape.layer,
                )
            });
        }
        shapes
    }

    pub fn tables_in_stack(&self) -> Vec<&Table> {
        let mut tables: Vec<_> = self.tables.iter().collect();
        if self.grouping_version > 0 {
            let ranks = self.stack_ranks();
            tables.sort_by_key(|table| {
                object_number(&table.id)
                    .and_then(|id| ranks.get(&id))
                    .copied()
                    .unwrap_or(usize::MAX)
            });
        }
        tables
    }

    fn stack_ranks(&self) -> BTreeMap<u32, usize> {
        let groups: BTreeMap<_, _> = self
            .grouping
            .groups
            .iter()
            .map(|group| (group.id, group))
            .collect();
        let mut pending: Vec<_> = self.grouping.roots.iter().rev().copied().collect();
        let mut ranks = BTreeMap::new();
        while let Some(id) = pending.pop() {
            let next = ranks.len();
            if let std::collections::btree_map::Entry::Vacant(slot) = ranks.entry(id) {
                slot.insert(next);
                if let Some(group) = groups.get(&id) {
                    pending.extend(group.children.iter().rev());
                }
            }
        }
        ranks
    }

    pub fn objects(&self) -> impl Iterator<Item = &Shape> {
        self.all_objects().filter(|shape| !shape.covered_content)
    }
    pub(crate) fn all_objects(&self) -> impl Iterator<Item = &Shape> {
        self.shapes
            .iter()
            .chain(self.tables.iter().flat_map(|t| t.rows.iter().flatten()))
    }
    pub fn objects_mut(&mut self) -> impl Iterator<Item = &mut Shape> {
        self.all_objects_mut()
            .filter(|shape| !shape.covered_content)
    }
    pub(crate) fn all_objects_mut(&mut self) -> impl Iterator<Item = &mut Shape> {
        self.shapes.iter_mut().chain(
            self.tables
                .iter_mut()
                .flat_map(|t| t.rows.iter_mut().flatten()),
        )
    }
}
#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ShowProperties {
    #[serde(flatten)]
    pub settings: ShowSettings,
    pub version: u64,
}

#[derive(Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct ShowSettings {
    #[serde(default, skip_serializing_if = "ShowType::is_speaker")]
    pub show_type: ShowType,
    pub looping: bool,
    pub use_timings: bool,
    pub show_animation: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub slide_range: Option<[usize; 2]>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub custom_show: Option<u32>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub custom_shows: Vec<CustomShow>,
}

#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum ShowType {
    #[default]
    Speaker,
    Browse,
    Kiosk,
}

impl ShowType {
    pub fn is_speaker(&self) -> bool {
        *self == Self::Speaker
    }

    pub(crate) fn native(self) -> &'static str {
        match self {
            Self::Speaker => "present",
            Self::Browse => "browse",
            Self::Kiosk => "kiosk",
        }
    }
}

#[derive(Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct CustomShow {
    pub id: u32,
    pub name: String,
    pub slides: Vec<String>,
}

#[derive(Clone, Serialize)]
pub struct Deck {
    pub width: f64,
    pub height: f64,
    #[serde(skip)]
    pub(crate) first_slide_number: i32,
    pub slides: Vec<Slide>,
    pub show_properties: ShowProperties,
    #[serde(skip)]
    pub(crate) bullet_pictures: BTreeMap<String, Picture>,
    pub warnings: Vec<String>,
    #[serde(rename = "editRestrictions", skip_serializing_if = "BTreeMap::is_empty")]
    pub(crate) import_restrictions: BTreeMap<String, BTreeSet<Option<String>>>,
    pub themes: BTreeMap<String, ThemePalette>,
    pub masters: Vec<SlideMaster>,
    pub layouts: Vec<SlideLayout>,
    pub print_masters:
        BTreeMap<crate::pptx::print_fields::Target, crate::pptx::print_fields::Master>,
}

impl Deck {
    pub(crate) fn refresh_dates(&mut self, clock: &DateClock) {
        for slide in &mut self.slides {
            for shape in slide.all_objects_mut() {
                shape.refresh_dates(clock);
            }
        }
    }

    pub(crate) fn slide_number(&self, index: usize) -> String {
        (i64::from(self.first_slide_number) + index as i64).to_string()
    }

    pub(crate) fn refresh_slide_numbers(&mut self, version: u64) {
        for index in 0..self.slides.len() {
            let number = self.slide_number(index);
            for shape in self.slides[index].all_objects_mut() {
                shape.refresh_slide_number(&number, version);
            }
        }
    }
}

#[derive(Debug, Clone, Serialize)]
pub struct SlideMaster {
    pub id: String,
    pub name: String,
    pub theme: Option<String>,
    pub layouts: Vec<String>,
    pub appearance: TemplateAppearance,
    pub placeholders: Vec<TemplatePlaceholder>,
    pub objects: Vec<TemplateObjectFrame>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub scene: Option<TemplateScene>,
}

#[derive(Debug, Clone, Serialize)]
pub struct SlideLayout {
    pub id: String,
    pub name: String,
    pub master: String,
    pub kind: String,
    pub text_slots: Vec<LayoutTextSlot>,
    pub picture_slots: Vec<LayoutTextSlot>,
    pub chart_slots: Vec<LayoutTextSlot>,
    pub table_slots: Vec<LayoutTextSlot>,
    pub appearance: TemplateAppearance,
    pub placeholders: Vec<TemplatePlaceholder>,
    pub objects: Vec<TemplateObjectFrame>,
    pub show_master_shapes: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub scene: Option<TemplateScene>,
}

#[derive(Debug, Clone, Serialize)]
pub struct UnavailableObject {
    pub bounds: [f64; 4],
    pub reason: String,
    pub rotation: f64,
}

#[derive(Debug, Clone, Serialize)]
pub struct TemplateScene {
    pub shapes: Vec<Shape>,
    pub tables: Vec<Table>,
    #[serde(skip_serializing_if = "Vec::is_empty")]
    pub unavailable: Vec<UnavailableObject>,
    #[serde(flatten)]
    pub grouping: Grouping,
}

#[derive(Debug, Clone, Serialize)]
pub struct TemplatePlaceholder {
    pub index: u32,
    pub native_id: u32,
    pub number: usize,
    pub name: String,
    pub kind: String,
    pub bounds: Option<[f64; 5]>,
    pub can_reset: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub(crate) paint: Option<Box<PlaceholderFill>>,
    #[serde(skip)]
    pub(crate) resolved: PlaceholderFrame,
}

#[derive(Debug, Clone, Serialize)]
pub struct TemplateObjectFrame {
    pub object: u32,
    pub number: usize,
    pub is_picture: bool,
    pub is_connector: bool,
    #[serde(skip_serializing_if = "std::ops::Not::not")]
    pub is_group: bool,
    #[serde(skip_serializing_if = "std::ops::Not::not")]
    pub is_table: bool,
    #[serde(skip_serializing_if = "std::ops::Not::not")]
    pub is_chart: bool,
    pub name: String,
    pub bounds: [f64; 5],
    pub flips: [bool; 2],
    pub runs: Vec<TemplateRun>,
    #[serde(skip)]
    pub(crate) resolved: PlaceholderFrame,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct TemplateRun {
    pub source: [usize; 2],
    pub text: String,
    pub style: RunStyle,
}

#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
#[serde(tag = "mode", rename_all = "camelCase")]
pub enum TemplateBackground {
    #[default]
    Inherit,
    Solid {
        color: String,
    },
    Gradient {
        gradient: Gradient,
    },
    Picture {
        picture: BackgroundPicture,
    },
    Pattern {
        pattern: PatternFill,
    },
    Native,
}

impl TemplateBackground {
    pub(crate) fn stored(&self) -> Self {
        let mut background = self.clone();
        match &mut background {
            Self::Gradient { gradient } => gradient.clear_resolved_colors(),
            Self::Pattern { pattern } => {
                for paint in [&mut pattern.foreground, &mut pattern.background] {
                    if paint.binding.is_some() {
                        paint.color = Some("#000000".into());
                    }
                }
            }
            Self::Picture { picture } => {
                for paint in picture
                    .duotone
                    .iter_mut()
                    .flatten()
                    .chain(&mut picture.replacement_color)
                {
                    if paint.binding.is_some() {
                        paint.color = Some("#000000".into());
                    }
                }
            }
            _ => {}
        }
        background
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub(crate) enum BackgroundEffectNode {
    Overlay,
    InnerShadow,
    SoftEdge,
    Blur,
    Glow,
    OuterShadow,
    Reflection,
}

#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
pub struct TemplateAppearance {
    pub name: Option<String>,
    pub background: TemplateBackground,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub(crate) background_effect_nodes: Option<Vec<BackgroundEffectNode>>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub background_edges: Option<BackgroundEdges>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub background_shadow: Option<TemplateShadow>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub background_glow: Option<TemplateGlow>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub background_outer_shadow: Option<TemplateOuterShadow>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub background_reflection: Option<TemplateReflection>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub background_overlay: Option<TemplateOverlay>,
    pub version: u64,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub(crate) frames: Option<BTreeMap<String, PlaceholderFrame>>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub(crate) placeholder_fills: Option<BTreeMap<String, Option<FillStyle>>>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub(crate) object_frames: Option<BTreeMap<String, PlaceholderFrame>>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub(crate) object_names: Option<BTreeMap<String, Option<String>>>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub(crate) object_runs: Option<BTreeMap<String, Vec<TemplateRun>>>,
    #[serde(default, skip_serializing_if = "BTreeMap::is_empty")]
    pub(crate) table_cells: BTreeMap<String, Edits>,
    #[serde(default, skip_serializing_if = "BTreeMap::is_empty")]
    pub(crate) chart_values: BTreeMap<String, TemplateChartValues>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub(crate) object_paints: Option<BTreeMap<String, TemplateObjectPaint>>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub(crate) object_presets: Option<BTreeMap<String, PresetOutline>>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub(crate) object_crops: Option<BTreeMap<String, [i32; 4]>>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub(crate) object_picture_sources: Option<BTreeMap<String, String>>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub(crate) object_picture_appearances: Option<BTreeMap<String, PictureAppearance>>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub(crate) text_orientations: Option<BTreeMap<String, Option<TextBodyOrientation>>>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub(crate) text_anchors: Option<BTreeMap<String, Option<TextBodyAnchor>>>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub(crate) text_layouts: Option<BTreeMap<String, TextBodyLayout>>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub(crate) paragraph_alignments: Option<BTreeMap<String, Vec<Option<String>>>>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub(crate) paragraph_directions: Option<BTreeMap<String, Vec<Option<bool>>>>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub(crate) paragraph_indents: Option<BTreeMap<String, Vec<[Option<i32>; 2]>>>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub(crate) paragraph_markers: Option<BTreeMap<String, Vec<Option<TemplateParagraphMarker>>>>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub(crate) paragraph_spacings: Option<BTreeMap<String, Vec<ParagraphSpacing>>>,
    #[serde(default, skip_serializing_if = "TemplateObjectChanges::is_empty")]
    pub(crate) object_changes: TemplateObjectChanges,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub(crate) object_order: Option<Vec<u32>>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub(crate) group_orders: Option<BTreeMap<String, Vec<u32>>>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub(crate) authored_groups: Option<BTreeMap<String, GroupTransform>>,
    #[serde(default)]
    pub(crate) group_object_details: bool,
}

#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
pub(crate) struct TemplateChartValues {
    pub data: Option<Box<ChartData>>,
    pub style: Option<Box<ChartStyle>>,
}

#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
pub(crate) struct TemplateObjectChanges {
    pub added: Vec<TemplateAddedObject>,
    pub removed: BTreeSet<u32>,
}

impl TemplateObjectChanges {
    pub fn is_empty(&self) -> bool {
        self.added.is_empty() && self.removed.is_empty()
    }
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub(crate) struct TemplateAddedObject {
    pub id: u32,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub parent: Option<u32>,
    pub text: String,
    pub kind: Option<GeometryKind>,
    pub gradient: Option<Gradient>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub fill: Option<FillStyle>,
    pub bounds: [f64; 4],
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub arrows: Option<[ArrowEnd; 2]>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub image: Option<InsertedImage>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub placeholder: Option<TemplatePlaceholderKind>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub date_field: Option<crate::date_field::DateField>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub table: Option<crate::pptx::TableSpec>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub chart: Option<Box<TemplateAddedChart>>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub copied: Option<CopiedTemplateObject>,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub(crate) struct TemplateAddedChart {
    pub stamp: String,
    pub chart: InsertedChart,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub(crate) struct CopiedTemplateObject {
    pub markup: String,
    pub last_id: u32,
    #[serde(default)]
    pub images: Vec<InsertedImage>,
}

impl TemplateAddedObject {
    pub(crate) fn images(&self) -> impl Iterator<Item = &InsertedImage> {
        self.image
            .iter()
            .chain(self.copied.iter().flat_map(|copy| copy.images.iter()))
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum TemplatePlaceholderKind {
    Title,
    Body,
    #[serde(rename = "obj")]
    Content,
    SubTitle,
    #[serde(rename = "pic")]
    Picture,
    Chart,
    #[serde(rename = "tbl")]
    Table,
    #[serde(rename = "dt", alias = "date")]
    Date,
    #[serde(rename = "ftr", alias = "footer")]
    Footer,
    #[serde(rename = "sldNum", alias = "slideNumber")]
    SlideNumber,
}

impl TemplatePlaceholderKind {
    pub(crate) fn native(self) -> &'static str {
        match self {
            Self::Title => "title",
            Self::Body => "body",
            Self::Content => "obj",
            Self::SubTitle => "subTitle",
            Self::Picture => "pic",
            Self::Chart => "chart",
            Self::Table => "tbl",
            Self::Date => "dt",
            Self::Footer => "ftr",
            Self::SlideNumber => "sldNum",
        }
    }

    pub(crate) fn label(self) -> &'static str {
        match self {
            Self::Title => "标题占位符",
            Self::Body => "正文占位符",
            Self::Content => "内容占位符",
            Self::SubTitle => "副标题占位符",
            Self::Picture => "图片占位符",
            Self::Chart => "图表占位符",
            Self::Table => "表格占位符",
            Self::Date => "日期占位符",
            Self::Footer => "页脚占位符",
            Self::SlideNumber => "页码占位符",
        }
    }

    pub(crate) fn is_graphic(self) -> bool {
        matches!(self, Self::Picture | Self::Chart | Self::Table)
    }

    pub(crate) fn footer_column(self) -> Option<usize> {
        match self {
            Self::Date => Some(0),
            Self::Footer => Some(1),
            Self::SlideNumber => Some(2),
            _ => None,
        }
    }
}

#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
pub struct TemplateObjectPaint {
    pub fill: Option<FillStyle>,
    pub stroke: Option<Stroke>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub arrows: Option<[ArrowEnd; 2]>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub connections: Option<Connections>,
}

impl TemplateAppearance {
    pub(crate) fn object_position(&self, id: u32) -> Option<(Option<u32>, usize)> {
        if let Some(index) = self
            .object_order
            .as_ref()?
            .iter()
            .position(|object| *object == id)
        {
            return Some((None, index));
        }
        self.group_orders
            .as_ref()?
            .iter()
            .find_map(|(group, order)| {
                let parent = group.parse().ok()?;
                order
                    .iter()
                    .position(|object| *object == id)
                    .map(|index| (Some(parent), index))
            })
    }

    pub(crate) fn restore_object_order(&mut self, current: &Self) {
        if self.group_orders.is_none() {
            self.group_orders.clone_from(&current.group_orders);
        }
        if self.object_order.is_some() {
            return;
        }
        self.object_order = current.object_order.clone();
        if let Some(order) = &mut self.object_order {
            order.retain(|id| {
                !self.object_changes.removed.contains(id)
                    && !current.object_changes.added.iter().any(|object| {
                        object.id == *id
                            && !self
                                .object_changes
                                .added
                                .iter()
                                .any(|candidate| candidate.id == *id)
                    })
            });
            for id in self
                .object_changes
                .added
                .iter()
                .filter(|object| object.parent.is_none())
                .map(|object| object.id)
            {
                if !order.contains(&id) {
                    order.push(id);
                }
            }
        }
    }

    pub(crate) fn blank_slide() -> Self {
        Self {
            background: TemplateBackground::Solid {
                color: "#FFFFFF".into(),
            },
            background_edges: Some(BackgroundEdges::default()),
            background_shadow: Some(TemplateShadow::Disabled),
            background_glow: Some(TemplateGlow::Disabled),
            background_outer_shadow: Some(TemplateOuterShadow::Disabled),
            background_reflection: Some(TemplateReflection::Disabled),
            background_overlay: Some(TemplateOverlay::Disabled),
            ..Self::default()
        }
    }

    pub fn value(&self) -> String {
        self.serialized_value(true)
    }

    pub(crate) fn native_value(&self) -> String {
        self.serialized_value(false)
    }

    fn serialized_value(&self, include_edits: bool) -> String {
        let mut object_paints = serde_json::json!(self.object_paints);
        if let Some(paints) = object_paints.as_object_mut() {
            paints.retain(|_, paint| {
                if paint["connections"]
                    .as_array()
                    .is_some_and(|ends| ends.iter().all(serde_json::Value::is_null))
                {
                    let paint = paint.as_object_mut().expect("模板对象样式为键值对");
                    paint.remove("connections");
                    return paint.values().any(|value| !value.is_null());
                }
                true
            });
        }
        let mut value = serde_json::json!([
            self.name,
            self.background.stored(),
            self.frames,
            self.object_frames,
            self.object_runs,
            object_paints,
            self.background_edges,
            self.background_shadow.as_ref().map(TemplateShadow::stored),
            self.background_overlay
                .as_ref()
                .map(TemplateOverlay::stored)
        ]);
        if let Some(fills) = &self.placeholder_fills {
            let explicit = fills
                .iter()
                .filter(|(_, fill)| fill.is_some())
                .collect::<BTreeMap<_, _>>();
            if !explicit.is_empty() {
                value
                    .as_array_mut()
                    .unwrap()
                    .push(serde_json::json!({ "placeholderFills": explicit }));
            }
        }
        if let Some(glow @ TemplateGlow::Enabled { .. }) = &self.background_glow {
            value
                .as_array_mut()
                .unwrap()
                .push(serde_json::json!({"backgroundGlow": glow.stored()}));
        }
        if let Some(shadow @ TemplateOuterShadow::Enabled { .. }) = &self.background_outer_shadow {
            value
                .as_array_mut()
                .unwrap()
                .push(serde_json::json!({"backgroundOuterShadow": shadow.stored()}));
        }
        if let Some(reflection @ TemplateReflection::Enabled { .. }) = &self.background_reflection {
            value
                .as_array_mut()
                .unwrap()
                .push(serde_json::json!({"backgroundReflection": reflection}));
        }
        if let Some(crops) = &self.object_crops
            && !crops.is_empty()
        {
            value.as_array_mut().unwrap().push(serde_json::json!(crops));
        }
        if let Some(sources) = &self.object_picture_sources
            && !sources.is_empty()
        {
            value
                .as_array_mut()
                .unwrap()
                .push(serde_json::json!({"objectPictureSources": sources}));
        }
        if let Some(presets) = &self.object_presets
            && !presets.is_empty()
        {
            value
                .as_array_mut()
                .unwrap()
                .push(serde_json::json!({"objectPresets": presets}));
        }
        if let Some(appearances) = &self.object_picture_appearances
            && !appearances.is_empty()
        {
            value
                .as_array_mut()
                .unwrap()
                .push(serde_json::json!(appearances));
        }
        if let Some(orientations) = &self.text_orientations
            && orientations.values().any(Option::is_some)
        {
            value
                .as_array_mut()
                .unwrap()
                .push(serde_json::json!({"textOrientations": orientations}));
        }
        if let Some(anchors) = &self.text_anchors
            && anchors.values().any(Option::is_some)
        {
            value
                .as_array_mut()
                .unwrap()
                .push(serde_json::json!({"textAnchors": anchors}));
        }
        if let Some(layouts) = &self.text_layouts
            && layouts
                .values()
                .any(|layout| *layout != TextBodyLayout::default())
        {
            value
                .as_array_mut()
                .unwrap()
                .push(serde_json::json!({"textLayouts": layouts}));
        }
        if let Some(alignments) = &self.paragraph_alignments
            && alignments.values().flatten().any(Option::is_some)
        {
            value
                .as_array_mut()
                .unwrap()
                .push(serde_json::json!({"paragraphAlignments": alignments}));
        }
        if let Some(directions) = &self.paragraph_directions
            && directions.values().flatten().any(Option::is_some)
        {
            value
                .as_array_mut()
                .unwrap()
                .push(serde_json::json!({"paragraphDirections": directions}));
        }
        if let Some(indents) = &self.paragraph_indents
            && indents.values().flatten().flatten().any(Option::is_some)
        {
            value
                .as_array_mut()
                .unwrap()
                .push(serde_json::json!({"paragraphIndents": indents}));
        }
        if let Some(markers) = &self.paragraph_markers
            && markers.values().flatten().any(Option::is_some)
        {
            value
                .as_array_mut()
                .unwrap()
                .push(serde_json::json!({"paragraphMarkers": markers}));
        }
        if let Some(spacings) = &self.paragraph_spacings
            && spacings
                .values()
                .flatten()
                .any(|spacing| *spacing != ParagraphSpacing::default())
        {
            value
                .as_array_mut()
                .unwrap()
                .push(serde_json::json!({"paragraphSpacings": spacings}));
        }
        if let Some(names) = &self.object_names
            && names.values().any(Option::is_some)
        {
            value
                .as_array_mut()
                .unwrap()
                .push(serde_json::json!({"objectNames": names}));
        }
        if let Some(order) = &self.object_order {
            value
                .as_array_mut()
                .unwrap()
                .push(serde_json::json!({"objectOrder": order}));
        }
        if let Some(groups) = &self.group_orders
            && !groups.is_empty()
        {
            value
                .as_array_mut()
                .unwrap()
                .push(serde_json::json!({"groupOrders": groups}));
        }
        if include_edits && !self.table_cells.is_empty() {
            value
                .as_array_mut()
                .unwrap()
                .push(serde_json::json!({"tableCells": self.table_cells}));
        }
        if include_edits && !self.chart_values.is_empty() {
            value
                .as_array_mut()
                .unwrap()
                .push(serde_json::json!({"chartValues": self.chart_values}));
        }
        value.to_string()
    }
}

#[derive(Debug, Default, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct TemplateAppearanceEdit {
    pub name: Option<String>,
    pub background: Option<String>,
    pub background_gradient: Option<Gradient>,
    pub background_picture: Option<TemplatePictureEdit>,
    pub background_pattern: Option<PatternFill>,
    pub background_edges: Option<BackgroundEdgeEdit>,
    pub background_shadow: Option<BackgroundShadowEdit>,
    pub background_glow: Option<BackgroundGlowEdit>,
    pub background_outer_shadow: Option<BackgroundShadowEdit>,
    pub background_reflection: Option<BackgroundReflectionEdit>,
    pub background_overlay: Option<BackgroundOverlayEdit>,
    pub frame: Option<TemplateFrameEdit>,
    pub(crate) placeholder_fill: Option<TemplatePlaceholderFillEdit>,
    pub object_frame: Option<TemplateObjectFrameEdit>,
    pub(crate) object_name: Option<TemplateObjectNameEdit>,
    pub object_run: Option<TemplateRunEdit>,
    #[serde(default)]
    pub(crate) table_cells: Vec<TemplateCellEdit>,
    pub object_paint: Option<TemplatePaintEdit>,
    pub object_crop: Option<TemplateObjectCropEdit>,
    pub(crate) object_picture_appearance: Option<TemplateObjectPictureAppearanceEdit>,
    pub(crate) text_orientation: Option<TemplateTextBodyEdit>,
    pub(crate) text_anchor: Option<TemplateTextBodyEdit>,
    pub(crate) text_layout: Option<TemplateTextLayoutEdit>,
    #[serde(default)]
    pub(crate) paragraph_alignments: Vec<TemplateParagraphEdit>,
    #[serde(default)]
    pub(crate) paragraph_directions: Vec<TemplateParagraphEdit>,
    #[serde(default)]
    pub(crate) paragraph_indents: Vec<TemplateParagraphEdit>,
    #[serde(default)]
    pub(crate) paragraph_markers: Vec<TemplateParagraphEdit>,
    #[serde(default)]
    pub(crate) paragraph_spacings: Vec<TemplateParagraphEdit>,
    pub insert_object: Option<TemplateInsertObject>,
    pub(crate) insert_parent: Option<u32>,
    pub(crate) copy_object: Option<u32>,
    #[serde(default)]
    pub insert_picture: bool,
    pub(crate) replace_picture: Option<u32>,
    pub remove_object: Option<u32>,
    pub(crate) reorder_object: Option<TemplateOrderEdit>,
    pub(crate) group_objects: Option<TemplateGroupEdit>,
    pub(crate) ungroup_object: Option<u32>,
}

#[derive(Debug, Deserialize)]
#[serde(deny_unknown_fields)]
pub(crate) struct TemplatePlaceholderFillEdit {
    pub object: u32,
    pub fill: Option<FillStyle>,
}

#[derive(Debug, Deserialize)]
#[serde(deny_unknown_fields)]
pub(crate) struct TemplateGroupEdit {
    pub objects: Vec<u32>,
    pub name: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(tag = "kind", content = "choice", rename_all = "camelCase")]
pub(crate) enum TemplateParagraphMarker {
    Choice(MarkerChoice),
    Picture,
}

#[derive(Debug, Deserialize)]
#[serde(deny_unknown_fields)]
pub(crate) struct TemplateObjectNameEdit {
    pub object: u32,
    pub name: String,
}

#[derive(Debug, Deserialize)]
#[serde(deny_unknown_fields)]
pub(crate) struct TemplateParagraphEdit {
    pub key: String,
    pub paragraph: usize,
    pub value: String,
}

#[derive(Debug, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct TemplateTextBodyEdit {
    pub key: String,
    pub value: String,
}

#[derive(Debug, Clone, Copy, Default, PartialEq, Serialize, Deserialize)]
pub(crate) struct TextBodyLayout {
    pub insets: [Option<i32>; 4],
    pub wrap: Option<bool>,
}

impl TextBodyLayout {
    pub(crate) const INSET_NAMES: [&'static str; 4] = ["lIns", "tIns", "rIns", "bIns"];

    pub(crate) fn edit(
        &mut self,
        insets: Option<[Option<i32>; 4]>,
        wrap: Option<&str>,
    ) -> Result<()> {
        if let Some(insets) = insets {
            self.insets = insets;
        }
        if let Some(wrap) = wrap {
            self.wrap = match wrap {
                "on" => Some(true),
                "off" => Some(false),
                "inherit" => None,
                _ => bail!("自动换行应为 on、off 或 inherit"),
            };
        }
        Ok(())
    }

    pub(crate) fn attributes(self) -> impl Iterator<Item = (&'static str, Option<String>)> {
        let insets = self.insets.map(|side| side.map(|value| value.to_string()));
        let wrap = self.native_wrap().map(str::to_owned);
        Self::INSET_NAMES
            .into_iter()
            .zip(insets)
            .chain([("wrap", wrap)])
    }
    pub(crate) fn native_wrap(self) -> Option<&'static str> {
        self.wrap.map(|value| if value { "square" } else { "none" })
    }
}

#[derive(Deserialize, Ord, PartialOrd, Eq, PartialEq)]
#[serde(rename_all = "lowercase")]
pub(crate) enum TextInsetSide {
    Left,
    Top,
    Right,
    Bottom,
}

#[derive(Default, Deserialize)]
#[serde(deny_unknown_fields)]
pub(crate) struct TextBodyLayoutChange {
    pub insets: Option<[Option<i32>; 4]>,
    pub wrap: Option<String>,
    #[serde(default)]
    pub padding: std::collections::BTreeMap<TextInsetSide, Option<i32>>,
}

#[derive(Debug, Deserialize)]
#[serde(deny_unknown_fields)]
pub(crate) struct TemplateTextLayoutEdit {
    pub key: String,
    pub insets: Option<[Option<i32>; 4]>,
    pub wrap: Option<String>,
}

#[derive(Debug, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct TemplateObjectCropEdit {
    pub object: u32,
    pub crop: [i32; 4],
}

#[derive(Debug, Deserialize)]
#[serde(deny_unknown_fields)]
pub(crate) struct TemplateObjectPictureAppearanceEdit {
    pub object: u32,
    pub appearance: PictureAppearanceEdit,
}

#[derive(Debug, Default, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct TemplatePictureEdit {
    pub crop: Option<[i32; 4]>,
    pub inset: Option<[i32; 4]>,
    pub opacity: Option<u32>,
    pub alpha_replacement: Option<u32>,
    #[serde(default)]
    pub clear_alpha_replacement: bool,
    pub transparent_color: Option<String>,
    pub replacement_color: Option<String>,
    pub grayscale: Option<bool>,
    pub duotone: Option<[Option<String>; 2]>,
    #[serde(default)]
    pub clear_duotone: bool,
    pub bilevel_threshold: Option<u32>,
    #[serde(default)]
    pub clear_bilevel: bool,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub tile: Option<PictureTile>,
    #[serde(default)]
    pub stretch: bool,
}

#[derive(Debug, Default, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct TemplateInsertObject {
    #[serde(default)]
    pub text: String,
    pub kind: Option<GeometryKind>,
    pub gradient: Option<Gradient>,
    pub fill: Option<FillStyle>,
    pub arrows: Option<[ArrowEnd; 2]>,
    pub placeholder: Option<TemplatePlaceholderKind>,
    pub(crate) table: Option<crate::pptx::TableSpec>,
    pub(crate) chart: Option<Box<crate::pptx::chart::ChartRequest>>,
}

#[derive(Debug, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct TemplatePaintEdit {
    pub object: u32,
    pub fill: Option<serde_json::Value>,
    pub stroke: Option<serde_json::Value>,
    pub arrows: Option<[Option<String>; 2]>,
    pub connections: Option<Connections>,
    pub preset: Option<String>,
    pub route: Option<Vec<f64>>,
}

#[derive(Debug, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct TemplateRunEdit {
    pub object: u32,
    pub source: [usize; 2],
    pub text: Option<String>,
    #[serde(default)]
    pub style: RunStyle,
}

#[derive(Debug, Deserialize)]
#[serde(deny_unknown_fields)]
pub(crate) struct TemplateOrderEdit {
    pub object: u32,
    pub order: String,
}

#[derive(Debug, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct TemplateFrameEdit {
    pub index: u32,
    pub bounds: Option<[Option<f64>; 5]>,
}

#[derive(Debug, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct TemplateObjectFrameEdit {
    pub object: u32,
    pub bounds: [Option<f64>; 5],
    #[serde(default)]
    pub flips: [Option<bool>; 2],
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub(crate) struct TemplateCellEdit {
    pub object: u32,
    pub row: usize,
    pub col: usize,
    pub text: Option<String>,
    pub text_anchor: Option<String>,
    pub text_orientation: Option<String>,
    pub text_insets: Option<[Option<i32>; 4]>,
    pub text_wrap: Option<String>,
    pub paragraph_align: Option<String>,
}

impl TemplateCellEdit {
    pub(crate) fn paragraph_alignment_key(id: &str) -> String {
        format!("{id}:cell-paragraph-alignment")
    }
}

impl Deck {
    pub(crate) fn template_cell(
        &self,
        part: &str,
        object: u32,
        row: usize,
        col: usize,
    ) -> Result<&Shape> {
        self.template_scene(part)
            .and_then(|scene| {
                scene
                    .tables
                    .iter()
                    .find(|table| object_number(&table.id) == Some(object))
            })
            .and_then(|table| row.checked_sub(1).and_then(|row| table.rows.get(row)))
            .and_then(|cells| col.checked_sub(1).and_then(|col| cells.get(col)))
            .context("找不到模板表格单元格")
    }

    pub fn template_scene(&self, id: &str) -> Option<&TemplateScene> {
        self.masters
            .iter()
            .find(|master| master.id == id)
            .and_then(|master| master.scene.as_ref())
            .or_else(|| {
                self.layouts
                    .iter()
                    .find(|layout| layout.id == id)
                    .and_then(|layout| layout.scene.as_ref())
            })
    }

    pub fn template_scenes(&self) -> impl Iterator<Item = &TemplateScene> {
        self.masters
            .iter()
            .filter_map(|item| item.scene.as_ref())
            .chain(self.layouts.iter().filter_map(|item| item.scene.as_ref()))
    }

    pub fn part_appearances(&self) -> impl Iterator<Item = (&str, &TemplateAppearance)> {
        self.masters
            .iter()
            .map(|master| (master.id.as_str(), &master.appearance))
            .chain(
                self.layouts
                    .iter()
                    .map(|layout| (layout.id.as_str(), &layout.appearance)),
            )
            .chain(
                self.slides
                    .iter()
                    .map(|slide| (slide.id.as_str(), &slide.appearance)),
            )
    }

    pub fn part_appearance_mut(&mut self, id: &str) -> Option<&mut TemplateAppearance> {
        self.masters
            .iter_mut()
            .map(|master| (&master.id, &mut master.appearance))
            .chain(
                self.layouts
                    .iter_mut()
                    .map(|layout| (&layout.id, &mut layout.appearance)),
            )
            .chain(
                self.slides
                    .iter_mut()
                    .map(|slide| (&slide.id, &mut slide.appearance)),
            )
            .find_map(|(part, appearance)| (part == id).then_some(appearance))
    }

    pub fn template_placeholders(&self, id: &str) -> Option<&[TemplatePlaceholder]> {
        self.masters
            .iter()
            .find(|item| item.id == id)
            .map(|master| master.placeholders.as_slice())
            .or_else(|| {
                self.layouts
                    .iter()
                    .find(|item| item.id == id)
                    .map(|layout| layout.placeholders.as_slice())
            })
    }

    pub fn template_objects(&self, id: &str) -> Option<&[TemplateObjectFrame]> {
        self.masters
            .iter()
            .find(|item| item.id == id)
            .map(|master| master.objects.as_slice())
            .or_else(|| {
                self.layouts
                    .iter()
                    .find(|item| item.id == id)
                    .map(|layout| layout.objects.as_slice())
            })
    }
}

impl SlideLayout {
    pub(crate) fn has_table_slot(&self, slot: &GraphicPlaceholder) -> bool {
        let candidates = if slot.kind == "obj" {
            &self.text_slots
        } else {
            &self.table_slots
        };
        candidates
            .iter()
            .any(|candidate| candidate.kind == slot.kind && candidate.index == slot.index)
    }
    pub(crate) fn contains_slot(&self, slot: &LayoutTextSlot) -> bool {
        let candidates = match slot.kind.as_str() {
            "pic" => &self.picture_slots,
            "chart" => &self.chart_slots,
            "tbl" => &self.table_slots,
            _ => &self.text_slots,
        };
        candidates
            .iter()
            .any(|candidate| candidate.index == slot.index)
    }
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct GraphicPlaceholder {
    pub index: u32,
    pub kind: String,
}

impl From<&LayoutTextSlot> for GraphicPlaceholder {
    fn from(slot: &LayoutTextSlot) -> Self {
        Self {
            index: slot.index,
            kind: slot.kind.clone(),
        }
    }
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct LayoutTextSlot {
    pub index: u32,
    pub kind: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub orientation: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub size: Option<String>,
}

#[derive(Clone, Serialize, Deserialize)]
pub(crate) struct InsertedPlaceholder {
    pub layout: String,
    pub slot: LayoutTextSlot,
    pub name: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub picture: Option<InsertedPictureSlot>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub date: Option<DateField>,
}

#[derive(Clone, Copy, Serialize, Deserialize)]
pub(crate) struct InsertedPictureSlot {
    pub crop: Option<[i32; 4]>,
    pub frame: Option<PlaceholderFrame>,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
pub struct ThemePalette {
    pub name: String,
    pub colors: BTreeMap<String, String>,
    #[serde(default, skip_serializing_if = "BTreeMap::is_empty")]
    pub fonts: BTreeMap<String, String>,
    pub version: u64,
}
impl ThemePalette {
    pub(crate) fn settings(&self) -> impl Iterator<Item = (&String, &String)> {
        self.colors.iter().chain(&self.fonts)
    }
}

#[derive(Clone, Serialize, Deserialize)]
pub(crate) struct SlideTemplate {
    pub id: String,
    pub template: String,
    pub blank: bool,
}
pub type Edits = BTreeMap<String, String>;

#[derive(Default)]
pub(crate) struct PaintEdits {
    pub fill: Option<FillStyle>,
    pub stroke: Option<Stroke>,
}
impl PaintEdits {
    pub fn read(edits: &Edits, id: &str) -> Result<Self> {
        let fill = edits
            .get(&Field::Fill.key(id))
            .map(|value| serde_json::from_str(value))
            .transpose()?;
        let stroke = edits
            .get(&Field::Stroke.key(id))
            .map(|value| serde_json::from_str(value))
            .transpose()?;
        Ok(Self { fill, stroke })
    }
    pub fn len(&self) -> usize {
        usize::from(self.fill.is_some()) + usize::from(self.stroke.is_some())
    }
}

pub(crate) fn arrow_edits(edits: &Edits, id: &str) -> Result<[Option<ArrowEnd>; 2]> {
    let read = |field: Field| -> Result<Option<ArrowEnd>> {
        Ok(edits
            .get(&field.key(id))
            .map(|value| serde_json::from_str(value))
            .transpose()?)
    };
    Ok([read(Field::HeadEnd)?, read(Field::TailEnd)?])
}

pub(crate) fn line_bounds([x1, y1, x2, y2]: [f64; 4]) -> [f64; 4] {
    [x1.min(x2), y1.min(y2), (x2 - x1).abs(), (y2 - y1).abs()]
}

pub(crate) fn line_points(
    [x, y, w, h]: [f64; 4],
    flip_h: bool,
    flip_v: bool,
    rotation: f64,
) -> [f64; 4] {
    let (sin, cos) = rotation.to_radians().sin_cos();
    let dx = if flip_h { w } else { -w } / 2.;
    let dy = if flip_v { h } else { -h } / 2.;
    let (cx, cy) = (x + w / 2., y + h / 2.);
    let (dx, dy) = (dx * cos - dy * sin, dx * sin + dy * cos);
    [cx + dx, cy + dy, cx - dx, cy - dy]
}

pub(crate) fn connector_frame([x1, y1, x2, y2]: [f64; 4], rotation: f64) -> ([f64; 4], [bool; 2]) {
    let (sin, cos) = rotation.to_radians().sin_cos();
    let (dx, dy) = (x2 - x1, y2 - y1);
    let (dx, dy) = (dx * cos + dy * sin, -dx * sin + dy * cos);
    let (width, height) = (dx.abs(), dy.abs());
    (
        [
            (x1 + x2 - width) / 2.,
            (y1 + y2 - height) / 2.,
            width,
            height,
        ],
        [dx < 0., dy < 0.],
    )
}
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
pub(crate) enum ImageFormat {
    Png,
    Jpeg,
    Gif,
    Bmp,
    Svg,
    #[cfg(windows)]
    Emf,
    #[cfg(windows)]
    Wmf,
}
impl ImageFormat {
    pub fn extension(self) -> &'static str {
        match self {
            Self::Png => "png",
            Self::Jpeg => "jpg",
            Self::Gif => "gif",
            Self::Bmp => "bmp",
            Self::Svg => "svg",
            #[cfg(windows)]
            Self::Emf => "emf",
            #[cfg(windows)]
            Self::Wmf => "wmf",
        }
    }
    pub fn mime(self) -> &'static str {
        match self {
            Self::Png => "image/png",
            Self::Jpeg => "image/jpeg",
            Self::Gif => "image/gif",
            Self::Bmp => "image/bmp",
            Self::Svg => "image/svg+xml",
            #[cfg(windows)]
            Self::Emf => "image/emf",
            #[cfg(windows)]
            Self::Wmf => "image/wmf",
        }
    }
}
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub(crate) struct InsertedImage {
    pub digest: String,
    pub format: ImageFormat,
}
#[derive(Clone, Serialize, Deserialize)]
pub(crate) struct InsertedMedia {
    pub digest: String,
    pub format: MediaFormat,
    pub name: Option<String>,
    pub duration_ms: Option<u32>,
}
impl InsertedMedia {
    pub fn part(&self) -> String {
        self.format.part(&self.digest)
    }
    fn model(&self, version: u64) -> Media {
        let part = self.part();
        Media {
            kind: self.format.kind(),
            asset: Some(Media::embedded_asset(&part)),
            part: Some(part),
            can_trim: true,
            can_edit_playback: true,
            can_edit_autoplay: true,
            playback: MediaPlayback {
                click_delay_ms: Some(0),
                ..MediaPlayback::default()
            },
            version,
        }
    }
}
impl InsertedImage {
    pub(crate) fn from_part(part: &str) -> Option<Self> {
        let (digest, extension) = part.strip_prefix("ppt/media/aaw-")?.rsplit_once('.')?;
        if digest.len() != 64 || !digest.bytes().all(|byte| byte.is_ascii_hexdigit()) {
            return None;
        }
        let format = match extension {
            "png" => ImageFormat::Png,
            "jpg" => ImageFormat::Jpeg,
            "gif" => ImageFormat::Gif,
            "bmp" => ImageFormat::Bmp,
            "svg" => ImageFormat::Svg,
            #[cfg(windows)]
            "emf" => ImageFormat::Emf,
            #[cfg(windows)]
            "wmf" => ImageFormat::Wmf,
            _ => return None,
        };
        Some(Self {
            digest: digest.into(),
            format,
        })
    }

    pub fn part(&self) -> String {
        format!("ppt/media/aaw-{}.{}", self.digest, self.format.extension())
    }
    fn model(&self, version: u64) -> Picture {
        Picture::new(self.part(), version)
    }
}
#[derive(Clone, Serialize, Deserialize)]
pub(crate) struct InsertedObject {
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub connector_route: Option<Vec<f64>>,
    pub slide: String,
    pub number: u32,
    pub layer: usize,
    pub text: String,
    pub hidden: bool,
    pub bounds: [f64; 4],
    #[serde(default)]
    pub vertical_text: bool,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub placeholder: Option<InsertedPlaceholder>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub font: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub image: Option<InsertedImage>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub media: Option<InsertedMedia>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub chart: Option<InsertedChart>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub geometry: Option<GeometryKind>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub freeform: Option<crate::pptx::FreeformPath>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub gradient: Option<Gradient>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub fill: Option<FillStyle>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub endpoints: Option<[f64; 4]>,
    #[serde(default, skip_serializing_if = "connections_empty")]
    pub connections: Connections,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub arrows: Option<[ArrowEnd; 2]>,
}
impl InsertedObject {
    pub fn id(&self) -> String {
        format!("{}#{}", self.slide, self.number)
    }
    pub fn name(&self) -> String {
        if let Some(placeholder) = &self.placeholder {
            return placeholder.name.clone().unwrap_or_else(|| {
                let kind = match placeholder.slot.kind.as_str() {
                    "title" | "ctrTitle" => "标题",
                    "subTitle" => "副标题",
                    "dt" => "日期",
                    "ftr" => "页脚",
                    "sldNum" => "页码",
                    "pic" => "图片",
                    "chart" => "图表",
                    _ => "正文",
                };
                format!("{kind} {}", self.number)
            });
        }
        if let Some(chart) = &self.chart {
            return chart
                .name
                .clone()
                .unwrap_or_else(|| format!("图表 {}", self.number));
        }
        let label = if let Some(kind) = self.geometry {
            kind.label()
        } else if let Some(media) = &self.media {
            if let Some(name) = &media.name {
                return name.clone();
            }
            match media.format.kind() {
                MediaKind::Video => "视频",
                MediaKind::Audio => "音频",
            }
        } else if self.image.is_some() {
            "图片"
        } else {
            "文本框"
        };
        format!("{label} {}", self.number)
    }
    pub fn model(&self, version: u64) -> Shape {
        let [x, y, w, h] = self.bounds;
        let color = "#202124";
        let is_textbox = self.image.is_none() && self.geometry.is_none() && self.chart.is_none();
        let has_text_region = self.geometry.is_some_and(GeometryKind::has_text_region);
        let chart = self.chart.as_ref().map(|item| {
            let mut chart = Chart {
                placeholder: self.placeholder.as_ref().map(|slot| (&slot.slot).into()),
                version,
                style_version: version,
                ..item.model.clone()
            };
            chart.refresh_series_structure_capability();
            chart
        });
        let mut shape = Shape {
            covered_content: false,
            id: self.id(),
            show_action: self.geometry.and_then(ShowAction::new_button),
            can_edit_show_action: self.media.is_none()
                && self.endpoints.is_none()
                && self.chart.is_none(),
            show_action_version: version,
            show_hover_action: None,
            can_edit_show_hover_action: self.media.is_none()
                && self.endpoints.is_none()
                && self.chart.is_none(),
            show_hover_action_version: version,
            placeholder: None,
            name: self.name(),
            name_version: version,
            effects: Default::default(),
            effects_version: version,
            text: chart
                .as_ref()
                .map_or_else(|| self.text.clone(), |chart| chart.style.title.clone()),
            chart,
            paragraphs: Vec::new(),
            has_text_flow: false,
            plain_flow: (is_textbox || has_text_region).then(|| TextParagraph {
                source: 0,
                source_defaults: None,
                layout: None,
                tabs: None,
                list_style: None,
                marker_size_override: None,
                marker_image_override: None,
                marker_choice_override: None,
                indent_override: None,
                spacing_override: None,
                align_override: None,
                rtl: None,
                rtl_override: None,
                end_size: Some(32.),
                align: if has_text_region { "ctr" } else { "l" }.into(),
                runs: vec![TextRun {
                    source: [0, 0],
                    text: String::new(),
                    version: 0,
                    editable: true,
                    automatic_field: None,
                    date_override: None,
                    font: if self.slide.starts_with("ppt/") {
                        Some("Microsoft YaHei".into())
                    } else {
                        self.font.clone()
                    },
                    script_fonts: [None, None],
                    size: Some(32.),
                    color: Some(color.into()),
                    highlight: None,
                    bold: false,
                    italic: false,
                    underline: false,
                    underline_style: None,
                    strike: None,
                    spacing: None,
                    baseline: None,
                    kern: None,
                    outline: None,
                    style_override: None,
                }],
            }),
            textbox: is_textbox,
            textbox_body: None,
            text_anchor_version: version,
            text_orientation_version: version,
            text_rotation_version: version,
            text_upright_version: version,
            text_anchor_center_version: version,
            text_edge_paragraph_spacing_version: version,
            text_overflow_version: version,
            text_columns_version: version,
            text_body_layout: has_text_region.then_some(TextBodyLayout::default()),
            text_body_layout_version: version,
            has_geometry_text_anchor: has_text_region,
            x,
            y,
            w,
            h,
            size: 32.,
            font: self
                .font
                .clone()
                .unwrap_or_else(|| "Microsoft YaHei".into()),
            color: if self.image.is_some() {
                "#000000"
            } else {
                color
            }
            .into(),
            editable: true,
            version,
            color_version: version,
            can_color: is_textbox || has_text_region,
            geometry_versions: [version; 4],
            rotation: 0.,
            rotation_version: version,
            text_flips: [false; 2],
            layer: self.layer,
            cell: None,
            picture: self.image.as_ref().map(|image| image.model(version)),
            media: self.media.as_ref().map(|media| media.model(version)),
            geometry: self.geometry.map(|kind| {
                let mut geometry = Geometry::new(kind);
                if let Some(path) = &self.freeform {
                    geometry.custom = Some(path.geometry(self.bounds));
                    geometry.has_text = false;
                    geometry.text_body = None;
                    if !path.closed {
                        geometry.set_fill(Paint::default());
                    }
                }
                if let Some(route) = &self.connector_route {
                    geometry.route = Some(route.clone());
                }
                geometry.arrows = self.arrows.or(geometry.arrows);
                if let Some(fill) = self
                    .fill
                    .clone()
                    .or_else(|| self.gradient.clone().map(FillStyle::gradient))
                {
                    geometry.set_fill(fill);
                }
                geometry
            }),
            endpoints: self.endpoints,
            endpoints_version: version,
            straight_frame: None,
            connections: self.connections,
            connections_version: version,
            ports: Vec::new(),
            route_version: version,
            fill_version: version,
            stroke_version: version,
            arrow_versions: [version; 2],
        };
        shape.update_ports();
        shape
    }
}
pub fn read(bytes: &[u8]) -> Result<Deck> {
    read_for_save(bytes, &std::collections::BTreeSet::new())
}
pub fn read_for_save(bytes: &[u8], text_flows: &std::collections::BTreeSet<&str>) -> Result<Deck> {
    anyhow::ensure!(bytes.starts_with(b"PK\x03\x04"), "仅支持 .pptx 演示文稿");
    crate::pptx::read(bytes, text_flows)
}
pub fn render(
    bytes: &[u8],
    edits: &Edits,
    order: Option<&[usize]>,
    deleted_objects: &std::collections::BTreeSet<String>,
) -> Result<Vec<u8>> {
    if edits.is_empty() && order.is_none() && deleted_objects.is_empty() {
        return Ok(bytes.to_vec());
    }
    crate::pptx::save(bytes, edits, order, deleted_objects)
}
