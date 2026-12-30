import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from "@jest/globals";
import {
  address,
  getCompiledTransactionMessageDecoder,
  getPublicKeyFromAddress,
  getTransactionDecoder,
  verifySignature,
} from "@solana/kit";
import { CHAINS } from "../src/config/chains.js";
import { SYSTEM_PROGRAM, TOKEN_PROGRAM, depositStateOf, tokenAccountOf } from "../src/chains/solana/programs.js";
import captured from "./fixtures/captured-deposits.json" with { type: "json" };
import { ows } from "./fixtures/ows.js";
import { LISTED, UNLISTED, rulesFile } from "./fixtures/rules.js";
import { startSigner, type SignerHarness } from "./fixtures/signer.js";
import {
  LAST_TABLE_INDEX,
  USDC_MINT,
  compile,
  createAccount,
  instruction,
  lookupEntries,
  madeUp,
  memo,
  nativeDeposit,
  solTransfer,
  tokenDeposit,
  tokenTransfer,
  unitLimit,
  unitPrice,
  usdcTransfer,
  type TestInstruction,
} from "./fixtures/solana.js";
import { PASSPHRASE, createTestVault, removeTestVault, type TestVault } from "./fixtures/vault.js";

const CHAIN = "solana:mainnet" as const;
const HALF_SOL = 500_000_000n;
const HALF = 500_000n;
const PROGRAM = madeUp(50) as string;
const VAULT = LISTED.solana;
const TABLE = madeUp(60) as string;

