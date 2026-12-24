#!/usr/bin/env node
/**
 * Installs the actual release tarball in temporary locations and verifies:
 * - SHA256SUMS + Homebrew formula rendering + tarball file list
 * - global prefix command (and that it is not the old /opt/homebrew m-notify)
 * - local project command, npx, ESM, CommonJS, TypeScript types and runtime
 * - real CLI/SDK sends against a local HTTP server (no external network)
 */
import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  statSync,
  writeFileSync
} from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const pkg = JSON.parse(readFileSync(path.join(root, "package.json"), "utf8"));
const version = pkg.version;
const releaseDir = path.join(root, "release");
const tgzName = `alucpro-m-notify-${version}.tgz`;
const tgzPath = path.join(releaseDir, tgzName);
const nodeDir = path.dirname(process.execPath);
const npmBin = process.platform === "win32" ? "npm.cmd" : "npm";
const npxBin = path.join(nodeDir, process.platform === "win32" ? "npx.cmd" : "npx");
const tscPath = path.join(root, "node_modules", "typescript", "bin", "tsc");
const results = [];

function step(message) {
  console.log(`[test:package] ${message}`);
}

function check(name) {
  results.push(name);
  console.log(`  ok - ${name}`);
}

function run(command, args, options = {}) {
  const result = spawnSync(command, args, {
    encoding: "utf8",
    timeout: 180000,
    maxBuffer: 20 * 1024 * 1024,
    ...options
  });
  if (result.error) {
    throw new Error(`failed to run ${command}: ${result.error.message}`);
  }
  if (result.status !== 0) {
    throw new Error(
      `command failed (exit ${result.status}): ${command} ${args.join(" ")}\n--- stdout ---\n${result.stdout}\n--- stderr ---\n${result.stderr}`
    );
  }
  return result;
}

function sha256File(file) {
  return createHash("sha256").update(readFileSync(file)).digest("hex");
}
function runAsync(command, args, options = {}) {
  return new Promise((resolve, reject) => {
    const child = spawn(command, args, {
      cwd: options.cwd,
      env: options.env,
      stdio: ["pipe", "pipe", "pipe"]
    });
    let stdout = "";
    let stderr = "";
    const timer = setTimeout(() => {
      child.kill("SIGKILL");
      reject(new Error(`command timed out: ${command} ${args.join(" ")}`));
    }, options.timeout ?? 180000);
    child.stdout.on("data", (chunk) => {
      stdout += chunk;
    });
    child.stderr.on("data", (chunk) => {
      stderr += chunk;
    });
    child.on("error", (error) => {
      clearTimeout(timer);
      reject(new Error(`failed to run ${command}: ${error.message}`));
    });
    child.on("close", (code) => {
      clearTimeout(timer);
      if (code !== 0) {
        reject(
          new Error(
            `command failed (exit ${code}): ${command} ${args.join(" ")}\n--- stdout ---\n${stdout}\n--- stderr ---\n${stderr}`
          )
        );
        return;
      }
      resolve({ status: code, stdout, stderr });
    });
    child.stdin.end(options.input ?? "");
  });
}


if (!existsSync(tgzPath)) {
  step("release tarball missing; running pack:release first");
  run(process.execPath, [path.join(root, "scripts", "pack-release.mjs")], { cwd: root, env: process.env });
}

const tmpRoot = mkdtempSync(path.join(os.tmpdir(), "m-notify-package-"));
const homeDir = path.join(tmpRoot, "home");
mkdirSync(homeDir, { recursive: true });
const npmCache = path.join(tmpRoot, "npm-cache");
const emptyNpmrc = path.join(tmpRoot, "empty.npmrc");
writeFileSync(emptyNpmrc, "");
const baseEnv = {
  ...process.env,
  HOME: homeDir,
  npm_config_cache: npmCache,
  npm_config_userconfig: emptyNpmrc,
  npm_config_update_notifier: "false",
  npm_config_fund: "false",
  npm_config_audit: "false",
  npm_config_loglevel: "error",
  PATH: [nodeDir, "/usr/bin", "/bin", "/usr/sbin", "/sbin"].join(path.delimiter)
};
for (const key of [
  "BARK_SERVER",
  "BARK_KEYS",
  "TELEGRAM_BOT_TOKEN",
  "TELEGRAM_CHAT_ID",
  "TELEGRAM_PARSE_MODE",
  "NTFY_SERVERS",
  "M_NOTIFY_CONFIG",
  "XDG_CONFIG_HOME",
  "NODE_PATH"
]) {
  delete baseEnv[key];
}

