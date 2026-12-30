import { readFile } from "node:fs/promises";
import { getAddress } from "ethers";
import { deriveAddress } from "xrpl";
import { z } from "zod";
import { isValidAddress, normalizeAddress } from "./addresses.js";
import { CHAINS, FAMILIES, type Family } from "./chains.js";
import { ows } from "../signer/sdk.js";

export interface WalletConfig {
  name: string;
  addresses: Readonly<Record<Family, string>>;
  /** Compressed secp256k1 key, upper-case hex. */
  xrplPublicKey: string;
}

export class WalletError extends Error {
  constructor(detail: string) {
    super(`Wallet file ${detail}`);
    this.name = "WalletError";
  }
}

const addressOf = (family: Family) => z.string().refine((value) => isValidAddress(family, value), "invalid address");

const walletSchema = z
  .strictObject({
    version: z.literal(1),
    name: z.string().min(1),
    addresses: z.strictObject({ evm: addressOf("evm"), solana: addressOf("solana"), xrpl: addressOf("xrpl") }),
    xrplPublicKey: z.string().regex(/^0[23][0-9A-F]{64}$/),
  })
  .refine((file) => deriveAddress(file.xrplPublicKey) === file.addresses.xrpl, "XRPL key and address differ");

export async function readWallet(path: string): Promise<WalletConfig> {
  let json: unknown;
  try {
    json = JSON.parse(await readFile(path, "utf8"));
  } catch {
    throw new WalletError("is missing or is not valid JSON; run setup");
  }
  const parsed = walletSchema.safeParse(json);
  if (!parsed.success) throw new WalletError("is invalid; run setup");
  const { name, addresses, xrplPublicKey } = parsed.data;
  // Signatures are compared with the checksummed form.
  return { name, addresses: { ...addresses, evm: getAddress(addresses.evm) }, xrplPublicKey };
}

/** The wallet's own addresses as the vault reports them. */
export function vaultAddresses(name: string, vaultPath: string): Record<Family, string> {
  const { accounts } = ows.getWallet(name, vaultPath);
  const find = (family: Family): string => {
    const owsIds = CHAINS.filter((chain) => chain.family === family).map((chain) => chain.owsId);
    const account = accounts.find((candidate) => owsIds.includes(candidate.chainId));
    if (!account) throw new WalletError(`names a wallet without a ${family} account`);
    return account.address;
  };
  return { evm: find("evm"), solana: find("solana"), xrpl: find("xrpl") };
}

export function assertWalletMatchesVault(wallet: WalletConfig, vaultPath: string): void {
  let actual: Record<Family, string>;
  try {
    actual = vaultAddresses(wallet.name, vaultPath);
  } catch (error) {
    if (error instanceof WalletError) throw error;
    throw new WalletError("names a wallet that is not in the vault");
  }
  const different = FAMILIES.filter(
    (family) => normalizeAddress(family, actual[family]) !== normalizeAddress(family, wallet.addresses[family]),
  );
  if (different.length > 0) throw new WalletError(`does not match the vault (${different.join(", ")})`);
}
