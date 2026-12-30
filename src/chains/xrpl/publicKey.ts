import { SigningKey, toBeHex } from "ethers";
import { deriveAddress } from "xrpl";

const DER_SEQUENCE = 0x30;
const DER_INTEGER = 0x02;

function readInteger(bytes: Buffer, offset: number): { value: bigint; end: number } {
  const length = bytes[offset + 1];
  if (bytes[offset] !== DER_INTEGER || length === undefined) throw new Error("Invalid DER signature");
  const end = offset + 2 + length;
  if (length === 0 || end > bytes.length) throw new Error("Invalid DER signature");
  return { value: BigInt(`0x${bytes.subarray(offset + 2, end).toString("hex")}`), end };
}

function parseDer(hex: string): { r: string; s: string } {
  const bytes = Buffer.from(hex, "hex");
  if (bytes[0] !== DER_SEQUENCE || bytes[1] !== bytes.length - 2) throw new Error("Invalid DER signature");
  const r = readInteger(bytes, 2);
  const s = readInteger(bytes, r.end);
  if (s.end !== bytes.length) throw new Error("Invalid DER signature");
  return { r: toBeHex(r.value, 32), s: toBeHex(s.value, 32) };
}

/**
 * OWS never returns the XRPL public key, but a transaction must carry it.
 * Recovers both candidates from a signature and keeps the one that owns the address.
 */
export function recoverXrplPublicKey(digest: string, derSignature: string, address: string): string {
  const signature = parseDer(derSignature);
  for (const yParity of [0, 1] as const) {
    const key = SigningKey.recoverPublicKey(digest, { ...signature, yParity });
    const compressed = SigningKey.computePublicKey(key, true).slice(2).toUpperCase();
    if (deriveAddress(compressed) === address) return compressed;
  }
  throw new Error("The signature does not belong to the wallet's XRPL address");
}
