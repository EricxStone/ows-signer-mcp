import { accessSync, constants } from "node:fs";
import { userInfo } from "node:os";
import { createOsascriptApprover } from "./approval/dialog.js";
import type { Approver } from "./approval/types.js";
import { ZENITY, createZenityApprover, hasDisplay } from "./approval/zenity.js";
import { createKeychain, type Keychain } from "./keychain.js";
import { SECRET_TOOL, createKeyring } from "./keyring.js";

const SESSION_NAMES = ["DISPLAY", "WAYLAND_DISPLAY", "XAUTHORITY"] as const;
export const UNSUPPORTED = "This signer runs on macOS and Linux only";
export const missingMessage = (tools: readonly string[]): string =>
  `Install these first: ${tools.join(", ")}. On Debian and Ubuntu they are in the packages zenity and libsecret-tools`;

export interface Platform {
  keychain: Keychain;
  approver: Approver;
  /** Programs that must be installed first. */
  missing: readonly string[];
  hasDisplay: boolean;
}
export interface System {
  name: string;
  home: string;
  env: Readonly<Record<string, string | undefined>>;
  uid: number;
  isInstalled(path: string): boolean;
}

/** The desktop session's own settings and nothing else: others can change what a dialog shows or returns. */
export function sessionEnv(home: string, env: System["env"], uid: number): Record<string, string> {
  const runtime = env.XDG_RUNTIME_DIR ?? `/run/user/${uid}`;
  const session = SESSION_NAMES.flatMap((name) => (env[name] ? [[name, env[name]] as const] : []));
  return {
    HOME: home,
    PATH: "/usr/bin:/bin",
    ...Object.fromEntries(session),
    XDG_RUNTIME_DIR: runtime,
    DBUS_SESSION_BUS_ADDRESS: env.DBUS_SESSION_BUS_ADDRESS ?? `unix:path=${runtime}/bus`,
  };
}

/** Undefined when this system is not supported. */
export function createPlatform({ name, home, env, uid, isInstalled }: System): Platform | undefined {
  if (name === "darwin") {
    return { keychain: createKeychain(home), approver: createOsascriptApprover(home), missing: [], hasDisplay: true };
  }
  if (name !== "linux") return undefined;
  const session = sessionEnv(home, env, uid);
  return {
    keychain: createKeyring(session),
    approver: createZenityApprover(session),
    missing: [ZENITY, SECRET_TOOL].filter((path) => !isInstalled(path)),
    hasDisplay: hasDisplay(session),
  };
}

const isInstalled = (path: string): boolean => {
  try {
    accessSync(path, constants.X_OK);
    return true;
  } catch {
    return false;
  }
};

export const currentPlatform = (home: string): Platform | undefined =>
  createPlatform({ name: process.platform, home, env: process.env, uid: userInfo().uid, isInstalled });
