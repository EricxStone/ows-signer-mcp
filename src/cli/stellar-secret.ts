import { stellarAddressOf } from "../chains/stellar/address.js";
import { stellarKeyFrom } from "../chains/stellar/recovery.js";
import { signerPaths } from "../config/paths.js";
import { readWallet } from "../config/wallet.js";
import { ows } from "../signer/sdk.js";
import { isMain } from "./main.js";
import { Interrupted } from "./setup/errors.js";
import { createTerminal, type Terminal } from "./setup/terminal.js";

const CONFIRMATION = "show";

export interface StellarSecretDeps {
  interactive: boolean;
  terminal: Terminal;
  walletName: string;
  vaultPath: string;
}

/** Shows the Stellar secret key, for importing into a Stellar wallet. Returns the exit code. */
export async function showStellarSecret({ interactive, terminal, walletName, vaultPath }: StellarSecretDeps): Promise<number> {
  if (!interactive) {
    terminal.print("Run this in a terminal: it shows a secret and needs your confirmation.");
    return 1;
  }
  terminal.print(
    `This shows the Stellar secret key of "${walletName}". Anyone who sees it can take what the wallet holds on Stellar AND Solana.\n` +
      "Run it where nobody else, and no AI agent, can see the screen.",
  );
  if ((await terminal.ask(`Type "${CONFIRMATION}" to continue: `)).trim() !== CONFIRMATION) {
    terminal.print("Nothing was shown.");
    return 1;
  }
  const passphrase = await terminal.askHidden(`Passphrase of "${walletName}" (hidden): `);
  try {
    const solana = ows.getWallet(walletName, vaultPath).accounts.find(({ chainId }) => chainId.startsWith("solana:"));
    const key = stellarKeyFrom(ows.exportWallet(walletName, passphrase, vaultPath));
    if (!solana || key.publicKey() !== stellarAddressOf(solana.address)) throw new Error("different key");
    terminal.print(`Address: ${key.publicKey()}\nSecret key: ${key.secret()}`);
    return 0;
  } catch {
    // The cause could quote the recovery phrase, so it is not shown.
    terminal.print("The key could not be shown. Check the wallet name and the passphrase. A wallet imported from a private key has no recovery phrase to use.");
    return 1;
  }
}

async function main(): Promise<void> {
  const interrupt = new AbortController();
  process.on("SIGINT", () => interrupt.abort(new Interrupted()));
  const { wallet, vault } = signerPaths();
  const terminal = createTerminal(interrupt);
  try {
    process.exitCode = await showStellarSecret({
      interactive: process.stdin.isTTY === true && process.stdout.isTTY === true,
      terminal,
      walletName: process.argv[2] ?? (await readWallet(wallet)).name,
      vaultPath: vault,
    });
  } catch (error) {
    console.error((error as Error).message);
    process.exitCode = 1;
  } finally {
    terminal.close();
  }
}

if (isMain(import.meta.url)) await main();
