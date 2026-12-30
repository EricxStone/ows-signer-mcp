import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from "@jest/globals";
import { readFile, writeFile } from "node:fs/promises";
import {
  Account, Asset, Claimant, FeeBumpTransaction, Keypair, Memo, MuxedAccount, Networks, Operation, Transaction, TransactionBuilder,
} from "@stellar/stellar-sdk/base";
import { stellarKeyFrom } from "../src/chains/stellar/recovery.js";
import { showStellarSecret } from "../src/cli/stellar-secret.js";
import { PLACEHOLDERS } from "../src/config/addresses.js";
import { readWallet } from "../src/config/wallet.js";
import { ows } from "./fixtures/ows.js";
import { LISTED, UNLISTED, chainSettings, rulesFile } from "./fixtures/rules.js";
import { startSigner, type SignerHarness } from "./fixtures/signer.js";
import { PASSPHRASE, createTestVault, removeTestVault, type TestVault } from "./fixtures/vault.js";

const CHAIN = "stellar:mainnet" as const;
const TOKEN = chainSettings[CHAIN].usdc as { code: string; issuer: string };
const USDC = new Asset(TOKEN.code, TOKEN.issuer);
const XLM = Asset.native();
type Op = ReturnType<typeof Operation.payment>;
interface Options {
  memo?: Memo;
  fee?: string;
  /** Seconds from now; 0 for no limit. */
  timeout?: number;
  validFrom?: number;
  source?: string;
  extra?: (builder: TransactionBuilder) => void;
}

