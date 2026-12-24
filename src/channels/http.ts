import type {
  AdapterOutcome,
  DeliveryFailureCode,
  FetchLike,
  FetchResponseLike
} from "../core/types.js";

/** A failed delivery outcome; the only shape adapters may return for a failure. */
export type FailureOutcome = Extract<AdapterOutcome, { success: false }>;

export const TIMEOUT_MESSAGE = "请求超时";
export const NETWORK_MESSAGE = "网络请求失败";
export const GENERIC_PROVIDER_MESSAGE = "发送失败";

const FALLBACK_TIMEOUT_MS = 10_000;
/** Node's setTimeout overflows above 2^31 - 1 ms and fires almost immediately. */
const MAX_TIMER_MS = 2_147_483_647;

export function failure(code: DeliveryFailureCode, message: string): FailureOutcome {
  return { success: false, code, message };
}

export function providerFailure(message: string): FailureOutcome {
  return failure("PROVIDER", message);
}

/**
 * Run one target's work and turn any unexpected exception into a safe
 * PROVIDER failure. Adapters must never reject into the core engine.
 */
export async function runTarget(task: () => Promise<AdapterOutcome>): Promise<AdapterOutcome> {
  try {
    return await task();
  } catch {
    return failure("PROVIDER", GENERIC_PROVIDER_MESSAGE);
  }
}

export function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

interface Deadline {
  signal: AbortSignal;
  /** Rejects when the deadline passes; already handled so it cannot be unhandled. */
  expired: Promise<never>;
  hasExpired(): boolean;
  dispose(): void;
}

class TimeoutSignal extends Error {
  constructor() {
    super("request deadline exceeded");
    this.name = "TimeoutSignal";
  }
}

function normalizeTimeout(timeout: number): number {
  if (typeof timeout === "number" && Number.isFinite(timeout) && timeout > 0) {
    // Core rejects values above MAX_TIMER_MS with INVALID_INPUT; clamp here as
    // defense in depth so a direct adapter caller can never trigger Node's
    // 1 ms setTimeout overflow.
    return Math.min(Math.floor(timeout), MAX_TIMER_MS);
  }
  return FALLBACK_TIMEOUT_MS;
}

/**
 * One deadline per target. The same signal and timer cover both the fetch
 * call and reading/parsing the response body, so a slow server cannot stretch
 * the configured per-target timeout.
 */
function createDeadline(timeout: number): Deadline {
  const controller = new AbortController();
  let timer: ReturnType<typeof setTimeout> | undefined;
  let expired = false;
  const expiredPromise = new Promise<never>((_, reject) => {
    timer = setTimeout(() => {
      expired = true;
      reject(new TimeoutSignal());
      try {
        controller.abort();
      } catch {
        // The deadline has already fired; an abort failure must not escape.
      }
    }, normalizeTimeout(timeout));
  });
  // If the request settles first, the rejection below may never be observed
  // by a race. Mark it handled without changing what Promise.race sees.
  expiredPromise.catch(() => undefined);
  return {
    signal: controller.signal,
    expired: expiredPromise,
    hasExpired: () => expired,
    dispose: () => {
      if (timer !== undefined) {
        clearTimeout(timer);
        timer = undefined;
      }
    }
  };
}

/**
 * Best-effort release of an unused response body so the connection can be
 * reused or closed even when the caller never reads it. Never throws.
 */
function discardBody(response: FetchResponseLike): void {
  try {
    const pending = response.body?.cancel?.();
    if (pending && typeof pending.catch === "function") {
      pending.catch(() => undefined);
    }
  } catch {
    // Cleanup is best-effort; the response is being abandoned either way.
  }
}

function isSuccessStatus(status: number): boolean {
  return typeof status === "number" && Number.isFinite(status) && status >= 200 && status < 300;
}

function httpFailure(status: number): FailureOutcome {
  const safeStatus = typeof status === "number" && Number.isFinite(status) ? Math.trunc(status) : "错误";
  return failure("HTTP", `HTTP ${safeStatus}`);
}

export interface PostJsonOptions {
  fetchImpl: FetchLike;
  /** Full request URL. Never include this value in an outcome or error. */
  url: string;
  /** Extra headers merged over the default JSON Content-Type. */
  headers?: Record<string, string>;
  body: string;
  /** Per-target timeout in milliseconds. Covers fetch, body read and JSON parse. */
  timeout: number;
  /**
   * "json": parse the 2xx body as JSON under the same deadline.
   * "none": do not depend on the 2xx body; cancel it instead of reading.
   */
  read: "json" | "none";
  /** Safe PROVIDER message when a required JSON body is missing or invalid. */
  invalidBodyMessage?: string;
}

export type PostJsonResult =
  | { ok: true; status: number; json: unknown }
  | { ok: false; outcome: FailureOutcome };

/**
 * POST a JSON body with a single per-target deadline and map every failure to
 * a safe outcome. Never throws and never includes the URL, request headers,
 * body, response body or the underlying error message in a returned message.
 */
export async function postJson(options: PostJsonOptions): Promise<PostJsonResult> {
  const deadline = createDeadline(options.timeout);
  try {
    const headers: Record<string, string> = {
      "Content-Type": "application/json",
      ...(options.headers ?? {})
    };

    let response: FetchResponseLike;
    try {
      response = await Promise.race([
        Promise.resolve().then(() =>
          options.fetchImpl(options.url, {
            method: "POST",
            headers,
            body: options.body,
            signal: deadline.signal
          })
        ),
        deadline.expired
      ]);
    } catch {
      if (deadline.hasExpired()) {
        return { ok: false, outcome: failure("TIMEOUT", TIMEOUT_MESSAGE) };
      }
      return { ok: false, outcome: failure("NETWORK", NETWORK_MESSAGE) };
    }

    if (!isSuccessStatus(response.status)) {
      discardBody(response);
      return { ok: false, outcome: httpFailure(response.status) };
    }

    if (options.read === "none") {
      discardBody(response);
      return { ok: true, status: response.status, json: undefined };
    }

    if (typeof response.json !== "function") {
      discardBody(response);
      return {
        ok: false,
        outcome: providerFailure(options.invalidBodyMessage ?? GENERIC_PROVIDER_MESSAGE)
      };
    }

    try {
      const json = await Promise.race([
        Promise.resolve().then(() => response.json!()),
        deadline.expired
      ]);
      return { ok: true, status: response.status, json };
    } catch {
      discardBody(response);
      if (deadline.hasExpired()) {
        return { ok: false, outcome: failure("TIMEOUT", TIMEOUT_MESSAGE) };
      }
      return {
        ok: false,
        outcome: providerFailure(options.invalidBodyMessage ?? GENERIC_PROVIDER_MESSAGE)
      };
    }
  } finally {
    deadline.dispose();
  }
}
