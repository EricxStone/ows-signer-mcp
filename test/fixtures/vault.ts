import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { recoverXrplPublicKey } from "../../src/chains/xrpl/publicKey.js";
import { stellarAddressOf } from "../../src/chains/stellar/address.js";
import { CHAINS } from "../../src/config/chains.js";
import { ows } from "./ows.js";
import { ADDED_CHAIN, rulesFile } from "./rules.js";

export const PASSPHRASE = "throwaway test passphrase";
const HOUR_MS = 3_600_000;

export interface TestVault {
  root: string;
  vaultPath: string;
  rulesPath: string;
  walletPath: string;
  stateDir: string;
  token: string;
  tokenId: string;
  addresses: { evm: string; solana: string; xrpl: string; stellar: string };
}

const accountOn = (accounts: { chainId: string; address: string }[], prefix: string): string => {
  const account = accounts.find((candidate) => candidate.chainId.startsWith(prefix));
  if (!account) throw new Error(`test wallet has no ${prefix} account`);
  return account.address;
};

const xrplPublicKey = (wallet: string, vaultPath: string, address: string): string => {
  const digest = `0x${"11".repeat(32)}`;
  const { signature } = ows.signHash(wallet, "xrpl:mainnet", digest, PASSPHRASE, 0, vaultPath);
  return recoverXrplPublicKey(digest, signature, address);
};

export async function createTestVault(rules: unknown = rulesFile()): Promise<TestVault> {
  const root = await mkdtemp(join(tmpdir(), "ows-signer-test-"));
  const vaultPath = join(root, "vault");
  await mkdir(vaultPath, { mode: 0o700 });
  const owsChainIds = [...new Set(CHAINS.map((chain) => chain.owsId)), ADDED_CHAIN];
  const wallet = ows.createWallet("test-wallet", PASSPHRASE, 12, vaultPath);
  const expiresAt = new Date(Date.now() + HOUR_MS).toISOString();
  ows.createPolicy(
    JSON.stringify({
      id: "test-policy",
      name: "test policy",
      version: 1,
      created_at: new Date().toISOString(),
      rules: [
        { type: "allowed_chains", chain_ids: owsChainIds },
        { type: "expires_at", timestamp: expiresAt },
      ],
      action: "deny",
    }),
    vaultPath,
  );
  const key = ows.createApiKey("test-key", [wallet.id], ["test-policy"], PASSPHRASE, expiresAt, vaultPath);
  const addresses = {
    evm: accountOn(wallet.accounts, "eip155:"),
    solana: accountOn(wallet.accounts, "solana:"),
    xrpl: accountOn(wallet.accounts, "xrpl:mainnet"),
    stellar: stellarAddressOf(accountOn(wallet.accounts, "solana:")),
  };
  const rulesPath = join(root, "rules.json");
  const walletPath = join(root, "wallet.json");
  await writeFile(rulesPath, JSON.stringify(rules));
  await writeFile(
    walletPath,
    JSON.stringify({
      version: 1,
      name: wallet.name,
      addresses,
      xrplPublicKey: xrplPublicKey(wallet.id, vaultPath, addresses.xrpl),
      owsChainIds,
    }),
  );
  return {
    root,
    vaultPath,
    rulesPath,
    walletPath,
    stateDir: join(root, "state"),
    token: key.token,
    tokenId: key.id,
    addresses,
  };
}

export const removeTestVault = (vault: TestVault): Promise<void> =>
  rm(vault.root, { recursive: true, force: true });
