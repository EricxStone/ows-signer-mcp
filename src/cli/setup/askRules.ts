import { isPlaceholder, isValidAddress } from "../../config/addresses.js";
import { FAMILIES, type Family } from "../../config/chains.js";
import { ANY_ADDRESS, LIMIT_KEYS, LIMIT_RULE, parseUsd, type LimitKey } from "../../config/rules.js";
import { FAMILY_NAMES, LIMIT_NAMES, includesAddress, type RulesChanges, type RulesFile } from "./rulesFile.js";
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

export async function askChanges(terminal: Terminal, file: RulesFile): Promise<RulesChanges> {
  terminal.print("Check every address yourself: setup only checks its format.");
  const added: Record<Family, string[]> = { evm: [], solana: [], xrpl: [] };
  for (const family of FAMILIES) added[family] = await askAddresses(terminal, family, file.allowedAddresses[family]);
  terminal.print("Limits for signing without asking. Set them to what you can afford to lose; there is no maximum.");
  const answers: [LimitKey, string | undefined][] = [];
  for (const key of LIMIT_KEYS) answers.push([key, await askLimit(terminal, key, file.limits[key])]);
  const limits = Object.fromEntries(answers.filter(([, value]) => value !== undefined));
  return { added, limits };
}
