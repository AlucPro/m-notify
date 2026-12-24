import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import process from "node:process";
import { Readable } from "node:stream";
import test from "node:test";
import { fileURLToPath } from "node:url";

import { runCli } from "../dist/esm/cli/index.js";
import { main } from "../dist/esm/cli/main.js";
import { ENV_KEYS, createFakeAdapters } from "../dist/esm/core/index.js";

const TESTS_DIR = path.dirname(fileURLToPath(import.meta.url));
const PACKAGE_ROOT = path.resolve(TESTS_DIR, "..");
const PACKAGE_JSON = JSON.parse(
  fs.readFileSync(path.join(PACKAGE_ROOT, "package.json"), "utf8")
);
const BIN_PATH = path.join(PACKAGE_ROOT, "bin", "m-notify.js");
const EXAMPLE_PATH = path.join(PACKAGE_ROOT, ".env.example");

const BARK_ENV = {
  BARK_SERVER: "https://api.day.app",
  BARK_KEYS: '["key-a","key-b"]',
};
const TELEGRAM_ENV = {
  TELEGRAM_BOT_TOKEN: "123:test-token",
  TELEGRAM_CHAT_ID: "-100456",
};
const NTFY_ENV = {
  NTFY_SERVERS:
    '[{"baseUrl":"https://ntfy.sh","topic":"topic_a"},{"baseUrl":"https://ntfy.example.org/","topic":"topic_b","token":"tk"}]',
};
const FULL_ENV = { ...BARK_ENV, ...TELEGRAM_ENV, ...NTFY_ENV };

const BARK_CONFIG = { serverUrl: "https://api.day.app", keys: ["key-a", "key-b"] };
const TELEGRAM_CONFIG = { botToken: "123:test-token", chatId: "-100456" };
const NTFY_CONFIG = {
  servers: [
    { baseUrl: "https://ntfy.sh", topic: "topic_a" },
    { baseUrl: "https://ntfy.example.org", topic: "topic_b", token: "tk" },
  ],
};

function createSink() {
  const lines = [];
  return {
    lines,
    log(...args) {
      lines.push(args.map(String).join(" "));
    },
    error(...args) {
      lines.push(args.map(String).join(" "));
    },
    text() {
      return lines.join("\n");
    },
  };
}

function setup(t, prefix = "m-notify-cli-") {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return {
    dir,
    cwd: dir,
    xdg: path.join(dir, "xdg"),
    home: path.join(dir, "home"),
  };
}

function testEnv(ctx, extra = {}) {
  return { XDG_CONFIG_HOME: ctx.xdg, ...extra };
}

function writeFile(file, content) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, content, "utf8");
}

async function run(args, options = {}) {
  const stdout = createSink();
  const stderr = createSink();
  const code = await runCli(args, {
    cwd: options.cwd,
    env: options.env ?? {},
    stdin: options.stdin,
    adapters: options.adapters,
    fetchImpl: options.fetchImpl,
    homedir: options.homedir,
    stdout,
    stderr,
  });
  return {
    code,
    stdout,
    stderr,
    out: stdout.text(),
    err: stderr.text(),
  };
}

function expectJsonError(result, expectedCode) {
  assert.equal(result.code, 2, `expected exit 2, stderr=${JSON.stringify(result.err)}`);
  assert.equal(result.err, "");
  assert.equal(
    result.stdout.lines.length,
    1,
    `expected exactly one JSON line, got: ${JSON.stringify(result.stdout.lines)}`
  );
  const parsed = JSON.parse(result.out);
  assert.deepEqual(Object.keys(parsed), ["error"]);
  assert.deepEqual(Object.keys(parsed.error), ["code", "message"]);
  assert.equal(parsed.error.code, expectedCode);
  assert.equal(typeof parsed.error.message, "string");
  assert.ok(parsed.error.message.length > 0);
  return parsed.error;
}

test("help/-h/--help 输出完整帮助并退出 0", async (t) => {
  const ctx = setup(t);
  for (const flag of ["help", "-h", "--help"]) {
    const r = await run([flag], { cwd: ctx.cwd, env: {} });
    assert.equal(r.code, 0, flag);
    assert.equal(r.err, "", flag);
    for (const needle of [
      `m-notify v${PACKAGE_JSON.version}`,
      "m-notify <channel> <message>",
      "bark",
      "telegram",
      "ntfy",
      "all",
      "init",
      "doctor",
      "--title",
      "--url",
      "--group",
      "--parse-mode",
      "--priority",
      "--tags",
      "--click",
      "--delay",
      "--markdown",
      "--config",
      "--timeout",
      "--dry-run",
      "--json",
      "--help",
      "--version",
      "示例",
      "退出码",
      "m-notify init",
      "m-notify doctor ntfy",
    ]) {
      assert.ok(r.out.includes(needle), `${flag} help missing ${needle}`);
    }
  }
});

test("version/-v/--version 输出纯包版本并退出 0", async (t) => {
  const ctx = setup(t);
  for (const flag of ["version", "-v", "--version"]) {
    const r = await run([flag], { cwd: ctx.cwd, env: {} });
    assert.equal(r.code, 0, flag);
    assert.equal(r.err, "", flag);
    assert.equal(r.out, PACKAGE_JSON.version, flag);
    assert.equal(r.stdout.lines.length, 1, flag);
    assert.match(r.out, /^\d+\.\d+\.\d+$/);
  }
});

test("无参数：stdout 打印用法并退出 2，stderr 为空", async (t) => {
  const ctx = setup(t);
  const r = await run([], { cwd: ctx.cwd, env: {} });
  assert.equal(r.code, 2);
  assert.equal(r.err, "");
  assert.match(r.out, /m-notify <channel> <message>/);
  assert.match(r.out, /用法/);
  assert.ok(r.stdout.lines.length > 5);
});

test("未知渠道、缺正文与空白正文：INVALID_INPUT 退出 2，零请求", async (t) => {
  const ctx = setup(t);
  const env = testEnv(ctx, FULL_ENV);
  const fake = createFakeAdapters();

  let r = await run(["email", "hello"], { cwd: ctx.cwd, env, adapters: fake });
  assert.equal(r.code, 2);
  assert.equal(r.out, "");
  assert.match(r.err, /^INVALID_INPUT: /);
  assert.match(r.err, /不支持的渠道/);
  assert.equal(fake.calls.length, 0);

  r = await run(["bark"], { cwd: ctx.cwd, env, adapters: fake });
  assert.equal(r.code, 2);
  assert.equal(r.out, "");
  assert.match(r.err, /^INVALID_INPUT: /);
  assert.match(r.err, /缺少正文/);
  assert.equal(fake.calls.length, 0);

  r = await run(["all"], { cwd: ctx.cwd, env, adapters: fake });
  assert.equal(r.code, 2);
  assert.match(r.err, /^INVALID_INPUT: /);
  assert.match(r.err, /缺少正文/);

  r = await run(["email", "hello", "--json"], { cwd: ctx.cwd, env, adapters: fake });
  let error = expectJsonError(r, "INVALID_INPUT");
  assert.match(error.message, /不支持的渠道/);

  r = await run(["bark", "", "--json"], { cwd: ctx.cwd, env, adapters: fake });
  error = expectJsonError(r, "INVALID_INPUT");
  assert.match(error.message, /正文不能为空/);

  r = await run(["bark", "   ", "--json"], { cwd: ctx.cwd, env, adapters: fake });
  error = expectJsonError(r, "INVALID_INPUT");
  assert.match(error.message, /正文不能为空/);
  assert.equal(fake.calls.length, 0);
});

test("未知选项、缺值与选项位置错误：INVALID_INPUT 退出 2 且零请求", async (t) => {
  const ctx = setup(t);
  const fake = createFakeAdapters();
  const env = testEnv(ctx, FULL_ENV);

  const plainCases = [
    [["bark", "hello", "--bogus"], "--bogus"],
    [["bark", "hello", "--title"], "--title"],
    [["bark", "hello", "--url", "--title", "X"], "--url"],
    [["bark", "hello", "--config"], "--config"],
    [["bark", "hello", "--tags"], "--tags"],
    [["bark", "hello", "extra"], null],
    [["bark", "--title", "X", "hello"], null],
    [["--title", "X", "bark", "hello"], null],
  ];
  for (const [args, needle] of plainCases) {
    const r = await run(args, { cwd: ctx.cwd, env, adapters: fake });
    assert.equal(r.code, 2, args.join(" "));
    assert.equal(r.out, "", args.join(" "));
    assert.match(r.err, /^INVALID_INPUT: /, args.join(" "));
    if (needle !== null) {
      assert.ok(r.err.includes(needle), `${args.join(" ")} stderr should include ${needle}: ${r.err}`);
    }
  }

  const jsonCases = [
    ["bark", "hello", "--bogus", "--json"],
    ["bark", "hello", "--timeout", "--json"],
    ["bark", "hello", "--title", "--json"],
    ["bark", "hello", "--config", "--json"],
    ["bark", "hello", "--json", "extra"],
  ];
  for (const args of jsonCases) {
    const r = await run(args, { cwd: ctx.cwd, env, adapters: fake });
    const error = expectJsonError(r, "INVALID_INPUT");
    if (args.includes("--bogus")) {
      assert.match(error.message, /--bogus/);
    } else if (args.includes("--timeout")) {
      assert.match(error.message, /缺少参数值: --timeout/);
    } else if (args.includes("--title")) {
      assert.match(error.message, /缺少参数值: --title/);
    } else if (args.includes("--config")) {
      assert.match(error.message, /缺少参数值: --config/);
    }
  }

  assert.equal(fake.calls.length, 0);
});

test("单发拒绝无关参数（共享校验），零请求", async (t) => {
  const ctx = setup(t);
  const env = testEnv(ctx, FULL_ENV);
  const fake = createFakeAdapters();
  const cases = [
    ["bark", "hi", "--priority", "high"],
    ["bark", "hi", "--tags", "a"],
    ["bark", "hi", "--click", "https://example.org"],
    ["bark", "hi", "--delay", "30m"],
    ["bark", "hi", "--markdown"],
    ["bark", "hi", "--parse-mode", "HTML"],
    ["telegram", "hi", "--group", "g"],
    ["telegram", "hi", "--priority", "high"],
    ["telegram", "hi", "--tags", "a"],
    ["telegram", "hi", "--click", "https://example.org"],
    ["telegram", "hi", "--delay", "30m"],
    ["telegram", "hi", "--markdown"],
    ["ntfy", "hi", "--url", "https://example.org"],
    ["ntfy", "hi", "--group", "g"],
    ["ntfy", "hi", "--parse-mode", "HTML"],
  ];
  for (const args of cases) {
    const r = await run(args, { cwd: ctx.cwd, env, adapters: fake });
    assert.equal(r.code, 2, args.join(" "));
    assert.equal(r.out, "", args.join(" "));
    assert.match(r.err, /^INVALID_INPUT: /, args.join(" "));
    assert.match(r.err, /不适用于渠道/, args.join(" "));
  }

  const r = await run(["ntfy", "hi", "--url", "https://example.org", "--json"], {
    cwd: ctx.cwd,
    env,
    adapters: fake,
  });
  const error = expectJsonError(r, "INVALID_INPUT");
  assert.match(error.message, /不适用于渠道 ntfy/);
  assert.equal(fake.calls.length, 0);
});

test("共享校验拒绝非法标题、URL、parseMode、priority、tags、delay、group", async (t) => {
  const ctx = setup(t);
  const env = testEnv(ctx, FULL_ENV);
  const fake = createFakeAdapters();
  const cases = [
    [["telegram", "hi", "--parse-mode", "Markdown"], /parseMode/],
    [["telegram", "hi", "--parse-mode", "html"], /parseMode/],
    [["telegram", "hi", "--parse-mode", ""], /parseMode/],
    [["ntfy", "hi", "--priority", "super"], /priority/],
    [["ntfy", "hi", "--priority", "0"], /priority/],
    [["ntfy", "hi", "--priority", "6"], /priority/],
    [["ntfy", "hi", "--priority", "normal"], /priority/],
    [["ntfy", "hi", "--delay", "30"], /delay/],
    [["ntfy", "hi", "--delay", "0m"], /delay/],
    [["ntfy", "hi", "--delay", "-1h"], /delay/],
    [["ntfy", "hi", "--delay", "1d"], /delay/],
    [["ntfy", "hi", "--delay", "10 m"], /delay/],
    [["ntfy", "hi", "--delay", ""], /delay/],
    [["ntfy", "hi", "--tags", ",,,"], /tags/],
    [["ntfy", "hi", "--tags", "  ,  "], /tags/],
    [["bark", "hi", "--url", "ftp://example.org/x"], /url/],
    [["bark", "hi", "--url", "not a url"], /url/],
    [["bark", "hi", "--url", ""], /url/],
    [["ntfy", "hi", "--click", "javascript:alert(1)"], /click/],
    [["ntfy", "hi", "--click", ""], /click/],
    [["ntfy", "hi", "--title", ""], /title/],
    [["ntfy", "hi", "--title", "   "], /title/],
    [["bark", "hi", "--group", "   "], /group/],
    [["bark", "   "], /正文/],
    [["all", "\n\t"], /正文/],
  ];
  for (const [args, pattern] of cases) {
    const r = await run(args, { cwd: ctx.cwd, env, adapters: fake });
    assert.equal(r.code, 2, args.join(" "));
    assert.equal(r.out, "", args.join(" "));
    assert.match(r.err, /^INVALID_INPUT: /, args.join(" "));
    assert.match(r.err, pattern, args.join(" "));
  }
  assert.equal(fake.calls.length, 0);
});

