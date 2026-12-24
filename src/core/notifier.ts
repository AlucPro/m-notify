import { realAdapters } from "../channels/index.js";
import {
  buildBarkMessage,
  buildNtfyMessage,
  buildTelegramMessage,
  validateSendInput,
  type NormalizedInput
} from "./input.js";
import { DEFAULT_TIMEOUT, MAX_TIMEOUT } from "./constants.js";
import { draftsFromSdk } from "./config.js";
import { NotifyError } from "./errors.js";
import {
  assertSelector,
  channelList,
  formatConfigErrors,
  planChannel,
  type ChannelPlan,
  type ChannelPlanOk
} from "./plan.js";
import type {
  AdapterContext,
  AdapterOutcome,
  Adapters,
  BarkConfig,
  Channel,
  ChannelSelector,
  ConfigDrafts,
  DeliveryFailureCode,
  DoctorChannel,
  DoctorResult,
  DryRunResult,
  Failure,
  FetchLike,
  NtfyConfig,
  Notifier,
  NotifierConfig,
  NotifierEngine,
  Report,
  SendInput,
  TargetResult,
  TelegramConfig
} from "./types.js";

export interface EngineOptions {
  adapters?: Adapters;
  fetchImpl?: FetchLike;
  /** Overrides config.timeout (used by the CLI --timeout flag). */
  timeout?: number;
}

const DELIVERY_CODES: ReadonlySet<string> = new Set<DeliveryFailureCode>([
  "TIMEOUT",
  "NETWORK",
  "HTTP",
  "PROVIDER"
]);

function resolveTimeout(drafts: ConfigDrafts, options: EngineOptions): number {
  const candidate = options.timeout !== undefined ? options.timeout : drafts.timeout;
  if (candidate === undefined) {
    return DEFAULT_TIMEOUT;
  }
  if (
    typeof candidate !== "number" ||
    !Number.isInteger(candidate) ||
    candidate <= 0 ||
    candidate > MAX_TIMEOUT
  ) {
    throw new NotifyError(
      "INVALID_INPUT",
      `timeout 必须是 1 到 ${MAX_TIMEOUT} 之间的整数（毫秒）`
    );
  }
  return candidate;
}

function resolveFetch(options: EngineOptions): FetchLike {
  const fetchImpl = options.fetchImpl ?? (globalThis.fetch as unknown as FetchLike | undefined);
  if (typeof fetchImpl !== "function") {
    throw new NotifyError("INVALID_INPUT", "fetch 不可用，请传入 fetch 实现");
  }
  return fetchImpl;
}

function normalizeOutcome(target: string, outcome: AdapterOutcome | undefined): TargetResult {
  if (outcome && outcome.success === true) {
    return { target, success: true };
  }
  if (
    outcome &&
    outcome.success === false &&
    typeof outcome.message === "string" &&
    outcome.message.trim() !== "" &&
    DELIVERY_CODES.has(outcome.code)
  ) {
    return { target, success: false, code: outcome.code, message: outcome.message };
  }
  return { target, success: false, code: "PROVIDER", message: "发送失败" };
}

async function runChannel(
  plan: ChannelPlanOk,
  input: NormalizedInput,
  adapters: Adapters,
  context: AdapterContext
): Promise<TargetResult[]> {
  let outcomes: AdapterOutcome[] = [];
  try {
    if (plan.channel === "bark") {
      outcomes = await adapters.bark(
        plan.config as BarkConfig,
        buildBarkMessage(input),
        context
      );
    } else if (plan.channel === "telegram") {
      const config = plan.config as TelegramConfig;
      outcomes = await adapters.telegram(
        config,
        buildTelegramMessage(input, config.parseMode),
        context
      );
    } else {
      outcomes = await adapters.ntfy(
        plan.config as NtfyConfig,
        buildNtfyMessage(input),
        context
      );
    }
  } catch {
    // Adapters are expected to map failures to outcomes. Never leak an
    // unexpected adapter error into the report.
    outcomes = [];
  }
  return plan.targetIds.map((target, index) => normalizeOutcome(target, outcomes[index]));
}

