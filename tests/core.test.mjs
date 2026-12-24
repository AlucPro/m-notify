import assert from "node:assert/strict";
import { createRequire } from "node:module";
import test from "node:test";

import {
  NotifyError,
  createEngineFromDrafts,
  createFakeAdapters,
  createNotifierWithAdapters,
  draftsFromEnvValues,
  validateSendInput
} from "../dist/esm/core/index.js";

const BARK_ENV = {
  BARK_SERVER: "https://api.day.app",
  BARK_KEYS: '["key-a","key-b"]'
};
const TELEGRAM_ENV = {
  TELEGRAM_BOT_TOKEN: "123:test-token",
  TELEGRAM_CHAT_ID: "-100456"
};
const NTFY_ENV = {
  NTFY_SERVERS: '[{"baseUrl":"https://ntfy.sh","topic":"topic_a"},{"baseUrl":"https://ntfy.example.org/","topic":"topic_b","token":"tk"}]'
};

function fullEnv(extra = {}) {
  return { ...BARK_ENV, ...TELEGRAM_ENV, ...NTFY_ENV, ...extra };
}

function engine(env, fake, options = {}) {
  return createEngineFromDrafts(draftsFromEnvValues(env), { adapters: fake, ...options });
}

test("draftsFromEnvValues keeps declared channels independent and reports invalid JSON", () => {
  const drafts = draftsFromEnvValues({ BARK_KEYS: '["k"]', NTFY_SERVERS: "{oops" });
  assert.equal(drafts.bark.declared, true);
  assert.equal(drafts.telegram.declared, false);
  assert.equal(drafts.ntfy.declared, true);
  assert.equal(drafts.ntfy.parseError, "NTFY_SERVERS 不是有效的 JSON");

  const fake = createFakeAdapters();
  const doctor = engine({ NTFY_SERVERS: "{oops" }, fake).doctor("ntfy");
  assert.equal(doctor.ok, false);
  assert.equal(doctor.channels[0].ok, false);
  assert.equal(doctor.channels[0].error.code, "CONFIG");
  assert.match(doctor.channels[0].error.message, /不是有效的 JSON/);
  assert.equal(fake.calls.length, 0);
});

test("validateSendInput rejects unrelated options for single channels and accepts them for all", () => {
  assert.throws(
    () => validateSendInput({ channel: "bark", message: "hi", priority: "high" }),
    (error) => error instanceof NotifyError && error.code === "INVALID_INPUT" && /priority/.test(error.message)
  );
  assert.throws(
    () => validateSendInput({ channel: "ntfy", message: "hi", url: "https://example.org" }),
    (error) => error instanceof NotifyError && /不适用于渠道 ntfy/.test(error.message)
  );
  assert.throws(
    () => validateSendInput({ channel: "bark", message: "hi", mystery: true }),
    (error) => error instanceof NotifyError && /不支持的参数: mystery/.test(error.message)
  );

  const all = validateSendInput({
    channel: "all",
    message: "hi",
    title: " CI ",
    url: "https://example.org/log",
    group: "deploy",
    parseMode: "HTML",
    priority: "high",
    tags: [" build ", "", "success"],
    click: "https://example.org/status",
    delay: "30m",
    markdown: true
  });
  assert.equal(all.title, "CI");
  assert.equal(all.priority, 4);
  assert.deepEqual(all.tags, ["build", "success"]);
  assert.equal(all.markdown, true);
});

test("validateSendInput normalizes priorities, tags, delay and rejects invalid values", () => {
  const base = { channel: "ntfy", message: "hello" };
  assert.equal(validateSendInput({ ...base, priority: "min" }).priority, 1);
  assert.equal(validateSendInput({ ...base, priority: "urgent" }).priority, 5);
  assert.equal(validateSendInput({ ...base, priority: "max" }).priority, 5);
  assert.equal(validateSendInput({ ...base, priority: "4" }).priority, 4);
  assert.equal(validateSendInput({ ...base, priority: 3 }).priority, 3);

  for (const priority of ["0", "6", "2.5", "none", 0, 6, null]) {
    assert.throws(() => validateSendInput({ ...base, priority }), /priority/);
  }
  for (const delay of ["0m", "30", "1.5h", "30d", "m", "", null]) {
    assert.throws(() => validateSendInput({ ...base, delay }), /delay/);
  }
  assert.throws(() => validateSendInput({ ...base, tags: [] }), /tags/);
  assert.throws(() => validateSendInput({ ...base, tags: ["", "  "] }), /tags/);
  assert.throws(() => validateSendInput({ ...base, tags: "a,b" }), /tags/);
  assert.throws(() => validateSendInput({ ...base, markdown: "yes" }), /markdown/);
  assert.throws(() => validateSendInput({ ...base, message: "   " }), /正文不能为空/);
  assert.throws(() => validateSendInput({ ...base, title: "" }), /title/);
  assert.throws(() => validateSendInput({ ...base, click: "ftp://example.org" }), /click/);
  assert.throws(() => validateSendInput({ ...base, channel: "email" }), /不支持的渠道: email/);
});

