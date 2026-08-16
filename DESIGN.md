# Timed Lorebooks — Design

## Goal

Lorebooks that stay in the prompt only for the first N bot replies of a chat, then are disabled for the rest of that chat. The configuration is bound to the specific greeting (first bot message), because a character can have `first_mes` plus many `alternate_greetings`, and each variant is a different story opening.

## Key decisions

| Decision | Choice | Rationale |
|---|---|---|
| Suppression mechanism | Filter entries during the World Info scan (`WORLDINFO_SCAN_DONE`) | Sanctioned mutation hook; nothing is written to disk; works no matter how the lorebook is attached (card / global / chat lorebook); supports any number of lorebooks |
| Countdown unit | Bot replies after the greeting | Matches "how many messages the lorebook works for"; swipes of one reply don't consume it |
| "Forever" scope | Until the end of the current chat | A new chat (new story) gets the prologue again; per-chat state lives in chat metadata |
| Greeting binding | Fingerprint (cyrb53 hash) of the normalized `chat[0].mes` | Robust to card edits and greeting reordering, unlike swipe indexes; detects intro swipes/edits automatically |
| Config storage | `extension_settings.timed_lore_books.characters[avatar].greetings[fingerprint]` | Account-level, survives card updates, per character + per greeting |
| UI | Collapsible panel in the Extensions drawer (`#extensions_settings2`) | Stable across ST updates; EN base + ru-ru locale via the standard extension i18n |

## Countdown semantics

Let `count` be the number of bot messages after `chat[0]` (`!is_user && !is_system`), minus an optional `baseline` set by the reset button. While generating bot reply `k = count + 1`, a world configured with `N` is included iff `count < N` — i.e. it participates in replies `1..N`. Once `count >= N` the world is suppressed and an `expired` flag is latched into chat metadata, which takes priority over the live count forever after (deletions can't resurrect it; the reset button clears the latch and sets `baseline = count`).

## Suppression internals (SillyTavern release branch, verified)

`checkWorldInfo()` in `public/scripts/world-info.js` runs a scan loop and, **after each iteration**, emits `WORLDINFO_SCAN_DONE` with live references:

```js
const args = {
    state: { current, next, loopCount },
    new: { all: newEntries, successful },
    activated: { entries: allActivatedEntries, text: allActivatedText },
    sortedEntries, recursionDelay, budget, timedEffects,
};
await eventSource.emit(event_types.WORLDINFO_SCAN_DONE, args);
```

After the loop the final prompt is assembled from `[...allActivatedEntries.values()]` (Map keyed `` `${entry.world}.${entry.uid}` ``). Therefore, in the listener:

1. **Delete** matching keys from `args.activated.entries` → the entries vanish from the final `worldInfoBefore/After`/depth/EM strings.
2. **Set `entry.disable = true`** on matching entries in `args.sortedEntries` / `args.new.all` → later iterations of the same scan skip them (`if (entry.disable == true) continue`). `getSortedEntries()` returns `structuredClone`d entries, so this never reaches `worldInfoCache` or the files on disk.

The handler is deterministic and also applies to dry-run scans (token estimates), which keeps UI and generation consistent.

## Chat state

`chat_metadata.timed_lorebooks = { anchor: fingerprint|null, expired: { [world]: true }, baseline: number }`

- Persisted with the chat (JSONL header) → survives reloads; branches inherit it via the snapshot copy.
- Re-bound on `CHAT_CHANGED`, `MESSAGE_SWIPED(0)` / `MESSAGE_EDITED(0)` (intro swipe rotates greetings on a pristine chat, editing rewrites `chat[0].mes`): a changed fingerprint resets `expired` and `baseline`.

## What is intentionally NOT done

- No modification of world files or character cards (an alternative design that flips `disable` in the world file would leak across every chat and character sharing the lorebook).
- No auto-activation of lorebooks (the `chat_metadata.world_info` slot is a single string; force-activation bypasses key logic) — the lorebook must be attached by standard means.
- Group chats are out of scope: group greetings are picked randomly per member and anchor semantics are unclear.

## Testing

`lib.js` is pure and covered by `node --test lib.test.js`: fingerprint normalization/stability, anchor rules, reply counting (hidden/system/user exclusions, swipe invariance), expiry boundaries (`1..N` active), latch priority, invalid-config tolerance.
