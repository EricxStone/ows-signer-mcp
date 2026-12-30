import { randomUUID } from "node:crypto";
import type { McpServer } from "@modelcontextprotocol/server";
import type { z } from "zod";
import type { Chain } from "../config/chains.js";
import type { WalletConfig } from "../config/wallet.js";
import type { RequestStore } from "../requests/store.js";
import type { SignRequest } from "../requests/types.js";
import { getAddressInput, getResultInput, signTransactionInput, signTypedDataInput } from "./schemas.js";

interface Reply {
  [key: string]: unknown;
  content: { type: "text"; text: string }[];
  isError?: boolean;
}

export interface ToolDeps {
  store: RequestStore;
  wallet: WalletConfig;
  /** The chains in use when the server started. */
  chains: readonly Chain[];
  /** Starts processing without waiting for it. */
  submit(request: SignRequest): void;
  /** Records a request turned away because too many are kept. */
  rejectFull(request: SignRequest): Promise<void>;
}

const reply = (body: object): Reply => ({ content: [{ type: "text", text: JSON.stringify(body) }] });
const toolError = (error: string, message: string): Reply => ({ ...reply({ error, message }), isError: true });

/**
 * Advertises the strict schema but lets every input through: the SDK would otherwise answer
 * with its own text, and callers are promised an `invalid_input` code.
 */
const advertised = <S extends z.ZodType>(schema: S) => ({
  "~standard": { ...schema["~standard"], validate: (value: unknown) => ({ value }) },
});

export function registerTools(server: McpServer, { store, wallet, chains, submit, rejectFull }: ToolDeps): void {
  const register = <S extends z.ZodType>(
    name: string,
    description: string,
    schema: S,
    handler: (input: z.output<S>) => Reply | Promise<Reply>,
  ): void => {
    server.registerTool(name, { description, inputSchema: advertised(schema) }, async (args: unknown) => {
      const parsed = schema.safeParse(args ?? {});
      if (parsed.success) return handler(parsed.data);
      const problems = parsed.error.issues.map((issue) => `${issue.path.join(".") || "input"}: ${issue.message}`);
      return toolError("invalid_input", problems.slice(0, 5).join("; "));
    });
  };

  const accept = async (request: Omit<SignRequest, "id">): Promise<Reply> => {
    const id = store.create();
    if (!id) {
      await rejectFull({ ...request, id: randomUUID() });
      return reply({ status: "refused", reason: "too_many_requests" });
    }
    submit({ ...request, id });
    return reply({ requestId: id, status: "pending" });
  };

  const names = (list: readonly Chain[]) => list.map(({ id, name }) => `${id} (${name})`).join(", ");

  register("ows_get_address", "Get the signing wallet's address for each kind of chain in use.", getAddressInput, () =>
    reply(Object.fromEntries(Object.entries(wallet.addresses).filter(([family]) => chains.some((chain) => chain.family === family)))),
  );

  register(
    "ows_sign_transaction",
    `Request a signature for an unsigned mainnet transaction. Chains: ${names(chains)}. ` +
      "Returns a requestId at once; poll ows_get_result. " +
      "Small transfers and swaps to allowed addresses are signed automatically, anything else asks the user on their computer. " +
      "Nothing is broadcast. On EVM use type 2 (or 1): legacy transactions always ask. " +
      "On Stellar, classic transactions only, expiring within an hour. " +
      "On Solana only the lookup table in the user's rules is accepted.",
    signTransactionInput,
    ({ chain, transaction }) => accept({ kind: "transaction", chain, payload: transaction }),
  );

  register(
    "ows_sign_typed_data",
    "Request a signature for EIP-712 typed data. Always asks the user on their computer. " +
      "Returns a requestId at once; poll ows_get_result.",
    signTypedDataInput,
    ({ chain, typedData }) => accept({ kind: "typed_data", chain, payload: typedData }),
  );

  register(
    "ows_get_result",
    "Get the status of a signing request, waiting up to waitSeconds. While it is pending, call again. " +
      "Results are kept for 10 minutes.",
    getResultInput,
    async ({ requestId, waitSeconds }) => {
      const result = await store.wait(requestId, waitSeconds * 1000);
      if (result === "unknown") return toolError("unknown_request", "No such request, or its result has expired.");
      return reply(result === "pending" ? { requestId, status: "pending" } : { requestId, ...result });
    },
  );
}
