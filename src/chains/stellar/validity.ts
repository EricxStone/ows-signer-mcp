import { SignerKey } from "@stellar/stellar-sdk/base";
import { AssetCode4, AssetCode12, type Transaction as RawTransaction } from "@stellar/stellar-sdk/xdr";

/** An automatic signature must not outlive this, so signatures cannot be saved up for long. */
const MAX_VALID_MS = 60 * 60 * 1000;
const LAST_DATE_MS = 8_640_000_000_000_000n;

export interface Validity {
  askReasons: string[];
  details: [string, string][];
}

const when = <T>(condition: boolean, value: T): T[] => (condition ? [value] : []);

function formatTime(seconds: bigint): string {
  const ms = seconds * 1000n;
  return ms > LAST_DATE_MS ? `never (${seconds})` : `${new Date(Number(ms)).toISOString().slice(0, 19).replace("T", " ")} UTC`;
}

/** Reads the raw conditions: the SDK's transaction leaves out those set to zero, which still take effect. */
export function readValidity({ cond }: RawTransaction, now: number): Validity {
  const v2 = cond.type === "precondV2" ? cond.v2 : undefined;
  const bounds = cond.type === "precondTime" ? cond.timeBounds : v2?.timeBounds;
  const from = bounds?.minTime ?? 0n;
  const until = bounds?.maxTime ?? 0n;
  return {
    askReasons: [
      ...when(until === 0n, "it has no time limit, so it would not expire"),
      ...when(until * 1000n > BigInt(now + MAX_VALID_MS), "it stays valid for more than an hour"),
      ...when(from * 1000n > BigInt(now), "it is not valid yet, so it could be used later"),
      ...when(v2 !== undefined, "it has unusual conditions"),
      ...when((v2?.extraSigners.length ?? 0) > 0, "it needs other signatures as well"),
    ],
    details: [
      ...when<[string, string]>(from !== 0n, ["Valid from", formatTime(from)]),
      ["Valid until", until === 0n ? "never expires" : formatTime(until)],
      ...(v2 ? readConditions(v2) : []),
    ],
  };
}

type Conditions = Extract<RawTransaction["cond"], { type: "precondV2" }>["v2"];

const readConditions = ({ ledgerBounds, minSeqNum, minSeqAge, minSeqLedgerGap, extraSigners }: Conditions): [string, string][] => [
  ...(ledgerBounds ? [["Ledgers", `${ledgerBounds.minLedger} to ${ledgerBounds.maxLedger || "any"}`] as [string, string]] : []),
  ...(minSeqNum != null ? [["Valid from account sequence", String(minSeqNum)] as [string, string]] : []),
  ...when<[string, string]>(BigInt(minSeqAge) !== 0n, ["Minimum sequence age", `${minSeqAge} seconds`]),
  ...when<[string, string]>(minSeqLedgerGap !== 0, ["Minimum ledger gap", String(minSeqLedgerGap)]),
  ...extraSigners.map((key): [string, string] => ["Also needs signer", SignerKey.encodeSignerKey(key)]),
];

/** Stellar itself allows only letters and digits, padded with zero bytes, in the shortest form. */
export function hasOnlyValidAssetCodes(value: unknown): boolean {
  if (value instanceof AssetCode4) return /^[A-Za-z0-9]{1,4}\0*$/.test(Buffer.from(value.value).toString("latin1"));
  if (value instanceof AssetCode12) return /^[A-Za-z0-9]{5,12}\0*$/.test(Buffer.from(value.value).toString("latin1"));
  if (value instanceof Uint8Array || typeof value !== "object" || value === null) return true;
  return Object.values(value).every(hasOnlyValidAssetCodes);
}
