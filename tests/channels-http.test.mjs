import assert from "node:assert/strict";
import http from "node:http";
import test from "node:test";

import { createNotifier } from "../dist/esm/index.js";
import { sendBark, sendNtfy, sendTelegram } from "../dist/esm/channels/index.js";

// ---------------------------------------------------------------------------
// Real HTTP integration tests. Every request goes to a local 127.0.0.1 server
// bound to an ephemeral port; no test reads real credentials, environment
// variables or external networks. Telegram's official URL is kept intact by a
// thin injected fetch wrapper that forwards the request to the local server.
// ---------------------------------------------------------------------------

const nativeFetch = (url, init) => globalThis.fetch(url, init);

const delay = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

async function startServer(handler) {
  const server = http.createServer((req, res) => {
    Promise.resolve()
      .then(() => handler(req, res))
      .catch(() => {
        try {
          if (!res.headersSent) {
            res.writeHead(500, { "content-type": "text/plain; charset=utf-8" });
          }
          res.end("test handler error");
        } catch {
          // The client may already have aborted; nothing left to report.
        }
      });
  });
  await new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", resolve);
  });
  const { port } = server.address();
  return {
    server,
    port,
    baseUrl: `http://127.0.0.1:${port}`,
    async close() {
      // Destroy keep-alive and deliberately hanging sockets so close() settles.
      server.closeAllConnections?.();
      await new Promise((resolve) => server.close(() => resolve()));
    }
  };
}

async function withServer(handler, run) {
  const started = await startServer(handler);
  try {
    return await run(started);
  } finally {
    await started.close();
  }
}

function readRawBody(req) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    req.on("data", (chunk) => chunks.push(chunk));
    req.on("end", () => resolve(Buffer.concat(chunks).toString("utf8")));
    req.on("error", reject);
  });
}

async function recordRequest(req, raw, requests) {
  const entry = { method: req.method, url: req.url, headers: req.headers, raw, json: JSON.parse(raw) };
  requests.push(entry);
  return entry;
}

/** Reserve then release an ephemeral port so connecting to it is refused. */
async function closedPortBaseUrl() {
  const server = http.createServer();
  await new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", resolve);
  });
  const { port } = server.address();
  await new Promise((resolve) => server.close(() => resolve()));
  return `http://127.0.0.1:${port}`;
}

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

function writeJson(res, status, body) {
  res.writeHead(status, { "content-type": "application/json; charset=utf-8" });
  res.end(JSON.stringify(body));
}

// ---------------------------------------------------------------------------
// Bark
// ---------------------------------------------------------------------------

test("Bark over real HTTP: one POST /push per key, UTF-8 JSON with url/group, concurrent and ordered outcomes", async () => {
  const requests = [];
  const keys = ["bark-key-一", "bark-key-二", "bark-key-三"];
  let arrivedBeforeFirstResponse = 0;
  let firstResponseSent = false;

  await withServer(
    async (req, res) => {
      const raw = await readRawBody(req);
      const entry = await recordRequest(req, raw, requests);
      if (!firstResponseSent) {
        arrivedBeforeFirstResponse += 1;
      }
      const key = entry.json.device_key;
      if (key === "bark-key-二") {
        // Completes last and is a business failure; outcome must still be index 1.
        await delay(90);
        firstResponseSent = true;
        writeJson(res, 200, { code: 400, message: "invalid device key bark-key-二 raw-provider-secret", data: {} });
        return;
      }
      await delay(30);
      firstResponseSent = true;
      writeJson(res, 200, { code: 200, message: "success", data: { timestamp: 1 } });
    },
    async ({ baseUrl }) => {
      const message = {
        title: "部署完成 🚀",
        body: "构建 #42 成功\n第二行",
        url: "https://example.org/log",
        group: "backup"
      };
      const outcomes = await sendBark({ serverUrl: baseUrl, keys }, message, {
        timeout: 3000,
        fetchImpl: nativeFetch
      });

      assert.deepEqual(outcomes, [
        { success: true },
        { success: false, code: "PROVIDER", message: "Bark 返回业务错误" },
        { success: true }
      ]);
      assert.equal(requests.length, 3);
      // All three requests reached the server before any response was written.
      assert.equal(arrivedBeforeFirstResponse, 3);

      for (const request of requests) {
        assert.equal(request.method, "POST");
        assert.equal(request.url, "/push");
        assert.match(request.headers["content-type"], /^application\/json/);
        assert.equal(request.headers.authorization, undefined);
        assert.deepEqual(request.json, { device_key: request.json.device_key, ...message });
        assert.equal(request.raw.includes("部署完成 🚀"), true);
        assert.equal(request.raw.includes("构建 #42 成功"), true);
      }
      assert.deepEqual(requests.map((request) => request.json.device_key).sort(), [...keys].sort());
      assertSafe(outcomes, [...keys, "raw-provider-secret", "invalid device key", "部署完成", "构建 #42", baseUrl]);
    }
  );
});

