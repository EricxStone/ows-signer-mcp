import { GIVE_UP_SECONDS, createDialogRunner, type DialogOutcome, type RunDialog } from "./runDialog.js";
import type { Approval, Approver } from "./types.js";

export const ZENITY = "/usr/bin/zenity";
const TIMED_OUT = 5;
const DENY_CODES: readonly (number | null)[] = [0, 1];

export const hasDisplay = (env: Readonly<Record<string, string>>): boolean =>
  Boolean(env.DISPLAY ?? env.WAYLAND_DISPLAY);

/**
 * "Deny" is the OK button, so Enter denies. "Approve" is an extra button, which zenity reports by
 * printing its label with exit code 1. No exit code alone is ever an approval.
 */
function readAnswer({ code, stdout, stderr }: DialogOutcome): Approval {
  if (code === 1 && stdout === "Approve\n") return "approved";
  if (stdout !== "" || /open display/i.test(stderr)) return "error";
  if (code === TIMED_OUT) return "timeout";
  return DENY_CODES.includes(code) ? "denied" : "error";
}

export function createZenityApprover(env: Readonly<Record<string, string>>, runDialog?: RunDialog): Approver {
  const runner = createDialogRunner();
  const run = runDialog ?? runner.run;
  return {
    ask: async ({ title, body }) => {
      if (!hasDisplay(env)) return "error";
      const args = [
        "--info",
        "--no-markup",
        "--ok-label=Deny",
        "--extra-button=Approve",
        `--timeout=${GIVE_UP_SECONDS}`,
        "--width=640",
        `--title=${title}`,
        `--text=${body}`,
      ];
      return readAnswer(await run(ZENITY, args, { ...env }));
    },
    dispose: runner.dispose,
  };
}
