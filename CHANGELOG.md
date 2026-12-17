# Changelog

## Unreleased

- Hide the `Quota details` button and its open table in Pi Web when the current script draws the rings. Ring popovers, `/quota` and the text fallback remain available.
- Show `Fable week (estimate)` in `/quota`, the Claude panel and Pi Web's quota details after a compatible `pi-claude-code-tui` response, without changing rings or the summary.

## 0.2.1

- Publish the short human-readable summary (`Quota: Claude 46% · …`) under `command:/quota` in Pi Web instead of a `qb1 …` wire string, so browser tabs running a cached unpatched `layout-*.js` chunk (`Cache-Control: immutable` or Service Worker cache) and custom footers printing `footerData.getExtensionStatuses()` never expose raw wire text or require skipping `command:/quota`.
- Add a collapsed `Quota details` (`残量の内訳` in Japanese) widget in Pi Web's status shelf with every provider's status, limit windows, remaining percentages and UTC timestamps.
- Update the Pi Web ring script to read only its matching `Quota details` widget slot in the same `.extension-status-shelf` via the shelf element's internal `__reactProps$` data property, falling back cleanly to the short summary button if the structure is absent or changes, and re-scanning when widget update pulses start and finish.
- Add cached-chunk vs. patched-tab browser verification in `scripts/verify.mjs`.

## 0.2.0

- Add the OpenAI (`openai-codex`) provider reading ChatGPT Codex usage limits (`5h`, `Week` and per-model windows) with Pi's existing `openai-codex` token.

## 0.1.1

- Publish the Pi Web status under `command:/quota` and place the rings beside the command button so rings stay visible under Pi Web 0.22 custom footers (`ctx.ui.setFooter`).
- Add Pi Web screenshots and geometric provider icons.

## 0.1.0

- Initial release supporting Claude Code, Gemini App and Antigravity in Pi Web and the terminal.
