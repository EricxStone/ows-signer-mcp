import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from "@jest/globals";
import { decode, deriveAddress, encode, verifySignature } from "xrpl";
import { toUsdcUnits } from "../src/chains/xrpl/transaction.js";
import { PLACEHOLDERS } from "../src/config/addresses.js";
import { CHAINS } from "../src/config/chains.js";
import { ows } from "./fixtures/ows.js";
import { LISTED, UNLISTED, chainSettings, rulesFile } from "./fixtures/rules.js";
import { startSigner, type SignerHarness } from "./fixtures/signer.js";
import { PASSPHRASE, createTestVault, removeTestVault, type TestVault } from "./fixtures/vault.js";

const CHAIN = "xrpl:mainnet" as const;
const USDC = chainSettings[CHAIN].usdc as { currency: string; issuer: string };
const hex = (text: string) => Buffer.from(text).toString("hex").toUpperCase();
const MEMO = { Memo: { MemoData: hex("0xabc"), MemoType: hex("text/plain") } };
type Tx = Record<string, unknown>;

describe("XRPL transactions", () => {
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

  const payment = (fields: Tx = {}): Tx => ({
    TransactionType: "Payment",
    Account: vault.addresses.xrpl,
    Destination: LISTED.xrpl,
    Amount: "500000",
    Fee: "12",
    Flags: 0,
    Sequence: 5,
    LastLedgerSequence: 109_310_200,
    ...fields,
  });
  const without = (tx: Tx, field: string): Tx => Object.fromEntries(Object.entries(tx).filter(([key]) => key !== field));
  const build = (tx: Tx): string => encode(tx as never);
  const usdc = (value: string, rest: object = {}) => ({ ...USDC, value, ...rest });

  const expectSigned = async (payload: string) => {
    const result = await signer.sign(CHAIN, payload);
    expect(result.status).toBe("signed");
    const { SigningPubKey, TxnSignature, ...rest } = decode(result.signedTransaction) as unknown as Tx;
    expect(build(rest)).toBe(payload);
    expect(deriveAddress(SigningPubKey as string)).toBe(vault.addresses.xrpl);
    expect(TxnSignature).toEqual(expect.any(String));
    expect(verifySignature(result.signedTransaction, SigningPubKey as string)).toBe(true);
  };
  const expectAsk = async (payload: string) => {
    expect(await signer.sign(CHAIN, payload)).toMatchObject({ status: "denied", reason: "denied_by_user" });
    expect(signer.approver.shown).toHaveLength(1);
    return signer.approver.shown[0]?.body ?? "";
  };

  const shapes: Record<string, () => Tx> = {
    "XRP payment": () => ({}),
    "XRP payment with memo": () => ({ Memos: [MEMO] }),
    "USDC payment": () => ({ Amount: usdc("0.5") }),
    "USDC payment with memo": () => ({ Amount: usdc("0.5"), Memos: [MEMO] }),
  };
  const shape = (name: string, destination: string) => build(payment({ ...shapes[name]?.(), Destination: destination }));

  describe.each(Object.keys(shapes))("%s", (name) => {
    it("is automatic (S1)", async () => {
      await expectSigned(shape(name, LISTED.xrpl));
      expect(signer.approver.shown).toHaveLength(0);
    });

    it('asks when unlisted, and signs with "*", but never to the zero account (S25, S33)', async () => {
      await expectAsk(shape(name, UNLISTED.xrpl));
      await signer.setRules({ allowedAddresses: { ...rulesFile().allowedAddresses, xrpl: ["*", PLACEHOLDERS.xrpl] } });
      await expectSigned(shape(name, UNLISTED.xrpl));
      expect((await signer.sign(CHAIN, shape(name, PLACEHOLDERS.xrpl))).status).toBe("denied");
    });
  });

  it("covers every XRPL chain", () => {
    expect(CHAINS.filter((chain) => chain.family === "xrpl").map((chain) => chain.id)).toEqual([CHAIN]);
  });

  it("accepts lower-case hex, no flags, and the canonical-signature flag", async () => {
    expect((await signer.sign(CHAIN, build(payment()).toLowerCase())).status).toBe("signed");
    await expectSigned(build(without(payment(), "Flags")));
    await expectSigned(build(payment({ Flags: 0x80000000 })));
  });

  describe("traps ask (S2, S6)", () => {
    it.each<[string, () => Tx]>([
      ["SendMax", () => payment({ SendMax: usdc("0.9") })],
      ["DeliverMin with a partial payment", () => payment({ DeliverMin: "1", Flags: 0x00020000 })],
      ["the partial-payment flag", () => payment({ Flags: 0x00020000 })],
      ["Paths", () => payment({ Paths: [[{ account: UNLISTED.xrpl }]], SendMax: usdc("0.9") })],
      ["DeliverMin alone", () => payment({ DeliverMin: "1" })],
      ["Paths alone", () => payment({ Paths: [[{ account: UNLISTED.xrpl }]] })],
      ["DestinationTag", () => payment({ DestinationTag: 7 })],
      ["another issuer", () => payment({ Amount: usdc("0.5", { issuer: UNLISTED.xrpl }) })],
      ["another currency", () => payment({ Amount: usdc("0.5", { currency: "USD" }) })],
      ["no LastLedgerSequence", () => without(payment(), "LastLedgerSequence")],
      ["no fee", () => without(payment(), "Fee")],
      ["two memos", () => payment({ Memos: [MEMO, MEMO] })],
      ["an amount at the limit", () => payment({ Amount: "1000000" })],
      ["a USDC amount at the limit after rounding up", () => payment({ Amount: usdc("0.9999991") })],
      ["a fee over the limit", () => payment({ Fee: "1000001" })],
      ["AccountDelete", () => ({ ...without(without(payment(), "Amount"), "Flags"), TransactionType: "AccountDelete" })],
      ["TrustSet", () => ({ TransactionType: "TrustSet", Account: vault.addresses.xrpl, LimitAmount: usdc("1"), Fee: "12", Sequence: 1 })],
    ])("%s", async (_name, tx) => {
      expect(await expectAsk(build(tx()))).not.toBe("");
    });

    it("says that AccountDelete sends everything, and to whom", async () => {
      const { Amount: _amount, Flags: _flags, ...rest } = payment({ Destination: UNLISTED.xrpl });
      const body = await expectAsk(build({ ...rest, TransactionType: "AccountDelete" }));
      for (const part of ["Amount: UNKNOWN", `Recipient: ${UNLISTED.xrpl}`, "ALL XRP"]) expect(body).toContain(part);
    });

    it("warns when control of the account could change", async () => {
      const body = await expectAsk(
        build({ TransactionType: "SetRegularKey", Account: vault.addresses.xrpl, RegularKey: UNLISTED.xrpl, Fee: "12", Sequence: 1 }),
      );
      expect(body).toContain("control of this account");
      expect(body).toContain(UNLISTED.xrpl);
    });

    it("shows the fields that made it ask (S13)", async () => {
      const body = await expectAsk(build(payment({ SendMax: usdc("900"), DestinationTag: 77 })));
      for (const part of ["SendMax", "900", "DestinationTag", "77", LISTED.xrpl]) expect(body).toContain(part);
    });
  });

  describe("refusals (S3)", () => {
    it.each<[string, () => string, string]>([
      ["text", () => "hello", "undecodable"],
      ["junk", () => "DEADBEEF", "undecodable"],
      ["another account", () => build(payment({ Account: UNLISTED.xrpl })), "wrong_account"],
      ["a signing key", () => build(payment({ SigningPubKey: "" })), "unsupported_field"],
      ["a signature", () => build(payment({ TxnSignature: "3006020101020101" })), "already_signed"],
      ["a network id", () => build(payment({ NetworkID: 1025 })), "unsupported_field"],
      ["an MPT amount", () => build(payment({ Amount: { mpt_issuance_id: "00".repeat(24), value: "1" } })), "unsupported_field"],
    ])("%s", async (_name, payload, reason) => {
      expect(await signer.sign(CHAIN, payload())).toMatchObject({ status: "refused", reason });
      expect(signer.approver.shown).toHaveLength(0);
    });

    it("refuses trailing bytes", async () => {
      const result = await signer.sign(CHAIN, `${build(payment())}00`);
      expect(result.status).toBe("refused");
    });
  });

  it("rejects a signature from another account (S18)", async () => {
    await signer.close();
    signer = await startSigner(vault, {
      wrap: (real) => ({
        ...real,
        signTransaction: (chain, payload) => ows.signTransaction("test-wallet", chain.owsId, payload, PASSPHRASE, 1, vault.vaultPath),
      }),
    });
    expect(await signer.sign(CHAIN, build(payment()))).toMatchObject({ status: "failed", reason: "signature_mismatch" });
  });

  it.each([
    ["0.5", 500_000n],
    ["1", 1_000_000n],
    ["0.0000001", 1n],
    ["5e-1", 500_000n],
    ["1.5e3", 1_500_000_000n],
    ["-1", undefined],
    ["abc", undefined],
  ])("reads the issued amount %s exactly, rounding up", (value, expected) => {
    expect(toUsdcUnits(value)).toBe(expected);
  });
});
