import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

import { createNotifier } from "../dist/esm/index.js";
import { runCli as runCliInProcess } from "../dist/esm/cli/index.js";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const binPath = path.join(root, "bin", "m-notify.js");

async function startServer(handler) {
  const requests = [];
  const sockets = new Set();
  const server = http.createServer((request, response) => {
    const chunks = [];
    request.on("data", (chunk) => chunks.push(chunk));
    request.on("end", () => {
      const body = Buffer.concat(chunks).toString("utf8");
      let json;
      try {
        json = JSON.parse(body);
      } catch {
        json = undefined;
      }
      const record = { method: request.method, url: request.url, headers: request.headers, body, json };
      requests.push(record);
      response.on("error", () => undefined);
      let handled = false;
      if (handler) {
        handled = handler(record, response, request) === true;
      }
      if (!handled && !response.writableEnded) {
        response.writeHead(200, { "content-type": "application/json" });
        response.end('{"code":200,"ok":true}');
      }
    });
  });
  server.on("connection", (socket) => {
    sockets.add(socket);
    socket.on("close", () => sockets.delete(socket));
  });
  await new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", resolve);
  });
  const address = server.address();
  return {
    baseUrl: `http://127.0.0.1:${address.port}`,
    requests,
    async close() {
      for (const socket of sockets) {
        socket.destroy();
      }
      await new Promise((resolve) => server.close(() => resolve()));
    }
  };
}

function tempDir() {
  return mkdtempSync(path.join(os.tmpdir(), "m-notify-integration-"));
}

function cleanEnv(dir) {
  const env = {
    ...process.env,
    HOME: dir,
    XDG_CONFIG_HOME: path.join(dir, "xdg")
  };
  for (const key of [
    "BARK_SERVER",
    "BARK_KEYS",
    "TELEGRAM_BOT_TOKEN",
    "TELEGRAM_CHAT_ID",
    "TELEGRAM_PARSE_MODE",
    "NTFY_SERVERS",
    "M_NOTIFY_CONFIG"
  ]) {
    delete env[key];
  }
  return env;
}

function runCli(args, { cwd, env, input } = {}) {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [binPath, ...args], {
      cwd,
      env,
      stdio: ["pipe", "pipe", "pipe"]
    });
    let stdout = "";
    let stderr = "";
    child.stdout.on("data", (chunk) => {
      stdout += chunk;
    });
    child.stderr.on("data", (chunk) => {
      stderr += chunk;
    });
    child.on("error", reject);
    child.on("close", (code) => resolve({ code, stdout, stderr }));
    child.stdin.end(input ?? "");
  });
}

function findNtfyRequest(requests, topic) {
  const found = requests.find((request) => request.json?.topic === topic);
  assert.ok(found, `missing ntfy request for topic ${topic}`);
  return found;
}

