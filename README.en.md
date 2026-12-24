<div align="center">

# m-notify

**Ship task results to your phone in one command.**

Bark · Telegram · ntfy ｜ CLI + Node.js SDK ｜ Zero runtime dependencies ｜ Node.js ≥ 22

[![npm version](https://img.shields.io/npm/v/@alucpro/m-notify?color=cb3837&label=npm)](https://www.npmjs.com/package/@alucpro/m-notify)
[![Node.js](https://img.shields.io/node/v/@alucpro/m-notify)](https://www.npmjs.com/package/@alucpro/m-notify)
[![License](https://img.shields.io/npm/l/@alucpro/m-notify?color=blue)](https://github.com/AlucPro/m-notify/blob/main/LICENSE)
[![Downloads](https://img.shields.io/npm/dm/@alucpro/m-notify)](https://www.npmjs.com/package/@alucpro/m-notify)

[简体中文](https://github.com/AlucPro/m-notify/blob/main/README.md) · **English**

</div>

Your long-running job just finished, CI turned green, or the deployment went live — and you don't want to keep staring at the terminal. `m-notify` sends the result to **Bark, Telegram, or ntfy** with one command or one function call.

```sh
m-notify all "Build passed" --title CI
```

- **Three channels, one tool**: first-class Bark / Telegram / ntfy support; `all` reaches every configured channel in one go.
- **One core for CLI and SDK**: the same validation, target numbering, timeouts, and reports; ESM, CommonJS, and full TypeScript types.
- **Built for CI and privacy**: `--json` single-object output, `0/1/2` exit codes, zero-request `--dry-run`, message bodies via stdin; no credentials, bodies, or raw responses leaked in output or errors.
- **Lightweight and predictable**: zero runtime dependencies; 10 second timeout per target by default; no automatic retries.

## Features

- **Channels**: Bark (groups, click-through URL, multiple devices), Telegram (plain text / HTML / MarkdownV2, `Open` button), ntfy (JSON publish, priority, tags, click, delay, Markdown); `all` sends in Bark → Telegram → ntfy order.
- **Configuration**: `init` creates a `0600` template, `doctor` checks locally; `--config` / `M_NOTIFY_CONFIG` / default XDG path; process environment overrides key by key.
- **Sending**: message argument or `-` (stdin); `--dry-run` validates without sending; `--json` single object; `--timeout` per target; `0/1/2` exit codes.
- **SDK**: `createNotifier(config).send(input)`, `NotifyError`, injectable `fetch`; never reads personal config, prints logs, or exits the process.
- **Safety**: single-channel sends reject unrelated options; failures return safe summaries; a missing channel in `all` records a `CONFIG` failure and the others continue.

## Installation

Requires Node.js ≥ 22.

| Scenario | Command |
| --- | --- |
| Global npm install | `npm install -g @alucpro/m-notify` |
| One-off run via npx | `npx --yes --package=@alucpro/m-notify -- m-notify --help` |
| Project runtime dependency | `npm install @alucpro/m-notify` |
| Project build scripts | `npm install -D @alucpro/m-notify`, then `npm exec -- m-notify --help` |
| Homebrew | `brew install AlucPro/tap/m-notify` |
| GitHub Release | Download `alucpro-m-notify-X.Y.Z.tgz` and `SHA256SUMS` from [Releases](https://github.com/AlucPro/m-notify/releases), verify, then `npm install -g ./alucpro-m-notify-X.Y.Z.tgz` |

Upgrade / uninstall: `npm install -g @alucpro/m-notify@latest` / `npm uninstall -g @alucpro/m-notify`; Homebrew: `brew upgrade AlucPro/tap/m-notify` / `brew uninstall AlucPro/tap/m-notify`. Uninstalling never deletes your configuration file.

## Quick Start

With ntfy as an example (Bark and Telegram work the same way):

```sh
m-notify init                         # create a 0600 commented template and print its absolute path
# edit the file and fill in at least NTFY_SERVERS (keep only channels you use)
m-notify doctor ntfy                  # local check, no network access
m-notify ntfy "First notification" --title "Connection test" --dry-run
m-notify ntfy "First notification" --title "Connection test"
```

A success prints `<channel> <succeeded>/<total>` (for example `ntfy 1/1`) and exits `0`. `all` means all three channels and requires all three configurations; if you only configured one channel, call it by name.

## Configuration

### Config file

Exactly one file is used, in priority order: `--config <path>` → `M_NOTIFY_CONFIG` → `$XDG_CONFIG_HOME/m-notify/.env` (or `~/.config/m-notify/.env` when `XDG_CONFIG_HOME` is unset). Relative paths resolve from the current directory. An explicitly selected file that is missing is an error; a missing default file is fine when environment variables provide everything. **No** `.env` from the current directory or the install directory is read automatically.

`init` writes to the same target (default path), creates parent directories, uses mode `0600`, and refuses to overwrite an existing file; `--json` prints `{"path":"..."}`. Add project-local config files to `.gitignore`.

### Six variables

In `.env`, one `KEY=VALUE` per line; blank lines and `#` comments are ignored; matching outer quotes are stripped. Only these variables are recognized (see [`.env.example`](https://github.com/AlucPro/m-notify/blob/main/.env.example) for placeholders). Wrap JSON values in outer single quotes in the file. Process environment overrides file values key by key; an explicit empty value clears a key, and arrays are replaced as a whole.

| Variable | Channel | Required | Notes |
| --- | --- | --- | --- |
| `BARK_SERVER` | Bark | Yes | HTTP(S) server URL; no device key, credentials, query string, or fragment |
| `BARK_KEYS` | Bark | Yes | JSON array of strings, at least one non-empty key; one target per key |
| `TELEGRAM_BOT_TOKEN` | Telegram | Yes | Bot token from BotFather |
| `TELEGRAM_CHAT_ID` | Telegram | Yes | Target chat ID kept as a string (negative sign preserved); `@channel_username` is also accepted |
| `TELEGRAM_PARSE_MODE` | Telegram | No | `HTML` or `MarkdownV2`; omitted means plain text; `--parse-mode` takes precedence |
| `NTFY_SERVERS` | ntfy | Yes | JSON array of objects, at least one item; each requires `baseUrl` and `topic`; optional `token` is sent as Bearer |

Invalid configuration names the variable and index (for example `BARK_KEYS[1]` or `NTFY_SERVERS[0].baseUrl`) and blocks that channel. Credentials are never command arguments; output, reports, and errors never include message bodies, tokens, device keys, chat IDs, topics, or raw responses. Use stdin (`-`) for sensitive bodies.

### doctor

```sh
m-notify doctor                  # check declared channels; errors when none are declared
m-notify doctor ntfy             # check ntfy only; doctor all requires all three groups
m-notify doctor --json
```

Local only: no network access and no requests. It prints the config source, per-channel target counts or missing items, and the planned target list. Exits `0` when every selected channel is valid, otherwise `2`. In `--json` mode success prints `{mode:"doctor",source:{path,envOverrides},channels:[{channel,targetCount,ok}],targets}`; failure prints `{"error":{"code","message"}}`.

## Usage

### CLI

```text
m-notify <channel> <message> [options]
m-notify init [--config <path>] [--json]
m-notify doctor [channel] [--config <path>] [--json]
m-notify help | -h | --help
m-notify version | -v | --version
```

`<channel>` is `bark`, `telegram`, `ntfy`, or `all`. `<message>` is a single string; `-` reads UTF-8 from stdin (raw content preserved; blank bodies are rejected). Options must come after the message. Single-channel sends accept only that channel's options; unknown, unrelated, missing, or invalid values exit `2` without sending anything.

| Option | Channels | Description |
| --- | --- | --- |
| `--title <title>` | All | Non-empty title, default `m-notify` |
| `--url <url>` | Bark, Telegram | HTTP(S) URL: Bark click-through / Telegram `Open` button |
| `--group <group>` | Bark | Non-empty group name |
| `--parse-mode <mode>` | Telegram | `HTML` or `MarkdownV2`; overrides `TELEGRAM_PARSE_MODE` |
| `--priority <level>` | ntfy | `min`(1), `low`(2), `default`(3), `high`(4), `urgent`(5), `max`(5), or a number `1`–`5` |
| `--tags <tags>` | ntfy | Comma-separated, each item trimmed; at least one valid tag |
| `--click <url>` | ntfy | HTTP(S) click URL |
| `--delay <delay>` | ntfy | Positive integer plus `s`/`m`/`h`, e.g. `30s`, `30m`, `1h` |
| `--markdown` | ntfy | Enable Markdown rendering (boolean flag) |
| `--config <path>` | All | Select a config file |
| `--timeout <ms>` | All | Per-target timeout in milliseconds, `1`–`2147483647`, default `10000` |
| `--dry-run` | All | Validate config and full send input and list planned targets; no requests; missing config or errors exit `2` |
| `--json` | All | Print exactly one JSON object on stdout; no colors or progress text |

Examples:

```sh
m-notify bark "Backup complete" --title NAS --group backup --url https://example.org/log
m-notify telegram '<b>Deploy complete</b>' --parse-mode HTML
m-notify telegram '*Deploy complete*' --parse-mode MarkdownV2 --title CI
m-notify ntfy "Service alert" --priority high --tags warning,server --delay 30m \
  --click https://example.org/status --markdown
printf '%s' 'Build passed' | m-notify all - --title CI --json
```

`all` runs Bark → Telegram → ntfy in order, and each channel only receives its applicable options (with both `--url` and `--click`, the former goes to Bark/Telegram and the latter to ntfy). A missing or invalid channel configuration is recorded as a `CONFIG` failure named after the channel while the others continue, exiting `1`; dry-run requires every selected channel to be valid, otherwise exits `2`.

### Output and exit codes

- **Normal send**: stdout prints `<channel> <success>/<total>` (for example `bark 1/2`, `all 4/5`); each failure goes to stderr as `<target> <code> <message>`. With `--json`, stdout contains only the report object and stderr is empty.
- **Dry-run**: normal mode prints `dry-run: <targets>`; JSON is `{"mode":"dry-run","channel":"...","targets":[...]}`.
- **Local errors**: normal mode writes `<CODE>: <message>` to stderr; `--json` writes `{"error":{"code","message"}}` to stdout with empty stderr.

| Exit code | Meaning |
| --- | --- |
| `0` | Every target was accepted by its server, or a local operation (help/version/init/doctor/dry-run) succeeded |
| `1` | At least one failure in the send report (including a missing or invalid channel in `all`) |
| `2` | Argument, file, single-channel config, local check, or startup error |

Report shape (success means the server accepted the request; device display is not guaranteed by the return code; no automatic retries):

```json
{
  "channel": "bark",
  "totalCount": 2,
  "successCount": 1,
  "failures": [{ "target": "bark#2", "code": "TIMEOUT", "message": "请求超时" }],
  "results": [
    { "target": "bark#1", "success": true },
    { "target": "bark#2", "success": false, "code": "TIMEOUT", "message": "请求超时" }
  ]
}
```

Targets are numbered in config order: `bark#1..n`, `telegram#1`, `ntfy#1..n`; config failures in `all` use the channel name. Failure codes: `TIMEOUT` (`请求超时`), `NETWORK` (`网络请求失败`), `HTTP` (`HTTP <status>`), `PROVIDER` (2xx but rejected by the provider or unreadable response), `CONFIG`; local `NotifyError.code` can also be `INVALID_INPUT`, `IO`, or `INTERNAL`.

### Node.js SDK

```js
import { createNotifier, NotifyError } from '@alucpro/m-notify'

const notifier = createNotifier({
  ntfy: { servers: JSON.parse(process.env.NTFY_SERVERS ?? '[]') },
  telegram: { botToken: process.env.TG_BOT_TOKEN, chatId: process.env.TG_CHAT_ID },
  bark: { serverUrl: 'https://api.day.app', keys: ['DEVICE_KEY'] },
  timeout: 10000
})

const report = await notifier.send({
  channel: 'all',
  message: 'Build finished',
  title: 'CI',
  priority: 'high',
  tags: ['build', 'success'],
  url: 'https://example.org/log',
  click: 'https://example.org/status'
})
if (report.failures.length) console.error(report.failures)
```

CommonJS: `const { createNotifier, NotifyError } = require('@alucpro/m-notify')`. TypeScript types ship with the package (`NotifierConfig`, `SendInput`, `Report`, and more).

- `config`: `bark` / `telegram` / `ntfy`, `timeout`, and optional `fetch` (inject a fetch implementation for tests or custom transports). `chatId` accepts a string or number; it is handled as a string and keeps its minus sign.
- `send(input)`: `channel` and `message` are required; other fields mirror the CLI: `title`, `url`, `group`, `parseMode`, `priority`, `tags` (array of strings), `click`, `delay`, `markdown`. In the SDK, `-` is ordinary text; unrelated or unknown fields on a single-channel send are rejected with `NotifyError(INVALID_INPUT)`.
- Invalid input or missing config on a single channel: `send` returns a rejected Promise whose rejection is a `NotifyError` with a `code`. A single-channel config problem inside `all` goes into the report (no throw); delivery failures go into `failures` (no throw). The SDK never reads personal config, prints logs, or exits the process.

### Channel notes

- **Bark**: one `POST <server>/push` per key; `--group` and `--url` are passed through.
- **Telegram**: plain text by default (no `parse_mode`); with `HTML` or `MarkdownV2`, the **title is escaped as plain text while the body is submitted verbatim** (escape dynamic content yourself). `--url` adds an `Open` inline button. Under MarkdownV2 the default title is internally escaped as `m\-notify` and displays as `m-notify`.
- **ntfy**: JSON publish to the root URL `<baseUrl>/` (not the topic URL), so Chinese titles and bodies work; `token` is sent as `Authorization: Bearer`; `--delay` is scheduled by the ntfy server and the command does not need to stay running.

## Tests

```sh
npm ci
npm run build
npm test                 # offline: fake adapters + local HTTP + CLI subprocesses
npm run pack:release     # builds release tgz, SHA256SUMS, and m-notify.rb
npm run test:package     # installs the actual tgz in temp dirs and verifies global/local/npx/ESM/CJS/TS + local HTTP sending
```

Tests use temporary configs, fake credentials, and local HTTP servers only. They never read real secrets or contact real notification services. `npm run test:package` verifies the actual tarball and installation entry points.

## Migrating from the legacy version

The legacy `m-notify` was a command inside `ming-automation`. The new `@alucpro/m-notify` keeps the same command name and six notification variables, with these intentional changes:

- **Config location**: no longer reads the old package-root `.env`; use `--config` / `M_NOTIFY_CONFIG` / `~/.config/m-notify/.env`. Create the new file with `m-notify init` and migrate only the six notification variables — do not copy the whole old `.env`.
- **Telegram**: plain text is now the default; with HTML/MarkdownV2 the body is no longer auto-escaped while the title is escaped per mode; `--url` renders an `Open` button.
- **ntfy**: JSON publish to the root URL (Chinese titles no longer travel in HTTP headers); `all` now forwards priority/tags/click/delay/markdown too.
- **Stricter**: single-channel sends reject unrelated/unknown options and invalid values (exit `2`, zero requests); a missing channel in `all` records a `CONFIG` failure and exits `1`; output is `<channel> <success>/<total>` plus failure summaries on stderr.
- **Cutover**: confirm the old entry with `type -a m-notify`; validate `doctor`, `--dry-run`, and a dedicated test target first; then remove the old `m-notify` bin registration and relink while keeping the other commands. Restore the old link to roll back.

## License

[MIT](https://github.com/AlucPro/m-notify/blob/main/LICENSE)
