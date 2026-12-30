import { rename } from "node:fs/promises";
import { createInterface } from "node:readline/promises";
import { signerPaths } from "../config/paths.js";
import {
  CorruptBudgetError,
  LockHeldError,
  budgetPath,
  lockPath,
  readBudget,
  withLock,
  writeBudget,
} from "../policy/budget.js";
import { formatUsd } from "../policy/money.js";
import type { Clock } from "../requests/types.js";
import { isMain } from "./main.js";

const CONFIRMATION = "reset";

export interface ResetDeps {
  stateDir: string;
  clock: Clock;
  interactive: boolean;
  print(line: string): void;
  prompt(question: string): Promise<string>;
}

const loadOrCorrupt = (stateDir: string) =>
  readBudget(stateDir).catch((error: unknown) => {
    if (error instanceof CorruptBudgetError) return "corrupt" as const;
    throw error;
  });

/** Returns the exit code. */
export async function resetBudget({ stateDir, clock, interactive, print, prompt }: ResetDeps): Promise<number> {
  if (!interactive) {
    print("Run this in a terminal: it needs your confirmation.");
    return 1;
  }
  const before = await loadOrCorrupt(stateDir);
  print(
    before === "corrupt"
      ? `The budget file is corrupt: ${budgetPath(stateDir)}\nIt will be set aside and both totals will start from 0.`
      : `Automatic signatures since the last reset: ${formatUsd(before.lifetime)}.\n` +
          "The last hour still counts toward the hourly limit after a reset.",
  );
  print("Read the decision log first, and reset only if every automatic signature in it is yours.");
  if ((await prompt(`Type "${CONFIRMATION}" to continue: `)).trim() !== CONFIRMATION) {
    print("Nothing was changed.");
    return 1;
  }
  try {
    return await withLock(stateDir, async () => {
      const current = await loadOrCorrupt(stateDir);
      if ((current === "corrupt") !== (before === "corrupt")) {
        print("The budget file changed while you were answering. Nothing was changed; run this again.");
        return 1;
      }
      if (current === "corrupt") {
        const aside = `${budgetPath(stateDir)}.corrupt-${clock.now()}`;
        await rename(budgetPath(stateDir), aside);
        print(`The corrupt file is now ${aside}`);
      }
      await writeBudget(stateDir, { lifetime: 0n, entries: current === "corrupt" ? [] : current.entries });
      print("The total is now 0.");
      return 0;
    });
  } catch (error) {
    if (!(error instanceof LockHeldError)) throw error;
    print(`Nothing was changed: the budget is locked. If no signer is running, delete ${lockPath(stateDir)} and try again.`);
    return 1;
  }
}

async function main(): Promise<void> {
  const readline = createInterface({ input: process.stdin, output: process.stdout });
  try {
    process.exitCode = await resetBudget({
      stateDir: signerPaths().state,
      clock: Date,
      interactive: process.stdin.isTTY === true && process.stdout.isTTY === true,
      print: (line) => console.log(line),
      prompt: (question) => readline.question(question),
    });
  } catch (error) {
    if ((error as Error).name !== "AbortError") throw error;
    console.log("\nNothing was changed.");
    process.exitCode = 1;
  } finally {
    readline.close();
  }
}

if (isMain(import.meta.url)) await main();
