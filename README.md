# pi-quota-bar

A [Pi](https://github.com/earendil-works/pi) extension that shows how much usage quota is left for Claude Code, Gemini App, Antigravity and OpenAI (the Codex limits of a ChatGPT plan). In Pi Web it draws one ring per provider next to the `timeline` / `reports` buttons at the bottom of the page. A ring shows the remaining share of the tightest reported limit. Hover over a ring or focus it to see every limit (5-hour, weekly and per-model windows), a bar for each, the time until it resets and how long ago the data was fetched. Click or tap to pin the panel; select the same ring again or click outside to close it. In the terminal, and in Pi Web tabs where the ring script is not running, the status line shows one line such as `Quota: Claude 46% · Gemini 60% · Antigravity 23% · OpenAI 66%`.

A ring turns yellow at 25% or less and red at 10% or less, and fades when its data is older than `staleAfterSec` or could not be refreshed.

<img src="https://raw.githubusercontent.com/MINTY1st/pi-quota-bar/main/docs/claude-code.png" alt="Pi Web's status bar with three rings at the bottom right; hovering the Claude ring opens a panel showing a bar and the time until reset for each limit" width="400"> <img src="https://raw.githubusercontent.com/MINTY1st/pi-quota-bar/main/docs/antigravity.png" alt="The panel of the Antigravity ring: Gemini and Claude/GPT limits for 5 hours and a week; the Claude/GPT weekly bar is yellow at 22%" width="400">

The panels of Claude Code and Antigravity in Pi Web. The yellow arc on the Antigravity ring is its weekly Claude/GPT limit, at 22%.

## Install

```sh
pi install npm:@minty1st/pi-quota-bar
```

Or from git:

```sh
pi install git:github.com/MINTY1st/pi-quota-bar
```

Then run `/reload` in Pi (or start a new session). Providers that are not installed or not signed in are skipped. When you update from an older version, restart Pi (or Pi Web) instead: the fetcher is shared by the whole process and survives `/reload`, so a new provider appears only after a restart.

## Providers

| Provider | Needs | How it is read | When it updates |
|---|---|---|---|
| Claude Code | [`pi-claude-code-tui`](https://www.npmjs.com/package/@minty1st/pi-claude-code-tui) in TUI mode | Claude Code passes `rate_limits` to its status line command. This extension sets that command to its own sink (`src/providers/statusline-sink.mjs`), which copies only the numbers to a state file. | After each response (the limits appear after the first response of a session) |
| Gemini App | [`pi-gemini-app`](https://www.npmjs.com/package/pi-gemini-app), signed in with `/login gemini-app` | Calls the same quota function as `/gemini-quota`, with the token that Pi already holds | Every `refreshIntervalSec` (default 5 minutes) |
| Antigravity | The `agy` command, signed in | Runs `agy usage --json` (no shell) | Every `refreshIntervalSec` |
| OpenAI | Pi signed in to ChatGPT with `/login openai-codex` (Plus, Pro, Business and so on) | Sends one `GET https://chatgpt.com/backend-api/wham/usage` with the token that Pi already holds, the request that Codex CLI makes for `/status`. Shows the 5-hour and weekly Codex limits, and per-model limits when ChatGPT reports them | Every `refreshIntervalSec` |

### Claude Code status line

When the extension loads and `PI_CLAUDE_CODE_STATUS_LINE_COMMAND` is not set, it sets it to `"<node>" "<sink>"`. `pi-claude-code-tui` passes that command to Claude Code. The sink prints nothing and always exits with 0, so it does not disturb the TUI.

If you already use your own status line (`PI_CLAUDE_CODE_STATUS_LINE_COMMAND` is set, or `PI_CLAUDE_CODE_STATUS_LINE_INHERIT` is on), the extension leaves it alone and `/quota` shows a note. To collect Claude Code usage as well, pipe the same input to the sink from your command:

```sh
#!/bin/sh
input=$(cat)
printf '%s' "$input" | node /path/to/pi-quota-bar/src/providers/statusline-sink.mjs
printf '%s' "$input" | your-own-status-line
```

Set `claudeCode.autoStatusLine` to `false` to stop the automatic setting.

### Fable weekly limit (estimate)

After a successful Fable response, look for **Fable week (estimate)** (`Fable週（推定）` in Japanese) in `/quota` or the Claude ring's panel. It also appears in the `Quota details` table when that widget is visible. This requires a version of `pi-claude-code-tui` that includes the scoped weekly diagnostic in TUI responses. The estimate never affects the ring or the one-line summary.

**Why an estimate?** In one comparison on one account at one point in time, the usage and reset values from the `7d_oi` response headers matched the Fable row in Claude Code 2.1.337's `/usage`, distinct from the overall week. This was not independent confirmation: we could not tell whether `/usage` fetched fresh data or used a local copy. These headers are undocumented. Their model, units and availability may change.

- Only a new Fable response updates the estimate. It reflects usage at the start of the response, so usage during the turn or in another app or device may not appear until the next Fable response.
- A missing or invalid diagnostic on a successful Fable response clears the estimate rather than showing 0%. The row also requires current Claude status line data and a matching configuration directory. If the source reports a Fable weekly limit directly, that limit takes precedence.
- Refreshes drop the row at reset or once the observation is older than `staleAfterSec` (default 30 minutes). If Pi stops refreshing, an open tab's panel can retain it for `staleAfterSec` after the last Claude check, up to about twice `staleAfterSec` from observation. The CLI's `show` without `--refresh` omits the estimate because it is not stored in `snapshot.json`.
- This feature adds no network request, `/usage` command, background process or read of credentials, Claude Code settings or caches. It uses only one diagnostic from Pi's response message. See [Privacy and security](#privacy-and-security) for local storage and account isolation.

## Pi Web

At session start, the extension adds a script to [Pi Web](https://www.npmjs.com/package/@agegr/pi-web)'s `layout-*.js` chunk on disk between `/* pi-quota-bar:start */` and `/* pi-quota-bar:end */`. It sends a short summary under `command:/quota` and a table of limits in a `Quota details` widget (`残量の内訳` when `locale` is `"ja"`). The script uses the table to draw the rings and their popovers.

- **Current script:** Once it draws the rings, you see only the rings for quota. The script hides the summary button, the `Quota details` button and its open table, including from assistive technology. The rings keep their accessible labels. Use a ring's popover or `/quota` to read the limits.
- **Unpatched tab or fallback:** If the tab has no script or cannot draw rings, you see the summary button and, when the table is available, `Quota details`. The table starts collapsed because it has at least four lines. Select its button to open or close it.
- **Older script:** A tab still running the 0.2.1 script can show both rings and `Quota details`. If an older script cannot parse the table, it shows the summary instead of rings. A table left open in an old tab stays open until you close it or reload the tab.

**After an update, reload without cache (`Ctrl+Shift+R`)** to pick up the current script. An ordinary reload can reuse an older or unpatched chunk: Pi Web serves `/_next/static/chunks/app/layout-*.js` with `Cache-Control: public, max-age=31536000, immutable`, and its Service Worker (`sw.js`) caches `/_next/static/` cache-first.

- `/quota web remove` removes the script from disk; `/quota web status` checks whether the script block is installed in `layout-*.js` on disk (not whether an already-open browser tab has loaded it).
- Updating Pi Web replaces the chunk on disk and drops the script. The next session adds it again; already-open tabs keep running the code they loaded.
- It can be used together with [`pi-todo-timeline`](https://www.npmjs.com/package/@minty1st/pi-todo-timeline), which adds its own script to the same chunk. Each extension keeps its block in place, so they do not rewrite each other.
- Pi Web shows extension statuses only for an open session. The extension publishes its status under the key `command:/quota`, which Pi Web draws as a button that sends `/quota`; the script hides that button and puts the rings right after it. Pi Web 0.22 and later keep such command buttons in the shelf when another extension sets a custom footer (`ctx.ui.setFooter`), so the rings stay. Because `command:/quota` carries the short human-readable summary, a custom footer that prints every extension status (`footerData.getExtensionStatuses()`) simply repeats that short summary and does not need to skip `command:/quota`.
- Set `webPatch` to `false` to never add the script or the `Quota details` widget; the status line then shows the one-line summary when `statusText` is `true`. When `webPatch` is `true` and the Pi Web patch on disk is ready, `command:/quota` is sent even if `statusText` is `false` because the ring script needs that button in the shelf (so an unpatched cached tab still shows the short summary).

## `/quota` and the CLI

| Command | What it does |
|---|---|
| `/quota` | Shows every provider's limits |
| `/quota refresh` | Fetches now, then shows |
| `/quota web apply` \| `remove` \| `status` | Adds, removes or checks the Pi Web script. Pi Web is found from `PI_WEB_DIR`, the current directory, then the global npm folders |

From a git checkout, the same is available as a CLI:

```sh
node src/cli.ts web apply [--dir <Pi Web directory>]
node src/cli.ts web remove [--dir <Pi Web directory>]
node src/cli.ts web status [--dir <Pi Web directory>]
node src/cli.ts show [--json] [--refresh]
```

Node does not run `.ts` files under `node_modules`, so with an npm install use `/quota web …` instead. `show --refresh` runs without Pi, so Gemini App and OpenAI keep the last value fetched inside Pi.

## Configuration

The settings file is `$PI_QUOTA_BAR_CONFIG`, else `$XDG_CONFIG_HOME/pi-quota-bar/config.json`, else `~/.config/pi-quota-bar/config.json`. Every key is optional; invalid values fall back to the default and are listed under `Notes` in `/quota`.

| Key | Type | Default | Meaning |
|---|---|---|---|
| `enabled` | boolean | `true` | `false` turns the extension off (only `/quota` remains, and says so) |
| `locale` | `"en"` \| `"ja"` | `"en"` | Language of the rings, the panel and `/quota` |
| `providers` | string[] | `["claude-code", "gemini-app", "antigravity", "openai-codex"]` | Providers to show, in this order |
| `refreshIntervalSec` | 60–3600 | `300` | How often Gemini App, Antigravity and OpenAI are queried |
| `staleAfterSec` | 60–86400 | `1800` | Data older than this fades the ring |
| `ring` | `"lowest"` \| `"first"` | `"lowest"` | The ring shows the lowest window, or the first one |
| `webPatch` | boolean | `true` | Add the script to Pi Web at session start |
| `statusText` | boolean | `true` | Show the one-line summary where rings cannot be drawn (in Pi Web with `webPatch` ready, `command:/quota` is still sent as the anchor for the rings) |
| `claudeCode.autoStatusLine` | boolean | `true` | Set `PI_CLAUDE_CODE_STATUS_LINE_COMMAND` to the sink when it is not set |
| `geminiApp.packageDir` | absolute path \| null | `null` | Where `pi-gemini-app` is; `null` searches `PI_GEMINI_APP_DIR` and Pi's npm folder |
| `antigravity.command` | string | `"agy"` | Command name or absolute path of `agy` |
| `antigravity.timeoutSec` | 5–120 | `30` | Time limit for `agy usage --json` |

```json
{ "locale": "ja", "providers": ["claude-code", "antigravity"], "refreshIntervalSec": 600 }
```

State is kept in `$PI_QUOTA_BAR_STATE_DIR`, else `$XDG_STATE_HOME/pi-quota-bar`, else `~/.local/state/pi-quota-bar` (directory `0700`, files `0600`): `claude-code.json` (written by the sink), `claude-code-scoped.json` (the optional Fable estimate) and `snapshot.json` (shared between Pi processes so that they do not query twice).

## Privacy and security

- **Never read:** `auth.json`, Claude Code credentials, cookies, browser storage.
- **Received:** the Gemini App token from Pi (kept in a local variable and passed only to `pi-gemini-app`'s quota function), the OpenAI (`openai-codex`) token from Pi (kept in a local variable and sent only in the `Authorization` header of the usage request; the ChatGPT account ID is read from the token and sent as `chatgpt-account-id`, as Codex CLI does), and Claude Code's status line input (the sink keeps only `rate_limits` numbers; session ID, paths, model and cost are dropped). On `turn_end`, the extension reads only the `claude-code.scoped-weekly-limit` diagnostic from the assistant message diagnostics.
- **Written:** three state files and the fixed Pi Web script. `claude-code.json` and `snapshot.json` hold reported limits, times, window kinds and status information. `claude-code-scoped.json` holds a version, observation time, the `7d_oi` usage percentage and reset time (or a cleared limit), and a short hash of the Claude Code configuration directory setting. It does not store the path, model, accounts, tokens or session IDs. Accounts sharing both the state and configuration directories can see each other's estimates; use separate state directories to avoid mixing them.
- **Network:** the only request the extension makes itself is the OpenAI usage request above, to one fixed URL, without following redirects, with a 12-second limit and a 256 KB limit on the answer. Only the limit numbers, their reset times and the names of per-model limits (shortened to 24 characters) are kept; the plan, account and e-mail fields of the answer are dropped. Gemini App is queried by `pi-gemini-app`; Antigravity by `agy`. Set `providers` without `openai-codex` to turn the request off.
- **Errors** are carried as short codes such as `AGY_TIMEOUT`; messages and stderr of the sources are discarded. Output of `/quota`, the Pi Web `Quota details` table and the CLI is also passed through a filter that masks token-shaped strings.
- **Commands** run without a shell, with fixed arguments.
- **The Pi Web script** matches the `command:/quota` summary and `Quota details` button in the same `.extension-status-shelf`. It reads only its own widget slot's key and lines from the shelf's internal `__reactProps$` widget array. It keeps legacy `qb1 …` parsing for compatibility, validates every line against a fixed grammar and escapes values before inserting HTML. It does not walk React Fiber, read other widgets' data or footer contents, inspect URLs, cookies or browser storage, or make network requests.
- To hide its widget, the script adds or removes just one attribute (`data-pi-quota-bar-hidden`) on its own button and matching panel. It never clicks a button automatically or changes Pi Web's selection.

## Adding a provider

1. Write `src/providers/<id>.ts` exporting a `QuotaAdapter` (`id`, `displayName`, `cheap`, `fetch(context)`). `fetch` returns `ok` with windows, `pending`, `unavailable` (skipped from display) or `error` with a code. It should not throw.
2. Add it to `ADAPTERS` in `src/providers/registry.ts` and to `KNOWN_PROVIDERS` in `src/core/config.ts`.
3. Add an icon to `SETTINGS.icons` in `src/pi-web/bar.ts` (otherwise a generic gauge is used).

## Limitations

- The rings depend on Pi Web's status shelf classes (`.extension-status-shelf`, `.extension-status-item`, `.extension-status-command`, `.extension-widget-triggers`), its `command:` status keys, and the internal `__reactProps$` widget array shape on the shelf element (verified with Pi Web 0.20.0, 0.22.0 and 0.22.1, with and without a custom footer; in Pi Web 0.20.0 `setFooter` is a no-op). If Pi Web or React changes those internals, the script stops drawing rings without probing other paths, and the shelf falls back to the `command:/quota` short summary button and the manually expandable `Quota details` widget; `/quota` keeps working.
- The widget button can appear briefly before the first scan. If an open table cannot be matched to the button by their IDs and ARIA attributes, both stay visible so you can close it. A previously selected table can reappear open if the rings stop rendering. Browsers without CSS `:has()` support can leave a thin border where the widget was hidden.
- OpenAI relies on ChatGPT's usage endpoint, which is not a documented public API (verified with a ChatGPT Plus account in December 2026). If it changes, OpenAI shows an error code such as `CODEX_HTTP_404` or `CODEX_UNPARSEABLE` and the other providers continue. `show --refresh` in the CLI runs without Pi, so it keeps the last OpenAI value fetched inside Pi.
- Gemini App relies on internal functions of `pi-gemini-app` (verified with 0.1.17). If they change, Gemini App shows `GEMINI_INCOMPATIBLE` and the other providers continue.
- Claude Code's `statusLine` supplies the overall 5-hour and weekly limits. It does not supply per-model windows. The Fable weekly estimate comes from a separate response diagnostic provided by `pi-claude-code-tui`.
- Claude Code reports limits only in TUI mode and only after the first response.
- The automatic status line has not been verified on Windows.

## Trademarks

Claude and Claude Code are trademarks of Anthropic. Gemini and Antigravity are trademarks of Google. OpenAI, ChatGPT and Codex are trademarks of OpenAI. The names are used only to identify the services whose quota is shown. This project is not affiliated with, sponsored by or endorsed by Anthropic, Google or OpenAI. The icons are original geometric shapes made for this project and are not the logos of these services.

## Development

```sh
npm ci --ignore-scripts
npm test                       # unit tests
npm run check                  # type check
node scripts/verify.mjs doctor # read-only checks of the environment and entry points
node scripts/verify.mjs run    # end-to-end checks: sink, extension, cli, patch, browser, secrets
node scripts/verify.mjs run patch
```

`verify.mjs run` uses a temporary home, config and state directory, a fake `agy`, a fake `pi-gemini-app`, a fake OpenAI usage answer (in place of `fetch`), a fake Pi Web and a fake DOM (replaying extension output into both a cached unpatched chunk tab and a patched current tab), and makes no network requests. Setting `PI_QUOTA_BAR_VERIFY_BREAK=<check>` makes one expectation of that check fail on purpose, to confirm that failures are reported.

## Publishing

An owner-pushed `vX.Y.Z` tag triggers [the publishing workflow](.github/workflows/publish.yml).
The tagged commit must be in `main`, and the tag, manifest, and lockfile versions must match.
Tests, type checks and `verify.mjs run` run without publishing credentials; a separate job publishes the verified tarball with provenance.
After the package is published, a third job creates the GitHub Release for the tag with generated notes.

One-time npm setup: npm cannot publish the first version of a package through Trusted Publishing, so publish it once manually.
Then, in the package's **Settings → Trusted Publisher**, select GitHub Actions, set the owner and repository to this repository,
and enter `publish.yml` as the workflow filename. Leave the environment name empty. No npm token or GitHub secret is needed afterwards.

```sh
git switch main
git pull --ff-only origin main
git tag vX.Y.Z
git push origin vX.Y.Z
```

Only stable versions are supported. Existing npm versions cannot be overwritten.
Do not push a release tag until the trusted publisher is configured.

## License

MIT
