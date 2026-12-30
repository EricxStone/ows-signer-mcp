import { StdioServerTransport } from "@modelcontextprotocol/server/stdio";
import { createDecoders } from "./chains/index.js";
import { isMain } from "./cli/main.js";
import { signerPaths } from "./config/paths.js";
import { readWallet } from "./config/wallet.js";
import { UNSUPPORTED, currentPlatform, missingMessage } from "./platform.js";
import { budgetIdle } from "./policy/budget.js";
import { createEvaluator } from "./policy/evaluate.js";
import { createCoinGeckoPrices } from "./policy/price.js";
import { createServer } from "./server.js";
import { createOwsSigner } from "./signer/ows.js";

/** Standard output carries the protocol, so messages go to standard error. */
const warn = (line: string): void => console.error(`ows-signer: ${line}`);

async function main(): Promise<void> {
  const { home, vault, rules, wallet, state } = signerPaths();
  const platform = currentPlatform(home);
  if (!platform) throw new Error(UNSUPPORTED);
  const { keychain, approver, missing, hasDisplay } = platform;
  if (missing.length > 0) throw new Error(missingMessage(missing));
  if (!hasDisplay) warn("no display was passed on, so requests that need a dialog will be refused");
  const token = (await keychain.read()) ?? "";
  const { name } = await readWallet(wallet);
  const server = await createServer({
    rulesPath: rules,
    walletPath: wallet,
    vaultPath: vault,
    stateDir: state,
    token,
    clock: Date,
    warn,
    evaluate: createEvaluator({
      decoders: createDecoders(),
      prices: createCoinGeckoPrices(Date),
      approver,
      clock: Date,
      stateDir: state,
      warn,
      signer: createOwsSigner(name, token, vault),
    }),
  });

  const stop = (): void => {
    approver.dispose();
    void budgetIdle().then(() => process.exit(0));
  };
  for (const signal of ["SIGINT", "SIGTERM", "SIGHUP"] as const) process.on(signal, stop);
  process.stdin.on("end", stop);
  process.stdin.on("close", stop);
  await server.connect(new StdioServerTransport());
}

if (isMain(import.meta.url)) {
  main().catch((error: unknown) => {
    warn((error as Error).message);
    process.exit(1);
  });
}
