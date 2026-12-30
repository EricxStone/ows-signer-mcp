import { createHash } from "node:crypto";
import { z } from "zod";
import { recoverXrplPublicKey } from "../../chains/xrpl/publicKey.js";
import { vaultAddresses, type WalletConfig } from "../../config/wallet.js";
import { ows } from "../../signer/sdk.js";

/** Name of the policy and of every key setup makes. */
export const SETUP_NAME = "ows-signer-mcp";
const WORDS = 12;
const ACCOUNT_INDEX = 0;
const PROBE_DIGEST = `0x${"11".repeat(32)}`;
const XRPL_CHAIN = "xrpl:mainnet";

const keySchema = z.object({
  id: z.string(),
  name: z.string(),
  token_hash: z.string(),
  policy_ids: z.array(z.string()),
});

export interface SetupKey {
  id: string;
  tokenHash: string;
  policyIds: string[];
}
export interface SetupVault {
  hasWallet(name: string): boolean;
  createWallet(name: string, passphrase: string): void;
  opensWith(name: string, passphrase: string): boolean;
  describe(name: string, passphrase: string): Omit<WalletConfig, "owsChainIds">;
  /** The token made next can sign on these chains only. */
  createPolicy(createdAt: string, expiresAt: string, owsChainIds: readonly string[]): void;
  createKey(wallet: string, passphrase: string, expiresAt: string): { id: string; token: string };
  setupKeys(): SetupKey[];
  revoke(id: string): void;
}

export const hashToken = (token: string): string => createHash("sha256").update(token).digest("hex");

export function createSetupVault(path: string): SetupVault {
  /** A harmless signature over a fixed value that is no transaction. */
  const probe = (name: string, passphrase: string): string =>
    ows.signHash(name, XRPL_CHAIN, PROBE_DIGEST, passphrase, ACCOUNT_INDEX, path).signature;
  return {
    hasWallet: (name) => ows.listWallets(path).some((wallet) => wallet.name === name),
    createWallet: (name, passphrase) => void ows.createWallet(name, passphrase, WORDS, path),
    opensWith: (name, passphrase) => {
      try {
        probe(name, passphrase);
        return true;
      } catch (error) {
        if (/decryption failed/i.test((error as Error).message)) return false;
        throw error;
      }
    },
    describe: (name, passphrase) => {
      const addresses = vaultAddresses(name, path);
      return { name, addresses, xrplPublicKey: recoverXrplPublicKey(PROBE_DIGEST, probe(name, passphrase), addresses.xrpl) };
    },
    createPolicy: (createdAt, expiresAt, owsChainIds) =>
      ows.createPolicy(
        JSON.stringify({
          id: SETUP_NAME,
          name: SETUP_NAME,
          version: 1,
          created_at: createdAt,
          rules: [
            { type: "allowed_chains", chain_ids: owsChainIds },
            { type: "expires_at", timestamp: expiresAt },
          ],
          action: "deny",
        }),
        path,
      ),
    createKey: (wallet, passphrase, expiresAt) => {
      const { id } = ows.getWallet(wallet, path);
      const key = ows.createApiKey(SETUP_NAME, [id], [SETUP_NAME], passphrase, expiresAt, path);
      return { id: key.id, token: key.token };
    },
    setupKeys: () =>
      z
        .array(keySchema)
        .parse(ows.listApiKeys(path))
        .filter((key) => key.name === SETUP_NAME)
        .map((key) => ({ id: key.id, tokenHash: key.token_hash, policyIds: key.policy_ids })),
    revoke: (id) => ows.revokeApiKey(id, path),
  };
}