function summarize(channel: ChannelSelector, results: TargetResult[]): Report {
  const failures: Failure[] = results
    .filter((result) => !result.success)
    .map((result) => ({
      target: result.target,
      code: result.code ?? "PROVIDER",
      message: result.message ?? "发送失败"
    }));
  return {
    channel,
    totalCount: results.length,
    successCount: results.length - failures.length,
    failures,
    results
  };
}

function planChannels(drafts: ConfigDrafts, channels: Channel[]): ChannelPlan[] {
  return channels.map((channel) => planChannel(channel, drafts[channel]));
}

export function createEngineFromDrafts(drafts: ConfigDrafts, options: EngineOptions = {}): NotifierEngine {
  const adapters = options.adapters ?? realAdapters;

  function runSend(input: SendInput): Promise<Report> {
    return (async () => {
      const normalized = validateSendInput(input);
      const timeout = resolveTimeout(drafts, options);
      const fetchImpl = resolveFetch(options);
      const channels = channelList(normalized.channel);
      const plans = planChannels(drafts, channels);

      if (normalized.channel !== "all") {
        const plan = plans[0]!;
        if (!plan.ok) {
          throw plan.error;
        }
        const results = await runChannel(plan, normalized, adapters, { timeout, fetchImpl });
        return summarize(normalized.channel, results);
      }

      const results: TargetResult[] = [];
      for (const plan of plans) {
        if (!plan.ok) {
          results.push({
            target: plan.channel,
            success: false,
            code: "CONFIG",
            message: plan.error.message
          });
          continue;
        }
        results.push(...(await runChannel(plan, normalized, adapters, { timeout, fetchImpl })));
      }
      return summarize("all", results);
    })();
  }

  function dryRun(input: SendInput): DryRunResult {
    const normalized = validateSendInput(input);
    resolveTimeout(drafts, options);
    const channels = channelList(normalized.channel);
    const plans = planChannels(drafts, channels);
    if (normalized.channel !== "all") {
      const plan = plans[0]!;
      if (!plan.ok) {
        throw plan.error;
      }
      return { mode: "dry-run", channel: normalized.channel, targets: plan.targetIds };
    }
    if (plans.some((plan) => !plan.ok)) {
      throw new NotifyError("CONFIG", formatConfigErrors(plans));
    }
    const targets = plans.flatMap((plan) => (plan.ok ? plan.targetIds : []));
    return { mode: "dry-run", channel: "all", targets };
  }

  function doctor(selector?: ChannelSelector): DoctorResult {
    let selected: Channel[];
    if (selector === undefined) {
      selected = (["bark", "telegram", "ntfy"] as Channel[]).filter((channel) => drafts[channel].declared);
      if (selected.length === 0) {
        throw new NotifyError("CONFIG", "未配置任何渠道");
      }
    } else {
      assertSelector(selector);
      selected = channelList(selector);
    }
    const channels: DoctorChannel[] = selected.map((channel) => {
      const plan = planChannel(channel, drafts[channel]);
      if (!plan.ok) {
        return {
          channel,
          ok: false,
          targetCount: 0,
          targets: [],
          error: { code: "CONFIG", message: plan.error.message }
        };
      }
      return { channel, ok: true, targetCount: plan.targetCount, targets: plan.targetIds };
    });
    return {
      mode: "doctor",
      channels,
      targets: channels.flatMap((channel) => channel.targets),
      ok: channels.every((channel) => channel.ok)
    };
  }

  return { send: runSend, dryRun, doctor };
}

/** Public SDK entry point: uses the bundled channel adapters. */
export function createNotifier(config: NotifierConfig): Notifier {
  const drafts = draftsFromSdk(config);
  const fetchImpl = config.fetch;
  const engine = createEngineFromDrafts(drafts, { fetchImpl });
  return {
    send: (input: SendInput): Promise<Report> => engine.send(input)
  };
}

/** Test/demo entry point with injectable channel adapters. */
export function createNotifierWithAdapters(
  config: NotifierConfig,
  adapters: Adapters,
  fetchImpl?: FetchLike
): Notifier {
  const drafts = draftsFromSdk(config);
  const engine = createEngineFromDrafts(drafts, { adapters, fetchImpl });
  return {
    send: (input: SendInput): Promise<Report> => engine.send(input)
  };
}
