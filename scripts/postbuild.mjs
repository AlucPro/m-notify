import { chmodSync, existsSync, mkdirSync, writeFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const cjsDir = path.join(root, "dist", "cjs");
mkdirSync(cjsDir, { recursive: true });
writeFileSync(path.join(cjsDir, "package.json"), JSON.stringify({ type: "commonjs" }) + "\n");

const binFile = path.join(root, "bin", "m-notify.js");
if (existsSync(binFile)) {
  chmodSync(binFile, 0o755);
}
console.log("postbuild: wrote dist/cjs/package.json");
