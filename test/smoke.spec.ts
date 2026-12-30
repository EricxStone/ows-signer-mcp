import { afterAll, beforeAll, describe, expect, it } from "@jest/globals";
import { createRequire } from "node:module";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Client } from "@modelcontextprotocol/client";
import { InMemoryTransport, McpServer } from "@modelcontextprotocol/server";
import { address } from "@solana/kit";
import { Transaction, recoverAddress } from "ethers";
import { isValidClassicAddress } from "xrpl";
import { z } from "zod";

const ows = createRequire(import.meta.url)(
  "@open-wallet-standard/core",
) as typeof import("@open-wallet-standard/core");

const PASSPHRASE = "throwaway test passphrase";
const HOUR_MS = 3_600_000;

describe("dependencies", () => {
  let vault: string;

  beforeAll(async () => {
    vault = await mkdtemp(join(tmpdir(), "ows-signer-smoke-"));
  });

  afterAll(async () => {
    await rm(vault, { recursive: true, force: true });
  });

  it("loads the Solana, XRPL and schema libraries", () => {
    const systemProgram = "11111111111111111111111111111111";
    expect(address(systemProgram)).toBe(systemProgram);
    expect(isValidClassicAddress("rrrrrrrrrrrrrrrrrrrrrhoLvTp")).toBe(true);
    expect(z.strictObject({}).safeParse({ extra: 1 }).success).toBe(false);
  });

  it("signs with a policy-bound OWS token in a temporary vault", () => {
    const wallet = ows.createWallet("smoke", PASSPHRASE, 12, vault);
    const expiresAt = new Date(Date.now() + HOUR_MS).toISOString();
    ows.createPolicy(
      JSON.stringify({
        id: "smoke-policy",
        name: "smoke policy",
        version: 1,
        created_at: new Date().toISOString(),
        rules: [
          { type: "allowed_chains", chain_ids: ["eip155:8453"] },
          { type: "expires_at", timestamp: expiresAt },
        ],
        action: "deny",
      }),
      vault,
    );
    const { token } = ows.createApiKey(
      "smoke-key",
      [wallet.id],
      ["smoke-policy"],
      PASSPHRASE,
      expiresAt,
      vault,
    );
    const tx = Transaction.from({
      type: 2,
      chainId: 8453,
      nonce: 0,
      gasLimit: 21_000,
      maxFeePerGas: 1,
      maxPriorityFeePerGas: 1,
      to: "0x1111111111111111111111111111111111111111",
      value: 1,
    });

    const { signature } = ows.signTransaction(
      wallet.id,
      "eip155:8453",
      tx.unsignedSerialized,
      token,
      0,
      vault,
    );

    const evm = wallet.accounts.find((a) => a.chainId.startsWith("eip155:"));
    const r = `0x${signature.slice(0, 64)}`;
    const s = `0x${signature.slice(64, 128)}`;
    const yParity = Number.parseInt(signature.slice(128, 130), 16) as 0 | 1;
    expect(token.startsWith("ows_key_")).toBe(true);
    expect(recoverAddress(tx.unsignedHash, { r, s, yParity })).toBe(evm?.address);
  });

  it("serves a tool to an MCP client in memory", async () => {
    const server = new McpServer({ name: "smoke", version: "0.0.0" });
    server.registerTool(
      "echo",
      { description: "test", inputSchema: z.strictObject({ word: z.string() }) },
      async ({ word }) => ({ content: [{ type: "text", text: word }] }),
    );
    const client = new Client({ name: "smoke-client", version: "0.0.0" });
    const [clientSide, serverSide] = InMemoryTransport.createLinkedPair();
    await server.connect(serverSide);
    await client.connect(clientSide);

    const { tools } = await client.listTools();
    expect(tools.map((tool) => tool.name)).toEqual(["echo"]);

    await client.close();
    await server.close();
  });
});
