/**
 * Timed Lorebooks
 *
 * Lorebooks that stay in the prompt only for the first N bot replies of a
 * chat, bound to the specific greeting (first bot message) the chat started
 * with. When the countdown runs out, the lorebook is removed from the prompt
 * for the rest of the chat — without touching anything on disk.
 */

import {
    DEFAULT_N,
    MODULE_ID,
    countBotReplies,
    effectiveBotReplies,
    fingerprint,
    getAnchor,
    greetingLabel,
    selectExpiredWorlds,
} from './lib.js';

/**
 * Our own install route, derived from this module's URL:
 * 'st-timed-lorebooks' for user extensions,
 * 'third-party/st-timed-lorebooks' for global installs.
 */
const MODULE_ROUTE = decodeURIComponent(new URL('.', import.meta.url).pathname)
    .replace(/^\/scripts\/extensions\//, '')
    .replace(/\/+$/, '');

// The SillyTavern extensions API lives at /scripts/extensions.js:
// two levels up from a user extension's folder, three from third-party.
const { extension_settings, getContext } = await import(
    MODULE_ROUTE.startsWith('third-party/') ? '../../../extensions.js' : '../../extensions.js'
);

/** Key under `chat_metadata` for per-chat countdown state. */
const METADATA_KEY = 'timed_lorebooks';

const log = (...args) => console.debug('[TimedLorebooks]', ...args);

let worldNameCache = null;
/** Fingerprint of the greeting whose config is being edited in the panel. */
let selectedGreetingFp = null;
/** User's manual greeting pick, preserved while the chat has no anchor. */
let lastPickedFp = null;

/** Translate a static string; the English text doubles as the key. */
function tr(text) {
    const ctx = getContext();
    return typeof ctx.translate === 'function' ? ctx.translate(text) : text;
}

/** Translate a tagged template with values via ST's t(). */
function trf(strings, ...values) {
    const ctx = getContext();
    return typeof ctx.t === 'function' ? ctx.t(strings, ...values) : String.raw(strings, ...values);
}

// ---------------------------------------------------------------------------
// Global settings: extension_settings.timed_lorebooks
//   characters[avatar].greetings[fingerprint] = { label, worlds: { name: N } }
// ---------------------------------------------------------------------------

function ensureSettings() {
    if (!extension_settings[MODULE_ID] || typeof extension_settings[MODULE_ID] !== 'object' || Array.isArray(extension_settings[MODULE_ID])) {
        extension_settings[MODULE_ID] = {};
    }
    const settings = extension_settings[MODULE_ID];
    if (!settings.characters || typeof settings.characters !== 'object' || Array.isArray(settings.characters)) {
        settings.characters = {};
    }
    return settings;
}

function getCharacterEntry(avatar, create = true) {
    const settings = ensureSettings();
    if (!create && !settings.characters[avatar]) return null;
    if (!settings.characters[avatar]) settings.characters[avatar] = { greetings: {} };
    const entry = settings.characters[avatar];
    if (!entry.greetings || typeof entry.greetings !== 'object' || Array.isArray(entry.greetings)) {
        entry.greetings = {};
    }
    return entry;
}

function getGreetingEntry(avatar, fp, create = true) {
    const characterEntry = getCharacterEntry(avatar, create);
    if (!characterEntry) return null;
    if (!create && !characterEntry.greetings[fp]) return null;
    if (!characterEntry.greetings[fp]) characterEntry.greetings[fp] = { label: '', worlds: {} };
    const greetingEntry = characterEntry.greetings[fp];
    if (!greetingEntry.worlds || typeof greetingEntry.worlds !== 'object' || Array.isArray(greetingEntry.worlds)) {
        greetingEntry.worlds = {};
    }
    return greetingEntry;
}

/** Drop greeting configs without worlds (and characters without greetings). */
function tidySettings() {
    const settings = ensureSettings();
    for (const [avatar, characterEntry] of Object.entries(settings.characters)) {
        for (const [fp, greetingEntry] of Object.entries(characterEntry.greetings)) {
            if (!greetingEntry?.worlds || Object.keys(greetingEntry.worlds).length === 0) {
                delete characterEntry.greetings[fp];
            }
        }
        if (Object.keys(characterEntry.greetings).length === 0) {
            delete settings.characters[avatar];
        }
    }
}

function saveSettings() {
    tidySettings();
    getContext().saveSettingsDebounced();
}

// ---------------------------------------------------------------------------
// Per-chat state: chat_metadata.timed_lorebooks
//   { anchor: fingerprint|null, expired: { world: true }, baseline: number }
// ---------------------------------------------------------------------------

function getChatState(create = true) {
    const meta = getContext().chatMetadata;
    if (!meta || typeof meta !== 'object' || Array.isArray(meta)) return null;
    let state = meta[METADATA_KEY];
    if (!state || typeof state !== 'object' || Array.isArray(state)) {
        if (!create) return null;
        state = {};
        meta[METADATA_KEY] = state;
    }
    if (!state.expired || typeof state.expired !== 'object' || Array.isArray(state.expired)) {
        state.expired = {};
    }
    if (typeof state.baseline !== 'number' || !Number.isFinite(state.baseline) || state.baseline < 0) {
        state.baseline = 0;
    }
    return state;
}

function currentCharacterCard() {
    const ctx = getContext();
    if (ctx.groupId) return null;
    const id = ctx.characterId;
    if (id === undefined || id === null || !ctx.characters?.[id]) return null;
    return ctx.characters[id];
}

function getCardGreetings(character) {
    const list = [];
    const first = character?.first_mes ?? character?.data?.first_mes ?? '';
    if (normalizeNotEmpty(first)) list.push(String(first));
    for (const greeting of character?.data?.alternate_greetings ?? []) {
        if (normalizeNotEmpty(greeting)) list.push(String(greeting));
    }
    return list;
}

function normalizeNotEmpty(text) {
    return String(text ?? '').trim().length > 0;
}

// ---------------------------------------------------------------------------
// Anchor: bind the chat to its greeting (first bot message)
// ---------------------------------------------------------------------------

function refreshAnchor() {
    const ctx = getContext();
    const state = getChatState(true);
    if (!state) return;

    const anchor = getAnchor(ctx.chat);
    const fp = anchor?.fingerprint ?? null;

    if (state.anchor === fp) {
        updateAnchorLabel(anchor);
        return;
    }

    // Greeting changed (new chat, intro swipe/edit, deleted greeting):
    // rebind and restart the countdown from scratch.
    state.anchor = fp;
    state.expired = {};
    state.baseline = 0;
    updateAnchorLabel(anchor);
    ctx.saveMetadataDebounced();
    log('anchor bound:', fp);
}

/** Keep the stored greeting label fresh for configs that already exist. */
function updateAnchorLabel(anchor) {
    if (!anchor) return;
    const character = currentCharacterCard();
    if (!character?.avatar) return;
    const entry = getGreetingEntry(character.avatar, anchor.fingerprint, false);
    if (entry && entry.label !== anchor.label) {
        entry.label = anchor.label;
        getContext().saveSettingsDebounced();
    }
}

// ---------------------------------------------------------------------------
// Core: suppress expired worlds during the World Info scan
// ---------------------------------------------------------------------------

function onWorldInfoScanDone(args) {
    try {
        const character = currentCharacterCard();
        if (!character?.avatar) return;

        const state = getChatState(false);
        if (!state?.anchor) return;

        const config = getGreetingEntry(character.avatar, state.anchor, false);
        if (!config) return;

        const count = effectiveBotReplies(getContext().chat, state.baseline);
        const expiredWorlds = selectExpiredWorlds(config, state.expired, count);
        if (expiredWorlds.length === 0) return;

        suppressWorlds(args, new Set(expiredWorlds));

        let latched = false;
        for (const world of expiredWorlds) {
            if (!state.expired[world]) {
                state.expired[world] = true;
                latched = true;
            }
        }
        if (latched) {
            getContext().saveMetadataDebounced();
            for (const world of expiredWorlds) {
                toastr.info(
                    trf`Lorebook "${world}" has reached its message limit and is now disabled for this chat.`,
                    tr('Timed Lorebooks'),
                );
            }
            updateStatusUi();
        }
    } catch (error) {
        console.error('[TimedLorebooks] world info scan handler failed:', error);
    }
}

/**
 * Remove the expired worlds' entries from the current scan.
 *
 * `args.activated.entries` is the live `allActivatedEntries` Map of the scan
 * (keyed `${world}.${uid}`); the final prompt is built from its values after
 * the scan loop, so deleting keys here removes content from the prompt.
 * `args.sortedEntries` / `args.new.all` hold per-scan clones of the entries —
 * setting `disable` on them keeps later recursion iterations of the same scan
 * from re-activating the entries, and never reaches the world files on disk.
 */
function suppressWorlds(args, worlds) {
    const activated = args?.activated?.entries;
    if (activated instanceof Map) {
        for (const [key, entry] of Array.from(activated.entries())) {
            const world = entry?.world ?? String(key).split('.').slice(0, -1).join('.');
            if (worlds.has(world)) activated.delete(key);
        }
    }
    for (const entry of args?.new?.all ?? []) markSuppressed(entry, worlds);
    for (const entry of args?.sortedEntries ?? []) markSuppressed(entry, worlds);
}

function markSuppressed(entry, worlds) {
    if (entry && worlds.has(entry.world)) entry.disable = true;
}

// ---------------------------------------------------------------------------
// Settings UI
// ---------------------------------------------------------------------------

async function getWorldNames() {
    if (worldNameCache) return worldNameCache;
    const ctx = getContext();
    if (typeof ctx.getWorldInfoNames !== 'function') {
        worldNameCache = [];
        return worldNameCache;
    }
    try {
        worldNameCache = (await ctx.getWorldInfoNames()) ?? [];
    } catch (error) {
        log('could not list world info names:', error);
        worldNameCache = [];
    }
    return worldNameCache;
}

function refreshContextBanner() {
    const banner = $('#tlb_context_banner');
    const controls = $('#tlb_main_controls');
    let message = '';
    if (getContext().groupId) {
        message = tr('Timed Lorebooks work in solo chats only.');
    } else if (!currentCharacterCard()) {
        message = tr('Open a character chat to configure Timed Lorebooks.');
    }
    if (message) {
        banner.text(message).show();
        controls.hide();
    } else {
        banner.hide();
        controls.show();
    }
}

async function rebuildGreetingSelect() {
    const character = currentCharacterCard();
    const select = $('#tlb_greeting_select').empty();
    if (!character) {
        selectedGreetingFp = null;
        select.prop('disabled', true);
        return;
    }
    select.prop('disabled', false);

    const anchor = getAnchor(getContext().chat);
    const anchorFp = anchor?.fingerprint ?? null;
    const options = [];

    if (anchor) {
        options.push({ value: anchorFp, label: trf`This chat: ${anchor.label}` });
    }
    getCardGreetings(character).forEach((greeting, i) => {
        const fp = fingerprint(greeting);
        if (fp === anchorFp) return; // the "This chat" option already covers it
        options.push({ value: fp, label: trf`Greeting #${i + 1}: ${greetingLabel(greeting)}` });
    });
    if (options.length === 0) {
        options.push({ value: '', label: tr('(no greetings on this character card)') });
    }

    let target = null;
    if (anchorFp) {
        target = anchorFp;
    } else if (lastPickedFp && options.some(o => o.value === lastPickedFp)) {
        target = lastPickedFp;
    } else {
        target = options[0]?.value || null;
    }
    selectedGreetingFp = target;

    for (const option of options) {
        $('<option>').val(option.value).text(option.label)
            .prop('selected', option.value === target)
            .appendTo(select);
    }
}

/** Entry the panel currently edits, or null when nothing is editable. */
function getEditableEntry(create = false) {
    const character = currentCharacterCard();
    if (!character?.avatar || !selectedGreetingFp) return null;
    return getGreetingEntry(character.avatar, selectedGreetingFp, create);
}

async function rebuildWorldRows() {
    const container = $('#tlb_world_list').empty();
    const entry = getEditableEntry(false);
    const worlds = entry?.worlds ?? {};
    const names = await getWorldNames();
    const configured = Object.keys(worlds);

    if (configured.length === 0) {
        container.append($('<div>', { class: 'tlb-empty-hint' }).text(tr('No lorebooks yet — add one below.')));
        return;
    }

    for (const world of configured) {
        container.append(buildWorldRow(world, worlds[world], names, configured));
    }
}

function buildWorldRow(world, n, names, configured) {
    const row = $('<div>', { class: 'tlb-world-row' });
    let currentWorld = world;

    const usedElsewhere = new Set(configured.filter(w => w !== world));
    const select = $('<select>', { class: 'tlb-world-select text_pole' });
    if (!world) {
        $('<option>').val('').text(tr('— select a lorebook —')).appendTo(select);
    }
    for (const name of names) {
        $('<option>').val(name).text(name)
            .prop('disabled', usedElsewhere.has(name))
            .prop('selected', name === world)
            .appendTo(select);
    }
    if (world && !names.includes(world)) {
        $('<option>').val(world).text(world + tr(' (missing)')).prop('selected', true).prependTo(select);
    }

    const input = $('<input>', {
        class: 'tlb-world-n',
        type: 'number',
        min: 1,
        max: 999,
        step: 1,
        val: clampN(n),
        title: tr('Bot replies this lorebook stays active for'),
    });
    const remove = $('<div>', {
        class: 'tlb-world-remove menu_button menu_button_icon fa-solid fa-trash-can',
        title: tr('Remove'),
    });

    select.on('change', function () {
        const value = String($(this).val());
        const editEntry = getEditableEntry(true);
        if (!editEntry) return;
        const currentN = clampN(input.val());
        if (currentWorld) delete editEntry.worlds[currentWorld];
        if (value) editEntry.worlds[value] = currentN;
        saveSettings();
        void rebuildWorldRows();
        updateStatusUi();
    });

    input.on('change', function () {
        const editEntry = getEditableEntry(false);
        if (!editEntry || !currentWorld) return;
        const value = clampN($(this).val());
        $(this).val(value);
        editEntry.worlds[currentWorld] = value;
        saveSettings();
        updateStatusUi();
    });

    remove.on('click', () => {
        const editEntry = getEditableEntry(false);
        if (editEntry && currentWorld) delete editEntry.worlds[currentWorld];
        saveSettings();
        void rebuildWorldRows();
        updateStatusUi();
    });

    return row.append(select, input, remove);
}

function clampN(value) {
    const n = Math.round(Number(value));
    if (!Number.isFinite(n)) return DEFAULT_N;
    return Math.min(999, Math.max(1, n));
}

function updateAnchorValue() {
    const anchor = getAnchor(getContext().chat);
    $('#tlb_anchor_value').text(anchor ? anchor.label : tr('(none)'));
}

function updateStatusUi() {
    const list = $('#tlb_status_list').empty();
    const character = currentCharacterCard();
    if (!character || $('#tlb_main_controls').is(':hidden')) return;

    const state = getChatState(false);
    const anchorFp = state?.anchor ?? null;
    if (!anchorFp) {
        list.append(statusHint(tr('No bot greeting in this chat — countdown not active.')));
        return;
    }

    const config = getGreetingEntry(character.avatar, anchorFp, false);
    const worlds = config?.worlds ?? {};
    if (Object.keys(worlds).length === 0) {
        list.append(statusHint(tr('No timed lorebooks bound to this greeting.')));
        return;
    }

    const count = effectiveBotReplies(getContext().chat, state.baseline);
    const expiredNow = new Set(selectExpiredWorlds(config, state.expired, count));
    for (const [world, nRaw] of Object.entries(worlds)) {
        const n = clampN(nRaw);
        const isExpired = expiredNow.has(world);
        const left = Math.max(0, n - count);
        const stateText = isExpired ? tr('Expired') : trf`Active · ${left} of ${n} left`;
        list.append(
            $('<div>', { class: 'tlb-status-row' }).append(
                $('<span>', { class: 'tlb-status-name', text: world, title: world }),
                $('<span>', { class: `tlb-status-state ${isExpired ? 'expired' : 'active'}`, text: stateText }),
            ),
        );
    }
}

function statusHint(text) {
    return $('<div>', { class: 'tlb-status-hint' }).text(text);
}

async function rebuildUi() {
    refreshContextBanner();
    await rebuildGreetingSelect();
    await rebuildWorldRows();
    updateAnchorValue();
    updateStatusUi();
}

// ---------------------------------------------------------------------------
// Wiring
// ---------------------------------------------------------------------------

function bindUi() {
    $('#tlb_greeting_select').on('change', function () {
        selectedGreetingFp = String($(this).val()) || null;
        lastPickedFp = selectedGreetingFp;
        void rebuildWorldRows();
    });

    $('#tlb_add_world').on('click', async () => {
        const entry = getEditableEntry(true);
        if (!entry) return;
        const names = await getWorldNames();
        if (names.length === 0) {
            toastr.warning(tr('No lorebooks available. Create one in the World Info panel first.'), tr('Timed Lorebooks'));
            return;
        }
        const free = names.find(name => !entry.worlds[name]);
        if (!free) {
            toastr.warning(tr('All lorebooks are already configured for this greeting.'), tr('Timed Lorebooks'));
            return;
        }
        entry.worlds[free] = DEFAULT_N;
        saveSettings();
        await rebuildWorldRows();
        updateStatusUi();
    });

    $('#tlb_reset_countdown').on('click', () => {
        const state = getChatState(true);
        if (!state) return;
        state.expired = {};
        state.baseline = countBotReplies(getContext().chat);
        getContext().saveMetadataDebounced();
        updateStatusUi();
        toastr.info(tr('Countdown reset for this chat.'), tr('Timed Lorebooks'));
    });
}

function wireEvents() {
    const ctx = getContext();
    const es = ctx.eventSource;
    const et = ctx.eventTypes ?? ctx.event_types;

    es.on(et.CHAT_CHANGED, () => {
        lastPickedFp = null;
        refreshAnchor();
        void rebuildUi();
    });
    es.on(et.MESSAGE_SWIPED, (mesId) => {
        if (Number(mesId) === 0) {
            // Intro swiped to another greeting: rebind the countdown.
            refreshAnchor();
            void rebuildUi();
        } else {
            updateStatusUi();
        }
    });
    es.on(et.MESSAGE_EDITED, (mesId) => {
        if (Number(mesId) === 0) {
            refreshAnchor();
            void rebuildUi();
        }
    });
    es.on(et.MESSAGE_DELETED, () => {
        refreshAnchor();
        updateStatusUi();
    });
    es.on(et.MESSAGE_SENT, updateStatusUi);
    es.on(et.MESSAGE_RECEIVED, updateStatusUi);

    es.on(et.WORLDINFO_SCAN_DONE, onWorldInfoScanDone);
    es.on(et.WORLDINFO_UPDATED, () => {
        worldNameCache = null;
        void rebuildWorldRows();
    });
    es.on(et.WORLDINFO_SETTINGS_UPDATED, () => {
        worldNameCache = null;
    });
}

async function loadSettingsTemplate() {
    return getContext().renderExtensionTemplateAsync(MODULE_ROUTE, 'settings');
}

jQuery(async () => {
    try {
        const html = await loadSettingsTemplate();
        $('#extensions_settings2').append(html);
        bindUi();
        wireEvents();
        refreshAnchor();
        await rebuildUi();
        log('initialized');
    } catch (error) {
        console.error('[TimedLorebooks] failed to initialize:', error);
    }
});
