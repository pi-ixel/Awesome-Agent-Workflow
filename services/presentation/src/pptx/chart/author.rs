use super::{
    C, ChartEdit, DEFAULT_COLORS, implicit_categories, plain_text, validate_data, workbook,
};
use crate::document::{
    Chart, ChartAxisLayout, ChartData, ChartKind, ChartManualLayout, ChartRadial, ChartScatter,
    ChartSeries, ChartSplitPieKind, ChartStyle, ChartUpDownBars, InsertedChart,
};
use crate::pptx::{R, insert, text_rgb};
use anyhow::{Context, Result, ensure};
use serde::{Deserialize, Serialize};
use std::fmt::Write as _;

const A: &str = "http://schemas.openxmlformats.org/drawingml/2006/main";

#[derive(Debug, Default, Deserialize, Serialize)]
#[serde(rename_all = "camelCase", default, deny_unknown_fields)]
pub(crate) struct ChartRequest {
    pub kind: ChartKind,
    #[serde(rename = "pie3D")]
    pub pie_3d: bool,
    pub split_pie: Option<ChartSplitPieKind>,
    pub split_pie_options: serde_json::Map<String, serde_json::Value>,
    #[serde(rename = "bar3D")]
    pub bar_3d: bool,
    #[serde(rename = "area3D")]
    pub area_3d: bool,
    #[serde(rename = "line3D")]
    pub line_3d: bool,
    #[serde(
        rename = "bar3DOptions",
        alias = "area3DOptions",
        alias = "line3DOptions"
    )]
    pub bar_3d_options: serde_json::Map<String, serde_json::Value>,
    pub stock_high_low_close: bool,
    pub stock_volume: bool,
    pub column_count: Option<usize>,
    pub secondary_axis: Option<serde_json::Map<String, serde_json::Value>>,
    pub secondary_series: Option<Vec<usize>>,
    pub scatter_style: Option<String>,
    pub bubble_options: serde_json::Map<String, serde_json::Value>,
    pub bar_point_options: serde_json::Map<String, serde_json::Value>,
    pub error_bar_options: serde_json::Map<String, serde_json::Value>,
    pub trendline_options: serde_json::Map<String, serde_json::Value>,
    pub reference_options: serde_json::Map<String, serde_json::Value>,
    pub color_rule_options: serde_json::Map<String, serde_json::Value>,
    pub data_table_options: serde_json::Map<String, serde_json::Value>,
    pub placeholder: Option<String>,
    pub layout_version: Option<u64>,
    pub name: Option<String>,
    pub title: String,
    pub plot_visible_only: Option<bool>,
    pub title_overlay: bool,
    pub title_options: serde_json::Map<String, serde_json::Value>,
    pub data: ChartEdit,
    pub colors: Vec<String>,
    #[serde(rename = "areaFillEdits")]
    pub series_fill_edits: serde_json::Map<String, serde_json::Value>,
    pub series_border_options: serde_json::Map<String, serde_json::Value>,
    pub series_shadow_options: serde_json::Map<String, serde_json::Value>,
    pub legend: Option<String>,
    pub legend_font: Option<serde_json::Value>,
    pub legend_overlay: bool,
    pub legend_layout: Option<ChartManualLayout>,
    pub hidden_legend_entries: Vec<usize>,
    pub plot_layout: Option<ChartManualLayout>,
    pub plot_fill: Option<crate::document::ChartFill>,
    pub chart_fill: Option<crate::document::ChartFill>,
    pub rounded_corners: bool,
    pub chart_border: Option<serde_json::Value>,
    pub plot_border: Option<serde_json::Value>,
    pub line_guides: [Option<bool>; 2],
    pub line_guide_strokes: [Option<String>; 2],
    pub series_line_options: serde_json::Map<String, serde_json::Value>,
    pub up_down_options: serde_json::Map<String, serde_json::Value>,
    pub frame: [Option<f64>; 4],
    pub axis: [Option<f64>; 2],
    pub major_unit: Option<f64>,
    pub gridlines: Option<bool>,
    pub minor_unit: Option<f64>,
    pub minor_gridlines: Option<bool>,
    pub gridline_options: serde_json::Map<String, serde_json::Value>,
    pub gap_width: Option<u16>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub overlap: Option<i16>,
    pub line_options: serde_json::Map<String, serde_json::Value>,
    pub label_options: serde_json::Map<String, serde_json::Value>,
    pub axis_options: serde_json::Map<String, serde_json::Value>,
    pub radial_options: serde_json::Map<String, serde_json::Value>,
    pub funnel_options: serde_json::Map<String, serde_json::Value>,
    pub waterfall_options: serde_json::Map<String, serde_json::Value>,
    pub hierarchy_paths: Option<Vec<Vec<String>>>,
    pub hierarchy_options: serde_json::Map<String, serde_json::Value>,
    pub statistical_options: serde_json::Map<String, serde_json::Value>,
    pub box_whisker_options: serde_json::Map<String, serde_json::Value>,
}

