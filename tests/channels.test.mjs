import assert from "node:assert/strict";
import test from "node:test";

import {
  buildBarkPayload,
  buildNtfyPayload,
  buildTelegramPayload,
  escapeHtml,
  escapeMarkdownV2,
  NETWORK_MESSAGE,
  postJson,
  realAdapters,
  runTarget,
  sendBark,
  sendNtfy,
  sendTelegram,
  TIMEOUT_MESSAGE
} from "../dist/esm/channels/index.js";

// ---------------------------------------------------------------------------
// Fixtures and helpers. No test in this file touches the network: all fetches
// are injected fakes and no real credential or environment variable is read.
// ---------------------------------------------------------------------------

const BARK_SERVER = "https://bark.example.test";
const BARK_KEYS = ["bark-key-one", "bark-key-two"];
const BARK_SECRET_KEY = "bark-secret-key-9f3a";
const TELEGRAM_TOKEN = "123456:telegram-secret-token";
const TELEGRAM_CHAT_ID = "-100987654321";
const TELEGRAM_SECRET = "telegram-secret-token";
const NTFY_TOKEN = "ntfy-secret-token-7c1d";

const delay = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

function barkConfig(overrides = {}) {
  return { serverUrl: BARK_SERVER, keys: [BARK_SECRET_KEY], ...overrides };
}

function telegramConfig(overrides = {}) {
  return { botToken: TELEGRAM_TOKEN, chatId: TELEGRAM_CHAT_ID, ...overrides };
}

function ntfyConfig(servers) {
  return {
    servers: servers ?? [{ baseUrl: "https://ntfy.example.test", topic: "topic-alpha", token: NTFY_TOKEN }]
  };
}

function okJson(body, status = 200) {
  return { ok: status >= 200 && status < 300, status, json: async () => body };
}

/** Fake fetch that records URL, init and parsed JSON body for each call. */
function recordingFetch(handler) {
  const calls = [];
  const fetchImpl = (url, init) => {
    const body = JSON.parse(init.body);
    calls.push({ url, init, body });
    return Promise.resolve().then(() => handler({ url, init, body, calls }));
  };
  return { calls, fetchImpl };
}

const neverFetch = () => new Promise(() => {});

function assertSafe(value, secrets) {
  const serialized = JSON.stringify(value);
  for (const secret of secrets) {
    assert.equal(
      serialized.includes(secret),
      false,
      `outcome must not contain sensitive text: ${JSON.stringify(secret)}`
    );
  }
}

// ---------------------------------------------------------------------------
// Pure payload builders
// ---------------------------------------------------------------------------

test("pure: escapeHtml escapes only &, < and > exactly once", () => {
  assert.equal(escapeHtml("A & B <C> \"q\" 'x'"), "A &amp; B &lt;C&gt; \"q\" 'x'");
  assert.equal(escapeHtml("&lt;b&gt;"), "&amp;lt;b&amp;gt;");
  assert.equal(escapeHtml("部署 <b>完成</b> & 成功"), "部署 &lt;b&gt;完成&lt;/b&gt; &amp; 成功");
  assert.equal(escapeHtml("*not markdown* _either_"), "*not markdown* _either_");
});

test("pure: escapeMarkdownV2 escapes every reserved character and backslash", () => {
  assert.equal(escapeMarkdownV2("m-notify"), "m\\-notify");
  assert.equal(
    escapeMarkdownV2("a_b*c[d]e(f)g~h`i>j#k+l-m=n|o{p}q.r!s\\t"),
    "a\\_b\\*c\\[d\\]e\\(f\\)g\\~h\\`i\\>j\\#k\\+l\\-m\\=n\\|o\\{p\\}q\\.r\\!s\\\\t"
  );
  assert.equal(escapeMarkdownV2("部署 v1.2.3（测试）"), "部署 v1\\.2\\.3（测试）");
  assert.equal(escapeMarkdownV2("first line\nsecond line  with spaces"), "first line\nsecond line  with spaces");
  assert.equal(escapeMarkdownV2("plain 中文 123"), "plain 中文 123");
});

test("pure: buildBarkPayload omits unset optional fields and preserves Chinese content", () => {
  const minimal = buildBarkPayload("device-key-一", { title: "标题", body: "正文" });
  assert.deepEqual(minimal, { device_key: "device-key-一", title: "标题", body: "正文" });
  assert.deepEqual(Object.keys(minimal), ["device_key", "title", "body"]);

  const full = buildBarkPayload("device-key-二", {
    title: "部署完成",
    body: "构建 #42 成功",
    url: "https://example.org/log",
    group: "backup"
  });
  assert.deepEqual(full, {
    device_key: "device-key-二",
    title: "部署完成",
    body: "构建 #42 成功",
    url: "https://example.org/log",
    group: "backup"
  });
});

