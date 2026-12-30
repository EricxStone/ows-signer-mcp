import { afterEach, beforeEach, describe, expect, it } from "@jest/globals";
import { mkdtemp, readFile, readdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { resetBudget } from "../src/cli/reset-budget.js";
import { reserve } from "../src/policy/budget.js";
import { fakeClock } from "./fixtures/clock.js";

const CAPS = { hour: 10_000_000n, total: 50_000_000n };

describe("reset-budget (S20)", () => {
  const clock = fakeClock();
  let dir: string;
  let shown: string[];
  const file = () => join(dir, "budget.json");
  const seed = (lifetime: string) =>
    writeFile(
      file(),
      JSON.stringify({ version: 1, lifetimeMicroUsd: lifetime, entries: [{ at: clock.now(), microUsd: "9000000" }] }),
    );
  const reset = (answer = "reset", interactive = true) =>
    resetBudget({ stateDir: dir, clock, interactive, print: (line) => shown.push(line), prompt: async () => answer });

  beforeEach(async () => {
    dir = await mkdtemp(join(tmpdir(), "ows-signer-reset-"));
    shown = [];
  });
  afterEach(() => rm(dir, { recursive: true, force: true }));

  it("clears the total but keeps the last hour", async () => {
    await seed("50000000");
    expect(await reserve(dir, clock, CAPS, 1n)).toBe("total");
    expect(await reset()).toBe(0);
    expect(shown.join("\n")).toContain("50.00 USD");
    expect(await reserve(dir, clock, CAPS, 1_000_000n)).toBe("reserved");
    expect(await reserve(dir, clock, CAPS, 1n)).toBe("hour");
  });

  it.each([["another answer", "yes", true], ["no terminal", "reset", false]])(
    "changes nothing with %s",
    async (_name, answer, interactive) => {
      await seed("50000000");
      const before = await readFile(file(), "utf8");
      expect(await reset(answer, interactive)).not.toBe(0);
      expect(await readFile(file(), "utf8")).toBe(before);
    },
  );

  it("changes nothing while the lock is held, and names the lock", async () => {
    await seed("50000000");
    await writeFile(join(dir, "budget.lock"), "");
    expect(await reset()).not.toBe(0);
    expect(shown.join("\n")).toContain(join(dir, "budget.lock"));
    expect(JSON.parse(await readFile(file(), "utf8")).lifetimeMicroUsd).toBe("50000000");
  });

  it("sets a corrupt file aside only after confirmation", async () => {
    await writeFile(file(), "{broken");
    expect(await reset("no")).not.toBe(0);
    expect(await readdir(dir)).toEqual(["budget.json"]);
    expect(await reset()).toBe(0);
    const names = await readdir(dir);
    const aside = names.find((name) => name.startsWith("budget.json.corrupt-"));
    expect(await readFile(join(dir, aside ?? ""), "utf8")).toBe("{broken");
    expect(await reserve(dir, clock, CAPS, 1n)).toBe("reserved");
  });
});