test("Bark targets map to bark#1..n in config order and report per-target failures", async () => {
  const fake = createFakeAdapters({
    bark: [{ success: true }, { success: false, code: "TIMEOUT", message: "请求超时" }]
  });
  const notifier = createNotifierWithAdapters(
    {
      bark: { serverUrl: "https://api.day.app", keys: ["key-a", "key-b"] },
      timeout: 1234
    },
    fake
  );
  const report = await notifier.send({
    channel: "bark",
    message: "构建成功",
    title: "CI",
    url: "https://example.org/logs",
    group: "deploy"
  });
  assert.equal(fake.calls.length, 1);
  assert.equal(fake.calls[0].channel, "bark");
  assert.equal(fake.calls[0].timeout, 1234);
  assert.deepEqual(fake.calls[0].message, {
    title: "CI",
    body: "构建成功",
    url: "https://example.org/logs",
    group: "deploy"
  });
  assert.deepEqual(report, {
    channel: "bark",
    totalCount: 2,
    successCount: 1,
    failures: [{ target: "bark#2", code: "TIMEOUT", message: "请求超时" }],
    results: [
      { target: "bark#1", success: true },
      { target: "bark#2", success: false, code: "TIMEOUT", message: "请求超时" }
    ]
  });
});

test("all runs Bark, Telegram, ntfy in order and routes channel-specific options", async () => {
  const fake = createFakeAdapters();
  const report = await engine(fullEnv(), fake, { timeout: 2500 }).send({
    channel: "all",
    message: "上线完成",
    title: "CI",
    url: "https://example.org/log",
    group: "deploy",
    parseMode: "MarkdownV2",
    priority: 5,
    tags: ["rocket"],
    click: "https://example.org/status",
    delay: "1h",
    markdown: true
  });

  assert.deepEqual(
    fake.calls.map((call) => call.channel),
    ["bark", "telegram", "ntfy"]
  );
  assert.equal(fake.calls[0].message.group, "deploy");
  assert.equal(fake.calls[0].message.url, "https://example.org/log");
  assert.equal(fake.calls[0].message.priority, undefined);
  assert.deepEqual(fake.calls[1].message, {
    title: "CI",
    body: "上线完成",
    url: "https://example.org/log",
    parseMode: "MarkdownV2"
  });
  assert.deepEqual(fake.calls[2].message, {
    title: "CI",
    body: "上线完成",
    priority: 5,
    tags: ["rocket"],
    click: "https://example.org/status",
    delay: "1h",
    markdown: true
  });
  assert.equal(fake.calls[0].timeout, 2500);
  assert.deepEqual(report.targetIds ?? report.results.map((r) => r.target), [
    "bark#1",
    "bark#2",
    "telegram#1",
    "ntfy#1",
    "ntfy#2"
  ]);
  assert.equal(report.totalCount, 5);
  assert.equal(report.successCount, 5);
  assert.deepEqual(report.failures, []);
});

