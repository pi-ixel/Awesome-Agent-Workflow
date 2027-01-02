/** 三明治分层白狐素材表：所有图层均为同尺寸透明 WebP，原位 inset-0 叠放。 */
import type {
  AvatarEarpiece,
  AvatarExpr,
  AvatarEyewear,
  AvatarHat,
  AvatarIris,
  AvatarOutfit,
  AvatarProp,
} from "../../bots/model.ts";

// 使用 ?no-inline 避免 4KB 以下的 40+ 张 WebP 被 base64 内联进 JS bundle，
// 让浏览器按需解码实际渲染的图层，降低常驻堆内存与冷启动解析开销。
const raw = import.meta.glob<string>("./layers/*.webp", {
  eager: true,
  import: "default",
  query: "?no-inline",
});

function layer(file: string): string {
  return raw[`./layers/${file}.webp`] ?? "";
}

export const sandwichLayers = {
  tail: layer("z2_tail"),
  pawLeft: layer("z5_paw_left"),
  pawRight: layer("z5_paw_right"),
  heads: {
    smile: { full: layer("z4_head_full"), chin: layer("z4_head_chin") },
    focus: {
      full: layer("z4_head_full_focus"),
      chin: layer("z4_head_chin_focus"),
    },
    think: {
      full: layer("z4_head_full_think"),
      chin: layer("z4_head_chin_think"),
    },
    laugh: {
      full: layer("z4_head_full_laugh"),
      chin: layer("z4_head_chin_laugh"),
    },
    wink: {
      full: layer("z4_head_full_wink"),
      chin: layer("z4_head_chin_wink"),
    },
    chill: {
      full: layer("z4_head_full_chill"),
      chin: layer("z4_head_chin_chill"),
    },
  } satisfies Readonly<
    Record<AvatarExpr, { readonly full: string; readonly chin: string }>
  >,
  irises: {
    blue: {
      both: layer("z4_iris_both_blue"),
      left: layer("z4_iris_left_blue"),
    },
    amber: {
      both: layer("z4_iris_both_amber"),
      left: layer("z4_iris_left_amber"),
    },
    green: {
      both: layer("z4_iris_both_green"),
      left: layer("z4_iris_left_green"),
    },
    pink: {
      both: layer("z4_iris_both_pink"),
      left: layer("z4_iris_left_pink"),
    },
  } satisfies Readonly<
    Record<
      Exclude<AvatarIris, "purple">,
      { readonly both: string; readonly left: string }
    >
  >,
  propsBack: {
    keyboard: layer("z45_prop_keyboard"),
    tablet: layer("z45_prop_tablet"),
    coffee: layer("z45_prop_coffee"),
    notebook: layer("z45_prop_notebook"),
  } satisfies Readonly<
    Record<Exclude<AvatarProp, "none" | "magnifier">, string>
  >,
  propsFront: {
    magnifier: layer("z55_prop_magnifier"),
  } satisfies Readonly<Record<"magnifier", string>>,
  earpieces: {
    cyan: layer("z6_hat_earpiece"),
    purple: layer("z6_hat_earpiece_purple"),
    pink: layer("z6_hat_earpiece_pink"),
    amber: layer("z6_hat_earpiece_amber"),
  } satisfies Readonly<Record<Exclude<AvatarEarpiece, "none">, string>>,
  outfits: {
    vest: layer("z3_outfit_vest"),
    vest_blue: layer("z3_outfit_vest_blue"),
    vest_green: layer("z3_outfit_vest_green"),
    trench: layer("z3_outfit_trench"),
    labcoat: layer("z3_outfit_labcoat"),
    jacket: layer("z3_outfit_jacket"),
    suit: layer("z3_outfit_suit"),
    suit_navy: layer("z3_outfit_suit_navy"),
    hoodie: layer("z3_outfit_hoodie"),
    hoodie_cyan: layer("z3_outfit_hoodie_cyan"),
    hoodie_amber: layer("z3_outfit_hoodie_amber"),
    scarf: layer("z3_outfit_scarf"),
    scarf_blue: layer("z3_outfit_scarf_blue"),
    scarf_red: layer("z3_outfit_scarf_red"),
    bowtie: layer("z3_outfit_bowtie"),
    bowtie_blue: layer("z3_outfit_bowtie_blue"),
    bowtie_purple: layer("z3_outfit_bowtie_purple"),
    tee_navy: layer("z3_outfit_tee_navy"),
    tee_rose: layer("z3_outfit_tee_rose"),
    tee_amber: layer("z3_outfit_tee_amber"),
    tee_teal: layer("z3_outfit_tee_teal"),
  } satisfies Readonly<Record<AvatarOutfit, string>>,
  hats: {
    cap: layer("z6_hat_cap"),
    cap_black: layer("z6_hat_cap_black"),
    crown: layer("z6_hat_crown"),
    ribbon: layer("z6_hat_ribbon"),
    ribbon_blue: layer("z6_hat_ribbon_blue"),
    beret: layer("z6_hat_beret"),
    beret_camel: layer("z6_hat_beret_camel"),
    beret_navy: layer("z6_hat_beret_navy"),
    beret_black: layer("z6_hat_beret_black"),
    beanie: layer("z6_hat_beanie"),
    beanie_red: layer("z6_hat_beanie_red"),
    beanie_mint: layer("z6_hat_beanie_mint"),
    beanie_cream: layer("z6_hat_beanie_cream"),
    hardhat: layer("z6_hat_hardhat"),
    hardhat_orange: layer("z6_hat_hardhat_orange"),
    hardhat_white: layer("z6_hat_hardhat_white"),
    goggles: layer("z6_hat_goggles"),
    goggles_cyan: layer("z6_hat_goggles_cyan"),
    goggles_amber: layer("z6_hat_goggles_amber"),
  } satisfies Readonly<Record<Exclude<AvatarHat, "none">, string>>,
  eyewear: {
    square: layer("z6_eye_square"),
    round: layer("z6_eye_round"),
    monocle: layer("z6_eye_monocle"),
    shades: layer("z6_eye_shades"),
    goggles: layer("z6_eye_goggles"),
    goggles_cyan: layer("z6_eye_goggles_cyan"),
    goggles_amber: layer("z6_eye_goggles_amber"),
  } satisfies Readonly<Record<Exclude<AvatarEyewear, "none">, string>>,
} as const;