test("--timeout 仅接受正整数字符串，传递到引擎，默认 10000", async (t) => {
  const ctx = setup(t);
  const env = testEnv(ctx, NTFY_ENV);

  for (const value of ["0", "-1", "1.5", "abc", "010", "10ms", "", " 100", "1e3", "+10", "0.5"]) {
    const fake = createFakeAdapters();
    const r = await run(["ntfy", "hello", "--timeout", value], {
      cwd: ctx.cwd,
      env,
      adapters: fake,
    });
    assert.equal(r.code, 2, `timeout=${JSON.stringify(value)}`);
    assert.equal(r.out, "", `timeout=${JSON.stringify(value)}`);
    assert.match(r.err, /^INVALID_INPUT: /, `timeout=${JSON.stringify(value)}`);
    assert.match(r.err, /timeout/, `timeout=${JSON.stringify(value)}`);
    assert.equal(fake.calls.length, 0);
  }

  let r = await run(["ntfy", "hello", "--timeout", "--json"], {
    cwd: ctx.cwd,
    env,
    adapters: createFakeAdapters(),
  });
  const error = expectJsonError(r, "INVALID_INPUT");
  assert.match(error.message, /缺少参数值: --timeout/);

  for (const [value, expected] of [
    ["1", 1],
    ["1500", 1500],
    ["2500", 2500],
  ]) {
    const fake = createFakeAdapters();
    r = await run(["ntfy", "hello", "--timeout", value], {
      cwd: ctx.cwd,
      env,
      adapters: fake,
    });
    assert.equal(r.code, 0, value);
    assert.equal(r.out, "ntfy 2/2");
    assert.equal(fake.calls[0].timeout, expected);
  }

  {
    const fake = createFakeAdapters();
    r = await run(["ntfy", "hello"], { cwd: ctx.cwd, env, adapters: fake });
    assert.equal(r.code, 0);
    assert.equal(fake.calls[0].timeout, 10000);
  }
  {
    const fake = createFakeAdapters();
    r = await run(["ntfy", "hello", "--timeout", "2500", "--dry-run"], {
      cwd: ctx.cwd,
      env,
      adapters: fake,
    });
    assert.equal(r.code, 0);
    assert.equal(r.out, "dry-run: ntfy#1, ntfy#2");
    assert.equal(fake.calls.length, 0);
  }
  {
    const fake = createFakeAdapters();
    r = await run(["ntfy", "hello", "--timeout", "0", "--dry-run", "--json"], {
      cwd: ctx.cwd,
      env,
      adapters: fake,
    });
    const invalid = expectJsonError(r, "INVALID_INPUT");
    assert.match(invalid.message, /timeout/);
    assert.equal(fake.calls.length, 0);
  }
});

test("单发合法参数映射到假适配器：Bark、Telegram、ntfy", async (t) => {
  const ctx = setup(t);

  {
    const fake = createFakeAdapters();
    const r = await run(
      [
        "bark",
        "备份完成",
        "--title",
        "NAS",
        "--group",
        " backup ",
        "--url",
        "https://example.org/log",
        "--timeout",
        "1500",
      ],
      { cwd: ctx.cwd, env: testEnv(ctx, FULL_ENV), adapters: fake }
    );
    assert.equal(r.code, 0);
    assert.equal(r.out, "bark 2/2");
    assert.equal(r.err, "");
    assert.equal(fake.calls.length, 1);
    assert.equal(fake.calls[0].channel, "bark");
    assert.deepEqual(fake.calls[0].config, BARK_CONFIG);
    assert.deepEqual(fake.calls[0].message, {
      title: "NAS",
      body: "备份完成",
      url: "https://example.org/log",
      group: "backup",
    });
    assert.equal(fake.calls[0].timeout, 1500);
  }

  {
    const fake = createFakeAdapters();
    const r = await run(
      [
        "telegram",
        "<b>部署完成</b>",
        "--parse-mode",
        "HTML",
        "--title",
        "CI",
        "--url",
        "https://example.org/open",
      ],
      { cwd: ctx.cwd, env: testEnv(ctx, FULL_ENV), adapters: fake }
    );
    assert.equal(r.code, 0);
    assert.equal(r.out, "telegram 1/1");
    assert.equal(r.err, "");
    assert.equal(fake.calls.length, 1);
    assert.equal(fake.calls[0].channel, "telegram");
    assert.deepEqual(fake.calls[0].config, TELEGRAM_CONFIG);
    assert.deepEqual(fake.calls[0].message, {
      title: "CI",
      body: "<b>部署完成</b>",
      url: "https://example.org/open",
      parseMode: "HTML",
    });
  }

  {
    const env = testEnv(ctx, { ...FULL_ENV, TELEGRAM_PARSE_MODE: "HTML" });
    const fake = createFakeAdapters();
    let r = await run(
      ["telegram", "<b>部署完成</b>", "--title", "CI", "--url", "https://example.org/open"],
      { cwd: ctx.cwd, env, adapters: fake }
    );
    assert.equal(r.code, 0);
    assert.deepEqual(fake.calls[0].config, { ...TELEGRAM_CONFIG, parseMode: "HTML" });
    assert.deepEqual(fake.calls[0].message, {
      title: "CI",
      body: "<b>部署完成</b>",
      url: "https://example.org/open",
      parseMode: "HTML",
    });

    const fake2 = createFakeAdapters();
    r = await run(
      ["telegram", "*部署完成*", "--parse-mode", "MarkdownV2"],
      { cwd: ctx.cwd, env, adapters: fake2 }
    );
    assert.equal(r.code, 0);
    assert.deepEqual(fake2.calls[0].config, { ...TELEGRAM_CONFIG, parseMode: "HTML" });
    assert.deepEqual(fake2.calls[0].message, {
      title: "m-notify",
      body: "*部署完成*",
      parseMode: "MarkdownV2",
    });
  }

  {
    const fake = createFakeAdapters();
    const r = await run(["telegram", "hello"], {
      cwd: ctx.cwd,
      env: testEnv(ctx, FULL_ENV),
      adapters: fake,
    });
    assert.equal(r.code, 0);
    assert.deepEqual(fake.calls[0].config, TELEGRAM_CONFIG);
    assert.deepEqual(fake.calls[0].message, { title: "m-notify", body: "hello" });
    assert.equal("parseMode" in fake.calls[0].message, false);
  }

  {
    const fake = createFakeAdapters();
    const r = await run(
      [
        "ntfy",
        "服务异常",
        "--title",
        "告警",
        "--priority",
        "high",
        "--tags",
        " warning, server ,, ",
        "--click",
        "https://example.org/status",
        "--delay",
        "30m",
        "--markdown",
      ],
      { cwd: ctx.cwd, env: testEnv(ctx, FULL_ENV), adapters: fake }
    );
    assert.equal(r.code, 0);
    assert.equal(r.out, "ntfy 2/2");
    assert.equal(r.err, "");
    assert.equal(fake.calls.length, 1);
    assert.deepEqual(fake.calls[0].config, NTFY_CONFIG);
    assert.deepEqual(fake.calls[0].message, {
      title: "告警",
      body: "服务异常",
      priority: 4,
      tags: ["warning", "server"],
      click: "https://example.org/status",
      delay: "30m",
      markdown: true,
    });
    assert.equal(fake.calls[0].timeout, 10000);
  }

  for (const [raw, expected] of [
    ["min", 1],
    ["low", 2],
    ["default", 3],
    ["high", 4],
    ["urgent", 5],
    ["max", 5],
    ["1", 1],
    ["5", 5],
  ]) {
    const fake = createFakeAdapters();
    const r = await run(["ntfy", "hi", "--priority", raw], {
      cwd: ctx.cwd,
      env: testEnv(ctx, FULL_ENV),
      adapters: fake,
    });
    assert.equal(r.code, 0, raw);
    assert.deepEqual(fake.calls[0].message, {
      title: "m-notify",
      body: "hi",
      priority: expected,
    });
  }
});

test("all 参数路由：Bark/Telegram/ntfy 各取适用参数（--url 与 --click 同时使用）", async (t) => {
  const ctx = setup(t);
  const fake = createFakeAdapters();
  const env = testEnv(ctx, { ...FULL_ENV, TELEGRAM_PARSE_MODE: "HTML" });
  const args = [
    "all",
    "构建成功",
    "--title",
    "CI",
    "--url",
    "https://example.org/log",
    "--click",
    "https://example.org/status",
    "--group",
    "deploy",
    "--parse-mode",
    "MarkdownV2",
    "--priority",
    "high",
    "--tags",
    "build, success,,",
    "--delay",
    "30m",
    "--markdown",
    "--timeout",
    "2500",
  ];
  const r = await run(args, { cwd: ctx.cwd, env, adapters: fake });
  assert.equal(r.code, 0);
  assert.equal(r.out, "all 5/5");
  assert.equal(r.err, "");
  assert.deepEqual(fake.calls.map((call) => call.channel), ["bark", "telegram", "ntfy"]);

  assert.deepEqual(fake.calls[0].config, BARK_CONFIG);
  assert.deepEqual(fake.calls[0].message, {
    title: "CI",
    body: "构建成功",
    url: "https://example.org/log",
    group: "deploy",
  });
  assert.equal(fake.calls[0].timeout, 2500);

  assert.deepEqual(fake.calls[1].config, { ...TELEGRAM_CONFIG, parseMode: "HTML" });
  assert.deepEqual(fake.calls[1].message, {
    title: "CI",
    body: "构建成功",
    url: "https://example.org/log",
    parseMode: "MarkdownV2",
  });
  assert.equal(fake.calls[1].timeout, 2500);

  assert.deepEqual(fake.calls[2].config, NTFY_CONFIG);
  assert.deepEqual(fake.calls[2].message, {
    title: "CI",
    body: "构建成功",
    priority: 4,
    tags: ["build", "success"],
    click: "https://example.org/status",
    delay: "30m",
    markdown: true,
  });
  assert.equal(fake.calls[2].timeout, 2500);
  assert.equal("url" in fake.calls[2].message, false);
  assert.equal("click" in fake.calls[0].message, false);
  assert.equal("click" in fake.calls[1].message, false);
  assert.equal("group" in fake.calls[1].message, false);
  assert.equal("group" in fake.calls[2].message, false);
});

test("发送成功：各渠道 stdout 汇总成功数，退出 0，stderr 为空", async (t) => {
  const ctx = setup(t);
  const env = testEnv(ctx, FULL_ENV);
  for (const [channel, expected] of [
    ["bark", "bark 2/2"],
    ["telegram", "telegram 1/1"],
    ["ntfy", "ntfy 2/2"],
    ["all", "all 5/5"],
  ]) {
    const fake = createFakeAdapters();
    const r = await run([channel, "hello"], { cwd: ctx.cwd, env, adapters: fake });
    assert.equal(r.code, 0, channel);
    assert.equal(r.out, expected, channel);
    assert.equal(r.err, "", channel);
    assert.equal(r.stdout.lines.length, 1, channel);
    assert.ok(fake.calls.length >= 1, channel);
  }
});

test("Bark 部分失败：stdout 汇总 1/2，stderr 逐条目标失败，退出 1", async (t) => {
  const ctx = setup(t);
  const fake = createFakeAdapters({
    bark: [{ success: true }, { success: false, code: "TIMEOUT", message: "请求超时" }],
  });
  const r = await run(["bark", "hello"], {
    cwd: ctx.cwd,
    env: testEnv(ctx, BARK_ENV),
    adapters: fake,
  });
  assert.equal(r.code, 1);
  assert.equal(r.out, "bark 1/2");
  assert.equal(r.err, "bark#2 TIMEOUT 请求超时");
  assert.equal(r.stdout.lines.length, 1);
  assert.equal(r.stderr.lines.length, 1);
  assert.equal(fake.calls.length, 1);
});

