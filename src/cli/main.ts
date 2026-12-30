import { realpathSync } from "node:fs";
import { fileURLToPath } from "node:url";

/** True when the module was started directly, not imported. */
export function isMain(moduleUrl: string): boolean {
  const script = process.argv[1];
  if (!script) return false;
  try {
    return realpathSync(script) === fileURLToPath(moduleUrl);
  } catch {
    return false;
  }
}
