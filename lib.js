/**
 * Timed Lorebooks — pure logic, no SillyTavern / DOM dependencies.
 * Unit-testable core of the extension (see lib.test.js).
 */

/** Key used under `extension_settings`. */
export const MODULE_ID = 'timed_lorebooks';

/** Default number of bot replies a lorebook stays active for. */
export const DEFAULT_N = 5;

/**
 * Normalize greeting text before hashing / comparing:
 * collapse all whitespace runs into single spaces and trim.
 * Macros like {{user}} resolve before the message is stored,
 * so only whitespace differences need to be ignored.
 * @param {string} text Raw greeting text
 * @returns {string} Normalized text
 */
export function normalizeGreeting(text) {
    return String(text ?? '').replace(/\s+/g, ' ').trim();
}

/**
 * cyrb53 non-cryptographic hash, base36-encoded.
 * Stable across sessions, cheap, collision-safe for greeting comparison.
 * @param {string} text Raw text
 * @returns {string} Fingerprint of the normalized text
 */
export function fingerprint(text) {
    const str = normalizeGreeting(text);
    let h1 = 0xdeadbeef;
    let h2 = 0x41c6ce57;
    for (let i = 0; i < str.length; i++) {
        const ch = str.charCodeAt(i);
        h1 = Math.imul(h1 ^ ch, 2654435761);
        h2 = Math.imul(h2 ^ ch, 1597334677);
    }
    h1 = Math.imul(h1 ^ (h1 >>> 16), 2246822507);
    h1 ^= Math.imul(h2 ^ (h2 >>> 13), 3266489909);
    h2 = Math.imul(h2 ^ (h2 >>> 16), 2246822507);
    h2 ^= Math.imul(h1 ^ (h1 >>> 13), 3266489909);
    return (4294967296 * (2097151 & h2) + (h1 >>> 0)).toString(36);
}

/**
 * Short single-line label of a greeting for UI display.
 * @param {string} text Raw greeting text
 * @param {number} maxLen Maximum label length
 * @returns {string} Label
 */
export function greetingLabel(text, maxLen = 60) {
    const norm = normalizeGreeting(text);
    if (!norm) return '';
    if (norm.length <= maxLen) return norm;
    return norm.slice(0, maxLen - 1).trimEnd() + '…';
}

/**
 * The "anchor" a chat is bound to: the bot's first message (greeting).
 * SillyTavern seeds chat[0] from first_mes / alternate_greetings
 * (is_user: false, is_system: false); swiping the intro on a pristine
 * chat rotates the greeting in place.
 * @param {object[]} chat Live chat array
 * @returns {{fingerprint: string, label: string}|null} Anchor, or null when chat[0] is not a bot greeting
 */
export function getAnchor(chat) {
    if (!Array.isArray(chat) || chat.length === 0) return null;
    const first = chat[0];
    if (!first || first.is_user || first.is_system) return null;
    if (!normalizeGreeting(first.mes)) return null;
    return { fingerprint: fingerprint(first.mes), label: greetingLabel(first.mes) };
}

/**
 * Number of bot replies after the greeting present in the chat.
 * Hidden (/hide → is_system) and user messages don't count;
 * swipes are alternatives of the same message and don't change the count.
 * @param {object[]} chat Live chat array
 * @returns {number}
 */
export function countBotReplies(chat) {
    if (!Array.isArray(chat)) return 0;
    let count = 0;
    for (let i = 1; i < chat.length; i++) {
        const m = chat[i];
        if (m && !m.is_user && !m.is_system) count++;
    }
    return count;
}

/**
 * Bot replies counted from the countdown baseline (set when the user
 * resets the countdown mid-chat; 0 for a fresh chat).
 * @param {object[]} chat Live chat array
 * @param {number} baseline Replies already consumed before the window
 * @returns {number}
 */
export function effectiveBotReplies(chat, baseline = 0) {
    const base = Number.isFinite(baseline) && baseline > 0 ? baseline : 0;
    return Math.max(0, countBotReplies(chat) - base);
}

/**
 * Which configured worlds must be suppressed for the current generation.
 *
 * A world configured with N is included in the prompt while generating
 * bot replies 1..N after the greeting. When this function is called during
 * a scan, `count` bot replies already exist, so the reply being generated
 * is number count + 1 — it gets the lorebook only while `count < N`.
 * A latched `expired` flag (per-chat, survives reloads/branches) wins over
 * the live count, so deleting messages can't resurrect a finished lorebook.
 * @param {{worlds: Record<string, number>}} config Greeting config
 * @param {Record<string, boolean>} expiredMap Latched expiry flags
 * @param {number} count effectiveBotReplies() for the current chat
 * @returns {string[]} Worlds to suppress
 */
export function selectExpiredWorlds(config, expiredMap, count) {
    const result = [];
    const worlds = config?.worlds;
    if (!worlds || typeof worlds !== 'object' || Array.isArray(worlds)) return result;
    for (const [world, nRaw] of Object.entries(worlds)) {
        if (!world) continue;
        const n = Number(nRaw);
        if (!Number.isFinite(n) || n < 1) continue;
        if (expiredMap?.[world] || count >= n) result.push(world);
    }
    return result;
}