test("--json 报告与 02 示例一致（Bark 1/2 超时），stdout 仅一个对象，stderr 为空", async (t) => {
  const ctx = setup(t);
  const fake = createFakeAdapters({
    bark: [{ success: true }, { success: false, code: "TIMEOUT", message: "请求超时" }],
  });
  const r = await run(["bark", "hello", "--json"], {
    cwd: ctx.cwd,
    env: testEnv(ctx, BARK_ENV),
    adapters: fake,
  });
  assert.equal(r.code, 1);
  assert.equal(r.err, "");
  assert.equal(r.stdout.lines.length, 1);
  const report = JSON.parse(r.out);
  assert.deepEqual(Object.keys(report), [
    "channel",
    "totalCount",
    "successCount",
    "failures",
    "results",
  ]);
  assert.deepEqual(report, {
    channel: "bark",
    totalCount: 2,
    successCount: 1,
    failures: [{ target: "bark#2", code: "TIMEOUT", message: "请求超时" }],
    results: [
      { target: "bark#1", success: true },
      { target: "bark#2", success: false, code: "TIMEOUT", message: "请求超时" },
    ],
  });

  const fake2 = createFakeAdapters();
  const ok = await run(["bark", "hello", "--json"], {
    cwd: ctx.cwd,
    env: testEnv(ctx, BARK_ENV),
    adapters: fake2,
  });
  assert.equal(ok.code, 0);
  assert.equal(ok.err, "");
  assert.equal(ok.stdout.lines.length, 1);
  assert.deepEqual(JSON.parse(ok.out), {
    channel: "bark",
    totalCount: 2,
    successCount: 2,
    failures: [],
    results: [
      { target: "bark#1", success: true },
      { target: "bark#2", success: true },
    ],
  });
});

test("全部失败：退出 1，普通模式逐条写 stderr，stdout 计成功 0", async (t) => {
  const ctx = setup(t);
  const fake = createFakeAdapters({
    bark: [
      { success: false, code: "NETWORK", message: "网络请求失败" },
      { success: false, code: "HTTP", message: "HTTP 503" },
    ],
  });
  const r = await run(["bark", "hello"], {
    cwd: ctx.cwd,
    env: testEnv(ctx, BARK_ENV),
    adapters: fake,
  });
  assert.equal(r.code, 1);
  assert.equal(r.out, "bark 0/2");
  assert.deepEqual(r.stderr.lines, [
    "bark#1 NETWORK 网络请求失败",
    "bark#2 HTTP HTTP 503",
  ]);
});

test("all 缺 Telegram：其余 4 个目标继续，4/5，退出 1（普通与 JSON）", async (t) => {
  const ctx = setup(t);
  const env = testEnv(ctx, { ...BARK_ENV, ...NTFY_ENV });
  const expectedTelegramMessage =
    "未配置 Telegram 渠道（缺少 TELEGRAM_BOT_TOKEN、TELEGRAM_CHAT_ID）";

  {
    const fake = createFakeAdapters();
    const r = await run(["all", "hello"], { cwd: ctx.cwd, env, adapters: fake });
    assert.equal(r.code, 1);
    assert.equal(r.out, "all 4/5");
    assert.equal(r.err, `telegram CONFIG ${expectedTelegramMessage}`);
    assert.deepEqual(fake.calls.map((call) => call.channel), ["bark", "ntfy"]);
  }

  {
    const fake = createFakeAdapters();
    const r = await run(["all", "hello", "--json"], { cwd: ctx.cwd, env, adapters: fake });
    assert.equal(r.code, 1);
    assert.equal(r.err, "");
    assert.equal(r.stdout.lines.length, 1);
    assert.deepEqual(JSON.parse(r.out), {
      channel: "all",
      totalCount: 5,
      successCount: 4,
      failures: [{ target: "telegram", code: "CONFIG", message: expectedTelegramMessage }],
      results: [
        { target: "bark#1", success: true },
        { target: "bark#2", success: true },
        { target: "telegram", success: false, code: "CONFIG", message: expectedTelegramMessage },
        { target: "ntfy#1", success: true },
        { target: "ntfy#2", success: true },
      ],
    });
    assert.deepEqual(fake.calls.map((call) => call.channel), ["bark", "ntfy"]);
  }
});

test("all 五个目标一个超时：4/5，退出 1，普通与 JSON 报告完整", async (t) => {
  const ctx = setup(t);
  const env = testEnv(ctx, FULL_ENV);
  const script = {
    bark: [{ success: true }, { success: false, code: "TIMEOUT", message: "请求超时" }],
  };

  {
    const fake = createFakeAdapters(script);
    const r = await run(["all", "hello"], { cwd: ctx.cwd, env, adapters: fake });
    assert.equal(r.code, 1);
    assert.equal(r.out, "all 4/5");
    assert.equal(r.err, "bark#2 TIMEOUT 请求超时");
    assert.deepEqual(fake.calls.map((call) => call.channel), ["bark", "telegram", "ntfy"]);
  }

  {
    const fake = createFakeAdapters(script);
    const r = await run(["all", "hello", "--json"], { cwd: ctx.cwd, env, adapters: fake });
    assert.equal(r.code, 1);
    assert.equal(r.err, "");
    assert.equal(r.stdout.lines.length, 1);
    assert.deepEqual(JSON.parse(r.out), {
      channel: "all",
      totalCount: 5,
      successCount: 4,
      failures: [{ target: "bark#2", code: "TIMEOUT", message: "请求超时" }],
      results: [
        { target: "bark#1", success: true },
        { target: "bark#2", success: false, code: "TIMEOUT", message: "请求超时" },
        { target: "telegram#1", success: true },
        { target: "ntfy#1", success: true },
        { target: "ntfy#2", success: true },
      ],
    });
  }
});

test("单发缺配置：CONFIG 退出 2，普通写 stderr、JSON 写 stdout，零请求", async (t) => {
  const ctx = setup(t);
  const env = testEnv(ctx, NTFY_ENV);
  const fake = createFakeAdapters();

  let r = await run(["bark", "hello"], { cwd: ctx.cwd, env, adapters: fake });
  assert.equal(r.code, 2);
  assert.equal(r.out, "");
  assert.match(r.err, /^CONFIG: /);
  assert.match(r.err, /Bark/);
  assert.equal(fake.calls.length, 0);

  r = await run(["telegram", "hello"], { cwd: ctx.cwd, env, adapters: fake });
  assert.equal(r.code, 2);
  assert.equal(r.out, "");
  assert.match(r.err, /^CONFIG: /);
  assert.match(r.err, /Telegram/);
  assert.equal(fake.calls.length, 0);

  r = await run(["bark", "hello", "--json"], { cwd: ctx.cwd, env, adapters: fake });
  let error = expectJsonError(r, "CONFIG");
  assert.match(error.message, /Bark/);
  assert.equal(fake.calls.length, 0);

  r = await run(["telegram", "hello", "--json"], { cwd: ctx.cwd, env, adapters: fake });
  error = expectJsonError(r, "CONFIG");
  assert.match(error.message, /Telegram/);
  assert.equal(fake.calls.length, 0);

  r = await run(["ntfy", "hello"], { cwd: ctx.cwd, env, adapters: fake });
  assert.equal(r.code, 0);
  assert.equal(r.out, "ntfy 2/2");
  assert.equal(fake.calls.length, 1);
});

test("非法参数 JSON 错误：INVALID_INPUT，stdout 单对象，stderr 空，零请求", async (t) => {
  const ctx = setup(t);
  const env = testEnv(ctx, FULL_ENV);
  const fake = createFakeAdapters();

  let r = await run(["ntfy", "hello", "--priority", "nope", "--json"], {
    cwd: ctx.cwd,
    env,
    adapters: fake,
  });
  let error = expectJsonError(r, "INVALID_INPUT");
  assert.match(error.message, /priority/);

  r = await run(["ntfy", "hello", "--bogus", "--json"], { cwd: ctx.cwd, env, adapters: fake });
  error = expectJsonError(r, "INVALID_INPUT");
  assert.match(error.message, /--bogus/);

  r = await run(["telegram", "hello", "--parse-mode", "Markdown", "--json"], {
    cwd: ctx.cwd,
    env,
    adapters: fake,
  });
  error = expectJsonError(r, "INVALID_INPUT");
  assert.match(error.message, /parseMode/);

  r = await run(["ntfy", "hello", "--tags", ",,,", "--json"], {
    cwd: ctx.cwd,
    env,
    adapters: fake,
  });
  error = expectJsonError(r, "INVALID_INPUT");
  assert.match(error.message, /tags/);

  assert.equal(fake.calls.length, 0);
});

test("意外异常映射为 INTERNAL 安全消息，不泄漏原始异常细节", async (t) => {
  const ctx = setup(t);
  const env = testEnv(ctx, FULL_ENV);

  {
    const stdout = createSink();
    const stderr = createSink();
    const fake = createFakeAdapters();
    const options = { cwd: ctx.cwd, env, adapters: fake, stdout, stderr };
    Object.defineProperty(options, "fetchImpl", {
      get() {
        throw new Error("SECRET_INTERNAL_DETAIL");
      },
    });
    const code = await runCli(["ntfy", "hello", "--json"], options);
    assert.equal(code, 2);
    assert.equal(stderr.text(), "");
    assert.equal(stdout.lines.length, 1);
    assert.deepEqual(JSON.parse(stdout.text()), {
      error: { code: "INTERNAL", message: "发生内部错误" },
    });
    assert.ok(!stdout.text().includes("SECRET_INTERNAL_DETAIL"));
    assert.equal(fake.calls.length, 0);
  }

  {
    const stdout = createSink();
    const stderr = createSink();
    const fake = createFakeAdapters();
    const options = { cwd: ctx.cwd, env, adapters: fake, stdout, stderr };
    Object.defineProperty(options, "fetchImpl", {
      get() {
        throw new Error("SECRET_INTERNAL_DETAIL");
      },
    });
    const code = await runCli(["ntfy", "hello"], options);
    assert.equal(code, 2);
    assert.equal(stdout.text(), "");
    assert.equal(stderr.text(), "INTERNAL: 发生内部错误");
    assert.ok(!stderr.text().includes("SECRET_INTERNAL_DETAIL"));
    assert.equal(fake.calls.length, 0);
  }
});

test("--dry-run：普通与 JSON 列出计划目标，零请求、零适配器调用", async (t) => {
  const ctx = setup(t);
  const env = testEnv(ctx, FULL_ENV);
  const fake = createFakeAdapters();
  let fetchCalls = 0;
  const fetchImpl = () => {
    fetchCalls += 1;
    throw new Error("dry-run must not fetch");
  };

  let r = await run(["ntfy", "hello", "--dry-run"], {
    cwd: ctx.cwd,
    env,
    adapters: fake,
    fetchImpl,
  });
  assert.equal(r.code, 0);
  assert.equal(r.out, "dry-run: ntfy#1, ntfy#2");
  assert.equal(r.err, "");
  assert.equal(fake.calls.length, 0);
  assert.equal(fetchCalls, 0);

  r = await run(["ntfy", "hello", "--dry-run", "--json"], {
    cwd: ctx.cwd,
    env,
    adapters: fake,
    fetchImpl,
  });
  assert.equal(r.code, 0);
  assert.equal(r.err, "");
  assert.equal(r.stdout.lines.length, 1);
  assert.deepEqual(JSON.parse(r.out), {
    mode: "dry-run",
    channel: "ntfy",
    targets: ["ntfy#1", "ntfy#2"],
  });
  assert.equal(fake.calls.length, 0);
  assert.equal(fetchCalls, 0);

  const allArgs = [
    "all",
    "hello",
    "--url",
    "https://example.org/log",
    "--click",
    "https://example.org/status",
    "--dry-run",
  ];
  r = await run(allArgs, { cwd: ctx.cwd, env, adapters: fake, fetchImpl });
  assert.equal(r.code, 0);
  assert.equal(r.out, "dry-run: bark#1, bark#2, telegram#1, ntfy#1, ntfy#2");
  assert.equal(r.err, "");
  assert.equal(fake.calls.length, 0);
  assert.equal(fetchCalls, 0);

  r = await run([...allArgs, "--json"], { cwd: ctx.cwd, env, adapters: fake, fetchImpl });
  assert.equal(r.code, 0);
  assert.equal(r.err, "");
  assert.equal(r.stdout.lines.length, 1);
  assert.deepEqual(JSON.parse(r.out), {
    mode: "dry-run",
    channel: "all",
    targets: ["bark#1", "bark#2", "telegram#1", "ntfy#1", "ntfy#2"],
  });
  assert.equal(fake.calls.length, 0);
  assert.equal(fetchCalls, 0);
});

