import { userInfo } from "node:os";
import { join } from "node:path";

export interface SignerPaths {
  home: string;
  vault: string;
  rules: string;
  wallet: string;
  state: string;
}

/** Uses the OS user record: os.homedir() follows HOME, which a caller may control. */
export function signerPaths(): SignerPaths {
  const home = userInfo().homedir;
  const config = join(home, ".config", "ows-signer-mcp");
  return {
    home,
    vault: join(home, ".ows"),
    rules: join(config, "rules.json"),
    wallet: join(config, "wallet.json"),
    state: join(home, ".local", "state", "ows-signer-mcp"),
  };
}
