import { mkdir, open, readFile, rename, rm } from "node:fs/promises";
import { join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { z } from "zod";
import { explain } from "../explain.js";
import type { Clock } from "../requests/types.js";

const HOUR_MS = 3_600_000;
const LOCK_WAIT_MS = 2_000;
const LOCK_RETRY_MS = 15;

export const budgetPath = (stateDir: string): string => join(stateDir, "budget.json");
export const lockPath = (stateDir: string): string => join(stateDir, "budget.lock");

const microUsd = z.string().regex(/^\d{1,18}$/).transform(BigInt);
const budgetSchema = z.strictObject({
  version: z.literal(1),
  lifetimeMicroUsd: microUsd,
  entries: z.array(z.strictObject({ at: z.number().int().nonnegative(), microUsd })),
});

export interface Budget {
  lifetime: bigint;
  entries: readonly { at: number; microUsd: bigint }[];
}
export class CorruptBudgetError extends Error {}
export class LockHeldError extends Error {}

const EMPTY: Budget = { lifetime: 0n, entries: [] };

/** Only a missing file is empty. Anything unreadable is corrupt, never zero. */
export async function readBudget(stateDir: string): Promise<Budget> {
  let text: string;
  try {
    text = await readFile(budgetPath(stateDir), "utf8");
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return EMPTY;
    throw new CorruptBudgetError("The budget file cannot be read");
  }
  try {
    const { lifetimeMicroUsd, entries } = budgetSchema.parse(JSON.parse(text));
    return { lifetime: lifetimeMicroUsd, entries };
  } catch {
    throw new CorruptBudgetError("The budget file is corrupt");
  }
}

/** Must be called with the lock held. */
export async function writeBudget(stateDir: string, { lifetime, entries }: Budget): Promise<void> {
  const text = JSON.stringify({
    version: 1,
    lifetimeMicroUsd: lifetime.toString(),
    entries: entries.map((entry) => ({ at: entry.at, microUsd: entry.microUsd.toString() })),
  });
  const temporary = `${budgetPath(stateDir)}.tmp`;
  const file = await open(temporary, "w", 0o600);
  try {
    await file.writeFile(text);
    await file.sync();
  } finally {
    await file.close();
  }
  await rename(temporary, budgetPath(stateDir));
}

/** A lock left by a crash is not removed: requests then ask until the user deletes it. */
const active = new Set<Promise<unknown>>();

/** Resolves when this process holds no lock. Exiting earlier would leave the lock file behind. */
export async function budgetIdle(): Promise<void> {
  while (active.size > 0) await Promise.allSettled([...active]);
}

export async function withLock<T>(stateDir: string, action: () => Promise<T>): Promise<T> {
  const running = runLocked(stateDir, action);
  active.add(running);
  try {
    return await running;
  } finally {
    active.delete(running);
  }
}

async function runLocked<T>(stateDir: string, action: () => Promise<T>): Promise<T> {
  await mkdir(stateDir, { recursive: true, mode: 0o700 });
  const deadline = performance.now() + LOCK_WAIT_MS;
  for (;;) {
    try {
      await (await open(lockPath(stateDir), "wx", 0o600)).close();
      break;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error;
      if (performance.now() >= deadline) throw new LockHeldError("The budget lock is held");
      await sleep(LOCK_RETRY_MS);
    }
  }
  try {
    return await action();
  } finally {
    await rm(lockPath(stateDir), { force: true });
  }
}

export type Reservation = "reserved" | "hour" | "total" | "unavailable";

/** Records the amount before anything is signed. It is never given back. */
export async function reserve(
  stateDir: string,
  clock: Clock,
  caps: { hour: bigint; total: bigint },
  amount: bigint,
  warn: (line: string) => void = () => undefined,
): Promise<Reservation> {
  try {
    return await withLock(stateDir, async () => {
      const { lifetime, entries } = await readBudget(stateDir);
      const now = clock.now();
      const recent = entries.filter((entry) => now - entry.at < HOUR_MS);
      const hour = recent.reduce((sum, entry) => sum + entry.microUsd, 0n);
      if (lifetime + amount > caps.total) return "total";
      if (hour + amount > caps.hour) return "hour";
      await writeBudget(stateDir, {
        lifetime: lifetime + amount,
        entries: [...recent, { at: now, microUsd: amount }],
      });
      return "reserved";
    });
  } catch (error) {
    warn(`the budget cannot be used: ${explain(error)}`);
    return "unavailable";
  }
}
