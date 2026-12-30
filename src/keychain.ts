import { secretCommand, type RunSecretCommand } from "./secretCommand.js";
import { TOKEN_PATTERN } from "./signer/token.js";

const SECURITY = "/usr/bin/security";
export const SERVICE = "ows-signer-mcp";
export const ACCOUNT = "ows-token";
const NOT_FOUND = 44;

/** Where the OWS token is kept: the macOS Keychain or the Linux keyring. */
export interface Keychain {
  /** What to call it in messages. */
  place: string;
  /** Undefined only when there is no token. Throws when it cannot be read. */
  read(): Promise<string | undefined>;
  /** Stores the token, then reads it back. Throws unless they match. */
  store(token: string): Promise<void>;
}

export function assertToken(token: string): void {
  if (!TOKEN_PATTERN.test(token)) throw new Error("OWS returned a token in an unexpected format");
}

export function createKeychain(home: string, run: RunSecretCommand = secretCommand(SECURITY)): Keychain {
  const env = { HOME: home, PATH: "/usr/bin:/bin" };
  const read = async (): Promise<string | undefined> => {
    const args = ["find-generic-password", "-s", SERVICE, "-a", ACCOUNT, "-w"];
    const { code, stdout } = await run({ args, env, input: "" });
    if (code === 0) return stdout.trim();
    if (code === NOT_FOUND) return undefined;
    throw new Error("The Keychain cannot be read. Is it locked?");
  };
  return {
    place: "Keychain",
    read,
    store: async (token) => {
      assertToken(token);
      // The token goes through standard input, because other programs can see arguments.
      await run({ args: ["-i"], env, input: `add-generic-password -U -s ${SERVICE} -a ${ACCOUNT} -w ${token}\n` });
      if ((await read()) !== token) throw new Error("The Keychain did not store the token");
    },
  };
}
