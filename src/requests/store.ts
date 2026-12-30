import { randomUUID } from "node:crypto";
import type { Clock, Result } from "./types.js";

export const RETENTION_MS = 10 * 60_000;
export const MAX_RETAINED = 50;

interface Entry {
  result?: Result;
  finishedAt?: number;
  settled: Promise<void>;
  settle: () => void;
}

/** Requests live in memory only: after a restart their ids are unknown and nothing is signed. */
export class RequestStore {
  private readonly entries = new Map<string, Entry>();

  constructor(private readonly clock: Clock) {}

  /** Returns undefined when too many requests are retained. */
  create(): string | undefined {
    this.dropExpired();
    if (this.entries.size >= MAX_RETAINED) return undefined;
    const id = randomUUID();
    let settle: () => void = () => undefined;
    const settled = new Promise<void>((resolve) => {
      settle = resolve;
    });
    this.entries.set(id, { settled, settle });
    return id;
  }

  finish(id: string, result: Result): void {
    const entry = this.entries.get(id);
    if (!entry || entry.result) return;
    this.entries.set(id, { ...entry, result, finishedAt: this.clock.now() });
    entry.settle();
  }

  async wait(id: string, waitMs: number): Promise<Result | "pending" | "unknown"> {
    this.dropExpired();
    const entry = this.entries.get(id);
    if (!entry) return "unknown";
    if (!entry.result && waitMs > 0) {
      let timer: NodeJS.Timeout | undefined;
      const timeout = new Promise<void>((resolve) => {
        timer = setTimeout(resolve, waitMs);
      });
      await Promise.race([entry.settled, timeout]);
      clearTimeout(timer);
    }
    return this.entries.get(id)?.result ?? "pending";
  }

  private dropExpired(): void {
    const now = this.clock.now();
    for (const [id, { finishedAt }] of this.entries) {
      if (finishedAt !== undefined && now - finishedAt >= RETENTION_MS) this.entries.delete(id);
    }
  }
}