impl ChartRequest {
    pub(crate) fn model(self) -> Result<InsertedChart> {
        let scatter = self.kind.is_xy();
        let bubble = self.kind == ChartKind::Bubble;
        let funnel = self.kind == ChartKind::Funnel;
        let waterfall = self.kind == ChartKind::Waterfall;
        let hierarchical = self.kind.is_hierarchical();
        let statistical = self.kind.is_statistical();
        let box_whisker = self.kind == ChartKind::BoxWhisker;
        let box_grouped = self.data.categories.is_some();
        ensure!(
            box_whisker || self.box_whisker_options.is_empty(),
            "箱线图设置仅适用于箱线图"
        );
        ensure!(
            statistical || self.statistical_options.is_empty(),
            "分箱设置仅适用于统计图"
        );
        let mut statistical_model = statistical.then(|| super::statistical::defaults(self.kind));
        if let Some(model) = &mut statistical_model {
            super::statistical::infer_mode(model, self.kind, &self.statistical_options)?;
            model.category_source = model.mode == crate::document::ChartStatisticalMode::Category
                || self.data.categories.is_some();
        }
        let implicit = scatter
            || (box_whisker && !box_grouped)
            || statistical_model
                .as_ref()
                .is_some_and(|model| !model.category_source);
        let chart_ex = self.kind.is_chart_ex();
        ensure!(
            self.plot_visible_only.is_none() || !chart_ex,
            "此图表不使用可见单元格设置"
        );
        let mut waterfall_options = self.waterfall_options;
        let waterfall_total = waterfall_options
            .remove("waterfallTotal")
            .map(serde_json::from_value::<bool>)
            .transpose()?;
        ensure!(
            waterfall_total.is_none() || waterfall,
            "waterfallTotal 仅适用于新建瀑布图"
        );
        ensure!(
            waterfall_total.is_none() || !waterfall_options.contains_key("waterfallTotals"),
            "waterfallTotal 和 waterfallTotals 不能同时设置"
        );
        let stock_volume = self.stock_volume;
        ensure!(
            !self.bar_3d
                || (self.kind.is_bar()
                    && self.column_count.is_none()
                    && self.secondary_series.is_none()
                    && self.overlap.is_none()
                    && self.series_line_options.is_empty()
                    && self.reference_options.is_empty()),
            "三维柱条图不使用二维系列重叠、组合、系列线或参考线"
        );
        ensure!(
            !self.area_3d
                || (self.kind.is_area()
                    && self.column_count.is_none()
                    && self.secondary_series.is_none()
                    && self.reference_options.is_empty()),
            "三维面积图不使用二维组合或参考线"
        );
        if self.line_3d {
            ensure!(
                self.kind == ChartKind::Line
                    && self.column_count.is_none()
                    && self.secondary_series.is_none()
                    && self.secondary_axis.is_none()
                    && self.reference_options.is_empty()
                    && self.trendline_options.is_empty()
                    && self.error_bar_options.is_empty()
                    && self.up_down_options.is_empty()
                    && self.line_guides[1].is_none()
                    && self.line_guide_strokes[1].is_none(),
                "普通三维折线图没有二维组合、误差线、趋势线、参考线、高低线或涨跌柱"
            );
            super::style::validate_3d_line_strokes(&self.line_options)?;
        }
        let mut bar_3d = self.bar_3d.then(crate::document::ChartBar3D::default);
        let mut area_3d = self
            .area_3d
            .then(|| super::style::bar_3d::area_defaults(self.kind == ChartKind::Area));
        let mut line_3d = self
            .line_3d
            .then(|| super::style::bar_3d::area_defaults(true));
        let mut bar_3d_options = self.bar_3d_options;
        if area_3d.is_some() || line_3d.is_some() {
            super::style::bar_3d::validate_non_bar_edits(&bar_3d_options)?;
        }
        ensure!(
            !stock_volume
                || (self.kind == ChartKind::Stock
                    && self.column_count.is_none()
                    && self.secondary_series.is_none()),
            "成交量股票图使用一个柱形系列和独立的价格轴"
        );
        let combined_columns = if stock_volume {
            Some(1)
        } else {
            self.column_count
        };
        ensure!(
            (self.secondary_axis.is_none() && self.secondary_series.is_none())
                || combined_columns.is_some(),
            "次坐标轴适用于柱形＋折线组合图"
        );
        if let Some(columns) = self.column_count {
            ensure!(
                self.kind == ChartKind::Column && (1..255).contains(&columns),
                "组合图的柱形系列数须在 1 到 254 之间"
            );
        }
        let mut secondary_series = self.secondary_series;
        if let Some(series) = &mut secondary_series {
            let columns = self
                .column_count
                .context("次坐标轴适用于柱形＋折线组合图")?;
            ensure!(
                !series.is_empty()
                    && series
                        .iter()
                        .all(|index| (columns + 1..=255).contains(index)),
                "次坐标轴系列须是编号有效的折线系列"
            );
            series.sort_unstable();
            ensure!(
                series.windows(2).all(|pair| pair[0] != pair[1]),
                "次坐标轴系列编号重复"
            );
        }
        let mut edit = self.data;
        ensure!(
            edit.box_category_series.is_empty(),
            "新建箱线图使用共用类别范围"
        );
        if let Some(paths) = self.hierarchy_paths {
            ensure!(
                edit.hierarchy_paths.replace(paths).is_none(),
                "图表层级路径重复"
            );
        }
        ensure!(
            edit.hierarchy_paths.is_none() || hierarchical,
            "只有层级图支持路径"
        );
        if let Some(paths) = &mut edit.hierarchy_paths {
            let depth = super::hierarchy::max_depth(paths).max(1);
            super::hierarchy::pad(paths, depth)?;
            let labels = super::hierarchy::leaves(paths)?;
            ensure!(
                edit.categories
                    .as_ref()
                    .is_none_or(|categories| categories == &labels),
                "类别须匹配层级路径的叶节点"
            );
            edit.categories = Some(labels);
        }
        let waterfall_demo =
            waterfall && edit.data.is_none() && edit.series.is_empty() && edit.categories.is_none();
        ensure!(
            scatter || (edit.x_series.is_empty() && self.scatter_style.is_none()),
            "只有散点图支持横坐标和散点样式"
        );
        ensure!(
            bubble || edit.size_series.is_empty(),
            "只有气泡图支持尺寸数据"
        );
        ensure!(
            self.kind == ChartKind::Scatter || self.scatter_style.is_none(),
            "连接样式仅适用于散点图"
        );
        ensure!(
            !scatter || edit.categories.is_none(),
            "散点图使用横坐标数值"
        );
        ensure!(
            edit.data.is_none() || edit.series.is_empty(),
            "整组数据与单个系列重复"
        );
        let mut series = if let Some(series) = edit.data.take() {
            series
        } else if !edit.series.is_empty() {
            let mut series = Vec::with_capacity(edit.series.len());
            for (id, item) in edit.series {
                ensure!(id == series.len() + 1, "新建图表的系列编号须从 1 连续排列");
                series.push(item);
            }
            series
        } else {
            let count = edit
                .categories
                .as_ref()
                .map(Vec::len)
                .or_else(|| edit.x_series.values().next().map(Vec::len))
                .or_else(|| edit.size_series.values().next().map(Vec::len))
                .unwrap_or(if waterfall {
                    8
                } else if statistical || box_whisker {
                    9
                } else {
                    3
                });
            ensure!(
                (1..=10000).contains(&count),
                "图表类别数量须在 1 到 10000 之间"
            );
            let series_count = self.column_count.map_or(
                if self.kind == ChartKind::Pie || (chart_ex && !box_whisker) {
                    1
                } else {
                    2
                },
                |columns| columns + 1,
            );
            let series_count = secondary_series.as_ref().map_or(series_count, |indices| {
                series_count.max(indices.last().copied().unwrap_or_default())
            });
            let stock = [
                ("成交量", [1800., 3100., 2200.]),
                ("开盘", [10., 15., 12.]),
                ("最高", [16., 18., 16.]),
                ("最低", [8., 9., 10.]),
                ("收盘", [14., 11., 12.]),
            ];
            if self.kind == ChartKind::Stock {
                stock
                    .into_iter()
                    .enumerate()
                    .filter(|(index, _)| {
                        (*index != 0 || stock_volume) && (*index != 1 || !self.stock_high_low_close)
                    })
                    .map(|(_, (name, pattern))| ChartSeries {
                        name: name.into(),
                        values: pattern.into_iter().cycle().take(count).map(Some).collect(),
                    })
                    .collect()
            } else if statistical {
                vec![ChartSeries {
                    name: "系列 1".into(),
                    values: [4., 9., 7., 12., 16., 15., 21., 22., 27.]
                        .into_iter()
                        .cycle()
                        .take(count)
                        .map(Some)
                        .collect(),
                }]
            } else if waterfall {
                vec![ChartSeries {
                    name: "系列 1".into(),
                    values: [100., 20., 50., -40., 130., -60., 70., 140.]
                        .into_iter()
                        .cycle()
                        .take(count)
                        .map(Some)
                        .collect(),
                }]
            } else {
                [[4., 6., 5.], [3., 4., 7.]]
                    .into_iter()
                    .cycle()
                    .take(series_count)
                    .enumerate()
                    .map(|(index, pattern)| ChartSeries {
                        name: format!("系列 {}", index + 1),
                        values: pattern.into_iter().cycle().take(count).map(Some).collect(),
                    })
                    .collect()
            }
        };
        ensure!(
            (1..=255).contains(&series.len()),
            "图表系列数须在 1 到 255 之间"
        );
        ensure!(
            self.kind != ChartKind::Pie || series.len() == 1,
            "饼图只能有一个数据系列"
        );
        let price_count = series.len() - usize::from(stock_volume);
        ensure!(
            !chart_ex || box_whisker || series.len() == 1,
            "此图表仅支持一个系列"
        );
        ensure!(
            self.kind != ChartKind::Stock || matches!(price_count, 3 | 4),
            "股票图需要最高、最低、收盘三个系列，或在最前面加上开盘系列"
        );
        ensure!(
            !self.stock_high_low_close || (self.kind == ChartKind::Stock && price_count == 3),
            "最高—最低—收盘股票图需要三个系列"
        );
        ensure!(
            self.column_count
                .is_none_or(|columns| columns < series.len()),
            "组合图至少需要一个折线系列"
        );
        ensure!(
            secondary_series
                .as_ref()
                .is_none_or(|indices| indices.iter().all(|&index| index <= series.len())),
            "次坐标轴系列编号超出数据范围"
        );
        let count = series[0].values.len();
        ensure!(
            (1..=10000).contains(&count),
            "图表类别数量须在 1 到 10000 之间"
        );
        if waterfall_total == Some(true) {
            let values = &mut series[0].values;
            let (last, deltas) = values.split_last_mut().context("瀑布图缺少数据")?;
            let total: f64 = deltas.iter().flatten().sum();
            ensure!(total.is_finite(), "瀑布图汇总值须为有限数值");
            *last = Some(total);
        }
        let categories = if implicit {
            implicit_categories(count).collect()
        } else {
            edit.categories
                .unwrap_or_else(|| (1..=count).map(|index| format!("类别 {index}")).collect())
        };
        let x_values = scatter.then(|| {
            (0..series.len())
                .map(|index| {
                    edit.x_series
                        .remove(&(index + 1))
                        .unwrap_or_else(|| (1..=count).map(|number| Some(number as f64)).collect())
                })
                .collect()
        });
        ensure!(edit.x_series.is_empty(), "图表系列编号越界");
        let bubble_sizes = bubble.then(|| {
            (1..=series.len())
                .map(|index| {
                    edit.size_series
                        .remove(&index)
                        .unwrap_or_else(|| (1..=count).map(|n| Some(n as f64)).collect())
                })
                .collect()
        });
        ensure!(edit.size_series.is_empty(), "气泡尺寸系列编号越界");
        let hierarchy_paths = hierarchical.then(|| {
            edit.hierarchy_paths.unwrap_or_else(|| {
                categories
                    .iter()
                    .map(|category| vec![category.clone()])
                    .collect()
            })
        });
        let data = ChartData {
            categories,
            series,
            hierarchy_nodes: hierarchy_paths
                .as_deref()
                .map(super::hierarchy::nodes)
                .unwrap_or_default(),
            hierarchy_paths,
            box_category_series: Default::default(),
            x_values,
            bubble_sizes,
        };
        validate_data(&data, count, data.series.len())?;
        ensure!(
            plain_text(&self.title) && self.name.as_deref().is_none_or(plain_text),
            "图表标题或名称无效"
        );
        let legend = super::style::legend_position(self.legend.as_deref().unwrap_or(
            if waterfall || self.kind == ChartKind::Treemap {
                "top"
            } else if self.kind == ChartKind::Sunburst || statistical {
                "none"
            } else {
                "bottom"
            },
        ))?;
        let radial = self.kind.is_radial();
        ensure!(
            self.split_pie.is_none() || (self.kind == ChartKind::Pie && !self.pie_3d),
            "拆分图仅适用于二维饼图"
        );
        let color_count = if radial {
            count + usize::from(self.split_pie.is_some())
        } else {
            data.series.len()
        };
        ensure!(
            !waterfall || self.colors.is_empty(),
            "瀑布图分别设置增加、减少和汇总颜色"
        );
        ensure!(
            hierarchical || self.colors.len() <= color_count,
            "图表颜色数量无效"
        );
        let hierarchy_palette = hierarchical
            .then(|| super::hierarchy::palette(&self.colors))
            .transpose()?;
        let colors: Vec<_> = (0..color_count)
            .map(|index| {
                if let Some(value) = self.colors.get(index).filter(|_| !hierarchical) {
                    text_rgb(value)
                } else {
                    Ok(DEFAULT_COLORS[index % DEFAULT_COLORS.len()].to_owned())
                }
            })
            .collect::<Result<_>>()?;
        ensure!(
            !radial
                || (self.axis == [None, None]
                    && self.major_unit.is_none()
                    && self.minor_unit.is_none()
                    && self.minor_gridlines.is_none()
                    && self.gridlines.is_none()
                    && self.gap_width.is_none()),
            "饼图和圆环图不使用坐标轴或柱宽间距"
        );
        ensure!(
            !self.pie_3d || self.kind == ChartKind::Pie,
            "三维视图仅适用于饼图"
        );
        let mut radial_style = radial.then(|| ChartRadial {
            first_slice_angle: 0,
            hole_size: (self.kind == ChartKind::Doughnut).then_some(50),
            pie_projection: self.pie_3d.then(Default::default),
            split_pie: self
                .split_pie
                .map(super::style::radial::split_pie::defaults),
            slice_colors: vec![colors.clone(); data.series.len()],
            auto_title: false,
            explosions: Vec::new(),
            outlines: Vec::new(),
            point_fills: Vec::new(),
            pie_surfaces: self.pie_3d.then(Default::default),
        });
        let mut radial_options = self.radial_options;
        if !self.split_pie_options.is_empty() {
            ensure!(
                radial_options
                    .insert("splitPieEdit".into(), self.split_pie_options.into())
                    .is_none(),
                "拆分饼图属性重复"
            );
        }
        super::style::radial::edit(radial_style.as_mut(), &mut radial_options)?;
        ensure!(radial_options.is_empty(), "无法识别扇区样式");
        ensure!(
            self.axis.iter().flatten().all(|value| value.is_finite()),
            "坐标轴必须使用有限数值"
        );
        if let [Some(min), Some(max)] = self.axis {
            ensure!(min < max, "坐标轴上限须大于下限");
        }
        ensure!(
            self.major_unit
                .is_none_or(|value| value.is_finite() && value > 0.),
            "主刻度须为正数"
        );
        ensure!(
            self.minor_unit
                .is_none_or(|value| value.is_finite() && value > 0.),
            "次刻度须为正数"
        );
        let gap_width = self.gap_width.unwrap_or(150);
        ensure!(
            self.kind.is_bar() || self.gap_width.is_none(),
            "柱宽间距适用于柱形图和条形图"
        );
        ensure!(gap_width <= 500, "柱宽间距须在 0 到 500 之间");
        ensure!(
            self.overlap
                .is_none_or(|value| self.kind.is_bar() && (-100..=100).contains(&value)),
            "系列重叠适用于柱形图和条形图，须在 -100 到 100 之间"
        );
        let overlap = self.overlap.or_else(|| {
            (!self.bar_3d && self.kind.is_bar() && self.kind.grouping() != "clustered")
                .then_some(100)
        });
        let scatter_model = if scatter {
            let preset = scatter_preset(self.scatter_style.as_deref().unwrap_or("marker"))?;
            Some(ChartScatter {
                preset: preset.into(),
                x_groups: (0..data.series.len()).collect(),
                x_bounds: [None, None],
                x_major_unit: None,
                x_minor_unit: None,
                x_gridlines: false,
                x_minor_gridlines: false,
                x_gridline_styles: Default::default(),
                x_labels_hidden: false,
                x_reverse: false,
                x_log_base: None,
                connect: vec![preset != "marker"; data.series.len()],
            })
        } else {
            None
        };
        let additional = (stock_volume || secondary_series.is_some()).then(serde_json::Map::new);
        let secondary_axis = self
            .secondary_axis
            .or(additional)
            .map(super::style::secondary::new_axis)
            .transpose()?;
        ensure!(
            !stock_volume
                || secondary_axis
                    .as_ref()
                    .is_some_and(|axis| axis.category.is_none()),
            "成交量和价格共用横轴标签"
        );
        let data_series_count = data.series.len();
        super::style::bar_3d::edit(
            bar_3d.as_mut().or(area_3d.as_mut()).or(line_3d.as_mut()),
            &mut bar_3d_options,
            data_series_count,
        )?;
        super::style::bar_3d::edit_series_axis(
            area_3d.as_mut().or(line_3d.as_mut()),
            &mut bar_3d_options,
        )?;
        ensure!(bar_3d_options.is_empty(), "无法识别三维图表设置");
        let mut model = Chart {
            placeholder: None,
            kind: if stock_volume {
                ChartKind::Column
            } else {
                self.kind
            },
            data,
            series_ids: (0..data_series_count).map(Some).collect(),
            series_line_widths: Default::default(),
            series_version: 0,
            added_series: Default::default(),
            display_unit_typography: None,
            typography: None,
            default_axis_color: Some("#202124".into()),
            style: ChartStyle {
                bar_3d,
                area_3d,
                line_3d,
                plot_visible_only: (!chart_ex).then(|| self.plot_visible_only.unwrap_or(true)),
                grouping_kind: combined_columns
                    .is_none()
                    .then(|| self.kind.editable_variant())
                    .flatten(),
                radar_colors: if self.kind.radar_style().is_some() {
                    colors
                        .iter()
                        .map(|color| {
                            let mut paints = [None, None];
                            paints[self.kind.radar_color_slot()] = Some(color.clone());
                            paints
                        })
                        .collect()
                } else {
                    Vec::new()
                },
                combination: combined_columns.map(|column_count| {
                    crate::document::ChartCombination {
                        stock_prices: stock_volume,
                        column_count,
                        column_indices: None,
                        line_labels: Default::default(),
                        secondary_axis,
                        secondary_lines: secondary_series
                            .filter(|indices| indices.len() < data_series_count - column_count)
                            .map(|indices| crate::document::ChartSecondaryLines {
                                indices: indices
                                    .into_iter()
                                    .map(|index| index - column_count - 1)
                                    .collect(),
                                labels: Default::default(),
                            }),
                    }
                }),
                title_overlay: self.title_overlay && !self.title.is_empty(),
                title_layout: None,
                title_font: if self.title.is_empty() || chart_ex {
                    Default::default()
                } else {
                    super::style::text::default_title_font()
                },
                title_runs: Vec::new(),
                title_scoped_fonts: Default::default(),
                title_scoped_effects: Default::default(),
                title_effects: Default::default(),
                series_shadows: Default::default(),
                series_marker_shadows: Default::default(),
                series_point_shadows: Default::default(),
                title: self.title.replace("\r\n", "\n").replace('\r', "\n"),
                colors: if radial { vec![] } else { colors },
                legend,
                legend_overlay: self.legend_overlay,
                legend_font: Default::default(),
                legend_layout: self.legend_layout,
                hidden_legend_entries: self.hidden_legend_entries,
                plot_layout: self.plot_layout,
                plot_fill: self.plot_fill,
                series_fills: if box_whisker {
                    self.colors
                        .iter()
                        .enumerate()
                        .map(|(index, color)| {
                            Ok((index, super::chart_ex::solid(&text_rgb(color)?)))
                        })
                        .collect::<Result<_>>()?
                } else {
                    Default::default()
                },
                funnel_category_labels: funnel.then_some(true),
                funnel_series_explicit_fill: (funnel || statistical)
                    .then_some(!self.colors.is_empty()),
                funnel_gap: funnel.then_some(0.06),
                funnel_point_fills: Default::default(),
                waterfall: waterfall.then(|| {
                    let mut defaults = super::waterfall::defaults(count);
                    if waterfall_demo && waterfall_total.is_none() {
                        defaults.totals = vec![0, 4, 7];
                    }
                    if waterfall_total == Some(false) {
                        defaults.totals.retain(|&index| index != count - 1);
                    }
                    defaults
                }),
                hierarchy: hierarchy_palette.map(|palette| {
                    let mut model = super::hierarchy::defaults(self.kind);
                    model.palette = palette;
                    model
                }),
                statistical: statistical_model.map(Box::new),
                box_whisker: box_whisker.then(|| {
                    Box::new(super::box_whisker::defaults(
                        data_series_count,
                        count,
                        box_grouped,
                    ))
                }),
                radar_stroke_paints: Default::default(),
                bar_point_fills: Default::default(),
                bar_borders: Default::default(),
                bar_inverted: Default::default(),
                bar_negative_colors: Default::default(),
                error_bars: Default::default(),
                x_error_bars: Default::default(),
                trendlines: Default::default(),
                data_table: None,
                reference_lines: Vec::new(),
                bar_point_inverted: Default::default(),
                chart_fill: self.chart_fill,
                rounded_corners: self.rounded_corners,
                chart_border: None,
                plot_border: None,
                line_guides: Default::default(),
                series_lines: None,
                up_down_bars: None,
                category_date_scale: None,
                bounds: self.axis,
                major_unit: self.major_unit,
                gridlines: self
                    .gridlines
                    .unwrap_or(!radial && !funnel && !hierarchical),
                minor_unit: self.minor_unit,
                minor_gridlines: self.minor_gridlines.unwrap_or_default(),
                value_gridlines: Default::default(),
                gap_width: f64::from(gap_width),
                overlap,
                line_styles: vec![],
                point_markers: Default::default(),
                data_labels: Default::default(),
                axes: crate::document::ChartAxes {
                    category_tick_mark: (!radial && !chart_ex)
                        .then_some(crate::document::ChartTickMark::Out),
                    value_tick_marks: [
                        (!radial && !chart_ex).then_some(crate::document::ChartTickMark::Out),
                        None,
                    ],
                    ..Default::default()
                },
                axis_layout: if combined_columns.is_some() || self.line_3d {
                    ChartAxisLayout::for_kind(ChartKind::Line).map(|mut layout| {
                        layout.between_categories = true;
                        layout
                    })
                } else {
                    ChartAxisLayout::for_kind(self.kind)
                },
                radial: radial_style,
                scatter: scatter_model,
                bubble: bubble.then_some(crate::document::ChartBubble {
                    scale: 100,
                    size_is_width: false,
                    show_negative: false,
                    three_dimensional: false,
                    series_styles: vec![],
                    point_styles: Default::default(),
                }),
            },
            can_edit_data: true,
            can_edit_series_structure: false,
            can_append_categories: !implicit
                && (self.kind.is_bar()
                    || self.kind.is_area()
                    || self.kind == ChartKind::Line
                    || self.kind.radar_style().is_some())
                && !self.bar_3d
                && !self.area_3d
                && !self.line_3d
                && self.column_count.is_none()
                && self.reference_options.is_empty()
                && self.error_bar_options.is_empty(),
            implicit_categories: implicit,
            version: 0,
            style_version: 0,
            source_formats: Default::default(),
            bubble_source_formats: Default::default(),
            category_source_format: None,
            category_date_axis: false,
            date_1904: false,
        };
        if let Some(font) = self.legend_font {
            ensure!(model.style.legend.is_some(), "请先启用图例");
            super::style::typography::merge(&mut model.style.legend_font, &font)?;
        }
        if let Some(font) = self.title_options.get("titleFont") {
            ensure!(!model.style.title.is_empty(), "请先填写图表标题");
            super::style::typography::merge(&mut model.style.title_font, font)?;
        }
        let glow = self.title_options.get("titleGlow");
        let shadow = self.title_options.get("titleShadow");
        if glow.is_some() || shadow.is_some() {
            ensure!(!model.style.title.is_empty(), "请先填写图表标题");
            super::style::text_effects::edit(&mut model.style.title_effects, glow, shadow)?;
        }
        let mut title_options = self.title_options;
        model.style.title_layout = super::style::layout::edit_title(&None, &mut title_options)?;
        ensure!(
            model.style.title_layout.is_none() || !model.style.title.is_empty(),
            "请先填写图表标题"
        );
        super::style::normalize_legend_entries(&mut model.style, model.kind, &model.data)?;
        super::style::layout::validate(&model.style.plot_layout)?;
        super::style::layout::validate(&model.style.legend_layout)?;
        let stock = self.kind == ChartKind::Stock;
        let mut line_guides = self.line_guides;
        if stock {
            line_guides[1].get_or_insert(true);
        }
        for (index, (enabled, stroke)) in line_guides
            .into_iter()
            .zip(self.line_guide_strokes)
            .enumerate()
        {
            super::style::edit_line_guide(
                &mut model.style.line_guides[index],
                self.kind,
                index,
                enabled,
                stroke.as_deref(),
            )?;
        }
        let mut series_line_options = self.series_line_options;
        super::style::edit_series_lines(
            &mut model.style.series_lines,
            self.kind,
            &mut series_line_options,
        )?;
        let mut up_down_options = self.up_down_options;
        model.style.up_down_bars = super::style::up_down::edit(
            (stock && price_count == 4).then(ChartUpDownBars::default),
            self.kind,
            price_count,
            &mut up_down_options,
        )?;
        if let Some(group) = self.plot_border.filter(|value| !value.is_null()) {
            model.style.plot_border = super::style::gridlines::edit_outline(None, group)?;
        }
        if let Some(group) = self.chart_border.filter(|value| !value.is_null()) {
            model.style.chart_border = super::style::gridlines::edit_outline(None, group)?;
        }
        model.initialize_line_styles();
        if self.line_3d {
            for line in &mut model.style.line_styles {
                line.symbol = "none".into();
                line.size = 7;
                line.color = None;
            }
        }
        let mut bubble_options = self.bubble_options;
        super::style::edit_bubble(
            model.style.bubble.as_mut(),
            &model.data,
            &mut bubble_options,
        )?;
        if self.kind == ChartKind::Scatter
            && let Some(scatter) = &model.style.scatter
        {
            for line in &mut model.style.line_styles {
                if matches!(scatter.preset.as_str(), "line" | "smooth") {
                    line.symbol = "none".into();
                }
                line.smooth = scatter.preset.starts_with("smooth");
            }
        }
        let mut line_options = self.line_options;
        super::style::edit_lines(
            &mut model.style.line_styles[self.column_count.unwrap_or_default()..],
            &mut line_options,
        )?;
        ensure!(
            model.kind.is_line()
                || scatter
                || model
                    .style
                    .line_styles
                    .iter()
                    .enumerate()
                    .all(|(index, style)| !style.smooth
                        || self.column_count.is_some_and(|columns| index >= columns)),
            "平滑曲线适用于折线图和散点图"
        );
        ensure!(line_options.is_empty(), "无法识别折线样式");
        let mut label_options = self.label_options;
        super::style::labels::edit(
            &mut model.style.data_labels,
            &model.data.series,
            model.kind,
            self.split_pie.is_some(),
            &mut label_options,
        )?;
        ensure!(label_options.is_empty(), "无法识别数据标签样式");
        ensure!(
            !funnel || model.style.data_labels.chart.settings.position.is_none(),
            "漏斗图标签使用自动定位"
        );
        if waterfall {
            let labels = &mut model.style.data_labels.chart.settings;
            if [labels.value, labels.category, labels.series].contains(&Some(true)) {
                labels.position.get_or_insert_with(|| "outEnd".into());
            }
        }
        if !self.funnel_options.is_empty() {
            ensure!(funnel, "漏斗图样式仅适用于漏斗图");
            model.style = super::chart_ex::edit_style(
                model.kind,
                &model.style,
                &model.data,
                self.funnel_options,
            )?;
        }
        if !waterfall_options.is_empty() {
            ensure!(waterfall, "瀑布图样式仅适用于瀑布图");
            model.style = super::chart_ex::edit_style(
                model.kind,
                &model.style,
                &model.data,
                waterfall_options,
            )?;
        }
        if !self.hierarchy_options.is_empty() {
            ensure!(hierarchical, "层级图样式仅适用于层级图");
            model.style = super::chart_ex::edit_style(
                model.kind,
                &model.style,
                &model.data,
                self.hierarchy_options,
            )?;
        }
        if !self.box_whisker_options.is_empty() {
            model.style = super::chart_ex::edit_style(
                model.kind,
                &model.style,
                &model.data,
                self.box_whisker_options,
            )?;
        }
        if !self.statistical_options.is_empty() {
            model.style = super::chart_ex::edit_style(
                model.kind,
                &model.style,
                &model.data,
                self.statistical_options,
            )?;
        }
        if let Some(combination) = &mut model.style.combination {
            let labels = &mut model.style.data_labels;
            combination.line_labels.chart = labels.chart.clone();
            if let Some(right) = &mut combination.secondary_lines {
                right.labels.chart = labels.chart.clone();
            }
            for (index, label) in labels.series.split_off(&combination.column_count) {
                let (right, index) = combination.line_label_slot(index - combination.column_count);
                let labels = if right {
                    &mut combination
                        .secondary_lines
                        .as_mut()
                        .expect("存在次轴折线组")
                        .labels
                } else {
                    &mut combination.line_labels
                };
                labels.series.insert(index, label);
            }
        }
        let mut axis_options = self.axis_options;
        if let Some(font) = axis_options.get("axisFont")
            && let Some(axis) = model
                .style
                .combination
                .as_mut()
                .and_then(|combo| combo.secondary_axis.as_mut())
        {
            super::style::axes::edit(
                &mut axis.axes,
                ChartKind::Line,
                &mut serde_json::Map::from_iter([("axisFont".into(), font.clone())]),
            )?;
        }
        super::style::secondary::edit_visibility(
            model.style.combination.as_mut(),
            &axis_options,
            model.style.axis_layout.as_ref(),
        )?;
        super::style::axes::edit_scatter_axis(model.style.scatter.as_mut(), &mut axis_options)?;
        super::style::axes::edit(&mut model.style.axes, model.kind, &mut axis_options)?;
        ensure!(
            scatter || model.style.axes.category_format.is_none(),
            "请在已有日期轴上设置类别格式"
        );
        super::style::axes::validate_scale(&model.style.axes, model.style.bounds)?;
        super::style::axes::edit_layout(
            model.style.axis_layout.as_mut(),
            &mut model.style.axes,
            model.style.scatter.as_mut(),
            model.kind,
            &mut axis_options,
        )?;
        ensure!(axis_options.is_empty(), "无法识别坐标轴样式");
        let mut gridline_options = self.gridline_options;
        super::style::gridlines::edit(&mut model.style, model.kind, &mut gridline_options)?;
        ensure!(gridline_options.is_empty(), "无法识别网格线样式");
        if !self.series_fill_edits.is_empty() {
            if funnel || hierarchical || statistical || box_whisker {
                let patch = serde_json::Map::from_iter([(
                    "areaFillEdits".into(),
                    self.series_fill_edits.into(),
                )]);
                model.style =
                    super::chart_ex::edit_style(model.kind, &model.style, &model.data, patch)?;
            } else {
                super::style::edit_series_fills(
                    &mut model.style,
                    model.kind,
                    self.series_fill_edits,
                )?;
            }
        }
        if let Some(borders) = self.series_border_options.get("barBorderEdits") {
            super::style::bar_borders::edit(
                &mut model.style,
                model.kind,
                &model.data,
                borders.clone(),
            )?;
        }
        if let Some(edits) = self.series_shadow_options.get("seriesShadowEdits") {
            super::style::series_shadows::edit(
                &mut model.style,
                model.kind,
                model.data.series.len(),
                edits,
            )?;
        }
        if let Some(edits) = self.bar_point_options.get("barPointFillEdits") {
            super::style::bar_points::edit(
                &mut model.style,
                model.kind,
                &model.data,
                edits.clone(),
            )?;
        }
        super::style::bar_points::edit_inversion(
            &mut model.style,
            model.kind,
            model.data.series.len(),
            self.bar_point_options.get("invertIfNeg").cloned(),
            None,
        )?;
        super::style::bar_points::edit_negative_colors(
            &mut model.style,
            model.kind,
            model.data.series.len(),
            self.bar_point_options.get("barNegativeColorEdits").cloned(),
        )?;
        use super::style::error_bars::{self, Axis};
        for (key, value) in [("errorBarEdits", Axis::Value), ("xErrorBarEdits", Axis::X)] {
            if let Some(edits) = self.error_bar_options.get(key) {
                error_bars::edit(
                    &mut model.style,
                    model.kind,
                    &model.data,
                    edits.clone(),
                    value,
                )?;
            }
        }
        if let Some(edits) = self.trendline_options.get("trendlineEdits") {
            super::style::trendlines::edit(
                &mut model.style,
                model.kind,
                model.data.series.len(),
                edits.clone(),
            )?;
        }
        if let Some(edits) = self.trendline_options.get("trendlineLabelEdits") {
            super::style::trendlines::edit_labels(
                &mut model.style,
                model.data.series.len(),
                edits.clone(),
            )?;
        }
        if let Some(spec) = self.reference_options.get("referenceLineEdit") {
            model.style.reference_lines = super::style::reference_lines::parse(
                model.kind,
                spec.as_str().context("参考线设置须为字符串")?,
            )?;
        }
        if let Some(options) = self.data_table_options.get("dataTableEdits") {
            super::style::data_table::edit(
                &mut model.style.data_table,
                model.kind,
                options.clone(),
            )?;
        }
        super::style::color_rule::apply(
            &mut model.style,
            model.kind,
            &model.data,
            self.color_rule_options.get("colorRule"),
        )?;
        Ok(InsertedChart {
            name: self.name,
            model,
        })
    }
}