test("SDK all through real adapters: 2 Bark + 1 Telegram + 2 ntfy, one timeout => 4/5", async () => {
  const server = await startServer((record, response) => {
    if (record.url === "/bark/push" && record.json?.device_key === "key-slow") {
      const timer = setTimeout(() => {
        if (!response.writableEnded) {
          response.writeHead(200, { "content-type": "application/json" });
          response.end('{"code":200}');
        }
      }, 800);
      response.on("close", () => clearTimeout(timer));
      return true;
    }
    if (record.url.startsWith("/tg/")) {
      response.writeHead(200, { "content-type": "application/json" });
      response.end('{"ok":true,"result":{"message_id":1}}');
      return true;
    }
    if (record.url.startsWith("/ntfy-")) {
      response.writeHead(200, { "content-type": "application/json" });
      response.end('{"id":"n1"}');
      return true;
    }
    return false;
  });

  try {
    const localFetch = (url, init) =>
      globalThis.fetch(String(url).replace("https://api.telegram.org", `${server.baseUrl}/tg`), init);
    const notifier = createNotifier({
      bark: { serverUrl: `${server.baseUrl}/bark`, keys: ["key-fast", "key-slow"] },
      telegram: {
        botToken: "123:secret-bot-token",
        chatId: "-1009876543210",
        parseMode: "HTML"
      },
      ntfy: {
        servers: [
          {
            baseUrl: `${server.baseUrl}/ntfy-one`,
            topic: "secret_topic_one",
            token: "secret-ntfy-token"
          },
          { baseUrl: `${server.baseUrl}/ntfy-two`, topic: "secret_topic_two" }
        ]
      },
      timeout: 160,
      fetch: localFetch
    });

    const report = await notifier.send({
      channel: "all",
      message: "上线完成 <b>成功</b>",
      title: "C&I <ops>",
      url: "https://example.org/log",
      group: "deploy",
      priority: "urgent",
      tags: ["build", "ok"],
      click: "https://example.org/status",
      delay: "30m",
      markdown: true
    });

    assert.equal(report.channel, "all");
    assert.equal(report.totalCount, 5);
    assert.equal(report.successCount, 4);
    assert.deepEqual(report.failures, [
      { target: "bark#2", code: "TIMEOUT", message: "请求超时" }
    ]);
    assert.deepEqual(
      report.results.map((result) => [result.target, result.success]),
      [
        ["bark#1", true],
        ["bark#2", false],
        ["telegram#1", true],
        ["ntfy#1", true],
        ["ntfy#2", true]
      ]
    );

    const serialized = JSON.stringify(report);
    for (const secret of [
      "secret-bot-token",
      "-1009876543210",
      "secret_topic_one",
      "secret_topic_two",
      "secret-ntfy-token",
      "key-fast",
      "key-slow",
      "上线完成",
      "C&I <ops>"
    ]) {
      assert.ok(!serialized.includes(secret), `report must not leak ${secret}`);
    }

    const barkRequests = server.requests.filter((request) => request.url === "/bark/push");
    assert.equal(barkRequests.length, 2);
    const fastBark = barkRequests.find((request) => request.json.device_key === "key-fast");
    const slowBark = barkRequests.find((request) => request.json.device_key === "key-slow");
    assert.ok(fastBark && slowBark);
    assert.equal(fastBark.json.title, "C&I <ops>");
    assert.equal(fastBark.json.body, "上线完成 <b>成功</b>");
    assert.equal(fastBark.json.url, "https://example.org/log");
    assert.equal(fastBark.json.group, "deploy");

    const telegramRequests = server.requests.filter((request) => request.url.startsWith("/tg/"));
    assert.equal(telegramRequests.length, 1);
    const telegram = telegramRequests[0];
    assert.match(telegram.url, /^\/tg\/bot123:secret-bot-token\/sendMessage$/);
    assert.equal(telegram.headers["content-type"], "application/json");
    assert.deepEqual(telegram.json, {
      chat_id: "-1009876543210",
      text: "C&amp;I &lt;ops&gt;\n上线完成 <b>成功</b>",
      parse_mode: "HTML",
      reply_markup: {
        inline_keyboard: [[{ text: "Open", url: "https://example.org/log" }]]
      }
    });

    const ntfyOne = findNtfyRequest(server.requests, "secret_topic_one");
    assert.equal(ntfyOne.url, "/ntfy-one/");
    assert.equal(ntfyOne.headers.authorization, "Bearer secret-ntfy-token");
    assert.deepEqual(ntfyOne.json, {
      topic: "secret_topic_one",
      message: "上线完成 <b>成功</b>",
      title: "C&I <ops>",
      priority: 5,
      tags: ["build", "ok"],
      click: "https://example.org/status",
      delay: "30m",
      markdown: true
    });
    const ntfyTwo = findNtfyRequest(server.requests, "secret_topic_two");
    assert.equal(ntfyTwo.url, "/ntfy-two/");
    assert.equal(ntfyTwo.headers.authorization, undefined);
  } finally {
    await server.close();
  }
});

