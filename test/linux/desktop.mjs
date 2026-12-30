// Drives the real zenity, keyring and window system. Needs a throwaway X display with a window
// manager, a private D-Bus session, xdotool and dbus-send. Build first. Never run it in your own
// desktop session: it types keys, and it writes to and locks the keyring.
import assert from "node:assert/strict";
import { execFile, execFileSync } from "node:child_process";
import { test } from "node:test";
import { setTimeout as sleep } from "node:timers/promises";
import { promisify } from "node:util";
import { currentPlatform } from "../../dist/platform.js";

assert.equal(process.env.OWS_THROWAWAY_DESKTOP, "1", "set OWS_THROWAWAY_DESKTOP=1 only in a throwaway desktop");
const run = promisify(execFile);
const { approver, keychain, missing, hasDisplay } = currentPlatform(process.env.HOME);
const TITLE = "OWS signer test";
const token = (byte) => `ows_key_${byte.repeat(32)}`;

async function findWindow() {
  const { stdout } = await run("xdotool", ["search", "--sync", "--onlyvisible", "--name", TITLE], { timeout: 10_000 });
  return stdout.trim().split("\n").at(-1);
}

async function answer(...keys) {
  const asked = approver.ask({ title: TITLE, body: "Chain: Base\nAction: <b>Transfer</b> \\\\n" });
  const id = await findWindow();
  await sleep(700);
  await run("xdotool", ["windowfocus", "--sync", id], { timeout: 5_000 });
  for (const key of keys) {
    await run("xdotool", ["key", key]);
    await sleep(200);
  }
  return asked;
}

test("the tools and a display are found", () => {
  assert.deepEqual(missing, []);
  assert.equal(hasDisplay, true);
});

test("only choosing Approve approves", async () => {
  for (const keys of [["Return"], ["space"], ["Escape"], ["alt+F4"]]) assert.equal(await answer(...keys), "denied", keys[0]);
  assert.equal(await answer("Tab", "Return"), "approved");
});

test("a closed server closes the dialog without approving", async () => {
  const asked = approver.ask({ title: TITLE, body: "x" });
  assert.ok(await findWindow());
  approver.dispose();
  assert.equal(await asked, "error");
});

test("the keyring keeps the token, and a locked keyring is not an empty one", async () => {
  assert.equal(await keychain.read(), undefined);
  await keychain.store(token("ab"));
  await keychain.store(token("cd"));
  assert.equal(await keychain.read(), token("cd"));
  const service = "/org/freedesktop/secrets";
  execFileSync("dbus-send", [
    "--session", "--print-reply", "--dest=org.freedesktop.secrets", service,
    "org.freedesktop.Secret.Service.Lock", `array:objpath:${service}/collection/login`,
  ]);
  const display = process.env.DISPLAY;
  assert.ok(display);
  const reading = keychain.read();
  const refused = assert.rejects(reading, /cannot be read/);
  await sleep(1_500);
  await run("xdotool", ["key", "Escape"]); // the unlock prompt, where one appears
  await refused;
});
