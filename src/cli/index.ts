import path from "node:path";

import { createEngineFromDrafts, draftsFromEnvValues, NotifyError } from "../core/index.js";
import type {
  Adapters,
  DoctorResult,
  FetchLike,
  NotifyErrorCode,
  SendInput,
} from "../core/index.js";
import {
  initConfigFile,
  loadConfig,
  selectConfigPath,
  type ConfigSource,
  type EnvSource,
} from "./config.js";
import { buildHelpLines } from "./help.js";
import { getPackageVersion } from "./package-info.js";
import { parseArgs, type CliIO } from "./parse.js";
import { readStdin, type StdinSource } from "./stdin.js";

export interface RunCliOptions {
  cwd?: string;
  /**
   * Environment values used for config overrides and M_NOTIFY_CONFIG /
   * XDG_CONFIG_HOME / HOME. Defaults to {} so runCli never reads process.env
   * unless the caller (main) passes it.
   */
  env?: EnvSource;
  stdout?: CliIO;
  stderr?: CliIO;
  fetchImpl?: FetchLike;
  adapters?: Adapters;
  stdin?: StdinSource;
  /** Alias for stdin kept for callers that use the child-process test naming. */
  input?: StdinSource;
  /** Optional home directory override for default config resolution in tests. */
  homedir?: string;
}

function resolveFetchImpl(options: RunCliOptions): FetchLike | undefined {
  return options.fetchImpl ?? (globalThis.fetch as unknown as FetchLike | undefined);
}

function errorDetails(error: unknown): { code: NotifyErrorCode; message: string } {
  if (error instanceof NotifyError) {
    return { code: error.code, message: error.message };
  }
  return { code: "INTERNAL", message: "发生内部错误" };
}

function reportError(error: unknown, json: boolean, stdout: CliIO, stderr: CliIO): number {
  const { code, message } = errorDetails(error);
  if (json) {
    stdout.log(JSON.stringify({ error: { code, message } }));
  } else {
    stderr.error(`${code}: ${message}`);
  }
  return 2;
}

function printDoctor(result: DoctorResult, source: ConfigSource, stdout: CliIO): void {
  const sourceLabel = source.path ?? "环境变量";
  stdout.log(
    `配置来源: ${sourceLabel}（环境变量覆盖: ${source.envOverrides ? "是" : "否"}）`
  );
  for (const channel of result.channels) {
    if (channel.ok) {
      stdout.log(`${channel.channel}: ok（目标数: ${channel.targetCount}）`);
      if (channel.targets.length > 0) {
        stdout.log(`  目标: ${channel.targets.join(", ")}`);
      }
    } else {
      stdout.log(`${channel.channel}: ${channel.error?.message ?? "配置无效"}`);
    }
  }
  const okCount = result.channels.filter((channel) => channel.ok).length;
  const totalTargets = result.targets.length;
  if (result.ok) {
    stdout.log(`检查通过: ${okCount}/${result.channels.length} 个渠道，共 ${totalTargets} 个目标`);
  } else {
    stdout.log(`检查失败: ${okCount}/${result.channels.length} 个渠道通过`);
  }
}

/**
 * Run the CLI with injectable cwd/env/sinks/adapters and return the exit code.
 * Never throws for expected CLI failures and never calls process.exit.
 */
