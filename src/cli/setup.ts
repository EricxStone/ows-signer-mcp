import { fileURLToPath } from "node:url";
import { signerPaths } from "../config/paths.js";
import { createKeychain } from "../keychain.js";
import { isMain } from "./main.js";
import { Interrupted } from "./setup/errors.js";
import { runSetup } from "./setup/run.js";
import { createTerminal } from "./setup/terminal.js";
import { createSetupVault } from "./setup/vault.js";

const fromHere = (relative: string): string => fileURLToPath(new URL(relative, import.meta.url));

async function main(): Promise<void> {
  const interactive = process.stdin.isTTY === true && process.stdout.isTTY === true;
  const interrupt = new AbortController();
  const stop = () => interrupt.abort(new Interrupted());
  for (const name of ["SIGINT", "SIGTERM", "SIGHUP"] as const) process.on(name, stop);
  const paths = signerPaths();
  const terminal = createTerminal(interrupt);
  try {
    process.exitCode = await runSetup({
      platform: process.platform,
      nodeVersion: process.versions.node,
      interactive,
      terminal,
      signal: interrupt.signal,
      paths: {
        rules: paths.rules,
        wallet: paths.wallet,
        example: fromHere("../../rules.example.json"),
        server: fromHere("../index.js"),
      },
      vault: createSetupVault(paths.vault),
      keychain: createKeychain(paths.home),
      now: Date.now,
    });
  } finally {
    terminal.close();
  }
}

if (isMain(import.meta.url)) await main();
