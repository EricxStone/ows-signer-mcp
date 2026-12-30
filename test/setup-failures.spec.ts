import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from "@jest/globals";
import { writeFile } from "node:fs/promises";
import { join } from "node:path";
import { readRules } from "../src/config/rules.js";
import { UNLISTED, rulesFile } from "./fixtures/rules.js";
import type { Answers } from "./fixtures/setup.js";
import { KEEP_LIMITS, NOTHING, OPEN, setupHarness, walletTemplate, type SetupHarness } from "./fixtures/setupHarness.js";

const expectOneLiveKey = ({ liveKeys }: SetupHarness) => {
  const { live, held } = liveKeys();
  expect(live).toEqual(held);
};

describe("setup after an earlier successful run", () => {
  let template: SetupHarness;
  let h: SetupHarness;
  let before: string | undefined;
  beforeAll(async () => {
    template = await walletTemplate();
    await template.writeRules(rulesFile());
    expect((await template.run([...OPEN, ...NOTHING, "yes"])).code).toBe(0);
    before = await template.text(template.paths.wallet);
  });
  afterAll(() => template.close());
  beforeEach(async () => {
    h = await setupHarness({ root: template.root, stored: template.security.stored });
  });
  afterEach(() => h.close());

  describe("failures (S31)", () => {
    const ALL: Answers = [...OPEN, "", UNLISTED.evm, "", "", "", "", ...KEEP_LIMITS, "yes", "yes"];
    const expectWhole = async () => {
      await expect(readRules(h.paths.rules)).resolves.toBeDefined();
      expect(await h.text(h.paths.wallet)).toBe(before);
      expect((await h.configFiles()).sort()).toEqual(["rules.json", "wallet.json"]);
      expectOneLiveKey(h);
    };

    it.each(["hasWallet", "opensWith", "describe", "createPolicy", "createKey"] as const)("an error in %s", async (step) => {
      expect((await h.run(ALL, { faults: { [step]: "error" } })).code).toBe(1);
      await expectWhole();
    });

    it.each(["hasWallet", "opensWith", "describe", "createPolicy", "createKey", "setupKeys"] as const)(
      "an interrupt during %s",
      async (step) => {
        const { code } = await h.run(ALL, { faults: { [step]: "interrupt" } });
        expect(code).toBe(1);
        await expectWhole();
      },
    );

    it.each(ALL.map((_answer, index) => index))("an interrupt at question %i", async (interruptAt) => {
      expect((await h.run(ALL, { interruptAt })).code).toBe(1);
      await expectWhole();
    });

    it("a Keychain that stores nothing", async () => {
      h.security.broken = true;
      const result = await h.run(ALL);
      expect(result.code).toBe(1);
      expect(result.output).toContain("Keychain");
      await expectWhole();
    });

    it("a locked Keychain keeps the key that was working", async () => {
      const working = h.keys();
      h.security.locked = true;
      const result = await h.run(ALL);
      expect(result.code).toBe(1);
      expect(result.output).toContain("cannot be read");
      expect(h.keys()).toEqual(working);
      h.security.locked = false;
      expectOneLiveKey(h);
    });

    it("a locked store that looks empty keeps the key that was working", async () => {
      const working = h.keys();
      h.security.hidden = true;
      expect((await h.run(ALL)).code).toBe(1);
      expect(h.keys()).toEqual(working);
      h.security.hidden = false;
      expectOneLiveKey(h);
    });

    it("a wallet file that cannot be written keeps the key the Keychain holds", async () => {
      const blocked = join(h.root, "file", "wallet.json");
      await writeFile(join(h.root, "file"), "");
      const old = h.security.stored;
      const result = await h.run(ALL, { paths: { ...h.paths, wallet: blocked } });
      expect(result.code).toBe(1);
      expect(result.output).toContain("The Keychain already holds the new token");
      expect(h.security.stored).not.toBe(old);
      expectOneLiveKey(h);
    });

    it("a failed revoke is named and repaired by the next run", async () => {
      const [old] = h.keys();
      const result = await h.run(ALL, { faults: { revoke: "error" } });
      expect(result.code).toBe(1);
      expect(result.output).toContain(old?.id ?? "no key");
      expect(h.keys()).toHaveLength(2);
      expect((await h.run([...OPEN, ...NOTHING, "yes"])).code).toBe(0);
      expectOneLiveKey(h);
    });
  });
});
