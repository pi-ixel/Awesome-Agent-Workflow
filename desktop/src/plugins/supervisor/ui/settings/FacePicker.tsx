/** 点头像定制形象：选 10 套专职岗位推荐、自由拼接 7 维图层，或上传自己的图片。 */
import { useRef, useState } from "react";
import { IconButton } from "../../../../shared/ui/IconButton.tsx";
import { ModalShell } from "../../../../shared/ui/ModalShell.tsx";
import { NavigationRow } from "../../../../shared/ui/NavigationRow.tsx";
import { ActionButton } from "../../../../shared/ui/controls.tsx";
import { SegmentedControl } from "../../../../shared/ui/controls/SegmentedControl.tsx";
import {
  CameraIcon,
  PencilIcon,
  SparkleIcon,
  XIcon,
} from "../../../../shared/ui/icons.tsx";
import { fieldSurfaceClass } from "../../../../shared/ui/inputStyles.ts";
import type { AvatarLayers, BotLook } from "../../bots/model.ts";
import { BotFace } from "../fox/BotFace.tsx";
import {
  avatarBgs,
  avatarEarpieces,
  avatarExprs,
  avatarEyewear,
  avatarHats,
  avatarIrisColor,
  avatarIrises,
  avatarOutfits,
  avatarProps,
  isSameLook,
  layersOf,
  lookFromLayers,
  mainDefaultLook,
  randomLook,
  roleKits,
} from "../fox/faces.ts";

const pictureSize = 192;

type StudioMode = "kits" | "custom";
type CustomCategory = "outfit" | "hat" | "eyewear" | "expr" | "bg";

const modeOptions: readonly {
  readonly value: StudioMode;
  readonly label: string;
}[] = [
  { value: "kits", label: "岗位推荐" },
  { value: "custom", label: "自由拼接" },
];

const categoryOptions: readonly {
  readonly value: CustomCategory;
  readonly label: string;
}[] = [
  { value: "outfit", label: "穿搭" },
  { value: "hat", label: "头饰" },
  { value: "eyewear", label: "眼镜" },
  { value: "expr", label: "表情" },
  { value: "bg", label: "背景" },
];

const propOptions = avatarProps.map((item) => ({
  value: item.id,
  label: item.name,
}));

const earpieceOptions = avatarEarpieces.map((item) => ({
  value: item.id,
  label: item.name,
}));

const tailOptions: readonly {
  readonly value: "on" | "off";
  readonly label: string;
}[] = [
  { value: "on", label: "显示" },
  { value: "off", label: "隐藏" },
];

const roleKitEntries = roleKits.map((kit) => ({
  kit,
  look: lookFromLayers(kit.layers),
}));

/** 裁成方的、压小再存：头像最大也只显示这么大，不把原图塞进配置。 */
async function shrink(file: File): Promise<string> {
  const bitmap = await createImageBitmap(file);
  const canvas = document.createElement("canvas");
  try {
    const side = Math.min(bitmap.width, bitmap.height);
    if (side <= 0) throw new Error("无效图片尺寸");
    const context = canvas.getContext("2d");
    if (!context) throw new Error("画布不可用");
    canvas.width = pictureSize;
    canvas.height = pictureSize;
    context.drawImage(
      bitmap,
      (bitmap.width - side) / 2,
      (bitmap.height - side) / 2,
      side,
      side,
      0,
      0,
      pictureSize,
      pictureSize,
    );
    return canvas.toDataURL("image/webp", 0.85);
  } finally {
    bitmap.close();
    // 立刻释放 WebView2 离屏画布显存/内存。
    canvas.width = 0;
    canvas.height = 0;
  }
}

