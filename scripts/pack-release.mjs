#!/usr/bin/env node
/**
 * Build (via npm pack's prepack hook) and produce the release artifacts:
 *   release/alucpro-m-notify-<version>.tgz
 *   release/SHA256SUMS
 *   release/m-notify.rb   (rendered from packaging/homebrew/m-notify.rb.tmpl)
 */
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const pkg = JSON.parse(readFileSync(path.join(root, "package.json"), "utf8"));
const version = pkg.version;
const releaseDir = path.join(root, "release");
const tgzName = `alucpro-m-notify-${version}.tgz`;
const tgzPath = path.join(releaseDir, tgzName);
const templatePath = path.join(root, "packaging", "homebrew", "m-notify.rb.tmpl");

function fail(message) {
  console.error(`pack:release failed: ${message}`);
  process.exit(1);
}

if (!/^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?$/.test(version)) {
  fail(`package.json version is not semver: ${version}`);
}

rmSync(releaseDir, { recursive: true, force: true });
mkdirSync(releaseDir, { recursive: true });

const cacheDir = mkdtempSync(path.join(os.tmpdir(), "m-notify-pack-cache-"));
const npmBin = process.platform === "win32" ? "npm.cmd" : "npm";
let packedName;
let fileCount = "unknown";
try {
  const env = {
    ...process.env,
    npm_config_cache: cacheDir,
    npm_config_update_notifier: "false",
    npm_config_fund: "false",
    npm_config_audit: "false"
  };
  const build = spawnSync(npmBin, ["run", "build"], {
    cwd: root,
    encoding: "utf8",
    timeout: 180000,
    env
  });
  if (build.error) {
    fail(`could not run npm run build: ${build.error.message}`);
  }
  if (build.status !== 0) {
    console.error(build.stdout);
    console.error(build.stderr);
    fail(`npm run build exited with ${build.status}`);
  }

  // Run prepack separately above; --ignore-scripts keeps npm pack stdout free
  // of build output so it only contains the lifecycle-free tarball result.
  const result = spawnSync(
    npmBin,
    ["pack", "--ignore-scripts", "--pack-destination", releaseDir],
    { cwd: root, encoding: "utf8", timeout: 180000, env }
  );
  if (result.error) {
    fail(`could not run npm pack: ${result.error.message}`);
  }
  if (result.status !== 0) {
    console.error(result.stdout);
    console.error(result.stderr);
    fail(`npm pack exited with ${result.status}`);
  }
  const stdoutLines = result.stdout
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter(Boolean);
  packedName = stdoutLines.at(-1) ?? "";
} finally {
  rmSync(cacheDir, { recursive: true, force: true });
}

if (!existsSync(tgzPath) || packedName !== tgzName) {
  fail(`expected ${tgzName}, got ${packedName || "(none)"}`);
}

const tarList = spawnSync("tar", ["-tzf", tgzPath], { encoding: "utf8", timeout: 30000 });
if (tarList.status === 0) {
  fileCount = String(tarList.stdout.split(/\r?\n/).filter((line) => line && !line.endsWith("/")).length);
}

const sha256 = createHash("sha256").update(readFileSync(tgzPath)).digest("hex");
writeFileSync(path.join(releaseDir, "SHA256SUMS"), `${sha256}  ${tgzName}\n`);

const template = readFileSync(templatePath, "utf8");
const formula = template.replaceAll("{{VERSION}}", version).replaceAll("{{SHA256}}", sha256);
if (formula.includes("{{")) {
  fail("unresolved placeholder in Homebrew formula template");
}
writeFileSync(path.join(releaseDir, "m-notify.rb"), formula);

console.log(`release artifacts (v${version}):`);
console.log(`  ${path.relative(root, tgzPath)}`);
console.log(`  ${path.relative(root, path.join(releaseDir, "SHA256SUMS"))}`);
console.log(`  ${path.relative(root, path.join(releaseDir, "m-notify.rb"))}`);
console.log(`sha256 ${sha256}`);
console.log(`files in tarball: ${fileCount}`);
