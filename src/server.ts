import { McpServer } from "@modelcontextprotocol/server";
import { appendDecision } from "./audit/log.js";
import { FAMILIES } from "./config/chains.js";
import { ANY_ADDRESS, readRules, type Rules } from "./config/rules.js";
import { assertWalletMatchesVault, readWallet, type WalletConfig } from "./config/wallet.js";
import { explain } from "./explain.js";
import { RequestStore } from "./requests/store.js";
import type { Clock, Outcome, Result, SignRequest } from "./requests/types.js";
import { TOKEN_PREFIX } from "./signer/token.js";
import { registerTools } from "./tools/register.js";

export type Evaluate = (request: SignRequest, context: { rules: Rules; wallet: WalletConfig }) => Promise<Outcome>;

export interface ServerDeps {
  rulesPath: string;
  walletPath: string;
  vaultPath: string;
  stateDir: string;
  token: string;
  clock: Clock;
  warn(line: string): void;
  evaluate: Evaluate;
}

const warnAboutLists = (rules: Rules, warn: (line: string) => void): void => {
  const used = new Set([...rules.chains.values()].map((chain) => chain.family));
  for (const family of FAMILIES.filter((name) => used.has(name))) {
    const { any, listed } = rules.allowed[family];
    if (any) warn(`${family}: "${ANY_ADDRESS}" allows every address`);
    else if (listed.size === 0) warn(`${family}: the allowed list is empty, so every request asks`);
  }
};

/** Throws, before any tool exists, when the signer is not safely configured. */
export async function createServer(deps: ServerDeps): Promise<McpServer> {
  const { rulesPath, walletPath, vaultPath, stateDir, clock, warn, evaluate } = deps;
  if (!deps.token.startsWith(TOKEN_PREFIX)) throw new Error("No OWS token found; run setup");
  const wallet = await readWallet(walletPath);
  assertWalletMatchesVault(wallet, vaultPath);
  const startRules = await readRules(rulesPath);
  warnAboutLists(startRules, warn);

  const decide = async (request: SignRequest): Promise<Outcome> => {
    let rules: Rules;
    try {
      rules = await readRules(rulesPath);
    } catch (error) {
      warn((error as Error).message);
      return { result: { status: "refused", reason: "rules_unavailable" }, entry: { decision: "refuse" } };
    }
    try {
      return await evaluate(request, { rules, wallet });
    } catch (error) {
      warn(`request ${request.id} failed unexpectedly: ${explain(error)}`);
      return { result: { status: "failed", reason: "signer_unavailable" }, entry: { decision: "refuse" } };
    }
  };

  const process = async (request: SignRequest): Promise<Result> => {
    const outcome = await decide(request);
    try {
      await appendDecision(stateDir, clock, request, outcome);
      return outcome.result;
    } catch {
      warn("the decision log cannot be written");
      return outcome.result.status === "signed" ? { status: "failed", reason: "log_unavailable" } : outcome.result;
    }
  };

  // One line per spell of refusals, so that a flood of requests cannot fill the disk.
  const spell = { logged: false };
  const rejectFull = async (request: SignRequest): Promise<void> => {
    if (spell.logged) return;
    spell.logged = true;
    const outcome: Outcome = { result: { status: "refused", reason: "too_many_requests" }, entry: { decision: "refuse" } };
    await appendDecision(stateDir, clock, request, outcome).catch(() => warn("the decision log cannot be written"));
  };

  const store = new RequestStore(clock);
  const server = new McpServer({ name: "ows-signer", version: "0.1.0" });
  registerTools(server, {
    store,
    wallet,
    chains: [...startRules.chains.values()],
    submit: (request) => {
      spell.logged = false;
      void process(request).then((result) => store.finish(request.id, result));
    },
    rejectFull,
  });
  return server;
}