test("pure: buildTelegramPayload keeps plain text, escapes only the title per mode, and adds an Open button", () => {
  const plain = buildTelegramPayload("-100456", {
    title: "部署 <完成> & 100%",
    body: "<b>原样</b> & _raw_"
  });
  assert.deepEqual(plain, {
    chat_id: "-100456",
    text: "部署 <完成> & 100%\n<b>原样</b> & _raw_"
  });
  assert.equal("parse_mode" in plain, false);
  assert.equal("reply_markup" in plain, false);
  assert.equal(typeof plain.chat_id, "string");
  // Even a numeric negative chat id is serialized as a JSON string.
  const numericChat = buildTelegramPayload(-100456, { title: "t", body: "b" });
  assert.equal(numericChat.chat_id, "-100456");
  assert.equal(typeof numericChat.chat_id, "string");

  const html = buildTelegramPayload("-100456", {
    title: "5 < 6 & \"ok\" >",
    body: "<b>部署完成</b> & <a href=\"https://example.org/?a=1&b=2\">日志</a>",
    parseMode: "HTML",
    url: "https://example.org/open?a=1&b=2"
  });
  assert.deepEqual(html, {
    chat_id: "-100456",
    text:
      "5 &lt; 6 &amp; \"ok\" &gt;\n<b>部署完成</b> & <a href=\"https://example.org/?a=1&b=2\">日志</a>",
    parse_mode: "HTML",
    reply_markup: {
      inline_keyboard: [[{ text: "Open", url: "https://example.org/open?a=1&b=2" }]]
    }
  });
  // The title is escaped, not wrapped in markup; body tags stay verbatim.
  assert.equal(html.text.startsWith("<b>"), false);
  assert.equal(html.text.includes("<b>部署完成</b> & <a"), true);

  const markdown = buildTelegramPayload("-100456", {
    title: "m-notify",
    body: "*bold* _italic_ [link](https://example.org) `code`",
    parseMode: "MarkdownV2"
  });
  assert.deepEqual(markdown, {
    chat_id: "-100456",
    text: "m\\-notify\n*bold* _italic_ [link](https://example.org) `code`",
    parse_mode: "MarkdownV2"
  });

  const special = buildTelegramPayload("-100456", {
    title: "CI (v1.2) [prod] #1!",
    body: "a_b *c* .d",
    parseMode: "MarkdownV2"
  });
  assert.equal(special.text, "CI \\(v1\\.2\\) \\[prod\\] \\#1\\!\na_b *c* .d");
  assert.equal("reply_markup" in markdown, false);
});

test("pure: buildNtfyPayload keeps Chinese text, numeric priority, array tags and only enabled flags", () => {
  const minimal = buildNtfyPayload("build-alerts", { title: "CI 部署", body: "构建 #42 成功" });
  assert.deepEqual(minimal, { topic: "build-alerts", message: "构建 #42 成功", title: "CI 部署" });
  assert.deepEqual(Object.keys(minimal), ["topic", "message", "title"]);

  const full = buildNtfyPayload("build-alerts", {
    title: "CI 部署",
    body: "构建 #42 成功",
    priority: 4,
    tags: ["build", "成功"],
    click: "https://example.org/status?x=1&y=2",
    delay: "30m",
    markdown: true
  });
  assert.deepEqual(full, {
    topic: "build-alerts",
    message: "构建 #42 成功",
    title: "CI 部署",
    priority: 4,
    tags: ["build", "成功"],
    click: "https://example.org/status?x=1&y=2",
    delay: "30m",
    markdown: true
  });
  assert.equal(typeof full.priority, "number");
  assert.equal(Array.isArray(full.tags), true);

  const disabled = buildNtfyPayload("t", {
    title: "t",
    body: "b",
    markdown: false,
    priority: undefined,
    tags: undefined,
    click: undefined,
    delay: undefined
  });
  assert.deepEqual(disabled, { topic: "t", message: "b", title: "t" });
});

test("realAdapters wires the three real senders", () => {
  assert.equal(realAdapters.bark, sendBark);
  assert.equal(realAdapters.telegram, sendTelegram);
  assert.equal(realAdapters.ntfy, sendNtfy);
});

test("runTarget converts unexpected exceptions (async and sync) into a safe PROVIDER outcome", async () => {
  assert.deepEqual(await runTarget(async () => ({ success: true })), { success: true });
  assert.deepEqual(
    await runTarget(async () => {
      throw new Error("async secret boom");
    }),
    { success: false, code: "PROVIDER", message: "发送失败" }
  );
  assert.deepEqual(
    await runTarget(() => {
      throw new Error("sync secret boom");
    }),
    { success: false, code: "PROVIDER", message: "发送失败" }
  );
});

test("adapters return one outcome per target and none for an empty target list", async () => {
  let called = 0;
  const fetchImpl = async () => {
    called += 1;
    return okJson({ code: 200 });
  };
  assert.deepEqual(
    await sendBark({ serverUrl: BARK_SERVER, keys: [] }, { title: "t", body: "b" }, { timeout: 1000, fetchImpl }),
    []
  );
  assert.deepEqual(
    await sendNtfy({ servers: [] }, { title: "t", body: "b" }, { timeout: 1000, fetchImpl }),
    []
  );
  assert.equal(called, 0);
});

// ---------------------------------------------------------------------------
// Bark (injected fetch)
// ---------------------------------------------------------------------------

test("Bark sends one POST /push per key concurrently, with the full JSON body, and keeps keys order in outcomes", async () => {
  const keys = ["bark-key-slow", "bark-key-fast-error", "bark-key-business"];
  let arrivedBeforeFirstResponse = 0;
  let firstResponseSent = false;
  const { calls, fetchImpl } = recordingFetch(async ({ body }) => {
    if (!firstResponseSent) {
      arrivedBeforeFirstResponse += 1;
    }
    if (body.device_key === "bark-key-slow") {
      await delay(60);
      firstResponseSent = true;
      return okJson({ code: 200, message: "success", data: {} });
    }
    if (body.device_key === "bark-key-fast-error") {
      await delay(10);
      firstResponseSent = true;
      return {
        ok: false,
        status: 502,
        json: async () => {
          throw new Error("HTTP error bodies must not be parsed");
        }
      };
    }
    await delay(20);
    firstResponseSent = true;
    return okJson({ code: 400, message: "invalid device key bark-key-business raw-secret", data: {} });
  });

  const message = {
    title: "部署完成",
    body: "构建 #42 成功\n第二行",
    url: "https://example.org/log",
    group: "backup"
  };
  const outcomes = await sendBark(
    { serverUrl: `${BARK_SERVER}/`, keys },
    message,
    { timeout: 2000, fetchImpl }
  );

  assert.deepEqual(outcomes, [
    { success: true },
    { success: false, code: "HTTP", message: "HTTP 502" },
    { success: false, code: "PROVIDER", message: "Bark 返回业务错误" }
  ]);
  // All three requests were in flight before the first response was produced.
  assert.equal(arrivedBeforeFirstResponse, 3);
  assert.equal(calls.length, 3);

  for (const call of calls) {
    assert.equal(call.url, `${BARK_SERVER}/push`);
    assert.equal(call.init.method, "POST");
    assert.equal(call.init.headers["Content-Type"], "application/json");
    assert.equal("Authorization" in call.init.headers, false);
    assert.equal(call.init.signal instanceof AbortSignal, true);
    assert.deepEqual(call.body, {
      device_key: call.body.device_key,
      ...message
    });
  }
  assert.deepEqual(calls.map((call) => call.body.device_key).sort(), [...keys].sort());
  // Chinese text is carried as readable UTF-8 JSON, not escaped code units.
  assert.equal(calls[0].init.body.includes("部署完成"), true);
  assertSafe(outcomes, ["bark-key-slow", "bark-key-fast-error", "bark-key-business", BARK_SERVER, "raw-secret"]);
});

