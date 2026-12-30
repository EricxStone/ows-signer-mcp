import { StdioServerTransport } from "@modelcontextprotocol/server/stdio";
import { createOsascriptApprover } from "./approval/dialog.js";
import { createDecoders } from "./chains/index.js";
import { isMain } from "./cli/main.js";
import { signerPaths } from "./config/paths.js";
import { readWallet } from "./config/wallet.js";
import { createKeychain } from "./keychain.js";
import { budgetIdle } from "./policy/budget.js";
import { createEvaluator } from "./policy/evaluate.js";
import { createCoinGeckoPrices } from "./policy/price.js";
import { createServer } from "./server.js";
import { createOwsSigner } from "./signer/ows.js";

/** Standard output carries the protocol, so messages go to standard error. */
const warn = (line: string): void => console.error(`ows-signer: ${line}`);

async function main(): Promise<void> {
  if (process.platform !== "darwin") throw new Error("This signer runs on macOS only");
  const { home, vault, rules, wallet, state } = signerPaths();
  const token = (await createKeychain(home).read()) ?? "";
  const approver = createOsascriptApprover(home);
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