test("single ntfy and all ntfy use identical priority/tags/click/delay/markdown/title/body; Telegram HTML + Bark group verified", async () => {
  const server = await startServer((record, response) => {
    if (record.url.startsWith("/tg/")) {
      response.writeHead(200, { "content-type": "application/json" });
      response.end('{"ok":true}');
      return true;
    }
    return false;
  });
  try {
    const localFetch = (url, init) =>
      globalThis.fetch(String(url).replace("https://api.telegram.org", `${server.baseUrl}/tg`), init);
    const config = {
      bark: { serverUrl: `${server.baseUrl}/bark`, keys: ["group-key"] },
      telegram: { botToken: "123:token", chatId: "-42" },
      ntfy: {
        servers: [{ baseUrl: `${server.baseUrl}/ntfy`, topic: "parity_topic" }]
      },
      timeout: 2000,
      fetch: localFetch
    };
    const notifier = createNotifier(config);
    const ntfyOptions = {
      title: "服务 & 告警",
      message: "中文正文 **markdown** <tag>",
      priority: "high",
      tags: ["warning", "server"],
      click: "https://example.org/status",
      delay: "30m",
      markdown: true
    };

    const singleReport = await notifier.send({ channel: "ntfy", ...ntfyOptions });
    assert.equal(singleReport.successCount, 1);
    const single = findNtfyRequest(server.requests, "parity_topic");
    assert.equal(single.url, "/ntfy/");
    assert.equal(single.headers.authorization, undefined);

    server.requests.length = 0;
    const allReport = await notifier.send({
      channel: "all",
      ...ntfyOptions,
      url: "https://example.org/log",
      group: "ops-group",
      parseMode: "HTML"
    });
    assert.equal(allReport.totalCount, 3);
    assert.equal(allReport.successCount, 3);
    const allNtfy = findNtfyRequest(server.requests, "parity_topic");
    for (const field of ["title", "message", "priority", "tags", "click", "delay", "markdown"]) {
      assert.deepEqual(allNtfy.json[field], single.json[field], `ntfy ${field} differs between single and all`);
    }
    assert.equal(single.json.priority, 4);
    for (const field of ["title", "message", "tags", "click", "delay", "markdown"]) {
      assert.deepEqual(single.json[field], ntfyOptions[field], `ntfy ${field} was not forwarded`);
    }

    const bark = server.requests.find((request) => request.url === "/bark/push");
    assert.equal(bark.json.group, "ops-group");
    assert.equal(bark.json.url, "https://example.org/log");
    assert.equal(bark.json.title, "服务 & 告警");
    assert.equal(bark.json.body, "中文正文 **markdown** <tag>");

    const telegram = server.requests.find((request) => request.url.startsWith("/tg/"));
    assert.equal(telegram.json.parse_mode, "HTML");
    assert.equal(telegram.json.text, "服务 &amp; 告警\n中文正文 **markdown** <tag>");
    assert.deepEqual(telegram.json.reply_markup, {
      inline_keyboard: [[{ text: "Open", url: "https://example.org/log" }]]
    });
  } finally {
    await server.close();
  }
});

test("Telegram plain text and MarkdownV2 through real SDK; MarkdownV2 escapes default and custom titles, body stays raw", async () => {
  const captured = [];
  const fetchStub = async (url, init) => {
    captured.push({ url, body: JSON.parse(init.body) });
    return { ok: true, status: 200, json: async () => ({ ok: true }) };
  };
  const notifier = createNotifier({
    telegram: { botToken: "123:token", chatId: "-1001" },
    timeout: 1000,
    fetch: fetchStub
  });

  const plain = await notifier.send({ channel: "telegram", message: "hello <world>" });
  assert.equal(plain.successCount, 1);
  assert.equal(captured.at(-1).body.parse_mode, undefined);
  assert.equal(captured.at(-1).body.text, "m-notify\nhello <world>");
  assert.equal(captured.at(-1).body.chat_id, "-1001");

  const mdDefault = await notifier.send({
    channel: "telegram",
    message: "*bold* _italic_ [link](https://example.org)",
    parseMode: "MarkdownV2"
  });
  assert.equal(mdDefault.successCount, 1);
  assert.equal(captured.at(-1).body.parse_mode, "MarkdownV2");
  assert.equal(captured.at(-1).body.text, "m\\-notify\n*bold* _italic_ [link](https://example.org)");

  const mdCustom = await notifier.send({
    channel: "telegram",
    message: "正文 . !",
    title: "C_I [ops] (1)",
    parseMode: "MarkdownV2"
  });
  assert.equal(mdCustom.successCount, 1);
  assert.equal(captured.at(-1).body.text, "C\\_I \\[ops\\] \\(1\\)\n正文 . !");
});