test("Bark omits url and group when they were not supplied", async () => {
  const { calls, fetchImpl } = recordingFetch(async () => okJson({ code: 200 }));
  const outcomes = await sendBark(
    { serverUrl: BARK_SERVER, keys: ["only-key"] },
    { title: "t", body: "b" },
    { timeout: 1000, fetchImpl }
  );
  assert.deepEqual(outcomes, [{ success: true }]);
  assert.deepEqual(calls[0].body, { device_key: "only-key", title: "t", body: "b" });
  assert.equal("url" in calls[0].body, false);
  assert.equal("group" in calls[0].body, false);
});

test("Bark accepts only business code 200 (number or string) and maps every other envelope to a safe PROVIDER failure", async () => {
  for (const code of [200, "200"]) {
    const { fetchImpl } = recordingFetch(async () => okJson({ code, message: "success", data: {} }));
    const outcomes = await sendBark(
      barkConfig(),
      { title: "t", body: "b" },
      { timeout: 1000, fetchImpl }
    );
    assert.deepEqual(outcomes, [{ success: true }], `code ${JSON.stringify(code)}`);
  }

  const rejected = [
    { label: "numeric 400", json: { code: 400, message: `invalid device key ${BARK_SECRET_KEY}`, data: {} } },
    { label: "string 400", json: { code: "400", message: "raw provider text" } },
    { label: "missing code", json: { message: "no code here" } },
    { label: "empty object", json: {} },
    { label: "null body", json: null },
    { label: "array body", json: ["code", 200] },
    { label: "boolean body", json: true }
  ];
  for (const { label, json } of rejected) {
    let cancelCalled = false;
    const fetchImpl = async () => ({
      ok: true,
      status: 200,
      json: async () => json,
      body: {
        cancel: async () => {
          cancelCalled = true;
        }
      }
    });
    const outcomes = await sendBark(
      barkConfig(),
      { title: "t", body: "b" },
      { timeout: 1000, fetchImpl }
    );
    assert.deepEqual(
      outcomes,
      [{ success: false, code: "PROVIDER", message: "Bark 返回业务错误" }],
      label
    );
    assertSafe(outcomes, [BARK_SECRET_KEY, "invalid device key", "raw provider text", BARK_SERVER]);
  }
});

test("Bark maps non-2xx responses to HTTP <status>, never parses the error body, and never leaks it", async () => {
  for (const status of [400, 401, 429, 500, 503]) {
    let jsonCalled = false;
    let cancelCalled = false;
    const fetchImpl = async () => ({
      ok: false,
      status,
      json: async () => {
        jsonCalled = true;
        return { code: 200 };
      },
      body: {
        cancel: async () => {
          cancelCalled = true;
        }
      }
    });
    const outcomes = await sendBark(
      barkConfig(),
      { title: "t", body: `secret body ${BARK_SECRET_KEY}` },
      { timeout: 1000, fetchImpl }
    );
    assert.deepEqual(
      outcomes,
      [{ success: false, code: "HTTP", message: `HTTP ${status}` }],
      `status ${status}`
    );
    assert.equal(jsonCalled, false);
    assert.equal(cancelCalled, true);
    assertSafe(outcomes, [BARK_SECRET_KEY, BARK_SERVER, "/push", "secret body"]);
  }
});

test("Bark maps invalid JSON and a missing JSON reader to a safe PROVIDER failure", async () => {
  let cancelCalled = false;
  const { fetchImpl } = recordingFetch(async () => ({
    ok: true,
    status: 200,
    json: async () => {
      throw new SyntaxError(`Unexpected token < in JSON: raw html ${BARK_SECRET_KEY} ${BARK_SERVER}/push`);
    },
    body: {
      cancel: async () => {
        cancelCalled = true;
      }
    }
  }));
  const malformed = await sendBark(barkConfig(), { title: "t", body: "b" }, { timeout: 1000, fetchImpl });
  assert.deepEqual(malformed, [{ success: false, code: "PROVIDER", message: "Bark 返回内容无法解析" }]);
  assert.equal(cancelCalled, true);
  assertSafe(malformed, [BARK_SECRET_KEY, BARK_SERVER, "Unexpected token", "raw html"]);

  const noReader = await sendBark(
    barkConfig(),
    { title: "t", body: "b" },
    { timeout: 1000, fetchImpl: async () => ({ ok: true, status: 200 }) }
  );
  assert.deepEqual(noReader, [{ success: false, code: "PROVIDER", message: "Bark 返回内容无法解析" }]);
});