test("Bark over real HTTP: non-2xx, invalid JSON and missing business code map to safe outcomes without leaking server text", async () => {
  const requests = [];
  const keys = ["bark-http-500", "bark-html", "bark-no-code", "bark-ok-string"];

  await withServer(
    async (req, res) => {
      const raw = await readRawBody(req);
      const entry = await recordRequest(req, raw, requests);
      const key = entry.json.device_key;
      if (key === "bark-http-500") {
        res.writeHead(500, { "content-type": "text/plain; charset=utf-8" });
        res.end(`internal error ${key} secret-body-marker`);
        return;
      }
      if (key === "bark-html") {
        res.writeHead(200, { "content-type": "text/html; charset=utf-8" });
        res.end(`<html><body>raw html secret ${key}</body></html>`);
        return;
      }
      if (key === "bark-no-code") {
        writeJson(res, 200, { message: `provider raw message ${key}` });
        return;
      }
      writeJson(res, 200, { code: "200", message: "success" });
    },
    async ({ baseUrl }) => {
      const outcomes = await sendBark({ serverUrl: baseUrl, keys }, { title: "t", body: "b" }, {
        timeout: 3000,
        fetchImpl: nativeFetch
      });

      assert.deepEqual(outcomes, [
        { success: false, code: "HTTP", message: "HTTP 500" },
        { success: false, code: "PROVIDER", message: "Bark 返回内容无法解析" },
        { success: false, code: "PROVIDER", message: "Bark 返回业务错误" },
        { success: true }
      ]);
      assert.equal(requests.length, 4);
      for (const request of requests) {
        assert.equal(request.method, "POST");
        assert.equal(request.url, "/push");
      }
      assertSafe(outcomes, [
        ...keys,
        "secret-body-marker",
        "internal error",
        "raw html secret",
        "raw html",
        "provider raw message",
        "http://127.0.0.1",
        "/push"
      ]);
    }
  );
});

test("Bark over real HTTP: a hung response and a hung response body both map to TIMEOUT 请求超时", async () => {
  const requests = [];
  const keys = ["bark-hang-headers", "bark-hang-body"];

  await withServer(
    async (req, res) => {
      const raw = await readRawBody(req);
      const entry = await recordRequest(req, raw, requests);
      if (entry.json.device_key === "bark-hang-headers") {
        // Deliberately never write a response.
        return;
      }
      // 2xx headers plus an incomplete JSON body, then never end it.
      res.writeHead(200, { "content-type": "application/json; charset=utf-8" });
      res.write('{"code":');
    },
    async ({ baseUrl }) => {
      const startedAt = Date.now();
      const outcomes = await sendBark({ serverUrl: baseUrl, keys }, { title: "t", body: "b" }, {
        timeout: 120,
        fetchImpl: nativeFetch
      });
      const elapsed = Date.now() - startedAt;

      assert.deepEqual(outcomes, [
        { success: false, code: "TIMEOUT", message: "请求超时" },
        { success: false, code: "TIMEOUT", message: "请求超时" }
      ]);
      assert.equal(requests.length, 2);
      assert.equal(elapsed < 1500, true, `timeout took ${elapsed}ms`);
      assertSafe(outcomes, [...keys, baseUrl, "127.0.0.1", "/push", '{"code":']);
    }
  );
});

