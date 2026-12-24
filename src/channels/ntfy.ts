import type {
  AdapterContext,
  AdapterOutcome,
  NtfyConfig,
  NtfyMessage
} from "../core/types.js";
import { postJson, runTarget } from "./http.js";

export interface NtfyPayload {
  topic: string;
  message: string;
  title: string;
  priority?: number;
  tags?: string[];
  click?: string;
  delay?: string;
  markdown?: boolean;
}

/**
 * Build the JSON publish body for one ntfy topic. The message body is sent as
 * UTF-8 JSON so Chinese titles/bodies survive without header encoding games.
 * Optional fields are omitted when unset; `markdown` is only sent when enabled.
 */
export function buildNtfyPayload(topic: string, message: NtfyMessage): NtfyPayload {
  return {
    topic,
    message: message.body,
    title: message.title,
    ...(message.priority !== undefined ? { priority: message.priority } : {}),
    ...(message.tags !== undefined ? { tags: message.tags } : {}),
    ...(message.click !== undefined ? { click: message.click } : {}),
    ...(message.delay !== undefined ? { delay: message.delay } : {}),
    ...(message.markdown === true ? { markdown: true } : {})
  };
}

/**
 * Publish one message to every configured ntfy server. Targets run
 * concurrently and outcomes stay in `config.servers` order. The publish is a
 * JSON POST to the server root (`<baseUrl>/`), never to the topic URL.
 * Any 2xx response means accepted; the response body is not required.
 * Never throws.
 */
export async function sendNtfy(
  config: NtfyConfig,
  message: NtfyMessage,
  context: AdapterContext
): Promise<AdapterOutcome[]> {
  const servers = Array.isArray(config?.servers) ? config.servers : [];
  return Promise.all(
    servers.map((server) =>
      runTarget(async () => {
        const baseUrl =
          typeof server.baseUrl === "string" ? server.baseUrl.replace(/\/+$/, "") : "";
        const token = typeof server.token === "string" ? server.token.trim() : "";
        const headers: Record<string, string> = token === "" ? {} : { Authorization: `Bearer ${token}` };
        const payload = buildNtfyPayload(server.topic, message);
        const result = await postJson({
          fetchImpl: context.fetchImpl,
          url: `${baseUrl}/`,
          headers,
          body: JSON.stringify(payload),
          timeout: context.timeout,
          read: "none"
        });
        if (!result.ok) {
          return result.outcome;
        }
        return { success: true };
      })
    )
  );
}