test("Bark times out when fetch hangs and aborts the request signal", async () => {
  let capturedSignal;
  const fetchImpl = (_url, init) => {
    capturedSignal = init.signal;
    return new Promise(() => {});
  };
  const startedAt = Date.now();
  const outcomes = await sendBark(
    { serverUrl: BARK_SERVER, keys: BARK_KEYS },
    { title: "t", body: "b" },
    { timeout: 30, fetchImpl }
  );
  const elapsed = Date.now() - startedAt;
  assert.deepEqual(outcomes, [
    { success: false, code: "TIMEOUT", message: "请求超时" },
    { success: false, code: "TIMEOUT", message: "请求超时" }
  ]);
  assert.equal(capturedSignal.aborted, true);
  assert.equal(elapsed < 1000, true, `timeout took ${elapsed}ms`);
  assertSafe(outcomes, BARK_KEYS);
});

test("Bark times out when the response body or JSON reader hangs, even if it ignores abort", async () => {
  const startedAt = Date.now();
  const outcomes = await sendBark(
    { serverUrl: BARK_SERVER, keys: ["key-a", "key-b"] },
    { title: "t", body: "b" },
    {
      timeout: 30,
      fetchImpl: async () => ({
        ok: true,
        status: 200,
        json: () => new Promise(() => {})
      })
    }
  );
  const elapsed = Date.now() - startedAt;
  assert.deepEqual(outcomes, [
    { success: false, code: "TIMEOUT", message: "请求超时" },
    { success: false, code: "TIMEOUT", message: "请求超时" }
  ]);
  assert.equal(elapsed < 1000, true, `body timeout took ${elapsed}ms`);
});

test("Bark maps network failures (async reject and sync throw) to NETWORK without leaking the underlying error", async () => {
  const rejecters = [
    async () => {
      throw new Error(
        `connect ECONNREFUSED ${BARK_SERVER}/push Authorization: Bearer ${BARK_SECRET_KEY}`
      );
    },
    () => {
      throw new Error(`sync transport failure for ${BARK_SECRET_KEY}`);
    }
  ];
  for (const fetchImpl of rejecters) {
    const outcomes = await sendBark(barkConfig(), { title: "t", body: "b" }, { timeout: 1000, fetchImpl });
    assert.deepEqual(outcomes, [{ success: false, code: "NETWORK", message: "网络请求失败" }]);
    assertSafe(outcomes, [BARK_SECRET_KEY, BARK_SERVER, "ECONNREFUSED", "sync transport", "Authorization"]);
  }
});

test("late fetch rejection after a timeout is swallowed (no unhandled rejection)", async () => {
  const fetchImpl = () =>
    new Promise((_resolve, reject) => {
      setTimeout(() => reject(new Error(`late secret ${BARK_SECRET_KEY}`)), 60);
    });
  const outcomes = await sendBark(barkConfig(), { title: "t", body: "b" }, { timeout: 20, fetchImpl });
  assert.deepEqual(outcomes, [{ success: false, code: "TIMEOUT", message: "请求超时" }]);
  await delay(90);
});

// ---------------------------------------------------------------------------
// Telegram (injected fetch)
// ---------------------------------------------------------------------------

test("Telegram plain mode posts to the bot sendMessage URL with string chat_id and an unescaped title+body, no parse_mode", async () => {
  const { calls, fetchImpl } = recordingFetch(async () =>
    okJson({ ok: true, result: { message_id: 1 } })
  );
  const message = { title: "部署 <完成> & 100%", body: "<b>原样标签</b> & _不转义_" };
  const outcomes = await sendTelegram(telegramConfig(), message, { timeout: 1000, fetchImpl });
  assert.deepEqual(outcomes, [{ success: true }]);
  assert.equal(calls.length, 1);

  const call = calls[0];
  assert.equal(call.url, `https://api.telegram.org/bot${TELEGRAM_TOKEN}/sendMessage`);
  assert.equal(call.init.method, "POST");
  assert.equal(call.init.headers["Content-Type"], "application/json");
  assert.equal("Authorization" in call.init.headers, false);
  assert.equal(call.init.signal instanceof AbortSignal, true);
  assert.equal(call.init.body.includes("部署 <完成> & 100%"), true);
  assert.deepEqual(call.body, {
    chat_id: "-100987654321",
    text: "部署 <完成> & 100%\n<b>原样标签</b> & _不转义_"
  });
  assert.equal("parse_mode" in call.body, false);
  assert.equal("reply_markup" in call.body, false);
  assert.equal(typeof call.body.chat_id, "string");
  assertSafe(outcomes, [TELEGRAM_TOKEN, TELEGRAM_CHAT_ID, "部署 <完成>", "原样标签", "api.telegram.org"]);
});

test("Telegram uses message.parseMode as the effective mode (resolved by core) and does not re-derive it from config", async () => {
  const { calls, fetchImpl } = recordingFetch(async () => okJson({ ok: true, result: {} }));
  const outcomes = await sendTelegram(
    { botToken: TELEGRAM_TOKEN, chatId: TELEGRAM_CHAT_ID, parseMode: "HTML" },
    { title: "a-b", body: "<b>x</b>" },
    { timeout: 1000, fetchImpl }
  );
  assert.deepEqual(outcomes, [{ success: true }]);
  assert.deepEqual(calls[0].body, { chat_id: TELEGRAM_CHAT_ID, text: "a-b\n<b>x</b>" });
  assert.equal("parse_mode" in calls[0].body, false);
});

