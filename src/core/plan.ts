import { CHANNELS } from "./constants.js";
import {
  validateBarkDraft,
  validateNtfyDraft,
  validateTelegramDraft
} from "./config.js";
import { NotifyError } from "./errors.js";
import { isChannelSelector } from "./format.js";
import type {
  BarkConfig,
  Channel,
  ChannelDraft,
  ConfigDrafts,
  NtfyConfig,
  NotifierConfig,
  TelegramConfig
} from "./types.js";

export type ChannelConfig = BarkConfig | TelegramConfig | NtfyConfig;

export interface ChannelPlanOk {
  ok: true;
  channel: Channel;
  config: ChannelConfig;
  targetCount: number;
  targetIds: string[];
}

export interface ChannelPlanError {
  ok: false;
  channel: Channel;
  error: NotifyError;
}

export type ChannelPlan = ChannelPlanOk | ChannelPlanError;

/** Validate one channel's config and assign stable target ids (`bark#1`, ...). */
export function planChannel(channel: Channel, draft: ChannelDraft): ChannelPlan {
  if (channel === "bark") {
    const result = validateBarkDraft(draft);
    if (!result.ok) {
      return { ok: false, channel, error: result.error };
    }
    const targetIds = result.config.keys.map((_, index) => `bark#${index + 1}`);
    return {
      ok: true,
      channel,
      config: result.config,
      targetCount: targetIds.length,
      targetIds
    };
  }
  if (channel === "telegram") {
    const result = validateTelegramDraft(draft);
    if (!result.ok) {
      return { ok: false, channel, error: result.error };
    }
    return {
      ok: true,
      channel,
      config: result.config,
      targetCount: 1,
      targetIds: ["telegram#1"]
    };
  }
  const result = validateNtfyDraft(draft);
  if (!result.ok) {
    return { ok: false, channel, error: result.error };
  }
  const targetIds = result.config.servers.map((_, index) => `ntfy#${index + 1}`);
  return {
    ok: true,
    channel,
    config: result.config,
    targetCount: targetIds.length,
    targetIds
  };
}

export function channelList(selector: "all"): Channel[];
export function channelList(selector: Channel): [Channel];
export function channelList(selector: "all" | Channel): Channel[];
export function channelList(selector: "all" | Channel): Channel[] {
  return selector === "all" ? [...CHANNELS] : [selector];
}

export function assertSelector(selector: unknown): asserts selector is "all" | Channel {
  if (!isChannelSelector(selector)) {
    const rendered = typeof selector === "string" ? selector : "";
    throw new NotifyError(
      "INVALID_INPUT",
      rendered === "" ? "缺少渠道" : `不支持的渠道: ${rendered}`
    );
  }
}

/** Combined message for doctor/dry-run when one or more channels are invalid. */
export function formatConfigErrors(plans: ChannelPlan[]): string {
  return plans
    .filter((plan): plan is ChannelPlanError => !plan.ok)
    .map((plan) => `${plan.channel}: ${plan.error.message}`)
    .join("；");
}

export { CHANNELS };
export type { ConfigDrafts, NotifierConfig };