test("CLI all with Telegram config missing sends remaining four targets, records CONFIG, exits 1", async () => {
  const server = await startServer((record) => {
    if (record.url.startsWith("/ntfy-")) {
      return false;
    }
    return false;
  });
  const dir = tempDir();
  try {
    const configPath = path.join(dir, "all.env");
    writeFileSync(
      configPath,
      [
        `BARK_SERVER=${server.baseUrl}/bark`,
        'BARK_KEYS=\'["cli-key-1","cli-key-2"]\'',
        `NTFY_SERVERS='[{"baseUrl":"${server.baseUrl}/ntfy-cli-1","topic":"cli_topic_one"},{"baseUrl":"${server.baseUrl}/ntfy-cli-2","topic":"cli_topic_two"}]'`
      ].join("\n") + "\n"
    );
    const env = { ...cleanEnv(dir), M_NOTIFY_CONFIG: configPath };
    const result = await runCli(["all", "上线完成", "--title", "CI", "--json", "--timeout", "3000"], {
      cwd: dir,
      env
    });
    assert.equal(result.code, 1);
    assert.equal(result.stderr, "");
    const report = JSON.parse(result.stdout);
    assert.equal(report.channel, "all");
    assert.equal(report.totalCount, 5);
    assert.equal(report.successCount, 4);
    assert.equal(report.failures.length, 1);
    assert.equal(report.failures[0].target, "telegram");
    assert.equal(report.failures[0].code, "CONFIG");
    assert.deepEqual(
      report.results.map((item) => item.target),
      ["bark#1", "bark#2", "telegram", "ntfy#1", "ntfy#2"]
    );
    assert.equal(server.requests.length, 4);
    assert.equal(server.requests.filter((request) => request.url === "/bark/push").length, 2);
    assert.equal(server.requests.filter((request) => request.url.startsWith("/ntfy-cli-")).length, 2);
    assert.ok(server.requests.every((request) => request.json.title === "CI"));
    assert.ok(server.requests.every((request) => request.json.body === "上线完成" || request.json.message === "上线完成"));
    for (const secret of ["cli-key-1", "cli-key-2", "cli_topic_one", "cli_topic_two", "上线完成"]) {
      assert.ok(!result.stdout.includes(secret), `JSON output leaked ${secret}`);
    }
  } finally {
    await server.close();
    rmSync(dir, { recursive: true, force: true });
  }
});

