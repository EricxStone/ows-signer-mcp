import { createHmac } from "node:crypto";
import { Keypair } from "@stellar/stellar-sdk/base";
import { Mnemonic, getBytes } from "ethers";

const HARDENED = 0x80000000;
/** The path OWS uses for Solana, not the usual Stellar one. */
const PATH = [44, 501, 0, 0] as const;

const hmac = (key: Uint8Array | string, data: Uint8Array): Buffer => createHmac("sha512", key).update(data).digest();

/** Derives the key the signer uses on Stellar from the recovery phrase (SLIP-0010, Ed25519). */
export function stellarKeyFrom(recoveryPhrase: string): Keypair {
  const seed = getBytes(Mnemonic.fromPhrase(recoveryPhrase.trim()).computeSeed());
  const node = PATH.reduce((parent, index) => {
    const position = Buffer.alloc(4);
    position.writeUInt32BE(index + HARDENED);
    return hmac(parent.subarray(32), Buffer.concat([Buffer.alloc(1), parent.subarray(0, 32), position]));
  }, hmac("ed25519 seed", seed));
  return Keypair.fromRawEd25519Seed(new Uint8Array(node.subarray(0, 32)));
}
