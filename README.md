<div align="center">

# m-notify

**一条命令，把任务结果推到手机。**

Bark · Telegram · ntfy ｜ CLI + Node.js SDK ｜ 零运行时依赖 ｜ Node.js ≥ 22

[![npm version](https://img.shields.io/npm/v/@alucpro/m-notify?color=cb3837&label=npm)](https://www.npmjs.com/package/@alucpro/m-notify)
[![Node.js](https://img.shields.io/node/v/@alucpro/m-notify)](https://www.npmjs.com/package/@alucpro/m-notify)
[![License](https://img.shields.io/npm/l/@alucpro/m-notify?color=blue)](https://github.com/AlucPro/m-notify/blob/main/LICENSE)
[![Downloads](https://img.shields.io/npm/dm/@alucpro/m-notify)](https://www.npmjs.com/package/@alucpro/m-notify)

**简体中文** · [English](https://github.com/AlucPro/m-notify/blob/main/README.en.md)

</div>

长任务跑完了、CI 绿了、部署上线了，而你不想一直盯着终端。`m-notify` 让你用一条命令或一次函数调用，把结果送到 **Bark、Telegram 或 ntfy**。

```sh
m-notify all "构建成功" --title CI
```

- **三合一通知**：Bark / Telegram / ntfy 各自的最佳实践；`all` 一次触达全部渠道。
- **CLI 与 SDK 同一套核心**：相同的校验、目标编号、超时与报告；ESM、CommonJS 与完整 TypeScript 类型。
- **为 CI 与隐私设计**：`--json` 单对象输出、`0/1/2` 退出码、`--dry-run` 零请求预演、stdin 传正文；输出与异常不回显凭据、正文或原始响应。
- **轻量、可控**：零运行时依赖；默认每个目标 10 秒超时，不自动重试。

## 功能

- **渠道**：Bark（分组、点击跳转、多设备）、Telegram（纯文本 / HTML / MarkdownV2、`Open` 按钮）、ntfy（JSON 发布、优先级、标签、点击、延迟、Markdown）；`all` 按 Bark → Telegram → ntfy 顺序发送。
- **配置**：`init` 创建 `0600` 模板、`doctor` 本地检查；`--config` / `M_NOTIFY_CONFIG` / 默认 XDG 路径；进程环境变量逐键覆盖。
- **发送**：正文或 `-`（stdin）；`--dry-run` 只校验不发请求；`--json` 单对象；`--timeout` 每目标超时；退出码 `0/1/2`。
- **SDK**：`createNotifier(config).send(input)`、`NotifyError`、可注入 `fetch`；不读个人配置、不打印、不退出进程。
- **安全**：单发拒绝无关参数；失败只返回安全摘要；`all` 缺渠道记 `CONFIG` 失败并继续。

## 安装

需要 Node.js ≥ 22。

| 场景 | 命令 |
| --- | --- |
| npm 全局 | `npm install -g @alucpro/m-notify` |
| 临时运行（npx） | `npx --yes --package=@alucpro/m-notify -- m-notify --help` |
| 项目运行时依赖 | `npm install @alucpro/m-notify` |
| 项目构建脚本 | `npm install -D @alucpro/m-notify`，然后 `npm exec -- m-notify --help` |
| Homebrew | `brew install AlucPro/tap/m-notify` |
| GitHub Release | 从 [Releases](https://github.com/AlucPro/m-notify/releases) 下载 `alucpro-m-notify-X.Y.Z.tgz` 与 `SHA256SUMS`，校验后 `npm install -g ./alucpro-m-notify-X.Y.Z.tgz` |

升级 / 卸载：`npm install -g @alucpro/m-notify@latest` / `npm uninstall -g @alucpro/m-notify`；Homebrew：`brew upgrade AlucPro/tap/m-notify` / `brew uninstall AlucPro/tap/m-notify`。卸载不会删除配置文件。

## 快速开始

以 ntfy 为例（Bark、Telegram 同理）：

```sh
m-notify init                         # 创建 0600 注释模板并打印绝对路径
# 编辑该文件，至少填写 NTFY_SERVERS（只保留要用的渠道）
m-notify doctor ntfy                  # 本地检查，不访问网络
m-notify ntfy "第一条通知" --title "连接测试" --dry-run
m-notify ntfy "第一条通知" --title "连接测试"
```

看到 `<channel> <成功数>/<总数>`（如 `ntfy 1/1`）且退出码为 `0` 即成功。`all` 代表三个渠道，需要三组配置；只配置一个渠道时请直接使用它的名称。

## 配置

### 配置文件

每次只读取一个文件，优先级：`--config <path>` → `M_NOTIFY_CONFIG` → `$XDG_CONFIG_HOME/m-notify/.env`（未设置时为 `~/.config/m-notify/.env`）。相对路径基于当前目录；显式指定的文件缺失会报错；默认文件缺失时仍可完全使用环境变量。**不会**自动读取当前目录或安装目录的 `.env`。

`init` 写入同一优先级的目标（默认路径），自动创建父目录、权限 `0600`，文件已存在时拒绝覆盖；`--json` 输出 `{"path":"..."}`。项目内使用的配置文件请加入 `.gitignore`。

### 六个变量

`.env` 每行 `KEY=VALUE`，忽略空行与 `#` 注释，去掉成对的外层引号；只识别以下变量（占位示例见 [`.env.example`](https://github.com/AlucPro/m-notify/blob/main/.env.example)）。JSON 数组在外层用单引号包裹；进程环境变量逐键覆盖文件值，显式空值清空、数组整体替换。

| 变量 | 渠道 | 必填 | 说明 |
| --- | --- | --- | --- |
| `BARK_SERVER` | Bark | 是 | HTTP(S) 服务器地址；不含设备 key、凭据、查询串或片段 |
| `BARK_KEYS` | Bark | 是 | JSON 字符串数组，至少一个非空 key；每个 key 一个目标 |
| `TELEGRAM_BOT_TOKEN` | Telegram | 是 | BotFather 提供的 Bot Token |
| `TELEGRAM_CHAT_ID` | Telegram | 是 | 目标 chat ID，按字符串保留负号；也可为 `@channel_username` |
| `TELEGRAM_PARSE_MODE` | Telegram | 否 | `HTML` 或 `MarkdownV2`；省略为纯文本；`--parse-mode` 优先 |
| `NTFY_SERVERS` | ntfy | 是 | JSON 对象数组，至少一项；每项 `baseUrl`、`topic` 必填，`token` 可选（Bearer 发送） |

配置非法时指出变量与下标（如 `BARK_KEYS[1]`、`NTFY_SERVERS[0].baseUrl`），并阻止该渠道发送。凭据不作为命令参数；输出、报告与异常不包含正文、token、设备 key、chat ID、topic 或原始响应；敏感正文可用 stdin（`-`）传入。

### doctor

```sh
m-notify doctor                  # 检查已声明渠道；全部为空时报错
m-notify doctor ntfy             # 只检查 ntfy；doctor all 要求三组齐全
m-notify doctor --json
```

只做本地检查，不访问网络、不发送请求；显示配置来源、各渠道目标数或缺项、计划目标列表。全部选中渠道有效时退出 `0`，否则退出 `2`。`--json` 成功输出 `{mode:"doctor",source:{path,envOverrides},channels:[{channel,targetCount,ok}],targets}`；失败输出 `{"error":{"code","message"}}`。

## 使用

### CLI

```text
m-notify <channel> <message> [options]
m-notify init [--config <path>] [--json]
m-notify doctor [channel] [--config <path>] [--json]
m-notify help | -h | --help
m-notify version | -v | --version
```

`<channel>` 为 `bark`、`telegram`、`ntfy` 或 `all`。`<message>` 是一个字符串；`-` 表示从 stdin 读取 UTF-8（保留原始内容，空白正文被拒绝）。选项必须写在正文之后；单发只接受该渠道适用的参数，未知、无关、缺值或非法值均退出 `2` 且不发送请求。

| 参数 | 渠道 | 说明 |
| --- | --- | --- |
| `--title <title>` | 全部 | 非空标题，默认 `m-notify` |
| `--url <url>` | Bark、Telegram | HTTP(S) 链接：Bark 点击跳转 / Telegram `Open` 按钮 |
| `--group <group>` | Bark | 非空分组名 |
| `--parse-mode <mode>` | Telegram | `HTML` 或 `MarkdownV2`，优先于 `TELEGRAM_PARSE_MODE` |
| `--priority <level>` | ntfy | `min`(1)、`low`(2)、`default`(3)、`high`(4)、`urgent`(5)、`max`(5) 或数字 `1`–`5` |
| `--tags <tags>` | ntfy | 逗号分隔，逐项去空白，至少一个有效标签 |
| `--click <url>` | ntfy | HTTP(S) 点击链接 |
| `--delay <delay>` | ntfy | 正整数加 `s`/`m`/`h`，如 `30s`、`30m`、`1h` |
| `--markdown` | ntfy | 启用 Markdown 渲染（无值开关） |
| `--config <path>` | 全部 | 指定配置文件 |
| `--timeout <ms>` | 全部 | 每目标超时毫秒数，`1`–`2147483647`，默认 `10000` |
| `--dry-run` | 全部 | 校验配置与完整发送参数并列出计划目标，不发请求；缺配置或错误退出 `2` |
| `--json` | 全部 | stdout 只输出一个 JSON 对象，禁用颜色与进度文字 |

示例：

```sh
m-notify bark "备份完成" --title NAS --group backup --url https://example.org/log
m-notify telegram '<b>部署完成</b>' --parse-mode HTML
m-notify telegram '*部署完成*' --parse-mode MarkdownV2 --title CI
m-notify ntfy "服务异常" --priority high --tags warning,server --delay 30m \
  --click https://example.org/status --markdown
printf '%s' '构建成功' | m-notify all - --title CI --json
```

`all` 按 Bark → Telegram → ntfy 顺序执行，每个渠道只接收适用参数（同时给出 `--url` 与 `--click` 时，前者用于 Bark/Telegram，后者用于 ntfy）。某个渠道配置缺失或非法时记一条以渠道名标记的 `CONFIG` 失败，其余渠道继续，退出 `1`；预演要求所有选中渠道有效，否则退出 `2`。

### 输出与退出码

- **普通发送**：stdout 打印 `<channel> <success>/<total>`（如 `bark 1/2`、`all 4/5`）；失败逐条写 stderr `<target> <code> <message>`。`--json` 时 stdout 只有报告对象、stderr 为空。
- **预演**：普通模式 `dry-run: <targets>`；JSON 为 `{"mode":"dry-run","channel":"...","targets":[...]}`。
- **本地错误**：普通模式 stderr `<CODE>: <message>`；`--json` 模式 stdout `{"error":{"code","message"}}`、stderr 为空。

| 退出码 | 含义 |
| --- | --- |
| `0` | 全部目标被服务端接受，或本地操作（help/version/init/doctor/dry-run）成功 |
| `1` | 发送汇总中至少一个失败（含 `all` 缺渠道或渠道配置失败） |
| `2` | 参数、文件、单渠道配置、本地检查或启动错误 |

报告结构（成功仅表示服务端接受，设备展示不由返回码保证；不自动重试）：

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

目标编号按配置顺序编号：`bark#1..n`、`telegram#1`、`ntfy#1..n`；`all` 的渠道配置失败以渠道名标记。失败码：`TIMEOUT`（请求超时）、`NETWORK`（网络请求失败）、`HTTP`（`HTTP <status>`）、`PROVIDER`（2xx 但业务拒绝或响应不可解析）、`CONFIG`（配置问题）；本地 `NotifyError.code` 另有 `INVALID_INPUT`、`IO`、`INTERNAL`。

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
  message: '构建完成',
  title: 'CI',
  priority: 'high',
  tags: ['build', 'success'],
  url: 'https://example.org/log',
  click: 'https://example.org/status'
})
if (report.failures.length) console.error(report.failures)
```

CommonJS：`const { createNotifier, NotifyError } = require('@alucpro/m-notify')`。TypeScript 类型随包导出（`NotifierConfig`、`SendInput`、`Report` 等）。

- `config`：`bark` / `telegram` / `ntfy`、`timeout`、`fetch`（可选，注入 fetch 用于测试或自定义传输）。`chatId` 传字符串或数字均可，内部按字符串处理并保留负号。
- `send(input)`：`channel`、`message` 必填；其余字段与 CLI 对应：`title`、`url`、`group`、`parseMode`、`priority`、`tags`（字符串数组）、`click`、`delay`、`markdown`。SDK 中 `-` 是普通文本；单发无关或未知字段以 `NotifyError(INVALID_INPUT)` 拒绝。
- 单发非法输入或缺配置：`send` 返回被拒绝的 Promise，拒绝值为带 `code` 的 `NotifyError`；`all` 中单渠道配置问题进入报告（不抛错）；投递失败进入 `failures`（不抛错）。SDK 不读取个人配置、不打印日志、不退出进程。

### 渠道格式提示

- **Bark**：每个 key 一条 `POST <server>/push`；`--group`、`--url` 原样进入请求。
- **Telegram**：默认纯文本（不传 `parse_mode`）；启用 `HTML` 或 `MarkdownV2` 时，**标题按纯文本转义、正文原样提交**（动态内容请自行转义）；`--url` 生成 `Open` 内联按钮。MarkdownV2 下默认标题内部转义为 `m\-notify`，显示为 `m-notify`。
- **ntfy**：使用 JSON 发布到 `<baseUrl>/` 根 URL（不是 topic URL），支持中文标题与正文；`token` 以 `Authorization: Bearer` 发送；`--delay` 由 ntfy 服务端执行，命令无需保持运行。

## 测试

```sh
npm ci
npm run build
npm test                 # 离线：假适配器 + 本地 HTTP + CLI 子进程
npm run pack:release     # 生成 release/ 下的 tgz、SHA256SUMS、m-notify.rb
npm run test:package     # 临时目录安装实际 tgz，验证全局/本地/npx/ESM/CJS/TS 与本地 HTTP 发送
```

测试只使用临时配置、假凭据与本地 HTTP 服务，不读取真实密钥、不访问真实通知服务；`npm run test:package` 验证实际压缩包与安装入口。

## 从旧版迁移

旧版 `m-notify` 是 `ming-automation` 内置命令；新版是独立包 `@alucpro/m-notify`，延续六个通知变量与命令名，但有以下变化：

- **配置位置**：不再读取旧包根目录 `.env`；改用 `--config` / `M_NOTIFY_CONFIG` / `~/.config/m-notify/.env`。用 `m-notify init` 创建新文件，只迁移六个变量，不要复制整个旧 `.env`。
- **Telegram**：默认改为纯文本；启用 HTML/MarkdownV2 时正文不再自动转义、标题按模式转义；`--url` 生成 `Open` 按钮。
- **ntfy**：改为根 URL JSON 发布（中文标题不再走 HTTP 头）；`all` 也会完整转发 priority/tags/click/delay/markdown。
- **更严格**：单发拒绝无关或未知参数与非法值（退出 `2`、零请求）；`all` 缺渠道记 `CONFIG` 失败并退出 `1`；输出为 `<channel> <success>/<total>` 与 stderr 失败摘要。
- **切换**：用 `type -a m-notify` 确认旧入口；先验证 `doctor`、`--dry-run` 与专用测试目标，确认后再在旧包移除 `m-notify` 的 bin 注册并重新链接，保留其他命令。回退时恢复旧链接即可。

## 许可证

[MIT](https://github.com/AlucPro/m-notify/blob/main/LICENSE)
