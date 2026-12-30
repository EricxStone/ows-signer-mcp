import { execFile, type ChildProcess } from "node:child_process";

export const GIVE_UP_SECONDS = 300;
const KILL_AFTER_MS = 310_000;

export interface DialogOutcome {
  code: number | null;
  stdout: string;
  stderr: string;
}
export type RunDialog = (file: string, args: string[], env: Record<string, string>) => Promise<DialogOutcome>;

export function createDialogRunner(): { run: RunDialog; dispose(): void } {
  const children = new Set<ChildProcess>();
  return {
    run: (file, args, env) =>
      new Promise((resolve) => {
        const child = execFile(file, args, { env, timeout: KILL_AFTER_MS, killSignal: "SIGKILL" }, (error, stdout, stderr) => {
          children.delete(child);
          const code = error ? (typeof error.code === "number" ? error.code : null) : 0;
          resolve({ code, stdout, stderr });
        });
        children.add(child);
      }),
    dispose: () => {
      for (const child of children) child.kill("SIGKILL");
    },
  };
}
