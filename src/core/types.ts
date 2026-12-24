export type Channel = "bark" | "telegram" | "ntfy";
export type ChannelSelector = Channel | "all";
export type ParseMode = "HTML" | "MarkdownV2";
export type PriorityName = "min" | "low" | "default" | "high" | "urgent" | "max";
export type Priority = PriorityName | 1 | 2 | 3 | 4 | 5;

export type FailureCode = "CONFIG" | "TIMEOUT" | "NETWORK" | "HTTP" | "PROVIDER";
export type DeliveryFailureCode = Exclude<FailureCode, "CONFIG">;
export type NotifyErrorCode = "CONFIG" | "INVALID_INPUT" | "IO" | "INTERNAL";

export interface BarkConfig {
  serverUrl: string;
  keys: string[];
}

export interface TelegramConfig {
  botToken: string;
  chatId: string;
  parseMode?: ParseMode;
}

export interface NtfyServer {
  baseUrl: string;
  topic: string;
  token?: string;
}

export interface NtfyConfig {
  servers: NtfyServer[];
}

/** Minimal response shape accepted from an injected fetch implementation. */
export interface FetchResponseLike {
  ok: boolean;
  status: number;
  json?: () => Promise<unknown>;
  body?: { cancel?: () => Promise<void> } | null;
}

export interface FetchInitLike {
  method: "POST";
  headers: Record<string, string>;
  body: string;
  /** AbortSignal used to cancel the request on timeout. Typed loosely so the public d.ts needs no DOM/Node lib. */
  signal?: any;
}

export type FetchLike = (url: string, init: FetchInitLike) => Promise<FetchResponseLike>;

export interface NotifierConfig {
  bark?: BarkConfig;
  telegram?: TelegramConfig;
  ntfy?: NtfyConfig;
  /** Per-target timeout in milliseconds. Defaults to 10000. */
  timeout?: number;
  /** Optional fetch override, mainly for tests or custom transports. */
  fetch?: FetchLike;
}

export interface SendInput {
  channel: ChannelSelector;
  message: string;
  title?: string;
  url?: string;
  group?: string;
  parseMode?: ParseMode;
  priority?: Priority;
  tags?: string[];
  click?: string;
  delay?: string;
  markdown?: boolean;
}

export interface TargetResult {
  target: string;
  success: boolean;
  code?: FailureCode;
  message?: string;
}

export interface Failure {
  target: string;
  code: FailureCode;
  message: string;
}

export interface Report {
  channel: ChannelSelector;
  totalCount: number;
  successCount: number;
  failures: Failure[];
  results: TargetResult[];
}

export interface Notifier {
  send(input: SendInput): Promise<Report>;
}

/** Validated message payloads handed to channel adapters. */
export interface BarkMessage {
  title: string;
  body: string;
  url?: string;
  group?: string;
}

export interface TelegramMessage {
  title: string;
  body: string;
  url?: string;
  parseMode?: ParseMode;
}

export interface NtfyMessage {
  title: string;
  body: string;
  priority?: number;
  tags?: string[];
  click?: string;
  delay?: string;
  markdown?: boolean;
}

export type AdapterOutcome =
  | { success: true }
  | { success: false; code: DeliveryFailureCode; message: string };

export interface AdapterContext {
  timeout: number;
  fetchImpl: FetchLike;
}

export type ChannelAdapter<C, M> = (
  config: C,
  message: M,
  context: AdapterContext
) => Promise<AdapterOutcome[]>;

export interface Adapters {
  bark: ChannelAdapter<BarkConfig, BarkMessage>;
  telegram: ChannelAdapter<TelegramConfig, TelegramMessage>;
  ntfy: ChannelAdapter<NtfyConfig, NtfyMessage>;
}

/** Internal representations shared by the SDK and CLI. */
export interface ChannelDraft {
  declared: boolean;
  value?: unknown;
  parseError?: string;
}

export interface ConfigDrafts {
  bark: ChannelDraft;
  telegram: ChannelDraft;
  ntfy: ChannelDraft;
  timeout?: unknown;
}

export type EnvKey =
  | "BARK_SERVER"
  | "BARK_KEYS"
  | "TELEGRAM_BOT_TOKEN"
  | "TELEGRAM_CHAT_ID"
  | "TELEGRAM_PARSE_MODE"
  | "NTFY_SERVERS";

export type EnvValues = Partial<Record<EnvKey, string>>;

export interface DoctorChannel {
  channel: Channel;
  ok: boolean;
  targetCount: number;
  targets: string[];
  error?: { code: "CONFIG"; message: string };
}

export interface DoctorResult {
  mode: "doctor";
  channels: DoctorChannel[];
  targets: string[];
  ok: boolean;
}

export interface DryRunResult {
  mode: "dry-run";
  channel: ChannelSelector;
  targets: string[];
}

export interface NotifierEngine {
  send(input: SendInput): Promise<Report>;
  dryRun(input: SendInput): DryRunResult;
  doctor(selector?: ChannelSelector): DoctorResult;
}