test("Telegram HTML mode escapes the title only, keeps body markup verbatim, and adds the Open button", async () => {
  const { calls, fetchImpl } = recordingFetch(async () => okJson({ ok: true, result: { message_id: 2 } }));
  const message = {
    title: "5 < 6 & \"ok\" >",
    body: "<b>部署完成</b> & <a href=\"https://example.org/?a=1&b=2\">日志</a>",
    parseMode: "HTML",
    url: "https://example.org/open?a=1&b=2"
  };
  const outcomes = await sendTelegram(
    { botToken: TELEGRAM_TOKEN, chatId: TELEGRAM_CHAT_ID, parseMode: "HTML" },
    message,
    { timeout: 1000, fetchImpl }
  );
  assert.deepEqual(outcomes, [{ success: true }]);
  assert.deepEqual(calls[0].body, {
    chat_id: "-100987654321",
    text:
      "5 &lt; 6 &amp; \"ok\" &gt;\n<b>部署完成</b> & <a href=\"https://example.org/?a=1&b=2\">日志</a>",
    parse_mode: "HTML",
    reply_markup: {
      inline_keyboard: [[{ text: "Open", url: "https://example.org/open?a=1&b=2" }]]
    }
  });
  // The title must not be wrapped in <b>; the only <b> comes from the body verbatim.
  assert.equal(calls[0].body.text.startsWith("<b>"), false);
  assert.equal(calls[0].body.text.includes("</b> & <a href="), true);
});

test("Telegram MarkdownV2 mode sends the default title as m\\-notify and keeps the body markup untouched", async () => {
  const { calls, fetchImpl } = recordingFetch(async () => okJson({ ok: true, result: { message_id: 3 } }));
  const body = "*bold* _italic_ [link](https://example.org) `code`";
  const outcomes = await sendTelegram(
    { botToken: TELEGRAM_TOKEN, chatId: TELEGRAM_CHAT_ID, parseMode: "MarkdownV2" },
    { title: "m-notify", body, parseMode: "MarkdownV2", url: "https://example.org/open" },
    { timeout: 1000, fetchImpl }
  );
  assert.deepEqual(outcomes, [{ success: true }]);
  assert.deepEqual(calls[0].body, {
    chat_id: "-100987654321",
    text: "m\\-notify\n*bold* _italic_ [link](https://example.org) `code`",
    parse_mode: "MarkdownV2",
    reply_markup: {
      inline_keyboard: [[{ text: "Open", url: "https://example.org/open" }]]
    }
  });

  const title = "CI (v1.2) [prod] #1! a_b c*d e~f g`h i>j k+l m=n o|p q{r} s\\t";
  const specialBody = "保留 *粗体* 与 [链接](https://example.org) .!";
  const second = await sendTelegram(
    telegramConfig(),
    { title, body: specialBody, parseMode: "MarkdownV2" },
    { timeout: 1000, fetchImpl }
  );
  assert.deepEqual(second, [{ success: true }]);
  assert.equal(
    calls[1].body.text,
    "CI \\(v1\\.2\\) \\[prod\\] \\#1\\! a\\_b c\\*d e\\~f g\\`h i\\>j k\\+l m\\=n o\\|p q\\{r\\} s\\\\t\n保留 *粗体* 与 [链接](https://example.org) .!"
  );
  assert.equal(calls[1].body.text.startsWith(escapeMarkdownV2(title) + "\n"), true);
  assert.equal(calls[1].body.text.endsWith("\n" + specialBody), true);
  assert.equal(calls[1].body.parse_mode, "MarkdownV2");
  assert.equal("reply_markup" in calls[1].body, false);
});

test("Telegram accepts only ok === true and never leaks description, chat id or token on business errors", async () => {
  const rejected = [
    {
      label: "ok false",
      json: {
        ok: false,
        error_code: 400,
        description: `Bad Request: chat not found chat_id=${TELEGRAM_CHAT_ID} token=${TELEGRAM_TOKEN}`
      }
    },
    { label: "string ok", json: { ok: "true" } },
    { label: "number ok", json: { ok: 1 } },
    { label: "missing ok", json: {} },
    { label: "null body", json: null },
    { label: "array body", json: [] }
  ];
  for (const { label, json } of rejected) {
    const fetchImpl = async () => ({
      ok: true,
      status: 200,
      json: async () => json,
      body: { cancel: async () => {} }
    });
    const outcomes = await sendTelegram(telegramConfig(), { title: "t", body: "b" }, { timeout: 1000, fetchImpl });
    assert.deepEqual(
      outcomes,
      [{ success: false, code: "PROVIDER", message: "Telegram 返回业务错误" }],
      label
    );
    assertSafe(outcomes, [
      TELEGRAM_SECRET,
      "123456:",
      TELEGRAM_CHAT_ID,
      "Bad Request",
      "chat not found",
      "api.telegram.org",
      "error_code"
    ]);
  }

  const { fetchImpl } = recordingFetch(async () =>
    okJson({ ok: true, result: { message_id: 1 }, description: "ignored on success" })
  );
  const accepted = await sendTelegram(telegramConfig(), { title: "t", body: "b" }, { timeout: 1000, fetchImpl });
  assert.deepEqual(accepted, [{ success: true }]);
});

