import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from "@jest/globals";
import { Interface, MaxUint256, Transaction, ZeroAddress, concat, encodeRlp, toBeHex, type TransactionLike } from "ethers";
import { CHAINS, type ChainId } from "../src/config/chains.js";
import { ows } from "./fixtures/ows.js";
import { ADDED_CHAIN, LISTED, UNLISTED, addedChain, chainSettings, rulesFile } from "./fixtures/rules.js";
import { startSigner, type SignerHarness } from "./fixtures/signer.js";
import { PASSPHRASE, createTestVault, removeTestVault, type TestVault } from "./fixtures/vault.js";

const BASE = "eip155:8453" as const;
const USDC = chainSettings[BASE].usdc as string;
const NATIVE = "0xEeeeeEeeeEeEeeEeEeEeeEEEeeeeEeeeeeeeEEeE";
const HALF = 500_000n;
const HALF_ETH = 5n * 10n ** 17n;
const ORDER = `0x${"ab".repeat(32)}`;
const REQUEST_ID = `0x${"cd".repeat(16)}`;

const erc20 = new Interface(["function transfer(address,uint256)", "function approve(address,uint256)"]);
const router = new Interface(["function fundAndRunMulticall(address,uint256,(uint8,address,uint256,bytes,bytes)[])"]);
const depository = new Interface([
  "function depositNative(address,bytes32)",
  "function depositErc20(address,address,uint256,bytes32)",
]);
const nested = [[0, UNLISTED.evm, 0n, "0x12345678", "0x"]];

const build = (fields: TransactionLike<string>): string =>
  Transaction.from({
    type: 2,
    chainId: 8453,
    nonce: 7,
    gasLimit: 100_000,
    maxFeePerGas: 1_000_000_000,
    maxPriorityFeePerGas: 1_000_000,
    ...fields,
  }).unsignedSerialized;

