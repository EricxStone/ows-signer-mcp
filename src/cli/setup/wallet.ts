import { SetupError } from "./errors.js";
import { confirm } from "./rules.js";
import type { Terminal } from "./terminal.js";
import type { SetupVault } from "./vault.js";

const DEFAULT_WALLET = "squid-test";
const MIN_PASSPHRASE = 12;
// The name is printed inside a shell command.
const WALLET_NAME = /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/;

export interface OpenWallet {
  name: string;
  passphrase: string;
}

async function askName(terminal: Terminal): Promise<string> {
  const name = (await terminal.ask(`OWS wallet name [${DEFAULT_WALLET}]: `)).trim() || DEFAULT_WALLET;
  if (WALLET_NAME.test(name)) return name;
  terminal.print("  Use letters, digits, dots, dashes and underscores.");
  return askName(terminal);
}

async function askNewPassphrase(terminal: Terminal): Promise<string> {
  const passphrase = await terminal.askHidden(`New passphrase, at least ${MIN_PASSPHRASE} characters (hidden): `);
  if (passphrase.length < MIN_PASSPHRASE) {
    terminal.print("  Too short.");
    return askNewPassphrase(terminal);
  }
  if ((await terminal.askHidden("The same passphrase again (hidden): ")) === passphrase) return passphrase;
  terminal.print("  They do not match.");
  return askNewPassphrase(terminal);
}

async function openExisting(terminal: Terminal, vault: SetupVault, name: string): Promise<OpenWallet> {
  if (vault.opensWith(name, "")) {
    throw new SetupError(
      `Wallet "${name}" has an empty passphrase, so any program on this computer can use it. Run setup again with a new wallet name.`,
    );
  }
  const passphrase = await terminal.askHidden(`Passphrase of "${name}" (hidden): `);
  if (!vault.opensWith(name, passphrase)) throw new SetupError("That passphrase does not open the wallet. Nothing was changed.");
  return { name, passphrase };
}

export async function openWallet(terminal: Terminal, vault: SetupVault, signal: AbortSignal): Promise<OpenWallet> {
  const name = await askName(terminal);
  if (vault.hasWallet(name)) return openExisting(terminal, vault, name);

  if (!(await confirm(terminal, `There is no wallet "${name}". Create it?`))) throw new SetupError("No wallet was made.");
  const passphrase = await askNewPassphrase(terminal);
  signal.throwIfAborted();
  vault.createWallet(name, passphrase);
  terminal.print(
    [
      `Created wallet "${name}". Back it up before you fund it. From this project's folder, run:`,
      `  npx ows wallet export --wallet ${name}`,
      "That command shows the passphrase you type AND the recovery phrase on screen. Run it where nobody else can see it.",
    ].join("\n"),
  );
  return { name, passphrase };
}
