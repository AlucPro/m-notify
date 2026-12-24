import { CHANNEL_SELECTORS, MAX_TIMEOUT, NotifyError } from "../core/index.js";
import type { ChannelSelector, ParseMode, Priority, SendInput } from "../core/index.js";

/** Console-like sinks injected by tests and by main(). */
export interface CliIO {
  log(message: string): void;
  error(message: string): void;
}

/** Message options mapped from CLI flags. Values are validated by the shared core. */
export type SendMessageOptions = Omit<SendInput, "channel" | "message">;

export interface HelpCommand {
  kind: "help";
  exitCode: 0 | 2;
}

export interface VersionCommand {
  kind: "version";
}

export interface InitCommand {
  kind: "init";
  json: boolean;
  configPath?: string;
}

export interface DoctorCommand {
  kind: "doctor";
  json: boolean;
  configPath?: string;
  selector?: ChannelSelector;
}

export interface SendCommand {
  kind: "send";
  json: boolean;
  dryRun: boolean;
  configPath?: string;
  timeout?: number;
  channel: ChannelSelector;
  /** Raw message token; "-" means read UTF-8 from stdin. */
  messageArg: string;
  options: SendMessageOptions;
}

export type ParsedCommand =
  | HelpCommand
  | VersionCommand
  | InitCommand
  | DoctorCommand
  | SendCommand;

const VALUE_OPTIONS: ReadonlySet<string> = new Set([
  "--title",
  "--url",
  "--group",
  "--parse-mode",
  "--priority",
  "--tags",
  "--click",
  "--delay",
  "--config",
  "--timeout",
]);

const EXTRA_SEND_ARG_HINT = "未知参数（选项必须写在正文之后；正文含空格时请加引号）";

function invalid(message: string): NotifyError {
  return new NotifyError("INVALID_INPUT", message);
}

function isChannelSelector(value: unknown): value is ChannelSelector {
  return typeof value === "string" && (CHANNEL_SELECTORS as readonly string[]).includes(value);
}

function invalidChannel(): NotifyError {
  // Do not echo the raw token: it may actually be a message or a secret.
  return invalid("不支持的渠道（可选值: bark、telegram、ntfy、all）");
}

function missingValue(option: string): NotifyError {
  return invalid(`缺少参数值: ${option}`);
}

function unknownArgument(token: string, positionalMessage = "未知参数"): NotifyError {
  if (token.startsWith("-")) {
    // Echo only an option-like name; never a value supplied via --name=value.
    const eq = token.indexOf("=");
    const name = eq === -1 ? token : token.slice(0, eq);
    if (/^--?[A-Za-z][A-Za-z0-9-]*$/.test(name)) {
      return invalid(`未知参数: ${name}`);
    }
  }
  return invalid(positionalMessage);
}

function parseTimeout(value: string): number {
  if (!/^[1-9]\d*$/.test(value)) {
    throw invalid(`timeout 必须是 1 到 ${MAX_TIMEOUT} 之间的整数（毫秒）`);
  }
  const timeout = Number(value);
  if (!Number.isSafeInteger(timeout) || timeout <= 0 || timeout > MAX_TIMEOUT) {
    throw invalid(`timeout 必须是 1 到 ${MAX_TIMEOUT} 之间的整数（毫秒）`);
  }
  return timeout;
}

function parseInit(tokens: readonly string[]): InitCommand {
  let json = false;
  let configPath: string | undefined;
  for (let index = 0; index < tokens.length; index += 1) {
    const token = tokens[index]!;
    if (token === "--json") {
      json = true;
      continue;
    }
    if (token === "--config") {
      const value: string | undefined = tokens[index + 1];
      if (value === undefined || value.startsWith("--")) {
        throw missingValue("--config");
      }
      configPath = value;
      index += 1;
      continue;
    }
    throw unknownArgument(token);
  }
  return {
    kind: "init",
    json,
    ...(configPath !== undefined ? { configPath } : {}),
  };
}

