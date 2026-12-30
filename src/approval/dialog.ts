import { GIVE_UP_SECONDS, createDialogRunner, type DialogOutcome, type RunDialog } from "./runDialog.js";
import type { Approval, Approver } from "./types.js";

const OSASCRIPT = "/usr/bin/osascript";
const USER_CANCELLED = "(-128)";

const SCRIPT = [
  "on run argv",
  'display dialog (item 1 of argv) with title (item 2 of argv) buttons {"Deny", "Approve"} ' +
    `default button "Deny" cancel button "Deny" giving up after ${GIVE_UP_SECONDS}`,
  "end run",
];

function readAnswer({ code, stdout, stderr }: DialogOutcome): Approval {
  if (code !== 0) return stderr.includes(USER_CANCELLED) ? "denied" : "error";
  if (/gave up:true\s*$/.test(stdout)) return "timeout";
  if (/^button returned:Approve, gave up:false\s*$/.test(stdout)) return "approved";
  return /^button returned:Deny\b/.test(stdout) ? "denied" : "error";
}

/** Text is passed as arguments, never inside the script. */
export function createOsascriptApprover(home: string, runDialog?: RunDialog): Approver {
  const runner = createDialogRunner();
  const run = runDialog ?? runner.run;
  return {
    ask: async ({ title, body }) => {
      const script = SCRIPT.flatMap((line) => ["-e", line]);
      return readAnswer(await run(OSASCRIPT, [...script, body, title], { HOME: home, PATH: "/usr/bin:/bin" }));
    },
    dispose: runner.dispose,
  };
}
