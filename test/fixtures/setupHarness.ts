import { cp, mkdir, mkdtemp, readFile, readdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { createSetupVault, hashToken, type SetupKey } from "../../src/cli/setup/vault.js";
import { ows } from "./ows.js";
import { setup, type Answers, type FakeSecurity, type SetupOptions, type SetupRun } from "./setup.js";

export const EXAMPLE = fileURLToPath(new URL("../../rules.example.json", import.meta.url));
export const PASS = "correct horse battery";
export const CREATE: Answers = ["", "yes", PASS, PASS];
export const OPEN: Answers = ["", PASS];
export const KEEP_LIMITS: Answers = ["", "", "", ""];
/** No added chain, no added address, no changed limit. */
export const NOTHING: Answers = ["", "", "", "", "", ...KEEP_LIMITS];

/** A finished starting point, copied for each test because making keys is slow on purpose. */
export interface Template {
  root: string;
  stored: string | undefined;
}
export interface SetupHarness {
  root: string;
  paths: SetupOptions["paths"];
  vaultPath: string;
  security: FakeSecurity;
  run(answers: Answers, options?: Partial<SetupOptions>): Promise<SetupRun>;
  keys(): SetupKey[];
  text(path: string): Promise<string | undefined>;
  configFiles(): Promise<string[]>;
  writeRules(file: unknown): Promise<void>;
  /** Hashes of the live setup keys, and the hash of the key in the Keychain. */
  liveKeys(): { live: string[]; held: string[] };
  close(): Promise<void>;
}

export async function setupHarness(template?: Template): Promise<SetupHarness> {
  const root = await mkdtemp(join(tmpdir(), "ows-signer-setup-"));
  if (template) await cp(template.root, root, { recursive: true });
  const config = join(root, "config", "ows-signer-mcp");
  const paths = {
    rules: join(config, "rules.json"),
    wallet: join(config, "wallet.json"),
    example: EXAMPLE,
    server: "/opt/it's here/dist/index.js",
  };
  const vaultPath = join(root, "vault");
  const security: FakeSecurity = { stored: template?.stored, runs: [], broken: false };
  const keys = () => createSetupVault(vaultPath).setupKeys();
  return {
    root,
    paths,
    vaultPath,
    security,
    run: (answers, options = {}) => setup({ root, paths, vaultPath, security, answers, ...options }),
    keys,
    text: (path) => readFile(path, "utf8").catch(() => undefined),
    configFiles: () => readdir(dirname(paths.rules)).catch(() => [] as string[]),
    writeRules: async (file) => {
      await mkdir(dirname(paths.rules), { recursive: true });
      await writeFile(paths.rules, typeof file === "string" ? file : `${JSON.stringify(file)}\n`);
    },
    liveKeys: () => ({ live: keys().map((key) => key.tokenHash), held: [hashToken(security.stored ?? "")] }),
    close: () => rm(root, { recursive: true, force: true }),
  };
}

export async function walletTemplate(): Promise<SetupHarness> {
  const harness = await setupHarness();
  ows.createWallet("squid-test", PASS, 12, harness.vaultPath);
  return harness;
}