test("Bark over real HTTP: connection refused maps to NETWORK without leaking the URL or key", async () => {
  const baseUrl = await closedPortBaseUrl();
  const outcomes = await sendBark(
    { serverUrl: baseUrl, keys: ["bark-key-secret-connection"] },
    { title: "t", body: "b" },
    { timeout: 2000, fetchImpl: nativeFetch }
  );
  assert.deepEqual(outcomes, [{ success: false, code: "NETWORK", message: "网络请求失败" }]);
  assertSafe(outcomes, [baseUrl, "127.0.0.1", "bark-key-secret-connection", "ECONNREFUSED", "/push"]);
});

// ---------------------------------------------------------------------------
// Telegram
// ---------------------------------------------------------------------------

const TG_TOKEN = "123456:telegram-secret-token";
const TG_CHAT = "-100987654321";
const TG_OFFICIAL_URL = `https://api.telegram.org/bot${TG_TOKEN}/sendMessage`;

test("Telegram over real HTTP: all three modes reach sendMessage with escaped titles, verbatim bodies, string chat_id and Open button", async () => {
  const requests = [];
  const seenUrls = [];

  await withServer(
    async (req, res) => {
      const raw = await readRawBody(req);
      await recordRequest(req, raw, requests);
      writeJson(res, 200, { ok: true, result: { message_id: requests.length } });
    },
    async ({ baseUrl }) => {
      // Keep the official Telegram URL visible to the adapter while actually
      // talking to the local HTTP server.
      const fetchImpl = (url, init) => {
        seenUrls.push(url);
        return nativeFetch(`${baseUrl}/telegram`, init);
      };
      const config = { botToken: TG_TOKEN, chatId: TG_CHAT };

      const plain = await sendTelegram(
        config,
        { title: "部署 <完成> & 100%", body: "<b>原样标签</b> & _不转义_" },
        { timeout: 3000, fetchImpl }
      );
      const expectedPlain = {
        chat_id: "-100987654321",
        text: "部署 <完成> & 100%\n<b>原样标签</b> & _不转义_"
      };

      const html = await sendTelegram(
        { ...config, parseMode: "HTML" },
        {
          title: "5 < 6 & \"ok\" >",
          body: "<b>部署完成</b> & <a href=\"https://example.org/?a=1&b=2\">日志</a>",
          parseMode: "HTML",
          url: "https://example.org/open?a=1&b=2"
        },
        { timeout: 3000, fetchImpl }
      );
      const expectedHtml = {
        chat_id: "-100987654321",
        text:
          "5 &lt; 6 &amp; \"ok\" &gt;\n<b>部署完成</b> & <a href=\"https://example.org/?a=1&b=2\">日志</a>",
        parse_mode: "HTML",
        reply_markup: {
          inline_keyboard: [[{ text: "Open", url: "https://example.org/open?a=1&b=2" }]]
        }
      };

      const markdown = await sendTelegram(
        { ...config, parseMode: "MarkdownV2" },
        {
          title: "m-notify",
          body: "*bold* _italic_ [link](https://example.org) `code`",
          parseMode: "MarkdownV2",
          url: "https://example.org/open"
        },
        { timeout: 3000, fetchImpl }
      );
      const expectedMarkdown = {
        chat_id: "-100987654321",
        text: "m\\-notify\n*bold* _italic_ [link](https://example.org) `code`",
        parse_mode: "MarkdownV2",
        reply_markup: {
          inline_keyboard: [[{ text: "Open", url: "https://example.org/open" }]]
        }
      };

      assert.deepEqual(plain, [{ success: true }]);
      assert.deepEqual(html, [{ success: true }]);
      assert.deepEqual(markdown, [{ success: true }]);
      assert.deepEqual(seenUrls, [TG_OFFICIAL_URL, TG_OFFICIAL_URL, TG_OFFICIAL_URL]);
      assert.equal(requests.length, 3);
      for (const request of requests) {
        assert.equal(request.method, "POST");
        assert.equal(request.url, "/telegram");
        assert.match(request.headers["content-type"], /^application\/json/);
        assert.equal(request.headers.authorization, undefined);
      }
      assert.deepEqual(requests[0].json, expectedPlain);
      assert.equal("parse_mode" in requests[0].json, false);
      assert.equal("reply_markup" in requests[0].json, false);
      assert.equal(requests[0].json.text.startsWith("<b>"), false);
      assert.deepEqual(requests[1].json, expectedHtml);
      assert.deepEqual(requests[2].json, expectedMarkdown);
      assert.equal(requests[0].raw.includes("部署 <完成>"), true);
      assertSafe(
        [...plain, ...html, ...markdown],
        [TG_TOKEN, "telegram-secret-token", TG_CHAT, TG_OFFICIAL_URL, "原样标签", "部署完成"]
      );
    }
  );
});

