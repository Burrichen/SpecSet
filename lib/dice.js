// lib/dice.js
// Core dice-rolling and table-lookup primitives shared by every step processor.

/**
 * Rolls `count` dice of size `size` and returns their total.
 * Returns 0 for a missing/invalid die size instead of throwing, since several
 * tables are conditionally sized (e.g. disabled sub-rolls).
 */
export function rollDice(count, size) {
    if (!size || size < 1) return 0;
    let total = 0;
    for (let i = 0; i < count; i++) {
        total += Math.floor(Math.random() * size) + 1;
    }
    return total;
}

/**
 * Infers the die size a table expects: the highest `max` for min/max range
 * tables, or the number of entries for flat `dice` tables.
 */
export function getTableDieSize(table) {
    if (!table || table.length === 0) return 20;
    if (table[0].min !== undefined) {
        return table[table.length - 1].max;
    }
    return table.length;
}

/** Rolls once on `table`, falling back to its first entry if nothing matches. */
export function rollOnTable(table, diceSize) {
    const dieSize = diceSize || getTableDieSize(table);
    const roll = rollDice(1, dieSize);

    if (table[0].min !== undefined) {
        return table.find(item => roll >= item.min && roll <= item.max) || table[0];
    }
    return table.find(item => roll === item.dice) || table[0];
}

/** Applies a modifier to a base roll and clamps the result to [min, max]. */
export function applyModifierAndClamp(baseValue, modifier, min, max) {
    return Math.min(max, Math.max(min, baseValue + modifier));
}
