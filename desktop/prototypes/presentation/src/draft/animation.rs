use super::*;
use crate::{
    document::AnimationTiming,
    pptx::show_animation::{self, AnimationStart, StructureChange, key, reschedule},
};

#[derive(Clone, Serialize, Deserialize)]
pub(super) struct Edit {
    slide: String,
    animation: u32,
    before: AnimationTiming,
    after: AnimationTiming,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    structure: Option<StructureEdit>,
}

#[derive(Clone, Serialize, Deserialize)]
struct StructureEdit {
    before: StructureState,
    after: StructureState,
}

#[derive(Clone, Serialize, Deserialize)]
struct StructureState {
    native: Option<String>,
    timing: BTreeMap<u32, AnimationTiming>,
}

fn settings(effect: &document::ShowAnimation) -> AnimationTiming {
    AnimationTiming {
        duration_ms: effect.duration_id().map(|_| effect.duration_ms),
        delay_ms: Some(effect.delay_ms),
    }
}

pub(super) fn timings(slide: &Slide) -> BTreeMap<u32, AnimationTiming> {
    slide
        .show_animations
        .iter()
        .flat_map(|step| &step.effects)
        .filter_map(|effect| Some((effect.timing_id?, settings(effect))))
        .collect()
}

pub(super) fn value(slide: &Slide) -> Option<(String, String)> {
    let settings = timings(slide);
    (!settings.is_empty()).then(|| (key(&slide.id), serde_json::json!(settings).to_string()))
}

pub(super) fn structure_value(slide: &Slide) -> (String, String) {
    (
        show_animation::structure_key(&slide.id),
        serde_json::json!(slide.animation_native).to_string(),
    )
}

fn validate_animation_targets(page: &Slide, targets: &[u32]) -> Result<()> {
    ensure!(!targets.is_empty(), "请选择要添加动画的对象");
    let available: BTreeSet<_> = page
        .objects()
        .filter(|shape| shape.cell.is_none())
        .filter_map(|shape| document::object_number(&shape.id))
        .collect();
    let mut seen = BTreeSet::new();
    ensure!(
        targets
            .iter()
            .all(|target| available.contains(target) && seen.insert(*target)),
        "动画目标不存在或重复"
    );
    Ok(())
}

impl Draft {
    pub(super) fn saved_animation_values(&self) -> Edits {
        let mut values: Edits = self
            .original
            .iter()
            .filter(|(key, value)| {
                key.ends_with("#animation-structure") && value.as_str() != "null"
            })
            .map(|(key, value)| (key.clone(), value.clone()))
            .collect();
        if !values.is_empty() {
            // 从早期源文件重建草稿时，空形状的颜色采用插入时的输入样式，
            // 而直接打开保存后的文件可能读到缺省颜色。保留最近保存时的草稿基线。
            values.extend(
                self.deck
                    .slides
                    .iter()
                    .flat_map(Slide::objects)
                    .filter(|shape| shape.geometry.is_some() && shape.text.is_empty())
                    .filter_map(|shape| {
                        let key = Field::Color.key(&shape.id);
                        Some((key.clone(), self.original.get(&key)?.clone()))
                    }),
            );
        }
        values
    }

    pub(crate) fn preview_added_animations(
        &self,
        slide: &str,
        targets: Vec<u32>,
        effect: document::ShowAnimationKind,
        motion_preset: Option<u32>,
    ) -> Result<Vec<document::ShowAnimation>> {
        let page = self
            .deck
            .slides
            .iter()
            .find(|item| item.id == slide)
            .context("找不到动画所在页")?;
        validate_animation_targets(page, &targets)?;
        let count = targets.len();
        let (_, steps) = show_animation::edit_structure(
            &self.source,
            self.source_slide(slide),
            self.animation_source(slide, page.animation_native.as_deref()),
            StructureChange::AddMany { targets, effect, motion_preset },
        )?;
        let mut added: Vec<_> = steps
            .into_iter()
            .rev()
            .take(count)
            .flat_map(|step| step.effects)
            .collect();
        added.reverse();
        Ok(added)
    }