pub(super) fn scatter_preset(preset: &str) -> Result<&str> {
    match preset {
        "marker" | "line" | "lineMarker" | "smooth" | "smoothMarker" => Ok(preset),
        _ => anyhow::bail!("未知的散点图样式"),
    }
}

fn value(text: &str) -> String {
    insert::escape(text).replace('>', "&gt;")
}

pub(super) fn text_cache<'a>(values: impl ExactSizeIterator<Item = &'a str>) -> Result<String> {
    let mut cache = format!(r#"<c:strCache><c:ptCount val="{}"/>"#, values.len());
    for (index, text) in values.enumerate() {
        write!(
            cache,
            r#"<c:pt idx="{index}"><c:v>{}</c:v></c:pt>"#,
            value(text)
        )?;
    }
    cache.push_str("</c:strCache>");
    Ok(cache)
}

pub(super) fn numeric_point(index: usize, value: f64) -> String {
    format!(r#"<c:pt xmlns:c="{C}" idx="{index}"><c:v>{value}</c:v></c:pt>"#)
}

fn numeric_series(tag: &str, column: &str, values: &[Option<f64>]) -> String {
    let count = values.len();
    let last = count + 1;
    let points: String = values
        .iter()
        .enumerate()
        .filter_map(|(index, value)| value.map(|value| numeric_point(index, value)))
        .collect();
    format!(
        r#"<c:{tag}><c:numRef><c:f>Sheet1!${column}$2:${column}${last}</c:f><c:numCache>
      <c:formatCode>General</c:formatCode><c:ptCount val="{count}"/>{points}</c:numCache></c:numRef></c:{tag}>"#
    )
}

pub(super) fn chart_xml(chart: &Chart) -> Result<String> {
    let data = &chart.data;
    let style = &chart.style;
    let visible_only = u8::from(style.plot_visible_only.unwrap_or(true));
    let line = chart.kind.is_line();
    let line_3d = style.line_3d.as_ref();
    let area = chart.kind.is_area();
    let horizontal = chart.kind.is_horizontal();
    let grouping = chart.kind.grouping();
    let count = data.categories.len();
    let last_row = count + 1;
    let scatter = chart.style.scatter.as_ref();
    let labels = if scatter.is_none() {
        text_cache(data.categories.iter().map(String::as_str))?
    } else {
        String::new()
    };
    let mut series = String::new();
    let mut line_series = String::new();
    let mut secondary_series = String::new();
    for (index, item) in data.series.iter().enumerate() {
        let combination_line = style
            .combination
            .as_ref()
            .and_then(|combo| combo.line_index(index).map(|line| (combo, line)));
        let line_slot = combination_line.map(|(combo, line)| combo.line_label_slot(line));
        let series = match line_slot {
            Some((true, _)) => &mut secondary_series,
            Some((false, _)) => &mut line_series,
            None => &mut series,
        };
        let (x, y) = workbook::series_columns(data, index);
        let column = workbook::column_label(y);
        let name = text_cache(std::iter::once(item.name.as_str()))?;
        let properties = if let Some(radial) = &style.radial {
            let explosion = radial.explosions.get(index);
            let mut properties = super::style::radial::explosion_markup(
                explosion
                    .map(|ring| ring.series)
                    .filter(|value| *value != 0),
            );
            for (point, color) in radial.slice_colors[index].iter().enumerate() {
                let fill = radial
                    .point_fills
                    .get(index)
                    .and_then(|ring| ring.points.get(&point));
                let solid = super::style::radial::solid_fill(color);
                properties.push_str(&super::style::radial::point_markup(
                    point,
                    Some(fill.unwrap_or(&solid)),
                    explosion.and_then(|ring| ring.points.get(&point)).copied(),
                    radial
                        .outlines
                        .get(index)
                        .and_then(|ring| ring.points.get(&point)),
                    radial
                        .pie_surfaces
                        .as_ref()
                        .and_then(|style| style.points.get(&point)),
                )?);
            }
            properties
        } else {
            let color = style.colors[index]
                .strip_prefix('#')
                .context("图表颜色无效")?;
            let fill = format!(r#"<a:solidFill><a:srgbClr val="{color}"/></a:solidFill>"#);
            if chart.kind.radar_style().is_some() {
                let paints = style.radar_colors.get(index);
                let slot = chart.kind.radar_color_slot();
                let paint = |channel: usize| -> String {
                    let color = paints
                        .and_then(|colors| colors[channel].as_deref())
                        .or_else(|| {
                            (paints.is_none() && slot == channel)
                                .then_some(style.colors[index].as_str())
                        });
                    color.map_or_else(String::new, |color| {
                        format!(
                            r#"<a:solidFill><a:srgbClr val="{}"/></a:solidFill>"#,
                            color.trim_start_matches('#'),
                        )
                    })
                };
                let area = style
                    .series_fills
                    .get(&index)
                    .map_or_else(|| paint(1), super::style::fill_markup);
                let stroke = style.radar_stroke_paints.get(&index).map_or_else(
                    || paint(0),
                    |paint| {
                        super::style::fill_markup(&crate::document::ChartFill::Paint(paint.clone()))
                    },
                );
                let line = &style.line_styles[index];
                let marker = super::style::native_marker(line)?;
                let dash = super::style::series_dash_xml(line)?;
                let width = line
                    .width
                    .flatten()
                    .map_or_else(String::new, |width| format!(r#" w="{width}""#));
                let outline = if stroke.is_empty() && dash.is_empty() && width.is_empty() {
                    String::new()
                } else {
                    format!("<a:ln{width}>{stroke}{dash}</a:ln>")
                };
                format!("<c:spPr>{area}{outline}</c:spPr>{marker}")
            } else if chart.kind.uses_series_stroke() || combination_line.is_some() {
                let marker = if line_3d.is_some() {
                    String::new()
                } else {
                    super::style::native_marker(&style.line_styles[index])?
                };
                let stock = chart.kind == ChartKind::Stock
                    || combination_line.is_some_and(|(combo, _)| combo.stock_prices);
                let stroke = if stock || scatter.is_some_and(|scatter| !scatter.connect[index]) {
                    "<a:noFill/>"
                } else {
                    &fill
                };
                let ribbon_fill = line_3d
                    .and_then(|_| style.series_fills.get(&index))
                    .map(super::style::fill_markup);
                let series_fill = if stock || scatter.is_some() {
                    fill.as_str()
                } else {
                    ribbon_fill.as_deref().unwrap_or("")
                };
                let width = style.line_styles[index]
                    .width
                    .flatten()
                    .map_or_else(String::new, |width| format!(r#" w="{width}""#));
                let dash = super::style::series_dash_xml(&style.line_styles[index])?;
                format!(
                    r#"<c:spPr>{series_fill}<a:ln{width}>{stroke}{dash}</a:ln></c:spPr>{marker}"#
                )
            } else {
                let fill = style
                    .series_fills
                    .get(&index)
                    .map_or(fill, super::style::fill_markup);
                let inversion = chart
                    .kind
                    .is_bar()
                    .then(|| {
                        let invert = u8::from(style.bar_inverted.contains(&index));
                        format!(r#"<c:invertIfNegative val="{invert}"/>"#)
                    })
                    .unwrap_or_default();
                format!(r#"<c:spPr>{fill}</c:spPr>{inversion}"#)
            }
        };
        let group =
            if let Some(((combination, _), (right, index))) = combination_line.zip(line_slot) {
                let labels = if right {
                    &combination
                        .secondary_lines
                        .as_ref()
                        .expect("存在次轴折线组")
                        .labels
                } else {
                    &combination.line_labels
                };
                labels.series.get(&index)
            } else {
                let index = style
                    .combination
                    .as_ref()
                    .and_then(|combo| combo.column_index(index))
                    .unwrap_or(index);
                style.data_labels.series.get(&index)
            };
        let point_labels = if let Some(group) = group {
            super::style::labels::new_labels(group)?
        } else {
            String::new()
        };
        let bubble_points = super::style::bubbles::series_markup(style.bubble.as_ref(), index)?;
        let bar_points = super::style::bar_points::series_markup(&style.bar_point_fills, index);
        let marker_points = super::style::point_markers::series_markup(style, index)?;
        write!(
            series,
            r#"<c:ser><c:idx val="{index}"/><c:order val="{index}"/>
            <c:tx><c:strRef><c:f>Sheet1!${column}$1</c:f>{name}</c:strRef></c:tx>
            {properties}{bubble_points}{bar_points}{marker_points}{point_labels}"#
        )?;
        use super::style::error_bars::{self, Axis};
        if let Some(trendlines) = style.trendlines.get(&index) {
            for line in trendlines {
                series.push_str(&super::style::trendlines::markup(line));
            }
        }
        if let Some(bar) = style.x_error_bars.get(&index) {
            series.push_str(&error_bars::markup(bar, false, Axis::X));
        }
        if let Some(bar) = style.error_bars.get(&index) {
            series.push_str(&error_bars::markup(
                bar,
                style.is_bar_series(chart.kind, index),
                Axis::Value,
            ));
        }
        if let Some(x) = x {
            let values = data.x_values.as_ref().context("散点图缺少横坐标")?;
            series.push_str(&numeric_series(
                "xVal",
                &workbook::column_label(x),
                &values[index],
            ));
            series.push_str(&numeric_series("yVal", &column, &item.values));
            if let Some(sizes) = &data.bubble_sizes {
                series.push_str(&numeric_series(
                    "bubbleSize",
                    &workbook::column_label(y + 1),
                    &sizes[index],
                ));
                if let Some(shape) = style
                    .bubble
                    .as_ref()
                    .and_then(|bubble| bubble.series_styles.get(index))
                    .and_then(|style| style.three_dimensional)
                {
                    write!(series, r#"<c:bubble3D val="{}"/>"#, u8::from(shape))?;
                }
            }
        } else {
            write!(
                series,
                r#"<c:cat><c:strRef><c:f>Sheet1!$A$2:$A${last_row}</c:f>{labels}</c:strRef></c:cat>"#
            )?;
            series.push_str(&numeric_series("val", &column, &item.values));
        }
        if line_3d.is_none()
            && (line || combination_line.is_some() || chart.kind == ChartKind::Scatter)
        {
            write!(
                series,
                r#"<c:smooth val="{}"/>"#,
                u8::from(style.line_styles[index].smooth)
            )?;
        }
        if let Some(shape) = style
            .bar_3d
            .as_ref()
            .and_then(|view| view.series_shape(index))
        {
            write!(series, r#"<c:shape val="{}"/>"#, shape.as_str())?;
        }
        if let Some(color) = style.bar_negative_colors.get(&index) {
            series.push_str(&super::style::bar_points::color_markup(color));
        }
        series.push_str("</c:ser>");
    }
    let title = if style.title.is_empty() {
        "<c:autoTitleDeleted val=\"1\"/>".into()
    } else {
        let layout = super::style::layout::element_markup(style.title_layout.as_ref());
        format!(
            r#"<c:title>{}{layout}<c:overlay val="{}"/></c:title><c:autoTitleDeleted val="0"/>"#,
            super::style::text::title_markup(&style.title, &style.title_font, &style.title_effects),
            u8::from(style.title_overlay),
        )
    };
    let legend = style
        .legend
        .as_deref()
        .map_or_else(String::new, |position| {
            let entries: String = style.hidden_legend_entries.iter().copied()
                .map(super::style::deleted_legend_entry).collect();
            let overlay = u8::from(style.legend_overlay);
            let layout = super::style::layout::element_markup(style.legend_layout.as_ref());
            let font = super::style::typography::markup(None, &style.legend_font);
            format!(r#"<c:legend><c:legendPos val="{position}"/>{entries}{layout}<c:overlay val="{overlay}"/>{font}</c:legend>"#)
        });
    let axes = r#"<c:axId val="100"/><c:axId val="101"/>"#;
    let secondary = style
        .combination
        .as_ref()
        .and_then(|combo| combo.secondary_axis.as_ref());
    let secondary_ids = [102, 103];
    let plot_layout = super::style::layout::markup(style.plot_layout.as_ref());
    let plot_fill =
        super::style::area_properties_markup(style.plot_fill.as_ref(), style.plot_border.as_ref())?;
    let line_guides = super::style::line_guides_markup(style)?;
    let up_down_bars = style
        .up_down_bars
        .as_ref()
        .map(super::style::up_down::markup)
        .transpose()?
        .unwrap_or_default();
    let chart_fill = super::style::area_properties_markup(
        style.chart_fill.as_ref(),
        style.chart_border.as_ref(),
    )?;
    let corners = if style.rounded_corners {
        r#"<c:roundedCorners val="1"/>"#
    } else {
        ""
    };
    let labels = super::style::labels::new_labels(&style.data_labels.chart)?;
    if let Some(radial) = &style.radial {
        let mut prefix = String::new();
        let (tag, angle, view) = if let Some(split) = &radial.split_pie {
            use super::style::radial::split_pie;
            prefix = format!(
                r#"<c:ofPieType val="{}"/>"#,
                split_pie::type_value(split.kind)
            );
            ("ofPieChart", split_pie::markup(split)?, String::new())
        } else if let Some(projection) = radial.pie_projection {
            (
                "pie3DChart",
                String::new(),
                super::style::radial::projection_markup(projection),
            )
        } else {
            let tag = if radial.hole_size.is_some() {
                "doughnutChart"
            } else {
                "pieChart"
            };
            (
                tag,
                format!(r#"<c:firstSliceAng val="{}"/>"#, radial.first_slice_angle),
                String::new(),
            )
        };
        let hole = if let Some(size) = radial.hole_size {
            format!(r#"<c:holeSize val="{size}"/>"#)
        } else {
            String::new()
        };
        return Ok(format!(
            r#"<c:chartSpace xmlns:c="{C}" xmlns:a="{A}" xmlns:r="{R}">
              {corners}<c:chart>{title}{view}<c:plotArea>{plot_layout}<c:{tag}>{prefix}<c:varyColors val="1"/>
              {series}{labels}{angle}{hole}</c:{tag}>{plot_fill}</c:plotArea>
              {legend}<c:plotVisOnly val="{visible_only}"/><c:dispBlanksAs val="gap"/></c:chart>
              {chart_fill}<c:externalData r:id="rId1"><c:autoUpdate val="0"/></c:externalData></c:chartSpace>"#
        ));
    }
    let plot = if let Some(combination) = &style.combination {
        let line_markup = |series: &str,
                           labels: &crate::document::ChartLabels,
                           axes: &str|
         -> Result<String> {
            let labels = super::style::labels::new_labels(&labels.chart)?;
            if combination.stock_prices {
                return Ok(format!(
                    r#"<c:stockChart>{series}{labels}{line_guides}{up_down_bars}{axes}</c:stockChart>"#
                ));
            }
            Ok(format!(
                r#"<c:lineChart><c:grouping val="standard"/><c:varyColors val="0"/>
                {series}{labels}<c:marker val="1"/><c:smooth val="0"/>{axes}</c:lineChart>"#
            ))
        };
        let secondary_refs = super::style::secondary::references(secondary_ids);
        let lead_axes = if secondary.is_some() && combination.secondary_lines.is_none() {
            secondary_refs.as_str()
        } else {
            axes
        };
        let lines = line_markup(&line_series, &combination.line_labels, lead_axes)?;
        let right_lines = combination
            .secondary_lines
            .as_ref()
            .map(|right| line_markup(&secondary_series, &right.labels, &secondary_refs))
            .transpose()?
            .unwrap_or_default();
        let gap = style.gap_width;
        let overlap = style
            .overlap
            .map(|value| format!(r#"<c:overlap val="{value}"/>"#))
            .unwrap_or_default();
        format!(
            r#"<c:barChart><c:barDir val="col"/><c:grouping val="clustered"/>
            <c:varyColors val="0"/>{series}{labels}<c:gapWidth val="{gap}"/>{overlap}{axes}</c:barChart>{lines}{right_lines}"#
        )
    } else if let Some(bubble) = &style.bubble {
        let properties = super::style::bubble_markup(bubble);
        format!(
            r#"<c:bubbleChart><c:varyColors val="0"/>{series}{labels}{properties}{axes}</c:bubbleChart>"#
        )
    } else if let Some(scatter) = scatter {
        let preset = scatter_preset(&scatter.preset)?;
        format!(
            r#"<c:scatterChart><c:scatterStyle val="{preset}"/><c:varyColors val="0"/>{series}{labels}{axes}</c:scatterChart>"#
        )
    } else if let Some(radar) = chart.kind.radar_style() {
        format!(
            r#"<c:radarChart><c:radarStyle val="{radar}"/><c:varyColors val="0"/>{series}{labels}{axes}</c:radarChart>"#
        )
    } else if let Some(view) = line_3d {
        let gap = view.gap_depth;
        format!(
            r#"<c:line3DChart><c:grouping val="standard"/><c:varyColors val="0"/>
            {series}{labels}{line_guides}<c:gapDepth val="{gap}"/>{axes}<c:axId val="102"/></c:line3DChart>"#
        )
    } else if line || chart.kind == ChartKind::Stock {
        if chart.kind == ChartKind::Stock {
            format!(
                r#"<c:stockChart>{series}{labels}{line_guides}{up_down_bars}{axes}</c:stockChart>"#
            )
        } else {
            format!(
                r#"<c:lineChart><c:grouping val="{grouping}"/><c:varyColors val="0"/>
            {series}{labels}{line_guides}{up_down_bars}<c:marker val="1"/><c:smooth val="0"/>{axes}</c:lineChart>"#
            )
        }
    } else if let Some(view) = &style.area_3d {
        let depth_axis = if view.depth_series { 102 } else { 0 };
        let gap = view.gap_depth;
        format!(
            r#"<c:area3DChart><c:grouping val="{grouping}"/><c:varyColors val="0"/>
            {series}{labels}{line_guides}<c:gapDepth val="{gap}"/>{axes}<c:axId val="{depth_axis}"/></c:area3DChart>"#
        )
    } else if area {
        format!(
            r#"<c:areaChart><c:grouping val="{grouping}"/><c:varyColors val="0"/>
            {series}{labels}{line_guides}{axes}</c:areaChart>"#
        )
    } else if let Some(view) = &style.bar_3d {
        let direction = if horizontal { "bar" } else { "col" };
        let gap = style.gap_width;
        let depth = view.gap_depth;
        let shape = view.shape.as_str();
        format!(
            r#"<c:bar3DChart><c:barDir val="{direction}"/><c:grouping val="{grouping}"/>
        <c:varyColors val="0"/>{series}{labels}<c:gapWidth val="{gap}"/><c:gapDepth val="{depth}"/>
        <c:shape val="{shape}"/>{axes}<c:axId val="0"/></c:bar3DChart>"#
        )
    } else {
        let direction = if horizontal { "bar" } else { "col" };
        let gap = style.gap_width;
        let overlap = style
            .overlap
            .map(|value| format!(r#"<c:overlap val="{value}"/>"#))
            .unwrap_or_default();
        let series_lines = style
            .series_lines
            .as_ref()
            .map(|outline| super::style::line_guide_markup("serLines", outline))
            .transpose()?
            .unwrap_or_default();
        format!(
            r#"<c:barChart><c:barDir val="{direction}"/><c:grouping val="{grouping}"/>
            <c:varyColors val="0"/>{series}{labels}<c:gapWidth val="{gap}"/>{overlap}{series_lines}{axes}</c:barChart>"#
        )
    };
    let (cat_axis, val_axis) = if horizontal { ("l", "b") } else { ("b", "l") };
    let axis_prop = |name, value: Option<f64>| {
        value.map_or_else(String::new, |value: f64| {
            format!(r#"<c:{name} val="{value}"/>"#)
        })
    };
    let min = axis_prop("min", style.bounds[0]);
    let max = axis_prop("max", style.bounds[1]);
    let major = axis_prop("majorUnit", style.major_unit);
    let minor = axis_prop("minorUnit", style.minor_unit);
    let grid = if style.gridlines {
        super::style::gridlines::markup(0, style.value_gridlines[0].as_ref())?
    } else {
        String::new()
    };
    let minor_grid = if style.minor_gridlines {
        super::style::gridlines::markup(1, style.value_gridlines[1].as_ref())?
    } else {
        String::new()
    };
    let layout = style.axis_layout.as_ref();
    let category_position = layout.and_then(|axis| axis.category_label_position.as_deref());
    let value_position = layout.and_then(|axis| axis.value_label_position.as_deref());
    let category_position = super::style::axes::label_position_markup(category_position);
    let value_position = super::style::axes::label_position_markup(value_position);
    let category_crosses = super::style::axes::crossing_markup(
        layout.map_or(Default::default(), |axis| axis.category_crossing),
    );
    let value_crosses = super::style::axes::crossing_markup(
        layout.map_or(Default::default(), |axis| axis.crossing),
    );
    let cross = layout.map_or(
        if line || area || chart.kind.radar_style().is_some() {
            "midCat"
        } else {
            "between"
        },
        ChartAxisLayout::cross_between,
    );
    let orientation = layout.map_or("minMax", ChartAxisLayout::orientation);
    let value_orientation = style.axes.value_orientation();
    let log_base = axis_prop("logBase", style.axes.log_base);
    let blanks = layout.map_or("gap", |layout| layout.blank_display.xml());
    let category_title = super::style::axes::title_markup(
        &style.axes.category_title,
        style.axes.category_title_font.as_ref(),
    );
    let value_title = super::style::axes::title_markup(
        &style.axes.value_title,
        style.axes.value_title_font.as_ref(),
    );
    let axis_format =
        super::style::axes::format_markup(style.axes.value_format.as_ref(), chart.kind);
    let category_ticks = super::style::axes::tick_markup(true, &style.axes);
    let value_ticks = super::style::axes::tick_markup(false, &style.axes);
    let display_units = super::style::axes::display_unit_markup(&style.axes);
    let category_font = super::style::axes::label_text_markup(true, &style.axes);
    let value_font = super::style::axes::label_text_markup(false, &style.axes);
    let category_line = super::style::axes::line_markup(style.axes.category_line.as_ref())?;
    let value_line = super::style::axes::line_markup(style.axes.value_line.as_ref())?;
    let category_hidden = u8::from(style.axes.category_hidden);
    let value_hidden = u8::from(style.axes.value_hidden);
    let category_axis = if let Some(scatter) = scatter {
        let scaling = super::style::axes::Scale::from(scatter).markup();
        let grid = if scatter.x_gridlines {
            super::style::gridlines::markup(0, scatter.x_gridline_styles[0].as_ref())?
        } else {
            String::new()
        };
        let x_minor_grid = if scatter.x_minor_gridlines {
            super::style::gridlines::markup(1, scatter.x_gridline_styles[1].as_ref())?
        } else {
            String::new()
        };
        let format = style
            .axes
            .category_format
            .as_ref()
            .map_or_else(String::new, |format| {
                super::style::axes::format_markup(Some(format), chart.kind)
            });
        let x_major = axis_prop("majorUnit", scatter.x_major_unit);
        let x_minor = axis_prop("minorUnit", scatter.x_minor_unit);
        format!(
            r#"<c:valAx><c:axId val="100"/>{scaling}
        <c:delete val="{category_hidden}"/><c:axPos val="b"/>{grid}{x_minor_grid}{category_title}{format}{category_ticks}
        {category_position}{category_line}{category_font}<c:crossAx val="101"/>{category_crosses}{x_major}{x_minor}</c:valAx>"#
        )
    } else {
        let label_offset = style
            .axes
            .category_label_offset
            .map_or_else(String::new, |offset| {
                format!(r#"<c:lblOffset val="{offset}"/>"#)
            });
        let label_skip = style
            .axes
            .category_label_skip
            .map_or_else(String::new, |skip| {
                format!(r#"<c:tickLblSkip val="{skip}"/>"#)
            });
        format!(
            r#"<c:catAx><c:axId val="100"/><c:scaling><c:orientation val="{orientation}"/></c:scaling>
        <c:delete val="{category_hidden}"/><c:axPos val="{cat_axis}"/>{category_title}{category_ticks}
        {category_position}{category_line}{category_font}<c:crossAx val="101"/>{category_crosses}
        <c:auto val="1"/><c:lblAlgn val="ctr"/>{label_offset}{label_skip}</c:catAx>"#
        )
    };
    let crossing = if scatter.is_some() {
        String::new()
    } else {
        format!(r#"<c:crossBetween val="{cross}"/>"#)
    };
    let secondary_axes = secondary
        .map(|axis| super::style::secondary::markup(axis, secondary_ids, orientation, cross))
        .transpose()?
        .unwrap_or_default();
    let data_table = style
        .data_table
        .as_ref()
        .map(super::style::data_table::markup)
        .unwrap_or_default();
    let series_view = style.area_3d.as_ref().or(line_3d);
    let depth_axis = if let Some(view) = series_view.filter(|view| view.depth_series) {
        super::style::bar_3d::series_axis_markup(102, 101, view)
    } else {
        String::new()
    };
    let view = style.bar_3d.as_ref().or(series_view).map_or_else(String::new, |view| {
        let props = super::style::bar_3d::view_markup(view);
        format!(r#"{props}<c:floor><c:thickness val="0"/></c:floor>
            <c:sideWall><c:thickness val="0"/></c:sideWall><c:backWall><c:thickness val="0"/></c:backWall>"#)
    });
    let xml = format!(
        r#"<c:chartSpace xmlns:c="{C}" xmlns:a="{A}" xmlns:r="{R}">
        {corners}<c:chart>{title}{view}<c:plotArea>{plot_layout}{plot}{category_axis}
        <c:valAx><c:axId val="101"/><c:scaling>{log_base}<c:orientation val="{value_orientation}"/>{max}{min}</c:scaling>
        <c:delete val="{value_hidden}"/><c:axPos val="{val_axis}"/>{grid}{minor_grid}{value_title}{axis_format}
        {value_ticks}{value_position}{value_line}{value_font}<c:crossAx val="100"/>
        {value_crosses}{crossing}{major}{minor}{display_units}</c:valAx>
        {secondary_axes}{depth_axis}{data_table}{plot_fill}</c:plotArea>{legend}<c:plotVisOnly val="{visible_only}"/><c:dispBlanksAs val="{blanks}"/>
        </c:chart>{chart_fill}<c:externalData r:id="rId1"><c:autoUpdate val="0"/></c:externalData></c:chartSpace>"#
    );
    super::style::reference_lines::write(xml, &[], &style.reference_lines, data)
}
