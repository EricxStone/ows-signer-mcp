import { readFile } from "node:fs/promises";
import { z } from "zod";
import { isPlaceholder, isValidAddress, normalizeAddress } from "./addresses.js";
import { CHAINS, type ChainId, type Family } from "./chains.js";

const RULES_VERSION = 1;
const MAX_TABLE_ENTRIES = 256;
export const ANY_ADDRESS = "*";

export const LIMIT_KEYS = ["amountUsd", "feeUsd", "hourUsd", "totalUsd"] as const;
export type LimitKey = (typeof LIMIT_KEYS)[number];
export const LIMIT_RULE = "must be an amount in USD above 0 and below 1000000000, with at most 6 decimals";

export interface AllowedAddresses {
  listed: ReadonlySet<string>;
  any: boolean;
}
export interface XrplToken {
  currency: string;
  issuer: string;
}
export interface LookupTable {
  address: string;
  /** By index. Values may repeat, so never key this by address. */
  entries: readonly string[];
}
export interface Rules {
  limits: { amount: bigint; fee: bigint; hour: bigint; total: bigint };
  usdc: { tokens: Readonly<Record<string, string>>; xrpl: XrplToken };
  allowed: Readonly<Record<Family, AllowedAddresses>>;
  lookupTable?: LookupTable;
}

export class RulesError extends Error {
  constructor(detail: string) {
    super(`Rules file ${detail}`);
    this.name = "RulesError";
  }
}

/** In millionths of a dollar. */
export function parseUsd(value: string): bigint | undefined {
  const match = /^(\d{1,9})(?:\.(\d{1,6}))?$/.exec(value);
  if (!match) return undefined;
  return BigInt(match[1] ?? "0") * 1_000_000n + BigInt((match[2] ?? "").padEnd(6, "0"));
}

/** There is no built-in maximum: how much is signed without asking is the user's choice. */
const limit = z.string().transform((value, ctx) => {
  const parsed = parseUsd(value);
  if (parsed !== undefined && parsed > 0n) return parsed;
  ctx.addIssue({ code: "custom", message: LIMIT_RULE });
  return z.NEVER;
});

const realAddress = (family: Family) =>
  z.string().refine((value) => isValidAddress(family, value) && !isPlaceholder(family, value), "must be a real address");

const allowedList = (family: Family) =>
  z
    .array(z.string().refine((value) => value === ANY_ADDRESS || isValidAddress(family, value), "invalid address"))
    .transform((values) => ({
      any: values.includes(ANY_ADDRESS),
      listed: new Set(
        values
          .filter((value) => value !== ANY_ADDRESS && !isPlaceholder(family, value))
          .map((value) => normalizeAddress(family, value)),
      ),
    }));

const xrplToken = z.strictObject({
  currency: z.string().regex(/^[0-9A-F]{40}$/),
  issuer: realAddress("xrpl"),
});

const chainShape = Object.fromEntries(
  CHAINS.map((chain) => [
    chain.id,
    z.strictObject({ usdc: chain.family === "xrpl" ? xrplToken : realAddress(chain.family) }),
  ]),
) as unknown as Record<ChainId, z.ZodType<{ usdc: string | XrplToken }>>;

export const rulesSchema = z.strictObject({
  version: z.literal(RULES_VERSION),
  chains: z.strictObject(chainShape),
  limits: z.strictObject({
    amountUsd: limit,
    feeUsd: limit,
    hourUsd: limit,
    totalUsd: limit,
  }),
  allowedAddresses: z.strictObject({
    evm: allowedList("evm"),
    solana: allowedList("solana"),
    xrpl: allowedList("xrpl"),
  }),
  solanaLookupTable: z
    .strictObject({
      address: realAddress("solana"),
      entries: z
        .array(z.string().refine((value) => isValidAddress("solana", value), "invalid address"))
        .min(1)
        .max(MAX_TABLE_ENTRIES),
    })
    .optional(),
});

const toRules = (file: z.output<typeof rulesSchema>): Rules => {
  const tokens = Object.fromEntries(
    Object.entries(file.chains).flatMap(([id, { usdc }]) => (typeof usdc === "string" ? [[id, usdc]] : [])),
  );
  return {
    limits: {
      amount: file.limits.amountUsd,
      fee: file.limits.feeUsd,
      hour: file.limits.hourUsd,
      total: file.limits.totalUsd,
    },
    usdc: { tokens, xrpl: file.chains["xrpl:mainnet"].usdc as XrplToken },
    allowed: file.allowedAddresses,
    ...(file.solanaLookupTable ? { lookupTable: file.solanaLookupTable } : {}),
  };
};

export function parseRules(text: string): Rules {
  let json: unknown;
  try {
    json = JSON.parse(text);
  } catch {
    throw new RulesError("is not valid JSON");
  }
  const parsed = rulesSchema.safeParse(json);
  if (parsed.success) return toRules(parsed.data);
  const problems = parsed.error.issues.map((issue) => `${issue.path.join(".") || "(top level)"}: ${issue.message}`);
  throw new RulesError(`is invalid. ${problems.slice(0, 5).join("; ")}`);
}

export async function readRules(path: string): Promise<Rules> {
  let text: string;
  try {
    text = await readFile(path, "utf8");
  } catch (error) {
    throw new RulesError(`cannot be read (${(error as NodeJS.ErrnoException).code ?? "unknown error"})`);
  }
  return parseRules(text);
}
