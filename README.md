# Timed Lorebooks

A [SillyTavern](https://github.com/SillyTavern/SillyTavern) UI extension for lorebooks with an expiration date: a lorebook stays in the prompt only for the **first N bot replies** of a chat, then it is disabled for the rest of that chat. The setting is bound to the **specific greeting** (first bot message) the chat started with — characters often have several alternate greetings, and each one gets its own countdown configuration.

Useful for "story prologue" lorebooks: scene setup, opening mood, tutorial instructions — everything the model needs at the start of a story and everything that only pollutes the context later.

The UI is English by default and ships with a built-in Russian translation (follows your SillyTavern interface language).

## How it works

- The lorebook itself is attached the usual way (character card, global activation, or chat lorebook). This extension only limits **how long** it stays in the prompt.
- Every chat is bound to its greeting via a fingerprint (hash) of the first bot message. Swiping the intro to another greeting re-binds the countdown automatically.
- A lorebook configured with `N` is included while generating bot replies `1..N` after the greeting. Swipes of the same reply don't consume the countdown.
- Once the limit is reached, the lorebook's entries are filtered out of the prompt during the World Info scan (`WORLDINFO_SCAN_DONE`). **Nothing is written to disk**: world files, character cards and chat messages are never modified, and the lorebook keeps working normally in other chats.
- The "expired" state is latched in the chat metadata, so it survives page reloads and chat branches, and deleting messages can't resurrect a finished lorebook. A new chat starts the countdown from scratch. A **Reset countdown** button is available if you want the lorebook back mid-chat.

## Installation

### From the extension installer (recommended)

1. In SillyTavern open **Extensions → Manage Extensions**.
2. Paste the repo URL into "Install extension":
   ```
   https://github.com/tankisthuieglot-hue/st-timed-lorebooks
   ```
3. Click **Install** and reload the page.

### Manually

Clone (or download and unpack) the repo into your user extensions folder:

```
data/<user>/extensions/st-timed-lorebooks
```

(e.g. `data/default-user/extensions/st-timed-lorebooks`), then reload the page.

> Note: install it as a **user** extension (the default installer path). The global `third-party` location has a deeper URL path that this extension's imports don't target.

## Usage

1. Open a chat with a character and go to **Extensions → Timed Lorebooks**.
2. The panel shows the greeting the current chat is bound to. You can pick any other greeting of this character from the dropdown to pre-configure it.
3. Click **Add lorebook**, pick a world and set how many bot replies it should stay active for.
4. Chat away. The status block shows `Active · X of N left` or `Expired` for each lorebook; when a lorebook runs out you get a toast notification.
5. **Reset countdown for this chat** clears the expired flags and restarts the window from the current point of the chat.

Countdown settings are stored per character **and** per greeting, in your account settings — not in the character card, so they survive card updates.

## Limitations

- Solo chats only (group chats are ignored).
- The suppression affects the text prompt. Vectorized entries (Data Bank / vectors) are not affected.
- An old chat that already has more bot replies than the limit will show the lorebook as expired right away — use the reset button if that's not what you want.
- Requires SillyTavern **1.12.6+**.

## Development

```bash
node --test lib.test.js
```

`lib.js` holds the pure, unit-tested logic (greeting fingerprints, reply counting, expiry selection); `index.js` is the SillyTavern integration. See [DESIGN.md](DESIGN.md) for the internals.

## License

[MIT](LICENSE)