    pub(crate) fn change_animation_structure(
        &mut self,
        slide: &str,
        version: u64,
        change: StructureChange,
        actor: &str,
    ) -> Result<()> {
        self.require_preserved_imports(Some(slide))?;
        let page = self
            .deck
            .slides
            .iter()
            .find(|item| item.id == slide)
            .context("找不到动画所在页")?;
        ensure!(
            page.animation_version == version,
            "放映动画已更新，请重新读取"
        );
        if let StructureChange::ReplaceEffect { animation, effect, motion_preset } = change {
            let current = page
                .show_animations
                .iter()
                .flat_map(|step| &step.effects)
                .find(|candidate| candidate.timing_id == Some(animation))
                .context("找不到动画")?;
            if current.kind == effect && motion_preset.is_none() {
                return Ok(());
            }
        }
        if let StructureChange::AddMany { ref targets, .. } | StructureChange::Copy { ref targets, .. } = change {
            validate_animation_targets(page, targets)?;
        }
        let target = match change {
            StructureChange::Add { target, .. } => Some(target),
            StructureChange::Trigger {
                start: AnimationStart::ObjectClick(target),
                ..
            } => Some(target),
            _ => None,
        };
        if let StructureChange::Trigger {
            animation,
            start,
            timing,
        } = change
        {
            ensure!(timing.duration_ms != Some(0), "动画时长必须大于 0 毫秒");
            let (step, effect) = page
                .show_animations
                .iter()
                .find_map(|step| {
                    Some((
                        step,
                        step.effects
                            .iter()
                            .find(|effect| effect.timing_id == Some(animation))?,
                    ))
                })
                .context("找不到动画")?;
            if let AnimationStart::Relative(reference) = start {
                ensure!(reference.timing_id != animation, "动画不能引用自身");
            }
            if AnimationStart::of(step, effect) == start {
                if timing != AnimationTiming::default() {
                    self.set_animation_timing(slide, animation, version, timing, actor)?;
                }
                return Ok(());
            }
        }
        if let Some(target) = target {
            ensure!(
                page.objects().any(|shape| shape.cell.is_none()
                    && document::object_number(&shape.id) == Some(target)),
                "找不到动画目标对象"
            );
        }
        let before = StructureState {
            native: page.animation_native.clone(),
            timing: timings(page),
        };
        let (native, steps) = show_animation::edit_structure(
            &self.source,
            self.source_slide(slide),
            self.animation_source(slide, page.animation_native.as_deref()),
            change.clone(),
        )?;
        let mut after = StructureState {
            native: Some(native),
            timing: before.timing.clone(),
        };
        if let StructureChange::Copy { source, .. } = change {
            let timing = *before.timing.get(&source).context("复制的动画已经删除")?;
            for id in steps.iter().flat_map(|step| &step.effects).filter_map(|effect| effect.timing_id) {
                after.timing.entry(id).or_insert(timing);
            }
        }
        after.timing.retain(|id, _| {
            steps
                .iter()
                .flat_map(|step| &step.effects)
                .any(|effect| effect.timing_id == Some(*id))
        });
        if let StructureChange::Trigger {
            animation, timing, ..
        } = change
        {
            let settings = after
                .timing
                .get_mut(&animation)
                .context("移动后找不到动画")?;
            settings.duration_ms = timing.duration_ms.or(settings.duration_ms);
            settings.delay_ms = timing.delay_ms.or(settings.delay_ms);
        }
        if let StructureChange::ReplaceEffect { animation, .. } = change {
            let effect = steps
                .iter()
                .flat_map(|step| &step.effects)
                .find(|effect| effect.timing_id == Some(animation))
                .context("更换特效后找不到动画")?;
            let current = after.timing.get_mut(&animation).context("缺少动画设置")?;
            current.duration_ms = effect
                .duration_id()
                .map(|_| current.duration_ms.unwrap_or(effect.duration_ms));
        }
        let steps = self.apply_timings(
            slide,
            after.native.as_deref(),
            steps,
            after.timing.iter().map(|(id, timing)| (*id, *timing)),
        )?;
        let revision = self.rev + 1;
        let page = self.timing_slide_mut(slide)?;
        page.show_animations = steps;
        page.animation_native.clone_from(&after.native);
        page.animation_version = revision;
        self.push_animation(
            Edit {
                slide: slide.into(),
                animation: 0,
                before: AnimationTiming::default(),
                after: AnimationTiming::default(),
                structure: Some(StructureEdit { before, after }),
            },
            actor,
            revision,
        );
        Ok(())
    }

    pub(crate) fn set_animation_timing(
        &mut self,
        slide: &str,
        animation: u32,
        version: u64,
        change: AnimationTiming,
        actor: &str,
    ) -> Result<()> {
        ensure!(change.duration_ms != Some(0), "动画时长必须大于 0 毫秒");
        ensure!(change != AnimationTiming::default(), "缺少动画设置");
        let page = self.timing_slide_mut(slide)?;
        ensure!(
            page.animation_version == version,
            "放映动画已更新，请重新读取"
        );
        let effect = timed_effect(&mut page.show_animations, animation)?;
        let before = settings(effect);
        let after = AnimationTiming {
            duration_ms: change.duration_ms.or(before.duration_ms),
            delay_ms: change.delay_ms.or(before.delay_ms),
        };
        if before == after {
            return Ok(());
        }
        let revision = self.rev + 1;
        self.restore_animation_timing(slide, [(animation, after)], revision)?;
        self.push_animation(
            Edit {
                slide: slide.into(),
                animation,
                before,
                after,
                structure: None,
            },
            actor,
            revision,
        );
        Ok(())
    }

    fn push_animation(&mut self, edit: Edit, actor: &str, revision: u64) {
        self.rev = revision;
        self.history.push(Batch {
            id: revision,
            actor: actor.into(),
            undone: false,
            undone_at: None,
            values: vec![],
            movement: None,
            deletion: None,
            insertion: None,
            object_removal: None,
            table_layout: vec![],
            grouping: None,
            notes: vec![],
            theme: None,
            layout: None,
            print_fields: None,
            show_settings: None,
            transition: None,
            animation: Some(edit),
            page_size: None,
        });
    }

