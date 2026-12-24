import type {
  AdapterContext,
  AdapterOutcome,
  ParseMode,
  TelegramConfig,
  TelegramMessage
} from "../core/types.js";
import { isPlainRecord, postJson, providerFailure, runTarget } from "./http.js";

const TELEGRAM_INVALID_BODY_MESSAGE = "Telegram 返回内容无法解析";
const TELEGRAM_BUSINESS_ERROR_MESSAGE = "Telegram 返回业务错误";
const TELEGRAM_API_ORIGIN = "https://api.telegram.org";

/** Characters that must be backslash-escaped in Telegram MarkdownV2 text. */
const MARKDOWN_V2_SPECIAL = /[_*[\]()~`>#+\-=|{}.!\\]/g;

/**
 * Escape dynamic text for Telegram "HTML" parse mode. Only the three
 * characters that can open markup are replaced; quotes are safe in text.
 */
export function escapeHtml(text: string): string {
  return text
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;");
}

/**
 * Escape dynamic text for Telegram "MarkdownV2" parse mode: every reserved
 * character (including backslash itself) is prefixed with a backslash.
 */
export function escapeMarkdownV2(text: string): string {
  return text.replace(MARKDOWN_V2_SPECIAL, (char) => `\\${char}`);
}

export interface TelegramInlineKeyboardButton {
  text: string;
  url: string;
}

export interface TelegramReplyMarkup {
  inline_keyboard: TelegramInlineKeyboardButton[][];
}

export interface TelegramPayload {
  chat_id: string;
  text: string;
  parse_mode?: ParseMode;
  reply_markup?: TelegramReplyMarkup;
}

/**
 * Build a Telegram sendMessage payload.
 *
 * The title is always treated as plain text: it is escaped for the selected
 * mode and is never wrapped in markup. The body is submitted verbatim so a
 * caller-supplied HTML/MarkdownV2 template keeps working. With no parse mode
 * the request is plain text and carries no `parse_mode` field at all.
 */
export function buildTelegramPayload(chatId: string | number, message: TelegramMessage): TelegramPayload {
  const mode = message.parseMode;
  let text: string;
  if (mode === "HTML") {
    text = `${escapeHtml(message.title)}\n${message.body}`;
  } else if (mode === "MarkdownV2") {
    text = `${escapeMarkdownV2(message.title)}\n${message.body}`;
  } else {
    text = `${message.title}\n${message.body}`;
  }

  return {
    // Always a JSON string, so negative chat ids keep their sign and large ids
    // never lose precision.
    chat_id: String(chatId),
    text,
    ...(mode === "HTML" || mode === "MarkdownV2" ? { parse_mode: mode } : {}),
    ...(message.url !== undefined
      ? {
          reply_markup: {
            inline_keyboard: [[{ text: "Open", url: message.url }]]
          }
        }
      : {})
  };
}

function interpretTelegramResponse(json: unknown): AdapterOutcome {
  // Only an explicit boolean `ok: true` means Telegram accepted the message.
  // The provider description/error_code are intentionally never surfaced.
  if (isPlainRecord(json) && json.ok === true) {
    return { success: true };
  }
  return providerFailure(TELEGRAM_BUSINESS_ERROR_MESSAGE);
}

/**
 * Send one Telegram message. `message.parseMode` is already the effective mode
 * resolved by the core (input override, then config). Never throws.
 */
export async function sendTelegram(
  config: TelegramConfig,
  message: TelegramMessage,
  context: AdapterContext
): Promise<AdapterOutcome[]> {
  return [
    await runTarget(async () => {
      const payload = buildTelegramPayload(config.chatId, message);
      const endpoint = `${TELEGRAM_API_ORIGIN}/bot${config.botToken}/sendMessage`;
      const result = await postJson({
        fetchImpl: context.fetchImpl,
        url: endpoint,
        body: JSON.stringify(payload),
        timeout: context.timeout,
        read: "json",
        invalidBodyMessage: TELEGRAM_INVALID_BODY_MESSAGE
      });
      if (!result.ok) {
        return result.outcome;
      }
      return interpretTelegramResponse(result.json);
    })
  ];
}
