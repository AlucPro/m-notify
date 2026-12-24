import type { Adapters } from "../core/types.js";
import { sendBark } from "./bark.js";
import { sendNtfy } from "./ntfy.js";
import { sendTelegram } from "./telegram.js";

export { sendBark, buildBarkPayload, type BarkPayload } from "./bark.js";
export {
  sendTelegram,
  buildTelegramPayload,
  escapeHtml,
  escapeMarkdownV2,
  type TelegramInlineKeyboardButton,
  type TelegramPayload,
  type TelegramReplyMarkup
} from "./telegram.js";
export { sendNtfy, buildNtfyPayload, type NtfyPayload } from "./ntfy.js";
export {
  postJson,
  failure,
  providerFailure,
  runTarget,
  isPlainRecord,
  TIMEOUT_MESSAGE,
  NETWORK_MESSAGE,
  GENERIC_PROVIDER_MESSAGE,
  type FailureOutcome,
  type PostJsonOptions,
  type PostJsonResult
} from "./http.js";

/**
 * Real Bark / Telegram / ntfy adapters wired into the shared core engine.
 * Each target is sent once (no automatic retries); failures come back as
 * safe per-target outcomes rather than thrown errors.
 */
export const realAdapters: Adapters = {
  bark: sendBark,
  telegram: sendTelegram,
  ntfy: sendNtfy
};