    pub(super) fn undo_animation(&mut self, index: usize, redo: bool) -> Result<()> {
        let edit = self.history[index]
            .animation
            .clone()
            .context("批次缺少动画修改")?;
        ensure!(
            !self.history[index + 1..].iter().any(|batch| !batch.undone
                && batch.animation.as_ref().is_some_and(|next| {
                    next.slide == edit.slide
                        && (next.animation == edit.animation
                            || next.structure.is_some()
                            || edit.structure.is_some())
                })),
            "请先撤销对此动画的后续编辑"
        );
        if let Some(structure) = edit.structure {
            let replacement = if redo {
                structure.after
            } else {
                structure.before
            };
            let revision = self.rev + 1;
            self.restore_animation_structure(&edit.slide, replacement.native)?;
            self.restore_animation_timing(&edit.slide, replacement.timing, revision)?;
            self.rev = revision;
            self.history[index].undone = !redo;
            return Ok(());
        }
        let page = self.timing_slide_mut(&edit.slide)?;
        let (expected, replacement) = if redo {
            (edit.before, edit.after)
        } else {
            (edit.after, edit.before)
        };
        let current = settings(timed_effect(&mut page.show_animations, edit.animation)?);
        ensure!(
            expected
                .duration_ms
                .is_none_or(|value| current.duration_ms == Some(value))
                && expected
                    .delay_ms
                    .is_none_or(|value| current.delay_ms == Some(value)),
            "动画计时已改变"
        );
        let revision = self.rev + 1;
        self.restore_animation_timing(&edit.slide, [(edit.animation, replacement)], revision)?;
        self.rev = revision;
        self.history[index].undone = !redo;
        Ok(())
    }

    pub(super) fn restore_animation_structure(
        &mut self,
        slide: &str,
        native: Option<String>,
    ) -> Result<()> {
        let steps = show_animation::restore_structure(
            &self.source,
            self.source_slide(slide),
            self.animation_source(slide, native.as_deref()),
        )?;
        let page = self.timing_slide_mut(slide)?;
        page.show_animations = steps;
        page.animation_native = native;
        Ok(())
    }

    fn animation_source<'a>(&self, slide: &str, native: Option<&'a str>) -> Option<&'a str> {
        native.or_else(|| {
            self.additions
                .iter()
                .any(|page| page.id == slide && page.blank)
                .then_some("")
        })
    }

    pub(super) fn restore_animation_timing(
        &mut self,
        slide: &str,
        timings: impl IntoIterator<Item = (u32, AnimationTiming)>,
        version: u64,
    ) -> Result<()> {
        let page = self.deck.slides.iter().find(|page| page.id == slide)
            .context("放映设置所在的页面不存在")?;
        let steps = self.apply_timings(slide, page.animation_native.as_deref(), page.show_animations.clone(), timings)?;
        let page = self.timing_slide_mut(slide)?;
        page.show_animations = steps;
        page.animation_version = version;
        Ok(())
    }

    fn apply_timings(
        &self,
        slide: &str,
        native: Option<&str>,
        mut steps: Vec<document::ShowAnimationStep>,
        timings: impl IntoIterator<Item = (u32, AnimationTiming)>,
    ) -> Result<Vec<document::ShowAnimationStep>> {
        let mut retime_trajectory = false;
        for (animation, timing) in timings {
            let effect = timed_effect(&mut steps, animation)?;
            let delay = timing.delay_ms.unwrap_or(effect.delay_ms);
            let offset = (effect.local_offset_ms - effect.delay_ms)
                .checked_add(delay)
                .context("动画开始时间超出范围")?;
            if let Some(duration) = timing.duration_ms {
                ensure!(effect.duration_id().is_some(), "此动画不支持设置时长");
                retime_trajectory |= !effect.trajectory.is_empty() || effect.text_emphasis.is_some() || effect.composite_color.is_some();
                effect.duration_ms = duration;
            }
            effect.delay_ms = delay;
            effect.local_offset_ms = offset;
        }
        if retime_trajectory {
            // Preview the same integer millisecond offsets that the saved PPTX will contain.
            let timings = steps.iter().flat_map(|step| &step.effects)
                .filter_map(|effect| Some((effect.timing_id?, settings(effect))))
                .collect();
            return show_animation::restore_native_timings(
                &self.source, self.source_slide(slide), self.animation_source(slide, native), &timings,
            );
        }
        for step in &mut steps {
            reschedule(&mut step.effects)?;
        }
        Ok(steps)
    }
}

fn timed_effect(
    steps: &mut [document::ShowAnimationStep],
    animation: u32,
) -> Result<&mut document::ShowAnimation> {
    let mut matches = steps
        .iter_mut()
        .flat_map(|step| &mut step.effects)
        .filter(|effect| effect.timing_id == Some(animation));
    let effect = matches.next().context("找不到可编辑的动画")?;
    ensure!(matches.next().is_none(), "动画标识重复");
    Ok(effect)
}
