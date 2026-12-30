import { spawn } from "node:child_process";
import { TOKEN_PATTERN } from "./signer/sdk.js";

const SECURITY = "/usr/bin/security";
const SERVICE = "ows-signer-mcp";
const ACCOUNT = "ows-token";
const NOT_FOUND = 44;
const TIMEOUT_MS = 60_000;

export interface SecurityRun {
  args: readonly string[];
  env: Readonly<Record<string, string>>;
  input: string;
}
/** Resolves with the exit code and standard output. */
export type RunSecurity = (run: SecurityRun) => Promise<{ code: number | null; stdout: string }>;

export interface Keychain {
  /** Undefined only when there is no token. Throws when the Keychain cannot be read. */
  read(): Promise<string | undefined>;
  /** Stores the token, then reads it back. Throws unless they match. */
  store(token: string): Promise<void>;
}

const runSecurity: RunSecurity = ({ args, env, input }) =>
  new Promise((resolve, reject) => {
    const child = spawn(SECURITY, args, { env, stdio: ["pipe", "pipe", "ignore"], timeout: TIMEOUT_MS });
    const chunks: Buffer[] = [];
    child.stdout.on("data", (chunk: Buffer) => chunks.push(chunk));
    child.stdin.on("error", () => undefined); // an early exit is reported by "close"
    child.on("error", reject);
    child.on("close", (code) => resolve({ code, stdout: Buffer.concat(chunks).toString("utf8") }));
    child.stdin.end(input);
  });

export function createKeychain(home: string, run: RunSecurity = runSecurity): Keychain {
  const env = { HOME: home, PATH: "/usr/bin:/bin" };
  const read = async (): Promise<string | undefined> => {
    const args = ["find-generic-password", "-s", SERVICE, "-a", ACCOUNT, "-w"];
    const { code, stdout } = await run({ args, env, input: "" });
    if (code === 0) return stdout.trim();
    if (code === NOT_FOUND) return undefined;
    throw new Error("The Keychain cannot be read. Is it locked?");
  };
  return {
    read,
    store: async (token) => {
      if (!TOKEN_PATTERN.test(token)) throw new Error("OWS returned a token in an unexpected format");
      // The token goes through standard input, because other programs can see arguments.
      await run({ args: ["-i"], env, input: `add-generic-password -U -s ${SERVICE} -a ${ACCOUNT} -w ${token}\n` });
      if ((await read()) !== token) throw new Error("The Keychain did not store the token");
    },
  };
}
