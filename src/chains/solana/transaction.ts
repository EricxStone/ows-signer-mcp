import { address, getPublicKeyFromAddress, signatureBytes, verifySignature } from "@solana/kit";
import { PLACEHOLDERS } from "../../config/addresses.js";
import type { Counterparty, DecodeContext, DecodedAction, Decoded, Decoder } from "../../policy/action.js";
import { spendParts } from "../../policy/money.js";
import type { SignedOutput } from "../../requests/types.js";
import { SignatureMismatchError, type RawSignature } from "../../signer/ows.js";
import { readInstruction, type Effect } from "./instructions.js";
import { readTransaction, type SolanaMessage } from "./message.js";
import { tokenAccountOf } from "./programs.js";

const LAMPORTS_PER_SIGNATURE = 5_000n;
const TOKEN_ACCOUNT_RENT = 2_039_280n;
const MAX_COMPUTE_UNITS = 1_400_000n;
const MICRO_LAMPORTS = 1_000_000n;
const FIRST_SLOT_OFFSET = 1; // after the one-byte signature count
const SIGNATURE_LENGTH = 64;

type Of<K extends Effect["kind"]> = Extract<Effect, { kind: K }>;
const pick = <K extends Effect["kind"]>(effects: readonly Effect[], kind: K): Of<K>[] =>
  effects.filter((effect): effect is Of<K> => effect.kind === kind);
const when = (condition: boolean, reason: string): string[] => (condition ? [reason] : []);

function highestFee(effects: readonly Effect[], signerCount: number): bigint {
  const units = pick(effects, "limit").reduce((max, { units: value }) => (value > max ? value : max), 0n);
  const price = pick(effects, "price").reduce((max, { microLamports }) => (microLamports > max ? microLamports : max), 0n);
  const priority = (price * (units || MAX_COMPUTE_UNITS) + MICRO_LAMPORTS - 1n) / MICRO_LAMPORTS;
  const rent = BigInt(pick(effects, "create_account").length) * TOKEN_ACCOUNT_RENT;
  return BigInt(signerCount) * LAMPORTS_PER_SIGNATURE + priority + rent;
}

/** A transfer names a token account, not its owner, so known owners are matched by derivation. */
async function ownerOf(tokenAccount: string, owners: readonly string[], mint: string): Promise<Counterparty> {
  for (const owner of owners) {
    if ((await tokenAccountOf(owner, mint)) === tokenAccount) return { role: "recipient", address: owner };
  }
  return { role: "recipient", address: tokenAccount };
}

async function describe(message: SolanaMessage, effects: readonly Effect[], { chain, rules }: DecodeContext, usdc: string): Promise<DecodedAction> {
  const transfers = pick(effects, "transfer");
  const creations = pick(effects, "create_account");
  const memos = pick(effects, "memo");
  const unknowns = pick(effects, "unknown");
  const owners = [...new Set([PLACEHOLDERS.solana, ...rules.allowed.solana.listed, ...creations.map(({ owner }) => owner)])];
  const parties = await Promise.all(
    transfers.map(async ({ usdcTo, counterparties }) => (usdcTo ? [await ownerOf(usdcTo, owners, usdc)] : counterparties)),
  );
  const steps = transfers.map(({ spend }, index): [string, string] => {
    const [part] = spendParts({ spend: [spend], fee: 0n }, chain);
    const to = (parties[index] ?? []).map(({ role, address: to }) => (role === "recipient" ? to : `${role} ${to}`)).join(", ");
    return [`Transfer ${index + 1}`, `${part?.amount} ${part?.asset} to ${to}`];
  });

  // A listed wallet used directly as the token account must not count as that wallet's account.
  const isWalletAsTokenAccount = transfers.some(({ usdcTo }) => usdcTo !== undefined && rules.allowed.solana.listed.has(usdcTo));

  const [transfer] = transfers;
  const [creation] = creations;
  const creationMatches =
    creation === undefined ||
    (transfer?.usdcTo !== undefined &&
      creation.mint === usdc &&
      creation.account === transfer.usdcTo &&
      creation.account === (await tokenAccountOf(creation.owner, usdc)));

  return {
    title: transfers.map(({ title }) => title).join(" + ") || "Solana transaction",
    counterparties: parties.flat(),
    ...(transfers.length > 1 ? { steps } : {}),
    amountUnknown: unknowns.length > 0,
    money: { spend: transfers.map(({ spend }) => spend), fee: highestFee(effects, message.signerCount) },
    askReasons: [
      ...unknowns.map(({ reason }) => reason),
      ...when(transfers.length === 0 && unknowns.length === 0, "it has no recognised transfer"),
      ...when(transfers.length > 1, "it has more than one transfer"),
      ...when(isWalletAsTokenAccount, "it sends USDC to a listed address itself, not to that address's token account"),
      ...when(memos.length > 1, "it has more than one memo"),
      ...when(creations.length > 1 || !creationMatches, "it creates a token account that is not the recipient's"),
      ...when(pick(effects, "limit").length > 1 || pick(effects, "price").length > 1, "it repeats a compute-budget instruction"),
      ...when(message.signerCount !== 1, "it needs other signatures as well"),
    ],
    warnings: when(
      unknowns.length > 0,
      "UNDECODED instructions below get your signature and can move everything in this wallet, beyond the amount shown",
    ),
    details: [
      ...transfers.flatMap(({ details }) => details),
      ...creations.map(({ owner, mint }): [string, string] => [`Creates ${mint === usdc ? "USDC" : `token ${mint}`} account for`, owner]),
      ...memos.map(({ text }): [string, string] => ["Memo", text]),
      ...unknowns.flatMap(({ instruction }): [string, string][] => [
        ["Program", instruction.program],
        ["Accounts", instruction.accounts.map((account) => account.address).join(", ") || "none"],
        ["Data", instruction.data.toString("hex") || "none"],
      ]),
    ],
  };
}

async function attachSignature({ wire, messageBytes }: SolanaMessage, raw: RawSignature, wallet: string): Promise<SignedOutput> {
  if (!/^[0-9a-f]{128}$/i.test(raw.signature)) throw new SignatureMismatchError();
  const signature = Buffer.from(raw.signature, "hex");
  const key = await getPublicKeyFromAddress(address(wallet));
  if (!(await verifySignature(key, signatureBytes(new Uint8Array(signature)), messageBytes))) throw new SignatureMismatchError();
  const signed = Buffer.concat([
    wire.subarray(0, FIRST_SLOT_OFFSET),
    signature,
    wire.subarray(FIRST_SLOT_OFFSET + SIGNATURE_LENGTH),
  ]);
  return { signedTransaction: signed.toString("base64") };
}

export const decodeSolanaTransaction: Decoder = async (payload, context): Promise<Decoded> => {
  const { chain, rules, wallet } = context;
  const message = readTransaction(payload, rules.lookupTable);
  if ("refuse" in message) return message;
  const owner = wallet.addresses.solana;
  if (message.feePayer !== owner) return { refuse: "wrong_account" };
  const usdc = rules.usdc.tokens[chain.id];
  if (!usdc) return { refuse: "undecodable" };

  const effects = await Promise.all(message.instructions.map((item) => readInstruction(item, { wallet: owner, usdc })));
  return {
    action: await describe(message, effects, context, usdc),
    sign: (signer) => attachSignature(message, signer.signTransaction(chain, message.wire.toString("hex")), owner),
  };
};
