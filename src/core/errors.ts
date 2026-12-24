import type { NotifyErrorCode } from "./types.js";

/**
 * Error raised for local failures: invalid input, invalid or missing config,
 * and file-system problems. Delivery failures are reported in the Report.
 */
export class NotifyError extends Error {
  readonly code: NotifyErrorCode;

  constructor(code: NotifyErrorCode, message: string) {
    super(message);
    this.name = "NotifyError";
    this.code = code;
    Object.setPrototypeOf(this, new.target.prototype);
  }
}
