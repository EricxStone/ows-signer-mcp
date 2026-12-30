import { escapeText } from "./approval/render.js";

const MAX_LENGTH = 300;

/** An error as one safe log line. Tokens are removed in case a library quotes its input. */
export const explain = (error: unknown): string =>
  escapeText(String(error instanceof Error ? error.message : error).replace(/ows_key_\w+/g, "[token]")).slice(0, MAX_LENGTH);