test("Telegram over real HTTP: business errors, non-2xx responses and invalid JSON stay safe and leak no description", async () => {
  const requests = [];
  const seenUrls = [];

  await withServer(
    async (req, res) => {
      const raw = await readRawBody(req);
      const entry = await recordRequest(req, raw, requests);
      const title = entry.json.text.split("\n")[0];
      if (title === "tg-business") {
        writeJson(res, 200, {
          ok: false,
          error_code: 400,
          description: `Bad Request: chat not found chat_id=${TG_CHAT} token=${TG_TOKEN}`
        });
        return;
      }
      if (title === "tg-http-401") {
        writeJson(res, 401, {
          ok: false,
          error_code: 401,
          description: `Unauthorized token=${TG_TOKEN} chat=${TG_CHAT}`
        });
        return;
      }
      if (title === "tg-html") {
        res.writeHead(200, { "content-type": "text/html; charset=utf-8" });
        res.end(`<html><body>bad gateway raw ${TG_TOKEN} ${TG_CHAT}</body></html>`);
        return;
      }
      writeJson(res, 200, { ok: true, result: { message_id: 9 } });
    },
    async ({ baseUrl }) => {
      const fetchImpl = (url, init) => {
        seenUrls.push(url);
        return nativeFetch(`${baseUrl}/telegram`, init);
      };
      const config = { botToken: TG_TOKEN, chatId: TG_CHAT };
      const send = async (title) =>
        sendTelegram(config, { title, body: "正文" }, { timeout: 3000, fetchImpl });

      const business = await send("tg-business");
      const http401 = await send("tg-http-401");
      const invalid = await send("tg-html");
      const accepted = await send("tg-ok");

      assert.deepEqual(business, [{ success: false, code: "PROVIDER", message: "Telegram 返回业务错误" }]);
      assert.deepEqual(http401, [{ success: false, code: "HTTP", message: "HTTP 401" }]);
      assert.deepEqual(invalid, [{ success: false, code: "PROVIDER", message: "Telegram 返回内容无法解析" }]);
      assert.deepEqual(accepted, [{ success: true }]);
      assert.equal(requests.length, 4);
      assert.deepEqual(seenUrls, [TG_OFFICIAL_URL, TG_OFFICIAL_URL, TG_OFFICIAL_URL, TG_OFFICIAL_URL]);
      assertSafe(
        [...business, ...http401, ...invalid, ...accepted],
        [TG_TOKEN, "telegram-secret-token", TG_CHAT, TG_OFFICIAL_URL, "Bad Request", "chat not found", "Unauthorized", "bad gateway", "raw"]
      );
    }
  );
});

test("Telegram over real HTTP: hanging headers and a hanging response body both map to TIMEOUT 请求超时", async () => {
  const requests = [];
  const fetchImpl = (url, init) => {
    const path = url.includes("token-hang-body") ? "/hang-body" : "/hang-headers";
    return nativeFetch(`${localBaseUrl}${path}`, init);
  };
  let localBaseUrl = "";

  await withServer(
    async (req, res) => {
      const raw = await readRawBody(req);
      await recordRequest(req, raw, requests);
      if (req.url === "/hang-headers") {
        return;
      }
      res.writeHead(200, { "content-type": "application/json; charset=utf-8" });
      res.write('{"ok":');
    },
    async ({ baseUrl }) => {
      localBaseUrl = baseUrl;
      const startedAt = Date.now();
      const [headersHang, bodyHang] = await Promise.all([
        sendTelegram(
          { botToken: "123:token-hang-headers", chatId: TG_CHAT },
          { title: "t", body: "b" },
          { timeout: 120, fetchImpl }
        ),
        sendTelegram(
          { botToken: "123:token-hang-body", chatId: TG_CHAT },
          { title: "t", body: "b" },
          { timeout: 120, fetchImpl }
        )
      ]);
      const elapsed = Date.now() - startedAt;

      assert.deepEqual(headersHang, [{ success: false, code: "TIMEOUT", message: "请求超时" }]);
      assert.deepEqual(bodyHang, [{ success: false, code: "TIMEOUT", message: "请求超时" }]);
      assert.equal(requests.length, 2);
      assert.equal(elapsed < 1500, true, `timeout took ${elapsed}ms`);
      assertSafe(
        [...headersHang, ...bodyHang],
        ["token-hang-headers", "token-hang-body", TG_CHAT, "api.telegram.org", baseUrl, "127.0.0.1", '{"ok":']
      );
    }
  );
});