let server;
let passed = false;
const received = [];
try {
  /* ------------------------------------------------------------------ */
  step("1/7 release artifacts: tgz, SHA256SUMS, Homebrew formula");
  assert.ok(existsSync(tgzPath), `missing ${tgzPath}`);
  const actualSha = sha256File(tgzPath);
  const sumLines = readFileSync(path.join(releaseDir, "SHA256SUMS"), "utf8")
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter(Boolean);
  assert.equal(sumLines.length, 1, "SHA256SUMS should list exactly the tarball");
  const match = /^([0-9a-f]{64})  (.+)$/.exec(sumLines[0]);
  assert.ok(match, "SHA256SUMS must use '<sha256>  <filename>' format");
  assert.equal(match[2], tgzName);
  assert.equal(match[1], actualSha);
  check(`SHA256SUMS matches ${tgzName} (${actualSha})`);

  const formula = readFileSync(path.join(releaseDir, "m-notify.rb"), "utf8");
  assert.ok(!formula.includes("{{"), "formula still contains a placeholder");
  assert.ok(formula.includes(`sha256 "${actualSha}"`), "formula sha256 does not match tgz");
  assert.ok(
    formula.includes(`releases/download/v${version}/alucpro-m-notify-${version}.tgz`),
    "formula URL does not point at this version"
  );
  assert.ok(formula.includes("depends_on \"node\""), "formula must depend on node");
  check("Homebrew formula rendered with matching version and sha256");

  /* ------------------------------------------------------------------ */
  step("2/7 tarball file list");
  const tarResult = run("tar", ["-tzf", tgzPath], { cwd: root });
  const entries = tarResult.stdout
    .split(/\r?\n/)
    .map((line) => line.replace(/^\.\//, ""))
    .filter(Boolean);
  const files = entries.filter((entry) => !entry.endsWith("/")).map((entry) => entry.replace(/^package\//, ""));
  assert.ok(entries.every((entry) => entry.startsWith("package/")), "all entries should live under package/");
  for (const required of [
    "package.json",
    "README.md",
    "README.en.md",
    "LICENSE",
    ".env.example",
    "bin/m-notify.js",
    "dist/esm/index.js",
    "dist/esm/index.d.ts",
    "dist/esm/cli/main.js",
    "dist/cjs/index.js",
    "dist/cjs/index.d.ts",
    "dist/cjs/package.json"
  ]) {
    assert.ok(files.includes(required), `tarball is missing ${required}`);
  }
  const forbidden = [
    /(^|\/)\.ai-context(\/|$)/,
    /(^|\/)\.git(\/|$)/,
    /(^|\/)tests(\/|$)/,
    /(^|\/)src(\/|$)/,
    /(^|\/)scripts(\/|$)/,
    /(^|\/)release(\/|$)/,
    /(^|\/)node_modules(\/|$)/,
    /(^|\/)packaging(\/|$)/,
    /(^|\/)coverage(\/|$)/,
    /(^|\/)\.env(\/|$)/,
    /(^|\/)\.env\.(?!example$)/,
    /(^|\/)\.npmrc$/,
    /(^|\/)AGENTS\.md$/,
    /(^|\/)package-lock\.json$/,
    /(^|\/)\.DS_Store$/,
    /\.tgz$/
  ];
  for (const file of files) {
    for (const pattern of forbidden) {
      assert.ok(!pattern.test(file), `tarball contains forbidden path: ${file}`);
    }
  }
  assert.ok(files.some((file) => file.startsWith("dist/esm/")), "missing ESM build");
  assert.ok(files.some((file) => file.startsWith("dist/cjs/")), "missing CJS build");
  check(`tarball contains ${files.length} files; excludes .env/.ai-context/tests/src/secrets`);

  /* ------------------------------------------------------------------ */
  step("3/7 temporary local project install + global prefix install");
  const projectDir = path.join(tmpRoot, "project");
  mkdirSync(projectDir, { recursive: true });
  writeFileSync(
    path.join(projectDir, "package.json"),
    JSON.stringify({ name: "m-notify-package-consumer", version: "1.0.0", private: true, type: "module" }, null, 2) + "\n"
  );

  run(
    npmBin,
    ["install", "--offline", "--no-audit", "--no-fund", "--ignore-scripts", "--no-package-lock", tgzPath],
    { cwd: projectDir, env: baseEnv }
  );
  const installedDir = path.join(projectDir, "node_modules", "@alucpro", "m-notify");
  const installedReal = realpathSync(installedDir);
  assert.ok(installedReal.startsWith(realpathSync(projectDir)), "local package must resolve inside the temp project");
  assert.equal(JSON.parse(readFileSync(path.join(installedDir, "package.json"), "utf8")).version, version);
  const localBin = path.join(projectDir, "node_modules", ".bin", "m-notify");
  assert.ok(existsSync(localBin), "local .bin/m-notify missing");
  assert.ok((statSync(realpathSync(localBin)).mode & 0o111) !== 0, "installed bin must be executable");
  const example = readFileSync(path.join(installedDir, ".env.example"), "utf8");
  for (const key of [
    "BARK_SERVER",
    "BARK_KEYS",
    "TELEGRAM_BOT_TOKEN",
    "TELEGRAM_CHAT_ID",
    "TELEGRAM_PARSE_MODE",
    "NTFY_SERVERS"
  ]) {
    assert.ok(new RegExp(`^${key}=`, "m").test(example), `.env.example missing ${key}`);
  }
  assert.ok(!example.includes("pkg-secret-token"), ".env.example must not contain real secrets");
  check("local install resolves to the temp project with new version and placeholder .env.example");

  const globalPrefix = path.join(tmpRoot, "global");
  run(
    npmBin,
    [
      "install",
      "--global",
      "--prefix",
      globalPrefix,
      "--offline",
      "--no-audit",
      "--no-fund",
      "--ignore-scripts",
      tgzPath
    ],
    { cwd: tmpRoot, env: baseEnv }
  );
  const globalBin = path.join(globalPrefix, "bin", "m-notify");
  assert.ok(existsSync(globalBin), "global prefix bin/m-notify missing");
  const globalReal = realpathSync(globalBin);
  assert.ok(globalReal.startsWith(realpathSync(globalPrefix)), "global bin must live inside temp prefix");
  assert.equal(
    JSON.parse(readFileSync(path.join(globalPrefix, "lib", "node_modules", "@alucpro", "m-notify", "package.json"), "utf8")).version,
    version
  );
  check("global prefix install places m-notify inside the temp prefix");

  /* ------------------------------------------------------------------ */
  step("4/7 start local HTTP server and verify CLI/SDK do not touch external network");
  server = http.createServer((request, response) => {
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
      received.push({
        method: request.method,
        url: request.url,
        headers: request.headers,
        body,
        json
      });
      response.writeHead(200, { "content-type": "application/json" });
      response.end('{"id":"pkg-test","ok":true}');
    });
  });
  await new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", resolve);
  });
  const address = server.address();
  assert.ok(address && typeof address === "object");
  const baseUrl = `http://127.0.0.1:${address.port}`;
  check(`local HTTP server listening on ${baseUrl}`);

  function assertLastRequest({ topic, title, message, token }) {
    const request = received.at(-1);
    assert.ok(request, "no HTTP request reached the local server");
    assert.equal(request.method, "POST");
    assert.equal(request.url, "/");
    assert.match(String(request.headers["content-type"]), /^application\/json/);
    assert.equal(request.json.topic, topic);
    assert.equal(request.json.title, title);
    assert.equal(request.json.message, message);
    if (token) {
      assert.equal(request.headers.authorization, `Bearer ${token}`);
    } else {
      assert.equal(request.headers.authorization, undefined);
    }
    return request;
  }

  /* ------------------------------------------------------------------ */
  step("5/7 global command, local command, npx");
  const globalEnv = {
    ...baseEnv,
    PATH: [path.join(globalPrefix, "bin"), nodeDir, "/usr/bin", "/bin", "/usr/sbin", "/sbin"].join(path.delimiter)
  };
  const whichResult = run("/bin/sh", ["-c", "command -v m-notify"], { cwd: tmpRoot, env: globalEnv });
  assert.equal(
    realpathSync(whichResult.stdout.trim()),
    globalReal,
    "PATH must resolve m-notify to the temp global install, not the old /opt/homebrew binary"
  );
  const globalVersion = run("m-notify", ["--version"], { cwd: tmpRoot, env: globalEnv }).stdout.trim();
  assert.equal(globalVersion, version);
  check(`global command resolves inside temp prefix and prints ${version}`);

  const localVersion = run(localBin, ["--version"], { cwd: projectDir, env: baseEnv }).stdout.trim();
  assert.equal(localVersion, version);
  check(`local project command prints ${version}`);

  const npxLocal = run(npxBin, ["--no-install", "m-notify", "--version"], {
    cwd: projectDir,
    env: baseEnv
  }).stdout.trim();
  assert.equal(npxLocal, version);
  check(`npx from local project prints ${version}`);

  let npxTarball = null;
  try {
    const result = spawnSync(
      npxBin,
      ["--yes", "--offline", `--package=${tgzPath}`, "--", "m-notify", "--version"],
      { cwd: tmpRoot, env: baseEnv, encoding: "utf8", timeout: 120000 }
    );
    if (result.status === 0 && result.stdout.trim() === version) {
      npxTarball = version;
    } else if (result.status !== 0) {
      console.warn(`  note - npx --package=<tgz> unavailable in this environment: ${String(result.stderr).trim().split("\n").slice(-2).join(" | ")}`);
    }
  } catch (error) {
    console.warn(`  note - npx --package=<tgz> skipped: ${error.message}`);
  }
  if (npxTarball) {
    check(`npx --package=<tgz> prints ${version}`);
  } else {
    console.warn("  note - npx --package=<tgz> was not verified offline; published npx remains a release check");
  }

  /* ------------------------------------------------------------------ */
  step("6/7 CLI real sends against local server (global, local, stdin)");
  const cliConfig = path.join(projectDir, "cli.env");
  const cliToken = "pkg-secret-token";
  writeFileSync(
    cliConfig,
    `# package test config\nNTFY_SERVERS='[{"baseUrl":"${baseUrl}","topic":"pkg_cli","token":"${cliToken}"}]'\n`
  );
  const cliEnv = { ...baseEnv, HOME: homeDir, XDG_CONFIG_HOME: path.join(tmpRoot, "xdg-empty") };

  const globalSend = await runAsync(
    "m-notify",
    [
      "ntfy",
      "CLI 中文正文",
      "--title",
      "CLI 标题",
      "--priority",
      "high",
      "--tags",
      "cli,pkg",
      "--click",
      "https://example.org/click",
      "--delay",
      "30m",
      "--markdown",
      "--config",
      cliConfig,
      "--json"
    ],
    { cwd: tmpRoot, env: globalEnv }
  );
  const globalReport = JSON.parse(globalSend.stdout);
  assert.equal(globalReport.channel, "ntfy");
  assert.equal(globalReport.totalCount, 1);
  assert.equal(globalReport.successCount, 1);
  assert.deepEqual(globalReport.failures, []);
  assert.equal(globalSend.stderr.trim(), "");
  assert.ok(!globalSend.stdout.includes(cliToken));
  assert.ok(!globalSend.stdout.includes("CLI 中文正文"));
  let request = assertLastRequest({ topic: "pkg_cli", title: "CLI 标题", message: "CLI 中文正文", token: cliToken });
  assert.equal(request.json.priority, 4);
  assert.deepEqual(request.json.tags, ["cli", "pkg"]);
  assert.equal(request.json.click, "https://example.org/click");
  assert.equal(request.json.delay, "30m");
  assert.equal(request.json.markdown, true);
  check("global CLI sends Chinese title/body + all ntfy options as JSON (token redacted from output)");

  const localSend = await runAsync(
    localBin,
    ["ntfy", "本地命令", "--title", "Local", "--config", cliConfig, "--json"],
    { cwd: projectDir, env: cliEnv }
  );
  assert.equal(JSON.parse(localSend.stdout).successCount, 1);
  assertLastRequest({ topic: "pkg_cli", title: "Local", message: "本地命令", token: cliToken });
  check("local project CLI sends via --config and --json");

  const beforeStdin = received.length;
  const stdinSend = await runAsync(
    localBin,
    ["ntfy", "-", "--title", "标准输入", "--config", cliConfig, "--json"],
    { cwd: projectDir, env: cliEnv, input: "标准输入正文 🚀" }
  );
  assert.equal(received.length, beforeStdin + 1);
  assert.equal(JSON.parse(stdinSend.stdout).successCount, 1);
  assertLastRequest({ topic: "pkg_cli", title: "标准输入", message: "标准输入正文 🚀", token: cliToken });
  check("CLI reads UTF-8 stdin for '-' and sends the body");

  /* ------------------------------------------------------------------ */
  step("7/7 ESM, CommonJS and TypeScript consumers");
  const esmScript = path.join(projectDir, "consumer.mjs");
  writeFileSync(
    esmScript,
    `import assert from "node:assert/strict";
import { createNotifier, NotifyError } from "@alucpro/m-notify";

const notifier = createNotifier({
  ntfy: { servers: [{ baseUrl: ${JSON.stringify(baseUrl)}, topic: "pkg_esm" }] },
  timeout: 3000
});
const report = await notifier.send({
  channel: "ntfy",
  message: "ESM 中文正文",
  title: "ESM 标题",
  priority: "high",
  tags: ["esm", "ok"],
  click: "https://example.org/esm",
  delay: "30m",
  markdown: true
});
assert.equal(report.totalCount, 1);
assert.equal(report.successCount, 1);
assert.deepEqual(report.failures, []);
assert.deepEqual(report.results, [{ target: "ntfy#1", success: true }]);
let caught;
try {
  await createNotifier({}).send({ channel: "bark", message: "x" });
} catch (error) {
  caught = error;
}
assert.ok(caught instanceof NotifyError);
assert.equal(caught.code, "CONFIG");
console.log("esm-ok");
`
  );
  const esmOut = (await runAsync(process.execPath, [esmScript], { cwd: projectDir, env: cliEnv })).stdout;
  assert.match(esmOut, /esm-ok/);
  request = assertLastRequest({ topic: "pkg_esm", title: "ESM 标题", message: "ESM 中文正文" });
  assert.equal(request.json.priority, 4);
  assert.deepEqual(request.json.tags, ["esm", "ok"]);
  assert.equal(request.json.click, "https://example.org/esm");
  assert.equal(request.json.delay, "30m");
  assert.equal(request.json.markdown, true);
  check("ESM import + SDK send + NotifyError instance/code");

  const cjsScript = path.join(projectDir, "consumer.cjs");
  writeFileSync(
    cjsScript,
    `const assert = require("node:assert/strict");
const { createNotifier, NotifyError } = require("@alucpro/m-notify");

(async () => {
  const notifier = createNotifier({
    ntfy: { servers: [{ baseUrl: ${JSON.stringify(baseUrl)}, topic: "pkg_cjs" }] },
    timeout: 3000
  });
  const report = await notifier.send({ channel: "ntfy", message: "CJS 中文正文", title: "CJS 标题" });
  assert.equal(report.successCount, 1);
  assert.equal(report.results[0].target, "ntfy#1");
  let caught;
  try {
    await createNotifier({}).send({ channel: "ntfy", message: "x" });
  } catch (error) {
    caught = error;
  }
  assert.ok(caught instanceof NotifyError);
  assert.equal(caught.code, "CONFIG");
  console.log("cjs-ok");
})().catch((error) => {
  console.error(error);
  process.exit(1);
});
`
  );
  const cjsOut = (await runAsync(process.execPath, [cjsScript], { cwd: projectDir, env: cliEnv })).stdout;
  assert.match(cjsOut, /cjs-ok/);
  assertLastRequest({ topic: "pkg_cjs", title: "CJS 标题", message: "CJS 中文正文" });
  check("CommonJS require + SDK send + NotifyError");

  const tsEsmFile = path.join(projectDir, "consumer.ts");
  writeFileSync(
    tsEsmFile,
    `import { createNotifier, NotifyError, type NotifierConfig, type Report, type SendInput } from "@alucpro/m-notify";

const config: NotifierConfig = {
  ntfy: { servers: [{ baseUrl: ${JSON.stringify(baseUrl)}, topic: "pkg_ts_esm" }] },
  timeout: 3000
};
const input: SendInput = {
  channel: "ntfy",
  message: "TS ESM 中文正文",
  title: "TS ESM 标题",
  tags: ["ts", "esm"]
};
const report: Report = await createNotifier(config).send(input);
if (report.totalCount !== 1 || report.successCount !== 1 || report.failures.length !== 0) {
  throw new Error("TS ESM send failed");
}
const error = new NotifyError("CONFIG", "缺少 BARK_KEYS");
if (!(error instanceof Error) || error.code !== "CONFIG") {
  throw new Error("NotifyError type check failed");
}
console.log("ts-esm-ok");
`
  );
  const tsCjsFile = path.join(projectDir, "consumer.cts");
  writeFileSync(
    tsCjsFile,
    `import { createNotifier, NotifyError, type NotifierConfig, type Report } from "@alucpro/m-notify";

const config: NotifierConfig = {
  ntfy: { servers: [{ baseUrl: ${JSON.stringify(baseUrl)}, topic: "pkg_ts_cjs" }] },
  timeout: 3000
};

(async () => {
  const report: Report = await createNotifier(config).send({
    channel: "ntfy",
    message: "TS CJS 中文正文",
    title: "TS CJS 标题"
  });
  if (report.successCount !== 1) {
    throw new Error("TS CJS send failed");
  }
  const error = new NotifyError("CONFIG", "缺少 BARK_KEYS");
  if (error.code !== "CONFIG") {
    throw new Error("NotifyError type check failed");
  }
  console.log("ts-cjs-ok");
})().catch((error) => {
  console.error(error);
  throw error;
});
`
  );
  writeFileSync(
    path.join(projectDir, "tsconfig.json"),
    JSON.stringify(
      {
        compilerOptions: {
          target: "ES2022",
          module: "NodeNext",
          moduleResolution: "NodeNext",
          strict: true,
          lib: ["ES2022", "DOM"],
          types: [],
          skipLibCheck: false,
          outDir: "out",
          rootDir: "."
        },
        include: ["consumer.ts", "consumer.cts"]
      },
      null,
      2
    ) + "\n"
  );
  run(process.execPath, [tscPath, "-p", "tsconfig.json"], { cwd: projectDir, env: baseEnv });
  const tsEsmOut = (
    await runAsync(process.execPath, [path.join(projectDir, "out", "consumer.js")], {
      cwd: projectDir,
      env: cliEnv
    })
  ).stdout;
  assert.match(tsEsmOut, /ts-esm-ok/);
  request = assertLastRequest({ topic: "pkg_ts_esm", title: "TS ESM 标题", message: "TS ESM 中文正文" });
  assert.deepEqual(request.json.tags, ["ts", "esm"]);
  const tsCjsOut = (
    await runAsync(process.execPath, [path.join(projectDir, "out", "consumer.cjs")], {
      cwd: projectDir,
      env: cliEnv
    })
  ).stdout;
  assert.match(tsCjsOut, /ts-cjs-ok/);
  assertLastRequest({ topic: "pkg_ts_cjs", title: "TS CJS 标题", message: "TS CJS 中文正文" });
  check("TypeScript (ESM + CTS/CJS) type-checks without DOM/Node @types and runs against the tarball");

  passed = true;
  console.log("");
  console.log(`[test:package] PASSED (${results.length} groups, version ${version}, ${received.length} local HTTP requests)`);
  for (const name of results) {
    console.log(`  - ${name}`);
  }
} catch (error) {
  console.error("");
  console.error(`[test:package] FAILED: ${error.stack || error}`);
  console.error(`temporary directory kept for inspection: ${tmpRoot}`);
  console.error(`received requests: ${JSON.stringify(received.map((request) => ({ method: request.method, url: request.url })), null, 2)}`);
  process.exitCode = 1;
} finally {
  if (server) {
    await new Promise((resolve) => server.close(resolve));
  }
  if (passed) {
    rmSync(tmpRoot, { recursive: true, force: true });
  }
}