export async function runCli(args: string[], options: RunCliOptions = {}): Promise<number> {
  const argList = Array.isArray(args) ? args : [];
  // Used only when parsing itself fails before the --json flag can be parsed.
  const wantsJson = argList.includes("--json");
  let stdout: CliIO = console;
  let stderr: CliIO = console;

  try {
    const opts: RunCliOptions = options ?? {};
    stdout = opts.stdout ?? console;
    stderr = opts.stderr ?? console;
    const command = parseArgs(argList);

    if (command.kind === "help") {
      for (const line of buildHelpLines(getPackageVersion())) {
        stdout.log(line);
      }
      return command.exitCode;
    }

    if (command.kind === "version") {
      stdout.log(getPackageVersion());
      return 0;
    }

    const cwd = path.resolve(opts.cwd ?? process.cwd());
    const env: EnvSource = opts.env ?? {};
    const homedir = opts.homedir;

    if (command.kind === "init") {
      const selection = selectConfigPath({
        configPath: command.configPath,
        env,
        cwd,
        homedir,
      });
      const created = initConfigFile(selection.path);
      if (command.json) {
        stdout.log(JSON.stringify({ path: created.path }));
      } else {
        stdout.log(`已创建配置模板: ${created.path}`);
      }
      return 0;
    }

    if (command.kind === "doctor") {
      const loaded = loadConfig({
        configPath: command.configPath,
        env,
        cwd,
        homedir,
      });
      const drafts = draftsFromEnvValues(loaded.values);
      const engine = createEngineFromDrafts(drafts, {
        adapters: opts.adapters,
        fetchImpl: resolveFetchImpl(opts),
      });
      const result = engine.doctor(command.selector);
      if (!result.ok) {
        if (command.json) {
          const message = result.channels
            .filter((channel) => !channel.ok)
            .map((channel) => `${channel.channel}: ${channel.error?.message ?? "配置无效"}`)
            .join("；");
          stdout.log(JSON.stringify({ error: { code: "CONFIG", message } }));
        } else {
          printDoctor(result, loaded.source, stdout);
        }
        return 2;
      }
      if (command.json) {
        stdout.log(
          JSON.stringify({
            mode: "doctor",
            source: {
              path: loaded.source.path,
              envOverrides: loaded.source.envOverrides,
            },
            channels: result.channels.map((channel) => ({
              channel: channel.channel,
              targetCount: channel.targetCount,
              ok: channel.ok,
            })),
            targets: result.targets,
          })
        );
      } else {
        printDoctor(result, loaded.source, stdout);
      }
      return 0;
    }

    // Send / dry-run.
    const loaded = loadConfig({
      configPath: command.configPath,
      env,
      cwd,
      homedir,
    });
    let message = command.messageArg;
    if (message === "-") {
      message = await readStdin(opts.stdin ?? opts.input);
    }
    const drafts = draftsFromEnvValues(loaded.values);
    const engine = createEngineFromDrafts(drafts, {
      adapters: opts.adapters,
      fetchImpl: resolveFetchImpl(opts),
      ...(command.timeout !== undefined ? { timeout: command.timeout } : {}),
    });
    const input: SendInput = {
      channel: command.channel,
      message,
      ...command.options,
    };

    if (command.dryRun) {
      const plan = engine.dryRun(input);
      if (command.json) {
        stdout.log(JSON.stringify(plan));
      } else {
        stdout.log(`dry-run: ${plan.targets.join(", ")}`);
      }
      return 0;
    }

    const report = await engine.send(input);
    if (command.json) {
      stdout.log(JSON.stringify(report));
    } else {
      stdout.log(`${report.channel} ${report.successCount}/${report.totalCount}`);
      for (const failure of report.failures) {
        stderr.error(`${failure.target} ${failure.code} ${failure.message}`);
      }
    }
    return report.failures.length > 0 ? 1 : 0;
  } catch (error) {
    return reportError(error, wantsJson, stdout, stderr);
  }
}

export { initConfigFile, loadConfig, parseEnvContent, selectConfigPath } from "./config.js";
export { buildHelpLines, renderHelp } from "./help.js";
export { getPackageRoot, getPackageVersion, readPackageInfo } from "./package-info.js";
export { parseArgs } from "./parse.js";
export type { CliIO, ParsedCommand } from "./parse.js";
export type { StdinSource } from "./stdin.js";
export type {
  ConfigPathSelection,
  ConfigSource,
  EnvSource,
  LoadedConfig,
} from "./config.js";
