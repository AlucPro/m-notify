import type {
  AdapterContext,
  AdapterOutcome,
  BarkConfig,
  BarkMessage
} from "../core/types.js";
import { isPlainRecord, postJson, providerFailure, runTarget } from "./http.js";

const BARK_INVALID_BODY_MESSAGE = "Bark 返回内容无法解析";
const BARK_BUSINESS_ERROR_MESSAGE = "Bark 返回业务错误";

export interface BarkPayload {
  device_key: string;
  title: string;
  body: string;
  url?: string;
  group?: string;
}

/**
 * Bark push payload for one device key. Optional fields are omitted entirely
 * when they were not supplied (never sent as null/empty values).
 */
export function buildBarkPayload(deviceKey: string, message: BarkMessage): BarkPayload {
  return {
    device_key: deviceKey,
    title: message.title,
    body: message.body,
    ...(message.url !== undefined ? { url: message.url } : {}),
    ...(message.group !== undefined ? { group: message.group } : {})
  };
}

function interpretBarkResponse(json: unknown): AdapterOutcome {
  // Bark answers HTTP 200 with a JSON envelope; only code 200 (number or the
  // string form) counts as accepted. Never surface the provider's message.
  if (isPlainRecord(json)) {
    const code = json.code;
    if (code === 200 || code === "200") {
      return { success: true };
    }
  }
  return providerFailure(BARK_BUSINESS_ERROR_MESSAGE);
}

/**
 * Send one Bark push per configured device key. Targets run concurrently and
 * outcomes stay in `config.keys` order. Never throws.
 */
export async function sendBark(
  config: BarkConfig,
  message: BarkMessage,
  context: AdapterContext
): Promise<AdapterOutcome[]> {
  const serverUrl = typeof config?.serverUrl === "string" ? config.serverUrl.replace(/\/+$/, "") : "";
  const endpoint = `${serverUrl}/push`;
  const keys = Array.isArray(config?.keys) ? config.keys : [];
  return Promise.all(
    keys.map((deviceKey) =>
      runTarget(async () => {
        const payload = buildBarkPayload(deviceKey, message);
        const result = await postJson({
          fetchImpl: context.fetchImpl,
          url: endpoint,
          body: JSON.stringify(payload),
          timeout: context.timeout,
          read: "json",
          invalidBodyMessage: BARK_INVALID_BODY_MESSAGE
        });
        if (!result.ok) {
          return result.outcome;
        }
        return interpretBarkResponse(result.json);
      })
    )
  );
}
