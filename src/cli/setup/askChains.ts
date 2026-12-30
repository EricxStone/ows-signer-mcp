import type { z } from "zod";
import { CHAINS, EVM_CHAIN_ID, type EvmChainId } from "../../config/chains.js";
import { EVM_PRESETS } from "../../config/evmPresets.js";
import { addedChainFields, type AddedChain } from "../../config/rules.js";
import type { AddedChains, RulesFile } from "./rulesFile.js";
import type { Terminal } from "./terminal.js";

const presets = Object.entries(EVM_PRESETS) as [EvmChainId, AddedChain][];
const numberOf = (id: string): string => id.slice("eip155:".length);

/** Accepts a preset's name, or any chain id with or without "eip155:". */
function chainIdFor(answer: string): EvmChainId | undefined {
  const preset = presets.find(([, { name }]) => name.toLowerCase() === answer.toLowerCase());
  if (preset) return preset[0];
  const id = answer.startsWith("eip155:") ? answer : `eip155:${answer}`;
  return EVM_CHAIN_ID.test(id) ? (id as EvmChainId) : undefined;
}

/** Undefined when the user presses Enter, which cancels the chain. */
async function askField<T>(terminal: Terminal, question: string, schema: z.ZodType<T>, read: (text: string) => unknown = String): Promise<T | undefined> {
  const answer = (await terminal.ask(`  ${question}: `)).trim();
  if (answer === "") return undefined;
  const parsed = schema.safeParse(read(answer));
  if (parsed.success) return parsed.data;
  terminal.print(`  ${parsed.error.issues[0]?.message ?? "That is not valid"}. Try again, or press Enter to cancel.`);
  return askField(terminal, question, schema, read);
}

const wholeNumber = (text: string): number => (/^\d+$/.test(text) ? Number(text) : Number.NaN);

async function askCustomChain(terminal: Terminal, id: EvmChainId): Promise<AddedChain | undefined> {
  terminal.print(`Chain ${numberOf(id)} is not on the list, so its details are needed. Wrong decimals or a wrong price id break your USD limits.`);
  const name = await askField(terminal, "Chain name", addedChainFields.name);
  if (name === undefined) return undefined;
  const native = await askField(terminal, "Symbol of its native coin, such as ETH", addedChainFields.native);
  if (native === undefined) return undefined;
  const priceId = await askField(terminal, "CoinGecko API id of that coin, such as ethereum", addedChainFields.priceId);
  if (priceId === undefined) return undefined;
  const usdc = await askField(terminal, "USDC contract on this chain", addedChainFields.usdc);
  if (usdc === undefined) return undefined;
  const usdcDecimals = await askField(terminal, "Decimals of that USDC contract, usually 6", addedChainFields.usdcDecimals, wholeNumber);
  return usdcDecimals === undefined ? undefined : { name, native, priceId, usdc, usdcDecimals };
}

export async function askChains(terminal: Terminal, file: RulesFile): Promise<AddedChains> {
  const isOn = (added: AddedChains, id: string) => id in file.chains || id in added;
  const nameOf = (id: string): string =>
    CHAINS.find((chain) => chain.id === id)?.name ?? (file.chains[id] as AddedChain | undefined)?.name ?? id;
  const evmIds = Object.keys(file.chains).filter((id) => EVM_CHAIN_ID.test(id));
  const available = presets.filter(([id]) => !isOn({}, id)).map(([id, { name }]) => `  ${name} (${numberOf(id)})`);
  terminal.print(
    [
      `\nEVM chains in use: ${evmIds.map(nameOf).join(", ")}.`,
      ...(available.length > 0 ? ["Ready to add:", ...available] : []),
    ].join("\n"),
  );

  const collect = async (added: AddedChains): Promise<AddedChains> => {
    const answer = (await terminal.ask("EVM chain to add, by name or chain id (Enter to finish): ")).trim();
    if (answer === "") return added;
    const id = chainIdFor(answer);
    if (id === undefined) {
      terminal.print("  Type a name from the list, or a chain id such as 137.");
      return collect(added);
    }
    if (isOn(added, id)) {
      terminal.print("  Already in use.");
      return collect(added);
    }
    const settings = EVM_PRESETS[id] ?? (await askCustomChain(terminal, id));
    terminal.print(settings ? `  Added ${settings.name}.` : "  Not added.");
    return collect(settings ? { ...added, [id]: settings } : added);
  };
  const added = await collect({});
  if (Object.keys(added).length > 0) {
    terminal.print(
      "Your EVM address list covers these chains too. Check that every address on it is the same contract or owner there: " +
        "a contract may not exist on every chain, and money sent to it can then be lost.",
    );
  }
  return added;
}
