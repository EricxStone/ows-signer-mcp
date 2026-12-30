import { Interface, MaxUint256, sha256 } from "ethers";
import type { Counterparty, Spend } from "../../policy/action.js";

const NATIVE_TOKEN = "0xeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeee";
const REQUEST_ID_HEX = 32; // 16 bytes
const WORD_HEX = 64;
const MAX_SHOWN_TARGETS = 5;

const abi = new Interface([
  "function transfer(address recipient, uint256 amount)",
  "function approve(address spender, uint256 amount)",
  "function fundAndRunMulticall(address token, uint256 amount, (uint8,address,uint256,bytes,bytes)[] calls)",
  "function depositNative(address depositor, bytes32 id)",
  "function depositErc20(address depositor, address token, uint256 amount, bytes32 id)",
]);

export interface EvmCall {
  to: string;
  value: bigint;
  data: string;
}
export interface CallContext {
  usdc: string;
  wallet: string;
}
export interface ClassifiedCall {
  title: string;
  counterparties: Counterparty[];
  spend: Spend[];
  amountUnknown?: boolean;
  askReasons: string[];
  warnings: string[];
  details: [string, string][];
}

const same = (a: string, b: string): boolean => a.toLowerCase() === b.toLowerCase();
const nativeSpend = (value: bigint): Spend[] => (value > 0n ? [{ asset: "native", baseUnits: value }] : []);
const usdcSpend = (baseUnits: bigint): Spend => ({ asset: "usdc", baseUnits });
const when = (condition: boolean, reason: string): string[] => (condition ? [reason] : []);
const carriesNative = (value: bigint): string[] => when(value > 0n, "it also sends native currency");

/** Decodes only the canonical encoding, optionally followed by a tail of an accepted length. */
function decodeCall(name: string, data: string, tails: readonly number[] = [0]): unknown[] | undefined {
  if (!data.startsWith(abi.getFunction(name)?.selector ?? "-")) return undefined;
  try {
    const args = abi.decodeFunctionData(name, data);
    const canonical = abi.encodeFunctionData(name, args);
    const matches = data.startsWith(canonical) && tails.includes(data.length - canonical.length);
    return matches ? [...args] : undefined;
  } catch {
    return undefined;
  }
}

function undecoded({ to, value, data }: EvmCall, reason: string): ClassifiedCall {
  return {
    title: "Contract call",
    counterparties: [{ role: "contract", address: to }],
    spend: nativeSpend(value),
    amountUnknown: true,
    askReasons: [reason],
    warnings: ["UNDECODED calldata: it can move any token this contract may spend, beyond the amount shown"],
    details: [
      ["Selector", data.slice(0, 10)],
      ["Calldata length", `${(data.length - 2) / 2} bytes`],
      ["Calldata SHA-256", sha256(data)],
    ],
  };
}

function classifyUsdc(call: EvmCall): ClassifiedCall {
  const { value, data } = call;
  const transfer = decodeCall("transfer", data, [0, WORD_HEX]) as [string, bigint] | undefined;
  if (transfer) {
    const [recipient, amount] = transfer;
    return {
      title: "Transfer USDC",
      counterparties: [{ role: "recipient", address: recipient }],
      spend: [usdcSpend(amount), ...nativeSpend(value)],
      askReasons: carriesNative(value),
      warnings: [],
      details: [],
    };
  }
  const approve = decodeCall("approve", data) as [string, bigint] | undefined;
  if (approve) {
    const [spender, amount] = approve;
    return {
      title: "Approve USDC spending",
      counterparties: [{ role: "spender", address: spender }],
      spend: [usdcSpend(amount), ...nativeSpend(value)],
      askReasons: carriesNative(value),
      warnings: [
        amount > MaxUint256 / 2n
          ? "UNLIMITED approval: the spender can take all USDC in this wallet, now and later"
          : "This approval lets the spender take the amount at any later time",
      ],
      details: [],
    };
  }
  return undecoded(call, "it is not a plain USDC transfer or approval");
}

function classifyRouter({ to, value }: EvmCall, args: unknown[], usdc: string): ClassifiedCall {
  const [token, amount, calls] = args as [string, bigint, [bigint, string, bigint, string, string][]];
  const isNative = same(token, NATIVE_TOKEN);
  const isUsdc = same(token, usdc);
  const targets = calls.slice(0, MAX_SHOWN_TARGETS).map(([, target]) => target);
  const more = calls.length > targets.length ? ` and ${calls.length - targets.length} more` : "";
  return {
    title: "Router call (fundAndRunMulticall)",
    counterparties: [{ role: "contract", address: to }],
    spend: [...(isUsdc ? [usdcSpend(amount)] : []), ...nativeSpend(value)],
    amountUnknown: !isNative && !isUsdc,
    askReasons: when(!isNative && !isUsdc, "it spends a token other than USDC"),
    warnings: [
      `Its ${calls.length} nested calls and the final recipient are not checked`,
      ...when(!isNative && !isUsdc, `It also spends ${amount} base units of the token below`),
    ],
    details: [
      ["Token", token],
      ["Nested call targets", `${targets.join(", ")}${more}`],
    ],
  };
}

export function classifyCall(call: EvmCall, { usdc, wallet }: CallContext): ClassifiedCall {
  const { to, value, data } = call;
  if (same(to, usdc)) return classifyUsdc(call);

  if (data === "0x" || data.length === 2 + WORD_HEX) {
    return {
      title: "Transfer native currency",
      counterparties: [{ role: "recipient", address: to }],
      spend: [{ asset: "native", baseUnits: value }],
      askReasons: [],
      warnings: [],
      details: data === "0x" ? [] : [["Attached data", data]],
    };
  }

  const router = decodeCall("fundAndRunMulticall", data, [0, REQUEST_ID_HEX]);
  if (router) return classifyRouter(call, router, usdc);

  const native = decodeCall("depositNative", data) as [string, string] | undefined;
  if (native) {
    const [depositor, id] = native;
    return {
      title: "Deposit native currency",
      counterparties: [{ role: "contract", address: to }],
      spend: [{ asset: "native", baseUnits: value }],
      askReasons: when(!same(depositor, wallet), "the depositor is not this wallet"),
      warnings: [],
      details: [["Depositor", depositor], ["Deposit id", id]],
    };
  }

  const erc20 = decodeCall("depositErc20", data) as [string, string, bigint, string] | undefined;
  if (erc20) {
    const [depositor, token, amount, id] = erc20;
    const isUsdc = same(token, usdc);
    return {
      title: "Deposit tokens",
      counterparties: [{ role: "contract", address: to }],
      spend: [...(isUsdc ? [usdcSpend(amount)] : []), ...nativeSpend(value)],
      amountUnknown: !isUsdc,
      askReasons: [
        ...when(!isUsdc, "it spends a token other than USDC"),
        ...when(!same(depositor, wallet), "the depositor is not this wallet"),
        ...carriesNative(value),
      ],
      warnings: when(!isUsdc, `It spends ${amount} base units of the token below`),
      details: [["Token", token], ["Depositor", depositor], ["Deposit id", id]],
    };
  }

  return undecoded(call, "its calldata is not recognised");
}
