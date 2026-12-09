use super::*;
use document::{SlideTransition, SlideTransitionValue, TransitionSound, TransitionSoundEdit};

#[derive(Clone, Serialize, Deserialize)]
pub(super) struct Edit {
    slide: String,
    before: SlideTransitionValue,
    after: SlideTransitionValue,
}

pub(super) fn value(slide: &Slide) -> (String, String) {
    (
        crate::pptx::transition_key(&slide.id),
        slide.transition.native.clone(),
    )
}

impl Draft {
    pub(crate) fn import_transition_sound(
        &mut self,
        slide: &str,
        version: u64,
        settings: SlideTransition,
        name: &str,
        looping: bool,
        bytes: Vec<u8>,
        actor: &str,
    ) -> Result<()> {
        let name = name.trim();
        ensure!(
            !name.is_empty() && !name.chars().any(char::is_control),
            "无效的转场声音文件名"
        );
        crate::pptx::inspect_media_upload(MediaFormat::Wav, &bytes)?;
        let digest = fingerprint(&bytes);
        let part = MediaFormat::Wav.part(&digest);
        self.set_transition(
            slide,
            version,
            settings,
            Some(TransitionSoundEdit::Import {
                part,
                name: name.into(),
                looping,
            }),
            actor,
        )?;
        self.media_assets
            .entry(digest)
            .or_insert_with(|| Arc::new(bytes));
        Ok(())
    }

    pub(super) fn restore_transition_audio_assets(
        &mut self,
        checkpoint: &Path,
        slides: &[(String, u64, SlideTransitionValue)],
        history: &[Batch],
    ) -> Result<()> {
        for part in slides
            .iter()
            .map(|(_, _, value)| value)
            .chain(
                history
                    .iter()
                    .filter_map(|batch| batch.transition.as_ref())
                    .flat_map(|edit| [&edit.before, &edit.after]),
            )
            .filter_map(|value| value.sound_part.as_deref())
        {
            self.restore_media_asset(checkpoint, part)?;
        }
        Ok(())
    }

    fn transition_slide(&self, id: &str) -> Result<&Slide> {
        self.deck
            .slides
            .iter()
            .find(|page| page.id == id)
            .context("转场所在的页面不存在")
    }

    pub(super) fn timing_slide_mut(&mut self, id: &str) -> Result<&mut Slide> {
        self.deck
            .slides
            .iter_mut()
            .find(|page| page.id == id)
            .context("放映设置所在的页面不存在")
    }

