import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from "@jest/globals";
import { readFile, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { Transaction } from "ethers";
import { encode } from "xrpl";
import { PLACEHOLDERS } from "../src/config/addresses.js";
import { CHAINS, FAMILIES } from "../src/config/chains.js";
import { parseRules } from "../src/config/rules.js";
import { createServer } from "../src/server.js";
import { fakeClock } from "./fixtures/clock.js";
import { LISTED } from "./fixtures/rules.js";
import { startSigner, type SignerHarness } from "./fixtures/signer.js";
import { compile, solTransfer } from "./fixtures/solana.js";
import { createTestVault, removeTestVault, type TestVault } from "./fixtures/vault.js";

const EXAMPLE = fileURLToPath(new URL("../rules.example.json", import.meta.url));

describe("rules.example.json (S26)", () => {
  let vault: TestVault;
  let signer: SignerHarness;
  let example: string;
  beforeAll(async () => {
    vault = await createTestVault();
    example = await readFile(EXAMPLE, "utf8");
  });
  afterAll(() => removeTestVault(vault));
  beforeEach(async () => {
    signer = await startSigner(vault);
    await writeFile(vault.rulesPath, example);
  });
  afterEach(() => signer.close());

  it("allows nobody and keeps the default limits", () => {
    const file = JSON.parse(example);
    expect(file.allowedAddresses).toEqual(Object.fromEntries(FAMILIES.map((family) => [family, [PLACEHOLDERS[family]]])));
    expect(file.limits).toEqual({ amountUsd: "1", feeUsd: "1", hourUsd: "10", totalUsd: "50" });
    expect(Object.keys(file.chains)).toEqual(CHAINS.map((chain) => chain.id));
    expect(file.solanaLookupTable).toBeUndefined();
    expect(() => parseRules(example)).not.toThrow();
  });

  it("signs nothing without asking", async () => {
    const evm = (to: string) => Transaction.from({ type: 2, chainId: 8453, gasLimit: 21_000, maxFeePerGas: 1, to, value: 1 }).unsignedSerialized;
    const xrpl = (Destination: string) =>
      encode({ TransactionType: "Payment", Account: vault.addresses.xrpl, Destination, Amount: "1", Fee: "12", Sequence: 1, LastLedgerSequence: 9 } as never);
    const sol = compile([solTransfer(vault.addresses.solana, LISTED.solana, 1n)], { feePayer: vault.addresses.solana });
    const requests = [
      ["eip155:8453", evm(LISTED.evm)],
      ["eip155:8453", evm(PLACEHOLDERS.evm)],
      ["solana:mainnet", sol],
      ["xrpl:mainnet", xrpl(LISTED.xrpl)],
      ["xrpl:mainnet", xrpl(PLACEHOLDERS.xrpl)],
    ] as const;
    for (const [chain, payload] of requests) expect((await signer.sign(chain, payload)).status).toBe("denied");
    expect(signer.approver.shown).toHaveLength(requests.length);
  });

  it("is never used as the rules file", async () => {
    await rm(vault.rulesPath);
    await writeFile(join(vault.root, "rules.example.json"), example);
    const start = createServer({
      ...vault,
      clock: fakeClock(),
      warn: () => undefined,
      evaluate: async () => {
        throw new Error("unused");
      },
    });
    await expect(start).rejects.toThrow("Rules file");
  });
});
