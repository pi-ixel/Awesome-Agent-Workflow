import { Channel } from "@tauri-apps/api/core";
import { invoke } from "./invoke.ts";
import type {
  VoiceEvent,
  VoiceHost,
} from "../../../contracts/voiceInput/types.ts";
export const voice: VoiceHost = {
  devices: () => invoke("voice_devices"),
  control: (op, task) => invoke("voice_control", { op, task }),
  start: (options, receive) => {
    const events = new Channel<VoiceEvent>();
    events.onmessage = receive;
    return invoke("voice_start", { options, events });
  },
};
