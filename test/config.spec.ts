import { afterEach, beforeEach, describe, expect, it } from "@jest/globals";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir, userInfo } from "node:os";
import { join } from "node:path";
import { signerPaths } from "../src/config/paths.js";
import { EVM_PRESETS } from "../src/config/evmPresets.js";
import { readRules } from "../src/config/rules.js";
import { ADDED_CHAIN, LISTED, addedChain, chainSettings, rulesFile } from "./fixtures/rules.js";

const SYSTEM_PROGRAM = "11111111111111111111111111111111";
const ZERO_EVM = "0x0000000000000000000000000000000000000000";
const ZERO_XRPL = "rrrrrrrrrrrrrrrrrrrrrhoLvTp";
const TABLE = "LbUiWL3xVV8hTFYBVdbTNrpDo41NKS6o3LHHuDzjfcY";

describe("rules file", () => {
  let dir: string;
  let path: string;
  const load = async (value: unknown) => {
    await writeFile(path, typeof value === "string" ? value : JSON.stringify(value));
    return readRules(path);
  };

  beforeEach(async () => {
    dir = await mkdtemp(join(tmpdir(), "ows-signer-rules-"));
    path = join(dir, "rules.json");
  });
  afterEach(() => rm(dir, { recursive: true, force: true }));

  it("reads limits, USDC values and lists", async () => {
    const rules = await load(rulesFile());
    expect(rules.limits).toEqual({
      amount: 1_000_000n,
      fee: 1_000_000n,
      hour: 10_000_000n,
      total: 50_000_000n,
    });
    expect(rules.allowed.evm).toEqual({ listed: new Set([LISTED.evm]), any: false });
    expect(rules.lookupTable).toBeUndefined();
  });

  it("sets no maximum of its own on the limits", async () => {
    const chosen = { amountUsd: "250.5", feeUsd: "20", hourUsd: "5000", totalUsd: "999999999.999999" };
    expect((await load(rulesFile({ limits: chosen }))).limits).toEqual({
      amount: 250_500_000n,
      fee: 20_000_000n,
      hour: 5_000_000_000n,
      total: 999_999_999_999_999n,
    });
  });

  it("adds an EVM chain to the built-in ones", async () => {
    const rules = await load(rulesFile({ chains: { ...chainSettings, [ADDED_CHAIN]: addedChain } }));
    expect([...rules.chains.keys()]).toEqual([...Object.keys(chainSettings), ADDED_CHAIN]);
    expect(rules.chains.get(ADDED_CHAIN)).toEqual({
      id: ADDED_CHAIN,
      owsId: ADDED_CHAIN,
      family: "evm",
      name: "Some Chain",
      native: { symbol: "XYZ", decimals: 18, priceId: "some-coin" },
      usdcDecimals: 18,
      evmChainId: 56n,
    });
    expect(rules.usdc.tokens[ADDED_CHAIN]).toBe(addedChain.usdc);
  });

  it("has presets that pass the same checks", async () => {
    const rules = await load(rulesFile({ chains: { ...chainSettings, ...EVM_PRESETS } }));
    expect(Object.keys(EVM_PRESETS).every((id) => rules.chains.has(id))).toBe(true);
  });

  it("accepts empty and placeholder-only lists, and never keeps a placeholder", async () => {
    const rules = await load(
      rulesFile({ allowedAddresses: { evm: [], solana: [SYSTEM_PROGRAM], xrpl: [ZERO_XRPL] } }),
    );
    for (const family of ["evm", "solana", "xrpl"] as const) {
      expect(rules.allowed[family]).toEqual({ listed: new Set(), any: false });
    }
  });

  it('reads "*" next to addresses', async () => {
    const rules = await load(
      rulesFile({ allowedAddresses: { evm: ["*", LISTED.evm, ZERO_EVM], solana: [], xrpl: [] } }),
    );
    expect(rules.allowed.evm).toEqual({ listed: new Set([LISTED.evm]), any: true });
    expect(rules.allowed.solana.any).toBe(false);
  });

  it("keeps lookup table entries by index, the System Program included", async () => {
    const entries = [LISTED.solana, SYSTEM_PROGRAM, LISTED.solana];
    const rules = await load(rulesFile({ solanaLookupTable: { address: TABLE, entries } }));
    expect(rules.lookupTable).toEqual({ address: TABLE, entries });
  });

  const lists = rulesFile().allowedAddresses;
  const limits = rulesFile().limits;
  it.each<[string, unknown]>([
    ["not JSON", "{"],
    ["a missing family list", rulesFile({ allowedAddresses: { evm: [], solana: [] } })],
    ["a malformed EVM address", rulesFile({ allowedAddresses: { ...lists, evm: ["0x12"] } })],
    ["a bad EVM checksum", rulesFile({ allowedAddresses: { ...lists, evm: ["0xAb5801a7D398351b8bE11C439e05C5B3259aeC9b"] } })],
    ["a malformed Solana address", rulesFile({ allowedAddresses: { ...lists, solana: ["abc"] } })],
    ["a malformed XRPL address", rulesFile({ allowedAddresses: { ...lists, xrpl: [LISTED.evm] } })],
    ["an unknown key", rulesFile({ extra: true })],
    ["a missing chain", rulesFile({ chains: { "eip155:1": chainSettings["eip155:1"] } })],
    ...Object.keys(addedChain).map((field): [string, unknown] => [
      `an added chain without ${field}`,
      rulesFile({ chains: { ...chainSettings, [ADDED_CHAIN]: { ...addedChain, [field]: undefined } } }),
    ]),
    ...(["eip155:0", "eip155:056", "solana:devnet", "polygon", "eip155:1234567890123456"] as const).map((id): [string, unknown] => [
      `the chain id ${id}`,
      rulesFile({ chains: { ...chainSettings, [id]: addedChain } }),
    ]),
    ["a built-in chain with new details", rulesFile({ chains: { ...chainSettings, "eip155:1": addedChain } })],
    ["a chain name with a line break", rulesFile({ chains: { ...chainSettings, [ADDED_CHAIN]: { ...addedChain, name: "a\nb" } } })],
    ["a price id that changes the URL", rulesFile({ chains: { ...chainSettings, [ADDED_CHAIN]: { ...addedChain, priceId: "a&ids=b" } } })],
    ["fractional decimals", rulesFile({ chains: { ...chainSettings, [ADDED_CHAIN]: { ...addedChain, usdcDecimals: 6.5 } } })],
    ["a placeholder USDC value", rulesFile({ chains: { ...chainSettings, "eip155:1": { usdc: ZERO_EVM } } })],
    ["a table without entries", rulesFile({ solanaLookupTable: { address: TABLE, entries: [] } })],
    ["a placeholder table address", rulesFile({ solanaLookupTable: { address: SYSTEM_PROGRAM, entries: [TABLE] } })],
    ["a limit of a billion", rulesFile({ limits: { ...limits, totalUsd: "1000000000" } })],
    ["a zero limit", rulesFile({ limits: { ...limits, amountUsd: "0" } })],
    ["a negative limit", rulesFile({ limits: { ...limits, amountUsd: "-1" } })],
    ["a numeric limit", rulesFile({ limits: { ...limits, amountUsd: 1 } })],
  ])("rejects %s", async (_name, value) => {
    await expect(load(value)).rejects.toThrow(/rules file/i);
  });

  it("rejects a missing file", async () => {
    await expect(readRules(join(dir, "none.json"))).rejects.toThrow(/rules file/i);
  });
});

describe("paths", () => {
  it("come from the user record, not from the environment", () => {
    const saved = { ...process.env };
    try {
      process.env = { ...saved, HOME: "/tmp/elsewhere", XDG_CONFIG_HOME: "/tmp/elsewhere", OWS_VAULT: "/tmp/elsewhere" };
      const home = userInfo().homedir;
      expect(signerPaths()).toEqual({
        home,
        vault: join(home, ".ows"),
        rules: join(home, ".config/ows-signer-mcp/rules.json"),
        wallet: join(home, ".config/ows-signer-mcp/wallet.json"),
        state: join(home, ".local/state/ows-signer-mcp"),
      });
    } finally {
      process.env = saved;
    }
  });
});