test("all reports 4/5 when one target times out, and missing channel continues with CONFIG", async () => {
  const fake = createFakeAdapters({
    ntfy: [{ success: true }, { success: false, code: "TIMEOUT", message: "请求超时" }]
  });
  const report = await engine(fullEnv(), fake).send({ channel: "all", message: "提醒" });
  assert.equal(report.channel, "all");
  assert.equal(report.successCount, 4);
  assert.equal(report.totalCount, 5);
  assert.deepEqual(report.failures, [
    { target: "ntfy#2", code: "TIMEOUT", message: "请求超时" }
  ]);

  const missingTelegram = { ...BARK_ENV, ...NTFY_ENV };
  const fake2 = createFakeAdapters();
  const report2 = await engine(missingTelegram, fake2).send({ channel: "all", message: "提醒" });
  assert.deepEqual(fake2.calls.map((call) => call.channel), ["bark", "ntfy"]);
  assert.equal(report2.totalCount, 5);
  assert.equal(report2.successCount, 4);
  assert.equal(report2.failures.length, 1);
  assert.equal(report2.failures[0].target, "telegram");
  assert.equal(report2.failures[0].code, "CONFIG");
  assert.match(report2.failures[0].message, /TELEGRAM_BOT_TOKEN/);
  assert.deepEqual(
    report2.results.map((result) => result.target),
    ["bark#1", "bark#2", "telegram", "ntfy#1", "ntfy#2"]
  );

  // Missing Bark: Telegram + ntfy continue; Bark config failure is marked by channel name.
  const missingBark = { ...TELEGRAM_ENV, ...NTFY_ENV };
  const fake3 = createFakeAdapters();
  const report3 = await engine(missingBark, fake3).send({ channel: "all", message: "提醒" });
  assert.deepEqual(fake3.calls.map((call) => call.channel), ["telegram", "ntfy"]);
  assert.equal(report3.totalCount, 4);
  assert.equal(report3.successCount, 3);
  assert.equal(report3.failures.length, 1);
  assert.equal(report3.failures[0].target, "bark");
  assert.equal(report3.failures[0].code, "CONFIG");
  assert.deepEqual(
    report3.results.map((result) => result.target),
    ["bark", "telegram#1", "ntfy#1", "ntfy#2"]
  );

  // Missing ntfy: Bark + Telegram continue; ntfy config failure is marked by channel name.
  const missingNtfy = { ...BARK_ENV, ...TELEGRAM_ENV };
  const fake4 = createFakeAdapters();
  const report4 = await engine(missingNtfy, fake4).send({ channel: "all", message: "提醒" });
  assert.deepEqual(fake4.calls.map((call) => call.channel), ["bark", "telegram"]);
  assert.equal(report4.totalCount, 4);
  assert.equal(report4.successCount, 3);
  assert.equal(report4.failures.length, 1);
  assert.equal(report4.failures[0].target, "ntfy");
  assert.equal(report4.failures[0].code, "CONFIG");
  assert.deepEqual(
    report4.results.map((result) => result.target),
    ["bark#1", "bark#2", "telegram#1", "ntfy"]
  );
});

test("single channel config and validation errors throw NotifyError before any send", async () => {
  for (const [env, channel, pattern] of [
    [{ BARK_SERVER: "https://api.day.app", BARK_KEYS: "[]" }, "bark", /BARK_KEYS/],
    [{ BARK_SERVER: "https://api.day.app", BARK_KEYS: '["ok",""]' }, "bark", /BARK_KEYS\[1\]/],
    [{ ...TELEGRAM_ENV, TELEGRAM_BOT_TOKEN: "" }, "telegram", /TELEGRAM_BOT_TOKEN/],
    [{ ...TELEGRAM_ENV, TELEGRAM_CHAT_ID: "" }, "telegram", /TELEGRAM_CHAT_ID/],
    [{ ...TELEGRAM_ENV, TELEGRAM_PARSE_MODE: "Markdown" }, "telegram", /TELEGRAM_PARSE_MODE/],
    [{ BARK_SERVER: "https://user:pass@api.day.app", BARK_KEYS: '["k"]' }, "bark", /BARK_SERVER/],
    [{ BARK_SERVER: "https://api.day.app?x=1", BARK_KEYS: '["k"]' }, "bark", /BARK_SERVER/],
    [{ NTFY_SERVERS: '[{"baseUrl":"https://ntfy.sh","topic":"a"},{"baseUrl":"ftp://x","topic":"b"}]' }, "ntfy", /NTFY_SERVERS\[1\]\.baseUrl/],
    [{ NTFY_SERVERS: "[]" }, "ntfy", /NTFY_SERVERS/],
    [{ NTFY_SERVERS: 'not json' }, "ntfy", /不是有效的 JSON/]
  ]) {
    const fake = createFakeAdapters();
    await assert.rejects(
      () => engine(env, fake).send({ channel, message: "hi" }),
      (error) => {
        assert.ok(error instanceof NotifyError);
        assert.equal(error.code, "CONFIG");
        assert.match(error.message, pattern);
        return true;
      }
    );
    assert.equal(fake.calls.length, 0);
  }

  const fake = createFakeAdapters();
  await assert.rejects(
    () => engine(fullEnv(), fake).send({ channel: "bark", message: "hi", priority: "high" }),
    (error) => error instanceof NotifyError && error.code === "INVALID_INPUT"
  );
  await assert.rejects(
    () => engine(fullEnv(), fake).send({ channel: "bark", message: "   " }),
    (error) => error instanceof NotifyError && error.code === "INVALID_INPUT"
  );
  assert.equal(fake.calls.length, 0);
});

