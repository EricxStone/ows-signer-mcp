import { describe, expect, it } from "@jest/globals";
import { createOsascriptApprover } from "../src/approval/dialog.js";
import type { RunDialog } from "../src/approval/runDialog.js";
import { createCoinGeckoPrices } from "../src/policy/price.js";
import { fakeClock } from "./fixtures/clock.js";

const APPROVE = "button returned:Approve, gave up:false\n";

describe("osascript dialog (S13)", () => {
  const ask = async (outcome: Awaited<ReturnType<RunDialog>>) => {
    const calls: Parameters<RunDialog>[] = [];
    const approver = createOsascriptApprover("/Users/someone", async (...args) => {
      calls.push(args);
      return outcome;
    });
    return { answer: await approver.ask({ title: "Sign?", body: 'say "hi" & quit' }), calls };
  };

  it("passes text as argv, denies by default and gives up after 300 s", async () => {
    const { calls } = await ask({ code: 0, stdout: APPROVE, stderr: "" });
    const [file, args, env] = calls[0] ?? [];
    expect(file).toBe("/usr/bin/osascript");
    expect(args?.slice(-2)).toEqual(['say "hi" & quit', "Sign?"]);
    const script = args?.slice(0, -2).join("\n") ?? "";
    expect(script).toContain('default button "Deny"');
    expect(script).toContain('cancel button "Deny"');
    expect(script).toContain("giving up after 300");
    expect(script).not.toContain("hi");
    expect(env).toEqual({ HOME: "/Users/someone", PATH: "/usr/bin:/bin" });
  });

  it.each([
    [{ code: 0, stdout: APPROVE, stderr: "" }, "approved"],
    [{ code: 0, stdout: "button returned:Approve, gave up:true\n", stderr: "" }, "timeout"],
    [{ code: 0, stdout: "button returned:, gave up:true\n", stderr: "" }, "timeout"],
    [{ code: 0, stdout: "button returned:Deny, gave up:false\n", stderr: "" }, "denied"],
    [{ code: 1, stdout: "", stderr: "execution error: User cancelled. (-128)\n" }, "denied"],
    [{ code: 1, stdout: APPROVE, stderr: "" }, "error"],
    [{ code: 0, stdout: "", stderr: "" }, "error"],
    [{ code: null, stdout: "", stderr: "" }, "error"],
  ] as const)("reads %j as %s", async (outcome, expected) => {
    expect((await ask(outcome)).answer).toBe(expected);
  });
});

describe("CoinGecko prices", () => {
  const clock = fakeClock();
  const seconds = clock.now() / 1000;
  const body = {
    ethereum: { usd: 2516.123456789, last_updated_at: seconds },
    solana: { usd: 0.1, last_updated_at: seconds },
    ripple: { usd: 2, last_updated_at: seconds },
  };
  const source = (respond: () => Response) => {
    const urls: string[] = [];
    const prices = createCoinGeckoPrices(clock, async (url) => {
      urls.push(String(url));
      return respond();
    });
    return { prices, urls };
  };

  it("reads all three with one request and caches for a minute", async () => {
    const { prices, urls } = source(() => Response.json(body));
    const eth = await prices.get("ETH");
    expect(eth.asOf).toBe(clock.now());
    expect(eth.usdE9 - 2_516_123_456_789n).toBeGreaterThanOrEqual(0n);
    expect(eth.usdE9 - 2_516_123_456_789n).toBeLessThanOrEqual(1n);
    expect((await prices.get("XRP")).usdE9).toBe(2_000_000_000n);
    expect(urls).toHaveLength(1);
    expect(new URL(urls[0] ?? "").hostname).toBe("api.coingecko.com");
    clock.advance(60_000);
    await prices.get("SOL");
    expect(urls).toHaveLength(2);
  });

  it.each<[string, () => Response]>([
    ["an error status", () => new Response("no", { status: 429 })],
    ["a missing coin", () => Response.json({ ethereum: body.ethereum })],
    ["a text price", () => Response.json({ ...body, ripple: { usd: "2", last_updated_at: 1 } })],
    ["broken JSON", () => new Response("{")],
  ])("fails on %s", async (_name, respond) => {
    await expect(source(respond).prices.get("XRP")).rejects.toThrow();
  });
});
