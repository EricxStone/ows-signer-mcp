import { address, getAddressEncoder, getProgramDerivedAddress, type Address } from "@solana/kit";

export const SYSTEM_PROGRAM = address("11111111111111111111111111111111");
export const TOKEN_PROGRAM = address("TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA");
export const ASSOCIATED_TOKEN_PROGRAM = address("ATokenGPvbdGVxr1b2hvZbsiqW5xWH25efTNsLJA8knL");
export const COMPUTE_BUDGET_PROGRAM = address("ComputeBudget111111111111111111111111111111");
export const MEMO_PROGRAM = address("MemoSq4gqABAXKb96qnH8TysNcWxMyWCqXgDLGmfcHr");

const DEPOSIT_STATE_SEED = "relay_depository";

/** The associated token account of an owner, under the classic token program. */
export async function tokenAccountOf(owner: string, mint: string): Promise<Address> {
  const encoder = getAddressEncoder();
  const seeds = [owner, TOKEN_PROGRAM, mint].map((value) => encoder.encode(address(value)));
  const [account] = await getProgramDerivedAddress({ programAddress: ASSOCIATED_TOKEN_PROGRAM, seeds });
  return account;
}

export async function depositStateOf(program: string): Promise<Address> {
  const [state] = await getProgramDerivedAddress({ programAddress: address(program), seeds: [DEPOSIT_STATE_SEED] });
  return state;
}
