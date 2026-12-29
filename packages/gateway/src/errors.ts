export type UpstreamReason =
  | "engine_timeout"
  | "manifest_not_ready"
  | "manifest_invalid"
  | "engine_http_error"
  | "upstream_error";

export class HttpError extends Error {
  readonly code?: string;
  readonly retryAfterSec?: number;

  constructor(
    readonly status: number,
    message: string,
    code?: string,
    retryAfterSec?: number,
  ) {
    super(message);
    this.name = "HttpError";
    if (code !== undefined) this.code = code;
    if (retryAfterSec !== undefined) this.retryAfterSec = retryAfterSec;
  }
}