test("dry-run and doctor validate without any adapter or network call", async () => {
  const fake = createFakeAdapters();
  const valid = engine(fullEnv(), fake);

  const dry = valid.dryRun({ channel: "all", message: "提醒", priority: "high" });
  assert.deepEqual(dry, {
    mode: "dry-run",
    channel: "all",
    targets: ["bark#1", "bark#2", "telegram#1", "ntfy#1", "ntfy#2"]
  });
  assert.equal(fake.calls.length, 0);

  const doctor = valid.doctor();
  assert.equal(doctor.mode, "doctor");
  assert.equal(doctor.ok, true);
  assert.deepEqual(
    doctor.channels.map((channel) => [channel.channel, channel.targetCount]),
    [["bark", 2], ["telegram", 1], ["ntfy", 2]]
  );
  assert.deepEqual(doctor.targets, ["bark#1", "bark#2", "telegram#1", "ntfy#1", "ntfy#2"]);

  const partial = engine({ ...BARK_ENV }, fake);
  assert.equal(partial.doctor().channels.length, 1);
  assert.equal(partial.doctor().channels[0].channel, "bark");
  assert.throws(() => engine({}, fake).doctor(), (error) => error.code === "CONFIG");
  const doctorAll = partial.doctor("all");
  assert.equal(doctorAll.ok, false);
  assert.deepEqual(
    doctorAll.channels.map((channel) => [channel.channel, channel.ok]),
    [["bark", true], ["telegram", false], ["ntfy", false]]
  );
  assert.deepEqual(doctorAll.targets, ["bark#1", "bark#2"]);
  assert.throws(
    () => partial.dryRun({ channel: "all", message: "hi" }),
    (error) => error.code === "CONFIG" && /telegram/.test(error.message) && /ntfy/.test(error.message)
  );
  assert.equal(fake.calls.length, 0);
});

test("SDK rejects malformed config and invalid timeout with NotifyError codes", async () => {
  assert.throws(
    () => createNotifierWithAdapters(null, createFakeAdapters()),
    (error) => error instanceof NotifyError && error.code === "INVALID_INPUT"
  );
  const fake = createFakeAdapters();
  const notifier = createNotifierWithAdapters({ ntfy: { servers: [] }, timeout: 10 }, fake);
  await assert.rejects(
    () => notifier.send({ channel: "ntfy", message: "hi" }),
    (error) => error instanceof NotifyError && error.code === "CONFIG"
  );
  assert.equal(fake.calls.length, 0);

  for (const timeout of [0, -1, 1.5, NaN, Infinity, 2147483648]) {
    const badTimeout = createNotifierWithAdapters(
      { ntfy: { servers: [{ baseUrl: "https://ntfy.sh", topic: "topic" }] }, timeout },
      fake
    );
    await assert.rejects(
      () => badTimeout.send({ channel: "ntfy", message: "hi" }),
      (error) =>
        error instanceof NotifyError &&
        error.code === "INVALID_INPUT" &&
        /timeout/.test(error.message) &&
        /2147483647/.test(error.message),
      `timeout=${String(timeout)} must be rejected`
    );
  }
  assert.equal(fake.calls.length, 0);

  // Node setTimeout's maximum delay (2^31 - 1 ms) is accepted, not treated as invalid.
  const maxFake = createFakeAdapters();
  const maxNotifier = createNotifierWithAdapters(
    { ntfy: { servers: [{ baseUrl: "https://ntfy.sh", topic: "topic" }] }, timeout: 2147483647 },
    maxFake
  );
  const maxReport = await maxNotifier.send({ channel: "ntfy", message: "hi" });
  assert.equal(maxReport.successCount, 1);
  assert.equal(maxFake.calls[0].timeout, 2147483647);
});

test("built CommonJS entry exposes the same public surface", () => {
  const require = createRequire(import.meta.url);
  const cjs = require("../dist/cjs/index.js");
  assert.equal(typeof cjs.createNotifier, "function");
  assert.equal(typeof cjs.NotifyError, "function");
  const error = new cjs.NotifyError("CONFIG", "缺少 BARK_KEYS");
  assert.equal(error.name, "NotifyError");
  assert.equal(error.code, "CONFIG");
  assert.ok(error instanceof cjs.NotifyError);
});
