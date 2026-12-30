import type { z } from "zod";
import { isPlaceholder, normalizeAddress } from "../../config/addresses.js";
import { FAMILIES, type Family } from "../../config/chains.js";
import { ANY_ADDRESS, LIMIT_KEYS, type AddedChain, type LimitKey, type StellarToken, type XrplToken, type rulesSchema } from "../../config/rules.js";

/** The file as written, before the limits and lists are converted. */
export type RulesFile = z.input<typeof rulesSchema>;
export type AddedChains = Readonly<Record<string, AddedChain>>;
export interface StellarSettings {
  usdc: StellarToken;
}
export interface RulesChanges {
  chains: AddedChains;
  /** Set when Stellar is switched on. */
  stellar?: StellarSettings | undefined;
  added: Readonly<Record<Family, readonly string[]>>;
  limits: Readonly<Partial<Record<LimitKey, string>>>;
}

export const FAMILY_NAMES: Record<Family, string> = { evm: "EVM", solana: "Solana", xrpl: "XRPL", stellar: "Stellar" };
export const LIMIT_NAMES: Record<LimitKey, string> = {
  amountUsd: "Amount per transaction (must be under)",
  feeUsd: "Network fee per transaction (at most)",
  hourUsd: "Automatic signatures per hour (at most)",
  totalUsd: "Automatic signatures until you reset (at most)",
};

export const includesAddress = (family: Family, list: readonly string[], value: string): boolean =>
  list.some((entry) => normalizeAddress(family, entry) === normalizeAddress(family, value));

/** A file made before Stellar was supported has no list for it. */
export const listOf = (file: RulesFile, family: Family): readonly string[] => file.allowedAddresses[family] ?? [];
export const usesStellar = (file: RulesFile): boolean => file.chains["stellar:mainnet"] !== undefined;

export const familiesAllowingAll = (file: RulesFile): Family[] =>
  FAMILIES.filter((family) => listOf(file, family).includes(ANY_ADDRESS));

export const withoutPlaceholders = (file: RulesFile): RulesFile => {
  const keep = (family: Family) => listOf(file, family).filter((value) => !isPlaceholder(family, value));
  return { ...file, allowedAddresses: { evm: keep("evm"), solana: keep("solana"), xrpl: keep("xrpl"), stellar: keep("stellar") } };
};

export const applyChanges = (file: RulesFile, { chains, stellar, added, limits }: RulesChanges): RulesFile => {
  const join = (family: Family) => [...listOf(file, family), ...added[family]];
  const hasStellar = usesStellar(file) || stellar !== undefined;
  return {
    ...file,
    chains: { ...file.chains, ...(stellar ? { "stellar:mainnet": stellar } : {}), ...chains } as RulesFile["chains"],
    limits: { ...file.limits, ...limits },
    allowedAddresses: {
      evm: join("evm"),
      solana: join("solana"),
      xrpl: join("xrpl"),
      ...(hasStellar || file.allowedAddresses.stellar ? { stellar: join("stellar") } : {}),
    },
  };
};

const describeChain = (id: string, { name, native, priceId, usdc, usdcDecimals }: AddedChain): string =>
  `${name} (${id}): coin ${native}, price "${priceId}", USDC ${usdc} with ${usdcDecimals} decimals`;

export const describeChanges = (file: RulesFile, { chains, stellar, added, limits }: RulesChanges): string[] => [
  ...(stellar ? [`  + Stellar: USDC issued by ${stellar.usdc.issuer}`] : []),
  ...Object.entries(chains).map(([id, chain]) => `  + EVM chain ${describeChain(id, chain)}`),
  ...FAMILIES.flatMap((family) => added[family].map((value) => `  + ${FAMILY_NAMES[family]} address ${value}`)),
  ...LIMIT_KEYS.flatMap((key) =>
    limits[key] === undefined ? [] : [`  ${LIMIT_NAMES[key]}: ${file.limits[key]} -> ${limits[key]} USD`],
  ),
];

function describeList(family: Family, values: readonly string[]): string[] {
  const used = values.filter((value) => !isPlaceholder(family, value));
  const lines = values.map((value) => {
    if (value === ANY_ADDRESS) return `    "${ANY_ADDRESS}"  <- EVERY ${FAMILY_NAMES[family]} address is allowed`;
    return `    ${value}${isPlaceholder(family, value) ? "  (placeholder, ignored)" : ""}`;
  });
  return [`  ${FAMILY_NAMES[family]}:`, ...lines, ...(used.length === 0 ? ["    EMPTY: every request will ask you"] : [])];
}

export const describeRules = (file: RulesFile): string[] => [
  "Limits in USD for signing without asking:",
  ...LIMIT_KEYS.map((key) => `  ${LIMIT_NAMES[key]}: ${file.limits[key]}`),
  "Chains and their USDC:",
  ...(Object.entries(file.chains) as [string, { usdc: string | XrplToken | StellarToken } | AddedChain][]).map(([id, chain]) => {
    if ("name" in chain) return `  ${describeChain(id, chain)}`;
    const { usdc } = chain;
    if (typeof usdc === "string") return `  ${id}: ${usdc}`;
    return `  ${id}: ${"code" in usdc ? usdc.code : usdc.currency}, issuer ${usdc.issuer}`;
  }),
  "Allowed addresses:",
  ...FAMILIES.filter((family) => family !== "stellar" || usesStellar(file)).flatMap((family) => describeList(family, listOf(file, family))),
  ...(file.solanaLookupTable
    ? [
        `Solana lookup table ${file.solanaLookupTable.address}:`,
        ...file.solanaLookupTable.entries.map((entry, index) => `  ${index} ${entry}`),
      ]
    : ["Solana lookup table: none, so a transaction that uses one is refused"]),
];
