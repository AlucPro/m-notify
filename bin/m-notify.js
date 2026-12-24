#!/usr/bin/env node
import { main } from "../dist/esm/cli/main.js";

try {
  await main(process.argv.slice(2));
} catch {
  console.error("INTERNAL: 发生内部错误");
  process.exitCode = 2;
}
