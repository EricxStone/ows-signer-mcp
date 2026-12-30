import { afterEach, beforeEach, describe, expect, it } from "@jest/globals";
import { chmod, mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { createServer, type Evaluate, type ServerDeps } from "../src/server.js";
import { connect, type TestClient } from "./fixtures/client.js";
import { fakeClock, type FakeClock } from "./fixtures/clock.js";
import { rulesFile } from "./fixtures/rules.js";
import { createTestVault, removeTestVault, type TestVault } from "./fixtures/vault.js";

const TX = { chain: "eip155:8453", transaction: "0x02" };
const TEN_MINUTES = 600_000;
const signedOutcome = {
  result: { status: "signed" as const, signedTransaction: "0xsigned" },
  entry: { recipient: "0xabc", asset: "USDC", amount: "0.5", fee: "0.001", usd: "0.51", decision: "auto" as const },
};

describe("server", () => {
  let vault: TestVault;
  let clock: FakeClock;
  let warnings: string[];
  let clients: TestClient[];

  const deps = (evaluate: Evaluate, overrides: Partial<ServerDeps> = {}): ServerDeps => ({
    rulesPath: vault.rulesPath,
    walletPath: vault.walletPath,
    vaultPath: vault.vaultPath,
    stateDir: vault.stateDir,
    token: vault.token,
    clock,
    warn: (line) => warnings.push(line),
    evaluate,
    ...overrides,
  });
  const start = async (evaluate: Evaluate = async () => signedOutcome, overrides: Partial<ServerDeps> = {}) => {
    const client = await connect(await createServer(deps(evaluate, overrides)));
    clients.push(client);
    return client;
  };
  const logLines = async () =>
    (await readFile(join(vault.stateDir, "decisions.jsonl"), "utf8")).trim().split("\n").map((line) => JSON.parse(line));

  beforeEach(async () => {
    vault = await createTestVault();
    clock = fakeClock();
    warnings = [];
    clients = [];
  });
  afterEach(async () => {
    await Promise.all(clients.map((client) => client.close()));
    await chmod(vault.stateDir, 0o700).catch(() => undefined);
    await removeTestVault(vault);
  });

  describe("tools (S16)", () => {
    it("are exactly four, and the addresses are the wallet's", async () => {
      const client = await start();
      expect((await client.toolNames()).sort()).toEqual([
        "ows_get_address",
        "ows_get_result",
        "ows_sign_transaction",
        "ows_sign_typed_data",
      ]);
      expect((await client.call("ows_get_address")).body).toEqual(vault.addresses);
    });

    it.each<[string, Record<string, unknown>]>([
      ["ows_get_address", { index: 1 }],
      ["ows_sign_transaction", {}],
      ["ows_sign_transaction", { ...TX, transaction: "" }],
      ["ows_sign_transaction", { ...TX, transaction: "   " }],
      ["ows_sign_transaction", { ...TX, transaction: ["0x02"] }],
      ["ows_sign_transaction", { ...TX, transaction: { a: 1 } }],
      ["ows_sign_transaction", { ...TX, transaction: "a".repeat(32_769) }],
      ["ows_sign_transaction", { ...TX, chain: "eip155:11155111" }],
      ["ows_sign_transaction", { ...TX, passphrase: "x" }],
      ["ows_sign_transaction", { ...TX, index: 1 }],
      ["ows_sign_transaction", { ...TX, rpcUrl: "http://x" }],
      ["ows_sign_typed_data", { chain: "solana:mainnet", typedData: "{}" }],
      ["ows_get_result", { requestId: "nope" }],
      ["ows_get_result", { requestId: "6f1f0f0c-0c53-4d3a-9d62-0d2a3a3f8b11", waitSeconds: 21 }],
    ])("%s rejects %j", async (name, args) => {
      let evaluated = false;
      const client = await start(async () => {
        evaluated = true;
        return signedOutcome;
      });
      const reply = await client.call(name, args);
      expect(reply.isError).toBe(true);
      expect(reply.body.error).toBe("invalid_input");
      expect(evaluated).toBe(false);
    });
  });

  describe("request life cycle (S7, S8, S9)", () => {
    it("returns at once, waits, and repeats the same result", async () => {
      let release: () => void = () => undefined;
      let evaluations = 0;
      const client = await start(async () => {
        evaluations += 1;
        await new Promise<void>((resolve) => {
          release = resolve;
        });
        return signedOutcome;
      });
      const { body } = await client.call("ows_sign_transaction", TX);
      expect(body).toEqual({ requestId: expect.any(String), status: "pending" });
      const began = Date.now();
      expect(await client.result(body.requestId, 1)).toEqual({ requestId: body.requestId, status: "pending" });
      expect(Date.now() - began).toBeLessThan(3_000);

      const waiting = client.result(body.requestId, 5);
      release();
      const done = { requestId: body.requestId, status: "signed", signedTransaction: "0xsigned" };
      expect(await waiting).toEqual(done);
      expect(await client.result(body.requestId, 0)).toEqual(done);
      expect(evaluations).toBe(1);
    });

    it("forgets a result after ten minutes and after a new instance", async () => {
      const client = await start();
      const { body } = await client.call("ows_sign_transaction", TX);
      await client.result(body.requestId);
      const other = await start();
      expect((await other.call("ows_get_result", { requestId: body.requestId })).body.error).toBe("unknown_request");
      clock.advance(TEN_MINUTES - 1);
      expect((await client.result(body.requestId)).status).toBe("signed");
      clock.advance(1);
      const reply = await client.call("ows_get_result", { requestId: body.requestId });
      expect(reply).toMatchObject({ isError: true, body: { error: "unknown_request" } });
    });

    it("retains at most 50 requests", async () => {
      const client = await start();
      const ids: string[] = [];
      for (let n = 0; n < 50; n += 1) {
        const { body } = await client.call("ows_sign_transaction", TX);
        expect(body.status).toBe("pending");
        ids.push(body.requestId);
      }
      await Promise.all(ids.map((id) => client.result(id)));
      expect((await client.call("ows_sign_transaction", TX)).body).toEqual({
        status: "refused",
        reason: "too_many_requests",
      });
      await client.call("ows_sign_transaction", TX);
      clock.advance(TEN_MINUTES);
      expect((await client.call("ows_sign_transaction", TX)).body.status).toBe("pending");
      // One line per full spell: otherwise a flood of refusals could fill the disk.
      for (let n = 0; n < 50; n += 1) await client.call("ows_sign_transaction", TX);
      const full = (await logLines()).filter((line) => line.reason === "too_many_requests");
      const line = { status: "refused", decision: "refuse", chain: TX.chain };
      expect(full).toMatchObject([line, line]);
    });
  });

  describe("rules during a run (S24)", () => {
    it("are read again for every request", async () => {
      const seen: bigint[] = [];
      const client = await start(async (_request, { rules }) => {
        seen.push(rules.limits.amount);
        return signedOutcome;
      });
      const run = async () => {
        const { body } = await client.call("ows_sign_transaction", TX);
        return client.result(body.requestId);
      };
      await run();
      await writeFile(vault.rulesPath, JSON.stringify(rulesFile({ limits: { amountUsd: "0.5", feeUsd: "1", hourUsd: "10", totalUsd: "50" } })));
      await run();
      expect(seen).toEqual([1_000_000n, 500_000n]);

      await writeFile(vault.rulesPath, JSON.stringify(rulesFile({ allowedAddresses: { evm: [], solana: [] } })));
      expect(await run()).toMatchObject({ status: "refused", reason: "rules_unavailable" });
      await rm(vault.rulesPath);
      expect(await run()).toMatchObject({ status: "refused", reason: "rules_unavailable" });
      expect(seen).toHaveLength(2);
    });
  });

  describe("startup (S14, S34)", () => {
    const refuses = (overrides: Partial<ServerDeps>) =>
      expect(createServer(deps(async () => signedOutcome, overrides))).rejects.toThrow();

    it("refuses a missing or wrong token", async () => {
      await refuses({ token: "" });
      await refuses({ token: "a passphrase" });
    });

    it("refuses missing or invalid files", async () => {
      await refuses({ rulesPath: join(vault.root, "none.json") });
      await refuses({ walletPath: join(vault.root, "none.json") });
      await writeFile(vault.walletPath, "{}");
      await refuses({});
    });

    it("refuses a wallet whose addresses differ from the wallet file", async () => {
      const file = JSON.parse(await readFile(vault.walletPath, "utf8"));
      const changed = { ...file, addresses: { ...file.addresses, evm: "0x2222222222222222222222222222222222222222" } };
      await writeFile(vault.walletPath, JSON.stringify(changed));
      await refuses({});
    });

    it('names empty lists and "*"', async () => {
      const lists = { ...rulesFile().allowedAddresses, evm: ["*"], solana: [] };
      await writeFile(vault.rulesPath, JSON.stringify(rulesFile({ allowedAddresses: lists })));
      await start();
      expect(warnings.some((line) => line.includes("evm") && line.includes('"*"'))).toBe(true);
      expect(warnings.some((line) => line.includes("solana") && line.includes("empty"))).toBe(true);
      expect(warnings.some((line) => line.includes("xrpl"))).toBe(false);
    });
  });

  describe("log (S15)", () => {
    it("writes one line per decision without signatures or payloads", async () => {
      const client = await start();
      const { body } = await client.call("ows_sign_transaction", { ...TX, transaction: "0x02feedface" });
      await client.result(body.requestId);
      const lines = await logLines();
      expect(lines).toEqual([
        {
          time: new Date(clock.now()).toISOString(),
          requestId: body.requestId,
          chain: "eip155:8453",
          kind: "transaction",
          recipient: "0xabc",
          asset: "USDC",
          amount: "0.5",
          fee: "0.001",
          usd: "0.51",
          decision: "auto",
          status: "signed",
        },
      ]);
      const text = JSON.stringify(lines);
      for (const secret of [vault.token, "0xsigned", "feedface"]) expect(text).not.toContain(secret);
    });

    it("returns no signature when the log cannot be written", async () => {
      await mkdir(join(vault.stateDir, "decisions.jsonl"), { recursive: true });
      const client = await start();
      const { body } = await client.call("ows_sign_transaction", TX);
      expect(await client.result(body.requestId)).toEqual({
        requestId: body.requestId,
        status: "failed",
        reason: "log_unavailable",
      });
    });
  });

  it("turns an unexpected error into a failure without its text", async () => {
    const client = await start(async () => {
      throw new Error("secret detail");
    });
    const { body } = await client.call("ows_sign_transaction", TX);
    const result = await client.result(body.requestId);
    expect(result.status).toBe("failed");
    expect(JSON.stringify(result)).not.toContain("secret detail");
  });
});
