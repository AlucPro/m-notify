import { DEFAULT_TITLE } from "./constants.js";
import { NotifyError } from "./errors.js";
import { isChannelSelector, isRecord } from "./format.js";
import type { Channel, ChannelSelector, ParseMode } from "./types.js";

export interface NormalizedInput {
  channel: ChannelSelector;
  message: string;
  title: string;
  url?: string;
  group?: string;
  parseMode?: ParseMode;
  priority?: number;
  tags?: string[];
  click?: string;
  delay?: string;
  markdown?: boolean;
}

const BASE_KEYS = ["channel", "message"] as const;

const OPTIONS_BY_CHANNEL: Record<Channel, readonly string[]> = {
  bark: ["title", "url", "group"],
  telegram: ["title", "url", "parseMode"],
  ntfy: ["title", "priority", "tags", "click", "delay", "markdown"]
};

const ALL_OPTION_KEYS = ["title", "url", "group", "parseMode", "priority", "tags", "click", "delay", "markdown"] as const;

function invalid(message: string): NotifyError {
  return new NotifyError("INVALID_INPUT", message);
}

function normalizeTitle(value: unknown): string {
  if (value === undefined) {
    return DEFAULT_TITLE;
  }
  if (typeof value !== "string" || value.trim() === "") {
    throw invalid("title 不能为空");
  }
  return value.trim();
}

function normalizeMessageUrl(value: unknown, field: "url" | "click"): string {
  if (typeof value !== "string" || value.trim() === "") {
    throw invalid(`${field} 必须是 HTTP(S) 链接`);
  }
  const raw = value.trim();
  let parsed: URL;
  try {
    parsed = new URL(raw);
  } catch {
    throw invalid(`${field} 必须是 HTTP(S) 链接`);
  }
  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
    throw invalid(`${field} 必须是 HTTP(S) 链接`);
  }
  return raw;
}

function normalizeGroup(value: unknown): string {
  if (typeof value !== "string" || value.trim() === "") {
    throw invalid("group 不能为空");
  }
  return value.trim();
}

function normalizeParseMode(value: unknown): ParseMode {
  if (typeof value !== "string") {
    throw invalid("parseMode 必须是 HTML 或 MarkdownV2");
  }
  const trimmed = value.trim();
  if (trimmed !== "HTML" && trimmed !== "MarkdownV2") {
    throw invalid("parseMode 必须是 HTML 或 MarkdownV2");
  }
  return trimmed;
}

const PRIORITY_NAMES: Record<string, number> = {
  min: 1,
  low: 2,
  default: 3,
  high: 4,
  urgent: 5,
  max: 5
};

function normalizePriority(value: unknown): number {
  if (typeof value === "number") {
    if (Number.isInteger(value) && value >= 1 && value <= 5) {
      return value;
    }
  } else if (typeof value === "string") {
    const normalized = value.trim().toLowerCase();
    if (Object.prototype.hasOwnProperty.call(PRIORITY_NAMES, normalized)) {
      return PRIORITY_NAMES[normalized]!;
    }
    if (/^[1-5]$/.test(normalized)) {
      return Number(normalized);
    }
  }
  throw invalid("priority 必须是 min、low、default、high、urgent、max 或 1-5");
}

function normalizeTags(value: unknown): string[] {
  if (!Array.isArray(value) || value.some((item) => typeof item !== "string")) {
    throw invalid("tags 必须是字符串数组");
  }
  const tags = value.map((item) => (item as string).trim()).filter((item) => item !== "");
  if (tags.length === 0) {
    throw invalid("tags 至少需要一个有效标签");
  }
  return tags;
}

function normalizeDelay(value: unknown): string {
  if (typeof value !== "string") {
    throw invalid("delay 必须为正整数加 s、m 或 h（例如 30m、1h）");
  }
  const trimmed = value.trim();
  if (!/^[1-9]\d*[smh]$/.test(trimmed)) {
    throw invalid("delay 必须为正整数加 s、m 或 h（例如 30m、1h）");
  }
  return trimmed;
}

function normalizeMarkdown(value: unknown): true | undefined {
  if (typeof value !== "boolean") {
    throw invalid("markdown 必须是布尔值");
  }
  return value ? true : undefined;
}

/**
 * Validate and normalize a send input. Shared by the SDK and the CLI.
 * The CLI is responsible for mapping hyphenated flags to these fields and
 * splitting --tags into an array before calling this function.
 */
export function validateSendInput(input: unknown): NormalizedInput {
  if (!isRecord(input)) {
    throw invalid("发送参数必须是对象");
  }
  const channel = input.channel;
  if (channel === undefined || channel === null || channel === "") {
    throw invalid("缺少渠道");
  }
  if (!isChannelSelector(channel)) {
    throw invalid(`不支持的渠道: ${String(channel)}`);
  }

  const allowedOptions = channel === "all" ? ALL_OPTION_KEYS : OPTIONS_BY_CHANNEL[channel];
  const allowed = new Set<string>([...BASE_KEYS, ...allowedOptions]);
  for (const [key, value] of Object.entries(input)) {
    if (value === undefined) {
      continue;
    }
    if (allowed.has(key)) {
      continue;
    }
    if ((ALL_OPTION_KEYS as readonly string[]).includes(key)) {
      throw invalid(`参数 ${key} 不适用于渠道 ${channel}`);
    }
    throw invalid(`不支持的参数: ${key}`);
  }

  let message: string;
  if (typeof input.message !== "string") {
    throw invalid("缺少正文");
  }
  message = input.message;
  if (message.trim() === "") {
    throw invalid("正文不能为空");
  }

  const normalized: NormalizedInput = {
    channel,
    message,
    title: normalizeTitle(input.title)
  };

  if (input.url !== undefined) {
    normalized.url = normalizeMessageUrl(input.url, "url");
  }
  if (input.group !== undefined) {
    normalized.group = normalizeGroup(input.group);
  }
  if (input.parseMode !== undefined) {
    normalized.parseMode = normalizeParseMode(input.parseMode);
  }
  if (input.priority !== undefined) {
    normalized.priority = normalizePriority(input.priority);
  }
  if (input.tags !== undefined) {
    normalized.tags = normalizeTags(input.tags);
  }
  if (input.click !== undefined) {
    normalized.click = normalizeMessageUrl(input.click, "click");
  }
  if (input.delay !== undefined) {
    normalized.delay = normalizeDelay(input.delay);
  }
  if (input.markdown !== undefined) {
    const markdown = normalizeMarkdown(input.markdown);
    if (markdown) {
      normalized.markdown = markdown;
    }
  }

  return normalized;
}

export function buildBarkMessage(input: NormalizedInput) {
  return {
    title: input.title,
    body: input.message,
    ...(input.url !== undefined ? { url: input.url } : {}),
    ...(input.group !== undefined ? { group: input.group } : {})
  };
}

export function buildTelegramMessage(input: NormalizedInput, configParseMode?: ParseMode) {
  const parseMode = input.parseMode ?? configParseMode;
  return {
    title: input.title,
    body: input.message,
    ...(input.url !== undefined ? { url: input.url } : {}),
    ...(parseMode !== undefined ? { parseMode } : {})
  };
}

export function buildNtfyMessage(input: NormalizedInput) {
  return {
    title: input.title,
    body: input.message,
    ...(input.priority !== undefined ? { priority: input.priority } : {}),
    ...(input.tags !== undefined ? { tags: input.tags } : {}),
    ...(input.click !== undefined ? { click: input.click } : {}),
    ...(input.delay !== undefined ? { delay: input.delay } : {}),
    ...(input.markdown ? { markdown: true } : {})
  };
}

