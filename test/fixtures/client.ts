import { Client } from "@modelcontextprotocol/client";
import { InMemoryTransport, type McpServer } from "@modelcontextprotocol/server";

export interface ToolReply {
  isError: boolean;
  body: Record<string, any>;
}

export interface TestClient {
  call(name: string, args?: Record<string, unknown>): Promise<ToolReply>;
  result(requestId: string, waitSeconds?: number): Promise<Record<string, any>>;
  toolNames(): Promise<string[]>;
  close(): Promise<void>;
}

export async function connect(server: McpServer): Promise<TestClient> {
  const client = new Client({ name: "test", version: "0" });
  const [clientSide, serverSide] = InMemoryTransport.createLinkedPair();
  await server.connect(serverSide);
  await client.connect(clientSide);

  const call = async (name: string, args: Record<string, unknown> = {}): Promise<ToolReply> => {
    const reply = await client.callTool({ name, arguments: args });
    const [first] = reply.content as { type: string; text: string }[];
    return { isError: reply.isError === true, body: JSON.parse(first?.text ?? "{}") };
  };
  return {
    call,
    result: async (requestId, waitSeconds = 5) =>
      (await call("ows_get_result", { requestId, waitSeconds })).body,
    toolNames: async () => (await client.listTools()).tools.map((tool) => tool.name),
    close: async () => {
      await client.close();
      await server.close();
    },
  };
}
