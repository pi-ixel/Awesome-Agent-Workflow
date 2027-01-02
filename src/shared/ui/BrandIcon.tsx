/** 品牌图标：彩色的直接显示，单色的按文字颜色着色，深浅主题都看得清。 */
export interface BrandIconSource {
  readonly src: string;
  readonly mono?: boolean;
}

export function BrandIcon({ src, mono }: BrandIconSource) {
  if (mono) {
    const mask = `url(${src}) center / contain no-repeat`;
    return (
      <span
        data-model-icon={src}
        aria-hidden={true}
        className="ui-icon-16 shrink-0 bg-current"
        style={{ mask, WebkitMask: mask }}
      />
    );
  }
  return (
    <img
      src={src}
      alt=""
      className="ui-icon-16 shrink-0 object-contain"
      draggable={false}
    />
  );
}
