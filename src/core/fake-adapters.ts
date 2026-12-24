import type {
  AdapterContext,
  AdapterOutcome,
  Adapters,
  BarkConfig,
  BarkMessage,
  Channel,
  NtfyConfig,
  NtfyMessage,
  TelegramConfig,
  TelegramMessage
} from "./types.js";

export interface FakeCall {
  channel: Channel;
  config: unknown;
  message: unknown;
  timeout: number;
}

export type FakeOutcomeHandler = (
  targetIndex: number,
  call: { config: unknown; message: unknown; timeout: number }
) => AdapterOutcome | Promise<AdapterOutcome>;

export type FakeOutcomeSpec = AdapterOutcome | FakeOutcomeHandler;

export interface FakeScript {
  bark?: FakeOutcomeSpec[];
  telegram?: FakeOutcomeSpec[];
  ntfy?: FakeOutcomeSpec[];
}

export interface FakeAdapters extends Adapters {
  /** Channel adapter invocations in execution order. */
  calls: FakeCall[];
}

function success(): AdapterOutcome {
  return { success: true };
}

async function runChannel(
  channel: Channel,
  targetCount: number,
  config: unknown,
  message: unknown,
  context: AdapterContext,
  script: FakeScript,
  calls: FakeCall[]
): Promise<AdapterOutcome[]> {
  calls.push({ channel, config, message, timeout: context.timeout });
  const specs = script[channel] ?? [];
  const outcomes: AdapterOutcome[] = [];
  for (let index = 0; index < targetCount; index += 1) {
    const spec = specs[index];
    let outcome: AdapterOutcome;
    if (spec === undefined) {
      outcome = success();
    } else if (typeof spec === "function") {
      outcome = await spec(index, { config, message, timeout: context.timeout });
    } else {
      outcome = spec;
    }
    outcomes.push(outcome);
  }
  return outcomes;
}

/**
 * In-memory adapters for core/CLI tests and demos. No network request is made.
 * Missing per-target outcomes default to success.
 */
export function createFakeAdapters(script: FakeScript = {}): FakeAdapters {
  const calls: FakeCall[] = [];
  return {
    calls,
    bark: (config: BarkConfig, message: BarkMessage, context: AdapterContext) =>
      runChannel("bark", config.keys.length, config, message, context, script, calls),
    telegram: (config: TelegramConfig, message: TelegramMessage, context: AdapterContext) =>
      runChannel("telegram", 1, config, message, context, script, calls),
    ntfy: (config: NtfyConfig, message: NtfyMessage, context: AdapterContext) =>
      runChannel("ntfy", config.servers.length, config, message, context, script, calls)
  };
}