describe("EVM transactions", () => {
  let vault: TestVault;
  let signer: SignerHarness;

  beforeAll(async () => {
    vault = await createTestVault();
  });
  afterAll(() => removeTestVault(vault));
  beforeEach(async () => {
    signer = await startSigner(vault);
  });
  afterEach(() => signer.close());

  const multicall = (token: string, amount: bigint) => router.encodeFunctionData("fundAndRunMulticall", [token, amount, nested]);
  /** Every automatic shape, against a chosen counterparty. */
  const shapes = (party: string): Record<string, TransactionLike<string>> => ({
    "native transfer": { to: party, value: HALF_ETH },
    "native deposit with order id": { to: party, value: HALF_ETH, data: ORDER },
    "USDC transfer": { to: USDC, data: erc20.encodeFunctionData("transfer", [party, HALF]) },
    "USDC deposit with order id": { to: USDC, data: concat([erc20.encodeFunctionData("transfer", [party, HALF]), ORDER]) },
    "USDC approval": { to: USDC, data: erc20.encodeFunctionData("approve", [party, HALF]) },
    "router call with USDC": { to: party, data: multicall(USDC, HALF) },
    "router call with native": { to: party, value: HALF_ETH, data: concat([multicall(NATIVE, HALF_ETH), REQUEST_ID]) },
    "native deposit call": { to: party, value: HALF_ETH, data: depository.encodeFunctionData("depositNative", [vault.addresses.evm, ORDER]) },
    "USDC deposit call": { to: party, data: depository.encodeFunctionData("depositErc20", [vault.addresses.evm, USDC, HALF, ORDER]) },
  });
  const shapeNames = [
    "native transfer",
    "native deposit with order id",
    "USDC transfer",
    "USDC deposit with order id",
    "USDC approval",
    "router call with USDC",
    "router call with native",
    "native deposit call",
    "USDC deposit call",
  ];

  const expectSigned = (result: Record<string, any>, unsigned: string) => {
    expect(result.status).toBe("signed");
    const tx = Transaction.from(result.signedTransaction);
    expect(tx.unsignedSerialized).toBe(unsigned);
    expect(tx.from).toBe(vault.addresses.evm);
    expect(result.transactionHash).toBe(tx.hash);
  };

  it("covers every shape", () => {
    expect(Object.keys(shapes(LISTED.evm))).toEqual(shapeNames);
  });

  describe.each(CHAINS.filter((chain) => chain.family === "evm"))("automatic on $id (S1)", ({ id, evmChainId }) => {
    it.each(shapeNames)("%s", async (name) => {
      const unsigned = build({ ...shapes(LISTED.evm)[name], chainId: evmChainId ?? 0n });
      expectSigned(await signer.sign(id, unsigned), unsigned);
      expect(signer.approver.shown).toHaveLength(0);
      expect((await signer.log())[0]).toMatchObject({ decision: "auto", chain: id });
    });
  });

  describe("an added chain", () => {
    const send = (amount: bigint) =>
      build({ to: addedChain.usdc, data: erc20.encodeFunctionData("transfer", [LISTED.evm, amount]), chainId: 56 });
    const HALF_18 = 5n * 10n ** 17n;

    it("is refused until the rules have it", async () => {
      expect(await signer.sign(ADDED_CHAIN, send(HALF_18))).toMatchObject({ status: "refused", reason: "unsupported_chain" });
    });

    it("is refused, without using the budget, until setup has made a token for it", async () => {
      await signer.setRules({ chains: { ...chainSettings, "eip155:137": addedChain } });
      const unsigned = build({ to: LISTED.evm, value: 1n, chainId: 137 });
      expect(await signer.sign("eip155:137", unsigned)).toMatchObject({ status: "refused", reason: "chain_needs_setup" });
      await expect(signer.budget()).rejects.toThrow("ENOENT");
    });

    it("uses its own USDC decimals, coin and price", async () => {
      await signer.setRules({ chains: { ...chainSettings, [ADDED_CHAIN]: addedChain } });
      const unsigned = send(HALF_18);
      expectSigned(await signer.sign(ADDED_CHAIN, unsigned), unsigned);
      expect((await signer.log())[0]).toMatchObject({ decision: "auto", amount: "0.5", fee: "0.0001 XYZ", usd: "0.5001 USD" });
      expect(signer.prices.asked).toEqual(["some-coin"]);
    });

    it("asks at 1 USD of its USDC, rounding up", async () => {
      await signer.setRules({ chains: { ...chainSettings, [ADDED_CHAIN]: addedChain } });
      expect((await signer.sign(ADDED_CHAIN, send(10n ** 18n - 1n))).status).toBe("denied");
      expect(signer.approver.shown[0]?.body).toContain("the amount is not under your 1.00 USD limit");
    });

    it("refuses a transaction made for another chain", async () => {
      await signer.setRules({ chains: { ...chainSettings, [ADDED_CHAIN]: addedChain } });
      const other = build({ to: LISTED.evm, value: 1n, chainId: 8453 });
      expect(await signer.sign(ADDED_CHAIN, other)).toMatchObject({ status: "refused", reason: "chain_mismatch" });
    });
  });

  it("counts an approval and its deposit, and logs what each one was", async () => {
    const { "USDC approval": approval, "USDC deposit call": deposit } = shapes(LISTED.evm);
    await signer.sign(BASE, build(approval ?? {}));
    await signer.sign(BASE, build(deposit ?? {}));
    const fee = { fee: "0.0001 ETH", usd: "0.5001 USD" };
    const entry = { asset: "USDC", amount: "0.5", recipient: LISTED.evm, decision: "auto", status: "signed", kind: "transaction", ...fee };
    expect(await signer.log()).toMatchObject([entry, entry]);
    expect((await signer.budget()).lifetimeMicroUsd).toBe("1000200");
  });

  it("signs type 1", async () => {
    const unsigned = Transaction.from({ type: 1, chainId: 8453, gasLimit: 21_000, gasPrice: 1_000_000_000, to: LISTED.evm, value: 1n }).unsignedSerialized;
    expectSigned(await signer.sign(BASE, unsigned), unsigned);
  });

  describe("allowed addresses (S25, S33)", () => {
    it.each(shapeNames)("%s asks for an unlisted counterparty, and signs with \"*\"", async (name) => {
      const unsigned = build(shapes(UNLISTED.evm)[name] ?? {});
      expect((await signer.sign(BASE, unsigned)).status).toBe("denied");
      await signer.setRules({ allowedAddresses: { ...rulesFile().allowedAddresses, evm: ["*"] } });
      expectSigned(await signer.sign(BASE, unsigned), unsigned);
      expect((await signer.log()).at(-1)).toMatchObject({ decision: "auto", allowedBy: "*" });
    });

    it.each(shapeNames)('%s to the zero address asks even with "*"', async (name) => {
      await signer.setRules({ allowedAddresses: { ...rulesFile().allowedAddresses, evm: ["*", ZeroAddress] } });
      expect((await signer.sign(BASE, build(shapes(ZeroAddress)[name] ?? {}))).status).toBe("denied");
    });

    it.each<[string, () => TransactionLike<string>]>([
      ["a native transfer to USDC", () => ({ to: USDC, value: 1n })],
      ["32 bytes of data to USDC", () => ({ to: USDC, data: ORDER })],
      ["unknown calldata", () => ({ to: UNLISTED.evm, data: "0xdeadbeef" })],
    ])('%s asks even with "*"', async (_name, fields) => {
      await signer.setRules({ allowedAddresses: { ...rulesFile().allowedAddresses, evm: ["*"] } });
      expect((await signer.sign(BASE, build(fields()))).status).toBe("denied");
    });
  });

  describe("outside the shapes asks (S2, S3)", () => {
    const transferData = erc20.encodeFunctionData("transfer", [LISTED.evm, HALF]);
    it.each<[string, () => TransactionLike<string>]>([
      ["USDC transfer with native value", () => ({ to: USDC, value: 1n, data: transferData })],
      ["USDC approval with native value", () => ({ to: USDC, value: 1n, data: erc20.encodeFunctionData("approve", [LISTED.evm, HALF]) })],
      ["USDC transfer with a 16-byte tail", () => ({ to: USDC, data: concat([transferData, REQUEST_ID]) })],
      ["USDC transfer with a dirty address word", () => ({ to: USDC, data: transferData.replace("a9059cbb00", "a9059cbb01") })],
      ["approval with a tail", () => ({ to: USDC, data: concat([erc20.encodeFunctionData("approve", [LISTED.evm, HALF]), ORDER]) })],
      ["transfer of another token", () => ({ to: LISTED.evm, data: transferData })],
      ["router call with another token", () => ({ to: LISTED.evm, data: multicall(UNLISTED.evm, 1n) })],
      ["router call with a 17-byte tail", () => ({ to: LISTED.evm, data: concat([multicall(USDC, 1n), REQUEST_ID, "0x00"]) })],
      ["router call over the limit through its value", () => ({ to: LISTED.evm, value: 6n * 10n ** 17n, data: multicall(USDC, HALF) })],
      ["deposit call with native value", () => ({ to: LISTED.evm, value: 1n, data: depository.encodeFunctionData("depositErc20", [vault.addresses.evm, USDC, HALF, ORDER]) })],
      ["deposit call for another token", () => ({ to: LISTED.evm, data: depository.encodeFunctionData("depositErc20", [vault.addresses.evm, UNLISTED.evm, HALF, ORDER]) })],
      ["deposit call for another depositor", () => ({ to: LISTED.evm, value: 1n, data: depository.encodeFunctionData("depositNative", [UNLISTED.evm, ORDER]) })],
      ["31 bytes of data", () => ({ to: LISTED.evm, data: `0x${"ab".repeat(31)}` })],
      ["a fee over the limit", () => ({ to: LISTED.evm, value: 1n, gasLimit: 1_000_000_001n })],
    ])("%s", async (_name, fields) => {
      expect(await signer.sign(BASE, build(fields()))).toMatchObject({ status: "denied", reason: "denied_by_user" });
      expect(signer.approver.shown).toHaveLength(1);
    });

    it.each([["unlimited", MaxUint256, "UNLIMITED"], ["over the limit", 1_000_000n, "approval"]])(
      "an %s approval, with a warning",
      async (_name, amount, text) => {
        await signer.sign(BASE, build({ to: USDC, data: erc20.encodeFunctionData("approve", [LISTED.evm, amount]) }));
        const body = signer.approver.shown[0]?.body ?? "";
        expect(body).toMatch(/WARNING: /);
        expect(body).toContain(text);
      },
    );
  });

  describe("refusals (S3)", () => {
    const good = () => build({ to: LISTED.evm, value: 1n });
    const signedBytes = () => {
      const tx = Transaction.from(good());
      const { signature } = ows.signTransaction("test-wallet", BASE, good(), PASSPHRASE, 0, vault.vaultPath);
      tx.signature = { r: `0x${signature.slice(0, 64)}`, s: `0x${signature.slice(64, 128)}`, yParity: Number.parseInt(signature.slice(128), 16) as 0 | 1 };
      return tx.serialized;
    };
    const nonCanonical = () => {
      const fields = [toBeHex(8453), "0x0007", "0x01", "0x01", "0x5208", LISTED.evm, "0x01", "0x", []];
      return concat(["0x02", encodeRlp(fields)]);
    };
    it.each<[string, () => string, string]>([
      ["text", () => "hello", "undecodable"],
      ["odd hex", () => "0x021", "undecodable"],
      ["hex junk", () => "0x02deadbeef", "undecodable"],
      ["trailing bytes", () => `${good()}00`, "undecodable"],
      ["a blob transaction", () => `0x03${good().slice(4)}`, "unsupported_tx_type"],
      ["a 7702 transaction", () => `0x04${good().slice(4)}`, "unsupported_tx_type"],
      ["another chain", () => build({ to: LISTED.evm, chainId: 1 }), "chain_mismatch"],
      ["a testnet", () => build({ to: LISTED.evm, chainId: 84532 }), "chain_mismatch"],
      ["contract creation", () => build({ data: "0x6000" }), "contract_creation"],
      ["a signed transaction", signedBytes, "already_signed"],
      ["a non-canonical integer", nonCanonical, "not_canonical"],
    ])("%s", async (_name, bytes, reason) => {
      expect(await signer.sign(BASE, bytes())).toMatchObject({ status: "refused", reason });
      expect(signer.approver.shown).toHaveLength(0);
    });
  });

  describe("legacy (S22)", () => {
    const legacy = (chainId?: number) =>
      Transaction.from({ type: 0, ...(chainId ? { chainId } : {}), nonce: 1, gasLimit: 21_000, gasPrice: 1_000_000_000, to: LISTED.evm, value: 1n }).unsignedSerialized;

    it("always asks, and an approved one is valid for its chain", async () => {
      expect((await signer.sign(BASE, legacy(8453))).status).toBe("denied");
      signer.approver.answer = "approved";
      const result = await signer.sign(BASE, legacy(8453));
      expectSigned(result, legacy(8453));
      expect(Transaction.from(result.signedTransaction).chainId).toBe(8453n);
    });

    it("is refused without a chain id or for another chain", async () => {
      expect(await signer.sign(BASE, legacy())).toMatchObject({ status: "refused", reason: "missing_chain_id" });
      expect(await signer.sign(BASE, legacy(1))).toMatchObject({ status: "refused", reason: "chain_mismatch" });
    });
  });

  describe("dialog text (S13)", () => {
    it("labels unknown calldata", async () => {
      await signer.sign(BASE, build({ to: LISTED.evm, data: "0xdeadbeef00" }));
      const body = signer.approver.shown[0]?.body ?? "";
      for (const part of ["UNDECODED", "Amount: UNKNOWN", "0xdeadbeef", "5 bytes", "SHA-256"]) expect(body).toContain(part);
    });

    it("shows a router call's token, amount and targets", async () => {
      await signer.sign(BASE, build({ to: UNLISTED.evm, data: multicall(USDC, HALF) }));
      const body = signer.approver.shown[0]?.body ?? "";
      for (const part of ["0.5 USDC", "Contract", UNLISTED.evm, "not checked"]) expect(body).toContain(part);
    });
  });

  describe("signing failures (S18)", () => {
    const payload = build({ to: LISTED.evm, value: 1n });

    it("rejects a signature from another account", async () => {
      await signer.close();
      signer = await startSigner(vault, {
        wrap: (real) => ({
          ...real,
          signTransaction: (chain, hex) => ows.signTransaction("test-wallet", chain.owsId, hex, PASSPHRASE, 1, vault.vaultPath),
        }),
      });
      expect(await signer.sign(BASE, payload)).toMatchObject({ status: "failed", reason: "signature_mismatch" });
    });

    it.each(["revoked", "expired"])("reports an %s key", async (kind) => {
      const [wallet] = ows.listWallets(vault.vaultPath);
      const expiry = new Date(Date.now() + (kind === "expired" ? -60_000 : 60_000)).toISOString();
      const key = ows.createApiKey(kind, [wallet?.id ?? ""], ["test-policy"], PASSPHRASE, expiry, vault.vaultPath);
      if (kind === "revoked") ows.revokeApiKey(key.id, vault.vaultPath);
      await signer.close();
      signer = await startSigner(vault, { token: key.token });
      expect(await signer.sign(BASE, payload)).toMatchObject({ status: "failed", reason: "signer_unavailable" });
      expect(signer.warnings.join("\n")).toContain("signing failed");
      expect(signer.warnings.join("\n")).not.toContain(key.token);
    });

    it("reports an unknown token", async () => {
      await signer.close();
      signer = await startSigner(vault, { token: `ows_key_${"0".repeat(64)}` });
      expect(await signer.sign(BASE, payload)).toMatchObject({ status: "failed", reason: "signer_unavailable" });
    });
  });
});
