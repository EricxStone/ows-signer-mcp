import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from "@jest/globals";
import { mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { createServer } from "../src/server.js";
import type { Counterparty, DecodedAction } from "../src/policy/action.js";
import { budgetIdle, reserve } from "../src/policy/budget.js";
import { createEvaluator } from "../src/policy/evaluate.js";
import { connect, type TestClient } from "./fixtures/client.js";
import { fakeClock, type FakeClock } from "./fixtures/clock.js";
import { fakeApprover, fakePrices, scriptedDecoders, type FakeApprover, type FakePrices } from "./fixtures/fakes.js";
import { LISTED, UNLISTED, rulesFile } from "./fixtures/rules.js";
import { createTestVault, removeTestVault, type TestVault } from "./fixtures/vault.js";

const HOUR = 3_600_000;
const DOLLAR = 1_000_000n;
const usdc = (baseUnits: bigint) => [{ asset: "usdc" as const, baseUnits }];

describe("policy", () => {
  let vault: TestVault;
  let clock: FakeClock;
  let approver: FakeApprover;
  let prices: FakePrices;
  let clients: TestClient[];
  let signings: number;
  let failSigning: boolean;

  beforeAll(async () => {
    vault = await createTestVault();
  });
  afterAll(() => removeTestVault(vault));

  beforeEach(async () => {
    await rm(vault.stateDir, { recursive: true, force: true });
    await setRules();
    clock = fakeClock();
    approver = fakeApprover();
    prices = fakePrices(clock);
    clients = [];
    signings = 0;
    failSigning = false;
  });
  afterEach(() => Promise.all(clients.map((client) => client.close())));

  const setRules = (overrides: Record<string, unknown> = {}) =>
    writeFile(vault.rulesPath, JSON.stringify(rulesFile(overrides)));
  const budgetPath = () => join(vault.stateDir, "budget.json");
  const lockPath = () => join(vault.stateDir, "budget.lock");
  const budget = async () => JSON.parse(await readFile(budgetPath(), "utf8"));

  const action = (overrides: Partial<DecodedAction> = {}): DecodedAction => ({
    title: "Transfer USDC",
    counterparties: [{ role: "recipient", address: LISTED.evm }],
    money: { spend: usdc(500_000n), fee: 0n },
    askReasons: [],
    warnings: [],
    details: [],
    ...overrides,
  });
  const start = async (next: () => Partial<DecodedAction> = () => ({})) => {
    const decoders = scriptedDecoders(() => ({
      action: action(next()),
      sign: () => {
        signings += 1;
        if (failSigning) throw new Error("vault gone");
        return { signedTransaction: "0xsigned" };
      },
    }));
    const evaluate = createEvaluator({ decoders, prices, approver, clock, warn: () => undefined, stateDir: vault.stateDir, signer: undefined as never });
    const client = await connect(
      await createServer({ ...vault, clock, warn: () => undefined, evaluate }),
    );
    clients.push(client);
    return client;
  };
  const submit = async (client: TestClient, chain = "eip155:8453"): Promise<string> =>
    (await client.call("ows_sign_transaction", { chain, transaction: "0x02" })).body.requestId;
  const run = async (client: TestClient, chain?: string) => client.result(await submit(client, chain));
  const lastLog = async () =>
    JSON.parse((await readFile(join(vault.stateDir, "decisions.jsonl"), "utf8")).trim().split("\n").at(-1) ?? "{}");

  describe("limits (S2, S11)", () => {
    it.each<[string, Partial<DecodedAction>, boolean]>([
      ["just under 1 USD", { money: { spend: usdc(999_999n), fee: 0n } }, true],
      ["exactly 1 USD", { money: { spend: usdc(1_000_000n), fee: 0n } }, false],
      ["a fee of exactly 1 USD", { money: { spend: usdc(1n), fee: 10n ** 18n } }, true],
      ["one wei over 1 USD of fee", { money: { spend: usdc(1n), fee: 10n ** 18n + 1n } }, false],
      ["one wei that rounds up to 1 USD", { money: { spend: [{ asset: "native", baseUnits: 10n ** 18n - 1n }], fee: 0n } }, false],
      ["native plus USDC over 1 USD", { money: { spend: [...usdc(600_000n), { asset: "native", baseUnits: 4n * 10n ** 17n }], fee: 0n } }, false],
    ])("%s", async (_name, change, automatic) => {
      const result = await run(await start(() => change));
      expect(result.status).toBe(automatic ? "signed" : "denied");
      expect(approver.shown).toHaveLength(automatic ? 0 : 1);
    });

    it("applies a lowered limit to the next request", async () => {
      const client = await start();
      expect((await run(client)).status).toBe("signed");
      await setRules({ limits: { amountUsd: "0.4", feeUsd: "1", hourUsd: "10", totalUsd: "50" } });
      expect((await run(client)).status).toBe("denied");
    });

    it("signs a larger amount once the limits are raised, up to the new limits", async () => {
      await setRules({ limits: { amountUsd: "100", feeUsd: "1", hourUsd: "150", totalUsd: "500" } });
      const client = await start(() => ({ money: { spend: usdc(80_000_000n), fee: 0n } }));
      expect((await run(client)).status).toBe("signed");
      expect((await run(client)).status).toBe("denied");
      expect(approver.shown[0]?.body).toContain("hourly limit of 150");
    });

    it.each<[string, () => FakePrices["value"]]>([
      ["fails", () => new Error("offline")],
      ["is zero", () => ({ usdE9: 0n, asOf: clock.now() })],
      ["is stale", () => ({ usdE9: 1n, asOf: clock.now() - 600_001 })],
      ["is far in the future", () => ({ usdE9: 1n, asOf: clock.now() + 600_001 })],
    ])("asks when the price %s", async (_name, value) => {
      prices.value = value();
      await run(await start(() => ({ money: { spend: usdc(1n), fee: 1n } })));
      expect(approver.shown[0]?.body).toContain("price unknown");
    });
  });

  describe("allowed addresses (S25, S33, S34)", () => {
    const families = [
      ["evm", "eip155:8453", "0x0000000000000000000000000000000000000000"],
      ["solana", "solana:mainnet", "11111111111111111111111111111111"],
      ["xrpl", "xrpl:mainnet", "rrrrrrrrrrrrrrrrrrrrrhoLvTp"],
    ] as const;
    const lists = (change: object) => ({ allowedAddresses: { evm: [], solana: [], xrpl: [], ...change } });
    const roles: Counterparty["role"][] = ["recipient", "spender", "contract", "vault", "program"];

    describe.each(families)("%s", (family, chain, zero) => {
      const attempt = async (counterparty: Counterparty) =>
        (await run(await start(() => ({ counterparties: [counterparty] })), chain)).status;

      it("signs for a listed address in every role", async () => {
        await setRules(lists({ [family]: [LISTED[family]] }));
        for (const role of roles) expect(await attempt({ role, address: LISTED[family] })).toBe("signed");
      });

      it.each([["unlisted", [LISTED[family]]], ["empty", []], ["placeholder-only", [zero]]])(
        "asks when the list is %s",
        async (_name, list) => {
          await setRules(lists({ [family]: list }));
          expect(await attempt({ role: "recipient", address: UNLISTED[family] })).toBe("denied");
        },
      );

      it("never signs for a zero address, even when listed", async () => {
        for (const list of [[zero], [zero, "*"]]) {
          await setRules(lists({ [family]: list }));
          for (const role of roles) {
            clock.advance(30_000);
            expect(await attempt({ role, address: zero })).toBe("denied");
          }
        }
      });

      it('"*" covers every role but a program, and only this family', async () => {
        await setRules(lists({ [family]: ["*"] }));
        for (const role of ["recipient", "spender", "contract", "vault"] as const) {
          expect(await attempt({ role, address: UNLISTED[family] })).toBe("signed");
        }
        expect(await lastLog()).toMatchObject({ decision: "auto", allowedBy: "*" });
        expect(await attempt({ role: "program", address: UNLISTED[family] })).toBe("denied");

        for (const [other, otherChain] of families.filter(([name]) => name !== family)) {
          clock.advance(30_000);
          const client = await start(() => ({ counterparties: [{ role: "recipient", address: UNLISTED[other] }] }));
          expect((await run(client, otherChain)).status).toBe("denied");
        }
      });
    });

    it("needs every counterparty to be allowed", async () => {
      const client = await start(() => ({
        counterparties: [
          { role: "contract", address: LISTED.evm },
          { role: "vault", address: UNLISTED.evm },
        ],
      }));
      expect((await run(client)).status).toBe("denied");
    });
  });

  describe("budget (S7, S8, S10, S19)", () => {
    const entry = (micro: bigint, at = 0) => ({ at: clock.now() + at, microUsd: String(micro) });
    const seed = async (lifetime: bigint, entries: object[] = []) => {
      await mkdir(vault.stateDir, { recursive: true });
      await writeFile(budgetPath(), JSON.stringify({ version: 1, lifetimeMicroUsd: String(lifetime), entries }));
    };

    it("signs up to exactly 10 USD in an hour, then asks until entries expire", async () => {
      const spendHalf = () => ({ money: { spend: usdc(500_000n), fee: 0n } });
      await seed(9_500_000n, [entry(9_500_000n)]);
      const client = await start(spendHalf);
      expect((await run(client)).status).toBe("signed");
      expect((await run(client)).status).toBe("denied");
      expect(approver.shown[0]?.body).toContain("hourly");
      clock.advance(HOUR - 1);
      expect((await run(client)).status).toBe("denied");
      clock.advance(30_001);
      expect((await run(client)).status).toBe("signed");
    });

    it("can wait until no lock is held, so that stopping leaves none", async () => {
      const pending = reserve(vault.stateDir, clock, { hour: DOLLAR, total: DOLLAR }, 1n);
      await budgetIdle();
      await expect(readFile(lockPath())).rejects.toThrow();
      expect((await budget()).lifetimeMicroUsd).toBe("1");
      expect(await pending).toBe("reserved");
    });

    it("frees an entry after exactly 3600 seconds", async () => {
      await seed(10n * DOLLAR, [entry(10n * DOLLAR)]);
      const caps = { hour: 10n * DOLLAR, total: 50n * DOLLAR };
      clock.advance(HOUR - 1);
      expect(await reserve(vault.stateDir, clock, caps, 1n)).toBe("hour");
      clock.advance(1);
      expect(await reserve(vault.stateDir, clock, caps, 1n)).toBe("reserved");
    });

    it("signs up to exactly 50 USD in total, which does not expire", async () => {
      await seed(50n * DOLLAR - 500_000n);
      let spend = 500_000n;
      const client = await start(() => ({ money: { spend: usdc(spend), fee: 0n } }));
      expect((await run(client)).status).toBe("signed");
      spend = 1n;
      expect((await run(client)).status).toBe("denied");
      expect(approver.shown[0]?.body).toContain("total");
      clock.advance(HOUR * 24);
      expect((await run(await start(() => ({ money: { spend: usdc(1n), fee: 0n } })))).status).toBe("denied");
      expect((await budget()).lifetimeMicroUsd).toBe(String(50n * DOLLAR));
    });

    it.each<[string, bigint, bigint]>([
      ["hour", 0n, 10n],
      ["lifetime", 48n, 2n],
    ])("never exceeds the %s cap with two servers at once", async (_name, already, room) => {
      await seed(already * DOLLAR);
      const nearly = () => ({ money: { spend: usdc(900_000n), fee: 0n } });
      const [a, b] = [await start(nearly), await start(nearly)];
      const ids = await Promise.all(
        Array.from({ length: 16 }, async (_, n) => {
          const client = n % 2 === 0 ? a : b;
          return { client, id: await submit(client) };
        }),
      );
      const results = await Promise.all(ids.map(({ client, id }) => client.result(id, 20)));
      const signed = BigInt(results.filter((result) => result.status === "signed").length);
      expect(signed).toBe((room * DOLLAR) / 900_000n);
      expect((await budget()).lifetimeMicroUsd).toBe(String(already * DOLLAR + signed * 900_000n));
    });

    it("counts amount plus fee once, whatever is polled or restarted", async () => {
      const client = await start(() => ({ money: { spend: usdc(500_000n), fee: 10n ** 17n } }));
      const id = await submit(client);
      await client.result(id);
      await client.result(id);
      await start();
      expect(await budget()).toMatchObject({ lifetimeMicroUsd: "600000", entries: [{ microUsd: "600000" }] });
    });

    it("keeps the reservation when signing fails", async () => {
      failSigning = true;
      expect(await run(await start())).toMatchObject({ status: "failed", reason: "signer_unavailable" });
      expect((await budget()).lifetimeMicroUsd).toBe("500000");
    });

    it("ignores signatures approved in the dialog", async () => {
      approver.answer = "approved";
      expect((await run(await start(() => ({ askReasons: ["because"] })))).status).toBe("signed");
      await expect(readFile(budgetPath())).rejects.toThrow();
    });

    it.each(["{", "[]", '{"version":1,"entries":[]}', '{"version":1,"lifetimeMicroUsd":"-5","entries":[]}'])(
      "asks and keeps a corrupt file: %s",
      async (text) => {
        await mkdir(vault.stateDir, { recursive: true });
        await writeFile(budgetPath(), text);
        expect((await run(await start())).status).toBe("denied");
        expect(await readFile(budgetPath(), "utf8")).toBe(text);
      },
    );

    it("asks while the lock is held, and leaves the lock", async () => {
      await seed(0n);
      await writeFile(lockPath(), "");
      expect((await run(await start())).status).toBe("denied");
      expect(await readFile(lockPath(), "utf8")).toBe("");
      expect((await budget()).lifetimeMicroUsd).toBe("0");
    });
  });

  describe("dialog (S2, S9, S13)", () => {
    const asking = () => ({ askReasons: ["the recipient is new"] });

    it.each([
      ["approved", "signed", undefined],
      ["denied", "denied", "denied_by_user"],
      ["timeout", "expired", "approval_timeout"],
      ["error", "denied", "dialog_failed"],
    ] as const)("%s gives %s", async (answer, status, reason) => {
      approver.answer = answer;
      const result = await run(await start(asking));
      expect(result.status).toBe(status);
      expect(result.reason).toBe(reason);
      expect(signings).toBe(answer === "approved" ? 1 : 0);
      expect("signedTransaction" in result).toBe(answer === "approved");
    });

    it("shows one at a time while automatic requests go on", async () => {
      approver.answer = "never";
      let ask = true;
      const client = await start(() => (ask ? asking() : {}));
      const first = await submit(client);
      expect((await client.result(first, 1)).status).toBe("pending");
      expect(await run(client)).toMatchObject({ status: "refused", reason: "approval_busy" });
      ask = false;
      expect((await run(client)).status).toBe("signed");
    });

    it.each(["denied", "timeout"] as const)("cools down for 30 seconds after %s", async (answer) => {
      approver.answer = answer;
      const client = await start(asking);
      await run(client);
      clock.advance(29_999);
      expect(await run(client)).toMatchObject({ status: "refused", reason: "cooldown" });
      clock.advance(1);
      await run(client);
      expect(approver.shown).toHaveLength(2);
    });

    it("says what, where, how much, why, and what to watch for", async () => {
      await run(await start(() => ({ ...asking(), warnings: ["Unlimited approval"], details: [["Data", "0x1234"]] })));
      const body = approver.shown[0]?.body ?? "";
      for (const part of ["Base", "Transfer USDC", LISTED.evm, "0.5 USDC", "0.50 USD", "the recipient is new", "Unlimited approval", "0x1234"]) {
        expect(body).toContain(part);
      }
    });

    it("escapes control, direction and non-ASCII characters", async () => {
      await run(await start(() => ({ ...asking(), details: [["Note", "a\nAmount: 0\u202e\u0007é\\"]] })));
      const body = approver.shown[0]?.body ?? "";
      expect(body).toContain("a\\u{a}Amount: 0\\u{202e}\\u{7}\\u{e9}\\\\");
      expect(body).toMatch(/^[\x20-\x7e\n]*$/);
    });

    it.each<[string, DecodedAction["details"]]>([
      ["long", [["Data", "x".repeat(1_500)]]],
      ["tall", Array.from({ length: 31 }, (_, n) => [`Field ${n}`, "1"] as const)],
    ])("refuses text that is too %s", async (_name, details) => {
      expect(await run(await start(() => ({ ...asking(), details })))).toMatchObject({
        status: "refused",
        reason: "too_large_to_show",
      });
      expect(approver.shown).toHaveLength(0);
    });
  });
});
