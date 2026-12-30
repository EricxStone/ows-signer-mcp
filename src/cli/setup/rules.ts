import { readFile } from "node:fs/promises";
import { parseRules, type Rules } from "../../config/rules.js";
import { askChanges, confirmAllowAll } from "./askRules.js";
import { SetupError } from "./errors.js";
import { writePrivateFile } from "./files.js";
import {
  applyChanges,
  describeChanges,
  describeRules,
  familiesAllowingAll,
  withoutPlaceholders,
  type RulesFile,
} from "./rulesFile.js";
import type { Terminal } from "./terminal.js";

const CONFIRMATION = "yes";

export interface LoadedRules {
  file: RulesFile;
  /** Undefined when there is no rules file yet. */
  text: string | undefined;
}

export const confirm = async (terminal: Terminal, question: string): Promise<boolean> =>
  (await terminal.ask(`${question} Type "${CONFIRMATION}" to continue: `)).trim() === CONFIRMATION;

async function readText(path: string): Promise<string | undefined> {
  try {
    return await readFile(path, "utf8");
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return undefined;
    throw new SetupError(`${path} cannot be read.`);
  }
}

function parseFile(text: string, path: string): RulesFile {
  try {
    parseRules(text);
  } catch (error) {
    throw new SetupError(`${path}: ${(error as Error).message}. Nothing was changed.`);
  }
  return JSON.parse(text) as RulesFile;
}

/** Validates before setup changes anything. The example is the starting point only when there is no file. */
export async function loadRules(path: string, examplePath: string): Promise<LoadedRules> {
  const text = await readText(path);
  if (text !== undefined) return { file: parseFile(text, path), text };
  const example = await readText(examplePath);
  if (example === undefined) throw new SetupError(`${examplePath} is missing. Download the project again.`);
  return { file: parseFile(example, examplePath), text: undefined };
}

async function assertUnchanged(path: string, expected: string | undefined): Promise<void> {
  if ((await readText(path)) === expected) return;
  throw new SetupError(`${path} changed while you were answering. No token was made. Run setup again.`);
}

async function write(path: string, file: RulesFile, expected: string | undefined): Promise<string> {
  await assertUnchanged(path, expected);
  const text = `${JSON.stringify(file, null, 2)}\n`;
  parseRules(text);
  await writePrivateFile(path, text);
  return text;
}

async function createRules(terminal: Terminal, path: string, example: RulesFile): Promise<Rules> {
  const file = withoutPlaceholders(example);
  terminal.print(`\nThere is no rules file yet. It will be ${path}`);
  const result = applyChanges(file, await askChanges(terminal, file));
  terminal.print(["", ...describeRules(result), ""].join("\n"));
  if (!(await confirm(terminal, "Write this rules file?"))) throw new SetupError("No rules file and no token were made.");
  return parseRules(await write(path, result, undefined));
}

async function updateRules(terminal: Terminal, path: string, file: RulesFile, text: string): Promise<Rules> {
  terminal.print(`\nUsing your rules file ${path}\nYou can add chains and addresses and change limits here. To remove a chain or an address, stop and edit the file.`);
  const changes = await askChanges(terminal, file);
  const differences = describeChanges(file, changes);
  const updated = applyChanges(file, changes);
  const accepted =
    differences.length > 0 &&
    (terminal.print(["", "Changes:", ...differences].join("\n")), await confirm(terminal, "Write these changes?"));
  const current = accepted ? await write(path, updated, text) : text;
  if (!accepted) terminal.print("The rules file was not changed.");

  const result = accepted ? updated : file;
  terminal.print(["", ...describeRules(result), ""].join("\n"));
  const stop = () => new SetupError("Stopped before a token was made.");
  if (!(await confirm(terminal, "Use these rules?"))) throw stop();
  await assertUnchanged(path, current);
  const everything = familiesAllowingAll(result);
  if (everything.length > 0 && !(await confirmAllowAll(terminal, everything))) throw stop();
  return parseRules(current);
}

/** Returns the rules as written. */
export const settleRules = (terminal: Terminal, path: string, { file, text }: LoadedRules): Promise<Rules> =>
  text !== undefined ? updateRules(terminal, path, file, text) : createRules(terminal, path, file);
