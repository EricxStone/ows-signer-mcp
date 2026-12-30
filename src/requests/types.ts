import type { ChainId } from "../config/chains.js";

export type RefusalReason =
  | "unsupported_chain"
  | "chain_needs_setup"
  | "undecodable"
  | "not_canonical"
  | "already_signed"
  | "chain_mismatch"
  | "unsupported_tx_type"
  | "contract_creation"
  | "wrong_account"
  | "lookup_table"
  | "unsupported_field"
  | "missing_chain_id"
  | "too_large_to_show"
  | "approval_busy"
  | "cooldown"
  | "too_many_requests"
  | "rules_unavailable";
export type FailureReason = "signer_unavailable" | "signature_mismatch" | "log_unavailable";

export interface SignedOutput {
  signedTransaction?: string;
  transactionHash?: string;
  signature?: string;
}
export type Result =
  | ({ status: "signed" } & SignedOutput)
  | { status: "denied"; reason: "denied_by_user" | "dialog_failed" }
  | { status: "expired"; reason: "approval_timeout" }
  | { status: "refused"; reason: RefusalReason }
  | { status: "failed"; reason: FailureReason };

export interface SignRequest {
  id: string;
  kind: "transaction" | "typed_data";
  chain: ChainId;
  payload: string;
}

/** What the log records about a decision, besides the request itself and its status. */
export interface DecisionEntry {
  decision: "auto" | "ask" | "refuse";
  recipient?: string;
  asset?: string;
  amount?: string;
  fee?: string;
  usd?: string;
  why?: string[];
  allowedBy?: "*";
}
export interface Outcome {
  result: Result;
  entry: DecisionEntry;
}
export interface Clock {
  now(): number;
}
