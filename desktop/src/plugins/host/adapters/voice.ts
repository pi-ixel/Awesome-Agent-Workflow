import { Channel } from "@tauri-apps/api/core";
import type { NativeInvoke } from "./invoke.ts";
import type {
  VoiceEvent,
  VoiceHost,
} from "../../../contracts/voiceInput/types.ts";
import type { Logger } from "../../../shared/logging/logger.ts";

export function createVoiceHost(
  invoke: NativeInvoke,
  logger: Logger,
): VoiceHost {
  return {
    resources: (action) => invoke("voice_resources", { action }),
    devices: () => invoke("voice_devices"),
    control: (op, task) => invoke("voice_control", { op, task }),
    start: (options, receive) => {
      const events = new Channel<VoiceEvent>();
      events.onmessage = (event) => {
        if (
          event.kind === "error" &&
          /^(crash|communication):worker_(read|exit)(:\d+)?$/.test(event.code)
        ) {
          logger.error("语音服务中断", { error: event.code });
        }
        receive(event);
      };
      return invoke("voice_start", { options, events });
    },
  };
}
