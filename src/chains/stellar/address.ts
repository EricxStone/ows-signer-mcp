import { address, getAddressEncoder } from "@solana/kit";
import { StrKey } from "@stellar/stellar-sdk/base";

/** OWS has no Stellar account, so the wallet's Solana key signs for Stellar. Both are Ed25519. */
export const stellarAddressOf = (solanaAddress: string): string =>
  StrKey.encodeEd25519PublicKey(new Uint8Array(getAddressEncoder().encode(address(solanaAddress))));
