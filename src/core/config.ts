import { NotifyError } from "./errors.js";
import { isRecord } from "./format.js";
import type {
  BarkConfig,
  ChannelDraft,
  ConfigDrafts,
  EnvValues,
  NtfyConfig,
  NtfyServer,
  NotifierConfig,
  ParseMode,
  TelegramConfig
} from "./types.js";

export type ConfigValidation<C> =
  | { ok: true; config: C }
  | { ok: false; error: NotifyError };

function configError(message: string): NotifyError {
  return new NotifyError("CONFIG", message);
}

function hasOwn(record: object, key: string): boolean {
  return Object.prototype.hasOwnProperty.call(record, key);
}

function parseJsonEnv(values: EnvValues, key: "BARK_KEYS" | "NTFY_SERVERS"): { value?: unknown; error?: string } {
  const raw = values[key];
  if (raw === undefined || raw.trim() === "") {
    return {};
  }
  try {
    return { value: JSON.parse(raw) };
  } catch {
    return { error: `${key} 不是有效的 JSON` };
  }
}

/** Build per-channel drafts from merged CLI environment values (file + process env). */
export function draftsFromEnvValues(values: EnvValues): ConfigDrafts {
  const barkDeclared = hasOwn(values, "BARK_SERVER") || hasOwn(values, "BARK_KEYS");
  let bark: ChannelDraft = { declared: false };
  if (barkDeclared) {
    const parsedKeys = parseJsonEnv(values, "BARK_KEYS");
    bark = {
      declared: true,
      value: { serverUrl: values.BARK_SERVER, keys: parsedKeys.value },
      ...(parsedKeys.error ? { parseError: parsedKeys.error } : {})
    };
  }

  const telegramDeclared =
    hasOwn(values, "TELEGRAM_BOT_TOKEN") ||
    hasOwn(values, "TELEGRAM_CHAT_ID") ||
    hasOwn(values, "TELEGRAM_PARSE_MODE");
  let telegram: ChannelDraft = { declared: false };
  if (telegramDeclared) {
    telegram = {
      declared: true,
      value: {
        botToken: values.TELEGRAM_BOT_TOKEN,
        chatId: values.TELEGRAM_CHAT_ID,
        parseMode: values.TELEGRAM_PARSE_MODE
      }
    };
  }

  const ntfyDeclared = hasOwn(values, "NTFY_SERVERS");
  let ntfy: ChannelDraft = { declared: false };
  if (ntfyDeclared) {
    const parsedServers = parseJsonEnv(values, "NTFY_SERVERS");
    ntfy = {
      declared: true,
      value: { servers: parsedServers.value },
      ...(parsedServers.error ? { parseError: parsedServers.error } : {})
    };
  }

  return { bark, telegram, ntfy };
}

/** Build per-channel drafts from SDK config. */
export function draftsFromSdk(config: NotifierConfig): ConfigDrafts {
  if (!isRecord(config)) {
    throw new NotifyError("INVALID_INPUT", "配置必须是对象");
  }
  return {
    bark: { declared: config.bark !== undefined && config.bark !== null, value: config.bark },
    telegram: {
      declared: config.telegram !== undefined && config.telegram !== null,
      value: config.telegram
    },
    ntfy: { declared: config.ntfy !== undefined && config.ntfy !== null, value: config.ntfy },
    timeout: config.timeout
  };
}

type UrlResult = { ok: true; url: string } | { ok: false; message: string };

/** Validate a server base URL: HTTP(S), no credentials, query or fragment. */
export function parseBaseUrl(value: unknown, label: string): UrlResult {
  if (value === undefined || value === null || (typeof value === "string" && value.trim() === "")) {
    return { ok: false, message: `缺少 ${label}` };
  }
  if (typeof value !== "string") {
    return { ok: false, message: `${label} 必须是 HTTP(S) 地址` };
  }
  const raw = value.trim();
  if (/[?#]/.test(raw)) {
    return { ok: false, message: `${label} 不能包含查询参数或片段` };
  }
  let parsed: URL;
  try {
    parsed = new URL(raw);
  } catch {
    return { ok: false, message: `${label} 必须是 HTTP(S) 地址` };
  }
  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
    return { ok: false, message: `${label} 必须是 HTTP(S) 地址` };
  }
  if (parsed.username !== "" || parsed.password !== "") {
    return { ok: false, message: `${label} 不能包含用户名或密码` };
  }
  if (parsed.search !== "" || parsed.hash !== "") {
    return { ok: false, message: `${label} 不能包含查询参数或片段` };
  }
  const normalized = parsed.toString().replace(/\/+$/, "");
  return { ok: true, url: normalized };
}

export function validateBarkDraft(draft: ChannelDraft): ConfigValidation<BarkConfig> {
  if (!draft.declared) {
    return { ok: false, error: configError("未配置 Bark 渠道（缺少 BARK_SERVER、BARK_KEYS）") };
  }
  if (draft.parseError) {
    return { ok: false, error: configError(draft.parseError) };
  }
  const value = isRecord(draft.value) ? draft.value : {};
  const server = parseBaseUrl(value.serverUrl, "BARK_SERVER");
  if (!server.ok) {
    return { ok: false, error: configError(server.message) };
  }

  const rawKeys = value.keys;
  if (rawKeys === undefined || rawKeys === null || (typeof rawKeys === "string" && rawKeys.trim() === "")) {
    return { ok: false, error: configError("缺少 BARK_KEYS") };
  }
  if (!Array.isArray(rawKeys)) {
    return { ok: false, error: configError("BARK_KEYS 必须是字符串数组") };
  }
  if (rawKeys.length === 0) {
    return { ok: false, error: configError("BARK_KEYS 至少包含一个设备 key") };
  }
  const keys: string[] = [];
  for (let index = 0; index < rawKeys.length; index += 1) {
    const item = rawKeys[index];
    if (typeof item !== "string" || item.trim() === "") {
      return { ok: false, error: configError(`BARK_KEYS[${index}] 必须是非空字符串`) };
    }
    keys.push(item.trim());
  }

  return { ok: true, config: { serverUrl: server.url, keys } };
}

