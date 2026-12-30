import {
  address,
  appendTransactionMessageInstructions,
  compileTransaction,
  compressTransactionMessageUsingAddressLookupTables,
  createTransactionMessage,
  getAddressDecoder,
  getTransactionEncoder,
  pipe,
  setTransactionMessageFeePayer,
  setTransactionMessageLifetimeUsingBlockhash,
  type Address,
  type Blockhash,
} from "@solana/kit";
import {
  ASSOCIATED_TOKEN_PROGRAM,
  COMPUTE_BUDGET_PROGRAM,
  MEMO_PROGRAM,
  SYSTEM_PROGRAM,
  TOKEN_PROGRAM,
  depositStateOf,
  tokenAccountOf,
} from "../../src/chains/solana/programs.js";
import { chainSettings } from "./rules.js";

export const USDC_MINT = chainSettings["solana:mainnet"].usdc as string;
export const LAST_TABLE_INDEX = 42;

/** A made-up address: 32 bytes of the same value. */
export const madeUp = (byte: number): Address => getAddressDecoder().decode(new Uint8Array(32).fill(byte));

export interface TestInstruction {
  programAddress: Address;
  accounts: { address: Address; role: 0 | 1 | 2 | 3 }[];
  data: Uint8Array;
}
const u32 = (value: number): Buffer => {
  const bytes = Buffer.alloc(4);
  bytes.writeUInt32LE(value);
  return bytes;
};
const u64 = (value: bigint): Buffer => {
  const bytes = Buffer.alloc(8);
  bytes.writeBigUInt64LE(value);
  return bytes;
};
const READ = 0;
const WRITE = 1;
const SIGN_WRITE = 3;
type Key = readonly [string, 0 | 1 | 2 | 3];
export const instruction = (program: string, keys: readonly Key[], ...data: Uint8Array[]): TestInstruction => ({
  programAddress: address(program),
  accounts: keys.map(([key, role]) => ({ address: address(key), role })),
  data: new Uint8Array(Buffer.concat(data)),
});

export const solTransfer = (from: string, to: string, lamports: bigint) =>
  instruction(SYSTEM_PROGRAM, [[from, SIGN_WRITE], [to, WRITE]], u32(2), u64(lamports));
export const memo = (text: string) => instruction(MEMO_PROGRAM, [], Buffer.from(text));
export const unitLimit = (units: number) => instruction(COMPUTE_BUDGET_PROGRAM, [], Buffer.from([2]), u32(units));
export const unitPrice = (price: bigint) => instruction(COMPUTE_BUDGET_PROGRAM, [], Buffer.from([3]), u64(price));

export const tokenTransfer = (source: string, mint: string, destination: string, owner: string, amount: bigint, decimals = 6) =>
  instruction(
    TOKEN_PROGRAM,
    [[source, WRITE], [mint, READ], [destination, WRITE], [owner, SIGN_WRITE]],
    Buffer.from([12]),
    u64(amount),
    Buffer.from([decimals]),
  );
export const usdcTransfer = async (from: string, to: string, amount: bigint) =>
  tokenTransfer(await tokenAccountOf(from, USDC_MINT), USDC_MINT, await tokenAccountOf(to, USDC_MINT), from, amount);
export const createAccount = async (payer: string, owner: string, data: number[] = [], mint = USDC_MINT) =>
  instruction(
    ASSOCIATED_TOKEN_PROGRAM,
    [[payer, SIGN_WRITE], [await tokenAccountOf(owner, mint), WRITE], [owner, READ], [mint, READ], [SYSTEM_PROGRAM, READ], [TOKEN_PROGRAM, READ]],
    Buffer.from(data),
  );

export interface DepositFields {
  program: string;
  user: string;
  vault: string;
  amount: bigint;
  depositor?: string;
  state?: string;
  mint?: string;
  vaultAccount?: string;
}
const DEPOSIT_ID = Buffer.alloc(32, 0xab);

export const nativeDeposit = async ({ program, user, vault, amount, ...rest }: DepositFields) =>
  instruction(
    program,
    [
      [rest.state ?? (await depositStateOf(program)), READ],
      [user, SIGN_WRITE],
      [rest.depositor ?? user, READ],
      [vault, WRITE],
      [SYSTEM_PROGRAM, READ],
    ],
    Buffer.from("0d9e0ddf5fd51c06", "hex"),
    u64(amount),
    DEPOSIT_ID,
  );
export const tokenDeposit = async ({ program, user, vault, amount, ...rest }: DepositFields) =>
  instruction(
    program,
    [
      [rest.state ?? (await depositStateOf(program)), READ],
      [user, SIGN_WRITE],
      [rest.depositor ?? user, READ],
      [vault, READ],
      [rest.mint ?? USDC_MINT, READ],
      [await tokenAccountOf(user, USDC_MINT), WRITE],
      [rest.vaultAccount ?? (await tokenAccountOf(vault, USDC_MINT)), WRITE],
      [TOKEN_PROGRAM, READ],
      [ASSOCIATED_TOKEN_PROGRAM, READ],
      [SYSTEM_PROGRAM, READ],
    ],
    Buffer.from("0b9c60da27a3b413", "hex"),
    u64(amount),
    DEPOSIT_ID,
  );

/** 43 made-up entries. Used positions, and the two repeats, match the layout of a real deposit table. */
export async function lookupEntries(program: string, vault: string): Promise<string[]> {
  const used: Record<number, string> = {
    0: program,
    1: await depositStateOf(program),
    2: vault,
    5: USDC_MINT,
    7: await tokenAccountOf(vault, USDC_MINT),
    14: SYSTEM_PROGRAM,
    15: TOKEN_PROGRAM,
    16: ASSOCIATED_TOKEN_PROGRAM,
    21: madeUp(110),
    22: madeUp(118),
  };
  return Array.from({ length: LAST_TABLE_INDEX + 1 }, (_, index) => used[index] ?? madeUp(100 + index));
}

export interface CompileOptions {
  feePayer: string;
  version?: 0 | "legacy";
  tables?: Record<string, readonly string[]>;
}
export function compile(instructions: readonly TestInstruction[], { feePayer, version = 0, tables }: CompileOptions): string {
  const message = pipe(
    createTransactionMessage({ version }),
    (draft) => setTransactionMessageFeePayer(address(feePayer), draft),
    (draft) =>
      setTransactionMessageLifetimeUsingBlockhash({ blockhash: madeUp(77) as string as Blockhash, lastValidBlockHeight: 1n }, draft),
    (draft) => appendTransactionMessageInstructions(instructions, draft),
  );
  const compressed = tables
    ? compressTransactionMessageUsingAddressLookupTables(message as never, tables as never)
    : message;
  const transaction = compileTransaction(compressed as Parameters<typeof compileTransaction>[0]);
  return Buffer.from(getTransactionEncoder().encode(transaction)).toString("base64");
}
