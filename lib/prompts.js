// lib/prompts.js
// Thin wrappers around inquirer for the list/confirm prompts repeated across every
// step processor, plus the "hired help" size lookup shared by several tables.

import inquirer from 'inquirer';
import chalk from 'chalk';
import { hiredHelpSizeTable } from '../commonTables.js';
import { rollDice } from './dice.js';

/** Prompts the user to pick one entry from `choices` (inquirer's `list` type). */
export async function promptList(message, choices, { pageSize = 10 } = {}) {
    const { choice } = await inquirer.prompt([{
        type: 'list',
        name: 'choice',
        message,
        choices,
        loop: false,
        pageSize,
    }]);
    return choice;
}

/** Prompts the user for a yes/no confirmation. */
export async function promptConfirm(message, defaultValue = true) {
    const { confirm } = await inquirer.prompt([{ type: 'confirm', name: 'confirm', message, default: defaultValue }]);
    return confirm;
}

/** Formats a table entry's range as `[dice]` or `[min-max]` for prompt labels. */
export function formatRangeLabel(item) {
    return item.dice ? `[${item.dice}]` : `[${item.min}-${item.max}]`;
}

/** Rolls 1d12 on the shared hired-help size table. */
export function rollHiredHelpSize() {
    const roll = rollDice(1, 12);
    return hiredHelpSizeTable.find(item => roll >= item.min && roll <= item.max);
}

/** Determines a hired-help group's size, by roll or by manual selection. */
export async function getHiredHelpSize(isAutoRolling) {
    if (isAutoRolling) return rollHiredHelpSize();

    console.log(chalk.bold.cyan('\nWhat is the size of this hired help group?'));
    return promptList(
        'Select Hired Help Size:',
        hiredHelpSizeTable.map(item => ({
            name: `${chalk.white(`[${item.min}-${item.max}]`)} ${chalk.bold(item.name)}`,
            value: item,
        })),
    );
}
