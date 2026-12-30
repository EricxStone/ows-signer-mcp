const ESM_ONLY_PACKAGES = "node_modules/(@noble|@scure)/";

export default {
  testEnvironment: "node",
  testMatch: ["<rootDir>/test/**/*.spec.ts"],
  extensionsToTreatAsEsm: [".ts"],
  moduleNameMapper: { "^(\\.{1,2}/.*)\\.js$": "$1" },
  transform: {
    "^.+\\.ts$": ["ts-jest", { useESM: true }],
    [`${ESM_ONLY_PACKAGES}.+\\.js$`]: "<rootDir>/test/support/esm-dependency-transform.cjs",
  },
  transformIgnorePatterns: [`/node_modules/(?!(.+/)?${ESM_ONLY_PACKAGES}|(@noble|@scure)/)`],
  collectCoverageFrom: ["src/**/*.ts"],
};
