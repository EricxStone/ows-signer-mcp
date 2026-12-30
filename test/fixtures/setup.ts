import { createKeychain } from "../../src/keychain.js";
import type { SecretRun } from "../../src/secretCommand.js";
import { Interrupted } from "../../src/cli/setup/errors.js";
import { runSetup, type SetupDeps } from "../../src/cli/setup/run.js";
import type { Terminal } from "../../src/cli/setup/terminal.js";
import { createSetupVault, type SetupVault } from "../../src/cli/setup/vault.js";

export interface FakeSecurity {
  stored: string | undefined;
  runs: SecretRun[];
  /** Makes storing do nothing, as when the user refuses Keychain access. */
  broken: boolean;
  /** Makes every read fail, as when the Keychain is locked. */
  locked?: boolean;
  /** Makes a stored token look missing, as some locked Linux keyrings do. */
  hidden?: boolean;
}

export interface SetupRun {
  code: number;
  output: string;
  questions: string[];
  hidden: string[];
  /** Answers nobody asked for. */
  unused: number;
}
export type Answers = readonly string[];
export type Faults = Partial<Record<keyof SetupVault, "error" | "interrupt">>;

export interface SetupOptions {
  root: string;
  paths: SetupDeps["paths"];
  vaultPath: string;
  security: FakeSecurity;
  answers: Answers;
  faults?: Faults;
  overrides?: Partial<SetupDeps>;
  /** Interrupts at the question with this index. */
  interruptAt?: number;
  onQuestion?(question: string): Promise<void>;
}

export async function setup(options: SetupOptions): Promise<SetupRun> {
  const { root, paths, vaultPath, security, faults = {}, interruptAt } = options;
  const interrupt = new AbortController();
  const lines: string[] = [];
  const questions: string[] = [];
  const hidden: string[] = [];
  const answer = async (question: string): Promise<string> => {
    const index = questions.push(question) - 1;
    if (index === interruptAt) interrupt.abort(new Interrupted());
    interrupt.signal.throwIfAborted();
    await options.onQuestion?.(question);
    const next = options.answers[index];
    if (next === undefined) throw new Error(`unexpected question: ${question}`);
    return next;
  };
  const terminal: Terminal = { print: (line) => void lines.push(line), ask: answer, askHidden: (question) => (hidden.push(question), answer(question)) };

  const real = createSetupVault(vaultPath);
  const vault = Object.fromEntries(
    Object.entries(real).map(([name, call]) => [
      name,
      (...args: unknown[]) => {
        const fault = faults[name as keyof SetupVault];
        if (fault === "error") throw new Error(`injected failure in ${name}`);
        const result = (call as (...values: unknown[]) => unknown)(...args);
        if (fault === "interrupt") interrupt.abort(new Interrupted());
        return result;
      },
    ]),
  ) as unknown as SetupVault;

  const keychain = createKeychain(root, async (run) => {
    security.runs.push(run);
    const token = /-w (\S+)\n$/.exec(run.input)?.[1];
    if (token !== undefined && !security.broken && !security.locked && !security.hidden) security.stored = token;
    if (run.args[0] !== "find-generic-password") return { code: 0, stdout: "" };
    if (security.locked) return { code: 51, stdout: "" };
    return security.stored === undefined || security.hidden ? { code: 44, stdout: "" } : { code: 0, stdout: `${security.stored}\n` };
  });

  const code = await runSetup({
    missingTools: [],
    nodeVersion: "22.21.1",
    interactive: true,
    terminal,
    signal: interrupt.signal,
    paths,
    vault,
    keychain,
    now: Date.now,
    ...options.overrides,
  });
  return { code, output: lines.join("\n"), questions, hidden, unused: options.answers.length - questions.length };
}