describe("Solana transactions", () => {
  let vault: TestVault;
  let signer: SignerHarness;
  let user: string;
  let entries: string[];

  const allow = (...solana: string[]) => ({ allowedAddresses: { ...rulesFile().allowedAddresses, solana } });
  const table = () => ({ solanaLookupTable: { address: TABLE, entries } });
  const plain = (...instructions: TestInstruction[]) => compile(instructions, { feePayer: user });
  const viaTable = (items: TestInstruction[], tables: Record<string, readonly string[]> = { [TABLE]: entries }) =>
    compile(items, { feePayer: user, tables });
  const lookupsIn = (payload: string) => {
    const { messageBytes } = getTransactionDecoder().decode(Buffer.from(payload, "base64"));
    const message = getCompiledTransactionMessageDecoder().decode(messageBytes) as { addressTableLookups?: unknown[] };
    return message.addressTableLookups ?? [];
  };

  beforeAll(async () => {
    vault = await createTestVault();
    user = vault.addresses.solana;
    entries = await lookupEntries(PROGRAM, VAULT);
  });
  afterAll(() => removeTestVault(vault));
  beforeEach(async () => {
    signer = await startSigner(vault);
    await signer.setRules({ ...allow(LISTED.solana, PROGRAM), ...table() });
  });
  afterEach(() => signer.close());

  const expectSigned = async (payload: string) => {
    const result = await signer.sign(CHAIN, payload);
    expect(result.status).toBe("signed");
    const signed = getTransactionDecoder().decode(Buffer.from(result.signedTransaction, "base64"));
    const original = getTransactionDecoder().decode(Buffer.from(payload, "base64"));
    expect(Buffer.from(signed.messageBytes)).toEqual(Buffer.from(original.messageBytes));
    const signature = signed.signatures[address(user)];
    if (!signature) throw new Error("no signature in the wallet's slot");
    expect(await verifySignature(await getPublicKeyFromAddress(address(user)), signature, signed.messageBytes)).toBe(true);
  };
  const expectAsk = async (payload: string, text?: string) => {
    expect(await signer.sign(CHAIN, payload)).toMatchObject({ status: "denied", reason: "denied_by_user" });
    expect(signer.approver.shown).toHaveLength(1);
    if (text) expect(signer.approver.shown[0]?.body).toContain(text);
  };
  const expectRefused = async (payload: string, reason: string) => {
    expect(await signer.sign(CHAIN, payload)).toMatchObject({ status: "refused", reason });
    expect(signer.approver.shown).toHaveLength(0);
  };

  const transfers = (to: string): Record<string, () => Promise<TestInstruction[]>> => ({
    "SOL transfer": async () => [solTransfer(user, to, HALF_SOL)],
    "SOL transfer with memo": async () => [solTransfer(user, to, HALF_SOL), memo("0xabc")],
    "USDC transfer": async () => [await usdcTransfer(user, to, HALF), memo("0xabc")],
    "USDC transfer creating the account": async () => [await createAccount(user, to), await usdcTransfer(user, to, HALF), memo("0xabc")],
    "USDC transfer with idempotent create": async () => [await createAccount(user, to, [1]), await usdcTransfer(user, to, HALF)],
    "SOL transfer with a priority fee": async () => [unitLimit(200_000), unitPrice(1_000n), solTransfer(user, to, HALF_SOL)],
  });
  const deposits = (to: string, program = PROGRAM): Record<string, () => Promise<TestInstruction[]>> => ({
    "SOL deposit": async () => [await nativeDeposit({ program, user, vault: to, amount: HALF_SOL })],
    "USDC deposit": async () => [await tokenDeposit({ program, user, vault: to, amount: HALF })],
  });
  const transferNames = Object.keys(transfers(VAULT));
  const depositNames = Object.keys(deposits(VAULT));
  const itemsFor = (name: string, to: string, program = PROGRAM) => {
    const make = { ...transfers(to), ...deposits(to, program) }[name];
    if (!make) throw new Error(`no shape ${name}`);
    return make();
  };

  describe("automatic (S1)", () => {
    it.each(transferNames)("%s", async (name) => {
      const items = await itemsFor(name, VAULT);
      await expectSigned(plain(...items));
      await expectSigned(compile(items, { feePayer: user, version: "legacy" }));
      expect(signer.approver.shown).toHaveLength(0);
    });

    it.each(depositNames)("%s through the lookup table (S21)", async (name) => {
      const payload = viaTable(await itemsFor(name, VAULT));
      expect(lookupsIn(payload)).toHaveLength(1);
      await expectSigned(payload);
      expect(signer.approver.shown).toHaveLength(0);
    });

    // Relay's own instructions from live quotes, with every address replaced by a made-up one.
    it.each(["sol", "usdc"] as const)("a captured %s deposit through the lookup table", async (name) => {
      const { programId, keys, data } = captured[name];
      const names: Record<string, string> = {
        "{program}": PROGRAM,
        "{state}": await depositStateOf(PROGRAM),
        "{user}": user,
        "{vault}": VAULT,
        "{usdc}": USDC_MINT,
        "{userAccount}": await tokenAccountOf(user, USDC_MINT),
        "{vaultAccount}": await tokenAccountOf(VAULT, USDC_MINT),
      };
      const name_ = (value: string) => names[value] ?? value;
      const roles = keys.map((key) => [name_(key.pubkey), ((key.isSigner ? 2 : 0) + (key.isWritable ? 1 : 0)) as 0 | 1 | 2 | 3] as const);
      const payload = viaTable([instruction(name_(programId), roles, Buffer.from(data, "hex"))]);
      expect(lookupsIn(payload)).toHaveLength(1);
      await expectSigned(payload);
      expect(signer.approver.shown).toHaveLength(0);
    });

    it("covers every Solana chain", () => {
      expect(CHAINS.filter((chain) => chain.family === "solana").map((chain) => chain.id)).toEqual([CHAIN]);
    });

    it.each(depositNames)("%s without a table", async (name) => {
      await expectSigned(plain(...(await itemsFor(name, VAULT))));
    });
  });

  describe("allowed addresses (S25, S33)", () => {
    it.each([...transferNames, ...depositNames])('%s asks when unlisted, and signs with "*"', async (name) => {
      const payload = plain(...(await itemsFor(name, UNLISTED.solana)));
      await expectAsk(payload);
      await signer.setRules(allow("*", PROGRAM));
      await expectSigned(payload);
    });

    it.each([...transferNames, ...depositNames])('%s to the placeholder asks even with "*"', async (name) => {
      await signer.setRules(allow("*", PROGRAM, SYSTEM_PROGRAM));
      if (!name.startsWith("SOL transfer")) return expectAsk(plain(...(await itemsFor(name, SYSTEM_PROGRAM))));
      // The library will not compile a transfer to the system address, so write its bytes in afterwards.
      const standIn = Buffer.alloc(32, 99);
      const wire = Buffer.from(plain(...(await itemsFor(name, madeUp(99)))), "base64");
      const at = wire.indexOf(standIn);
      expect(at).toBeGreaterThan(0);
      await expectAsk(Buffer.concat([wire.subarray(0, at), Buffer.alloc(32), wire.subarray(at + 32)]).toString("base64"));
    });

    it.each(depositNames)('%s through an unlisted program asks even with "*"', async (name) => {
      await signer.setRules(allow("*"));
      await expectAsk(plain(...(await itemsFor(name, VAULT))), "program");
    });
  });

  describe("traps ask (S2, S6)", () => {
    const other = madeUp(51) as string;
    const sol = () => solTransfer(user, VAULT, 1n);
    const token = (type: number, ...keys: string[]) =>
      instruction(TOKEN_PROGRAM, keys.map((key) => [key, key === user ? 3 : 1] as const), Buffer.from([type]), Buffer.alloc(8, 1));
    const ata = () => tokenAccountOf(user, USDC_MINT);

    it.each<[string, () => Promise<TestInstruction[]>]>([
      ["another mint", async () => [tokenTransfer(await tokenAccountOf(user, other), other, await tokenAccountOf(VAULT, other), user, 1n)]],
      ["wrong decimals", async () => [tokenTransfer(await ata(), USDC_MINT, await tokenAccountOf(VAULT, USDC_MINT), user, 1n, 9)]],
      ["another source account", async () => [tokenTransfer(other, USDC_MINT, await tokenAccountOf(VAULT, USDC_MINT), user, 1n)]],
      ["the recipient's wallet instead of its token account", async () => [tokenTransfer(await ata(), USDC_MINT, VAULT, user, 1n)]],
      ["a plain Transfer", async () => [token(3, await ata(), await tokenAccountOf(VAULT, USDC_MINT), user)]],
      ["Approve", async () => [sol(), token(4, await ata(), other, user)]],
      ["SetAuthority", async () => [sol(), token(6, await ata(), user)]],
      ["CloseAccount", async () => [sol(), token(9, await ata(), other, user)]],
      ["a second transfer", async () => [sol(), sol()]],
      ["a second memo", async () => [sol(), memo("a"), memo("b")]],
      ["a durable nonce", async () => [instruction(SYSTEM_PROGRAM, [[other, 1], [user, 3]], Buffer.from([4, 0, 0, 0])), sol()]],
      ["System Assign", async () => [sol(), instruction(SYSTEM_PROGRAM, [[user, 3]], Buffer.from([1, 0, 0, 0]), Buffer.alloc(32, 9))]],
      ["an unrelated account creation", async () => [sol(), await createAccount(user, other)]],
      ["account creation for another owner", async () => [await createAccount(user, other), await usdcTransfer(user, VAULT, 1n)]],
      ["a repeated price", async () => [unitPrice(1n), unitPrice(2n), sol()]],
      ["an unknown program", async () => [sol(), instruction(other, [[user, 3]], Buffer.from([1]))]],
      ["an unknown call to a listed program", async () => [instruction(PROGRAM, [[user, 3]], Buffer.alloc(48, 1))]],
      ["only a memo", async () => [memo("hello")]],
      ["another signer", async () => [sol(), instruction(other, [[other, 2]], Buffer.from([1]))]],
      ["a deposit for another depositor", async () => [await nativeDeposit({ program: PROGRAM, user, vault: VAULT, amount: 1n, depositor: other })]],
      ["a deposit with another state account", async () => [await nativeDeposit({ program: PROGRAM, user, vault: VAULT, amount: 1n, state: other })]],
      ["a deposit into another token account", async () => [await tokenDeposit({ program: PROGRAM, user, vault: VAULT, amount: 1n, vaultAccount: other })]],
      ["a deposit of another mint", async () => [await tokenDeposit({ program: PROGRAM, user, vault: VAULT, amount: 1n, mint: other })]],
      ["an amount at the limit", async () => [solTransfer(user, VAULT, 1_000_000_000n)]],
    ])("%s", async (_name, items) => {
      await expectAsk(plain(...(await items())));
    });

    it("another signer on an otherwise plain transfer", async () => {
      const [from, to] = solTransfer(user, VAULT, 1n).accounts;
      const both = { ...solTransfer(user, VAULT, 1n), accounts: [from, { ...to, role: 3 }] } as TestInstruction;
      await expectAsk(plain(both), "needs other signatures");
    });

    it("names a durable nonce", async () => {
      const advance = instruction(SYSTEM_PROGRAM, [[other, 1], [user, 3]], Buffer.from([4, 0, 0, 0]));
      await expectAsk(plain(advance, sol()), "durable nonce");
      expect(signer.approver.shown[0]?.body).toContain("WARNING");
    });

    it("pairs every transfer with its own recipient, in order", async () => {
      await expectAsk(plain(solTransfer(user, UNLISTED.solana, 5_000_000_000n), await usdcTransfer(user, VAULT, 100_000n)));
      const body = signer.approver.shown[0]?.body ?? "";
      expect(body).toContain(`Transfer 1: 5 SOL to ${UNLISTED.solana}\nTransfer 2: 0.1 USDC to ${VAULT}\nTotal amount: `);
      expect(body).not.toMatch(/^Recipient:/m);
      expect(body).toContain(`recipient ${UNLISTED.solana} is not on your allowed list`);
      expect((await signer.log())[0]?.recipient).toBe(`${UNLISTED.solana}+${VAULT}`);
    });

    it("shows undecoded instructions in full", async () => {
      await expectAsk(plain(sol(), instruction(other, [[user, 3]], Buffer.from([0xde, 0xad]))), "UNDECODED");
      const body = signer.approver.shown[0]?.body ?? "";
      for (const part of [other, user, "dead", "Amount: UNKNOWN"]) expect(body).toContain(part);
    });
  });

  describe("fee (S11)", () => {
    // 1 SOL is 1 USD here, so a fee over 1 SOL asks.
    it("counts the priority fee, with the maximum units when no limit is set", async () => {
      await expectSigned(plain(unitPrice(700_000_000n), solTransfer(user, VAULT, 1n)));
      await expectAsk(plain(unitPrice(720_000_000n), solTransfer(user, VAULT, 1n)), "fee");
    });

    it("counts token account rent", async () => {
      signer.prices.value = { usdE9: 500_000_000_000n, asOf: signer.clock.now() + 60_000 };
      const transfer = await usdcTransfer(user, VAULT, 1n);
      await expectSigned(plain(transfer));
      await expectAsk(plain(await createAccount(user, VAULT), transfer), "fee");
    });
  });

  describe("lookup tables (S21)", () => {
    const deposit = (to: string = VAULT) => tokenDeposit({ program: PROGRAM, user, vault: to, amount: HALF });

    it("refuses any lookup when none is configured", async () => {
      await signer.setRules(allow(LISTED.solana, PROGRAM));
      await expectRefused(viaTable([await deposit()]), "lookup_table");
    });

    it("refuses another table with the same contents", async () => {
      await expectRefused(viaTable([await deposit()], { [madeUp(61)]: entries }), "lookup_table");
    });

    it("refuses two tables", async () => {
      const payload = viaTable([await deposit()], { [TABLE]: entries.slice(0, 6), [madeUp(61)]: entries.slice(6) });
      expect(lookupsIn(payload)).toHaveLength(2);
      await expectRefused(payload, "lookup_table");
    });

    it("refuses an index past the end", async () => {
      const longer = [...entries, UNLISTED.solana];
      expect(longer).toHaveLength(LAST_TABLE_INDEX + 2);
      await expectRefused(viaTable([solTransfer(user, UNLISTED.solana, 1n)], { [TABLE]: longer }), "lookup_table");
    });

    it.each<[string, () => Promise<TestInstruction>]>([
      ["vault", () => deposit(madeUp(103))],
      ["mint", () => tokenDeposit({ program: PROGRAM, user, vault: VAULT, amount: 1n, mint: madeUp(103) })],
      ["recipient", async () => solTransfer(user, madeUp(103), 1n)],
    ])("asks for a wrong %s reached through the table", async (_name, item) => {
      const payload = viaTable([await item()]);
      expect(lookupsIn(payload)).toHaveLength(1);
      await expectAsk(payload, madeUp(103));
    });
  });

  describe("refusals (S3)", () => {
    const good = () => plain(solTransfer(user, VAULT, 1n));
    const bytes = () => Buffer.from(good(), "base64");
    const withSignature = () => Buffer.concat([Buffer.from([1]), Buffer.alloc(64, 1), bytes().subarray(65)]);
    it.each<[string, () => string, string]>([
      ["text", () => "not base64!", "undecodable"],
      ["junk", () => Buffer.alloc(90, 7).toString("base64"), "undecodable"],
      ["a bare message", () => bytes().subarray(65).toString("base64"), "undecodable"],
      ["trailing bytes", () => Buffer.concat([bytes(), Buffer.from([0])]).toString("base64"), "not_canonical"],
      ["more bytes than Solana accepts", () => plain(solTransfer(user, VAULT, 1n), memo("a".repeat(1_100))), "undecodable"],
      ["a signed transaction", () => withSignature().toString("base64"), "already_signed"],
      ["another fee payer", () => compile([solTransfer(user, VAULT, 1n)], { feePayer: madeUp(52) }), "wrong_account"],
    ])("%s", async (_name, payload, reason) => {
      await expectRefused(payload(), reason);
    });
  });

  it("rejects a signature from another account (S18)", async () => {
    await signer.close();
    signer = await startSigner(vault, {
      wrap: (real) => ({
        ...real,
        signTransaction: (chain, hex) => ows.signTransaction("test-wallet", chain.owsId, hex, PASSPHRASE, 1, vault.vaultPath),
      }),
    });
    expect(await signer.sign(CHAIN, plain(solTransfer(user, VAULT, 1n)))).toMatchObject({ status: "failed", reason: "signature_mismatch" });
  });
});