test("--dry-run 缺配置或非法参数：退出 2，零请求", async (t) => {
  const ctx = setup(t);
  const env = testEnv(ctx, NTFY_ENV);
  const fake = createFakeAdapters();
  let fetchCalls = 0;
  const fetchImpl = () => {
    fetchCalls += 1;
    throw new Error("dry-run must not fetch");
  };

  let r = await run(["bark", "hello", "--dry-run"], {
    cwd: ctx.cwd,
    env,
    adapters: fake,
    fetchImpl,
  });
  assert.equal(r.code, 2);
  assert.equal(r.out, "");
  assert.match(r.err, /^CONFIG: /);
  assert.match(r.err, /Bark/);

  r = await run(["all", "hello", "--dry-run"], {
    cwd: ctx.cwd,
    env,
    adapters: fake,
    fetchImpl,
  });
  assert.equal(r.code, 2);
  assert.equal(r.out, "");
  assert.match(r.err, /^CONFIG: /);
  assert.match(r.err, /bark/);
  assert.match(r.err, /telegram/);

  r = await run(["all", "hello", "--dry-run", "--json"], {
    cwd: ctx.cwd,
    env,
    adapters: fake,
    fetchImpl,
  });
  let error = expectJsonError(r, "CONFIG");
  assert.match(error.message, /bark/);
  assert.match(error.message, /telegram/);

  r = await run(["ntfy", "hello", "--priority", "nope", "--dry-run"], {
    cwd: ctx.cwd,
    env,
    adapters: fake,
    fetchImpl,
  });
  assert.equal(r.code, 2);
  assert.equal(r.out, "");
  assert.match(r.err, /^INVALID_INPUT: /);
  assert.match(r.err, /priority/);

  r = await run(["ntfy", "hello", "--priority", "nope", "--dry-run", "--json"], {
    cwd: ctx.cwd,
    env,
    adapters: fake,
    fetchImpl,
  });
  error = expectJsonError(r, "INVALID_INPUT");
  assert.match(error.message, /priority/);

  assert.equal(fake.calls.length, 0);
  assert.equal(fetchCalls, 0);

  r = await run(["ntfy", "hello", "--dry-run"], {
    cwd: ctx.cwd,
    env,
    adapters: fake,
    fetchImpl,
  });
  assert.equal(r.code, 0);
  assert.equal(r.out, "dry-run: ntfy#1, ntfy#2");
  assert.equal(fake.calls.length, 0);
  assert.equal(fetchCalls, 0);
});

test("配置文件解析：注释/空行/首个等号/外层引号/其他变量/重复键覆盖", async (t) => {
  const ctx = setup(t);
  const configPath = path.join(ctx.dir, "notify.env");
  writeFile(
    configPath,
    [
      "# 注释",
      "   # 缩进注释",
      "",
      "BARK_SERVER = https://api.day.app ",
      "BARK_KEYS='[\"old-key\"]'",
      "BARK_KEYS = '[\"file-key-1\",\"file-key-2\"]'",
      "TELEGRAM_BOT_TOKEN=\"file-token=with=equals\"",
      "TELEGRAM_CHAT_ID = -100777",
      "TELEGRAM_PARSE_MODE='HTML'",
      "NTFY_SERVERS='[{\"baseUrl\":\"https://ntfy.sh\",\"topic\":\"file_topic\",\"token\":\"file_tk\"}]'",
      "UNRELATED_SECRET=should-not-be-read",
      "NO_EQUALS_LINE",
      "=ignored",
      "export BARK_SERVER=https://ignored.example",
    ].join("\n")
  );
  const fake = createFakeAdapters();
  const r = await run(["all", "hello", "--config", "notify.env"], {
    cwd: ctx.dir,
    env: {},
    adapters: fake,
  });
  assert.equal(r.code, 0);
  assert.equal(r.out, "all 4/4");
  assert.equal(r.err, "");
  assert.deepEqual(fake.calls[0].config, {
    serverUrl: "https://api.day.app",
    keys: ["file-key-1", "file-key-2"],
  });
  assert.deepEqual(fake.calls[1].config, {
    botToken: "file-token=with=equals",
    chatId: "-100777",
    parseMode: "HTML",
  });
  assert.deepEqual(fake.calls[2].config, {
    servers: [{ baseUrl: "https://ntfy.sh", topic: "file_topic", token: "file_tk" }],
  });
});

test("配置优先级：--config > M_NOTIFY_CONFIG > XDG 默认路径（相对路径基于 cwd）", async (t) => {
  const ctx = setup(t);
  writeFile(
    path.join(ctx.xdg, "m-notify", ".env"),
    "BARK_SERVER=https://default.example\nBARK_KEYS='[\"default-key\"]'\n"
  );
  writeFile(
    path.join(ctx.dir, "env-file", "notify.env"),
    "BARK_SERVER=https://env-file.example\nBARK_KEYS='[\"env-file-key\"]'\n"
  );
  writeFile(
    path.join(ctx.dir, "flag-file", "notify.env"),
    "BARK_SERVER=https://flag-file.example\nBARK_KEYS='[\"flag-file-key\"]'\n"
  );

  const cases = [
    {
      env: { XDG_CONFIG_HOME: ctx.xdg, M_NOTIFY_CONFIG: "env-file/notify.env" },
      args: ["bark", "hello", "--config", "flag-file/notify.env"],
      serverUrl: "https://flag-file.example",
      keys: ["flag-file-key"],
    },
    {
      env: { XDG_CONFIG_HOME: ctx.xdg, M_NOTIFY_CONFIG: "env-file/notify.env" },
      args: ["bark", "hello"],
      serverUrl: "https://env-file.example",
      keys: ["env-file-key"],
    },
    {
      env: { XDG_CONFIG_HOME: ctx.xdg, M_NOTIFY_CONFIG: "" },
      args: ["bark", "hello"],
      serverUrl: "https://default.example",
      keys: ["default-key"],
    },
    {
      env: { XDG_CONFIG_HOME: ctx.xdg, M_NOTIFY_CONFIG: "   " },
      args: ["bark", "hello"],
      serverUrl: "https://default.example",
      keys: ["default-key"],
    },
    {
      env: { XDG_CONFIG_HOME: ctx.xdg },
      args: ["bark", "hello"],
      serverUrl: "https://default.example",
      keys: ["default-key"],
    },
  ];
  for (const item of cases) {
    const fake = createFakeAdapters();
    const r = await run(item.args, { cwd: ctx.dir, env: item.env, adapters: fake });
    assert.equal(r.code, 0, item.args.join(" "));
    assert.equal(r.out, "bark 1/1");
    assert.deepEqual(fake.calls[0].config, {
      serverUrl: item.serverUrl,
      keys: item.keys,
    });
  }
});

test("进程环境变量逐键覆盖文件：数组整体替换，空值清空，仅注入 env 生效", async (t) => {
  const ctx = setup(t);
  const configPath = path.join(ctx.dir, "notify.env");
  writeFile(
    configPath,
    [
      "BARK_SERVER=https://file-bark.example",
      "BARK_KEYS='[\"file-k1\",\"file-k2\"]'",
      "TELEGRAM_BOT_TOKEN=file-token",
      "TELEGRAM_CHAT_ID=-100111",
      "TELEGRAM_PARSE_MODE=HTML",
      "NTFY_SERVERS='[{\"baseUrl\":\"https://file-ntfy.example\",\"topic\":\"file_topic\",\"token\":\"file-tk\"}]'",
    ].join("\n")
  );

  {
    const fake = createFakeAdapters();
    const env = {
      M_NOTIFY_CONFIG: configPath,
      BARK_KEYS: '["env-k"]',
      TELEGRAM_BOT_TOKEN: "env-token",
      TELEGRAM_PARSE_MODE: "MarkdownV2",
      NTFY_SERVERS: '[{"baseUrl":"https://env-ntfy.example","topic":"env_topic"}]',
    };
    const r = await run(["all", "hi"], { cwd: ctx.dir, env, adapters: fake });
    assert.equal(r.code, 0);
    assert.equal(r.out, "all 3/3");
    assert.deepEqual(fake.calls[0].config, {
      serverUrl: "https://file-bark.example",
      keys: ["env-k"],
    });
    assert.deepEqual(fake.calls[1].config, {
      botToken: "env-token",
      chatId: "-100111",
      parseMode: "MarkdownV2",
    });
    assert.equal(fake.calls[1].message.parseMode, "MarkdownV2");
    assert.deepEqual(fake.calls[2].config, {
      servers: [{ baseUrl: "https://env-ntfy.example", topic: "env_topic" }],
    });
  }

  {
    const fake = createFakeAdapters();
    const r = await run(["bark", "hi", "--json"], {
      cwd: ctx.dir,
      env: { M_NOTIFY_CONFIG: configPath, BARK_SERVER: "" },
      adapters: fake,
    });
    const error = expectJsonError(r, "CONFIG");
    assert.match(error.message, /BARK_SERVER/);
    assert.equal(fake.calls.length, 0);
  }

  {
    const fake = createFakeAdapters();
    const r = await run(["bark", "hi", "--json"], {
      cwd: ctx.dir,
      env: { M_NOTIFY_CONFIG: configPath, BARK_KEYS: "" },
      adapters: fake,
    });
    const error = expectJsonError(r, "CONFIG");
    assert.match(error.message, /BARK_KEYS/);
    assert.equal(fake.calls.length, 0);
  }

  {
    const fake = createFakeAdapters();
    const r = await run(["ntfy", "hi", "--json"], {
      cwd: ctx.dir,
      env: { M_NOTIFY_CONFIG: configPath, NTFY_SERVERS: "" },
      adapters: fake,
    });
    const error = expectJsonError(r, "CONFIG");
    assert.match(error.message, /NTFY_SERVERS/);
    assert.equal(fake.calls.length, 0);
  }

  {
    const fake = createFakeAdapters();
    const r = await run(["telegram", "hi"], {
      cwd: ctx.dir,
      env: { M_NOTIFY_CONFIG: configPath, TELEGRAM_PARSE_MODE: "" },
      adapters: fake,
    });
    assert.equal(r.code, 0);
    assert.deepEqual(fake.calls[0].config, { botToken: "file-token", chatId: "-100111" });
    assert.equal("parseMode" in fake.calls[0].message, false);
  }
});

test("runCli 不合并真实 process.env（仅 main 传入 process.env）", async (t) => {
  const ctx = setup(t);
  const fake = createFakeAdapters();
  const keys = ["NTFY_SERVERS", "BARK_SERVER", "BARK_KEYS", "M_NOTIFY_CONFIG", "XDG_CONFIG_HOME"];
  const saved = {};
  for (const key of keys) {
    saved[key] = process.env[key];
  }
  const procConfig = path.join(ctx.dir, "proc.env");
  writeFile(procConfig, "BARK_SERVER=https://proc.example\nBARK_KEYS='[\"proc-key\"]'\n");
  try {
    process.env.NTFY_SERVERS = NTFY_ENV.NTFY_SERVERS;
    process.env.BARK_SERVER = BARK_ENV.BARK_SERVER;
    process.env.BARK_KEYS = BARK_ENV.BARK_KEYS;
    process.env.M_NOTIFY_CONFIG = procConfig;
    process.env.XDG_CONFIG_HOME = ctx.xdg;

    let r = await run(["doctor"], {
      cwd: ctx.dir,
      env: {},
      adapters: fake,
      homedir: ctx.home,
    });
    assert.equal(r.code, 2);
    assert.equal(r.out, "");
    assert.match(r.err, /^CONFIG: /);
    assert.match(r.err, /未配置任何渠道/);

    r = await run(["ntfy", "hi"], {
      cwd: ctx.dir,
      env: {},
      adapters: fake,
      homedir: ctx.home,
    });
    assert.equal(r.code, 2);
    assert.match(r.err, /^CONFIG: /);
    assert.equal(fake.calls.length, 0);
  } finally {
    for (const key of keys) {
      if (saved[key] === undefined) {
        delete process.env[key];
      } else {
        process.env[key] = saved[key];
      }
    }
  }
});

