import { execFile, type ChildProcess } from "node:child_process";
import type { Approval, Approver } from "./types.js";

const OSASCRIPT = "/usr/bin/osascript";
const GIVE_UP_SECONDS = 300;
const KILL_AFTER_MS = 310_000;
const USER_CANCELLED = "(-128)";

export interface DialogOutcome {
  code: number | null;
  stdout: string;
  stderr: string;
}
export type RunDialog = (file: string, args: string[], env: Record<string, string>) => Promise<DialogOutcome>;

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
  const children = new Set<ChildProcess>();
  const spawnDialog: RunDialog = (file, args, env) =>
    new Promise((resolve) => {
      const child = execFile(file, args, { env, timeout: KILL_AFTER_MS, killSignal: "SIGKILL" }, (error, stdout, stderr) => {
        children.delete(child);
        const code = error ? (typeof error.code === "number" ? error.code : null) : 0;
        resolve({ code, stdout, stderr });
      });
      children.add(child);
    });
  const run = runDialog ?? spawnDialog;
  return {
    ask: async ({ title, body }) => {
      const script = SCRIPT.flatMap((line) => ["-e", line]);
      return readAnswer(await run(OSASCRIPT, [...script, body, title], { HOME: home, PATH: "/usr/bin:/bin" }));
    },
    dispose: () => {
      for (const child of children) child.kill("SIGKILL");
    },
  };
}
