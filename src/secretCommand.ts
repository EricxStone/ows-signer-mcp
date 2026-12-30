import { spawn } from "node:child_process";

const TIMEOUT_MS = 60_000;

export interface SecretRun {
  args: readonly string[];
  env: Readonly<Record<string, string>>;
  input: string;
}
/** Resolves with the exit code and standard output. */
export type RunSecretCommand = (run: SecretRun) => Promise<{ code: number | null; stdout: string }>;

export const secretCommand =
  (file: string): RunSecretCommand =>
  ({ args, env, input }) =>
    new Promise((resolve, reject) => {
      const child = spawn(file, args, { env, stdio: ["pipe", "pipe", "ignore"], timeout: TIMEOUT_MS });
      const chunks: Buffer[] = [];
      child.stdout.on("data", (chunk: Buffer) => chunks.push(chunk));
      child.stdin.on("error", () => undefined); // an early exit is reported by "close"
      child.on("error", reject);
      child.on("close", (code) => resolve({ code, stdout: Buffer.concat(chunks).toString("utf8") }));
      child.stdin.end(input);
    });
