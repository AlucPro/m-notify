import process from "node:process";

import { runCli } from "./index.js";

/**
 * Process-level entry point used by bin/m-notify.js. Uses process.env and
 * process.stdin, writes through console, and sets process.exitCode instead of
 * calling process.exit so buffered output can flush.
 */
export async function main(args: string[] = process.argv.slice(2)): Promise<number> {
  let code: number;
  try {
    code = await runCli(args, {
      cwd: process.cwd(),
      env: process.env,
      stdin: process.stdin,
      stdout: console,
      stderr: console,
    });
  } catch {
    // runCli catches expected and unexpected failures itself; this is a last
    // resort so the process never prints a raw stack for internal errors.
    console.error("INTERNAL: 发生内部错误");
    code = 2;
  }
  process.exitCode = code;
  return code;
}
