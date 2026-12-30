# ows-signer-mcp

An MCP server for macOS and Linux desktops that lets Claude Code sign small transactions with an [OWS](https://github.com/open-wallet-standard/core) wallet, without giving it the key. Claude Code can run in a Docker sandbox (`sbx`, recommended) or directly on your computer. The server only signs: it never broadcasts.

Each transaction is decoded, then one of three things happens:

- **Signed at once**, when it is a known shape, every address in it is on your allowed list, and it is within your limits.
- **You are asked** in a dialog on your screen showing what it does. Deny is the default, and no answer in 5 minutes means no.
- **Refused**, when it cannot be read or is for another chain or account.

Chains: Ethereum, Optimism, Base, Arbitrum, Solana, XRPL and [Stellar](#stellar). You can [add other EVM chains](#adding-evm-chains). It is meant for mainnets. Assets: the native coin and USDC. Typed data (EIP-712) and legacy EVM transactions always ask.

## Requirements

- Node 22.12 or later
- macOS, or a Linux desktop with glibc, `zenity`, `secret-tool` and an unlocked keyring such as GNOME Keyring. On Debian and Ubuntu: `sudo apt install zenity libsecret-tools`
- Optional: `sbx`, to keep the agent away from your files
- This folder must be **outside every folder the agent can write to**, including folders a sandbox mounts. The server runs with your full permissions, so an agent that can edit it can run code on your computer.

## Set up

1. Install and build:

   ```sh
   npm install
   npm run build
   ```

2. Run setup and answer its questions:

   ```sh
   npm run setup
   ```

   It creates or opens an OWS wallet, writes your rules file, and stores a 30-day token in the macOS Keychain or the Linux keyring. Run it again to renew the token.

3. If the wallet is new, back it up with the command setup prints. That command shows your passphrase and recovery phrase on screen.
4. Send small amounts to the wallet. **Use a wallet made only for this.** Its balance is the most you can lose at any moment. USDC on XRPL and Stellar also needs a trust line, which you approve in a dialog.
5. Register the server, in one of two ways:
   - **With `sbx`:** run the two commands setup prints. Registering makes it available to every sandbox that can attach host servers.
   - **Directly on your computer:** run this in the project where you want it, after reading [Without a sandbox](#without-a-sandbox):

     ```sh
     claude mcp add ows-signer -- node /path/to/ows-signer-mcp/dist/index.js
     ```

A server that is already running keeps its old build and token. With `sbx`, run `sbx mcp unload ows-signer --sandbox NAME`, then `sbx mcp load ows-signer --sandbox NAME`; restarting the sandbox is not enough. Without `sbx`, restart Claude Code.

## Without a sandbox

The signer still helps: the agent gets signatures instead of a key, every request is decoded and checked, and anything unusual asks you. How well it holds against a hijacked agent depends on what else that agent can reach. In an `sbx` sandbox your files are out of reach. Without one they are not, unless you restrict Claude Code:

- The vault (`~/.ows`) together with the token in the Keychain or keyring can unlock the wallet, which skips the rules and the dialog.
- Your rules, the budget file and this project decide what is signed without asking.

Limiting Claude Code to a project folder is not enough by itself: its file rules do not stop every shell command, and its Bash sandbox lets commands read most files by default. Use both, in `~/.claude/settings.json`:

```json
{
  "permissions": {
    "deny": [
      "Read(~/.ows/**)",
      "Edit(~/.ows/**)",
      "Edit(~/.config/ows-signer-mcp/**)",
      "Edit(~/.local/state/ows-signer-mcp/**)",
      "Edit(~/path/to/ows-signer-mcp/**)",
      "Bash(security *)",
      "Bash(secret-tool *)"
    ]
  },
  "sandbox": {
    "enabled": true,
    "failIfUnavailable": true,
    "allowUnsandboxedCommands": false
  }
}
```

Merge this into the settings you have, and check that `sandbox.excludedCommands` is empty. These settings follow the [Claude Code docs](https://code.claude.com/docs/en/sandboxing) but have not been tested with this signer. Hooks and other local MCP servers run outside that sandbox, so one that can read files or run commands can still reach the wallet.

## Linux

The signer has been tested on Debian 12 and 13 in a virtual display with GNOME Keyring, not yet on a real desktop. Windows is not supported, because OWS has no Windows version.

- **Every dialog is refused:** the server may not have been told about your display. Add it when you register: `claude mcp add ows-signer -e DISPLAY="$DISPLAY" -e WAYLAND_DISPLAY="$WAYLAND_DISPLAY" -e XAUTHORITY="$XAUTHORITY" -- node ...`
- **No desktop:** only requests within your rules are signed. The rest are refused, because nobody can be asked.
- **Other keyrings:** only GNOME Keyring has been tested. Unlock yours before you run setup or start the server.
- **Weaker than macOS:** any program you run can read an unlocked keyring, and on X11 it can also click the dialog for you.

## Your rules

Rules are in `~/.config/ows-signer-mcp/rules.json`. Setup writes the file, or you can copy `rules.example.json` there and edit it. Changes apply to the next request.

| Setting | Meaning |
|---|---|
| `allowedAddresses` | One list for each of `evm`, `solana`, `xrpl` and `stellar`. An empty list means every request asks. |
| `limits` | USD limits for signing without asking: amount and network fee per transaction, total per hour, and total until you reset. Setup suggests $1, $1, $10 and $50. There is no maximum, so set them to what you can afford to lose. A request must fit within all four. |
| `chains` | The USDC contract or issuer on each chain, and any EVM chains you added. |
| `solanaLookupTable` | Optional: `address` and all `entries`, in order. Transactions that use any other table are refused. Setup does not ask for it. |

### Adding EVM chains

`npm run setup` asks which EVM chains to add. Polygon, BNB Chain, Avalanche, Unichain and Linea are ready to pick by name. For any other, type its chain id and answer five questions. You can also add it to `rules.json` yourself:

```json
"eip155:137": {
  "name": "Polygon",
  "native": "POL",
  "priceId": "polygon-ecosystem-token",
  "usdc": "0x3c499c542cef5e3811e1192ce70d8cc03d5c3359",
  "usdcDecimals": 6
}
```

`priceId` is the "API ID" on the coin's CoinGecko page. A wrong `priceId` or `usdcDecimals` makes your USD limits wrong, so check both. USDC on BNB Chain has 18 decimals, not 6, and is a token issued by Binance, not by Circle. The signer counts every USDC as $1.

- **Run setup after editing the file by hand.** The token only signs on the chains that were in the file when it was made, and others are refused with `chain_needs_setup`. Then load the server again.
- **Your `evm` address list covers every EVM chain.** A contract at one address may not exist, or may belong to someone else, on another chain. Money sent to it there can be lost.
- To remove a chain, delete its entry and run setup again.

### Stellar

A new rules file has Stellar on. If yours was made before Stellar was supported, `npm run setup` offers to add it. XLM and USDC payments follow your list and limits. Swaps (path payments), trust lines, new accounts and everything else ask. Smart contract calls and fee bumps are refused.

- **The address is not the one a Stellar wallet app makes from your recovery phrase.** OWS has no Stellar support, so the signer uses the wallet's Solana key. To move funds without the signer, run `npm run stellar-secret` in your own terminal and import the key it shows into a Stellar wallet app. That key also controls the wallet's Solana funds.
- **Fund it with a few XLM first.** Stellar locks 1 XLM in every account, plus 0.5 XLM for each trust line.
- A payment is signed without asking only if it expires within an hour and has no other conditions. The dialog shows when each transaction is valid.
- Muxed (`M...`) recipients always ask, and cannot be listed. A transaction from any other source account is refused, and so are old (v0) and already signed envelopes. An operation that acts for another account asks.

**Check every address against a source you trust.** Setup only checks the format. A listed address is allowed as a recipient, as a spender and as a contract to call. A listed Solana program gets the wallet's signature, so it can move everything in the wallet.

`"*"` allows every address of that family, so whoever controls the sandbox can send your funds anywhere, up to the limits. It never covers zero addresses, Solana programs or lookup tables.

## Tools

| Tool | Input | Result |
|---|---|---|
| `ows_get_address` | none | The address for each kind of chain in use |
| `ows_sign_transaction` | `chain`, `transaction` | `requestId` |
| `ows_sign_typed_data` | `chain`, `typedData` | `requestId` |
| `ows_get_result` | `requestId`, `waitSeconds` (0 to 20) | The status, then the signed transaction |

`chain` is `eip155:` and the chain id (`eip155:8453` for Base), `solana:mainnet`, `xrpl:mainnet` or `stellar:mainnet`. Send unsigned transactions: EVM as `0x` hex, Solana as base64 of the full transaction with empty signatures, XRPL as binary-codec hex without `SigningPubKey`, Stellar as base64 XDR of the envelope without signatures. Results are kept for 10 minutes.

## Everything has started asking

You have probably reached your total limit (`totalUsd`). Read `~/.local/state/ows-signer-mcp/decisions.jsonl` first. If every automatic signature in it is yours, run:

```sh
npm run reset-budget
```

## If you suspect misuse

Do not top up the wallet. Signatures already given out stay valid whatever you do to the token, the limits or the server. Run setup with a **new wallet name**. The signer then uses only the new wallet, so to move what is left, import the old wallet's recovery phrase into another wallet app. For Stellar, run `npm run stellar-secret -- OLD_WALLET_NAME` instead. Never fund the old one again.

## After every sbx upgrade

Skip this if you do not use `sbx`.

The design relies on a sandbox being unable to change how this server starts. That was tested on sbx 0.57.0 only. Before using the signer on another version, test again:

1. Register a harmless stdio server that logs its arguments, folder and environment when it starts.
2. From a throwaway sandbox, call the gateway's `mcp-config-set` tool for it with `args`, `command`, `cwd` and `env` values, such as `NODE_OPTIONS`.
3. Force a restart with `sbx mcp unload` and `sbx mcp load`, and again by killing the server.
4. Compare the logs. If anything you set shows up, unload this signer and stop using it.

## Known risks

- A hostile agent can get automatic signatures up to your hourly limit every hour, and up to your total limit before you reset. Higher limits mean a bigger possible loss. The nested calls of a router transaction are not checked, so they can send funds anywhere.
- The limits cover signing, not spending. Signatures can be saved up and sent together later, even after a top-up. EVM signatures do not expire.
- A contract you call can take more than the signed amount if the wallet has already approved it for more. A USDC approval to an allowed address is signed without asking when it is under your amount limit, and stays usable until you revoke it. With `"*"`, that can be any address. Do not approve large amounts, and revoke old approvals.
- With `"*"`, a native transfer that carries 32 bytes of data may be a call to an old contract.
- A deposit without the memo its service needs can be signed and then never credited.
- A deposit is not matched to its order, so an automatic deposit can pay for someone else's order.
- Code you run on this computer, including code a sandbox edited, could change this project or your rules, or read the token. With the vault file, the token can unlock the wallet.
- A Solana lookup table can be extended after you copy it. Transactions that use its new entries are refused.
- Swaps on Ethereum mainnet often ask, because the fee can pass your fee limit ($1 by default).
- On Optimism, Base, Unichain and other rollups that charge one, the fee shown leaves out the L1 data fee, usually cents.
- Deleting the budget file resets the totals.

## Development

```sh
npm test
npm run typecheck
```

Tests use throwaway wallets and made-up addresses, and never open your vault, Keychain or keyring. `test/linux/run.sh` checks the real Linux dialog and keyring in a throwaway desktop session. Its header lists what it needs.

## License

MIT. See [LICENSE](LICENSE).
