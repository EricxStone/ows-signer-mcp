import type { Keychain } from "../../keychain.js";
import { SetupError } from "./errors.js";
import { writePrivateFile } from "./files.js";
import { SETUP_NAME, hashToken, type SetupVault } from "./vault.js";
import type { OpenWallet } from "./wallet.js";

const TOKEN_DAYS = 30;
const DAY_MS = 86_400_000;

interface SetupToken {
  id: string;
  token: string;
}
export interface TokenDeps {
  vault: SetupVault;
  keychain: Keychain;
  walletPath: string;
  owsChainIds: readonly string[];
  signal: AbortSignal;
  now(): number;
}

/** Revokes every key setup made except the one with this token. Returns the ids it could not revoke. */
function revokeOthers(vault: SetupVault, keepToken: string | undefined): string[] {
  const keep = keepToken === undefined ? undefined : hashToken(keepToken);
  return vault
    .setupKeys()
    .filter((key) => key.tokenHash !== keep)
    .flatMap(({ id }) => {
      try {
        vault.revoke(id);
        return [];
      } catch {
        return [id];
      }
    });
}

const stillActive = (ids: readonly string[]): string =>
  `These OWS keys are still active: ${ids.join(", ")}. The next successful setup revokes them.`;

const switchedNote = (place: string): string =>
  ` The ${place} already holds the new token, so the signer will not work until setup succeeds. Run it again.`;

async function cleanUp({ vault, keychain }: TokenDeps, created: SetupToken | undefined): Promise<string> {
  const held = await keychain.read().catch(() => undefined);
  if (held === undefined) {
    // Unreadable, or it looks empty, as some locked keyrings do. An older key may still be in use,
    // so touch only the one this run made.
    try {
      if (created) vault.revoke(created.id);
    } catch {
      return ` ${stillActive([created?.id ?? SETUP_NAME])}`;
    }
    return " Your earlier token, if any, was left alone.";
  }
  try {
    const failed = revokeOthers(vault, held);
    const switched = created !== undefined && held === created.token ? switchedNote(keychain.place) : "";
    return `${switched}${failed.length > 0 ? ` ${stillActive(failed)}` : ""}`;
  } catch {
    return ` An OWS key named "${SETUP_NAME}" may still be active. The next successful setup revokes it.`;
  }
}

async function issue(
  { name, passphrase }: OpenWallet,
  deps: TokenDeps,
  onCreated: (created: SetupToken) => void,
): Promise<string> {
  const { vault, keychain, walletPath, signal } = deps;
  const createdAt = deps.now();
  const expiresAt = new Date(createdAt + TOKEN_DAYS * DAY_MS).toISOString();
  const config = vault.describe(name, passphrase);
  signal.throwIfAborted();
  vault.createPolicy(new Date(createdAt).toISOString(), expiresAt, deps.owsChainIds);
  const created = vault.createKey(name, passphrase, expiresAt);
  const { id, token } = created;
  onCreated(created);
  signal.throwIfAborted();
  // OWS does not restrict a key that has no policy.
  if (!vault.setupKeys().some((key) => key.id === id && key.policyIds.includes(SETUP_NAME))) {
    throw new SetupError("OWS did not attach the policy to the token.");
  }
  await keychain.store(token);
  signal.throwIfAborted();
  await writePrivateFile(walletPath, `${JSON.stringify({ version: 1, ...config, owsChainIds: deps.owsChainIds }, null, 2)}\n`);
  return token;
}

/** Success leaves one live setup key. Failure never revokes a key that may still be in use. */
export async function renewToken(wallet: OpenWallet, deps: TokenDeps): Promise<void> {
  let token: string;
  let created: SetupToken | undefined;
  try {
    token = await issue(wallet, deps, (key) => {
      created = key;
    });
  } catch (error) {
    throw new SetupError(`Setup failed: ${(error as Error).message}${await cleanUp(deps, created)}`);
  }
  const failed = revokeOthers(deps.vault, token);
  if (failed.length > 0) throw new SetupError(`The new token works, but older ones remain. ${stillActive(failed)}`);
}
