import type {} from "cordis";
import type { VoiceHost } from "../../contracts/voiceInput/types.ts";
declare module "cordis" {
  interface Context {
    voiceInput: VoiceHost;
  }
}
