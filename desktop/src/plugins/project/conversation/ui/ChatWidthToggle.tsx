import { IconButton } from "../../../../shared/ui/IconButton.tsx";
import {
  WidthFullIcon,
  WidthStandardIcon,
  WidthWideIcon,
} from "../../../../shared/ui/icons.tsx";
import { useProjectPreferences } from "../../ui/preferencesView.tsx";
import { chatWidthOptions } from "./chatWidth.ts";

/** 会话区左上角的内容宽度：标准、宽、全宽依次切换，选的档位记着。 */
export function ChatWidthToggle() {
  const {
    preferences,
    values: { chatWidth },
  } = useProjectPreferences();
  const index = chatWidthOptions.findIndex(({ value }) => value === chatWidth);
  const current = chatWidthOptions[index]?.label ?? "标准";
  const next = chatWidthOptions[(index + 1) % chatWidthOptions.length];
  return (
    <IconButton
      iconSize="compact"
      type="button"
      data-glass-layer="floating"
      aria-label={`内容宽度：${current}`}
      data-hint={`内容宽度：${current}（点击切换为${next?.label ?? "标准"}）`}
      onClick={() => preferences?.setChatWidth(next?.value ?? "standard")}
      className="conversation-width-toggle absolute left-3 top-2 z-10 rounded-control border border-line bg-surface/80 text-ink-faint transition-colors hover:border-ink-faint hover:text-ink-soft"
    >
      {chatWidth === "wide" ? (
        <WidthWideIcon className="ui-icon-14" />
      ) : chatWidth === "full" ? (
        <WidthFullIcon className="ui-icon-14" />
      ) : (
        <WidthStandardIcon className="ui-icon-14" />
      )}
    </IconButton>
  );
}