function parseDoctor(tokens: readonly string[]): DoctorCommand {
  let json = false;
  let configPath: string | undefined;
  let selector: ChannelSelector | undefined;
  let sawChannel = false;
  for (let index = 0; index < tokens.length; index += 1) {
    const token = tokens[index]!;
    if (token === "--json") {
      json = true;
      continue;
    }
    if (token === "--config") {
      const value: string | undefined = tokens[index + 1];
      if (value === undefined || value.startsWith("--")) {
        throw missingValue("--config");
      }
      configPath = value;
      index += 1;
      continue;
    }
    if (token.startsWith("-")) {
      throw unknownArgument(token);
    }
    if (sawChannel) {
      throw invalid("未知参数（doctor 只接受一个可选的渠道）");
    }
    if (!isChannelSelector(token)) {
      throw invalidChannel();
    }
    selector = token;
    sawChannel = true;
  }
  return {
    kind: "doctor",
    json,
    ...(configPath !== undefined ? { configPath } : {}),
    ...(selector !== undefined ? { selector } : {}),
  };
}

function parseSend(tokens: readonly string[]): SendCommand {
  const channelToken = tokens[0];
  if (!isChannelSelector(channelToken)) {
    throw invalidChannel();
  }
  const messageArg = tokens[1];
  if (messageArg === undefined) {
    throw invalid("缺少正文");
  }

  const options: SendMessageOptions = {};
  let json = false;
  let dryRun = false;
  let configPath: string | undefined;
  let timeout: number | undefined;

  const rest = tokens.slice(2);
  for (let index = 0; index < rest.length; index += 1) {
    const token = rest[index]!;
    if (token === "--markdown") {
      options.markdown = true;
      continue;
    }
    if (token === "--dry-run") {
      dryRun = true;
      continue;
    }
    if (token === "--json") {
      json = true;
      continue;
    }
    if (!VALUE_OPTIONS.has(token)) {
      throw unknownArgument(token, EXTRA_SEND_ARG_HINT);
    }
    const value: string | undefined = rest[index + 1];
    if (value === undefined || value.startsWith("--")) {
      throw missingValue(token);
    }
    index += 1;

    switch (token) {
      case "--title":
        options.title = value;
        break;
      case "--url":
        options.url = value;
        break;
      case "--group":
        options.group = value;
        break;
      case "--parse-mode":
        // Raw value; the shared validator rejects anything except HTML/MarkdownV2.
        options.parseMode = value as ParseMode;
        break;
      case "--priority":
        // Raw value; the shared validator accepts names, digits and max.
        options.priority = value as Priority;
        break;
      case "--tags":
        options.tags = value
          .split(",")
          .map((tag) => tag.trim())
          .filter((tag) => tag !== "");
        break;
      case "--click":
        options.click = value;
        break;
      case "--delay":
        options.delay = value;
        break;
      case "--config":
        configPath = value;
        break;
      case "--timeout":
        timeout = parseTimeout(value);
        break;
    }
  }

  return {
    kind: "send",
    json,
    dryRun,
    ...(configPath !== undefined ? { configPath } : {}),
    ...(timeout !== undefined ? { timeout } : {}),
    channel: channelToken,
    messageArg,
    options,
  };
}

/**
 * Parse CLI arguments. Only options after `<channel> <message>` are accepted;
 * business values (parse mode, priority, URL, ...) are left to the shared core.
 */
export function parseArgs(args: readonly string[]): ParsedCommand {
  const tokens = Array.isArray(args) ? args.map((arg) => String(arg)) : [];
  if (tokens.length === 0) {
    return { kind: "help", exitCode: 2 };
  }
  const first = tokens[0]!;
  if (first === "help" || first === "-h" || first === "--help") {
    return { kind: "help", exitCode: 0 };
  }
  if (first === "version" || first === "-v" || first === "--version") {
    return { kind: "version" };
  }
  if (first === "init") {
    return parseInit(tokens.slice(1));
  }
  if (first === "doctor") {
    return parseDoctor(tokens.slice(1));
  }
  return parseSend(tokens);
}
