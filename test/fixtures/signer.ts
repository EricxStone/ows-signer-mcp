import { readFile, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { createDecoders } from "../../src/chains/index.js";
import type { ChainId } from "../../src/config/chains.js";
import { createEvaluator } from "../../src/policy/evaluate.js";
import { createServer } from "../../src/server.js";
import { createOwsSigner, type Signer } from "../../src/signer/ows.js";
import { connect, type TestClient } from "./client.js";
import { fakeClock, type FakeClock } from "./clock.js";
import { fakeApprover, fakePrices, type FakeApprover, type FakePrices } from "./fakes.js";
import { rulesFile } from "./rules.js";
import type { TestVault } from "./vault.js";

export interface SignerHarness {
  approver: FakeApprover;
  prices: FakePrices;
  clock: FakeClock;
  setRules(overrides?: Record<string, unknown>): Promise<void>;
  /** Signs through the MCP tools with real decoders and real OWS signing. */
  sign(chain: ChainId, transaction: string): Promise<Record<string, any>>;
  signTypedData(chain: ChainId, typedData: unknown): Promise<Record<string, any>>;
  warnings: string[];
  budget(): Promise<Record<string, any>>;
  log(): Promise<Record<string, any>[]>;
  close(): Promise<void>;
}

export async function startSigner(
  vault: TestVault,
  options: { token?: string; wrap?: (signer: Signer) => Signer } = {},
): Promise<SignerHarness> {
  await rm(vault.stateDir, { recursive: true, force: true });
  await writeFile(vault.rulesPath, JSON.stringify(rulesFile()));
  const clock = fakeClock();
  const approver = fakeApprover();
  const prices = fakePrices(clock);
  const warnings: string[] = [];
  const warn = (line: string) => void warnings.push(line);
  const real = createOwsSigner("test-wallet", options.token ?? vault.token, vault.vaultPath);
  const evaluate = createEvaluator({
    decoders: createDecoders(),
    prices,
    approver,
    clock,
    warn,
    stateDir: vault.stateDir,
    signer: options.wrap ? options.wrap(real) : real,
  });
  const client: TestClient = await connect(await createServer({ ...vault, clock, warn, evaluate }));
  const submit = async (tool: string, args: Record<string, unknown>) => {
    clock.advance(30_000);
    const { isError, body } = await client.call(tool, args);
    if (isError) throw new Error(JSON.stringify(body));
    return client.result(body.requestId);
  };
  return {
    warnings,
    budget: async () => JSON.parse(await readFile(join(vault.stateDir, "budget.json"), "utf8")),
    approver,
    prices,
    clock,
    setRules: (overrides = {}) => writeFile(vault.rulesPath, JSON.stringify(rulesFile(overrides))),
    sign: (chain, transaction) => submit("ows_sign_transaction", { chain, transaction }),
    signTypedData: (chain, typedData) =>
      submit("ows_sign_typed_data", {
        chain,
        typedData: typeof typedData === "string" ? typedData : JSON.stringify(typedData),
      }),
    log: async () =>
      (await readFile(join(vault.stateDir, "decisions.jsonl"), "utf8")).trim().split("\n").map((line) => JSON.parse(line)),
    close: () => client.close(),
  };
}
