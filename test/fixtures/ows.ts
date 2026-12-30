import { createRequire } from "node:module";

export const ows = createRequire(import.meta.url)(
  "@open-wallet-standard/core",
) as typeof import("@open-wallet-standard/core");