test("Telegram over real HTTP: transport failure maps to NETWORK without leaking token, chat id or URL", async () => {
  const closedBaseUrl = await closedPortBaseUrl();
  const seenUrls = [];
  const fetchImpl = (url, init) => {
    seenUrls.push(url);
    return nativeFetch(`${closedBaseUrl}/telegram`, init);
  };
  const outcomes = await sendTelegram(
    { botToken: TG_TOKEN, chatId: TG_CHAT },
    { title: "t", body: "b" },
    { timeout: 2000, fetchImpl }
  );
  assert.deepEqual(outcomes, [{ success: false, code: "NETWORK", message: "网络请求失败" }]);
  assert.deepEqual(seenUrls, [TG_OFFICIAL_URL]);
  assertSafe(outcomes, [TG_TOKEN, "telegram-secret-token", TG_CHAT, closedBaseUrl, "127.0.0.1", "api.telegram.org"]);
});

// ---------------------------------------------------------------------------
// ntfy
// ---------------------------------------------------------------------------

test("ntfy over real HTTP: multi-server root publish, UTF-8 JSON with all options, per-server Bearer, ordered outcomes and safe 403", async () => {
  const slowRequests = [];
  const forbiddenRequests = [];
  const slow = await startServer(async (req, res) => {
    const raw = await readRawBody(req);
    await recordRequest(req, raw, slowRequests);
    await delay(60);
    writeJson(res, 200, { id: "ntfy-response-id-must-be-ignored", topic: "topic-alpha" });
  });
  const forbidden = await startServer(async (req, res) => {
    const raw = await readRawBody(req);
    await recordRequest(req, raw, forbiddenRequests);
    writeJson(res, 403, {
      error: "forbidden topic-beta",
      token: "ntfy-token-b",
      hint: "secret server text"
    });
  });

  try {
    const message = {
      title: "服务异常 🚨",
      body: "磁盘使用率 91%\n请检查服务器",
      priority: 4,
      tags: ["warning", "服务器"],
      click: "https://example.org/status?x=1&y=2",
      delay: "30m",
      markdown: true
    };
    const startedAt = Date.now();
    const outcomes = await sendNtfy(
      {
        servers: [
          { baseUrl: slow.baseUrl, topic: "topic-alpha", token: "ntfy-token-a" },
          { baseUrl: forbidden.baseUrl, topic: "topic-beta", token: "ntfy-token-b" }
        ]
      },
      message,
      { timeout: 3000, fetchImpl: nativeFetch }
    );
    const elapsed = Date.now() - startedAt;

    // The forbidden server answers first, yet outcomes stay in config order.
    assert.deepEqual(outcomes, [
      { success: true },
      { success: false, code: "HTTP", message: "HTTP 403" }
    ]);
    assert.equal(elapsed >= 40, true, "slow target should actually have been waited for");
    assert.equal(slowRequests.length, 1);
    assert.equal(forbiddenRequests.length, 1);

    const expectedFields = {
      message: message.body,
      title: message.title,
      priority: message.priority,
      tags: message.tags,
      click: message.click,
      delay: message.delay,
      markdown: message.markdown
    };
    const expectedSlow = { topic: "topic-alpha", ...expectedFields };
    assert.equal(slowRequests[0].method, "POST");
    assert.equal(slowRequests[0].url, "/");
    assert.match(slowRequests[0].headers["content-type"], /^application\/json/);
    assert.equal(slowRequests[0].headers.authorization, "Bearer ntfy-token-a");
    assert.deepEqual(slowRequests[0].json, expectedSlow);
    assert.equal(typeof slowRequests[0].json.priority, "number");
    assert.equal(Array.isArray(slowRequests[0].json.tags), true);
    // Real UTF-8 on the wire: Chinese and emoji are not escaped.
    assert.equal(slowRequests[0].raw.includes("服务异常 🚨"), true);
    assert.equal(slowRequests[0].raw.includes("磁盘使用率 91%"), true);

    assert.equal(forbiddenRequests[0].method, "POST");
    assert.equal(forbiddenRequests[0].url, "/");
    assert.equal(forbiddenRequests[0].headers.authorization, "Bearer ntfy-token-b");
    assert.deepEqual(forbiddenRequests[0].json, { topic: "topic-beta", ...expectedFields });

    assertSafe(outcomes, [
      "ntfy-token-a",
      "ntfy-token-b",
      "topic-alpha",
      "topic-beta",
      slow.baseUrl,
      forbidden.baseUrl,
      "127.0.0.1",
      "forbidden",
      "secret server text",
      "服务异常",
      "磁盘使用率"
    ]);
  } finally {
    await slow.close();
    await forbidden.close();
  }
});