test("显式指定的配置文件缺失报错；默认文件缺失可使用环境变量", async (t) => {
  const ctx = setup(t);
  const missingFlag = path.join(ctx.dir, "missing", "notify.env");

  {
    const fake = createFakeAdapters();
    const r = await run(["ntfy", "hello", "--config", "missing/notify.env"], {
      cwd: ctx.dir,
      env: testEnv(ctx, NTFY_ENV),
      adapters: fake,
    });
    assert.equal(r.code, 2);
    assert.equal(r.out, "");
    assert.match(r.err, /^(CONFIG|IO): /);
    assert.ok(r.err.includes(missingFlag), r.err);
    assert.equal(fake.calls.length, 0);

    const rj = await run(["ntfy", "hello", "--config", "missing/notify.env", "--json"], {
      cwd: ctx.dir,
      env: testEnv(ctx, NTFY_ENV),
      adapters: fake,
    });
    assert.equal(rj.code, 2);
    assert.equal(rj.err, "");
    assert.equal(rj.stdout.lines.length, 1);
    const parsed = JSON.parse(rj.out);
    assert.ok(["CONFIG", "IO"].includes(parsed.error.code));
    assert.ok(parsed.error.message.includes(missingFlag), parsed.error.message);
    assert.equal(fake.calls.length, 0);
  }

  {
    const fake = createFakeAdapters();
    const missingEnv = path.join(ctx.dir, "missing-via-env.env");
    const r = await run(["ntfy", "hello"], {
      cwd: ctx.dir,
      env: testEnv(ctx, { ...NTFY_ENV, M_NOTIFY_CONFIG: "missing-via-env.env" }),
      adapters: fake,
    });
    assert.equal(r.code, 2);
    assert.equal(r.out, "");
    assert.match(r.err, /^(CONFIG|IO): /);
    assert.ok(r.err.includes(missingEnv), r.err);
    assert.equal(fake.calls.length, 0);
  }

  {
    const fake = createFakeAdapters();
    const r = await run(["ntfy", "hello"], {
      cwd: ctx.dir,
      env: testEnv(ctx, NTFY_ENV),
      adapters: fake,
    });
    assert.equal(r.code, 0);
    assert.equal(r.out, "ntfy 2/2");
    assert.equal(r.err, "");
    assert.equal(fake.calls.length, 1);

    const doctor = await run(["doctor", "--json"], {
      cwd: ctx.dir,
      env: testEnv(ctx, NTFY_ENV),
      adapters: createFakeAdapters(),
    });
    assert.equal(doctor.code, 0);
    assert.deepEqual(JSON.parse(doctor.out).source, { path: null, envOverrides: true });
  }

  {
    const fake = createFakeAdapters();
    const r = await run(["doctor"], {
      cwd: ctx.dir,
      env: { XDG_CONFIG_HOME: ctx.xdg },
      adapters: fake,
    });
    assert.equal(r.code, 2);
    assert.equal(r.out, "");
    assert.match(r.err, /^CONFIG: /);
    assert.match(r.err, /未配置任何渠道/);
    assert.equal(fake.calls.length, 0);

    const rj = await run(["doctor", "--json"], {
      cwd: ctx.dir,
      env: { XDG_CONFIG_HOME: ctx.xdg },
      adapters: fake,
    });
    const error = expectJsonError(rj, "CONFIG");
    assert.match(error.message, /未配置任何渠道/);
  }
});

test("非法 JSON 按渠道隔离：仅受损渠道失败，其余渠道仍可发送与 doctor 通过", async (t) => {
  const ctx = setup(t);
  const env = testEnv(ctx, {
    ...TELEGRAM_ENV,
    ...NTFY_ENV,
    BARK_SERVER: "https://api.day.app",
    BARK_KEYS: "{oops",
  });

  {
    const fake = createFakeAdapters();
    let r = await run(["ntfy", "hello"], { cwd: ctx.cwd, env, adapters: fake });
    assert.equal(r.code, 0);
    assert.equal(r.out, "ntfy 2/2");
    assert.equal(fake.calls.length, 1);

    r = await run(["telegram", "hello"], { cwd: ctx.cwd, env, adapters: fake });
    assert.equal(r.code, 0);
    assert.equal(r.out, "telegram 1/1");
    assert.equal(fake.calls.length, 2);

    r = await run(["bark", "hello"], { cwd: ctx.cwd, env, adapters: fake });
    assert.equal(r.code, 2);
    assert.equal(r.out, "");
    assert.match(r.err, /^CONFIG: /);
    assert.match(r.err, /BARK_KEYS/);
    assert.match(r.err, /不是有效的 JSON/);
    assert.equal(fake.calls.length, 2);

    r = await run(["bark", "hello", "--json"], { cwd: ctx.cwd, env, adapters: fake });
    const error = expectJsonError(r, "CONFIG");
    assert.match(error.message, /BARK_KEYS/);
    assert.match(error.message, /不是有效的 JSON/);
    assert.equal(fake.calls.length, 2);
  }

  {
    const fake = createFakeAdapters();
    let r = await run(["doctor", "ntfy"], { cwd: ctx.cwd, env, adapters: fake });
    assert.equal(r.code, 0);
    assert.equal(r.err, "");
    assert.match(r.out, /ntfy: ok（目标数: 2）/);

    r = await run(["doctor", "bark"], { cwd: ctx.cwd, env, adapters: fake });
    assert.equal(r.code, 2);
    assert.equal(r.err, "");
    assert.match(r.out, /bark: .*不是有效的 JSON/);

    r = await run(["doctor", "bark", "--json"], { cwd: ctx.cwd, env, adapters: fake });
    const error = expectJsonError(r, "CONFIG");
    assert.match(error.message, /bark/);
    assert.match(error.message, /不是有效的 JSON/);

    r = await run(["doctor"], { cwd: ctx.cwd, env, adapters: fake });
    assert.equal(r.code, 2);
    assert.equal(r.err, "");
    assert.match(r.out, /bark: .*不是有效的 JSON/);
    assert.match(r.out, /telegram: ok（目标数: 1）/);
    assert.match(r.out, /ntfy: ok（目标数: 2）/);

    r = await run(["doctor", "--json"], { cwd: ctx.cwd, env, adapters: fake });
    const allError = expectJsonError(r, "CONFIG");
    assert.match(allError.message, /bark/);
    assert.match(allError.message, /BARK_KEYS/);
    assert.equal(fake.calls.length, 0);
  }

  {
    const env2 = testEnv(ctx, { ...BARK_ENV, NTFY_SERVERS: "{oops" });
    const fake = createFakeAdapters();
    let r = await run(["bark", "hello"], { cwd: ctx.cwd, env: env2, adapters: fake });
    assert.equal(r.code, 0);
    assert.equal(r.out, "bark 2/2");
    r = await run(["ntfy", "hello"], { cwd: ctx.cwd, env: env2, adapters: fake });
    assert.equal(r.code, 2);
    assert.match(r.err, /^CONFIG: /);
    assert.match(r.err, /NTFY_SERVERS/);
    assert.match(r.err, /不是有效的 JSON/);
    assert.equal(fake.calls.length, 1);
  }
});

