import test from 'node:test';
import assert from 'node:assert/strict';

import {
    DEFAULT_N,
    countBotReplies,
    effectiveBotReplies,
    fingerprint,
    getAnchor,
    greetingLabel,
    normalizeGreeting,
    selectExpiredWorlds,
} from './lib.js';

const msg = (mes, { is_user = false, is_system = false } = {}) => ({ mes, is_user, is_system });
const GREETING = 'The tavern door creaks open. {{user}} steps inside.';

test('normalizeGreeting collapses whitespace and trims', () => {
    assert.equal(normalizeGreeting('  a \n\t b   c '), 'a b c');
    assert.equal(normalizeGreeting(null), '');
    assert.equal(normalizeGreeting(undefined), '');
    assert.equal(normalizeGreeting(123), '123');
});

test('fingerprint is stable and whitespace-insensitive', () => {
    assert.equal(fingerprint('Hello  world'), fingerprint('Hello world'));
    assert.equal(fingerprint('Hello\n world\n'), fingerprint(' Hello   world '));
    assert.equal(fingerprint(GREETING), fingerprint(GREETING));
    assert.notEqual(fingerprint('greeting one'), fingerprint('greeting two'));
    assert.notEqual(fingerprint(''), fingerprint('a'));
});

test('fingerprint output is a compact non-empty string', () => {
    const fp = fingerprint(GREETING);
    assert.ok(fp.length > 0 && fp.length <= 14);
    assert.match(fp, /^[0-9a-z]+$/);
});

test('greetingLabel truncates long greetings and keeps short ones', () => {
    assert.equal(greetingLabel('short one'), 'short one');
    const long = 'x'.repeat(100);
    const label = greetingLabel(long, 60);
    assert.ok(label.length <= 60);
    assert.ok(label.endsWith('…'));
    assert.equal(greetingLabel('   '), '');
});

test('getAnchor binds to a bot first message', () => {
    const chat = [msg(GREETING), msg('Hi!'), msg('Hello!', { is_user: true })];
    const anchor = getAnchor(chat);
    assert.ok(anchor);
    assert.equal(anchor.fingerprint, fingerprint(GREETING));
    assert.equal(anchor.label, greetingLabel(GREETING));
});

test('getAnchor is null without a bot greeting first', () => {
    assert.equal(getAnchor([]), null);
    assert.equal(getAnchor([msg('I go first', { is_user: true })]), null);
    assert.equal(getAnchor([msg('hidden note', { is_system: true })]), null);
    assert.equal(getAnchor([msg('   ') ]), null);
    assert.equal(getAnchor(null), null);
});

test('getAnchor ignores swipe metadata (variant text is what matters)', () => {
    const chat = [{ ...msg(GREETING), swipe_id: 2, swipes: [GREETING, 'other', 'third'] }];
    const anchor = getAnchor(chat);
    assert.equal(anchor.fingerprint, fingerprint(GREETING));
});

test('countBotReplies counts bot messages after the greeting only', () => {
    const chat = [
        msg(GREETING),                    // greeting — not counted
        msg('Hey', { is_user: true }),    // user — not counted
        msg('Welcome!'),                  // bot #1
        msg('/comment', { is_system: true }), // hidden — not counted
        msg('Take a seat'),               // bot #2
        msg('Thanks', { is_user: true }), // user — not counted
        msg('Of course'),                 // bot #3
    ];
    assert.equal(countBotReplies(chat), 3);
    assert.equal(countBotReplies([msg(GREETING)]), 0);
    assert.equal(countBotReplies([]), 0);
    assert.equal(countBotReplies(undefined), 0);
});

test('swipes are alternatives of one message and do not change the count', () => {
    const chat = [
        msg(GREETING),
        msg('Hi', { is_user: true }),
        { ...msg('Reply A'), swipe_id: 1, swipes: ['Reply A', 'Reply B', 'Reply C'] },
    ];
    assert.equal(countBotReplies(chat), 1);
});

test('effectiveBotReplies applies a reset baseline and never goes negative', () => {
    const chat = [msg(GREETING), msg('u', { is_user: true }), msg('b1'), msg('u2', { is_user: true }), msg('b2')];
    assert.equal(countBotReplies(chat), 2);
    assert.equal(effectiveBotReplies(chat, 0), 2);
    assert.equal(effectiveBotReplies(chat, 1), 1);
    assert.equal(effectiveBotReplies(chat, 2), 0);
    assert.equal(effectiveBotReplies(chat, 99), 0);
    assert.equal(effectiveBotReplies(chat, -3), 2);
    assert.equal(effectiveBotReplies(chat, Number.NaN), 2);
});

test('selectExpiredWorlds keeps the lorebook active for replies 1..N', () => {
    const config = { worlds: { Prologue: 3 } };
    // generating reply 1..3 → count is 0..2 → active
    assert.deepEqual(selectExpiredWorlds(config, {}, 0), []);
    assert.deepEqual(selectExpiredWorlds(config, {}, 2), []);
    // generating reply 4+ → count >= 3 → suppressed
    assert.deepEqual(selectExpiredWorlds(config, {}, 3), ['Prologue']);
    assert.deepEqual(selectExpiredWorlds(config, {}, 10), ['Prologue']);
});

test('selectExpiredWorlds: latched expiry wins over the live count', () => {
    const config = { worlds: { Prologue: 5 } };
    assert.deepEqual(selectExpiredWorlds(config, { Prologue: true }, 0), ['Prologue']);
});

test('selectExpiredWorlds skips invalid entries and handles several worlds', () => {
    const config = { worlds: { A: 1, B: 2, C: 0, D: -1, E: 'x', '': 3 } };
    assert.deepEqual(selectExpiredWorlds(config, {}, 0), []);
    assert.deepEqual(selectExpiredWorlds(config, {}, 1), ['A']);
    assert.deepEqual(selectExpiredWorlds(config, {}, 2), ['A', 'B']);
    assert.deepEqual(selectExpiredWorlds(config, {}, 99), ['A', 'B']);
});

test('selectExpiredWorlds tolerates missing config', () => {
    assert.deepEqual(selectExpiredWorlds(null, {}, 0), []);
    assert.deepEqual(selectExpiredWorlds({}, {}, 0), []);
    assert.deepEqual(selectExpiredWorlds({ worlds: null }, {}, 0), []);
    assert.deepEqual(selectExpiredWorlds({ worlds: [] }, {}, 0), []);
});

test('DEFAULT_N is a sane positive number', () => {
    assert.ok(Number.isInteger(DEFAULT_N) && DEFAULT_N >= 1 && DEFAULT_N <= 100);
});
