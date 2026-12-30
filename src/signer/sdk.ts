import { createRequire } from "node:module";

/** OWS is a CommonJS native module. */
export const ows = createRequire(import.meta.url)(
  "@open-wallet-standard/core",
) as typeof import("@open-wallet-standard/core");
