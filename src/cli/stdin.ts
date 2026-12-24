import { NotifyError } from "../core/index.js";

export type StdinSource =
  | string
  | Buffer
  | NodeJS.ReadableStream
  | AsyncIterable<unknown>
  | undefined
  | null;

function toBuffer(chunk: unknown): Buffer {
  if (typeof chunk === "string") {
    return Buffer.from(chunk, "utf8");
  }
  if (Buffer.isBuffer(chunk)) {
    return chunk;
  }
  if (chunk instanceof Uint8Array) {
    return Buffer.from(chunk);
  }
  return Buffer.from(String(chunk), "utf8");
}

function joinChunks(chunks: readonly Buffer[]): string {
  return Buffer.concat(chunks).toString("utf8");
}

/**
 * Read raw UTF-8 message content until EOF. No trimming is performed here;
 * blank-content rejection belongs to the shared validator.
 */
export async function readStdin(stdin: StdinSource): Promise<string> {
  if (stdin === undefined || stdin === null) {
    return "";
  }
  if (typeof stdin === "string") {
    return stdin;
  }
  if (Buffer.isBuffer(stdin)) {
    return stdin.toString("utf8");
  }

  const stream = stdin as unknown as {
    [Symbol.asyncIterator]?: () => AsyncIterator<unknown>;
    on?: NodeJS.EventEmitter["on"];
  };

  try {
    if (typeof stream[Symbol.asyncIterator] === "function") {
      const chunks: Buffer[] = [];
      for await (const chunk of stream as AsyncIterable<unknown>) {
        chunks.push(toBuffer(chunk));
      }
      return joinChunks(chunks);
    }
    if (typeof stream.on === "function") {
      return await new Promise<string>((resolve, reject) => {
        const chunks: Buffer[] = [];
        const emitter = stream as unknown as NodeJS.EventEmitter;
        emitter.on("data", (chunk: unknown) => chunks.push(toBuffer(chunk)));
        emitter.on("end", () => resolve(joinChunks(chunks)));
        emitter.on("error", () => reject(new NotifyError("IO", "读取标准输入失败")));
      });
    }
    throw new NotifyError("INVALID_INPUT", "stdin 必须是字符串或可读流");
  } catch (error) {
    if (error instanceof NotifyError) {
      throw error;
    }
    throw new NotifyError("IO", "读取标准输入失败");
  }
}
