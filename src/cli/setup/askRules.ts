import { isPlaceholder, isValidAddress } from "../../config/addresses.js";
import { FAMILIES, type Family } from "../../config/chains.js";
import { ANY_ADDRESS, LIMIT_KEYS, LIMIT_RULE, parseUsd, type LimitKey } from "../../config/rules.js";
import { STELLAR_PRESET } from "../../config/stellarPreset.js";
import { askChains } from "./askChains.js";
import { FAMILY_NAMES, listOf, usesStellar, LIMIT_NAMES, includesAddress, type RulesChanges, type RulesFile } from "./rulesFile.js";
import type { Terminal } from "./terminal.js";

export const ALLOW_ALL = "allow all";

export async function confirmAllowAll(terminal: Terminal, families: readonly Family[]): Promise<boolean> {
  const names = families.map((family) => FAMILY_NAMES[family]).join(", ");
  terminal.print(
    `WARNING: "${ANY_ADDRESS}" lets the sandbox send funds to ANY ${names} address without asking you.\n` +
      "Only the limits then protect the wallet.",
  );
  return (await terminal.ask(`Type "${ALLOW_ALL}" to accept: `)).trim() === ALLOW_ALL;
}

async function askAddresses(terminal: Terminal, family: Family, existing: readonly string[]): Promise<string[]> {
  const name = FAMILY_NAMES[family];
  const collect = async (added: readonly string[]): Promise<string[]> => {
    const value = (await terminal.ask(`${name} address to allow, or ${ANY_ADDRESS} for all (Enter to finish): `)).trim();
    if (value === "") return [...added];
    if (includesAddress(family, [...existing, ...added], value)) {
      terminal.print("  Already in the list.");
      return collect(added);
    }
    if (value === ANY_ADDRESS) {
      if (await confirmAllowAll(terminal, [family])) return collect([...added, value]);
      terminal.print("  Not added.");
      return collect(added);
    }
    if (isValidAddress(family, value) && !isPlaceholder(family, value)) return collect([...added, value]);
    terminal.print(`  That is not a usable ${name} address.`);
    return collect(added);
  };
  return collect([]);
}

async function askLimit(terminal: Terminal, key: LimitKey, current: string): Promise<string | undefined> {
  const value = (await terminal.ask(`${LIMIT_NAMES[key]}, in USD [${current}]: `)).trim();
  const parsed = parseUsd(value);
  if (value === "" || parsed === parseUsd(current)) return undefined;
  if (parsed !== undefined && parsed > 0n) return value;
  terminal.print(`  It ${LIMIT_RULE}.`);
  return askLimit(terminal, key, current);
}

async function askStellar(terminal: Terminal): Promise<boolean> {
  terminal.print("Stellar is off. It would use this wallet's Solana key, so its address is not the one a Stellar wallet makes from your recovery phrase.");
  return (await terminal.ask('Type "yes" to add Stellar (Enter to skip): ')).trim() === "yes";
}

export async function askChanges(terminal: Terminal, file: RulesFile): Promise<RulesChanges> {
  const chains = await askChains(terminal, file);
  const stellar = !usesStellar(file) && (await askStellar(terminal)) ? STELLAR_PRESET : undefined;
  const families = FAMILIES.filter((family) => family !== "stellar" || stellar || usesStellar(file));
  terminal.print("Check every address yourself: setup only checks its format.");
  const added: Record<Family, string[]> = { evm: [], solana: [], xrpl: [], stellar: [] };
  for (const family of families) added[family] = await askAddresses(terminal, family, listOf(file, family));
  terminal.print("Limits for signing without asking. Set them to what you can afford to lose; there is no maximum.");
  const answers: [LimitKey, string | undefined][] = [];
  for (const key of LIMIT_KEYS) answers.push([key, await askLimit(terminal, key, file.limits[key])]);
  const limits = Object.fromEntries(answers.filter(([, value]) => value !== undefined));
  return { chains, stellar, added, limits };
}