describe("Stellar transactions", () => {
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

  const make = (ops: Op[], { memo, fee = "100", timeout = 120, validFrom = 0, source = vault.addresses.stellar, extra }: Options = {}) => {
    const builder = new TransactionBuilder(new Account(source, "5"), { fee, networkPassphrase: Networks.PUBLIC });
    for (const op of ops) builder.addOperation(op);
    if (memo) builder.addMemo(memo);
    extra?.(builder);
    const now = Math.floor(signer.clock.now() / 1000);
    return builder.setTimebounds(validFrom && now + validFrom, timeout && now + timeout).build();
  };
  const build = (ops: Op[], options?: Options) => make(ops, options).toXDR();
  const pay = (destination: string, asset = XLM, amount = "0.5") => Operation.payment({ destination, asset, amount });

  const expectSigned = async (payload: string) => {
    const result = await signer.sign(CHAIN, payload);
    expect(result.status).toBe("signed");
    const signed = new Transaction(result.signedTransaction, Networks.PUBLIC);
    const original = new Transaction(payload, Networks.PUBLIC);
    expect(signed.hash()).toEqual(original.hash());
    expect(result.transactionHash).toBe(Buffer.from(original.hash()).toString("hex"));
    expect(signed.signatures).toHaveLength(1);
    const owner = Keypair.fromPublicKey(vault.addresses.stellar);
    expect(owner.verify(signed.hash(), signed.signatures[0]!.signature)).toBe(true);
    expect(String(signed.signatures[0]!.hint)).toBe(Buffer.from(owner.signatureHint()).toString("hex"));
  };
  const expectAsk = async (payload: string) => {
    expect(await signer.sign(CHAIN, payload)).toMatchObject({ status: "denied", reason: "denied_by_user" });
    expect(signer.approver.shown).toHaveLength(1);
    return signer.approver.shown[0]?.body ?? "";
  };

  describe.each([["XLM", XLM], ["USDC", USDC]] as const)("a %s payment", (symbol, asset) => {
    it.each([
      ["no memo", undefined],
      ["a hash memo", Memo.hash(new Uint8Array(32).fill(7))],
      ["a text memo", Memo.text("order 7")],
      ["an id memo", Memo.id("12345")],
    ])("is automatic with %s", async (_name, memo) => {
      await expectSigned(build([pay(LISTED.stellar, asset)], memo ? { memo } : {}));
      expect(signer.approver.shown).toHaveLength(0);
      expect((await signer.log())[0]).toMatchObject({
        decision: "auto", chain: CHAIN, asset: symbol, amount: "0.5", fee: "0.00001 XLM", recipient: LISTED.stellar, usd: "0.50001 USD",
      });
    });

    it('asks when unlisted, and signs with "*", but never to the zero account', async () => {
      await expectAsk(build([pay(UNLISTED.stellar, asset)]));
      await signer.setRules({ allowedAddresses: { ...rulesFile().allowedAddresses, stellar: ["*"] } });
      await expectSigned(build([pay(UNLISTED.stellar, asset)]));
      expect((await signer.sign(CHAIN, build([pay(PLACEHOLDERS.stellar, asset)]))).status).toBe("denied");
    });

    it("asks at the limit, rounding up", async () => {
      expect(await expectAsk(build([pay(LISTED.stellar, asset, "0.9999999")]))).toContain("1.00 USD limit");
    });
  });

  it("is off unless the rules have it", async () => {
    const { [CHAIN]: _off, ...chains } = chainSettings;
    await signer.setRules({ chains });
    expect(await signer.sign(CHAIN, build([pay(LISTED.stellar)]))).toMatchObject({ status: "refused", reason: "unsupported_chain" });
  });

  describe("asks for", () => {
    const listed = LISTED.stellar;
    const other = new Asset("OTHER", UNLISTED.stellar);
    it.each<[string, () => string, string]>([
      ["another token", () => build([pay(listed, other)]), "a token other than USDC"],
      ["USDC from another issuer", () => build([pay(listed, new Asset("USDC", UNLISTED.stellar))]), "a token other than USDC"],
      ["two payments", () => build([pay(listed), pay(listed)]), "more than one operation"],
      ["a payment for another account", () => build([Operation.payment({ destination: listed, asset: XLM, amount: "0.1", source: UNLISTED.stellar })]), "acts for another account"],
      ["no time limit", () => build([pay(listed)], { timeout: 0 }), "would not expire"],
      ["a high fee", () => build([pay(listed)], { fee: "10000001" }), "network fee is over"],
      ["a minimum sequence of zero", () => build([pay(listed)], { extra: (builder) => builder.setMinAccountSequence("0") }), "Valid from account sequence: 0"],
      ["a sequence age", () => build([pay(listed)], { extra: (builder) => builder.setMinAccountSequenceAge(9n) }), "9 seconds"],
      ["a ledger gap", () => build([pay(listed)], { extra: (builder) => builder.setMinAccountSequenceLedgerGap(9) }), "Minimum ledger gap: 9"],
      ["a long validity", () => build([pay(listed)], { timeout: 3700 }), "more than an hour"],
      ["a later start", () => build([pay(listed)], { timeout: 900, validFrom: 600 }), "not valid yet"],
      ["ledger bounds", () => build([pay(listed)], { extra: (builder) => builder.setLedgerbounds(1, 9) }), "unusual conditions"],
      ["another needed signer", () => build([pay(listed)], { extra: (builder) => builder.setExtraSigners([UNLISTED.stellar]) }), `Also needs signer: ${UNLISTED.stellar}`],
      ["a new account", () => build([Operation.createAccount({ destination: listed, startingBalance: "0.5" })]), "creates a new account"],
      ["a trust line", () => build([Operation.changeTrust({ asset: USDC })]), "trust lines always ask"],
      ["a swap by amount sent", () => build([Operation.pathPaymentStrictSend({ sendAsset: XLM, sendAmount: "0.5", destination: listed, destAsset: USDC, destMin: "0.1" })]), "swaps always ask"],
      ["a swap by amount received", () => build([Operation.pathPaymentStrictReceive({ sendAsset: XLM, sendMax: "0.7", destination: listed, destAsset: USDC, destAmount: "0.1" })]), "Amount: 0.7 XLM"],
      ["an account merge", () => build([Operation.accountMerge({ destination: listed })]), "sends ALL XLM"],
      ["new signers", () => build([Operation.setOptions({ signer: { ed25519PublicKey: UNLISTED.stellar, weight: 1 } })]), "someone else control"],
      ["an offer", () => build([Operation.manageSellOffer({ selling: XLM, buying: USDC, amount: "0.5", price: "1" })]), "UNKNOWN"],
      ["a claimable balance", () => build([Operation.createClaimableBalance({ asset: XLM, amount: "0.5", claimants: [new Claimant(UNLISTED.stellar)] })]), UNLISTED.stellar],
      ["a data entry", () => build([Operation.manageData({ name: "key", value: "value" })]), "manageData"],
    ])("%s", async (_name, payload, text) => {
      expect(await expectAsk(payload())).toContain(text);
    });

    it("a muxed recipient, even over a listed account", async () => {
      const muxed = new MuxedAccount(new Account(LISTED.stellar, "0"), "9").accountId();
      expect(await expectAsk(build([pay(muxed)]))).toContain("not on your allowed list");
    });

    it.each([["its issuer", TOKEN.issuer, USDC], ["the zero account", PLACEHOLDERS.stellar, XLM]] as const)(
      'the muxed form of %s, even with "*"',
      async (_name, base, asset) => {
        await signer.setRules({ allowedAddresses: { ...rulesFile().allowedAddresses, stellar: ["*"] } });
        const muxed = new MuxedAccount(new Account(base, "0"), "9").accountId();
        expect(await expectAsk(build([pay(muxed, asset)]))).toContain("muxed");
      },
    );

    it("an account merge, showing when it is valid", async () => {
      expect(await expectAsk(build([Operation.accountMerge({ destination: listed })]))).toMatch(/Valid until: \d{4}-\d\d-\d\d \d\d:\d\d:\d\d UTC/);
    });

    it("a data name that is not text, with its bytes", async () => {
      const text = build([Operation.manageData({ name: "ab", value: "v" })]);
      const bytes = Buffer.from(text, "base64");
      bytes[bytes.indexOf("ab")] = 0xff;
      expect(await expectAsk(bytes.toString("base64"))).toMatch(/Raw operation: [0-9a-f]*ff62/);
    });

    it("USDC sent back to its issuer, listed or not", async () => {
      await signer.setRules({ allowedAddresses: { ...rulesFile().allowedAddresses, stellar: [TOKEN.issuer] } });
      expect(await expectAsk(build([pay(TOKEN.issuer, USDC)]))).toContain("back to its issuer");
    });

    it("each payment with its own recipient", async () => {
      const body = await expectAsk(build([pay(LISTED.stellar, XLM, "0.1"), pay(UNLISTED.stellar, USDC, "0.2")]));
      expect(body).toContain(`Step 1: Transfer XLM, 0.1 XLM to ${LISTED.stellar}`);
      expect(body).toContain(`Step 2: Transfer USDC, 0.2 USDC to ${UNLISTED.stellar}`);
    });

    it("a memo that cannot fake a dialog line", async () => {
      const body = await expectAsk(build([pay(UNLISTED.stellar)], { memo: Memo.text("a\nWARNING: b") }));
      expect(body).toContain("Memo (text): a\\u{a}WARNING: b");
    });
  });

  it("signs what the user approves", async () => {
    signer.approver.answer = "approved";
    await expectSigned(build([Operation.changeTrust({ asset: USDC })]));
  });

  describe("refuses", () => {
    const signed = () => {
      const tx = make([pay(LISTED.stellar)]);
      tx.sign(Keypair.random());
      return tx.toXDR();
    };
    const bumped = () => {
      const inner = make([pay(LISTED.stellar)]);
      inner.sign(Keypair.random());
      const bump: FeeBumpTransaction = TransactionBuilder.buildFeeBumpTransaction(vault.addresses.stellar, "200", inner, Networks.PUBLIC);
      return bump.toXDR();
    };
    const contract = "CAAQCAIBAEAQCAIBAEAQCAIBAEAQCAIBAEAQCAIBAEAQCAIBAEAQC526";
    const withCode = (code: Buffer) => {
      const bytes = Buffer.from(build([pay(LISTED.stellar, new Asset("ABCDEFGHIJKL", TOKEN.issuer))]), "base64");
      code.copy(bytes, bytes.indexOf("ABCDEFGHIJKL"));
      return bytes.toString("base64");
    };
    it.each<[string, () => string]>([
      ["zero padding", () => withCode(Buffer.from("USDC\0\0\0\0\0\0\0\0"))],
      ["a byte-order mark", () => withCode(Buffer.from("\uFEFFUSDC\0\0\0\0\0"))],
    ])("a long asset code that reads as USDC through %s", async (_name, payload) => {
      expect(await signer.sign(CHAIN, payload())).toMatchObject({ status: "refused", reason: "not_canonical" });
    });
    it.each<[string, () => string, string]>([
      ["garbage", () => "zz", "undecodable"],
      ["cut-off bytes", () => build([pay(LISTED.stellar)]).slice(0, -8), "undecodable"],
      ["trailing bytes", () => Buffer.concat([Buffer.from(build([pay(LISTED.stellar)]), "base64"), Buffer.alloc(4)]).toString("base64"), "undecodable"],
      ["white space", () => `${build([pay(LISTED.stellar)])}\n`, "not_canonical"],
      ["a signed transaction", signed, "already_signed"],
      ["a fee bump", bumped, "unsupported_tx_type"],
      ["another account", () => build([pay(LISTED.stellar)], { source: UNLISTED.stellar }), "wrong_account"],
      ["no operations", () => build([]), "undecodable"],
      ["a contract call", () => build([Operation.invokeContractFunction({ contract, function: "f", args: [] })]), "unsupported_tx_type"],
    ])("%s", async (_name, payload, reason) => {
      const result = await signer.sign(CHAIN, payload());
      expect(result.status).toBe("refused");
      expect(["undecodable", "not_canonical"].includes(reason) ? ["undecodable", "not_canonical"] : [reason]).toContain(result.reason);
      expect(signer.approver.shown).toHaveLength(0);
    });
  });

  it("does not return a signature made by another key", async () => {
    await signer.close();
    signer = await startSigner(vault, { wrap: (real) => ({ ...real, signBytes: () => ({ signature: "11".repeat(64) }) }) });
    expect(await signer.sign(CHAIN, build([pay(LISTED.stellar)]))).toMatchObject({ status: "failed", reason: "signature_mismatch" });
  });

  describe("the address", () => {
    it("is derived for older wallet files, and a wrong one is refused", async () => {
      expect((await readWallet(vault.walletPath)).addresses.stellar).toBe(vault.addresses.stellar);
      const text = await readFile(vault.walletPath, "utf8");
      const file = JSON.parse(text);
      const { stellar: _dropped, ...older } = file.addresses;
      try {
        await writeFile(vault.walletPath, JSON.stringify({ ...file, addresses: older }));
        expect((await readWallet(vault.walletPath)).addresses.stellar).toBe(vault.addresses.stellar);
        await writeFile(vault.walletPath, JSON.stringify({ ...file, addresses: { ...older, stellar: UNLISTED.stellar } }));
        await expect(readWallet(vault.walletPath)).rejects.toThrow("invalid");
      } finally {
        await writeFile(vault.walletPath, text);
      }
    });

    it("belongs to the key the recovery phrase gives", () => {
      const phrase = ows.exportWallet("test-wallet", PASSPHRASE, vault.vaultPath);
      expect(stellarKeyFrom(phrase).publicKey()).toBe(vault.addresses.stellar);
    });
  });

  describe("stellar-secret", () => {
    const show = async (answers: string[], interactive = true, walletName = "test-wallet") => {
      const lines: string[] = [];
      const next = async () => answers.shift() ?? "";
      const terminal = { print: (line: string) => void lines.push(line), ask: next, askHidden: next };
      const code = await showStellarSecret({ interactive, terminal, walletName, vaultPath: vault.vaultPath });
      return { code, output: lines.join("\n") };
    };

    it("shows the key only after the confirmation and the passphrase", async () => {
      const { code, output } = await show(["show", PASSPHRASE]);
      expect(code).toBe(0);
      const secret = /Secret key: (S[A-Z2-7]{55})/.exec(output)?.[1] ?? "";
      expect(Keypair.fromSecret(secret).publicKey()).toBe(vault.addresses.stellar);
    });

    it("explains an unknown wallet name", async () => {
      const { code, output } = await show(["show", PASSPHRASE], true, "no-such-wallet");
      expect(code).toBe(1);
      expect(output).toContain("Check the wallet name");
    });

    it.each<[string, string[], boolean]>([
      ["no confirmation", ["yes", PASSPHRASE], true],
      ["a wrong passphrase", ["show", "not it"], true],
      ["the signer's token as passphrase", ["show", "TOKEN"], true],
      ["no terminal", ["show", PASSPHRASE], false],
    ])("shows nothing with %s", async (_name, answers, interactive) => {
      const { code, output } = await show(answers.map((answer) => (answer === "TOKEN" ? vault.token : answer)), interactive);
      expect(code).toBe(1);
      expect(output).not.toMatch(/S[A-Z2-7]{55}/);
    });
  });
});
