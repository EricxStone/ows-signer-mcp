import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from "@jest/globals";
import { writeFile } from "node:fs/promises";
import { readRules } from "../src/config/rules.js";
import { readWallet } from "../src/config/wallet.js";
import { ows } from "./fixtures/ows.js";
import { LISTED, UNLISTED, rulesFile } from "./fixtures/rules.js";
import { KEEP_LIMITS, NOTHING, OPEN, PASS, setupHarness, walletTemplate, type SetupHarness } from "./fixtures/setupHarness.js";

const TABLE = { address: UNLISTED.solana, entries: [LISTED.solana, UNLISTED.solana] };
const expectOneLiveKey = ({ liveKeys }: SetupHarness) => {
  const { live, held } = liveKeys();
  expect(live).toEqual(held);
};

describe("setup with an existing wallet", () => {
  let template: SetupHarness;
  let h: SetupHarness;
  beforeAll(async () => {
    template = await walletTemplate();
  });
  afterAll(() => template.close());
  beforeEach(async () => {
    h = await setupHarness({ root: template.root, stored: undefined });
  });
  afterEach(() => h.close());

  describe("existing rules file (S30)", () => {
    beforeEach(async () => {
      await h.writeRules({ ...rulesFile(), solanaLookupTable: TABLE });
    });

    it("shows it, leaves it unchanged, and renews the token", async () => {
      const before = await h.text(h.paths.rules);
      const first = await h.run([...OPEN, ...NOTHING, "yes"]);
      expect(first).toMatchObject({ code: 0, unused: 0 });
      for (const part of [LISTED.evm, `0 ${LISTED.solana}`, `1 ${UNLISTED.solana}`]) expect(first.output).toContain(part);
      const oldToken = h.security.stored;
      expect((await h.run([...OPEN, ...NOTHING, "yes"])).code).toBe(0);
      expect(h.security.stored).not.toBe(oldToken);
      expectOneLiveKey(h);
      expect(await h.text(h.paths.rules)).toBe(before);
    });

    it("writes an added address and a lower limit only on yes", async () => {
      const changes = ["", UNLISTED.evm, "", "", "", "", "0.25", "", "", ""];
      const before = await h.text(h.paths.rules);
      const declined = await h.run([...OPEN, ...changes, "no", "yes"]);
      expect(declined).toMatchObject({ code: 0, unused: 0 });
      expect(declined.output).toContain(`+ EVM address ${UNLISTED.evm}`);
      expect(await h.text(h.paths.rules)).toBe(before);

      expect(await h.run([...OPEN, ...changes, "yes", "yes"])).toMatchObject({ code: 0, unused: 0 });
      const rules = await readRules(h.paths.rules);
      expect([...rules.allowed.evm.listed]).toEqual([LISTED.evm, UNLISTED.evm]);
      expect(rules.limits.amount).toBe(250_000n);
      expect(rules.lookupTable).toEqual(TABLE);
    });

    it("raises a limit only on yes, and shows the change", async () => {
      const changes = ["", "", "", "", "", "25", "", "100", "500"];
      const declined = await h.run([...OPEN, ...changes, "no", "yes"]);
      expect(declined).toMatchObject({ code: 0, unused: 0 });
      expect(declined.output).toContain("1 -> 25 USD");
      expect((await readRules(h.paths.rules)).limits.amount).toBe(1_000_000n);

      expect(await h.run([...OPEN, ...changes, "yes", "yes"])).toMatchObject({ code: 0, unused: 0 });
      expect((await readRules(h.paths.rules)).limits).toEqual({
        amount: 25_000_000n,
        fee: 1_000_000n,
        hour: 100_000_000n,
        total: 500_000_000n,
      });
    });

    it.each(["Write these changes?", "Use these rules?"])("stops if the file is edited before %s", async (question) => {
      const edited = rulesFile({ allowedAddresses: { evm: [], solana: [], xrpl: [] } });
      const result = await h.run([...OPEN, "", UNLISTED.evm, ...NOTHING.slice(1), "yes", "yes"], {
        onQuestion: async (asked) => {
          if (asked.startsWith(question)) await h.writeRules(edited);
        },
      });
      expect(result.code).toBe(1);
      expect(result.output).toContain("changed while");
      expect(JSON.parse((await h.text(h.paths.rules)) ?? "")).toEqual(edited);
      expect(h.keys()).toEqual([]);
    });

    it("adds a chain to the file and shows its details first", async () => {
      const result = await h.run([...OPEN, "BNB Chain", ...NOTHING, "yes", "yes"]);
      expect(result).toMatchObject({ code: 0, unused: 0 });
      expect(result.output).toContain("+ EVM chain BNB Chain (eip155:56): coin BNB");
      expect(result.output).toContain("with 18 decimals");
      const rules = await readRules(h.paths.rules);
      expect(rules.chains.has("eip155:56")).toBe(true);
      expect(rules.lookupTable).toEqual(TABLE);
      expect(ows.listPolicies(h.vaultPath)[0].rules[0].chain_ids).toContain("eip155:56");
    });

    it("reads a wallet file made before chains could be added", async () => {
      await h.run([...OPEN, ...NOTHING, "yes"]);
      const { owsChainIds, ...older } = JSON.parse((await h.text(h.paths.wallet)) ?? "");
      await writeFile(h.paths.wallet, JSON.stringify(older));
      expect((await readWallet(h.paths.wallet)).owsChainIds).toEqual(owsChainIds);
    });

    describe("a file made before Stellar was supported", () => {
      const { stellar: _list, ...lists } = rulesFile().allowedAddresses;
      const { "stellar:mainnet": _chain, ...chains } = rulesFile().chains;
      beforeEach(() => h.writeRules(rulesFile({ allowedAddresses: lists, chains })));

      it("keeps working unchanged when Stellar is skipped", async () => {
        const before = await h.text(h.paths.rules);
        const result = await h.run([...OPEN, "", "", "", "", "", ...KEEP_LIMITS, "yes"]);
        expect(result).toMatchObject({ code: 0, unused: 0 });
        expect(await h.text(h.paths.rules)).toBe(before);
        expect((await readRules(h.paths.rules)).chains.has("stellar:mainnet")).toBe(false);
      });

      it("gets Stellar and its addresses on yes", async () => {
        const result = await h.run([...OPEN, "", "yes", "", "", "", LISTED.stellar, "", ...KEEP_LIMITS, "yes", "yes"]);
        expect(result).toMatchObject({ code: 0, unused: 0 });
        expect(result.output).toContain("+ Stellar: USDC issued by GA5ZSEJY");
        const rules = await readRules(h.paths.rules);
        expect(rules.chains.has("stellar:mainnet")).toBe(true);
        expect([...rules.allowed.stellar.listed]).toEqual([LISTED.stellar]);
      });
    });

    it("makes no token unless the file is confirmed", async () => {
      expect((await h.run([...OPEN, ...NOTHING, "no"])).code).toBe(1);
      expect(h.keys()).toEqual([]);
      expect(h.security.stored).toBeUndefined();
    });

    it("moves to another wallet and revokes the old wallet's key", async () => {
      await h.run([...OPEN, ...NOTHING, "yes"]);
      expect((await h.run(["second", "yes", PASS, PASS, ...NOTHING, "yes"])).code).toBe(0);
      expectOneLiveKey(h);
      expect((await readWallet(h.paths.wallet)).name).toBe("second");
    });

    it("leaves keys that setup did not make", async () => {
      const [wallet] = ows.listWallets(h.vaultPath);
      ows.createApiKey("someone else", [wallet?.id ?? ""], [], PASS, null, h.vaultPath);
      await h.run([...OPEN, ...NOTHING, "yes"]);
      expect(ows.listApiKeys(h.vaultPath).map((key) => key.name).sort()).toEqual(["ows-signer-mcp", "someone else"]);
    });
  });

  describe('"*" (S34)', () => {
    it("is added only on the exact words, and is marked", async () => {
      const result = await h.run([...OPEN, "", "*", "yes", "*", "allow all", "", "", "", "", ...KEEP_LIMITS, "yes"]);
      expect(result).toMatchObject({ code: 0, unused: 0 });
      expect(result.output).toContain("WARNING");
      expect(result.output).toContain("EVERY EVM address");
      const { allowed } = await readRules(h.paths.rules);
      expect([allowed.evm.any, allowed.solana.any, allowed.xrpl.any]).toEqual([true, false, false]);
    });

    it.each([["allow all", 0], ["yes", 1]])("in an existing file needs the words again: %s", async (answer, code) => {
      await h.writeRules(rulesFile({ allowedAddresses: { evm: [], solana: [], xrpl: ["*"] } }));
      const result = await h.run([...OPEN, ...NOTHING, "yes", answer]);
      expect(result).toMatchObject({ code, unused: 0 });
      expect(h.keys()).toHaveLength(code === 0 ? 1 : 0);
    });
  });
});
