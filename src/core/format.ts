/** Helpers shared by validation and planning. */

export function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

export function isChannel(value: unknown): value is "bark" | "telegram" | "ntfy" {
  return value === "bark" || value === "telegram" || value === "ntfy";
}

export function isChannelSelector(value: unknown): value is "bark" | "telegram" | "ntfy" | "all" {
  return isChannel(value) || value === "all";
}