test("CLI normal mode prints summary to stdout and failure detail to stderr; stdin body and --json also work", async () => {
  const server = await startServer((record, response) => {
    if (record.url === "/ntfy-bad/") {
      response.writeHead(503, { "content-type": "text/plain" });
      response.end("upstream secret raw response body");
      return true;
    }
    return false;
  });
  const dir = tempDir();
  try {
    const partialConfig = path.join(dir, "partial.env");
    writeFileSync(
      partialConfig,
      `NTFY_SERVERS='[{"baseUrl":"${server.baseUrl}/ntfy-good","topic":"good_topic"},{"baseUrl":"${server.baseUrl}/ntfy-bad","topic":"bad_topic"}]'\n`
    );
    const env = cleanEnv(dir);
    const normal = await runCli(["ntfy", "服务异常", "--title", "告警", "--config", partialConfig], {
      cwd: dir,
      env
    });
    assert.equal(normal.code, 1);
    assert.equal(normal.stdout.trim(), "ntfy 1/2");
    assert.match(normal.stderr, /^ntfy#2 HTTP HTTP 503$/m);
    assert.ok(!normal.stdout.includes("服务异常"));
    assert.ok(!normal.stderr.includes("服务异常"));
    assert.ok(!normal.stdout.includes("upstream secret"));
    assert.ok(!normal.stderr.includes("upstream secret"));
    assert.equal(server.requests.length, 2);

    server.requests.length = 0;
    const stdinConfig = path.join(dir, "stdin.env");
    writeFileSync(
      stdinConfig,
      `NTFY_SERVERS='[{"baseUrl":"${server.baseUrl}/ntfy-good","topic":"stdin_topic"}]'\n`
    );
    const stdinResult = await runCli(
      ["ntfy", "-", "--title", "标准输入", "--config", stdinConfig, "--json"],
      { cwd: dir, env, input: "来自标准输入的正文 🚀" }
    );
    assert.equal(stdinResult.code, 0);
    assert.equal(stdinResult.stderr, "");
    const report = JSON.parse(stdinResult.stdout);
    assert.equal(report.successCount, 1);
    assert.equal(server.requests.length, 1);
    assert.deepEqual(server.requests[0].json, {
      topic: "stdin_topic",
      message: "来自标准输入的正文 🚀",
      title: "标准输入"
    });
  } finally {
    await server.close();
    rmSync(dir, { recursive: true, force: true });
  }
});

test("CLI doctor and dry-run against real config make zero requests; single missing config is a JSON CONFIG error with exit 2", async () => {
  const server = await startServer();
  const dir = tempDir();
  try {
    const configPath = path.join(dir, "notify.env");
    writeFileSync(
      configPath,
      `NTFY_SERVERS='[{"baseUrl":"${server.baseUrl}/ntfy","topic":"dry_topic"}]'\n`
    );
    const env = cleanEnv(dir);

    const doctor = await runCli(["doctor", "ntfy", "--config", configPath, "--json"], { cwd: dir, env });
    assert.equal(doctor.code, 0);
    const doctorJson = JSON.parse(doctor.stdout);
    assert.equal(doctorJson.mode, "doctor");
    assert.deepEqual(doctorJson.targets, ["ntfy#1"]);
    assert.equal(doctorJson.channels[0].targetCount, 1);

    const dryRun = await runCli(["ntfy", "预演正文", "--title", "Dry", "--config", configPath, "--dry-run", "--json"], {
      cwd: dir,
      env
    });
    assert.equal(dryRun.code, 0);
    assert.deepEqual(JSON.parse(dryRun.stdout), {
      mode: "dry-run",
      channel: "ntfy",
      targets: ["ntfy#1"]
    });
    assert.equal(server.requests.length, 0, "doctor and dry-run must not send requests");

    const missing = await runCli(["bark", "hello", "--config", configPath, "--json"], { cwd: dir, env });
    assert.equal(missing.code, 2);
    assert.equal(missing.stderr, "");
    const error = JSON.parse(missing.stdout).error;
    assert.equal(error.code, "CONFIG");
    assert.match(error.message, /BARK/);
    assert.equal(server.requests.length, 0);
  } finally {
    await server.close();
    rmSync(dir, { recursive: true, force: true });
  }
});

test("CLI (runCli with real adapters) all two Bark + one Telegram + two ntfy, one timeout => 4/5 and exit 1", async () => {
  const server = await startServer((record, response) => {
    if (record.url === "/bark/push" && record.json?.device_key === "slow-key") {
      const timer = setTimeout(() => {
        if (!response.writableEnded) {
          response.writeHead(200, { "content-type": "application/json" });
          response.end('{"code":200}');
        }
      }, 800);
      response.on("close", () => clearTimeout(timer));
      return true;
    }
    if (record.url.startsWith("/tg/")) {
      response.writeHead(200, { "content-type": "application/json" });
      response.end('{"ok":true}');
      return true;
    }
    return false;
  });
  const dir = tempDir();
  try {
    const localFetch = (url, init) =>
      globalThis.fetch(String(url).replace("https://api.telegram.org", `${server.baseUrl}/tg`), init);
    const env = {
      ...cleanEnv(dir),
      BARK_SERVER: `${server.baseUrl}/bark`,
      BARK_KEYS: '["fast-key","slow-key"]',
      TELEGRAM_BOT_TOKEN: "123:cli-secret-token",
      TELEGRAM_CHAT_ID: "-100456",
      TELEGRAM_PARSE_MODE: "HTML",
      NTFY_SERVERS: `[{"baseUrl":"${server.baseUrl}/ntfy-a","topic":"cli_topic_a"},{"baseUrl":"${server.baseUrl}/ntfy-b","topic":"cli_topic_b","token":"cli-token-b"}]`
    };
    const out = [];
    const err = [];
    const code = await runCliInProcess(
      ["all", "上线完成", "--title", "CI", "--json", "--timeout", "160", "--click", "https://example.org/click", "--url", "https://example.org/log", "--group", "ops", "--priority", "4", "--tags", "a,b", "--delay", "30m", "--markdown"],
      {
        cwd: dir,
        env,
        fetchImpl: localFetch,
        stdout: { log: (line) => out.push(line), error: (line) => out.push(line) },
        stderr: { log: (line) => err.push(line), error: (line) => err.push(line) }
      }
    );
    assert.equal(code, 1);
    assert.equal(err.length, 0);
    assert.equal(out.length, 1, "JSON mode must print exactly one object");
    assert.equal(out[0].includes("\n"), false);
    const report = JSON.parse(out[0]);
    assert.equal(report.channel, "all");
    assert.equal(report.totalCount, 5);
    assert.equal(report.successCount, 4);
    assert.deepEqual(report.failures, [
      { target: "bark#2", code: "TIMEOUT", message: "请求超时" }
    ]);
    assert.deepEqual(
      report.results.map((item) => [item.target, item.success]),
      [
        ["bark#1", true],
        ["bark#2", false],
        ["telegram#1", true],
        ["ntfy#1", true],
        ["ntfy#2", true]
      ]
    );
    for (const secret of [
      "fast-key",
      "slow-key",
      "cli-secret-token",
      "-100456",
      "cli_topic_a",
      "cli_topic_b",
      "cli-token-b",
      "上线完成",
      "https://example.org/log",
      "https://example.org/click"
    ]) {
      assert.ok(!out[0].includes(secret), `CLI JSON output leaked ${secret}`);
    }
    assert.equal(server.requests.filter((request) => request.url === "/bark/push").length, 2);
    assert.equal(server.requests.filter((request) => request.url.startsWith("/tg/")).length, 1);
    assert.equal(server.requests.filter((request) => request.url.startsWith("/ntfy-")).length, 2);
    const telegram = server.requests.find((request) => request.url.startsWith("/tg/"));
    assert.equal(telegram.json.text, "CI\n上线完成");
    assert.deepEqual(telegram.json.reply_markup, {
      inline_keyboard: [[{ text: "Open", url: "https://example.org/log" }]]
    });
    const ntfyA = findNtfyRequest(server.requests, "cli_topic_a");
    const ntfyB = findNtfyRequest(server.requests, "cli_topic_b");
    for (const request of [ntfyA, ntfyB]) {
      assert.equal(request.json.title, "CI");
      assert.equal(request.json.message, "上线完成");
      assert.equal(request.json.priority, 4);
      assert.deepEqual(request.json.tags, ["a", "b"]);
      assert.equal(request.json.click, "https://example.org/click");
      assert.equal(request.json.delay, "30m");
      assert.equal(request.json.markdown, true);
      assert.equal(request.json.url, undefined);
      assert.equal(request.json.group, undefined);
    }
    assert.equal(ntfyA.headers.authorization, undefined);
    assert.equal(ntfyB.headers.authorization, "Bearer cli-token-b");
    const barkFast = server.requests.find(
      (request) => request.url === "/bark/push" && request.json.device_key === "fast-key"
    );
    assert.equal(barkFast.json.group, "ops");
    assert.equal(barkFast.json.url, "https://example.org/log");
  } finally {
    await server.close();
    rmSync(dir, { recursive: true, force: true });
  }
});

test("SDK NotifyError messages and reports never include configured secrets or the message body", async () => {
  const notifier = createNotifier({
    telegram: { botToken: "SECRET_BOT_TOKEN_42", chatId: "" },
    ntfy: { servers: [{ baseUrl: "https://user:SECRET_PASSWORD@ntfy.example", topic: "secret_topic" }] },
    bark: { serverUrl: "https://api.day.app", keys: [] }
  });
  for (const channel of ["telegram", "ntfy", "bark"]) {
    await assert.rejects(
      () => notifier.send({ channel, message: "SECRET_BODY_42", title: "SECRET_TITLE_42" }),
      (error) => {
        assert.equal(error.name, "NotifyError");
        assert.equal(error.code, "CONFIG");
        const rendered = `${error.name} ${error.code} ${error.message} ${error.stack ?? ""}`;
        for (const secret of [
          "SECRET_BOT_TOKEN_42",
          "SECRET_PASSWORD",
          "SECRET_BODY_42",
          "SECRET_TITLE_42",
          "secret_topic"
        ]) {
          assert.ok(!rendered.includes(secret), `NotifyError leaked ${secret}`);
        }
        return true;
      }
    );
  }
});

test("CLI/SDK timeout upper bound: > 2147483647 is INVALID_INPUT (JSON error, empty stderr, zero requests); max is accepted", async () => {
  const dir = tempDir();
  try {
    const configPath = path.join(dir, "timeout.env");
    writeFileSync(configPath, `NTFY_SERVERS='[{"baseUrl":"http://127.0.0.1:9","topic":"never_sent"}]'\n`);
    const env = cleanEnv(dir);

    for (const value of ["2147483648", "999999999999999999999", "0", "-1", "1.5", "abc"]) {
      const jsonResult = await runCli(
        ["ntfy", "x", "--title", "T", "--config", configPath, "--timeout", value, "--json"],
        { cwd: dir, env }
      );
      assert.equal(jsonResult.code, 2, `--timeout ${value} must exit 2`);
      assert.equal(jsonResult.stderr, "", `--timeout ${value} --json must keep stderr empty`);
      const parsed = JSON.parse(jsonResult.stdout);
      assert.equal(parsed.error.code, "INVALID_INPUT");
      assert.match(parsed.error.message, /timeout/);
      assert.match(parsed.error.message, /2147483647/);

      const normalResult = await runCli(
        ["ntfy", "x", "--title", "T", "--config", configPath, "--timeout", value],
        { cwd: dir, env }
      );
      assert.equal(normalResult.code, 2);
      assert.equal(normalResult.stdout, "");
      assert.match(normalResult.stderr, /^INVALID_INPUT: .*timeout/);
    }

    const maxDryRun = await runCli(
      ["ntfy", "x", "--title", "T", "--config", configPath, "--timeout", "2147483647", "--dry-run", "--json"],
      { cwd: dir, env }
    );
    assert.equal(maxDryRun.code, 0);
    assert.equal(maxDryRun.stderr, "");
    assert.deepEqual(JSON.parse(maxDryRun.stdout), {
      mode: "dry-run",
      channel: "ntfy",
      targets: ["ntfy#1"]
    });

    // SDK: invalid timeout rejects with NotifyError before fetch; max timeout is accepted.
    const invalidSdk = createNotifier({
      ntfy: { servers: [{ baseUrl: "http://127.0.0.1:9", topic: "never_sent" }] },
      timeout: 2147483648
    });
    await assert.rejects(
      () => invalidSdk.send({ channel: "ntfy", message: "x" }),
      (error) => {
        assert.equal(error.name, "NotifyError");
        assert.equal(error.code, "INVALID_INPUT");
        assert.match(error.message, /timeout/);
        assert.match(error.message, /2147483647/);
        return true;
      }
    );
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
