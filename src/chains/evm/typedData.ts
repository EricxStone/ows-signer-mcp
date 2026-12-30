import { TypedDataEncoder, verifyTypedData, type TypedDataDomain, type TypedDataField } from "ethers";
import { z } from "zod";
import type { Decoded, Decoder } from "../../policy/action.js";
import { SignatureMismatchError } from "../../signer/ows.js";

const DOMAIN_TYPE = "EIP712Domain";
/** ethers walks every path between types, which takes days for 40 types that all refer to each other. */
const MAX_TYPES = 16;

const fieldList = z.array(z.strictObject({ name: z.string().min(1), type: z.string().min(1) }));
const typedDataSchema = z.strictObject({
  types: z.record(z.string(), fieldList),
  primaryType: z.string().min(1),
  domain: z.strictObject({
    name: z.string().optional(),
    version: z.string().optional(),
    chainId: z.union([z.number().int(), z.string().regex(/^(?:\d+|0x[0-9a-fA-F]+)$/)]).optional(),
    verifyingContract: z.string().optional(),
    salt: z.string().optional(),
  }),
  message: z.record(z.string(), z.unknown()),
});

type Types = Record<string, TypedDataField[]>;

const isObject = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

/** JSON numbers beyond 2^53 lose digits when parsed, so what is shown would not be what was sent. */
function hasUnsafeNumber(value: unknown): boolean {
  if (typeof value === "number") return !Number.isSafeInteger(value);
  if (typeof value !== "object" || value === null) return false;
  return Object.values(value).some(hasUnsafeNumber);
}

/** ethers drops fields that no type declares; hiding them from the user is not acceptable. */
function matchesType(type: string, value: unknown, types: Types): boolean {
  const array = /^(.*)\[\d*\]$/.exec(type);
  if (array) return Array.isArray(value) && value.every((item) => matchesType(array[1] ?? "", item, types));
  const fields = types[type];
  if (!fields) return typeof value !== "object" && value !== undefined;
  if (!isObject(value)) return false;
  const names = fields.map((field) => field.name);
  return (
    new Set(names).size === names.length &&
    Object.keys(value).every((key) => names.includes(key)) &&
    fields.every((field) => matchesType(field.type, value[field.name], types))
  );
}

/** Unused types change nothing that is signed, but ethers rejects them. */
function usedTypes(type: string, types: Types, found: readonly string[] = []): readonly string[] {
  const name = type.replace(/(?:\[\d*\])+$/, "");
  const fields = Object.hasOwn(types, name) ? types[name] : undefined;
  if (!fields || found.includes(name)) return found;
  return fields.reduce<readonly string[]>((names, field) => usedTypes(field.type, types, names), [...found, name]);
}

/** The schema library drops "__proto__" silently, so it is refused here. */
const parseJson = (text: string): unknown =>
  JSON.parse(text, (key, value: unknown) => {
    if (key === "__proto__") throw new Error("__proto__ is not allowed");
    return value;
  });

function flatten(value: unknown, path: string): [string, string][] {
  if (Array.isArray(value)) {
    return value.length === 0 ? [[path, "(empty list)"]] : value.flatMap((item, index) => flatten(item, `${path}[${index}]`));
  }
  if (isObject(value)) return Object.entries(value).flatMap(([key, item]) => flatten(item, path ? `${path}.${key}` : key));
  return [[path, String(value)]];
}

export const decodeTypedData: Decoder = async (payload, { chain, wallet }): Promise<Decoded> => {
  const parsed = typedDataSchema.safeParse(parseJson(payload));
  if (!parsed.success || hasUnsafeNumber(parsed.data)) return { refuse: "undecodable" };
  const { types: allTypes, primaryType, domain, message } = parsed.data;
  if (domain.chainId === undefined) return { refuse: "missing_chain_id" };
  if (BigInt(domain.chainId) !== chain.evmChainId) return { refuse: "chain_mismatch" };

  const { [DOMAIN_TYPE]: givenDomainType, ...declared } = allTypes;
  const used = usedTypes(primaryType, declared);
  if (used.length > MAX_TYPES) return { refuse: "too_large_to_show" };
  const types = Object.fromEntries(Object.entries(declared).filter(([name]) => used.includes(name)));
  if (TypedDataEncoder.getPrimaryType(types) !== primaryType || !matchesType(primaryType, message, types)) {
    return { refuse: "undecodable" };
  }
  const chainId = Number(chain.evmChainId);
  const exactDomain: TypedDataDomain = { ...domain, chainId };
  const payloadWithHex = TypedDataEncoder.getPayload(exactDomain, types, message);
  // OWS only checks the chain when it is a number, and ethers writes it as hex.
  const rebuilt = { ...payloadWithHex, domain: { ...payloadWithHex.domain, chainId } };
  if (givenDomainType && JSON.stringify(givenDomainType) !== JSON.stringify(rebuilt.types[DOMAIN_TYPE])) {
    return { refuse: "not_canonical" };
  }

  return {
    action: {
      title: `Sign typed data (${primaryType})`,
      counterparties: [],
      money: null,
      askReasons: ["typed data always asks"],
      warnings: ["A typed-data signature can let someone move your tokens later without another transaction"],
      details: [...flatten(rebuilt.domain, "domain"), ...flatten(rebuilt.message, "message")],
    },
    sign: (signer) => {
      const signature = `0x${signer.signTypedData(chain, JSON.stringify(rebuilt)).signature}`;
      if (verifyTypedData(exactDomain, types, message, signature) !== wallet.addresses.evm) throw new SignatureMismatchError();
      return { signature };
    },
  };
};
