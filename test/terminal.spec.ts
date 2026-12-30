import { describe, expect, it } from "@jest/globals";
import { mkdtemp, readFile, readdir, rm, stat, writeFile, mkdir } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { PassThrough } from "node:stream";
import { writePrivateFile } from "../src/cli/setup/files.js";
import { createTerminal } from "../src/cli/setup/terminal.js";

function open() {
  const input = new PassThrough();
  const output = new PassThrough();
  const interrupt = new AbortController();
  const chunks: string[] = [];
  output.on("data", (chunk: Buffer) => chunks.push(chunk.toString()));
  const terminal = createTerminal(interrupt, { input, output });
  return { input, terminal, interrupt, shown: () => chunks.join("") };
}
const tick = () => new Promise((resolve) => setTimeout(resolve, 20));

describe("terminal", () => {
  it("shows a normal answer but never a hidden one", async () => {
    const { input, terminal, shown } = open();
    const name = terminal.ask("Name: ");
    input.write("visible\r");
    expect(await name).toBe("visible");
    const secret = terminal.askHidden("Passphrase: ");
    input.write("top secret\r");
    expect(await secret).toBe("top secret");
    const next = terminal.ask("Next: ");
    input.write("again\r");
    expect(await next).toBe("again");
    for (const part of ["Name: ", "visible", "Passphrase: ", "Next: ", "again"]) expect(shown()).toContain(part);
    expect(shown()).not.toContain("top");
    terminal.close();
  });

  it("keeps lines pasted together, but not as a hidden answer", async () => {
    const { input, terminal } = open();
    const first = terminal.ask("1: ");
    input.write("a\rb\rc\r");
    expect([await first, await terminal.ask("2: ")]).toEqual(["a", "b"]);
    const secret = terminal.askHidden("Passphrase: ");
    await tick();
    input.write("typed\r");
    expect(await secret).toBe("typed");
    terminal.close();
  });

  it.each([["Ctrl-C", "\u0003"], ["Ctrl-D", "\u0004"]])("%s stops a hidden question", async (_name, key) => {
    const { input, terminal, interrupt, shown } = open();
    const secret = terminal.askHidden("Passphrase: ");
    const stopped = expect(secret).rejects.toThrow("Interrupted");
    if (key === "\u0003") input.write("abc");
    input.write(key);
    await stopped;
    expect(interrupt.signal.aborted).toBe(true);
    expect(shown()).not.toContain("abc");
    await expect(terminal.ask("More: ")).rejects.toThrow("Interrupted");
    terminal.close();
  });
});

describe("private files", () => {
  it("replace the old file whole, and leave nothing behind on failure", async () => {
    const root = await mkdtemp(join(tmpdir(), "ows-signer-files-"));
    try {
      const path = join(root, "a.json");
      await writeFile(path, "old");
      const before = await stat(path);
      await writePrivateFile(path, "new");
      expect(await readFile(path, "utf8")).toBe("new");
      expect((await stat(path)).ino).not.toBe(before.ino);

      const blocked = join(root, "directory");
      await mkdir(join(blocked, "child"), { recursive: true });
      await expect(writePrivateFile(blocked, "x")).rejects.toThrow();
      expect((await readdir(root)).sort()).toEqual(["a.json", "directory"]);
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });
});