test("Telegram maps non-2xx responses to HTTP <status> and invalid JSON to a safe PROVIDER failure without leaking secrets", async () => {
  for (const status of [401, 429, 500]) {
    let jsonCalled = false;
    let cancelCalled = false;
    const fetchImpl = async () => ({
      ok: false,
      status,
      json: async () => {
        jsonCalled = true;
        return { ok: false, description: `Bad Request token=${TELEGRAM_TOKEN} chat=${TELEGRAM_CHAT_ID}` };
      },
      body: {
        cancel: async () => {
          cancelCalled = true;
        }
      }
    });
    const outcomes = await sendTelegram(telegramConfig(), { title: "t", body: "b" }, { timeout: 1000, fetchImpl });
    assert.deepEqual(
      outcomes,
      [{ success: false, code: "HTTP", message: `HTTP ${status}` }],
      `status ${status}`
    );
    assert.equal(jsonCalled, false);
    assert.equal(cancelCalled, true);
    assertSafe(outcomes, [TELEGRAM_TOKEN, TELEGRAM_SECRET, TELEGRAM_CHAT_ID, "api.telegram.org", "Bad Request"]);
  }

  let cancelCalled = false;
  const invalidJson = await sendTelegram(
    telegramConfig(),
    { title: "t", body: "b" },
    {
      timeout: 1000,
      fetchImpl: async () => ({
        ok: true,
        status: 200,
        json: async () => {
          throw new SyntaxError(`Unexpected token: raw secret ${TELEGRAM_TOKEN} ${TELEGRAM_CHAT_ID}`);
        },
        body: {
          cancel: async () => {
            cancelCalled = true;
          }
        }
      })
    }
  );
  assert.deepEqual(invalidJson, [{ success: false, code: "PROVIDER", message: "Telegram 返回内容无法解析" }]);
  assert.equal(cancelCalled, true);
  assertSafe(invalidJson, [TELEGRAM_TOKEN, TELEGRAM_SECRET, TELEGRAM_CHAT_ID, "Unexpected token", "raw secret"]);

  const noReader = await sendTelegram(
    telegramConfig(),
    { title: "t", body: "b" },
    { timeout: 1000, fetchImpl: async () => ({ ok: true, status: 200 }) }
  );
  assert.deepEqual(noReader, [{ success: false, code: "PROVIDER", message: "Telegram 返回内容无法解析" }]);
});

test("Telegram times out when fetch or the response body hangs and aborts the request signal", async () => {
  let capturedSignal;
  const startedAt = Date.now();
  const fetchHang = await sendTelegram(
    telegramConfig(),
    { title: "t", body: "b" },
    {
      timeout: 30,
      fetchImpl: (_url, init) => {
        capturedSignal = init.signal;
        return new Promise(() => {});
      }
    }
  );
  const fetchElapsed = Date.now() - startedAt;
  assert.deepEqual(fetchHang, [{ success: false, code: "TIMEOUT", message: "请求超时" }]);
  assert.equal(capturedSignal.aborted, true);
  assert.equal(fetchElapsed < 1000, true, `fetch timeout took ${fetchElapsed}ms`);

  const bodyStartedAt = Date.now();
  const bodyHang = await sendTelegram(
    telegramConfig(),
    { title: "t", body: "b" },
    { timeout: 30, fetchImpl: async () => ({ ok: true, status: 200, json: () => new Promise(() => {}) }) }
  );
  const bodyElapsed = Date.now() - bodyStartedAt;
  assert.deepEqual(bodyHang, [{ success: false, code: "TIMEOUT", message: "请求超时" }]);
  assert.equal(bodyElapsed < 1000, true, `body timeout took ${bodyElapsed}ms`);
  assertSafe(fetchHang, [TELEGRAM_TOKEN, TELEGRAM_SECRET, TELEGRAM_CHAT_ID, "api.telegram.org"]);
  assertSafe(bodyHang, [TELEGRAM_TOKEN, TELEGRAM_SECRET, TELEGRAM_CHAT_ID, "api.telegram.org"]);
});

test("Telegram maps network failures to NETWORK without leaking token, chat id or the underlying error", async () => {
  const rejecters = [
    async () => {
      throw new TypeError(
        `fetch failed: https://api.telegram.org/bot${TELEGRAM_TOKEN}/sendMessage chat_id=${TELEGRAM_CHAT_ID}`
      );
    },
    () => {
      throw new Error(`sync transport failure token=${TELEGRAM_TOKEN}`);
    }
  ];
  for (const fetchImpl of rejecters) {
    const outcomes = await sendTelegram(telegramConfig(), { title: "t", body: "b" }, { timeout: 1000, fetchImpl });
    assert.deepEqual(outcomes, [{ success: false, code: "NETWORK", message: "网络请求失败" }]);
    assertSafe(outcomes, [TELEGRAM_TOKEN, TELEGRAM_SECRET, TELEGRAM_CHAT_ID, "api.telegram.org", "fetch failed", "sync transport"]);
  }
});

// ---------------------------------------------------------------------------
// ntfy (injected fetch)
// ---------------------------------------------------------------------------

test("ntfy publishes JSON to the server root with every option, a Bearer token, and does not depend on the response body", async () => {
  let jsonCalled = false;
  let cancelCalled = false;
  const calls = [];
  const fetchImpl = async (url, init) => {
    calls.push({ url, init, body: JSON.parse(init.body) });
    return {
      ok: true,
      status: 200,
      json: async () => {
        jsonCalled = true;
        return { id: "response-body-must-be-ignored" };
      },
      body: {
        cancel: async () => {
          cancelCalled = true;
        }
      }
    };
  };
  const message = {
    title: "CI 部署 🚀",
    body: "构建 #42 成功\n第二行",
    priority: 4,
    tags: ["build", "成功"],
    click: "https://example.org/status?x=1&y=2",
    delay: "30m",
    markdown: true
  };
  const outcomes = await sendNtfy(
    { servers: [{ baseUrl: "https://ntfy.example.test/", topic: "build-alerts", token: NTFY_TOKEN }] },
    message,
    { timeout: 1000, fetchImpl }
  );

  assert.deepEqual(outcomes, [{ success: true }]);
  assert.equal(calls.length, 1);
  const call = calls[0];
  assert.equal(call.url, "https://ntfy.example.test/");
  assert.equal(call.init.method, "POST");
  assert.equal(call.init.headers["Content-Type"], "application/json");
  assert.equal(call.init.headers.Authorization, `Bearer ${NTFY_TOKEN}`);
  assert.equal(call.init.signal instanceof AbortSignal, true);
  // Chinese and emoji are real UTF-8 in the JSON body, not \u escapes.
  assert.equal(call.init.body.includes("构建 #42 成功"), true);
  assert.equal(call.init.body.includes("CI 部署 🚀"), true);
  assert.deepEqual(call.body, {
    topic: "build-alerts",
    message: "构建 #42 成功\n第二行",
    title: "CI 部署 🚀",
    priority: 4,
    tags: ["build", "成功"],
    click: "https://example.org/status?x=1&y=2",
    delay: "30m",
    markdown: true
  });
  assert.equal(typeof call.body.priority, "number");
  assert.equal(Array.isArray(call.body.tags), true);
  assert.equal(jsonCalled, false);
  assert.equal(cancelCalled, true);
  assertSafe(outcomes, [NTFY_TOKEN, "build-alerts", "ntfy.example.test", "构建 #42 成功", "CI 部署"]);
});

