import { appendFile, mkdir } from "node:fs/promises";
import { join } from "node:path";
import type { Clock, Outcome, SignRequest } from "../requests/types.js";

export const LOG_FILE = "decisions.jsonl";

/** Never records payloads, tokens or signatures. Several processes append: one call per line. */
export async function appendDecision(
  stateDir: string,
  clock: Clock,
  request: SignRequest,
  { result, entry }: Outcome,
): Promise<void> {
  const line = {
    time: new Date(clock.now()).toISOString(),
    requestId: request.id,
    chain: request.chain,
    kind: request.kind,
    ...entry,
    status: result.status,
    ...("reason" in result ? { reason: result.reason } : {}),
  };
  await mkdir(stateDir, { recursive: true, mode: 0o700 });
  await appendFile(join(stateDir, LOG_FILE), `${JSON.stringify(line)}\n`, { mode: 0o600 });
}
