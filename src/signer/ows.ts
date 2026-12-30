import type { Chain } from "../config/chains.js";
import { ows } from "./sdk.js";

const ACCOUNT_INDEX = 0;

export interface RawSignature {
  /** Hex without 0x. */
  signature: string;
  recoveryId?: number;
}
/** The only two OWS signing calls this project uses. */
export interface Signer {
  signTransaction(chain: Chain, hex: string): RawSignature;
  signTypedData(chain: Chain, json: string): RawSignature;
}
export class SignatureMismatchError extends Error {}

export const createOwsSigner = (wallet: string, token: string, vaultPath: string): Signer => ({
  signTransaction: (chain, hex) => ows.signTransaction(wallet, chain.owsId, hex, token, ACCOUNT_INDEX, vaultPath),
  signTypedData: (chain, json) => ows.signTypedData(wallet, chain.owsId, json, token, ACCOUNT_INDEX, vaultPath),
});
