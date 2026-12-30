import type { Keychain } from "../../keychain.js";
import { missingMessage } from "../../platform.js";
import { SetupError } from "./errors.js";
import { loadRules, settleRules } from "./rules.js";
import type { Terminal } from "./terminal.js";
import { renewToken } from "./token.js";
import type { SetupVault } from "./vault.js";
import { openWallet } from "./wallet.js";

const MIN_NODE = [22, 12] as const;

export interface SetupDeps {
  /** Programs this system still needs. */
  missingTools: readonly string[];
  nodeVersion: string;
  interactive: boolean;
  terminal: Terminal;
  signal: AbortSignal;
  paths: { rules: string; wallet: string; example: string; server: string };
  vault: SetupVault;
  keychain: Keychain;
  now(): number;
}

function checkMachine({ missingTools, nodeVersion, interactive }: SetupDeps): void {
  const [major = 0, minor = 0] = nodeVersion.split(".").map(Number);
  const [minMajor, minMinor] = MIN_NODE;
  if (missingTools.length > 0) throw new SetupError(`${missingMessage(missingTools)}.`);
  if (major < minMajor || (major === minMajor && minor < minMinor)) {
    throw new SetupError(`Node ${MIN_NODE.join(".")} or later is needed. This is ${nodeVersion}.`);
  }
  if (!interactive) throw new SetupError("Run this in a terminal: it asks you questions.");
}

const quote = (path: string): string => `'${path.replaceAll("'", `'\\''`)}'`;

const nextSteps = (server: string): string =>
  [
    "\nSetup is complete. The token works for 30 days; run setup again to renew it.",
    "To let a sandbox use the signer, run these (setup does not run them):",
    `  sbx mcp add ows-signer --command node --args ${quote(server)}`,
    "  sbx mcp load ows-signer --sandbox <your sandbox>",
    "If it is already loaded, unload it first with `sbx mcp unload`, or it keeps using the old token.",
    'To use it without a sandbox, see "Without a sandbox" in the README first.',
  ].join("\n");

/** Returns the exit code. */
export async function runSetup(deps: SetupDeps): Promise<number> {
  const { terminal, vault, keychain, signal, paths, now } = deps;
  try {
    checkMachine(deps);
    const rules = await loadRules(paths.rules, paths.example);
    const wallet = await openWallet(terminal, vault, signal);
    signal.throwIfAborted();
    const { chains } = await settleRules(terminal, paths.rules, rules);
    const owsChainIds = [...new Set([...chains.values()].map((chain) => chain.owsId))];
    signal.throwIfAborted();
    await renewToken(wallet, { vault, keychain, walletPath: paths.wallet, owsChainIds, signal, now });
    terminal.print(nextSteps(paths.server));
    return 0;
  } catch (error) {
    terminal.print(`\n${(error as Error).message}`);
    return 1;
  }
}