test("ntfy minimal message has only topic/message/title and no Authorization header when no token is set", async () => {
  const { calls, fetchImpl } = recordingFetch(async () => ({ ok: true, status: 204 }));
  const outcomes = await sendNtfy(
    { servers: [{ baseUrl: "https://ntfy.example.test", topic: "alerts" }] },
    { title: "标题", body: "正文" },
    { timeout: 1000, fetchImpl }
  );
  assert.deepEqual(outcomes, [{ success: true }]);
  assert.equal(calls[0].url, "https://ntfy.example.test/");
  assert.deepEqual(calls[0].body, { topic: "alerts", message: "正文", title: "标题" });
  assert.deepEqual(Object.keys(calls[0].body), ["topic", "message", "title"]);
  assert.deepEqual(Object.keys(calls[0].init.headers), ["Content-Type"]);

  // A blank token is treated as absent; markdown:false is never sent.
  const blankToken = await sendNtfy(
    { servers: [{ baseUrl: "https://ntfy.example.test", topic: "alerts", token: "   " }] },
    { title: "t", body: "b", markdown: false },
    { timeout: 1000, fetchImpl }
  );
  assert.deepEqual(blankToken, [{ success: true }]);
  assert.deepEqual(calls[1].body, { topic: "alerts", message: "b", title: "t" });
  assert.equal("Authorization" in calls[1].init.headers, false);
});

test("ntfy sends to every server concurrently, keeps server order and isolates each token/topic", async () => {
  const servers = [
    { baseUrl: "https://ntfy-a.example.test", topic: "topic-alpha", token: "ntfy-token-a" },
    { baseUrl: "https://ntfy-b.example.test/", topic: "topic-beta" },
    { baseUrl: "https://ntfy-c.example.test", topic: "topic-gamma", token: "ntfy-token-c" }
  ];
  let arrivedBeforeFirstResponse = 0;
  let firstResponseSent = false;
  const calls = [];
  const fetchImpl = async (url, init) => {
    const body = JSON.parse(init.body);
    calls.push({ url, init, body });
    if (!firstResponseSent) {
      arrivedBeforeFirstResponse += 1;
    }
    if (url.includes("ntfy-a.example.test")) {
      await delay(60);
      firstResponseSent = true;
      return { ok: true, status: 200 };
    }
    if (url.includes("ntfy-b.example.test")) {
      await delay(10);
      firstResponseSent = true;
      return {
        ok: false,
        status: 403,
        json: async () => ({ error: "forbidden for topic-beta", token: "ntfy-token-b" })
      };
    }
    await delay(20);
    firstResponseSent = true;
    return { ok: true, status: 202 };
  };

  const outcomes = await sendNtfy(
    { servers },
    { title: "服务异常", body: "磁盘使用率 91%", priority: 5, tags: ["warning", "server"] },
    { timeout: 2000, fetchImpl }
  );

  assert.deepEqual(outcomes, [
    { success: true },
    { success: false, code: "HTTP", message: "HTTP 403" },
    { success: true }
  ]);
  assert.equal(arrivedBeforeFirstResponse, 3);
  assert.equal(calls.length, 3);

  const byTopic = Object.fromEntries(calls.map((call) => [call.body.topic, call]));
  assert.equal(byTopic["topic-alpha"].url, "https://ntfy-a.example.test/");
  assert.equal(byTopic["topic-alpha"].init.headers.Authorization, "Bearer ntfy-token-a");
  assert.equal(byTopic["topic-beta"].url, "https://ntfy-b.example.test/");
  assert.equal("Authorization" in byTopic["topic-beta"].init.headers, false);
  assert.equal(byTopic["topic-gamma"].url, "https://ntfy-c.example.test/");
  assert.equal(byTopic["topic-gamma"].init.headers.Authorization, "Bearer ntfy-token-c");
  for (const call of calls) {
    assert.deepEqual(call.body, {
      topic: call.body.topic,
      message: "磁盘使用率 91%",
      title: "服务异常",
      priority: 5,
      tags: ["warning", "server"]
    });
  }
  assertSafe(outcomes, [
    "ntfy-token-a",
    "ntfy-token-b",
    "ntfy-token-c",
    "topic-alpha",
    "topic-beta",
    "topic-gamma",
    "ntfy-a.example.test",
    "ntfy-b.example.test",
    "forbidden",
    "磁盘使用率"
  ]);
});

test("ntfy treats every 2xx as success regardless of body and never parses it", async () => {
  for (const status of [200, 201, 202, 204, 299]) {
    let jsonCalled = false;
    let cancelCalled = false;
    const fetchImpl = async () => ({
      ok: true,
      status,
      json: async () => {
        jsonCalled = true;
        throw new Error("2xx bodies must not be parsed for ntfy");
      },
      body: {
        cancel: async () => {
          cancelCalled = true;
        }
      }
    });
    const outcomes = await sendNtfy(
      ntfyConfig(),
      { title: "t", body: "b" },
      { timeout: 1000, fetchImpl }
    );
    assert.deepEqual(outcomes, [{ success: true }], `status ${status}`);
    assert.equal(jsonCalled, false);
    assert.equal(cancelCalled, true);
  }
});