test("ntfy over real HTTP: minimal message without token sends no Authorization and accepts 2xx with an invalid JSON body", async () => {
  const requests = [];

  await withServer(
    async (req, res) => {
      const raw = await readRawBody(req);
      const entry = await recordRequest(req, raw, requests);
      if (entry.json.topic === "alerts") {
        res.writeHead(200, { "content-type": "text/plain; charset=utf-8" });
        res.end("not-json-at-all");
        return;
      }
      res.writeHead(204);
      res.end();
    },
    async ({ baseUrl }) => {
      const first = await sendNtfy(
        { servers: [{ baseUrl, topic: "alerts" }] },
        { title: "标题", body: "正文" },
        { timeout: 3000, fetchImpl: nativeFetch }
      );
      const second = await sendNtfy(
        { servers: [{ baseUrl: `${baseUrl}/`, topic: "empty", token: "   " }] },
        { title: "t", body: "b", markdown: false },
        { timeout: 3000, fetchImpl: nativeFetch }
      );

      assert.deepEqual(first, [{ success: true }]);
      assert.deepEqual(second, [{ success: true }]);
      assert.equal(requests.length, 2);
      for (const request of requests) {
        assert.equal(request.method, "POST");
        assert.equal(request.url, "/");
        assert.match(request.headers["content-type"], /^application\/json/);
        assert.equal(request.headers.authorization, undefined);
      }
      assert.deepEqual(requests[0].json, { topic: "alerts", message: "正文", title: "标题" });
      assert.deepEqual(Object.keys(requests[0].json), ["topic", "message", "title"]);
      assert.equal(requests[0].raw.includes("正文"), true);
      assert.equal(requests[0].raw.includes("标题"), true);
      assert.deepEqual(requests[1].json, { topic: "empty", message: "b", title: "t" });
    }
  );
});

test("ntfy over real HTTP: 401 maps to HTTP 401 and never leaks the error response or credentials", async () => {
  const requests = [];

  await withServer(
    async (req, res) => {
      const raw = await readRawBody(req);
      await recordRequest(req, raw, requests);
      writeJson(res, 401, {
        error: "unauthorized",
        token: "ntfy-secret-token-401",
        topic: "topic-private",
        hint: "raw unauthorized response"
      });
    },
    async ({ baseUrl }) => {
      const outcomes = await sendNtfy(
        { servers: [{ baseUrl, topic: "topic-private", token: "ntfy-secret-token-401" }] },
        { title: "t", body: "b" },
        { timeout: 3000, fetchImpl: nativeFetch }
      );
      assert.deepEqual(outcomes, [{ success: false, code: "HTTP", message: "HTTP 401" }]);
      assert.equal(requests.length, 1);
      assert.equal(requests[0].url, "/");
      assert.equal(requests[0].headers.authorization, "Bearer ntfy-secret-token-401");
      assertSafe(outcomes, [
        "ntfy-secret-token-401",
        "topic-private",
        baseUrl,
        "127.0.0.1",
        "unauthorized",
        "raw unauthorized response"
      ]);
    }
  );
});

