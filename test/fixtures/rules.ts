type BuiltInId = `eip155:${1 | 10 | 8453 | 42161}` | "solana:mainnet" | "xrpl:mainnet" | "stellar:mainnet";

/** Made-up addresses. No Squid or Relay address belongs in this repository. */
export const LISTED = {
  evm: "0x1111111111111111111111111111111111111111",
  solana: "8qbHbw2BbbTHBW1sbeqakYXVKRQM8Ne7pLK7m6CVfeR",
  xrpl: "rHb9CJAWyB4rj91VRWn96DkukG4bwdtyTh",
  stellar: "GAIRCEIRCEIRCEIRCEIRCEIRCEIRCEIRCEIRCEIRCEIRCEIRCEIRCF6M",
} as const;

export const UNLISTED = {
  evm: "0x2222222222222222222222222222222222222222",
  solana: "CktRuQ2mttgRGkXJtyksdKHjUdc2C4TgDzyB98oEzy8",
  xrpl: "rPT1Sjq2YGrBMTttX4GZHjKu9dyfzbpAYe",
  stellar: "GARCEIRCEIRCEIRCEIRCEIRCEIRCEIRCEIRCEIRCEIRCEIRCEIRCFRVX",
} as const;

const USDC_EVM = "0x3333333333333333333333333333333333333333";

export const chainSettings: Record<BuiltInId, { usdc: unknown }> = {
  "eip155:1": { usdc: USDC_EVM },
  "eip155:10": { usdc: USDC_EVM },
  "eip155:8453": { usdc: USDC_EVM },
  "eip155:42161": { usdc: USDC_EVM },
  "solana:mainnet": { usdc: "GgBaCs3NCBuZN12kCJgAW63ydqohFkHEdfdEXBPzLHq" },
  "xrpl:mainnet": {
    usdc: {
      currency: "5553444300000000000000000000000000000000",
      issuer: "rrrrrrrrrrrrrrrrrrrrBZbvji",
    },
  },
  "stellar:mainnet": {
    usdc: { code: "USDC", issuer: "GAZTGMZTGMZTGMZTGMZTGMZTGMZTGMZTGMZTGMZTGMZTGMZTGMZTHCM6" },
  },
};

/** An added chain whose USDC has 18 decimals, as on BNB Chain. */
export const ADDED_CHAIN = "eip155:56";
export const addedChain = { name: "Some Chain", native: "XYZ", priceId: "some-coin", usdc: USDC_EVM, usdcDecimals: 18 };

export const rulesFile = (overrides: Record<string, unknown> = {}) => ({
  version: 1,
  chains: chainSettings,
  limits: { amountUsd: "1", feeUsd: "1", hourUsd: "10", totalUsd: "50" },
  allowedAddresses: {
    evm: [LISTED.evm],
    solana: [LISTED.solana],
    xrpl: [LISTED.xrpl],
    stellar: [LISTED.stellar],
  },
  ...overrides,
});
