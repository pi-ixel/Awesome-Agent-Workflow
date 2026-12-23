import { Channel } from "@tauri-apps/api/core";
import { invoke } from "./invoke.ts";
import type {
  VoiceEvent,
  VoiceHost,
} from "../../../contracts/voiceInput/types.ts";
import { createLogger } from "../../../shared/logging/logger.ts";
const logger = createLogger("voice");
export const voice: VoiceHost = {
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
