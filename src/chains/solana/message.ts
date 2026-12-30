import {
  getBase64Encoder,
  getCompiledTransactionMessageDecoder,
  getCompiledTransactionMessageEncoder,
  getTransactionDecoder,
  getTransactionEncoder,
} from "@solana/kit";
import type { LookupTable } from "../../config/rules.js";
import type { RefusalReason } from "../../requests/types.js";

export interface Account {
  address: string;
  signer: boolean;
  writable: boolean;
}
export interface Instruction {
  program: string;
  accounts: readonly Account[];
  data: Buffer;
}
export interface SolanaMessage {
  wire: Buffer;
  messageBytes: Uint8Array;
  feePayer: string;
  signerCount: number;
  instructions: readonly Instruction[];
}

/** The network accepts no larger transaction. */
const MAX_WIRE_BYTES = 1_232;

const refuse = (reason: RefusalReason) => ({ refuse: reason });
const sameBytes = (a: ArrayLike<number>, b: ArrayLike<number>): boolean => Buffer.from(a).equals(Buffer.from(b));

type Compiled = ReturnType<ReturnType<typeof getCompiledTransactionMessageDecoder>["decode"]>;
interface Lookup {
  lookupTableAddress: string;
  writableIndexes: readonly number[];
  readonlyIndexes: readonly number[];
}

function staticAccounts({ header, staticAccounts: keys }: Compiled): Account[] {
  const { numSignerAccounts, numReadonlySignerAccounts, numReadonlyNonSignerAccounts } = header;
  return keys.map((address, index) => {
    const signer = index < numSignerAccounts;
    const writable = signer
      ? index < numSignerAccounts - numReadonlySignerAccounts
      : index < keys.length - numReadonlyNonSignerAccounts;
    return { address, signer, writable };
  });
}

/** Resolves from the configured entries only. Returns undefined for anything they do not cover. */
function lookedUpAccounts(lookups: readonly Lookup[], table: LookupTable | undefined): Account[] | undefined {
  if (lookups.length === 0) return [];
  const [lookup] = lookups;
  if (!lookup || lookups.length > 1 || !table || lookup.lookupTableAddress !== table.address) return undefined;
  const resolve = (indexes: readonly number[], writable: boolean) =>
    indexes.map((index) => ({ address: table.entries[index], signer: false, writable }));
  const accounts = [...resolve(lookup.writableIndexes, true), ...resolve(lookup.readonlyIndexes, false)];
  return accounts.every((account): account is Account => account.address !== undefined) ? accounts : undefined;
}

/** Reads a full wire transaction whose signature slots are empty. */
export function readTransaction(payload: string, table: LookupTable | undefined): SolanaMessage | { refuse: RefusalReason } {
  if (!/^[A-Za-z0-9+/]+={0,2}$/.test(payload)) return refuse("undecodable");
  const wire = Buffer.from(getBase64Encoder().encode(payload));
  if (wire.length > MAX_WIRE_BYTES) return refuse("undecodable");
  if (wire.toString("base64") !== payload) return refuse("not_canonical");

  const transaction = getTransactionDecoder().decode(wire);
  if (Object.values(transaction.signatures).some((signature) => signature !== null)) return refuse("already_signed");
  if (!sameBytes(getTransactionEncoder().encode(transaction), wire)) return refuse("not_canonical");

  const message = getCompiledTransactionMessageDecoder().decode(transaction.messageBytes);
  if (message.version !== "legacy" && message.version !== 0) return refuse("unsupported_tx_type");
  if (!sameBytes(getCompiledTransactionMessageEncoder().encode(message), transaction.messageBytes)) {
    return refuse("not_canonical");
  }

  const fixed = staticAccounts(message);
  const lookups = "addressTableLookups" in message ? ((message.addressTableLookups ?? []) as readonly Lookup[]) : [];
  const lookedUp = lookedUpAccounts(lookups, table);
  if (!lookedUp) return refuse("lookup_table");
  const accounts = [...fixed, ...lookedUp];

  const instructions = message.instructions.flatMap((instruction): Instruction[] => {
    const program = fixed[instruction.programAddressIndex]?.address;
    const used = (instruction.accountIndices ?? []).flatMap((index) => accounts[index] ?? []);
    const complete = program !== undefined && used.length === (instruction.accountIndices ?? []).length;
    return complete ? [{ program, accounts: used, data: Buffer.from(instruction.data ?? []) }] : [];
  });
  const feePayer = fixed[0]?.address;
  if (instructions.length !== message.instructions.length || !feePayer) return refuse("undecodable");
  return {
    wire,
    messageBytes: new Uint8Array(transaction.messageBytes),
    feePayer,
    signerCount: message.header.numSignerAccounts,
    instructions,
  };
}
