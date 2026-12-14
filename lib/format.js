// lib/format.js
// Text-formatting helpers: settlement name generation and display-string cleanup.

const NAME_PREFIXES = [
    'Green', 'Far', 'Clear', 'Red', 'Black', 'White', 'Silver', 'Gold', 'Iron', 'Stone',
    'Oak', 'Pine', 'Wolf', 'Eagle', 'Sun', 'Moon', 'Star', 'North', 'South', 'High',
    'Low', 'Bright', 'Still', 'Cold',
];

const NAME_SUFFIXES = [
    'water', 'view', 'crest', 'hollow', 'dale', 'moor', 'hill', 'pass', 'ridge', 'town',
    'burg', 'stead', 'ham', 'wick', 'port', 'watch', 'wood', 'field', 'grove', 'marsh',
    'bridge', 'ford', 'brook', 'well',
];

// Built from char codes rather than literal escapes so the ESC (0x1b) and CSI (0x9b)
// bytes never appear as raw control characters in the source file.
const ANSI_ESCAPE_PATTERN = new RegExp(
    `[${String.fromCharCode(0x1b)}${String.fromCharCode(0x9b)}][[()#;?]*(?:[0-9]{1,4}(?:;[0-9]{0,4})*)?[0-9A-ORZcf-nqry=><]`,
    'g',
);

/** Converts a camelCase step key (e.g. `populationWealth`) into a display label. */
export function formatKeyName(key) {
    return key.charAt(0).toUpperCase() + key.slice(1).replace(/([A-Z])/g, ' $1').trim();
}

/** Generates a random settlement name from a prefix/suffix word bank. */
export function generateSettlementName() {
    const prefix = NAME_PREFIXES[Math.floor(Math.random() * NAME_PREFIXES.length)];
    let suffix = NAME_SUFFIXES[Math.floor(Math.random() * NAME_SUFFIXES.length)];
    while (prefix.toLowerCase() === suffix.toLowerCase()) {
        suffix = NAME_SUFFIXES[Math.floor(Math.random() * NAME_SUFFIXES.length)];
    }
    return prefix + suffix;
}

/** Strips ANSI escape codes (from chalk) so text can be written to a plain .txt file. */
export function stripChalk(str) {
    if (typeof str !== 'string') return str;
    return str.replace(ANSI_ESCAPE_PATTERN, '');
}
