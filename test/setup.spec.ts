import { afterEach, beforeEach, describe, expect, it } from "@jest/globals";
import { stat, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { PLACEHOLDERS } from "../src/config/addresses.js";
import { CHAINS } from "../src/config/chains.js";
import { readRules } from "../src/config/rules.js";
import { assertWalletMatchesVault, readWallet } from "../src/config/wallet.js";
import { ows } from "./fixtures/ows.js";
import { LISTED, UNLISTED, rulesFile } from "./fixtures/rules.js";
import type { SetupOptions } from "./fixtures/setup.js";
import { CREATE, KEEP_LIMITS, NOTHING, PASS, setupHarness, type SetupHarness } from "./fixtures/setupHarness.js";

const expectOneLiveKey = ({ liveKeys }: SetupHarness) => {
  const { live, held } = liveKeys();
  expect(live).toEqual(held);
};

describe("setup", () => {
  let h: SetupHarness;
  beforeEach(async () => {
    h = await setupHarness();
  });
  afterEach(() => h.close());

  describe("first run (S27)", () => {
    it("creates the wallet, the rules, the policy and a token bound to it", async () => {
      const result = await h.run([...CREATE, "", LISTED.evm, UNLISTED.evm, "", LISTED.solana, "", "", "", ...KEEP_LIMITS, "yes"]);
      expect(result).toMatchObject({ code: 0, unused: 0 });

      const rules = await readRules(h.paths.rules);
      expect([...rules.allowed.evm.listed]).toEqual([LISTED.evm, UNLISTED.evm]);
      expect([...rules.allowed.solana.listed]).toEqual([LISTED.solana]);
      expect(JSON.parse((await h.text(h.paths.rules)) ?? "").allowedAddresses.xrpl).toEqual([]);

      const wallet = await readWallet(h.paths.wallet);
      expect(wallet.name).toBe("squid-test");
      expect(() => assertWalletMatchesVault(wallet, h.vaultPath)).not.toThrow();

      expectOneLiveKey(h);
      const [key] = ows.listApiKeys(h.vaultPath);
      expect(key.policy_ids).toEqual(["ows-signer-mcp"]);
      const [policy] = ows.listPolicies(h.vaultPath);
      expect(policy.rules[0].chain_ids).toEqual([...new Set(CHAINS.map((chain) => chain.owsId))]);
      const days = (Date.parse(policy.rules[1].timestamp) - Date.now()) / 86_400_000;
      expect(days).toBeGreaterThan(29.9);
      expect(days).toBeLessThanOrEqual(30);
      expect(Date.parse(key.expires_at)).toBe(Date.parse(policy.rules[1].timestamp));

      for (const path of [h.paths.rules, h.paths.wallet]) expect((await stat(path)).mode & 0o777).toBe(0o600);
      expect((await stat(dirname(h.paths.rules))).mode & 0o777).toBe(0o700);
      for (const part of [
        "npx ows wallet export --wallet squid-test",
        "recovery phrase on screen",
        "XRPL:\n    EMPTY",
        LISTED.evm,
        "sbx mcp add ows-signer --command node --args '/opt/it'\\''s here/dist/index.js'",
        "sbx mcp load ows-signer",
      ]) {
        expect(result.output).toContain(part);
      }
    });

    it("lets the token sign for all three families", async () => {
      await h.run([...CREATE, ...NOTHING, "yes"]);
      const digest = `0x${"22".repeat(32)}`;
      expect(ows.signHash("squid-test", "eip155:8453", digest, h.security.stored, 0, h.vaultPath).signature).toMatch(/^[0-9a-f]+$/);
      expect(ows.signHash("squid-test", "xrpl:mainnet", digest, h.security.stored, 0, h.vaultPath).signature).toMatch(/^[0-9a-f]+$/);
      expect(ows.signMessage("squid-test", CHAINS.find((chain) => chain.family === "solana")?.owsId ?? "", "hi", h.security.stored, "utf8", 0, h.vaultPath).signature).toMatch(/^[0-9a-f]+$/);
    });

    it("shows and stores no secret outside the Keychain", async () => {
      const result = await h.run([...CREATE, ...NOTHING, "yes"]);
      expect(result.hidden).toHaveLength(2);
      expect(result.hidden.every((question) => question.includes("passphrase"))).toBe(true);
      const token = h.security.stored ?? "";
      expect(token).toMatch(/^ows_key_/);
      const visible = [
        result.output,
        ...result.questions,
        ...(await Promise.all((await h.configFiles()).map((name) => h.text(join(dirname(h.paths.rules), name))))),
        ...h.security.runs.flatMap(({ args, env }) => [...args, ...Object.values(env)]),
      ].join("\n");
      expect(visible).not.toContain(token);
      expect(visible).not.toContain(PASS);
      expect(h.security.runs.filter(({ input }) => input.includes(token))).toHaveLength(1);
      expect(h.security.runs.every(({ env }) => env["HOME"] === h.root)).toBe(true);
    });

    it("asks again for a short or mismatched passphrase and a bad wallet name", async () => {
      const result = await h.run(["bad name;", "mine", "yes", "short", PASS, "something else", PASS, PASS, ...NOTHING, "yes"]);
      expect(result).toMatchObject({ code: 0, unused: 0 });
      expect((await readWallet(h.paths.wallet)).name).toBe("mine");
    });
  });

  describe("stops without changing anything (S28)", () => {
    const expectNothing = async () => {
      expect(await h.configFiles()).toEqual([]);
      expect(h.keys()).toEqual([]);
      expect(h.security.runs.filter(({ input }) => input !== "")).toEqual([]);
    };
    it.each<[string, Partial<SetupOptions>, string]>([
      ["missing Linux tools", { overrides: { missingTools: ["/usr/bin/zenity"] } }, "/usr/bin/zenity"],
      ["an old Node", { overrides: { nodeVersion: "22.11.0" } }, "22.12"],
      ["an older major Node", { overrides: { nodeVersion: "20.19.0" } }, "22.12"],
      ["no terminal", { overrides: { interactive: false } }, "terminal"],
    ])("on %s", async (_name, options, message) => {
      const result = await h.run([], options);
      expect(result.code).toBe(1);
      expect(result.output).toContain(message);
      await expectNothing();
      expect(ows.listWallets(h.vaultPath)).toEqual([]);
    });

    it.each([["missing", undefined], ["invalid", "{}"]])("with a %s example", async (_name, content) => {
      const example = join(h.root, "example.json");
      if (content) await writeFile(example, content);
      expect((await h.run([], { paths: { ...h.paths, example } })).code).toBe(1);
      await expectNothing();
      expect(ows.listWallets(h.vaultPath)).toEqual([]);
    });

    it("with an invalid rules file", async () => {
      await h.writeRules({ ...rulesFile(), limits: { amountUsd: "0", feeUsd: "1", hourUsd: "10", totalUsd: "50" } });
      const before = await h.text(h.paths.rules);
      expect((await h.run([])).code).toBe(1);
      expect(await h.text(h.paths.rules)).toBe(before);
      expect(await h.configFiles()).toEqual(["rules.json"]);
      expect(ows.listWallets(h.vaultPath)).toEqual([]);
    });

    it("with a wallet that has an empty passphrase", async () => {
      ows.createWallet("squid-test", "", 12, h.vaultPath);
      const result = await h.run([""]);
      expect(result.code).toBe(1);
      expect(result.output).toContain("empty passphrase");
      await expectNothing();
    });

    it("with the wrong passphrase", async () => {
      ows.createWallet("squid-test", PASS, 12, h.vaultPath);
      expect((await h.run(["", "not the passphrase"])).code).toBe(1);
      await expectNothing();
    });

    it("when the wallet is not wanted", async () => {
      expect((await h.run(["", "no"])).code).toBe(1);
      expect(ows.listWallets(h.vaultPath)).toEqual([]);
      await expectNothing();
    });
  });

  describe("rules answers (S29)", () => {
    it("asks again for bad addresses and limits, and writes lower and higher limits", async () => {
      const result = await h.run([
        ...CREATE,
        "",
        "0x123", PLACEHOLDERS.evm, LISTED.solana, LISTED.evm, LISTED.evm, "",
        LISTED.evm, "",
        "",
        "",
        "0", "abc", "-1", "1000000000", "0.5", "3", "5", "200",
        "yes",
      ]);
      expect(result).toMatchObject({ code: 0, unused: 0 });
      const rules = await readRules(h.paths.rules);
      expect([...rules.allowed.evm.listed]).toEqual([LISTED.evm]);
      expect(rules.allowed.solana.listed.size).toBe(0);
      expect(rules.limits).toEqual({ amount: 500_000n, fee: 3_000_000n, hour: 5_000_000n, total: 200_000_000n });
    });

    it("adds preset and custom EVM chains, and lets the token sign on them", async () => {
      const result = await h.run([
        ...CREATE,
        "nonsense", "base", "8453", "polygon", "137", "eip155:56",
        "100", "Gnosis", "xDAI", "Not An Id", "xdai", "0x12", LISTED.evm, "six", "6",
        "250", "Fantom", "",
        "",
        ...NOTHING.slice(1),
        "yes",
      ]);
      expect(result).toMatchObject({ code: 0, unused: 0 });
      const { chains } = await readRules(h.paths.rules);
      expect([...chains.keys()].slice(CHAINS.length).sort()).toEqual(["eip155:100", "eip155:137", "eip155:56"]);
      expect((await readWallet(h.paths.wallet)).owsChainIds).toEqual([...new Set([...chains.values()].map((chain) => chain.owsId))]);
      expect(chains.get("eip155:56")?.usdcDecimals).toBe(18);
      expect(chains.get("eip155:100")).toMatchObject({ name: "Gnosis", native: { symbol: "xDAI", priceId: "xdai" }, usdcDecimals: 6 });
      expect(result.output).toContain("covers these chains too");
      const digest = `0x${"22".repeat(32)}`;
      const sign = (chain: string) => ows.signHash("squid-test", chain, digest, h.security.stored, 0, h.vaultPath).signature;
      expect(sign("eip155:137")).toMatch(/^[0-9a-f]+$/);
      expect(() => sign("eip155:250")).toThrow();
    });

    it.each(["", "y", "YES", "no"])("writes nothing on %j", async (answer) => {
      expect((await h.run([...CREATE, ...NOTHING, answer])).code).toBe(1);
      expect(await h.configFiles()).toEqual([]);
      expect(h.keys()).toEqual([]);
    });
  });
});