test("单渠道独立：仅配置 ntfy 时 ntfy 可发/doctor 只报 ntfy，bark 单发 CONFIG", async (t) => {
  const ctx = setup(t);
  const env = testEnv(ctx, NTFY_ENV);
  const fake = createFakeAdapters();

  let r = await run(["ntfy", "hello"], { cwd: ctx.cwd, env, adapters: fake });
  assert.equal(r.code, 0);
  assert.equal(r.out, "ntfy 2/2");
  assert.equal(fake.calls.length, 1);

  r = await run(["bark", "hello"], { cwd: ctx.cwd, env, adapters: fake });
  assert.equal(r.code, 2);
  assert.equal(r.out, "");
  assert.match(r.err, /^CONFIG: /);
  assert.match(r.err, /Bark/);
  assert.equal(fake.calls.length, 1);

  r = await run(["telegram", "hello"], { cwd: ctx.cwd, env, adapters: fake });
  assert.equal(r.code, 2);
  assert.equal(r.out, "");
  assert.match(r.err, /^CONFIG: /);
  assert.match(r.err, /Telegram/);
  assert.equal(fake.calls.length, 1);

  r = await run(["doctor"], { cwd: ctx.cwd, env, adapters: fake });
  assert.equal(r.code, 0);
  assert.equal(r.err, "");
  assert.equal(r.stdout.lines[0], "配置来源: 环境变量（环境变量覆盖: 是）");
  assert.match(r.out, /ntfy: ok（目标数: 2）/);
  assert.match(r.out, /目标: ntfy#1, ntfy#2/);
  assert.ok(!/bark:/.test(r.out));
  assert.ok(!/telegram:/.test(r.out));
  assert.equal(fake.calls.length, 1);

  r = await run(["doctor", "--json"], { cwd: ctx.cwd, env, adapters: fake });
  assert.equal(r.code, 0);
  assert.equal(r.err, "");
  assert.equal(r.stdout.lines.length, 1);
  assert.deepEqual(JSON.parse(r.out), {
    mode: "doctor",
    source: { path: null, envOverrides: true },
    channels: [{ channel: "ntfy", targetCount: 2, ok: true }],
    targets: ["ntfy#1", "ntfy#2"],
  });

  r = await run(["doctor", "bark"], { cwd: ctx.cwd, env, adapters: fake });
  assert.equal(r.code, 2);
  assert.equal(r.err, "");
  assert.match(r.out, /bark: 未配置 Bark 渠道/);
  assert.ok(!/ntfy: ok/.test(r.out));

  r = await run(["doctor", "all"], { cwd: ctx.cwd, env, adapters: fake });
  assert.equal(r.code, 2);
  assert.equal(r.err, "");
  assert.match(r.out, /bark: 未配置 Bark 渠道/);
  assert.match(r.out, /telegram: 未配置 Telegram 渠道/);
  assert.match(r.out, /ntfy: ok（目标数: 2）/);
  assert.match(r.out, /检查失败: 1\/3 个渠道通过/);

  r = await run(["doctor", "all", "--json"], { cwd: ctx.cwd, env, adapters: fake });
  const error = expectJsonError(r, "CONFIG");
  assert.match(error.message, /bark/);
  assert.match(error.message, /telegram/);
  assert.equal(fake.calls.length, 1);
});

test("doctor：默认声明渠道、显式单渠道与显式 all，输出来源、目标数与列表，零适配器调用", async (t) => {
  const ctx = setup(t);
  const env = testEnv(ctx, FULL_ENV);
  const fake = createFakeAdapters();

  let r = await run(["doctor"], { cwd: ctx.cwd, env, adapters: fake });
  assert.equal(r.code, 0);
  assert.equal(r.err, "");
  assert.equal(r.stdout.lines[0], "配置来源: 环境变量（环境变量覆盖: 是）");
  assert.match(r.out, /bark: ok（目标数: 2）/);
  assert.match(r.out, /telegram: ok（目标数: 1）/);
  assert.match(r.out, /ntfy: ok（目标数: 2）/);
  assert.match(r.out, /目标: bark#1, bark#2/);
  assert.match(r.out, /目标: telegram#1/);
  assert.match(r.out, /目标: ntfy#1, ntfy#2/);
  assert.match(r.out, /检查通过: 3\/3 个渠道，共 5 个目标/);

  r = await run(["doctor", "telegram"], { cwd: ctx.cwd, env, adapters: fake });
  assert.equal(r.code, 0);
  assert.equal(r.err, "");
  assert.match(r.out, /telegram: ok（目标数: 1）/);
  assert.ok(!/bark:/.test(r.out));
  assert.ok(!/ntfy:/.test(r.out));

  r = await run(["doctor", "all", "--json"], { cwd: ctx.cwd, env, adapters: fake });
  assert.equal(r.code, 0);
  assert.equal(r.err, "");
  assert.equal(r.stdout.lines.length, 1);
  assert.deepEqual(JSON.parse(r.out), {
    mode: "doctor",
    source: { path: null, envOverrides: true },
    channels: [
      { channel: "bark", targetCount: 2, ok: true },
      { channel: "telegram", targetCount: 1, ok: true },
      { channel: "ntfy", targetCount: 2, ok: true },
    ],
    targets: ["bark#1", "bark#2", "telegram#1", "ntfy#1", "ntfy#2"],
  });

  r = await run(["doctor", "--json", "ntfy"], { cwd: ctx.cwd, env, adapters: fake });
  assert.equal(r.code, 0);
  assert.deepEqual(JSON.parse(r.out).channels, [
    { channel: "ntfy", targetCount: 2, ok: true },
  ]);
  assert.deepEqual(JSON.parse(r.out).targets, ["ntfy#1", "ntfy#2"]);
  assert.equal(fake.calls.length, 0);
});

test("doctor 来源行与 JSON source：文件路径、环境变量覆盖提示与默认文件", async (t) => {
  const ctx = setup(t);
  const configPath = path.join(ctx.dir, "notify.env");
  writeFile(
    configPath,
    "NTFY_SERVERS='[{\"baseUrl\":\"https://ntfy.sh\",\"topic\":\"file_topic\"}]'\n"
  );

  {
    const fake = createFakeAdapters();
    let r = await run(["doctor", "--config", "notify.env"], {
      cwd: ctx.dir,
      env: {},
      adapters: fake,
    });
    assert.equal(r.code, 0);
    assert.equal(r.err, "");
    assert.equal(r.stdout.lines[0], `配置来源: ${configPath}（环境变量覆盖: 否）`);
    assert.match(r.out, /ntfy: ok（目标数: 1）/);
    assert.match(r.out, /目标: ntfy#1/);

    r = await run(["doctor", "--config", "notify.env", "--json"], {
      cwd: ctx.dir,
      env: {},
      adapters: fake,
    });
    assert.equal(r.code, 0);
    assert.deepEqual(JSON.parse(r.out).source, { path: configPath, envOverrides: false });
    assert.deepEqual(JSON.parse(r.out).channels, [
      { channel: "ntfy", targetCount: 1, ok: true },
    ]);
    assert.equal(fake.calls.length, 0);
  }

  {
    const fake = createFakeAdapters();
    const env = {
      M_NOTIFY_CONFIG: configPath,
      BARK_SERVER: "https://api.day.app",
      BARK_KEYS: '["k1"]',
    };
    let r = await run(["doctor", "--json"], { cwd: ctx.dir, env, adapters: fake });
    assert.equal(r.code, 0);
    assert.deepEqual(JSON.parse(r.out).source, { path: configPath, envOverrides: true });
    assert.deepEqual(JSON.parse(r.out).channels, [
      { channel: "bark", targetCount: 1, ok: true },
      { channel: "ntfy", targetCount: 1, ok: true },
    ]);

    r = await run(["doctor"], { cwd: ctx.dir, env, adapters: fake });
    assert.equal(r.code, 0);
    assert.equal(
      r.stdout.lines[0],
      `配置来源: ${configPath}（环境变量覆盖: 是）`
    );
    assert.match(r.out, /bark: ok（目标数: 1）/);
    assert.match(r.out, /ntfy: ok（目标数: 1）/);
    assert.equal(fake.calls.length, 0);
  }

  {
    const defaultPath = path.join(ctx.xdg, "m-notify", ".env");
    writeFile(
      defaultPath,
      "BARK_SERVER=https://api.day.app\nBARK_KEYS='[\"k1\",\"k2\"]'\n"
    );
    const r = await run(["doctor", "--json"], {
      cwd: ctx.dir,
      env: { XDG_CONFIG_HOME: ctx.xdg },
      adapters: createFakeAdapters(),
    });
    assert.equal(r.code, 0);
    assert.deepEqual(JSON.parse(r.out).source, { path: defaultPath, envOverrides: false });
    assert.deepEqual(JSON.parse(r.out).channels, [
      { channel: "bark", targetCount: 2, ok: true },
    ]);
  }
});

test("doctor 非法参数：INVALID_INPUT 退出 2，零调用；--json 错误写 stdout", async (t) => {
  const ctx = setup(t);
  const env = testEnv(ctx, FULL_ENV);
  const fake = createFakeAdapters();

  const plainCases = [
    ["doctor", "email"],
    ["doctor", "bark", "ntfy"],
    ["doctor", "--bogus"],
    ["doctor", "--config"],
    ["doctor", "--timeout", "1000"],
    ["doctor", "bark", "extra"],
  ];
  for (const args of plainCases) {
    const r = await run(args, { cwd: ctx.cwd, env, adapters: fake });
    assert.equal(r.code, 2, args.join(" "));
    assert.equal(r.out, "", args.join(" "));
    assert.match(r.err, /^INVALID_INPUT: /, args.join(" "));
    if (args.includes("--bogus")) {
      assert.match(r.err, /--bogus/);
    }
  }

  for (const args of [
    ["doctor", "email", "--json"],
    ["doctor", "--bogus", "--json"],
    ["doctor", "--config", "--json"],
    ["doctor", "bark", "ntfy", "--json"],
  ]) {
    const r = await run(args, { cwd: ctx.cwd, env, adapters: fake });
    expectJsonError(r, "INVALID_INPUT");
  }
  assert.equal(fake.calls.length, 0);
});

test("不读取 cwd/.env：仅按 env 与配置路径规则（XDG 指向空目录或 HOME 回退）", async (t) => {
  const ctx = setup(t);
  const cwd = path.join(ctx.dir, "project");
  writeFile(
    path.join(cwd, ".env"),
    [
      "BARK_SERVER=https://api.day.app",
      "BARK_KEYS='[\"cwd-key\"]'",
      "NTFY_SERVERS='[{\"baseUrl\":\"https://ntfy.sh\",\"topic\":\"cwd_topic\"}]'",
    ].join("\n")
  );
  const emptyXdg = path.join(ctx.dir, "empty-xdg");
  fs.mkdirSync(emptyXdg, { recursive: true });
  const fake = createFakeAdapters();

  let r = await run(["doctor"], {
    cwd,
    env: { XDG_CONFIG_HOME: emptyXdg },
    adapters: fake,
  });
  assert.equal(r.code, 2);
  assert.equal(r.out, "");
  assert.match(r.err, /^CONFIG: /);
  assert.match(r.err, /未配置任何渠道/);

  r = await run(["ntfy", "hello"], {
    cwd,
    env: { XDG_CONFIG_HOME: emptyXdg },
    adapters: fake,
  });
  assert.equal(r.code, 2);
  assert.equal(r.out, "");
  assert.match(r.err, /^CONFIG: /);
  assert.match(r.err, /ntfy/);

  r = await run(["doctor", "--json"], {
    cwd,
    env: { XDG_CONFIG_HOME: emptyXdg },
    adapters: fake,
  });
  const error = expectJsonError(r, "CONFIG");
  assert.match(error.message, /未配置任何渠道/);

  r = await run(["doctor"], {
    cwd,
    env: {},
    adapters: fake,
    homedir: ctx.home,
  });
  assert.equal(r.code, 2);
  assert.match(r.err, /^CONFIG: /);
  assert.match(r.err, /未配置任何渠道/);
  assert.equal(fake.calls.length, 0);
});

test("init：XDG 默认路径创建带注释空模板，0600 权限，拒绝覆盖已有文件", async (t) => {
  const ctx = setup(t);
  const expected = path.join(ctx.xdg, "m-notify", ".env");
  const env = { XDG_CONFIG_HOME: ctx.xdg };

  const r = await run(["init"], { cwd: ctx.dir, env });
  assert.equal(r.code, 0);
  assert.equal(r.err, "");
  assert.equal(r.out, `已创建配置模板: ${expected}`);
  assert.equal(r.stdout.lines.length, 1);
  assert.equal(fs.existsSync(expected), true);
  if (process.platform !== "win32") {
    assert.equal(fs.statSync(expected).mode & 0o777, 0o600);
  }

  const content = fs.readFileSync(expected, "utf8");
  assert.match(content, /^# /m);
  assert.match(content, /六个变量/);
  for (const key of ENV_KEYS) {
    const lines = content
      .split(/\r?\n/)
      .filter((line) => line.startsWith(`${key}=`));
    assert.equal(lines.length, 1, `${key} should appear once as an active assignment`);
    assert.equal(lines[0], `${key}=`, `${key} should be an empty assignment`);
  }
  const active = content
    .split(/\r?\n/)
    .filter((line) => line.trim() !== "" && !line.trim().startsWith("#"));
  assert.equal(active.length, ENV_KEYS.length);

  const before = fs.readFileSync(expected, "utf8");
  const r2 = await run(["init"], { cwd: ctx.dir, env });
  assert.equal(r2.code, 2);
  assert.equal(r2.out, "");
  assert.match(r2.err, /^IO: /);
  assert.match(r2.err, /已存在|拒绝覆盖/);
  assert.equal(fs.readFileSync(expected, "utf8"), before);
  if (process.platform !== "win32") {
    assert.equal(fs.statSync(expected).mode & 0o777, 0o600);
  }

  const rj = await run(["init", "--json"], { cwd: ctx.dir, env });
  const error = expectJsonError(rj, "IO");
  assert.match(error.message, /已存在|拒绝覆盖/);
  assert.equal(fs.readFileSync(expected, "utf8"), before);
});

test("init 模板可被 doctor 读取：空值模板报告各渠道缺项并退出 2", async (t) => {
  const ctx = setup(t);
  const env = { XDG_CONFIG_HOME: ctx.xdg };
  const init = await run(["init"], { cwd: ctx.dir, env });
  assert.equal(init.code, 0);

  const fake = createFakeAdapters();
  let r = await run(["doctor"], { cwd: ctx.dir, env, adapters: fake });
  assert.equal(r.code, 2);
  assert.equal(r.err, "");
  assert.match(r.stdout.lines[0], /^配置来源: .*m-notify\/\.env（环境变量覆盖: 否）$/);
  assert.match(r.out, /bark: 缺少 BARK_SERVER/);
  assert.match(r.out, /telegram: 缺少 TELEGRAM_BOT_TOKEN/);
  assert.match(r.out, /ntfy: 缺少 NTFY_SERVERS/);
  assert.match(r.out, /检查失败: 0\/3 个渠道通过/);

  r = await run(["doctor", "--json"], { cwd: ctx.dir, env, adapters: fake });
  const error = expectJsonError(r, "CONFIG");
  assert.match(error.message, /bark: 缺少 BARK_SERVER/);
  assert.match(error.message, /telegram: 缺少 TELEGRAM_BOT_TOKEN/);
  assert.match(error.message, /ntfy: 缺少 NTFY_SERVERS/);

  r = await run(["doctor", "ntfy", "--json"], { cwd: ctx.dir, env, adapters: fake });
  const ntfyError = expectJsonError(r, "CONFIG");
  assert.match(ntfyError.message, /ntfy: 缺少 NTFY_SERVERS/);
  assert.equal(fake.calls.length, 0);
});

test("init --json：stdout 仅输出一个包含绝对路径的 JSON 对象", async (t) => {
  const ctx = setup(t);
  const expected = path.join(ctx.dir, "out", "nested", "notify.env");
  const r = await run(["init", "--config", "out/nested/notify.env", "--json"], {
    cwd: ctx.dir,
    env: {},
  });
  assert.equal(r.code, 0);
  assert.equal(r.err, "");
  assert.equal(r.stdout.lines.length, 1);
  assert.deepEqual(JSON.parse(r.out), { path: expected });
  assert.equal(fs.existsSync(expected), true);
  if (process.platform !== "win32") {
    assert.equal(fs.statSync(expected).mode & 0o777, 0o600);
  }
});

test("init 路径：--config 优先并创建父目录、M_NOTIFY_CONFIG 目标、home 回退", async (t) => {
  const ctx = setup(t);

  {
    const flagPath = path.join(ctx.dir, "custom", "deep", "notify.env");
    const env = {
      M_NOTIFY_CONFIG: "from-env/sub/notify.env",
      XDG_CONFIG_HOME: ctx.xdg,
    };
    const r = await run(["init", "--config", "custom/deep/notify.env"], {
      cwd: ctx.dir,
      env,
    });
    assert.equal(r.code, 0);
    assert.equal(r.err, "");
    assert.equal(r.out, `已创建配置模板: ${flagPath}`);
    assert.equal(fs.existsSync(flagPath), true);
    assert.equal(fs.existsSync(path.join(ctx.dir, "from-env", "sub", "notify.env")), false);
    assert.equal(fs.existsSync(path.join(ctx.xdg, "m-notify", ".env")), false);

    const envPath = path.join(ctx.dir, "from-env", "sub", "notify.env");
    const r2 = await run(["init"], { cwd: ctx.dir, env });
    assert.equal(r2.code, 0);
    assert.equal(r2.err, "");
    assert.equal(r2.out, `已创建配置模板: ${envPath}`);
    assert.equal(fs.existsSync(envPath), true);
    if (process.platform !== "win32") {
      assert.equal(fs.statSync(flagPath).mode & 0o777, 0o600);
      assert.equal(fs.statSync(envPath).mode & 0o777, 0o600);
    }
  }

  {
    const home = path.join(ctx.dir, "home-from-env");
    const expected = path.join(home, ".config", "m-notify", ".env");
    const r = await run(["init"], { cwd: ctx.dir, env: { HOME: home } });
    assert.equal(r.code, 0, r.err);
    assert.equal(r.out, `已创建配置模板: ${expected}`);
    assert.equal(fs.existsSync(expected), true);
  }

  {
    const home = path.join(ctx.dir, "home-from-env-blank-xdg");
    const expected = path.join(home, ".config", "m-notify", ".env");
    const r = await run(["init"], {
      cwd: ctx.dir,
      env: { HOME: home, XDG_CONFIG_HOME: "   " },
    });
    assert.equal(r.code, 0, r.err);
    assert.equal(r.out, `已创建配置模板: ${expected}`);
    assert.equal(fs.existsSync(expected), true);
  }

  {
    const home = path.join(ctx.dir, "home-option");
    const expected = path.join(home, ".config", "m-notify", ".env");
    const r = await run(["init"], { cwd: ctx.dir, env: {}, homedir: home });
    assert.equal(r.code, 0, r.err);
    assert.equal(r.out, `已创建配置模板: ${expected}`);
    assert.equal(fs.existsSync(expected), true);
  }
});

test("init 非法参数：INVALID_INPUT 退出 2，不创建文件；--json 错误写 stdout", async (t) => {
  const ctx = setup(t);
  const fake = createFakeAdapters();
  const target = path.join(ctx.dir, "should-not-exist", "notify.env");
  const defaultPath = path.join(ctx.xdg, "m-notify", ".env");
  const env = { XDG_CONFIG_HOME: ctx.xdg };

  const plainCases = [
    ["init", "--bogus"],
    ["init", "--config"],
    ["init", "--config", target, "extra"],
    ["init", "extra"],
    ["init", "--config", target, "--timeout", "1000"],
    ["init", "--help"],
  ];
  for (const args of plainCases) {
    const r = await run(args, { cwd: ctx.dir, env, adapters: fake });
    assert.equal(r.code, 2, args.join(" "));
    assert.equal(r.out, "", args.join(" "));
    assert.match(r.err, /^INVALID_INPUT: /, args.join(" "));
    assert.equal(fs.existsSync(target), false, args.join(" "));
    assert.equal(fs.existsSync(defaultPath), false, args.join(" "));
  }

  for (const args of [
    ["init", "--bogus", "--json"],
    ["init", "--config", "--json"],
    ["init", "extra", "--json"],
    ["init", "--config", target, "--timeout", "1", "--json"],
    ["init", "--help", "--json"],
  ]) {
    const r = await run(args, { cwd: ctx.dir, env, adapters: fake });
    expectJsonError(r, "INVALID_INPUT");
    assert.equal(fs.existsSync(target), false, args.join(" "));
    assert.equal(fs.existsSync(defaultPath), false, args.join(" "));
  }
  assert.equal(fake.calls.length, 0);
});

test(".env.example：六个变量、注释与 02 占位示例，外层单引号 JSON 可解析", async (t) => {
  const ctx = setup(t);
  assert.equal(fs.existsSync(EXAMPLE_PATH), true);
  const content = fs.readFileSync(EXAMPLE_PATH, "utf8");
  assert.match(content, /^#/m);
  const active = content
    .split(/\r?\n/)
    .filter((line) => line.trim() !== "" && !line.trim().startsWith("#"));
  assert.equal(active.length, ENV_KEYS.length);

  const vars = {};
  for (const line of active) {
    const index = line.indexOf("=");
    assert.notEqual(index, -1, line);
    vars[line.slice(0, index).trim()] = line.slice(index + 1).trim();
  }
  assert.deepEqual(Object.keys(vars).sort(), [...ENV_KEYS].sort());
  assert.equal(vars.BARK_SERVER, "https://api.day.app");

  assert.ok(vars.BARK_KEYS.startsWith("'") && vars.BARK_KEYS.endsWith("'"));
  assert.deepEqual(JSON.parse(vars.BARK_KEYS.slice(1, -1)), ["DEVICE_KEY_1", "DEVICE_KEY_2"]);

  assert.equal(vars.TELEGRAM_BOT_TOKEN, "BOT_TOKEN");
  assert.equal(vars.TELEGRAM_CHAT_ID, "CHAT_ID");
  assert.equal(vars.TELEGRAM_PARSE_MODE, "HTML");

  assert.ok(vars.NTFY_SERVERS.startsWith("'") && vars.NTFY_SERVERS.endsWith("'"));
  const servers = JSON.parse(vars.NTFY_SERVERS.slice(1, -1));
  assert.equal(servers.length, 2);
  assert.equal(servers[0].baseUrl, "https://ntfy.sh");
  assert.equal(servers[0].topic, "REPLACE_WITH_PRIVATE_TOPIC");
  assert.equal(servers[1].baseUrl, "https://ntfy.example.org");
  assert.equal(servers[1].topic, "build");
  assert.equal(servers[1].token, "ACCESS_TOKEN");

  // 示例中的占位符结构有效，按原样读取可完成 all 预演（不发送、不触网）。
  const fake = createFakeAdapters();
  const r = await run(["all", "hello", "--config", EXAMPLE_PATH, "--dry-run"], {
    cwd: ctx.dir,
    env: {},
    adapters: fake,
  });
  assert.equal(r.code, 0, r.err);
  assert.equal(r.out, "dry-run: bark#1, bark#2, telegram#1, ntfy#1, ntfy#2");
  assert.equal(r.err, "");
  assert.equal(fake.calls.length, 0);
});

test("标准输入：Readable/字符串/异步可迭代读取 UTF-8 原文直到 EOF；空白由共享校验拒绝", async (t) => {
  const ctx = setup(t);
  const env = testEnv(ctx, FULL_ENV);

  {
    const text = "来自 stdin 的正文\n第二行 🚀";
    const bytes = Buffer.from(text, "utf8");
    // 故意在多字节字符中间切块，验证按字节拼接后再解码。
    const chunks = [bytes.subarray(0, 2), bytes.subarray(2, 7), bytes.subarray(7)];
    const fake = createFakeAdapters();
    const r = await run(["bark", "-", "--title", "T"], {
      cwd: ctx.cwd,
      env,
      adapters: fake,
      stdin: Readable.from(chunks),
    });
    assert.equal(r.code, 0);
    assert.equal(r.out, "bark 2/2");
    assert.equal(r.err, "");
    assert.deepEqual(fake.calls[0].message, { title: "T", body: text });
  }

  {
    const text = "  前后空白保留  \n";
    const fake = createFakeAdapters();
    const r = await run(["ntfy", "-"], {
      cwd: ctx.cwd,
      env: testEnv(ctx, NTFY_ENV),
      adapters: fake,
      stdin: text,
    });
    assert.equal(r.code, 0);
    assert.deepEqual(fake.calls[0].message, { title: "m-notify", body: text });
  }

  {
    const fake = createFakeAdapters();
    const input = {
      async *[Symbol.asyncIterator]() {
        yield "a";
        yield Buffer.from("b");
        yield Buffer.from("中");
      },
    };
    const r = await run(["ntfy", "-"], {
      cwd: ctx.cwd,
      env: testEnv(ctx, NTFY_ENV),
      adapters: fake,
      stdin: input,
    });
    assert.equal(r.code, 0);
    assert.equal(fake.calls[0].message.body, "ab中");
  }

  for (const [stdin, label] of [
    ["", "empty string"],
    ["  \n\t ", "whitespace string"],
    [Readable.from([]), "empty stream"],
  ]) {
    const fake = createFakeAdapters();
    const r = await run(["ntfy", "-", "--json"], {
      cwd: ctx.cwd,
      env: testEnv(ctx, NTFY_ENV),
      adapters: fake,
      stdin,
    });
    assert.equal(r.code, 2, label);
    const error = expectJsonError(r, "INVALID_INPUT");
    assert.match(error.message, /正文不能为空/, label);
    assert.equal(fake.calls.length, 0, label);
  }

  {
    // 标准输入内容就是 "-" 时按原文发送，不能递归解释。
    const fake = createFakeAdapters();
    const r = await run(["ntfy", "-"], {
      cwd: ctx.cwd,
      env: testEnv(ctx, NTFY_ENV),
      adapters: fake,
      stdin: "-",
    });
    assert.equal(r.code, 0);
    assert.equal(fake.calls[0].message.body, "-");
  }

  {
    // 只有完整的 "-" 才是标准输入标记；"-x" 是普通正文。
    const fake = createFakeAdapters();
    const r = await run(["ntfy", "-x"], {
      cwd: ctx.cwd,
      env: testEnv(ctx, NTFY_ENV),
      adapters: fake,
    });
    assert.equal(r.code, 0);
    assert.equal(fake.calls[0].message.body, "-x");
  }

  {
    // input 是 stdin 的兼容别名（便于与子进程测试写法保持一致）。
    const stdout = createSink();
    const stderr = createSink();
    const fake = createFakeAdapters();
    const code = await runCli(["ntfy", "-"], {
      cwd: ctx.cwd,
      env: testEnv(ctx, NTFY_ENV),
      adapters: fake,
      stdout,
      stderr,
      input: "alias content",
    });
    assert.equal(code, 0);
    assert.equal(stderr.text(), "");
    assert.equal(fake.calls[0].message.body, "alias content");
  }

  {
    const fake = createFakeAdapters();
    const broken = Readable.from(
      (async function* () {
        throw new Error("SECRET_STREAM_DETAIL");
      })()
    );
    const r = await run(["ntfy", "-", "--json"], {
      cwd: ctx.cwd,
      env: testEnv(ctx, NTFY_ENV),
      adapters: fake,
      stdin: broken,
    });
    const error = expectJsonError(r, "IO");
    assert.match(error.message, /读取标准输入失败/);
    assert.ok(!r.out.includes("SECRET_STREAM_DETAIL"));
    assert.ok(!r.err.includes("SECRET_STREAM_DETAIL"));
    assert.equal(fake.calls.length, 0);
  }
});

test("bin/m-notify.js：shebang、可执行、版本与帮助、退出码传递（子进程）", async (t) => {
  const ctx = setup(t);
  assert.equal(fs.existsSync(BIN_PATH), true);
  const source = fs.readFileSync(BIN_PATH, "utf8");
  assert.equal(source.split(/\r?\n/)[0], "#!/usr/bin/env node");
  if (process.platform !== "win32") {
    assert.notEqual(fs.statSync(BIN_PATH).mode & 0o111, 0);
  }

  const nodeDir = path.dirname(process.execPath);
  const cleanEnv = {
    PATH: `${nodeDir}${path.delimiter}${process.env.PATH ?? ""}`,
    HOME: ctx.home,
    XDG_CONFIG_HOME: ctx.xdg,
  };
  const runBin = (args, { useNode = false, env = cleanEnv, input } = {}) => {
    const command = useNode ? process.execPath : BIN_PATH;
    const commandArgs = useNode ? [BIN_PATH, ...args] : args;
    return spawnSync(command, commandArgs, {
      cwd: ctx.dir,
      env,
      input,
      encoding: "utf8",
    });
  };

  let res = runBin(["--version"]);
  assert.equal(res.error, undefined);
  assert.equal(res.status, 0, res.stderr);
  assert.equal(res.stdout, `${PACKAGE_JSON.version}\n`);
  assert.equal(res.stderr, "");

  res = runBin(["--version"], { useNode: true });
  assert.equal(res.status, 0, res.stderr);
  assert.equal(res.stdout, `${PACKAGE_JSON.version}\n`);
  assert.equal(res.stderr, "");

  for (const useNode of [false, true]) {
    res = runBin(["--help"], { useNode });
    assert.equal(res.status, 0, res.stderr);
    assert.equal(res.stderr, "");
    assert.ok(res.stdout.includes("m-notify <channel> <message>"));
    assert.ok(res.stdout.includes("--dry-run"));
    assert.ok(res.stdout.includes(`v${PACKAGE_JSON.version}`));
  }

  res = runBin([]);
  assert.equal(res.status, 2);
  assert.equal(res.stderr, "");
  assert.ok(res.stdout.includes("m-notify <channel> <message>"));

  res = runBin(["email", "hello"]);
  assert.equal(res.status, 2);
  assert.equal(res.stdout, "");
  assert.match(res.stderr, /^INVALID_INPUT: /);

  // 干净环境无配置：单发缺配置为 CONFIG 退出 2（不会触网）。
  res = runBin(["bark", "hello"]);
  assert.equal(res.status, 2);
  assert.equal(res.stdout, "");
  assert.match(res.stderr, /^CONFIG: /);
  assert.match(res.stderr, /Bark/);

  res = runBin(["bark", "hello", "--json"]);
  assert.equal(res.status, 2);
  assert.equal(res.stderr, "");
  assert.equal(JSON.parse(res.stdout).error.code, "CONFIG");

  // 子进程环境变量与预演：验证 main 传入 process.env，且不触网。
  res = runBin(["ntfy", "hello", "--dry-run"], {
    env: { ...cleanEnv, NTFY_SERVERS: NTFY_ENV.NTFY_SERVERS },
  });
  assert.equal(res.status, 0, res.stderr);
  assert.equal(res.stdout, "dry-run: ntfy#1, ntfy#2\n");
  assert.equal(res.stderr, "");

  // 真实管道标准输入：空白正文经共享校验拒绝；非空正文仅预演，不触网。
  res = runBin(["ntfy", "-", "--json"], {
    env: { ...cleanEnv, NTFY_SERVERS: NTFY_ENV.NTFY_SERVERS },
    input: "   \n",
  });
  assert.equal(res.status, 2);
  assert.equal(res.stderr, "");
  assert.equal(JSON.parse(res.stdout).error.code, "INVALID_INPUT");

  res = runBin(["ntfy", "-", "--dry-run"], {
    env: { ...cleanEnv, NTFY_SERVERS: NTFY_ENV.NTFY_SERVERS },
    input: "来自子进程的标准输入\n",
  });
  assert.equal(res.status, 0, res.stderr);
  assert.equal(res.stdout, "dry-run: ntfy#1, ntfy#2\n");
  assert.equal(res.stderr, "");
});

test("main(args)：使用 process 环境并设置 process.exitCode，不调用 process.exit", async () => {
  const originalLog = console.log;
  const originalError = console.error;
  const previousExitCode = process.exitCode;
  const logs = [];
  const errors = [];
  console.log = (...args) => {
    logs.push(args.map(String).join(" "));
  };
  console.error = (...args) => {
    errors.push(args.map(String).join(" "));
  };
  try {
    process.exitCode = undefined;
    let code = await main(["--version"]);
    assert.equal(code, 0);
    assert.equal(process.exitCode, 0);
    assert.deepEqual(logs, [PACKAGE_JSON.version]);
    assert.deepEqual(errors, []);

    logs.length = 0;
    errors.length = 0;
    process.exitCode = undefined;
    code = await main(["email", "hello"]);
    assert.equal(code, 2);
    assert.equal(process.exitCode, 2);
    assert.deepEqual(logs, []);
    assert.equal(errors.length, 1);
    assert.match(errors[0], /^INVALID_INPUT: /);
  } finally {
    console.log = originalLog;
    console.error = originalError;
    process.exitCode = previousExitCode;
  }
});

const SECRETS = {
  barkKey1: "BARK_DEVICE_SECRET_ONE_1f9a",
  barkKey2: "BARK_DEVICE_SECRET_TWO_2b8c",
  tgToken: "TELEGRAM_BOT_SECRET_9d3e",
  tgChat: "-9876543210",
  ntfyTopic: "NTFY_TOPIC_SECRET_4a7b",
  ntfyToken: "NTFY_TOKEN_SECRET_5c6d",
  ntfyBase: "https://ntfy.secret-host.example",
  body: "BODY_SECRET_正文_42",
  title: "TITLE_SECRET_42",
  click: "https://example.org/SECRET_CLICK_PATH?token=CLICK_SECRET_99",
  url: "https://example.org/SECRET_URL_PATH?token=URL_SECRET_99",
};
const SECRET_VALUES = [
  SECRETS.barkKey1,
  SECRETS.barkKey2,
  SECRETS.tgToken,
  SECRETS.tgChat,
  SECRETS.ntfyTopic,
  SECRETS.ntfyToken,
  SECRETS.ntfyBase,
  SECRETS.body,
  SECRETS.title,
  SECRETS.click,
  SECRETS.url,
  "URL_SECRET_99",
  "CLICK_SECRET_99",
];

function secretEnv(ctx) {
  return {
    XDG_CONFIG_HOME: ctx.xdg,
    BARK_SERVER: "https://api.day.app",
    BARK_KEYS: JSON.stringify([SECRETS.barkKey1, SECRETS.barkKey2]),
    TELEGRAM_BOT_TOKEN: SECRETS.tgToken,
    TELEGRAM_CHAT_ID: SECRETS.tgChat,
    NTFY_SERVERS: JSON.stringify([
      {
        baseUrl: SECRETS.ntfyBase,
        topic: SECRETS.ntfyTopic,
        token: SECRETS.ntfyToken,
      },
      { baseUrl: "https://ntfy.sh", topic: `${SECRETS.ntfyTopic}_2` },
    ]),
  };
}

test("脱敏：普通/JSON 输出与错误不包含正文、标题、token、chat id、key、topic、URL 参数", async (t) => {
  const ctx = setup(t);
  const env = secretEnv(ctx);
  const sendArgs = [
    "all",
    SECRETS.body,
    "--title",
    SECRETS.title,
    "--url",
    SECRETS.url,
    "--click",
    SECRETS.click,
  ];

  const assertClean = (r, label) => {
    const combined = `${r.out}\n${r.err}`;
    for (const secret of SECRET_VALUES) {
      assert.equal(
        combined.includes(secret),
        false,
        `${label} leaked ${JSON.stringify(secret)} in: ${combined}`
      );
    }
  };

  {
    const fake = createFakeAdapters();
    const r = await run(sendArgs, { cwd: ctx.dir, env, adapters: fake });
    assert.equal(r.code, 0);
    assert.equal(r.out, "all 5/5");
    assert.equal(r.err, "");
    assertClean(r, "all success ordinary");

    const fakeJson = createFakeAdapters();
    const rj = await run([...sendArgs, "--json"], {
      cwd: ctx.dir,
      env,
      adapters: fakeJson,
    });
    assert.equal(rj.code, 0);
    assert.equal(rj.err, "");
    assert.equal(rj.stdout.lines.length, 1);
    assert.equal(JSON.parse(rj.out).successCount, 5);
    assertClean(rj, "all success json");
  }

  {
    const script = {
      bark: [
        { success: false, code: "HTTP", message: "HTTP 503" },
        { success: false, code: "TIMEOUT", message: "请求超时" },
      ],
      telegram: [{ success: false, code: "NETWORK", message: "网络请求失败" }],
      ntfy: [
        { success: false, code: "PROVIDER", message: "发送失败" },
        { success: false, code: "HTTP", message: "HTTP 429" },
      ],
    };
    const fake = createFakeAdapters(script);
    const r = await run(sendArgs, { cwd: ctx.dir, env, adapters: fake });
    assert.equal(r.code, 1);
    assert.equal(r.out, "all 0/5");
    assert.equal(r.stderr.lines.length, 5);
    assert.deepEqual(r.stderr.lines, [
      "bark#1 HTTP HTTP 503",
      "bark#2 TIMEOUT 请求超时",
      "telegram#1 NETWORK 网络请求失败",
      "ntfy#1 PROVIDER 发送失败",
      "ntfy#2 HTTP HTTP 429",
    ]);
    assertClean(r, "all failure ordinary");

    const fakeJson = createFakeAdapters(script);
    const rj = await run([...sendArgs, "--json"], {
      cwd: ctx.dir,
      env,
      adapters: fakeJson,
    });
    assert.equal(rj.code, 1);
    assert.equal(rj.err, "");
    assert.equal(rj.stdout.lines.length, 1);
    const report = JSON.parse(rj.out);
    assert.equal(report.channel, "all");
    assert.equal(report.totalCount, 5);
    assert.equal(report.successCount, 0);
    assert.equal(report.failures.length, 5);
    assert.deepEqual(report.failures[0], {
      target: "bark#1",
      code: "HTTP",
      message: "HTTP 503",
    });
    assertClean(rj, "all failure json");
  }

  {
    const fake = createFakeAdapters();
    const r = await run([...sendArgs, "--dry-run"], {
      cwd: ctx.dir,
      env,
      adapters: fake,
    });
    assert.equal(r.code, 0);
    assert.equal(r.out, "dry-run: bark#1, bark#2, telegram#1, ntfy#1, ntfy#2");
    assert.equal(r.err, "");
    assertClean(r, "all dry-run ordinary");
    assert.equal(fake.calls.length, 0);

    const rj = await run([...sendArgs, "--dry-run", "--json"], {
      cwd: ctx.dir,
      env,
      adapters: fake,
    });
    assert.equal(rj.code, 0);
    assert.equal(rj.err, "");
    assert.deepEqual(JSON.parse(rj.out), {
      mode: "dry-run",
      channel: "all",
      targets: ["bark#1", "bark#2", "telegram#1", "ntfy#1", "ntfy#2"],
    });
    assertClean(rj, "all dry-run json");
    assert.equal(fake.calls.length, 0);
  }

  {
    for (const args of [["doctor"], ["doctor", "--json"], ["doctor", "all"], ["doctor", "all", "--json"]]) {
      const fake = createFakeAdapters();
      const r = await run(args, { cwd: ctx.dir, env, adapters: fake });
      assert.equal(r.code, 0, args.join(" "));
      assertClean(r, args.join(" "));
      assert.equal(fake.calls.length, 0);
    }
  }

  {
    const localCases = [
      [
        "ntfy",
        SECRETS.body,
        "--title",
        SECRETS.title,
        "--click",
        SECRETS.url,
        "--priority",
        SECRETS.body,
        "--json",
      ],
      ["telegram", SECRETS.body, "--parse-mode", SECRETS.body, "--json"],
      ["bark", SECRETS.body, "--title", SECRETS.title, "--url", `ftp://${SECRETS.body}/x`, "--json"],
      ["bark", SECRETS.body, "--title", SECRETS.title, "--bogus", SECRETS.url],
      ["bark", SECRETS.body, `--bogus=${SECRETS.title}`],
      ["bark", SECRETS.body, "--title", SECRETS.title, "--url"],
      ["bark", "", "--json"],
    ];
    for (const args of localCases) {
      const fake = createFakeAdapters();
      const r = await run(args, { cwd: ctx.dir, env, adapters: fake });
      assert.equal(r.code, 2, args.join(" "));
      assertClean(r, `local error ${args.join(" ")}`);
      assert.equal(fake.calls.length, 0, args.join(" "));
      if (args.includes("--json")) {
        assert.equal(r.err, "");
        assert.equal(r.stdout.lines.length, 1);
        assert.equal(JSON.parse(r.out).error.code, "INVALID_INPUT");
      } else {
        assert.equal(r.out, "");
        assert.match(r.err, /^INVALID_INPUT: /);
      }
    }
  }

  {
    // 敏感正文经标准输入传入，参数错误时不得回显正文。
    const fake = createFakeAdapters();
    const r = await run(["ntfy", "-", "--priority", "BAD", "--json"], {
      cwd: ctx.dir,
      env,
      adapters: fake,
      stdin: SECRETS.body,
    });
    const error = expectJsonError(r, "INVALID_INPUT");
    assert.match(error.message, /priority/);
    assertClean(r, "stdin invalid input");
    assert.equal(fake.calls.length, 0);
  }

  {
    const configCases = [
      {
        args: ["bark", SECRETS.body, "--json"],
        env: {
          XDG_CONFIG_HOME: ctx.xdg,
          BARK_SERVER: "https://api.day.app",
          BARK_KEYS: `["${SECRETS.barkKey1}"`,
        },
        pattern: /BARK_KEYS/,
      },
      {
        args: ["ntfy", SECRETS.body, "--json"],
        env: {
          XDG_CONFIG_HOME: ctx.xdg,
          NTFY_SERVERS: JSON.stringify([
            { baseUrl: SECRETS.ntfyBase, token: SECRETS.ntfyToken },
          ]),
        },
        pattern: /NTFY_SERVERS\[0\]/,
      },
      {
        args: ["bark", SECRETS.body, "--json"],
        env: {
          XDG_CONFIG_HOME: ctx.xdg,
          BARK_SERVER: `https://user:${SECRETS.barkKey1}@api.day.app`,
          BARK_KEYS: '["k"]',
        },
        pattern: /BARK_SERVER/,
      },
      {
        args: ["telegram", SECRETS.body, "--json"],
        env: {
          XDG_CONFIG_HOME: ctx.xdg,
          TELEGRAM_BOT_TOKEN: SECRETS.tgToken,
          TELEGRAM_CHAT_ID: "-1 2",
        },
        pattern: /TELEGRAM_CHAT_ID/,
      },
      {
        args: ["doctor", "--json"],
        env: {
          XDG_CONFIG_HOME: ctx.xdg,
          BARK_SERVER: "https://api.day.app",
          BARK_KEYS: `["${SECRETS.barkKey1}`,
        },
        pattern: /BARK_KEYS/,
      },
      {
        args: ["doctor", "--json"],
        env: {
          XDG_CONFIG_HOME: ctx.xdg,
          NTFY_SERVERS: JSON.stringify([
            { baseUrl: SECRETS.ntfyBase, token: SECRETS.ntfyToken },
          ]),
        },
        pattern: /NTFY_SERVERS/,
      },
    ];
    for (const item of configCases) {
      const fake = createFakeAdapters();
      const r = await run(item.args, { cwd: ctx.dir, env: item.env, adapters: fake });
      const error = expectJsonError(r, "CONFIG");
      assert.match(error.message, item.pattern, item.args.join(" "));
      assertClean(r, `config error ${item.args.join(" ")}`);
      assert.equal(fake.calls.length, 0);
    }
  }
});
