import type { Chain, Family } from "../config/chains.js";
import type { Rules } from "../config/rules.js";
import type { WalletConfig } from "../config/wallet.js";
import type { RefusalReason, SignedOutput } from "../requests/types.js";
import type { Signer } from "../signer/ows.js";

/** A "program" gets the wallet's signature, so "*" never covers it. */
export interface Counterparty {
  role: "recipient" | "spender" | "contract" | "vault" | "program";
  address: string;
}
export interface Spend {
  asset: "native" | "usdc";
  baseUnits: bigint;
}
export interface Money {
  spend: readonly Spend[];
  /** Highest possible network fee, in native base units. */
  fee: bigint;
}

/** What a decoder understood. The policy knows nothing about chain formats. */
export interface DecodedAction {
  title: string;
  counterparties: readonly Counterparty[];
  /** Shown instead of the counterparties when there are several transfers, to keep each amount with its recipient. */
  steps?: readonly (readonly [label: string, value: string])[];
  /** True when it may move more than `money` says. */
  amountUnknown?: boolean;
  /** null for signatures that are not transactions. */
  money: Money | null;
  /** Why this can never be automatic. Empty when it is exactly one of the automatic shapes. */
  askReasons: readonly string[];
  warnings: readonly string[];
  details: readonly (readonly [label: string, value: string])[];
}

export type Decoded =
  | { refuse: RefusalReason }
  | { action: DecodedAction; sign(signer: Signer): SignedOutput | Promise<SignedOutput> };

export interface DecodeContext {
  chain: Chain;
  rules: Rules;
  wallet: WalletConfig;
  /** Milliseconds since 1970. */
  now: number;
}
export type Decoder = (payload: string, context: DecodeContext) => Promise<Decoded>;
export interface Decoders {
  transaction: Readonly<Record<Family, Decoder>>;
  typedData: Decoder;
}