test("ntfy over real HTTP: a 2xx response whose body never ends still resolves as success promptly", async () => {
  const requests = [];
  await withServer(
    async (req, res) => {
      const raw = await readRawBody(req);
      await recordRequest(req, raw, requests);
      res.writeHead(200, { "content-type": "application/json; charset=utf-8" });
      res.write('{"id":"incomplete-body');
      // Deliberately never end the response body.
    },
    async ({ baseUrl }) => {
      const startedAt = Date.now();
      const outcomes = await sendNtfy(
        { servers: [{ baseUrl, topic: "topic-stream", token: "ntfy-token-stream" }] },
        { title: "t", body: "b" },
        { timeout: 1200, fetchImpl: nativeFetch }
      );
      const elapsed = Date.now() - startedAt;
      assert.deepEqual(outcomes, [{ success: true }]);
      assert.equal(requests.length, 1);
      // Must not wait for the body (or the 1200ms timeout would be hit).
      assert.equal(elapsed < 800, true, `ntfy waited ${elapsed}ms for the response body`);
      assertSafe(outcomes, ["ntfy-token-stream", "topic-stream", baseUrl, '{"id"']);
    }
  );
});

test("ntfy over real HTTP: a hung server times out as TIMEOUT while a sibling target succeeds in place", async () => {
  const goodRequests = [];
  const hangRequests = [];
  const good = await startServer(async (req, res) => {
    const raw = await readRawBody(req);
    await recordRequest(req, raw, goodRequests);
    writeJson(res, 200, { id: "good" });
  });
  const hang = await startServer(async (req, res) => {
    const raw = await readRawBody(req);
    await recordRequest(req, raw, hangRequests);
    // Deliberately never write a response.
  });

  try {
    const startedAt = Date.now();
    const outcomes = await sendNtfy(
      {
        servers: [
          { baseUrl: good.baseUrl, topic: "topic-good" },
          { baseUrl: hang.baseUrl, topic: "topic-hang", token: "ntfy-token-hang" }
        ]
      },
      { title: "t", body: "b" },
      { timeout: 120, fetchImpl: nativeFetch }
    );
    const elapsed = Date.now() - startedAt;

    assert.deepEqual(outcomes, [
      { success: true },
      { success: false, code: "TIMEOUT", message: "请求超时" }
    ]);
    assert.equal(goodRequests.length, 1);
    assert.equal(hangRequests.length, 1);
    assert.equal(elapsed < 1500, true, `timeout took ${elapsed}ms`);
    assertSafe(outcomes, [
      "topic-good",
      "topic-hang",
      "ntfy-token-hang",
      good.baseUrl,
      hang.baseUrl,
      "127.0.0.1"
    ]);
  } finally {
    await good.close();
    await hang.close();
  }
});

test("ntfy over real HTTP: transport failure maps to NETWORK without leaking URL, topic or token", async () => {
  const baseUrl = await closedPortBaseUrl();
  const outcomes = await sendNtfy(
    { servers: [{ baseUrl, topic: "topic-secret", token: "ntfy-secret-token-net" }] },
    { title: "t", body: "b", click: "https://example.org/private" },
    { timeout: 2000, fetchImpl: nativeFetch }
  );
  assert.deepEqual(outcomes, [{ success: false, code: "NETWORK", message: "网络请求失败" }]);
  assertSafe(outcomes, [
    "topic-secret",
    "ntfy-secret-token-net",
    baseUrl,
    "127.0.0.1",
    "example.org/private",
    "ECONNREFUSED"
  ]);
});

// ---------------------------------------------------------------------------
// End-to-end through the public SDK with the real adapters
// ---------------------------------------------------------------------------