    pub(crate) fn set_transition(
        &mut self,
        slide: &str,
        version: u64,
        settings: SlideTransition,
        sound: Option<TransitionSoundEdit>,
        actor: &str,
    ) -> Result<()> {
        ensure!(self.deck.warnings.is_empty(), "当前文档只读");
        let page = self.transition_slide(slide)?;
        ensure!(page.transition_version == version, "转场已更新，请重新读取");
        let before = page.transition.clone();
        let previous = before.settings.clone().unwrap_or_default();
        let sound = sound.filter(|edit| match (&page.transition_sound, edit) {
            (None, TransitionSoundEdit::None)
            | (Some(TransitionSound::Stop), TransitionSoundEdit::Stop) => false,
            (Some(TransitionSound::Start { clip, .. }), TransitionSoundEdit::Loop) => {
                clip.playback.repeat_count.is_none()
            }
            (Some(TransitionSound::Start { clip, .. }), TransitionSoundEdit::Once) => {
                clip.playback.repeat_count.is_some()
            }
            _ => true,
        });
        if matches!(
            sound,
            Some(TransitionSoundEdit::Loop | TransitionSoundEdit::Once)
        ) {
            ensure!(
                matches!(page.transition_sound, Some(TransitionSound::Start { .. })),
                "此页没有可设置播放方式的转场声音"
            );
        }
        if previous == settings && sound.is_none() {
            return Ok(());
        }
        if previous.effect != settings.effect {
            ensure!(
                matches!(
                    settings.effect.as_deref(),
                    None | Some(
                        "fade"
                            | "push"
                            | "wipe"
                            | "cut"
                            | "cover"
                            | "pull"
                            | "split"
                            | "circle"
                            | "diamond"
                            | "wheel"
                            | "wedge"
                            | "plus"
                            | "zoom"
                            | "box"
                            | "blinds"
                            | "checker"
                            | "comb"
                            | "strips"
                            | "randomBar"
                            | "dissolve"
                            | "newsflash"
                            | "random"
                            | "flash"
                            | "pan"
                            | "conveyor"
                            | "gallery"
                            | "reveal"
                            | "doors"
                            | "window"
                            | "flip"
                            | "switch"
                            | "ferris"
                            | "prism"
                            | "vortex"
                            | "ripple"
                            | "honeycomb"
                            | "glitter"
                            | "warp"
                            | "flythrough"
                            | "shred"
                            | "morph"
                    )
                ),
                "不支持的转场效果"
            );
        }
        if previous.effect != settings.effect || previous.direction != settings.direction {
            ensure!(
                settings
                    .direction
                    .as_deref()
                    .is_none_or(|direction| settings.supports_direction(direction)),
                "当前转场不支持此方向"
            );
        }
        if previous.through_black != settings.through_black && settings.through_black {
            ensure!(
                matches!(settings.effect.as_deref(), Some("fade" | "cut" | "reveal")),
                "当前转场不支持经过黑场"
            );
        }
        ensure!(
            !(settings.prism_content || settings.prism_inverted)
                || settings.effect.as_deref() == Some("prism"),
            "仅棱镜转场支持分离背景与内凹设置"
        );
        if previous.effect != settings.effect
            || previous.glitter_pattern != settings.glitter_pattern
        {
            ensure!(
                settings.glitter_pattern.as_deref().is_none_or(|pattern| {
                    settings.effect.as_deref() == Some("glitter")
                        && matches!(pattern, "diamond" | "hexagon")
                }),
                "闪烁转场只支持菱形或六边形"
            );
        }
        if previous.effect != settings.effect || previous.shred_pattern != settings.shred_pattern {
            ensure!(
                settings.shred_pattern.as_deref().is_none_or(|pattern| {
                    settings.effect.as_deref() == Some("shred")
                        && matches!(pattern, "strip" | "rectangle")
                }),
                "撕裂转场只支持条带或矩形"
            );
        }
        ensure!(
            !settings.flythrough_bounce || settings.effect.as_deref() == Some("flythrough"),
            "仅穿越转场支持回弹"
        );
        if previous.effect != settings.effect || previous.morph_option != settings.morph_option {
            ensure!(
                settings.morph_option.as_deref().is_none_or(|option| {
                    settings.effect.as_deref() == Some("morph")
                        && matches!(option, "byObject" | "byWord" | "byChar")
                }),
                "平滑转场只支持按对象、按词或按字符"
            );
        }
        if previous.effect != settings.effect || previous.orientation != settings.orientation {
            ensure!(
                settings.orientation.as_deref().is_none_or(|value| {
                    settings.effect.as_deref() == Some("split") && matches!(value, "horz" | "vert")
                }),
                "当前转场不支持此分割线方向"
            );
        }
        if previous.effect != settings.effect || previous.spokes != settings.spokes {
            ensure!(
                settings.spokes.is_none_or(|count| {
                    matches!(settings.effect.as_deref(), Some("wheel" | "wheelReverse"))
                        && crate::document::SlideTransition::WHEEL_SPOKES.contains(&count)
                }),
                "轮辐转场可设置 1、2、3、4 或 8 根轮辐"
            );
        }
        let mut after = crate::pptx::edit_slide_transition(
            &self.source,
            self.source_slide(slide),
            &before.native,
            &previous,
            &settings,
            sound.as_ref(),
        )?;
        after.sound_part = match sound {
            Some(TransitionSoundEdit::Import { part, .. }) => Some(part),
            Some(TransitionSoundEdit::None | TransitionSoundEdit::Stop) => None,
            _ => before.sound_part.clone(),
        };
        if before.native == after.native {
            return Ok(());
        }
        ensure!(
            after
                .settings
                .as_ref()
                .is_some_and(|actual| actual.advance_click == settings.advance_click
                    && actual.advance_time == settings.advance_time
                    && actual.effect == settings.effect
                    && actual.transition_duration == settings.transition_duration),
            "无法修改此页的兼容转场"
        );
        self.write_transition(slide, after.clone())?;
        self.history.push(Batch {
            id: self.rev,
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
            show_settings: None,
            print_fields: None,
            animation: None,
            transition: Some(Edit {
                slide: slide.into(),
                before,
                after,
            }),
            page_size: None,
        });
        Ok(())
    }

    pub(super) fn undo_transition(&mut self, index: usize, redo: bool) -> Result<()> {
        let edit = self.history[index]
            .transition
            .clone()
            .context("批次缺少转场修改")?;
        ensure!(
            !self.history[index + 1..].iter().any(|batch| !batch.undone
                && batch
                    .transition
                    .as_ref()
                    .is_some_and(|next| next.slide == edit.slide)),
            "请先撤销此页的后续转场编辑"
        );
        let (expected, replacement) = if redo {
            (edit.before, edit.after)
        } else {
            (edit.after, edit.before)
        };
        ensure!(
            self.transition_slide(&edit.slide)?.transition.native == expected.native,
            "转场已改变"
        );
        self.write_transition(&edit.slide, replacement)?;
        self.history[index].undone = !redo;
        Ok(())
    }

    pub(super) fn restore_transition(
        &mut self,
        slide: &str,
        value: SlideTransitionValue,
        version: u64,
    ) -> Result<()> {
        let sound = crate::pptx::restore_transition_sound(
            &self.source,
            self.source_slide(slide),
            &value.native,
            value.sound_part.as_deref(),
        )?;
        let page = self.timing_slide_mut(slide)?;
        page.transition = value;
        page.transition_sound = sound;
        page.transition_version = version;
        Ok(())
    }

    fn write_transition(&mut self, slide: &str, value: SlideTransitionValue) -> Result<()> {
        let version = self.rev + 1;
        self.restore_transition(slide, value, version)?;
        self.rev = version;
        Ok(())
    }
}
