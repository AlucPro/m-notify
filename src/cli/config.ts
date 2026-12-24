import { chmodSync, mkdirSync, readFileSync, unlinkSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";

import { ENV_KEYS, NotifyError } from "../core/index.js";
import type { EnvKey, EnvValues } from "../core/index.js";

/** Process-like environment passed to runCli; only relevant keys are read. */
export type EnvSource = Record<string, string | undefined>;

export type ConfigPathOrigin = "flag" | "env" | "default";

export interface ConfigPathSelection {
  path: string;
  origin: ConfigPathOrigin;
  /** True for --config and non-empty M_NOTIFY_CONFIG. */
  explicit: boolean;
}

export interface ConfigSource {
  /** Absolute path of the loaded file; null when the default file was absent. */
  path: string | null;
  /** True when at least one of the six keys came from the injected env. */
  envOverrides: boolean;
}

export interface LoadedConfig {
  values: EnvValues;
  source: ConfigSource;
}

export interface ConfigLocationOptions {
  configPath?: string;
  env?: EnvSource;
  cwd?: string;
  /** Test seam; main() uses the injected env HOME and os.homedir(). */
  homedir?: string;
}

const ENV_KEY_SET: ReadonlySet<string> = new Set(ENV_KEYS);

/**
 * Comments-only template created by `m-notify init`. The six variables are
 * present as empty active lines so users can fill them in directly.
 */
export const INIT_CONFIG_TEMPLATE = [
  "# m-notify 配置文件",
  "# 由 `m-notify init` 创建。只保留要使用的渠道，并将等号后的值替换为你的配置。",
  "# 本文件包含访问凭据，请勿提交到版本控制；建议加入 .gitignore。",
  "#",
  "# 填写说明：",
  "#   - 每个变量占一行，形如 KEY=VALUE；不需要的渠道可保留空值或删除对应行。",
  "#   - 数组使用 JSON，在 .env 文件中用外层单引号包裹，例如：",
  "#       BARK_KEYS='[\"DEVICE_KEY_1\",\"DEVICE_KEY_2\"]'",
  '#       NTFY_SERVERS=\'[{"baseUrl":"https://ntfy.sh","topic":"REPLACE_WITH_PRIVATE_TOPIC"}]\'',
  "#   - 只有以下六个变量会被读取，其他变量会被忽略。",
  "",
  "# Bark：推送服务器地址（不含设备 key）与设备 key 的 JSON 数组",
  "BARK_SERVER=",
  "BARK_KEYS=",
  "",
  "# Telegram：Bot Token、目标 chat ID（保留负号）；解析模式可选 HTML 或 MarkdownV2，留空为纯文本",
  "TELEGRAM_BOT_TOKEN=",
  "TELEGRAM_CHAT_ID=",
  "TELEGRAM_PARSE_MODE=",
  "",
  "# ntfy：至少一台服务器；每项必填 baseUrl 和 topic，可选 token（按 Bearer 发送）",
  "NTFY_SERVERS=",
  "",
].join("\n");

function nonEmpty(value: unknown): value is string {
  return typeof value === "string" && value.trim() !== "";
}

function errnoCode(error: unknown): string | undefined {
  if (typeof error === "object" && error !== null && "code" in error) {
    const code = (error as { code?: unknown }).code;
    return typeof code === "string" ? code : undefined;
  }
  return undefined;
}

function resolveHomeDir(env: EnvSource, homedirOption?: string): string {
  if (nonEmpty(homedirOption)) {
    return homedirOption.trim();
  }
  const envHome = env.HOME;
  if (nonEmpty(envHome)) {
    return envHome.trim();
  }
  return os.homedir();
}

/**
 * Choose exactly one config source:
 * --config > non-empty M_NOTIFY_CONFIG > $XDG_CONFIG_HOME/m-notify/.env
 * (or ~/.config/m-notify/.env). Relative paths resolve against cwd.
 */
export function selectConfigPath(location: ConfigLocationOptions = {}): ConfigPathSelection {
  const cwd = path.resolve(location.cwd ?? process.cwd());
  const env = location.env ?? {};
  const flag = location.configPath;

  let candidate: string;
  let origin: ConfigPathOrigin;
  if (typeof flag === "string") {
    candidate = flag;
    origin = "flag";
  } else {
    const envConfig = env.M_NOTIFY_CONFIG;
    if (nonEmpty(envConfig)) {
      candidate = envConfig.trim();
      origin = "env";
    } else {
      const xdgValue = env.XDG_CONFIG_HOME;
      const base = nonEmpty(xdgValue)
        ? xdgValue.trim()
        : path.join(resolveHomeDir(env, location.homedir), ".config");
      candidate = path.join(base, "m-notify", ".env");
      origin = "default";
    }
  }

  return {
    path: path.resolve(cwd, candidate),
    origin,
    explicit: origin !== "default",
  };
}

/**
 * Parse a .env-style file. Blank lines and # comment lines are ignored;
 * key/value are trimmed, the first "=" separates them, matching outer single
 * or double quotes are stripped, only the six known keys are kept, and a
 * later duplicate overrides an earlier one.
 */
export function parseEnvContent(content: string): EnvValues {
  const values: EnvValues = {};
  const text = content.charCodeAt(0) === 0xfeff ? content.slice(1) : content;
  for (const rawLine of text.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (line === "" || line.startsWith("#")) {
      continue;
    }
    const separator = line.indexOf("=");
    if (separator === -1) {
      continue;
    }
    const key = line.slice(0, separator).trim();
    if (!ENV_KEY_SET.has(key)) {
      continue;
    }
    let value = line.slice(separator + 1).trim();
    if (value.length >= 2) {
      const first = value[0];
      const last = value[value.length - 1];
      if ((first === "'" && last === "'") || (first === '"' && last === '"')) {
        value = value.slice(1, -1);
      }
    }
    values[key as EnvKey] = value;
  }
  return values;
}

/**
 * Load the selected config file and apply per-key overrides from the injected
 * env (including empty strings, which clear the file value). Never reads
 * process.env or any cwd/install-dir .env file unless it is the selected path.
 */
export function loadConfig(location: ConfigLocationOptions = {}): LoadedConfig {
  const env = location.env ?? {};
  const selection = selectConfigPath(location);

  let content: string | undefined;
  try {
    content = readFileSync(selection.path, "utf8");
  } catch (error) {
    const code = errnoCode(error);
    if (code === "ENOENT") {
      if (selection.explicit) {
        throw new NotifyError("CONFIG", `配置文件不存在: ${selection.path}`);
      }
    } else {
      throw new NotifyError("IO", `无法读取配置文件: ${selection.path}`);
    }
  }

  const fileLoaded = content !== undefined;
  const values: EnvValues = content !== undefined ? parseEnvContent(content) : {};
  let envOverrides = false;
  for (const key of ENV_KEYS) {
    const raw: unknown = env[key];
    if (raw === undefined || raw === null) {
      continue;
    }
    values[key] = typeof raw === "string" ? raw : String(raw);
    envOverrides = true;
  }

  return {
    values,
    source: {
      path: fileLoaded ? selection.path : null,
      envOverrides,
    },
  };
}

/**
 * Create the config template with mode 0600, creating parent directories.
 * Refuses to overwrite an existing path and leaves its content untouched.
 */
export function initConfigFile(targetPath: string): { path: string } {
  const absolute = path.resolve(targetPath);
  const parent = path.dirname(absolute);
  try {
    mkdirSync(parent, { recursive: true });
  } catch {
    throw new NotifyError("IO", `无法创建配置目录: ${parent}`);
  }

  try {
    writeFileSync(absolute, INIT_CONFIG_TEMPLATE, {
      encoding: "utf8",
      mode: 0o600,
      flag: "wx",
    });
  } catch (error) {
    if (errnoCode(error) === "EEXIST") {
      throw new NotifyError("IO", `配置文件已存在，拒绝覆盖: ${absolute}`);
    }
    throw new NotifyError("IO", `无法创建配置文件: ${absolute}`);
  }

  try {
    chmodSync(absolute, 0o600);
  } catch {
    try {
      unlinkSync(absolute);
    } catch {
      // Best-effort cleanup only.
    }
    throw new NotifyError("IO", `无法设置配置文件权限: ${absolute}`);
  }

  return { path: absolute };
}
