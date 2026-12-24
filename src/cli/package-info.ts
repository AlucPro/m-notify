import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { NotifyError } from "../core/index.js";

/**
 * Compiled CLI files live in `dist/esm/cli/`, three levels below the
 * package root. Keep the version in package.json as the single source of
 * truth instead of duplicating it in source or reading the install dir.
 */
const MODULE_DIR = path.dirname(fileURLToPath(import.meta.url));
const PACKAGE_ROOT = path.resolve(MODULE_DIR, "..", "..", "..");

export interface PackageInfo {
  name: string;
  version: string;
}

let cached: PackageInfo | undefined;

export function getPackageRoot(): string {
  return PACKAGE_ROOT;
}

export function readPackageInfo(): PackageInfo {
  if (cached !== undefined) {
    return cached;
  }

  let parsed: unknown;
  try {
    const raw = readFileSync(path.join(PACKAGE_ROOT, "package.json"), "utf8");
    parsed = JSON.parse(raw);
  } catch {
    throw new NotifyError("INTERNAL", "无法读取包元数据");
  }
  if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) {
    throw new NotifyError("INTERNAL", "无法读取包元数据");
  }
  const record = parsed as Record<string, unknown>;
  const version = record.version;
  if (
    typeof version !== "string" ||
    !/^\d+\.\d+\.\d+(?:[-+][0-9A-Za-z.-]+)?$/.test(version)
  ) {
    throw new NotifyError("INTERNAL", "无法读取包版本");
  }
  const name = typeof record.name === "string" ? record.name : "";
  cached = { name, version };
  return cached;
}

export function getPackageVersion(): string {
  return readPackageInfo().version;
}
