import { describe, expect, it } from "@jest/globals";
import { createZenityApprover } from "../src/approval/zenity.js";
import type { DialogOutcome, RunDialog } from "../src/approval/runDialog.js";
import { createKeyring } from "../src/keyring.js";
import { createPlatform, sessionEnv } from "../src/platform.js";
import type { SecretRun } from "../src/secretCommand.js";

const TOKEN = `ows_key_${"ab".repeat(32)}`;
const ENV = { HOME: "/home/someone", PATH: "/usr/bin:/bin", DISPLAY: ":0" };

describe("zenity dialog", () => {
  const ask = async (outcome: Partial<DialogOutcome>, env: Record<string, string> = ENV) => {
    const calls: Parameters<RunDialog>[] = [];
    const approver = createZenityApprover(env, async (...args) => {
      calls.push(args);
      return { code: 0, stdout: "", stderr: "", ...outcome };
    });
    return { answer: await approver.ask({ title: "Sign?", body: "--help <b>x</b>" }), calls };
  };

  it("makes Deny the default button, shows plain text and gives up after 300 s", async () => {
    const { calls } = await ask({});
    const [file, args, env] = calls[0] ?? [];
    expect(file).toBe("/usr/bin/zenity");
    expect(args).toEqual(
      expect.arrayContaining(["--info", "--no-markup", "--ok-label=Deny", "--extra-button=Approve", "--timeout=300"]),
    );
    expect(args).toContain("--title=Sign?");
    expect(args).toContain("--text=--help <b>x</b>");
    expect(env).toEqual(ENV);
  });

  it.each<[Partial<DialogOutcome>, string]>([
    [{ code: 1, stdout: "Approve\n" }, "approved"],
    [{ code: 0 }, "denied"],
    [{ code: 1 }, "denied"],
    [{ code: 5 }, "timeout"],
    [{ code: 0, stdout: "Approve\n" }, "error"],
    [{ code: 5, stdout: "Approve\n" }, "error"],
    [{ code: 1, stdout: "Approve\nmore\n" }, "error"],
    [{ code: 1, stderr: "Gtk-WARNING: cannot open display: :0" }, "error"],
    [{ code: 1, stderr: "Failed to open display" }, "error"],
    [{ code: null }, "error"],
    [{ code: null, stdout: "Approve\n" }, "error"],
    [{ code: 127 }, "error"],
  ])("reads %j as %s", async (outcome, expected) => {
    expect((await ask(outcome)).answer).toBe(expected);
  });

  it("does not start without a display", async () => {
    const { answer, calls } = await ask({ code: 1, stdout: "Approve\n" }, { PATH: "/usr/bin" });
    expect(answer).toBe("error");
    expect(calls).toEqual([]);
  });

  it("starts on Wayland alone", async () => {
    expect((await ask({ code: 1, stdout: "Approve\n" }, { WAYLAND_DISPLAY: "wayland-0" })).answer).toBe("approved");
  });
});

describe("keyring", () => {
  const start = (answers: Record<string, { code: number | null; stdout: string }>) => {
    const runs: SecretRun[] = [];
    const keyring = createKeyring(ENV, async (run) => {
      runs.push(run);
      return answers[run.args[0] ?? ""] ?? { code: 0, stdout: "" };
    });
    return { keyring, runs };
  };

  it("reads the token", async () => {
    const { keyring, runs } = start({ lookup: { code: 0, stdout: TOKEN } });
    expect(await keyring.read()).toBe(TOKEN);
    expect(runs[0]).toEqual({ args: ["lookup", "service", "ows-signer-mcp", "account", "ows-token"], env: ENV, input: "" });
  });

  it("reports no token only when a search finds nothing", async () => {
    const { keyring } = start({ lookup: { code: 1, stdout: "" }, search: { code: 0, stdout: "" } });
    expect(await keyring.read()).toBeUndefined();
  });

  it.each([
    ["a locked keyring", { code: 0, stdout: "[/1]\nlabel = OWS signer token\n" }],
    ["no keyring service", { code: 1, stdout: "" }],
    ["a killed search", { code: null, stdout: "" }],
  ])("throws for %s", async (_name, search) => {
    await expect(start({ lookup: { code: 1, stdout: "" }, search }).keyring.read()).rejects.toThrow("cannot be read");
  });

  it("stores through standard input and reads it back", async () => {
    const { keyring, runs } = start({ lookup: { code: 0, stdout: TOKEN } });
    await keyring.store(TOKEN);
    expect(runs[0]?.input).toBe(TOKEN);
    expect(runs.flatMap(({ args }) => args).join(" ")).not.toContain(TOKEN);
  });

  it("throws when the token was not stored, and refuses an unexpected token", async () => {
    const { keyring, runs } = start({ lookup: { code: 0, stdout: "older" } });
    await expect(keyring.store(TOKEN)).rejects.toThrow("did not store");
    const before = runs.length;
    await expect(keyring.store("x")).rejects.toThrow("unexpected format");
    expect(runs).toHaveLength(before);
  });
});

describe("platform", () => {
  it("passes on only the desktop session's settings", () => {
    const env = { DISPLAY: ":1", LD_PRELOAD: "/x", ZENITY_CANCEL: "0", GTK_MODULES: "y", XDG_RUNTIME_DIR: "/run/user/7" };
    expect(sessionEnv("/home/a", env, 7)).toEqual({
      HOME: "/home/a",
      PATH: "/usr/bin:/bin",
      DISPLAY: ":1",
      XDG_RUNTIME_DIR: "/run/user/7",
      DBUS_SESSION_BUS_ADDRESS: "unix:path=/run/user/7/bus",
    });
    expect(sessionEnv("/home/a", {}, 9).XDG_RUNTIME_DIR).toBe("/run/user/9");
  });

  it("knows macOS and Linux only", () => {
    const system = { home: "/home/a", env: {}, uid: 1, isInstalled: () => false };
    expect(createPlatform({ ...system, name: "win32" })).toBeUndefined();
    expect(createPlatform({ ...system, name: "darwin" })).toMatchObject({ keychain: { place: "Keychain" }, missing: [] });
    const linux = createPlatform({ ...system, name: "linux" });
    expect(linux).toMatchObject({ keychain: { place: "keyring" }, hasDisplay: false });
    expect(linux?.missing).toEqual(["/usr/bin/zenity", "/usr/bin/secret-tool"]);
    expect(createPlatform({ ...system, name: "linux", isInstalled: () => true })?.missing).toEqual([]);
  });
});