test("ntfy maps 401/403 to HTTP <status> without parsing or leaking the error body", async () => {
  for (const status of [401, 403]) {
    let jsonCalled = false;
    let cancelCalled = false;
    const fetchImpl = async () => ({
      ok: false,
      status,
      json: async () => {
        jsonCalled = true;
        return { error: "unauthorized", token: NTFY_TOKEN, topic: "topic-alpha" };
      },
      body: {
        cancel: async () => {
          cancelCalled = true;
        }
      }
    });
    const outcomes = await sendNtfy(ntfyConfig(), { title: "t", body: "b" }, { timeout: 1000, fetchImpl });
    assert.deepEqual(
      outcomes,
      [{ success: false, code: "HTTP", message: `HTTP ${status}` }],
      `status ${status}`
    );
    assert.equal(jsonCalled, false);
    assert.equal(cancelCalled, true);
    assertSafe(outcomes, [NTFY_TOKEN, "topic-alpha", "ntfy.example.test", "unauthorized", "forbidden"]);
  }
});

test("ntfy times out per target, keeps outcomes aligned with server order, and aborts only the hanging target", async () => {
  const signals = {};
  const fetchImpl = (url, init) => {
    const body = JSON.parse(init.body);
    signals[body.topic] = init.signal;
    if (body.topic === "topic-slow") {
      return new Promise(() => {});
    }
    return Promise.resolve({ ok: true, status: 200 });
  };
  const startedAt = Date.now();
  const outcomes = await sendNtfy(
    {
      servers: [
        { baseUrl: "https://ntfy-a.example.test", topic: "topic-fast", token: "ntfy-token-fast" },
        { baseUrl: "https://ntfy-b.example.test", topic: "topic-slow", token: "ntfy-token-slow" }
      ]
    },
    { title: "t", body: "b" },
    { timeout: 30, fetchImpl }
  );
  const elapsed = Date.now() - startedAt;
  assert.deepEqual(outcomes, [
    { success: true },
    { success: false, code: "TIMEOUT", message: "请求超时" }
  ]);
  assert.equal(signals["topic-slow"].aborted, true);
  assert.equal(signals["topic-fast"].aborted, false);
  assert.equal(elapsed < 1000, true, `timeout took ${elapsed}ms`);
  assertSafe(outcomes, ["ntfy-token-fast", "ntfy-token-slow", "topic-fast", "topic-slow", "https://ntfy"]);
});

test("ntfy maps network failures to NETWORK without leaking token, topic, URL or the underlying error", async () => {
  const rejecters = [
    async () => {
      throw new Error(
        `connect ECONNREFUSED https://ntfy.example.test/ Authorization: Bearer ${NTFY_TOKEN} topic=topic-alpha`
      );
    },
    () => {
      throw new Error(`sync transport failure for ${NTFY_TOKEN}`);
    }
  ];
  for (const fetchImpl of rejecters) {
    const outcomes = await sendNtfy(ntfyConfig(), { title: "t", body: "b" }, { timeout: 1000, fetchImpl });
    assert.deepEqual(outcomes, [{ success: false, code: "NETWORK", message: "网络请求失败" }]);
    assertSafe(outcomes, [NTFY_TOKEN, "topic-alpha", "ntfy.example.test", "ECONNREFUSED", "sync transport", "Authorization"]);
  }
});

// ---------------------------------------------------------------------------
// Shared HTTP helper contract
// ---------------------------------------------------------------------------

test("postJson sends Content-Type application/json, merges caller headers without mutating them, and reports HTTP status", async () => {
  const callerHeaders = { "X-Test": "1" };
  let seen;
  const fetchImpl = async (url, init) => {
    seen = { url, init };
    return { ok: false, status: 418 };
  };
  const result = await postJson({
    fetchImpl,
    url: "https://example.test/hook",
    headers: callerHeaders,
    body: JSON.stringify({ hello: "世界" }),
    timeout: 1000,
    read: "json",
    invalidBodyMessage: "解析失败"
  });
  assert.deepEqual(result, {
    ok: false,
    outcome: { success: false, code: "HTTP", message: "HTTP 418" }
  });
  assert.equal(seen.url, "https://example.test/hook");
  assert.equal(seen.init.method, "POST");
  assert.deepEqual(seen.init.headers, { "Content-Type": "application/json", "X-Test": "1" });
  assert.deepEqual(callerHeaders, { "X-Test": "1" });
  assert.equal(seen.init.body, "{\"hello\":\"世界\"}");
  assert.equal(seen.init.signal instanceof AbortSignal, true);
});

test("postJson maps a hanging injected fetch to TIMEOUT and returns the provider message for unreadable 2xx JSON", async () => {
  const startedAt = Date.now();
  const hung = await postJson({
    fetchImpl: neverFetch,
    url: "https://example.test/hook",
    body: "{}",
    timeout: 25,
    read: "json",
    invalidBodyMessage: "解析失败"
  });
  const elapsed = Date.now() - startedAt;
  assert.deepEqual(hung, { ok: false, outcome: { success: false, code: "TIMEOUT", message: TIMEOUT_MESSAGE } });
  assert.equal(elapsed < 1000, true, `timeout took ${elapsed}ms`);

  const unreadable = await postJson({
    fetchImpl: async () => ({
      ok: true,
      status: 200,
      json: async () => {
        throw new SyntaxError("raw provider body");
      }
    }),
    url: "https://example.test/hook",
    body: "{}",
    timeout: 1000,
    read: "json",
    invalidBodyMessage: "解析失败"
  });
  assert.deepEqual(unreadable, { ok: false, outcome: { success: false, code: "PROVIDER", message: "解析失败" } });
  assert.equal(NETWORK_MESSAGE, "网络请求失败");
});
