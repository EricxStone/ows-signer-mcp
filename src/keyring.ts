import { ACCOUNT, SERVICE, assertToken, type Keychain } from "./keychain.js";
import { secretCommand, type RunSecretCommand } from "./secretCommand.js";

export const SECRET_TOOL = "/usr/bin/secret-tool";
const ATTRIBUTES = ["service", SERVICE, "account", ACCOUNT] as const;

/** Keeps the token in the desktop keyring (Secret Service). Tested with GNOME Keyring only. */
export function createKeyring(
  env: Readonly<Record<string, string>>,
  run: RunSecretCommand = secretCommand(SECRET_TOOL),
): Keychain {
  const read = async (): Promise<string | undefined> => {
    const found = await run({ args: ["lookup", ...ATTRIBUTES], env, input: "" });
    if (found.code === 0) return found.stdout.trim();
    // A locked keyring looks like a missing token here. In GNOME Keyring, a search still lists locked items.
    const search = await run({ args: ["search", ...ATTRIBUTES], env, input: "" });
    if (search.code === 0 && search.stdout.trim() === "") return undefined;
    throw new Error("The keyring cannot be read. Is it running and unlocked?");
  };
  return {
    place: "keyring",
    read,
    store: async (token) => {
      assertToken(token);
      await run({ args: ["store", "--label=OWS signer token", ...ATTRIBUTES], env, input: token });
      if ((await read()) !== token) throw new Error("The keyring did not store the token");
    },
  };
}
