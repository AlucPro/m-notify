export const CHANNELS = ["bark", "telegram", "ntfy"] as const;
export const CHANNEL_SELECTORS = ["bark", "telegram", "ntfy", "all"] as const;
export const ENV_KEYS = [
  "BARK_SERVER",
  "BARK_KEYS",
  "TELEGRAM_BOT_TOKEN",
  "TELEGRAM_CHAT_ID",
  "TELEGRAM_PARSE_MODE",
  "NTFY_SERVERS"
] as const;
export const DEFAULT_TITLE = "m-notify";
export const DEFAULT_TIMEOUT = 10000;
/** Largest delay accepted by Node's setTimeout (2^31 - 1 ms, about 24.8 days). */
export const MAX_TIMEOUT = 2147483647;
export const FAILURE_CODES = ["CONFIG", "TIMEOUT", "NETWORK", "HTTP", "PROVIDER"] as const;