export function FacePicker({
  look,
  isMain,
  size = "card",
  onChange,
}: {
  readonly look: BotLook;
  readonly isMain: boolean;
  readonly size?: "card" | "shelf";
  readonly onChange: (look: BotLook) => void;
}) {
  const file = useRef<HTMLInputElement>(null);
  const sessionSeq = useRef(0);
  const [isOpen, setOpen] = useState(false);
  const [draft, setDraft] = useState<BotLook>(look);
  const [mode, setMode] = useState<StudioMode>("kits");
  const [category, setCategory] = useState<CustomCategory>("outfit");

  const close = () => {
    sessionSeq.current += 1;
    setOpen(false);
  };

  const open = () => {
    sessionSeq.current += 1;
    setDraft(look);
    setMode("kits");
    setCategory("outfit");
    setOpen(true);
  };

  const commit = () => {
    close();
    if (!isSameLook(draft, look)) onChange(draft);
  };

  const currentLayers = layersOf(draft);
  const patchLayers = (patch: Partial<AvatarLayers>) => {
    setDraft(lookFromLayers({ ...currentLayers, ...patch }));
  };

  const activeOptions: readonly {
    readonly id: string;
    readonly name: string;
  }[] =
    category === "outfit"
      ? avatarOutfits
      : category === "hat"
        ? avatarHats
        : category === "eyewear"
          ? avatarEyewear
          : category === "expr"
            ? avatarExprs
            : avatarBgs;

  const isClosedEyes =
    currentLayers.expr === "laugh" || currentLayers.expr === "chill";

  return (
    <>
      <NavigationRow
        layout="compound"
        aria-label="换形象"
        aria-expanded={isOpen}
        data-hint="换形象"
        className="group relative flex-none! rounded-pill!"
        onClick={open}
      >
        <BotFace look={look} size={size} />
        <span
          className={`absolute right-0 bottom-0 grid place-items-center rounded-pill border border-line bg-surface text-ink-mute transition-opacity group-hover:text-ink ${
            size === "shelf"
              ? "size-4 opacity-0 group-hover:opacity-100 group-focus-visible:opacity-100"
              : "size-6"
          }`}
        >
          <PencilIcon
            className={size === "shelf" ? "ui-icon-10" : "ui-icon-12"}
          />
        </span>
      </NavigationRow>

      <input
        ref={file}
        type="file"
        accept="image/*"
        aria-label="选择图片"
        className={fieldSurfaceClass}
        hidden
        onChange={(event) => {
          const picked = event.target.files?.[0];
          event.target.value = "";
          if (!picked) return;
          const seq = sessionSeq.current;
          // 读不出来的图片就当没选；弹窗已关闭或重开时丢弃过期异步结果。
          void shrink(picked)
            .then((picture) => {
              if (sessionSeq.current === seq)
                setDraft((prev) => ({ ...prev, picture }));
            })
            .catch(() => {});
        }}
      />

      {isOpen && (
        <ModalShell label="形象" size="form" onDismiss={close}>
          <header className="flex flex-wrap items-center justify-between gap-3 border-b border-line px-5 py-3.5">
            <h2 className="text-ui-base font-semibold text-ink">换形象</h2>
            <div className="flex items-center gap-2">
              <SegmentedControl
                groupLabel="定制方式"
                value={mode}
                appearance="inset"
                options={modeOptions}
                onChange={setMode}
              />
              <IconButton iconSize="compact" aria-label="关闭" onClick={close}>
                <XIcon className="ui-icon-14" />
              </IconButton>
            </div>
          </header>

          <div className="flex flex-wrap items-center justify-between gap-4 border-b border-line bg-base px-5 py-3.5">
            <div className="flex items-center gap-4">
              <BotFace look={draft} size="settings" />
              <div className="flex items-end gap-3">
                <div className="flex flex-col items-center gap-1">
                  <BotFace look={draft} size="tiny" />
                  <span className="text-ui-xs text-ink-mute">侧栏</span>
                </div>
                <div className="flex flex-col items-center gap-1">
                  <BotFace look={draft} size="avatar" />
                  <span className="text-ui-xs text-ink-mute">列表</span>
                </div>
              </div>
            </div>
            <div className="flex flex-wrap items-center gap-2">
              <ActionButton
                tone="secondary"
                size="compact"
                leadingIcon={<SparkleIcon className="ui-icon-14" />}
                onClick={() => {
                  setDraft(randomLook());
                  setMode("custom");
                }}
              >
                随机一套
              </ActionButton>
              <ActionButton
                tone="secondary"
                size="compact"
                leadingIcon={<CameraIcon className="ui-icon-14" />}
                onClick={() => file.current?.click()}
              >
                上传图片
              </ActionButton>
              {draft.picture && (
                <ActionButton
                  tone="ghost"
                  size="compact"
                  onClick={() => setDraft(lookFromLayers(currentLayers))}
                >
                  改用白狐
                </ActionButton>
              )}
              {isMain && !isSameLook(draft, mainDefaultLook) && (
                <ActionButton
                  tone="ghost"
                  size="compact"
                  onClick={() => setDraft(mainDefaultLook)}
                >
                  恢复正装
                </ActionButton>
              )}
            </div>
          </div>

          <div className="min-h-0 flex-1 overflow-y-auto px-5 py-4">
            {mode === "kits" ? (
              <div className="flex flex-col gap-3">
                <div
                  role="group"
                  aria-label="岗位推荐"
                  className="grid grid-cols-2 gap-2.5 sm:grid-cols-5"
                >
                  {isMain && (
                    <NavigationRow
                      layout="compound"
                      aria-label="正装总管"
                      aria-pressed={isSameLook(draft, mainDefaultLook)}
                      className={`flex-none! flex-col items-center gap-1.5 rounded-popover! border px-2 py-2.5 text-center ${
                        isSameLook(draft, mainDefaultLook)
                          ? "border-accent-ink bg-(--color-selected)"
                          : "border-line bg-base hover:bg-surface-hover"
                      }`}
                      onClick={() => setDraft(mainDefaultLook)}
                    >
                      <BotFace look={mainDefaultLook} size="picker" />
                      <span className="text-ui-sm font-medium text-ink">
                        正装总管
                      </span>
                      <span className="text-ui-xs text-ink-mute">
                        Supervisor 默认
                      </span>
                    </NavigationRow>
                  )}
                  {roleKitEntries.map(({ kit, look: kitLook }) => {
                    const isOn = isSameLook(draft, kitLook);
                    return (
                      <NavigationRow
                        key={kit.id}
                        layout="compound"
                        aria-label={kit.name}
                        aria-pressed={isOn}
                        className={`flex-none! flex-col items-center gap-1.5 rounded-popover! border px-2 py-2.5 text-center ${
                          isOn
                            ? "border-accent-ink bg-(--color-selected)"
                            : "border-line bg-base hover:bg-surface-hover"
                        }`}
                        onClick={() => setDraft(kitLook)}
                      >
                        <BotFace look={kitLook} size="picker" />
                        <span className="text-ui-sm font-medium text-ink">
                          {kit.name}
                        </span>
                        <span className="text-ui-xs text-ink-mute">
                          {kit.summary}
                        </span>
                      </NavigationRow>
                    );
                  })}
                </div>
                <p className="text-ui-xs text-ink-mute">
                  选中一套后可直接应用，或切换到「自由拼接」微调穿搭、头饰、表情和道具。
                </p>
              </div>
            ) : (
              <div className="flex flex-col gap-4">
                <div>
                  <SegmentedControl
                    groupLabel="部件分类"
                    value={category}
                    appearance="inset"
                    options={categoryOptions}
                    onChange={setCategory}
                  />
                </div>

                <div
                  role="group"
                  aria-label="部件选项"
                  className="grid grid-cols-4 gap-2 sm:grid-cols-5"
                >
                  {activeOptions.map((item) => {
                    const previewLayers: AvatarLayers = {
                      ...currentLayers,
                      [category]: item.id,
                    };
                    const previewLook = lookFromLayers(previewLayers);
                    const isOn =
                      !draft.picture && currentLayers[category] === item.id;
                    return (
                      <NavigationRow
                        key={item.id}
                        layout="compound"
                        aria-label={item.name}
                        aria-pressed={isOn}
                        className={`flex-none! flex-col items-center gap-1 rounded-popover! border px-1.5 py-2 text-center ${
                          isOn
                            ? "border-accent-ink bg-(--color-selected) font-medium text-ink"
                            : "border-line bg-base text-ink-soft hover:bg-surface-hover"
                        }`}
                        onClick={() => patchLayers({ [category]: item.id })}
                      >
                        <BotFace look={previewLook} size="picker" />
                        <span className="max-w-full truncate text-ui-xs">
                          {item.name}
                        </span>
                      </NavigationRow>
                    );
                  })}
                </div>

                <div className="flex flex-col gap-3 rounded-popover border border-line bg-base p-3">
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="w-16 shrink-0 text-ui-sm text-ink-mute">
                      手持道具
                    </span>
                    <SegmentedControl
                      groupLabel="手持道具"
                      value={currentLayers.prop}
                      appearance="quiet"
                      options={propOptions}
                      onChange={(prop) => patchLayers({ prop })}
                    />
                  </div>
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="w-16 shrink-0 text-ui-sm text-ink-mute">
                      单侧耳麦
                    </span>
                    <SegmentedControl
                      groupLabel="单侧耳麦"
                      value={currentLayers.earpiece}
                      appearance="quiet"
                      options={earpieceOptions}
                      onChange={(earpiece) => patchLayers({ earpiece })}
                    />
                  </div>
                  <div className="flex flex-wrap items-center justify-between gap-4">
                    <div className="flex items-center gap-2">
                      <span className="w-16 shrink-0 text-ui-sm text-ink-mute">
                        瞳色
                      </span>
                      <div
                        role="group"
                        aria-label="瞳色"
                        className="flex items-center gap-1"
                      >
                        {avatarIrises.map((iris) => {
                          const isOn =
                            !draft.picture && currentLayers.iris === iris.id;
                          return (
                            <IconButton
                              key={iris.id}
                              iconSize="compact"
                              aria-label={iris.name}
                              aria-pressed={isOn}
                              data-hint={iris.name}
                              className="rounded-pill"
                              onClick={() => patchLayers({ iris: iris.id })}
                            >
                              <span
                                style={{
                                  backgroundColor: avatarIrisColor(iris.id),
                                }}
                                className={`block size-4 rounded-pill ${
                                  isOn
                                    ? "ring-2 ring-ink ring-offset-2 ring-offset-base"
                                    : ""
                                }`}
                              />
                            </IconButton>
                          );
                        })}
                      </div>
                      {isClosedEyes && (
                        <span className="text-ui-xs text-ink-mute">
                          闭眼表情不显示瞳色
                        </span>
                      )}
                    </div>
                    <div className="flex items-center gap-2">
                      <span className="text-ui-sm text-ink-mute">蓬松狐尾</span>
                      <SegmentedControl
                        groupLabel="蓬松狐尾"
                        value={currentLayers.tail ? "on" : "off"}
                        appearance="quiet"
                        options={tailOptions}
                        onChange={(next) =>
                          patchLayers({ tail: next === "on" })
                        }
                      />
                    </div>
                  </div>
                </div>
              </div>
            )}
          </div>

          <footer className="flex items-center justify-end gap-2 border-t border-line px-5 py-3">
            <ActionButton tone="ghost" size="dialog" onClick={close}>
              取消
            </ActionButton>
            <ActionButton tone="primary" size="dialog" onClick={commit}>
              应用
            </ActionButton>
          </footer>
        </ModalShell>
      )}
    </>
  );
}
