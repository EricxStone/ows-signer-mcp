import type { Clock } from "../requests/types.js";
import type { Approval, Approver, DialogText } from "./types.js";

const COOLDOWN_MS = 30_000;

export type GateAnswer = Approval | "busy" | "cooldown";

/** One dialog at a time, and a pause after a refusal so the user is not worn down. */
export function createGate(approver: Approver, clock: Clock): (text: DialogText) => Promise<GateAnswer> {
  let open = false;
  let quietUntil = Number.NEGATIVE_INFINITY;
  return async (text) => {
    if (open) return "busy";
    if (clock.now() < quietUntil) return "cooldown";
    open = true;
    try {
      const answer = await approver.ask(text).catch((): Approval => "error");
      if (answer === "denied" || answer === "timeout") quietUntil = clock.now() + COOLDOWN_MS;
      return answer;
    } finally {
      open = false;
    }
  };
}