test("createNotifier with real adapters sends 2 Bark + 1 Telegram + 2 ntfy targets; one ntfy timeout yields 4/5", async () => {
  const requests = { bark: [], telegram: [], ntfy: [] };

  await withServer(
    async (req, res) => {
      const raw = await readRawBody(req);
      const entry = { method: req.method, url: req.url, headers: req.headers, raw, json: JSON.parse(raw) };
      if (req.url === "/push") {
        requests.bark.push(entry);
        writeJson(res, 200, { code: 200, message: "success" });
        return;
      }
      if (req.url === "/telegram") {
        requests.telegram.push(entry);
        writeJson(res, 200, { ok: true, result: { message_id: 1 } });
        return;
      }
      if (req.url === "/") {
        requests.ntfy.push(entry);
        if (entry.json.topic === "topic-timeout") {
          // Deliberately never write a response for the second ntfy target.
          return;
        }
        writeJson(res, 200, { id: "accepted" });
        return;
      }
      writeJson(res, 404, { error: "unexpected route in test server" });
    },
    async ({ baseUrl }) => {
      const notifier = createNotifier({
        bark: {
          serverUrl: baseUrl,
          keys: ["integration-bark-key-1", "integration-bark-key-2"]
        },
        telegram: {
          botToken: "123456:integration-secret-token",
          chatId: "-100424242",
          parseMode: "MarkdownV2"
        },
        ntfy: {
          servers: [
            { baseUrl, topic: "topic-ok", token: "integration-ntfy-token" },
            { baseUrl, topic: "topic-timeout" }
          ]
        },
        timeout: 200,
        fetch: (url, init) =>
          nativeFetch(url.startsWith("https://api.telegram.org/") ? `${baseUrl}/telegram` : url, init)
      });

      const report = await notifier.send({
        channel: "all",
        message: "构建 #42 成功",
        title: "CI 部署 v1.0",
        url: "https://example.org/log",
        group: "backup",
        priority: "high",
        tags: ["build", "success"],
        click: "https://example.org/status",
        delay: "30m",
        markdown: true
      });

      assert.deepEqual(report, {
        channel: "all",
        totalCount: 5,
        successCount: 4,
        failures: [{ target: "ntfy#2", code: "TIMEOUT", message: "请求超时" }],
        results: [
          { target: "bark#1", success: true },
          { target: "bark#2", success: true },
          { target: "telegram#1", success: true },
          { target: "ntfy#1", success: true },
          { target: "ntfy#2", success: false, code: "TIMEOUT", message: "请求超时" }
        ]
      });

      // Bark: two targets, each with url/group, no ntfy/Telegram-only fields.
      assert.equal(requests.bark.length, 2);
      assert.deepEqual(requests.bark.map((request) => request.json.device_key).sort(), [
        "integration-bark-key-1",
        "integration-bark-key-2"
      ]);
      for (const request of requests.bark) {
        assert.equal(request.url, "/push");
        assert.deepEqual(request.json, {
          device_key: request.json.device_key,
          title: "CI 部署 v1.0",
          body: "构建 #42 成功",
          url: "https://example.org/log",
          group: "backup"
        });
      }

      // Telegram: config parseMode applies when input has none; title escaped, body raw, url -> Open.
      assert.equal(requests.telegram.length, 1);
      assert.deepEqual(requests.telegram[0].json, {
        chat_id: "-100424242",
        text: "CI 部署 v1\\.0\n构建 #42 成功",
        parse_mode: "MarkdownV2",
        reply_markup: {
          inline_keyboard: [[{ text: "Open", url: "https://example.org/log" }]]
        }
      });

      // ntfy: both servers receive the same JSON publish with every option; only the
      // token-bearing target sends Authorization. `click` (not `url`) is used.
      assert.equal(requests.ntfy.length, 2);
      const ntfyByTopic = Object.fromEntries(requests.ntfy.map((request) => [request.json.topic, request]));
      assert.equal(ntfyByTopic["topic-ok"].url, "/");
      assert.equal(ntfyByTopic["topic-ok"].headers.authorization, "Bearer integration-ntfy-token");
      assert.equal(ntfyByTopic["topic-timeout"].url, "/");
      assert.equal(ntfyByTopic["topic-timeout"].headers.authorization, undefined);
      for (const request of requests.ntfy) {
        assert.deepEqual(request.json, {
          topic: request.json.topic,
          message: "构建 #42 成功",
          title: "CI 部署 v1.0",
          priority: 4,
          tags: ["build", "success"],
          click: "https://example.org/status",
          delay: "30m",
          markdown: true
        });
      }

      assertSafe(report, [
        "integration-bark-key-1",
        "integration-bark-key-2",
        "integration-secret-token",
        "integration-ntfy-token",
        "-100424242",
        "topic-ok",
        "topic-timeout",
        "构建 #42 成功",
        "CI 部署",
        "backup",
        baseUrl,
        "127.0.0.1"
      ]);
    }
  );
});