function normalizeChatId(value: unknown): { ok: true; chatId: string } | { ok: false; message: string } {
  if (value === undefined || value === null || (typeof value === "string" && value.trim() === "")) {
    return { ok: false, message: "缺少 TELEGRAM_CHAT_ID" };
  }
  let chatId: string;
  if (typeof value === "number") {
    if (!Number.isFinite(value)) {
      return { ok: false, message: "TELEGRAM_CHAT_ID 必须是有效字符串" };
    }
    chatId = String(value);
  } else if (typeof value === "string") {
    chatId = value.trim();
  } else {
    return { ok: false, message: "TELEGRAM_CHAT_ID 必须是有效字符串" };
  }
  if (/\s/.test(chatId)) {
    return { ok: false, message: "TELEGRAM_CHAT_ID 不能包含空白" };
  }
  return { ok: true, chatId };
}

export function validateTelegramDraft(draft: ChannelDraft): ConfigValidation<TelegramConfig> {
  if (!draft.declared) {
    return {
      ok: false,
      error: configError("未配置 Telegram 渠道（缺少 TELEGRAM_BOT_TOKEN、TELEGRAM_CHAT_ID）")
    };
  }
  if (draft.parseError) {
    return { ok: false, error: configError(draft.parseError) };
  }
  const value = isRecord(draft.value) ? draft.value : {};

  let botToken: string;
  if (value.botToken === undefined || value.botToken === null || (typeof value.botToken === "string" && value.botToken.trim() === "")) {
    return { ok: false, error: configError("缺少 TELEGRAM_BOT_TOKEN") };
  }
  if (typeof value.botToken !== "string") {
    return { ok: false, error: configError("TELEGRAM_BOT_TOKEN 必须是非空字符串") };
  }
  botToken = value.botToken.trim();

  const chat = normalizeChatId(value.chatId);
  if (!chat.ok) {
    return { ok: false, error: configError(chat.message) };
  }

  let parseMode: ParseMode | undefined;
  if (value.parseMode === undefined || value.parseMode === null) {
    parseMode = undefined;
  } else if (typeof value.parseMode === "string") {
    const trimmed = value.parseMode.trim();
    if (trimmed === "") {
      parseMode = undefined;
    } else if (trimmed === "HTML" || trimmed === "MarkdownV2") {
      parseMode = trimmed;
    } else {
      return { ok: false, error: configError("TELEGRAM_PARSE_MODE 必须是 HTML 或 MarkdownV2") };
    }
  } else {
    return { ok: false, error: configError("TELEGRAM_PARSE_MODE 必须是 HTML 或 MarkdownV2") };
  }

  return {
    ok: true,
    config: { botToken, chatId: chat.chatId, ...(parseMode ? { parseMode } : {}) }
  };
}

export function validateNtfyDraft(draft: ChannelDraft): ConfigValidation<NtfyConfig> {
  if (!draft.declared) {
    return { ok: false, error: configError("未配置 ntfy 渠道（缺少 NTFY_SERVERS）") };
  }
  if (draft.parseError) {
    return { ok: false, error: configError(draft.parseError) };
  }
  const value = isRecord(draft.value) ? draft.value : {};
  const rawServers = value.servers;
  if (rawServers === undefined || rawServers === null || (typeof rawServers === "string" && rawServers.trim() === "")) {
    return { ok: false, error: configError("缺少 NTFY_SERVERS") };
  }
  if (!Array.isArray(rawServers)) {
    return { ok: false, error: configError("NTFY_SERVERS 必须是数组") };
  }
  if (rawServers.length === 0) {
    return { ok: false, error: configError("NTFY_SERVERS 至少包含一台服务器") };
  }

  const servers: NtfyServer[] = [];
  for (let index = 0; index < rawServers.length; index += 1) {
    const item = rawServers[index];
    const prefix = `NTFY_SERVERS[${index}]`;
    if (!isRecord(item)) {
      return { ok: false, error: configError(`${prefix} 必须是对象`) };
    }
    const base = parseBaseUrl(item.baseUrl, `${prefix}.baseUrl`);
    if (!base.ok) {
      return { ok: false, error: configError(base.message) };
    }
    if (item.topic === undefined || item.topic === null || (typeof item.topic === "string" && item.topic.trim() === "")) {
      return { ok: false, error: configError(`缺少 ${prefix}.topic`) };
    }
    if (typeof item.topic !== "string") {
      return { ok: false, error: configError(`${prefix}.topic 必须是非空字符串`) };
    }
    const topic = item.topic.trim();
    if (/\s/.test(topic)) {
      return { ok: false, error: configError(`${prefix}.topic 不能包含空白`) };
    }
    if (topic.includes("/")) {
      return { ok: false, error: configError(`${prefix}.topic 不能包含斜杠`) };
    }

    let token: string | undefined;
    if (item.token === undefined || item.token === null) {
      token = undefined;
    } else if (typeof item.token !== "string") {
      return { ok: false, error: configError(`${prefix}.token 必须是字符串`) };
    } else {
      const trimmed = item.token.trim();
      token = trimmed === "" ? undefined : trimmed;
    }

    servers.push({
      baseUrl: base.url,
      topic,
      ...(token ? { token } : {})
    });
  }

  return { ok: true, config: { servers } };
}
