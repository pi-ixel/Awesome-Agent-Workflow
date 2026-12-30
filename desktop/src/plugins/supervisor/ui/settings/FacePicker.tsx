/** 点头像换形象：挑一张现成的、换个主色，或者传自己的。 */
import { useRef } from "react";
import { IconButton } from "../../../../shared/ui/IconButton.tsx";
import { fieldSurfaceClass } from "../../../../shared/ui/inputStyles.ts";
import { NavigationRow } from "../../../../shared/ui/NavigationRow.tsx";
import { CameraIcon, PencilIcon } from "../../../../shared/ui/icons.tsx";
import { tintIds, type BotLook } from "../../bots/model.ts";
import { BotFace } from "../fox/BotFace.tsx";
import { faceNames, looks, tintClasses, tintNames } from "../fox/faces.ts";
import { Popover } from "../Popover.tsx";

const pictureSize = 192;

/** 裁成方的、压小再存：头像最大也只显示这么大，不把原图塞进配置。 */
async function shrink(file: File): Promise<string> {
  const bitmap = await createImageBitmap(file);
  const side = Math.min(bitmap.width, bitmap.height);
  const canvas = document.createElement("canvas");
  canvas.width = pictureSize;
  canvas.height = pictureSize;
  canvas
    .getContext("2d")!
    .drawImage(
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
  bitmap.close();
  return canvas.toDataURL("image/webp", 0.85);
}

export function FacePicker({
  look,
  isMain,
  onChange,
}: {
  readonly look: BotLook;
  readonly isMain: boolean;
  readonly onChange: (look: BotLook) => void;
}) {
  const file = useRef<HTMLInputElement>(null);
  const shown: readonly BotLook[] = isMain
    ? [{ face: "suit", tint: "lilac" }, ...looks]
    : looks;
  return (
    <Popover
      label="形象"
      align="start"
      className="w-64 p-3"
      trigger={(toggle, isOpen) => (
        <NavigationRow
          layout="compound"
          aria-label="换形象"
          aria-expanded={isOpen}
          data-hint="换形象"
          className="group relative flex-none! rounded-pill!"
          onClick={toggle}
        >
          <BotFace look={look} size="card" />
          <span className="absolute right-0 bottom-0 grid size-6 place-items-center rounded-pill border border-line bg-surface text-ink-mute group-hover:text-ink">
            <PencilIcon className="ui-icon-12" />
          </span>
        </NavigationRow>
      )}
    >
      {() => (
        <div className="flex flex-col gap-3">
          <div
            role="group"
            aria-label="图"
            className="grid grid-cols-4 gap-2.5"
          >
            {shown.map((item) => {
              const isOn = !look.picture && look.face === item.face;
              return (
                <NavigationRow
                  key={item.face}
                  layout="compound"
                  aria-label={faceNames[item.face]}
                  aria-pressed={isOn}
                  className={`flex-none! justify-center rounded-pill! ${isOn ? "ring-2 ring-skill-reference-lilac" : "hover:ring-2 hover:ring-line-strong"}`}
                  onClick={() => onChange(item)}
                >
                  <BotFace look={item} size="picker" />
                </NavigationRow>
              );
            })}
            <NavigationRow
              layout="compound"
              aria-label="上传图片"
              data-hint="上传图片"
              className="flex-none! justify-center rounded-pill! text-ink-mute hover:text-ink"
              onClick={() => file.current?.click()}
            >
              <span className="grid size-12 place-items-center rounded-pill border border-dashed border-ink-ghost">
                <CameraIcon className="ui-icon-18" />
              </span>
            </NavigationRow>
          </div>
          {!look.picture && (
            <div
              role="group"
              aria-label="主色"
              className="flex justify-between px-1"
            >
              {tintIds.map((tint) => {
                const isOn = look.tint === tint;
                return (
                  <IconButton
                    key={tint}
                    iconSize="compact"
                    aria-label={tintNames[tint]}
                    aria-pressed={isOn}
                    className="rounded-pill"
                    onClick={() => onChange({ ...look, tint })}
                  >
                    <span
                      className={`block size-5 rounded-pill ${tintClasses[tint].dot} ${isOn ? "ring-2 ring-ink-mute ring-offset-2 ring-offset-menu" : ""}`}
                    />
                  </IconButton>
                );
              })}
            </div>
          )}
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
              // 读不出来的图片就当没选。
              void shrink(picked)
                .then((picture) => onChange({ ...look, picture }))
                .catch(() => {});
            }}
          />
        </div>
      )}
    </Popover>
  );
}
