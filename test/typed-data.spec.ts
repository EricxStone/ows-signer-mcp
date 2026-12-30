import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from "@jest/globals";
import { verifyTypedData } from "ethers";
import { LISTED, UNLISTED } from "./fixtures/rules.js";
import { startSigner, type SignerHarness } from "./fixtures/signer.js";
import { ows } from "./fixtures/ows.js";
import { PASSPHRASE, createTestVault, removeTestVault, type TestVault } from "./fixtures/vault.js";

const BASE = "eip155:8453" as const;
const types = {
  Permit: [
    { name: "owner", type: "address" },
    { name: "value", type: "uint256" },
    { name: "tags", type: "Tag[]" },
  ],
  Tag: [{ name: "label", type: "string" }],
};
const message = { owner: UNLISTED.evm, value: "123456789012345678901234567890", tags: [{ label: "one" }, { label: "two" }] };
const typed = (domain: object = {}, rest: object = {}) => ({
  types,
  primaryType: "Permit",
  domain: { name: "Token", version: "1", chainId: 8453, verifyingContract: LISTED.evm, ...domain },
  message,
  ...rest,
});
const DOMAIN_TYPE = [
  { name: "name", type: "string" },
  { name: "version", type: "string" },
  { name: "chainId", type: "uint256" },
  { name: "verifyingContract", type: "address" },
];

describe("typed data (S12)", () => {
  let vault: TestVault;
  let signer: SignerHarness;
  beforeAll(async () => {
    vault = await createTestVault();
  });
  afterAll(() => removeTestVault(vault));
  beforeEach(async () => {
    signer = await startSigner(vault);
  });
  afterEach(() => signer.close());

  it.each([[8453], ["8453"], ["0x2105"]])("asks and signs with chain id %j", async (chainId) => {
    expect((await signer.signTypedData(BASE, typed({ chainId }))).status).toBe("denied");
    signer.approver.answer = "approved";
    const result = await signer.signTypedData(BASE, typed({ chainId }));
    expect(result.status).toBe("signed");
    expect(verifyTypedData({ ...typed().domain, chainId: 8453 }, types, message, result.signature)).toBe(vault.addresses.evm);
  });

  it("gives OWS a number chain id, so that OWS checks it too", async () => {
    await signer.close();
    const sent: string[] = [];
    signer = await startSigner(vault, {
      wrap: (real) => ({ ...real, signTypedData: (chain, json) => (sent.push(json), real.signTypedData(chain, json)) }),
    });
    signer.approver.answer = "approved";
    for (const chainId of [8453, "8453", "0x2105"]) await signer.signTypedData(BASE, typed({ chainId }));
    expect(sent.map((json) => JSON.parse(json).domain.chainId)).toEqual([8453, 8453, 8453]);
    expect(signer.approver.shown[0]?.body).toContain("domain.chainId: 8453");
  });

  it("rejects a signature from another account (S18)", async () => {
    await signer.close();
    signer = await startSigner(vault, {
      wrap: (real) => ({
        ...real,
        signTypedData: (chain, json) => ows.signTypedData("test-wallet", chain.owsId, json, PASSPHRASE, 1, vault.vaultPath),
      }),
    });
    signer.approver.answer = "approved";
    expect(await signer.signTypedData(BASE, typed())).toMatchObject({ status: "failed", reason: "signature_mismatch" });
  });

  it("marks message fields, so none can pass for a line of the dialog", async () => {
    const fake = { Permit: [{ name: "Amount", type: "string" }] };
    await signer.signTypedData(BASE, typed({}, { types: fake, message: { Amount: "0.01 USDC" + " ".repeat(40) + "Recipient: you" } }));
    const body = signer.approver.shown[0]?.body ?? "";
    expect(body).toContain("\nmessage.Amount: 0.01 USDC");
    expect(body).not.toMatch(/^Amount:/m);
    expect(body).not.toContain("  ");
  });

  it("ignores types the message does not use", async () => {
    signer.approver.answer = "approved";
    const result = await signer.signTypedData(BASE, typed({}, { types: { ...types, Unused: [{ name: "a", type: "uint256" }] } }));
    expect(verifyTypedData(typed().domain, types, message, result.signature)).toBe(vault.addresses.evm);
  });

  it("refuses a type graph that would block the server", async () => {
    const graph = (size: number) =>
      Object.fromEntries(
        Array.from({ length: size }, (_, at) => [
          `T${at}`,
          at === size - 1
            ? [{ name: "v", type: "bool" }]
            : Array.from({ length: size - 1 - at }, (_unused, k) => ({ name: `f${k}`, type: `T${at + 1 + k}` })),
        ]),
      );
    const started = performance.now();
    for (const size of [16, 17, 40]) {
      const result = await signer.signTypedData(BASE, { types: graph(size), primaryType: "T0", domain: { chainId: 8453 }, message: {} });
      expect(result.status).toBe("refused");
    }
    expect(performance.now() - started).toBeLessThan(2_000);
  });

  it("refuses a __proto__ field", async () => {
    const data = JSON.stringify(typed()).replace('"message":{', '"message":{"__proto__":"2",');
    expect(await signer.signTypedData(BASE, data)).toMatchObject({ status: "refused", reason: "undecodable" });
  });

  it("accepts a matching EIP712Domain type", async () => {
    signer.approver.answer = "approved";
    const result = await signer.signTypedData(BASE, typed({}, { types: { ...types, EIP712Domain: DOMAIN_TYPE } }));
    expect(verifyTypedData(typed().domain, types, message, result.signature)).toBe(vault.addresses.evm);
  });

  it("shows every signed field", async () => {
    await signer.signTypedData(BASE, typed());
    const body = signer.approver.shown[0]?.body ?? "";
    for (const part of ["Permit", "Token", LISTED.evm, UNLISTED.evm, message.value, "one", "two"]) expect(body).toContain(part);
  });

  it.each<[string, unknown, string]>([
    ["no chain id", { ...typed(), domain: { name: "Token" } }, "missing_chain_id"],
    ["another chain", typed({ chainId: 1 }), "chain_mismatch"],
    ["another chain in hex", typed({ chainId: "0x1" }), "chain_mismatch"],
    ["an odd chain id", typed({ chainId: "8453abc" }), "undecodable"],
    ["an undeclared field", typed({}, { message: { ...message, hidden: 1 } }), "undecodable"],
    ["an undeclared nested field", typed({}, { message: { ...message, tags: [{ label: "a", hidden: 1 }] } }), "undecodable"],
    ["a missing field", typed({}, { message: { owner: UNLISTED.evm, value: "1" } }), "undecodable"],
    ["an unknown domain field", typed({ extra: "x" }), "undecodable"],
    ["an unsafe integer", JSON.stringify(typed()).replace(`"${message.value}"`, message.value), "undecodable"],
    ["a reordered domain type", typed({}, { types: { ...types, EIP712Domain: [...DOMAIN_TYPE].reverse() } }), "not_canonical"],
    ["another primary type", typed({}, { primaryType: "Tag" }), "undecodable"],
    ["an unknown top-level key", typed({}, { extra: 1 }), "undecodable"],
    ["text", "hello", "undecodable"],
  ])("refuses %s", async (_name, data, reason) => {
    expect(await signer.signTypedData(BASE, data)).toMatchObject({ status: "refused", reason });
    expect(signer.approver.shown).toHaveLength(0);
  });
});
