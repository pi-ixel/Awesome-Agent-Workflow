use serde::Deserialize;
use std::{collections::BTreeMap, sync::LazyLock};

pub(crate) const DATA: &str = include_str!("../shape-presets.json");

#[derive(Deserialize)]
pub(crate) struct Preset {
    pub label: String,
    pub text: Option<[String; 4]>,
    pub adjustments: Vec<(String, f64, String, String, String)>,
    guides: Vec<(String, Vec<String>)>,
    ports: Vec<[String; 2]>,
}

pub(crate) static PRESETS: LazyLock<BTreeMap<String, Preset>> =
    LazyLock::new(|| serde_json::from_str(DATA).expect("内置 DrawingML 形状数据有效"));

impl Preset {
    pub(crate) fn ports(&self, w: f64, h: f64, adjustments: Option<&[f64]>) -> Vec<[f64; 2]> {
        let adjustments = self
            .adjustments
            .iter()
            .enumerate()
            .map(|(i, (name, default, ..))| {
                let value = adjustments
                    .and_then(|route| route.get(i))
                    .map_or(*default, |v| v * 100000.);
                (name.as_str(), value)
            });
        GuideValues::new(&self.guides, w, h, adjustments)
            .and_then(|values| values.ports(&self.ports))
            .expect("内置形状连接点有效")
    }
}

pub(crate) struct GuideValues<'a> {
    w: f64,
    h: f64,
    guides: BTreeMap<&'a str, f64>,
}

impl<'a> GuideValues<'a> {
    pub(crate) fn new(
        formulas: &'a [(String, Vec<String>)],
        w: f64,
        h: f64,
        adjustments: impl IntoIterator<Item = (&'a str, f64)>,
    ) -> Option<Self> {
        let mut values = Self {
            w,
            h,
            guides: adjustments.into_iter().collect(),
        };
        for (name, formula) in formulas {
            let arg = |index: usize| values.get(formula.get(index)?);
            let a = arg(1)?;
            const RAD: f64 = std::f64::consts::TAU / 21600000.;
            let value = match formula[0].as_str() {
                "val" => a,
                "*/" => a * arg(2)? / arg(3)?,
                "+-" => a + arg(2)? - arg(3)?,
                "+/" => (a + arg(2)?) / arg(3)?,
                "?:" => {
                    if a > 0. {
                        arg(2)?
                    } else {
                        arg(3)?
                    }
                }
                "pin" => arg(2)?.max(a).min(arg(3)?),
                "cos" => a * (arg(2)? * RAD).cos(),
                "sin" => a * (arg(2)? * RAD).sin(),
                "tan" => a * (arg(2)? * RAD).tan(),
                "at2" => arg(2)?.atan2(a) / RAD,
                "mod" => a.hypot(arg(2)?).hypot(arg(3)?),
                "sqrt" => a.max(0.).sqrt(),
                "abs" => a.abs(),
                "max" => a.max(arg(2)?),
                "min" => a.min(arg(2)?),
                "cat2" => a * arg(3)?.atan2(arg(2)?).cos(),
                "sat2" => a * arg(3)?.atan2(arg(2)?).sin(),
                _ => return None,
            };
            values.guides.insert(name, value);
        }
        Some(values)
    }

    pub(crate) fn get(&self, key: &str) -> Option<f64> {
        let [w, h] = [self.w, self.h];
        let value = if let Some(&value) = self.guides.get(key) {
            value
        } else {
            match key {
                "l" | "t" => 0.,
                "r" | "w" => w,
                "b" | "h" => h,
                "hc" => w / 2.,
                "vc" => h / 2.,
                "ls" => w.max(h),
                "ss" => w.min(h),
                _ if key.contains("cd") => {
                    let (factor, divisor) = key.split_once("cd")?;
                    let factor = if factor.is_empty() {
                        1.
                    } else {
                        factor.parse::<f64>().ok()?
                    };
                    factor * 21600000. / divisor.parse::<f64>().ok()?
                }
                _ => {
                    let division = ["wd", "hd", "ssd"]
                        .into_iter()
                        .zip([w, h, w.min(h)])
                        .find_map(|(prefix, extent)| {
                            key.strip_prefix(prefix).map(|key| (extent, key))
                        });
                    if let Some((extent, divisor)) = division {
                        extent / divisor.parse::<f64>().ok()?
                    } else {
                        key.parse::<f64>().ok()?
                    }
                }
            }
        };
        value.is_finite().then_some(value)
    }

    pub(crate) fn ports(&self, ports: &[[String; 2]]) -> Option<Vec<[f64; 2]>> {
        ports
            .iter()
            .map(|[x, y]| Some([self.get(x)? / self.w - 0.5, self.get(y)? / self.h - 0.5]))
            .collect()
    }
}
