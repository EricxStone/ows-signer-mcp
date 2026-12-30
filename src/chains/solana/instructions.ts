import { USDC_DECIMALS } from "../../config/chains.js";
import type { Counterparty, Spend } from "../../policy/action.js";
import type { Instruction } from "./message.js";
import {
  ASSOCIATED_TOKEN_PROGRAM,
  COMPUTE_BUDGET_PROGRAM,
  MEMO_PROGRAM,
  SYSTEM_PROGRAM,
  TOKEN_PROGRAM,
  depositStateOf,
  tokenAccountOf,
} from "./programs.js";

const DEPOSIT_NATIVE = "0d9e0ddf5fd51c06";
const DEPOSIT_TOKEN = "0b9c60da27a3b413";
const DEPOSIT_DATA_LENGTH = 48;
const TOKEN_INSTRUCTIONS: Record<number, string> = {
  3: "plain token Transfer",
  4: "token Approve",
  6: "token SetAuthority",
  9: "token CloseAccount",
  13: "token ApproveChecked",
};

export interface InstructionContext {
  wallet: string;
  usdc: string;
}
export type Effect =
  | { kind: "limit"; units: bigint }
  | { kind: "price"; microLamports: bigint }
  | { kind: "memo"; text: string }
  | { kind: "create_account"; owner: string; account: string; mint: string }
  | { kind: "transfer"; title: string; counterparties: Counterparty[]; spend: Spend; usdcTo?: string; details: [string, string][] }
  | { kind: "unknown"; reason: string; instruction: Instruction };

const unknown = (instruction: Instruction, reason: string): Effect => ({ kind: "unknown", reason, instruction });
const addresses = ({ accounts }: Instruction): string[] => accounts.map((account) => account.address);
const sameList = (actual: readonly string[], expected: readonly string[]): boolean =>
  actual.length === expected.length && expected.every((value, index) => actual[index] === value);

function readComputeBudget(instruction: Instruction): Effect {
  const { data } = instruction;
  if (data[0] === 2 && data.length === 5) return { kind: "limit", units: BigInt(data.readUInt32LE(1)) };
  if (data[0] === 3 && data.length === 9) return { kind: "price", microLamports: data.readBigUInt64LE(1) };
  return unknown(instruction, "it has an unrecognised compute-budget instruction");
}

function readSystem(instruction: Instruction, { wallet }: InstructionContext): Effect {
  const { data } = instruction;
  const type = data.length >= 4 ? data.readUInt32LE(0) : undefined;
  if (type === 4) return unknown(instruction, "it uses a durable nonce, so the signature would not expire");
  const [from, to, ...rest] = addresses(instruction);
  if (type !== 2 || data.length !== 12 || from !== wallet || !to || rest.length > 0) {
    return unknown(instruction, "it has an unrecognised System Program instruction");
  }
  return {
    kind: "transfer",
    title: "Transfer SOL",
    counterparties: [{ role: "recipient", address: to }],
    spend: { asset: "native", baseUnits: data.readBigUInt64LE(4) },
    details: [],
  };
}

async function readToken(instruction: Instruction, { wallet, usdc }: InstructionContext): Promise<Effect> {
  const { data } = instruction;
  if (data[0] !== 12 || data.length !== 10) {
    const name = TOKEN_INSTRUCTIONS[data[0] ?? -1] ?? "unrecognised token";
    return unknown(instruction, `it has a ${name} instruction`);
  }
  const [source, mint, destination, authority, ...rest] = addresses(instruction);
  if (!destination || mint !== usdc) return unknown(instruction, "it moves a token other than USDC");
  if (authority !== wallet || rest.length > 0 || data[9] !== USDC_DECIMALS || source !== (await tokenAccountOf(wallet, usdc))) {
    return unknown(instruction, "its token transfer is not a plain transfer from this wallet");
  }
  return {
    kind: "transfer",
    title: "Transfer USDC",
    counterparties: [],
    spend: { asset: "usdc", baseUnits: data.readBigUInt64LE(1) },
    usdcTo: destination,
    details: [["Recipient token account", destination]],
  };
}

function readAccountCreation(instruction: Instruction, { wallet }: InstructionContext): Effect {
  const { data } = instruction;
  const [payer, account, owner, mint, ...programs] = addresses(instruction);
  const isCreate = data.length === 0 || (data.length === 1 && (data[0] === 0 || data[0] === 1));
  if (!isCreate || payer !== wallet || !account || !owner || !mint || !sameList(programs, [SYSTEM_PROGRAM, TOKEN_PROGRAM])) {
    return unknown(instruction, "it has an unrecognised token-account instruction");
  }
  return { kind: "create_account", owner, account, mint };
}

async function readDeposit(instruction: Instruction, { wallet, usdc }: InstructionContext): Promise<Effect | undefined> {
  const { program, accounts, data } = instruction;
  const discriminator = data.subarray(0, 8).toString("hex");
  const isToken = discriminator === DEPOSIT_TOKEN;
  if ((!isToken && discriminator !== DEPOSIT_NATIVE) || data.length !== DEPOSIT_DATA_LENGTH) return undefined;
  const vault = accounts[3]?.address;
  if (!vault) return undefined;
  const base = [await depositStateOf(program), wallet, wallet, vault];
  const expected = isToken
    ? [
        ...base,
        usdc,
        await tokenAccountOf(wallet, usdc),
        await tokenAccountOf(vault, usdc),
        TOKEN_PROGRAM,
        ASSOCIATED_TOKEN_PROGRAM,
        SYSTEM_PROGRAM,
      ]
    : [...base, SYSTEM_PROGRAM];
  if (!sameList(addresses(instruction), expected)) return undefined;
  return {
    kind: "transfer",
    title: isToken ? "Deposit USDC through a program" : "Deposit SOL through a program",
    counterparties: [
      { role: "vault", address: vault },
      { role: "program", address: program },
    ],
    spend: { asset: isToken ? "usdc" : "native", baseUnits: data.readBigUInt64LE(8) },
    details: [["Deposit id", `0x${data.subarray(16).toString("hex")}`]],
  };
}

export async function readInstruction(instruction: Instruction, context: InstructionContext): Promise<Effect> {
  switch (instruction.program) {
    case COMPUTE_BUDGET_PROGRAM:
      return readComputeBudget(instruction);
    case SYSTEM_PROGRAM:
      return readSystem(instruction, context);
    case TOKEN_PROGRAM:
      return readToken(instruction, context);
    case ASSOCIATED_TOKEN_PROGRAM:
      return readAccountCreation(instruction, context);
    case MEMO_PROGRAM:
      return addresses(instruction).every((account) => account === context.wallet)
        ? { kind: "memo", text: instruction.data.toString("utf8") }
        : unknown(instruction, "its memo names another account");
    default:
      return (await readDeposit(instruction, context)) ?? unknown(instruction, "it calls an unrecognised program instruction");
  }
}
