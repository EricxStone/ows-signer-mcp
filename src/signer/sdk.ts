import { createRequire } from "node:module";

/** OWS is a CommonJS native module. */
export const ows = createRequire(import.meta.url)(
  "@open-wallet-standard/core",
) as typeof import("@open-wallet-standard/core");

export const TOKEN_PREFIX = "ows_key_";
export const TOKEN_PATTERN = /^ows_key_[0-9a-f]{64}$/;
