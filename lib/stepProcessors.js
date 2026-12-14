// lib/stepProcessors.js
// The generation engine: one async handler per settlementPaths `type`, each taking
// the current step definition plus shared generation state and returning
// `{ key, value }` to merge into `choices` (or `null` to skip/handle the step
// entirely, e.g. breakpoints and mode-only skips).

import chalk from 'chalk';
import { getTableForMode } from '../ModeManager.js';
import { rollDice, getTableDieSize, rollOnTable, applyModifierAndClamp } from './dice.js';
import { formatKeyName } from './format.js';
import { promptList, promptConfirm, formatRangeLabel, getHiredHelpSize, rollHiredHelpSize } from './prompts.js';

import { environmentTable, oligarchyTypeTable, fervencyTable, officialsTable, officialCompetenceTable, servicesTable } from '../commonTables.js';
import { shopsTable } from '../tradingpost.js';
import { hardshipTypeTable, hardshipOutcomeTable, gatheringPlacesTable, otherLocationsTable } from '../villages.js';
import {
    farmsAndResourcesTable, nonCommercialLocationTypeTable, placesOfEducationTable,
    townPlacesOfGatheringTable, placesOfGovernmentTable, townPlaceOfWorshipSizeTable,
    townFervencyTable, alignmentOfTheFaithTable,
} from '../town.js';
import {
    numberOfDistrictsTable, districtTypeTable, districtConditionTable, districtConditionCrimeModifiers,
    districtEntryTable, districtCrimeTable, crimeDegreesData, housingTable, districtNotableLocationsTable,
} from '../city.js';
import { allCityLocations, districtData, additionalLocationRollsCount } from '../Districts.js';
import {
    capitalLifestyleTable, capitalResidenceTable, capitalIntentTable,
    capitalNobilityPeopleRelationTable, capitalNobilityRootTable,
} from '../capital.js';

const LOCATION_QUALITY_TABLE = [
    { min: 1, max: 3, name: 'Poor' },
    { min: 4, max: 9, name: 'Good' },
    { min: 10, max: 11, name: 'Fine' },
    { min: 12, max: 12, name: 'Exceptional' },
];

const DISTRICT_CONDITION_ORDER = ['Squalid', 'Dilapidated', 'Decent', 'Impressive', 'Magnificent'];
const DISTRICT_CRIME_ORDER = ['Dangerous', 'Frequent', 'Common', 'Uncommon', 'Infrequent'];

/** Determines a leader/noble's residence given their lifestyle's modifier. */
function rollResidence(isAutoRolling, lifestyle) {
    const modifier = lifestyle.modifiers?.residence || 0;
    const maxDie = getTableDieSize(capitalResidenceTable);
    if (isAutoRolling) {
        const baseRoll = rollDice(1, maxDie);
        const finalScore = applyModifierAndClamp(baseRoll, modifier, 1, maxDie);
        return capitalResidenceTable.find(item => item.dice === finalScore);
    }
    return null; // manual selection is handled by the caller, which needs to prompt
}

export const stepProcessors = {
    CHOICE: async (step, { choices, isAutoRolling, freeLocations, generationMode }) => {
        const rules = choices.priority?.rules?.[step.key];
        const diceSize = rules?.diceOverride;

        const activeTable = getTableForMode(step.table, generationMode, choices.type.name, step.key);
        if (!activeTable) return null;

        let promptText = step.prompt;
        if ((generationMode === 'Vanilla +' || generationMode === 'Kurovia') && choices.type.name === 'Trading Post') {
            if (step.key === 'recentHistory') promptText = 'Select a current passer-by:';
            if (step.key === 'specialty') promptText = "Select the Trading Post's Specialty (D100):";
            if (step.key === 'proprietorship') promptText = "Select the Trading Post's Proprietorship:";
        }

        // Some tables (e.g. leadership, when a proprietorship has been set) constrain
        // which entries are valid based on an earlier choice.
        let filteredTable = activeTable;
        if (step.key === 'leadership' && activeTable[0].rules?.requireProprietorship) {
            const proprietorshipName = choices.proprietorship?.name;
            filteredTable = activeTable.filter(item => {
                if (!item.rules || !item.rules.requireProprietorship) return true;
                return item.rules.requireProprietorship.includes(proprietorshipName);
            });
            if (filteredTable.length === 0) {
                filteredTable = activeTable; // no valid entries: fall back to the full table
            }
        }

        let choice;
        do {
            choice = isAutoRolling
                ? rollOnTable(filteredTable, diceSize)
                : await promptList(promptText, filteredTable.map(item => ({
                    name: `${chalk.white(formatRangeLabel(item))} ${chalk.bold(item.name)}: ${item.description || ''}`,
                    value: item,
                    disabled: Boolean(diceSize && item.dice > diceSize),
                })));

            if (!choice && isAutoRolling) continue;
            if (step.key === 'recentHistory' && choice.name === 'Reroll') continue;
            break;
        } while (true);

        console.log(`  ${chalk.magenta('Result:')} ${chalk.white(choice.name)}`);

        if (choice.rules?.farmsAndResources && !isAutoRolling) {
            console.log(chalk.yellow('      -> NOTE: This specialty requires a reroll on the Farms & Resources table if the result is 1-8.'));
        }

        if (choice.rules?.forceEnvironment && choices.type.name === 'Trading Post' && !choices.environment) {
            const envWeights = choice.rules.environmentWeights || { Coastal: 50, River: 50 };
            const roll = rollDice(1, 100);
            const envName = roll <= envWeights['Coastal'] ? 'Coastal' : 'River';
            choices.environment = { name: envName };
            console.log(chalk.yellow(`      -> Specialty forces environment: ${chalk.white(envName)}`));
        }

        if (choice.name === 'Port') {
            const roll = rollDice(1, 6);
            const envName = roll <= 3 ? 'Coastal' : 'River';
            const environmentChoice = environmentTable.find(e => e.name === envName);
            if (environmentChoice) {
                choices.environment = environmentChoice;
                console.log(chalk.yellow(`      -> Port origin automatically sets the environment to: ${chalk.white(envName)}`));
            }
        }

        if (choice.subTable === 'oligarchy') {
            console.log(chalk.cyan('    -> An Oligarchy has been established. Determining type...'));
            const subChoice = isAutoRolling
                ? rollOnTable(oligarchyTypeTable)
                : await promptList('Select the type of Oligarchy:', oligarchyTypeTable.map(item => ({
                    name: `[${item.dice}] ${chalk.bold(item.name)}`,
                    value: item,
                })));
            choice.subChoice = subChoice;
            console.log(`      ${chalk.magenta('Oligarchy Type:')} ${chalk.white(subChoice.name)}`);
            if (subChoice.name === 'Priests (Theocracy)') {
                freeLocations.push({ category: 'Non-Commercial', name: 'Place of Worship' });
                console.log(chalk.yellow(`      -> Gained a free location: ${chalk.white('Place of Worship')}`));
            }
        }

        if (choice.freeLocation) {
            if (choice.freeLocation.subTable) {
                if (choice.freeLocation.name.includes('Hired Help')) {
                    freeLocations.push({ category: 'Service', name: 'Hired Help' });
                    console.log(chalk.yellow(`      -> Gained a free service: ${chalk.white('Hired Help (Roll later)')}`));
                } else if (choice.freeLocation.name.includes('Magic Shop')) {
                    freeLocations.push({ category: 'Shop', name: 'Magic Shop - Misc' });
                    console.log(chalk.yellow(`      -> Gained a free shop: ${chalk.white('Magic Shop - Misc')}`));
                } else {
                    const subRoll = rollOnTable(choice.freeLocation.subTable);
                    freeLocations.push({ category: choice.freeLocation.category, name: subRoll.name });
                    console.log(chalk.yellow(`      -> Gained a free location: ${chalk.white(subRoll.name)}`));
                }
            } else {
                freeLocations.push(choice.freeLocation);
                console.log(chalk.yellow(`      -> Gained a free location: ${chalk.white(choice.freeLocation.name)}`));
            }
        }

        if (choice.freeLocations && Array.isArray(choice.freeLocations)) {
            choice.freeLocations.forEach(loc => {
                freeLocations.push(loc);
                console.log(chalk.yellow(`      -> Gained a free location: ${chalk.white(loc.name)}`));
            });
        }

        return { key: step.key, value: choice };
    },

    HIRED_HELP_SIZE_CHOICE: async (step, { isAutoRolling }) => {
        const choice = await getHiredHelpSize(isAutoRolling);
        console.log(`  ${chalk.magenta('Result:')} ${chalk.white(choice.name)}`);
        return { key: step.key, value: choice };
    },

    DERIVED: async (step, { choices, modifiers, isAutoRolling, generationMode }) => {
        const modifier = (modifiers[step.modifierKey] || 0) + (modifiers[`${step.modifierKey}Penalty`] || 0);
        const activeTable = getTableForMode(step.table, generationMode, choices.type.name, step.key);
        if (activeTable === null) return null;

        if (isAutoRolling) {
            const rules = choices.priority?.rules?.[step.key];
            const maxDie = getTableDieSize(activeTable);
            let baseRoll;
            let finalScore;
            do {
                baseRoll = rollDice(1, maxDie);
                finalScore = applyModifierAndClamp(baseRoll, modifier, 1, maxDie);
            } while (rules?.rerollRange && finalScore >= rules.rerollRange[0] && finalScore <= rules.rerollRange[1]);

            const result = activeTable[0].min !== undefined
                ? activeTable.find(item => finalScore >= item.min && finalScore <= item.max)
                : activeTable.find(item => finalScore === item.dice);

            if (result) {
                console.log(`  ${chalk.magenta('Result:')} ${chalk.white(result.name)}`);
                return { key: step.key, value: result, rollDetail: { base: baseRoll, modifier, final: finalScore } };
            }
            return null;
        }

        const choice = await promptList(`Select ${step.title}:`, activeTable.map(item => ({
            name: `[${formatRangeLabel(item).slice(1, -1)}] ${chalk.bold(item.name)}: ${item.description}`,
            value: item,
        })));
        console.log(`  ${chalk.magenta('Result:')} ${chalk.white(choice.name)}`);
        return { key: step.key, value: choice };
    },

    HARDSHIP: async (step, { modifiers, isAutoRolling, generationMode }) => {
        const activeTable = getTableForMode(step.table, generationMode, 'Village', step.key);

        const modifier = modifiers.hardshipLikelihood || 0;
        let likelihood;
        if (isAutoRolling) {
            const baseRoll = rollDice(1, 20);
            const finalScore = applyModifierAndClamp(baseRoll, modifier, 1, 20);
            likelihood = activeTable.find(item => finalScore >= item.min && finalScore <= item.max);
        } else {
            console.log(chalk.gray(`  (Current modifier for this roll is ${modifier >= 0 ? '+' : ''}${modifier})`));
            likelihood = await promptList(step.prompt, activeTable.map(item => ({
                name: `[${item.min}-${item.max}] ${chalk.bold(item.name)}: ${item.description}`,
                value: item,
            })));
        }
        console.log(`  ${chalk.magenta('Likelihood:')} ${chalk.white(likelihood.name)}`);

        if (likelihood.count === 0) return { key: step.key, value: [{ type: likelihood, outcomes: [] }] };

        const hardships = [];
        for (let i = 0; i < likelihood.count; i++) {
            console.log(chalk.cyan(`\n    -> Determining Hardship #${i + 1}...`));

            const typeTable = getTableForMode(hardshipTypeTable, generationMode, 'Village', 'hardshipType');
            const hardshipType = isAutoRolling
                ? rollOnTable(typeTable)
                : await promptList(`Select the type for Hardship #${i + 1}:`, typeTable.map(item => ({
                    name: `[${item.dice}] ${chalk.bold(item.name)}: ${item.description}`,
                    value: item,
                })));
            console.log(`      ${chalk.magenta('Type:')} ${chalk.white(hardshipType.name)}`);

            const outcomeTable = getTableForMode(hardshipOutcomeTable, generationMode, 'Village', 'hardshipOutcome');
            const outcomes = [];
            for (const attribute of hardshipType.modifiedAttributes) {
                const outcome = isAutoRolling
                    ? rollOnTable(outcomeTable)
                    : await promptList(`Select the outcome for the '${formatKeyName(attribute)}' attribute:`, outcomeTable.map(item => ({
                        name: `[${item.min}-${item.max}] ${chalk.bold(item.name)} (${item.modifier}): ${item.description}`,
                        value: item,
                    })));
                outcomes.push({ attribute, outcome });
                const penaltyKey = `${attribute}Penalty`;
                modifiers[penaltyKey] = (modifiers[penaltyKey] || 0) + outcome.modifier;
                console.log(`        ${chalk.gray(`- Outcome for ${formatKeyName(attribute)}:`)} ${chalk.white(outcome.name)} (${chalk.red(outcome.modifier)})`);
            }
            hardships.push({ type: hardshipType, outcomes });
        }
        return { key: step.key, value: hardships };
    },

    MULTIPLE: async (step, { choices, isAutoRolling, generationMode }) => {
        let numberOfItems = 0;
        if (choices.size && step.countSource[choices.size.name]) {
            const calcData = step.countSource[choices.size.name];
            numberOfItems = rollDice(calcData.dieCount, calcData.dieSize) + calcData.bonus;
        }

        const activeTable = getTableForMode(step.table, generationMode, choices.type.name, step.key);
        if (step.stepName === 'Services' && choices.specialty?.modifiers?.serviceRolls) {
            numberOfItems += choices.specialty.modifiers.serviceRolls;
            console.log(chalk.yellow(`      -> Specialty adds +${choices.specialty.modifiers.serviceRolls} to service rolls.`));
        }
        console.log(chalk.bold.cyan(`\nThis settlement has ${numberOfItems} ${step.stepName.toLowerCase()}.`));

        const choiceMethod = isAutoRolling
            ? 'Auto-Roll'
            : await promptList('How would you like to determine them?', ['Auto-Roll', 'Manual Selection']);

        const chosenItems = [];
        if (choiceMethod === 'Auto-Roll') {
            if (!isAutoRolling) console.log(chalk.gray('Auto-rolling the selection...'));
            for (let i = 0; i < numberOfItems; i++) {
                const roll = rollDice(1, 100);
                const item = activeTable.find(s => roll >= s.min && roll <= s.max);
                if (item) chosenItems.push({ item, size: item.name.includes('Hired Help') ? rollHiredHelpSize() : null });
            }
            if (chosenItems.length === 0) {
                console.log(chalk.gray('  -> None were generated.'));
            } else {
                chosenItems.forEach(entry => console.log(`${chalk.green('  -')} ${chalk.white(entry.item.name)}${entry.size ? chalk.gray(` (Size: ${entry.size.name})`) : ''}`));
            }
        } else {
            while (chosenItems.length < numberOfItems) {
                console.clear();
                console.log(chalk.bold.yellow(`\n--- Manual ${step.stepName} Selection ---`));
                console.log(chalk.white(`You can select up to ${numberOfItems}. (${chosenItems.length} selected so far)`));
                if (chosenItems.length > 0) console.log(chalk.gray('Current Items: ' + chosenItems.map(e => e.item.name).join(', ')));

                const manualItemChoice = await promptList('Select an item to add:', [
                    { name: chalk.bold.red("--- I'm done selecting ---"), value: 'done' },
                    { type: 'separator' },
                    ...activeTable.map(item => ({ name: `[${String(item.min).padStart(2, '0')}-${String(item.max).padStart(2, '0')}] ${chalk.bold(item.name)}`, value: item })),
                ]);
                if (manualItemChoice === 'done') break;
                chosenItems.push({ item: manualItemChoice, size: manualItemChoice.name.includes('Hired Help') ? await getHiredHelpSize(false) : null });
            }
        }
        return { key: step.key, value: chosenItems };
    },

    BREAKPOINT: async (step, { modeState }) => {
        if (modeState.current === 'autoRollAll') {
            console.log(chalk.gray(`--- Reached ${step.stepName}, continuing automatically. ---`));
            return null;
        }
        if (modeState.current === 'autoRollSection') modeState.current = 'manual';

        console.log(chalk.bold.green(`\n--- End of ${step.stepName} ---`));
        const breakChoice = await promptList('What would you like to do?', ['Continue', 'Auto-Roll: Section', 'Auto-Roll: Finish', 'Done']);
        if (breakChoice === 'Auto-Roll: Section') modeState.current = 'autoRollSection';
        else if (breakChoice === 'Auto-Roll: Finish') modeState.current = 'autoRollAll';
        else if (breakChoice === 'Done') modeState.generationComplete = true;
        return null;
    },

    WORSHIP_PLACES: async (step, { choices, isAutoRolling }) => {
        let numberOfWorshipPlaces = 0;
        if (Array.isArray(step.countSource)) {
            const decision = isAutoRolling
                ? rollOnTable(step.countSource)
                : await promptList(`Select presence of worship places for this ${choices.type.name}:`, step.countSource.map(item => ({
                    name: `[${item.dice}] ${chalk.bold(item.name)}: ${item.description}`,
                    value: item,
                })));
            numberOfWorshipPlaces = decision.count || 0;
        } else {
            const sizeName = choices.size.name;
            const countDataKey = Object.keys(step.countSource).find(key => key.includes(sizeName)) || Object.keys(step.countSource)[0];
            const countData = step.countSource[countDataKey];
            if (typeof countData === 'number') {
                numberOfWorshipPlaces = countData;
            } else if (typeof countData === 'object') {
                numberOfWorshipPlaces = rollDice(countData.dieCount, countData.dieSize) + countData.bonus;
            }
        }

        if (choices.specialty?.rules?.guaranteedWorship && numberOfWorshipPlaces === 0) {
            numberOfWorshipPlaces = 1;
            console.log(chalk.yellow('      -> Specialty guarantees a place of worship.'));
        }
        console.log(`  ${chalk.magenta('Result:')} This ${choices.type.name.toLowerCase()} has ${chalk.white(numberOfWorshipPlaces)} place(s) of worship.`);
        if (numberOfWorshipPlaces === 0 || !step.table) return { key: step.key, value: [] };

        const generatedPlaces = [];
        for (let i = 0; i < numberOfWorshipPlaces; i++) {
            console.log(chalk.cyan(`\n    -> Generating Place of Worship #${i + 1}...`));
            const worshipSize = isAutoRolling
                ? rollOnTable(step.table)
                : await promptList('Select its size:', step.table.map(item => ({
                    name: `[${item.min}-${item.max}] ${chalk.bold(item.name)}: ${item.description}`,
                    value: item,
                })));
            console.log(`      ${chalk.magenta('Size:')} ${chalk.white(worshipSize.name)}`);

            const fervency = isAutoRolling
                ? rollOnTable(fervencyTable)
                : await promptList('Select its fervency:', fervencyTable.map(item => ({
                    name: `[${item.min}-${item.max}] ${chalk.bold(item.name)}: ${item.description}`,
                    value: item,
                })));
            console.log(`      ${chalk.magenta('Fervency:')} ${chalk.white(fervency.name)}`);

            generatedPlaces.push({ size: worshipSize, fervency });
        }
        return { key: step.key, value: generatedPlaces };
    },

    GATHERING_PLACES: async (step, { choices, isAutoRolling }) => {
        let numberOfPlaces = 0;
        if (isAutoRolling) {
            const countData = step.countSource[choices.size.name];
            if (typeof countData === 'number') {
                numberOfPlaces = countData;
            } else if (typeof countData === 'object') {
                numberOfPlaces = Math.max(0, rollDice(countData.dieCount, countData.dieSize) + countData.bonus);
            }
        } else {
            const count = await promptList('Select the number of gathering places:', [
                { name: '0-1 (Typical for Very Small villages)', value: 1 },
                { name: '1 (Typical for Small villages)', value: 2 },
                { name: '1-2 (Typical for Medium/Large villages)', value: 3 },
                { name: '2-3 (Typical for Very Large villages)', value: 4 },
            ]);
            if (count === 1) numberOfPlaces = rollDice(1, 2) - 1;
            else if (count === 2) numberOfPlaces = 1;
            else if (count === 3) numberOfPlaces = rollDice(1, 2);
            else if (count === 4) numberOfPlaces = rollDice(1, 2) + 1;
        }
        console.log(`  ${chalk.magenta('Result:')} This village has ${chalk.white(numberOfPlaces)} place(s) of gathering.`);
        if (numberOfPlaces === 0) return { key: step.key, value: [] };

        const generatedPlaces = [];
        for (let i = 0; i < numberOfPlaces; i++) {
            console.log(chalk.cyan(`\n    -> Generating Place of Gathering #${i + 1}...`));
            const place = isAutoRolling
                ? rollOnTable(gatheringPlacesTable)
                : await promptList(`Select the type for Gathering Place #${i + 1}:`, gatheringPlacesTable.map(item => ({
                    name: `[${item.dice}] ${chalk.bold(item.name)}: ${item.description}`,
                    value: item,
                })));
            console.log(`      ${chalk.magenta('Type:')} ${chalk.white(place.name)}`);
            generatedPlaces.push(place);
        }
        return { key: step.key, value: generatedPlaces };
    },

    VILLAGE_LOCATIONS: async (step, { choices, isAutoRolling }) => {
        let numberOfLocations = 0;
        if (isAutoRolling) {
            const countData = step.countSource[choices.size.name];
            if (countData) numberOfLocations = Math.max(0, rollDice(countData.dieCount, countData.dieSize) + countData.bonus);
        } else {
            numberOfLocations = await promptList('Select the number of other locations:', [
                { name: '1 (Typical for Very Small/Small villages)', value: 1 },
                { name: '2 (Common for Medium villages)', value: 2 },
                { name: '3 (Common for Large villages)', value: 3 },
                { name: '4 (Common for Very Large villages)', value: 4 },
                { name: '5 (Possible for Very Large villages)', value: 5 },
            ]);
        }
        console.log(`  ${chalk.magenta('Result:')} This village has ${chalk.white(numberOfLocations)} other location(s).`);
        if (numberOfLocations === 0) return { key: step.key, value: [] };

        const generatedLocations = [];
        for (let i = 0; i < numberOfLocations; i++) {
            console.log(chalk.cyan(`\n    -> Generating Other Location #${i + 1}...`));
            const location = isAutoRolling
                ? rollOnTable(otherLocationsTable)
                : await promptList(`Select the type for Other Location #${i + 1}:`, otherLocationsTable.map(item => ({
                    name: `[${item.min}-${item.max}] ${chalk.bold(item.name)}`,
                    value: item,
                })), { pageSize: 15 });

            if (location.name === 'Burned down or abandoned business') {
                console.log(chalk.yellow('      -> A ruined business found! Determining what it used to be...'));
                const filteredTable = otherLocationsTable.filter(l => l.name !== 'Burned down or abandoned business');
                const formerLocation = isAutoRolling
                    ? rollOnTable(filteredTable)
                    : await promptList('What was this business before it was abandoned?', filteredTable.map(item => ({
                        name: `[${item.min}-${item.max}] ${chalk.bold(item.name)}`,
                        value: item,
                    })), { pageSize: 15 });

                const ruinedLocation = {
                    name: `${location.name} (Formerly a ${formerLocation.name})`,
                    description: `${location.description} It used to be a ${formerLocation.name.toLowerCase()}.`,
                };
                generatedLocations.push(ruinedLocation);
                console.log(`      ${chalk.magenta('Type:')} ${chalk.white(ruinedLocation.name)}`);
            } else {
                generatedLocations.push(location);
                console.log(`      ${chalk.magenta('Type:')} ${chalk.white(location.name)}`);
            }
        }
        return { key: step.key, value: generatedLocations };
    },

    FARMS_AND_RESOURCES: async (step, { choices, isAutoRolling }) => {
        let numberOfRolls = 0;
        if (isAutoRolling) {
            numberOfRolls = step.countSource[choices.size.name];
        } else {
            numberOfRolls = await promptList('Select the number of farms and resources rolls:', [
                { name: `1 roll (Typical for ${chalk.bold('Very Small')} towns)`, value: 1 },
                { name: `2 rolls (Typical for ${chalk.bold('Small/Medium')} towns)`, value: 2 },
                { name: `3 rolls (Typical for ${chalk.bold('Large/Very Large')} towns)`, value: 3 },
            ]);
        }
        console.log(`  ${chalk.magenta('Result:')} This town has ${chalk.white(numberOfRolls)} farm(s) and/or resource location(s).`);
        if (numberOfRolls === 0) return { key: step.key, value: [] };

        const generatedResources = [];
        for (let i = 0; i < numberOfRolls; i++) {
            console.log(chalk.cyan(`\n    -> Generating Farm/Resource #${i + 1}...`));
            const resource = isAutoRolling
                ? rollOnTable(farmsAndResourcesTable)
                : await promptList(`Select the type for Farm/Resource #${i + 1}:`, farmsAndResourcesTable.map(item => ({
                    name: `[${item.min}-${item.max}] ${chalk.bold(item.name)}: ${item.description}`,
                    value: item,
                })));
            if (resource.name !== 'None') {
                generatedResources.push(resource);
                console.log(`      ${chalk.magenta('Type:')} ${chalk.white(resource.name)}`);
            } else {
                console.log(`      ${chalk.magenta('Type:')} ${chalk.gray(resource.name)} (No new resource added for this roll)`);
            }
        }
        return { key: step.key, value: generatedResources };
    },

    NON_COMMERCIAL_LOCATIONS: async (step, { choices, isAutoRolling, freeLocations }) => {
        let numberOfLocations = 0;
        if (isAutoRolling) {
            numberOfLocations = step.countSource[choices.size.name];
        } else {
            numberOfLocations = await promptList('Select the number of non-commercial locations:', [
                { name: `1 (Typical for ${chalk.bold('Very Small')} towns)`, value: 1 },
                { name: `2 (Typical for ${chalk.bold('Small')} towns)`, value: 2 },
                { name: `3 (Typical for ${chalk.bold('Medium')} towns)`, value: 3 },
                { name: `4 (Typical for ${chalk.bold('Large')} towns)`, value: 4 },
                { name: `5 (Typical for ${chalk.bold('Very Large')} towns)`, value: 5 },
            ]);
        }

        const generatedTypes = [];
        const freebies = freeLocations.filter(loc => loc.category === 'Non-Commercial');
        if (freebies.length > 0) {
            console.log(chalk.yellow(`\n    -> Found ${freebies.length} free non-commercial location(s) from Priority.`));
            freebies.forEach(loc => generatedTypes.push(loc.name));
        }

        const remainingLocations = numberOfLocations - freebies.length;
        console.log(`  ${chalk.magenta('Result:')} This town has ${chalk.white(numberOfLocations)} non-commercial location type(s) (${freebies.length} free, ${remainingLocations > 0 ? remainingLocations : 0} to generate).`);

        for (let i = 0; i < remainingLocations; i++) {
            console.log(chalk.cyan(`\n    -> Generating Non-Commercial Location #${generatedTypes.length + 1}...`));
            const locationType = isAutoRolling
                ? rollOnTable(nonCommercialLocationTypeTable)
                : await promptList(`Select the type for Non-Commercial Location #${generatedTypes.length + 1}:`, nonCommercialLocationTypeTable.map(item => ({
                    name: `[${item.dice}] ${chalk.bold(item.name)}`,
                    value: item.name,
                })));
            generatedTypes.push(locationType);
            console.log(`      ${chalk.magenta('Type:')} ${chalk.white(locationType)}`);
        }
        return { key: 'nonCommercialTypes', value: generatedTypes };
    },

    FLESH_OUT_NON_COMMERCIAL: async (step, { choices, isAutoRolling }) => {
        const typesToGenerate = choices.nonCommercialTypes || [];
        if (typesToGenerate.length === 0) return { key: 'nonCommercialLocations', value: [] };

        const locations = [];
        for (const type of typesToGenerate) {
            console.log(chalk.cyan(`\n    -> Defining the ${chalk.bold(type)}...`));
            const locationDetails = { type };

            if (type === 'Place of Education') {
                const detail = isAutoRolling
                    ? rollOnTable(placesOfEducationTable)
                    : await promptList(`Select the specific type of ${type}:`, placesOfEducationTable.map(item => ({
                        name: `[${item.dice}] ${chalk.bold(item.name)}: ${item.description}`,
                        value: item,
                    })));
                locationDetails.details = detail;
                console.log(`      ${chalk.magenta('Specifics:')} ${chalk.white(detail.name)}`);
            } else if (type === 'Place of Gathering') {
                const detail = isAutoRolling
                    ? rollOnTable(townPlacesOfGatheringTable)
                    : await promptList(`Select the specific type of ${type}:`, townPlacesOfGatheringTable.map(item => ({
                        name: `[${item.dice}] ${chalk.bold(item.name)}: ${item.description}`,
                        value: item,
                    })));
                locationDetails.details = detail;
                console.log(`      ${chalk.magenta('Specifics:')} ${chalk.white(detail.name)}`);
            } else if (type === 'Place of Government' || type === 'Town Hall') {
                const detail = isAutoRolling
                    ? rollOnTable(placesOfGovernmentTable)
                    : await promptList(`Select the specific type of ${type}:`, placesOfGovernmentTable.map(item => ({
                        name: `[${item.dice}] ${chalk.bold(item.name)}: ${item.description}`,
                        value: item,
                    })));
                locationDetails.details = detail;
                console.log(`      ${chalk.magenta('Specifics:')} ${chalk.white(detail.name)}`);
            } else if (type === 'Place of Worship') {
                const size = isAutoRolling
                    ? rollOnTable(townPlaceOfWorshipSizeTable)
                    : await promptList('Select its size:', townPlaceOfWorshipSizeTable.map(item => ({
                        name: `[${item.min}-${item.max}] ${chalk.bold(item.name)}: ${item.description}`,
                        value: item,
                    })));
                const fervency = isAutoRolling
                    ? rollOnTable(townFervencyTable)
                    : await promptList('Select its fervency:', townFervencyTable.map(item => ({
                        name: `[${item.min}-${item.max}] ${chalk.bold(item.name)}: ${item.description}`,
                        value: item,
                    })));
                const alignment = isAutoRolling
                    ? rollOnTable(alignmentOfTheFaithTable)
                    : await promptList('Select its alignment:', alignmentOfTheFaithTable.map(item => ({
                        name: `[${item.min}-${item.max}] ${chalk.bold(item.name)}`,
                        value: item,
                    })));
                locationDetails.details = { size, fervency, alignment };
                console.log(`      ${chalk.magenta('Size:')} ${chalk.white(size.name)}`);
                console.log(`      ${chalk.magenta('Fervency:')} ${chalk.white(fervency.name)}`);
                console.log(`      ${chalk.magenta('Alignment:')} ${chalk.white(alignment.name)}`);
            }

            locations.push(locationDetails);
        }
        return { key: 'nonCommercialLocations', value: locations };
    },

    COMMERCIAL_LOCATIONS: async (step, { choices, isAutoRolling }) => {
        let sizeForCommerce = choices.size.name;
        if (choices.priority?.rules?.commercialLocations?.sizeCategoryIncrease) {
            const sizeOrder = ['Very Small', 'Small', 'Medium', 'Large', 'Very Large'];
            const newIndex = Math.min(sizeOrder.indexOf(sizeForCommerce) + 1, sizeOrder.length - 1);
            sizeForCommerce = sizeOrder[newIndex];
            console.log(chalk.yellow(`      -> Economic Priority has increased the effective size for commerce to: ${chalk.white(sizeForCommerce)}`));
        }

        const numberOfLocations = isAutoRolling
            ? step.countSource[sizeForCommerce]
            : await promptList('Select the number of commercial locations:', [
                { name: `4 (Typical for ${chalk.bold('Very Small')} towns)`, value: 4 },
                { name: `6 (Typical for ${chalk.bold('Small')} towns)`, value: 6 },
                { name: `8 (Typical for ${chalk.bold('Medium')} towns)`, value: 8 },
                { name: `10 (Typical for ${chalk.bold('Large')} towns)`, value: 10 },
                { name: `12 (Typical for ${chalk.bold('Very Large')} towns)`, value: 12 },
            ]);
        console.log(chalk.bold.cyan(`\nThis town has a total of ${numberOfLocations} commercial locations.`));

        let numberOfShops = 0;
        if (isAutoRolling) {
            for (let i = 0; i < numberOfLocations; i++) {
                if (rollDice(1, 6) <= 3) numberOfShops++;
            }
        } else {
            const shopChoices = Array.from({ length: numberOfLocations + 1 }, (_, i) => ({ name: `${i} Shops`, value: i }));
            numberOfShops = await promptList(`How many of the ${numberOfLocations} commercial locations should be Shops?`, shopChoices);
        }
        const numberOfServices = numberOfLocations - numberOfShops;
        console.log(`  ${chalk.magenta('Result:')} This town has ${chalk.white(numberOfShops)} shop(s) and ${chalk.white(numberOfServices)} service(s).`);

        const generatedShops = [];
        if (numberOfShops > 0) {
            console.log(chalk.bold.cyan('\n--- Selecting Shops ---'));
            for (let i = 0; i < numberOfShops; i++) {
                console.log(chalk.cyan(`\n    -> Generating Shop #${i + 1}...`));
                const shop = isAutoRolling
                    ? rollOnTable(shopsTable, 100)
                    : await promptList(`Select Shop #${i + 1}:`, shopsTable.map(item => ({
                        name: `[${item.min}-${item.max}] ${chalk.bold(item.name)}`,
                        value: item,
                    })), { pageSize: 15 });
                const shopResult = { item: shop };
                if (shop.name.includes('Hired Help')) shopResult.size = await getHiredHelpSize(isAutoRolling);
                generatedShops.push(shopResult);
                console.log(`      ${chalk.magenta('Type:')} ${chalk.white(shop.name)}`);
                if (shopResult.size) console.log(`        ${chalk.magenta('Size:')} ${chalk.white(shopResult.size.name)}`);
            }
        }

        const generatedServices = [];
        if (numberOfServices > 0) {
            console.log(chalk.bold.cyan('\n--- Selecting Services ---'));
            for (let i = 0; i < numberOfServices; i++) {
                console.log(chalk.cyan(`\n    -> Generating Service #${i + 1}...`));
                const service = isAutoRolling
                    ? rollOnTable(servicesTable, 100)
                    : await promptList(`Select Service #${i + 1}:`, servicesTable.map(item => ({
                        name: `[${item.min}-${item.max}] ${chalk.bold(item.name)}`,
                        value: item,
                    })), { pageSize: 15 });
                const serviceResult = { item: service };
                if (service.name.includes('Hired Help')) serviceResult.size = await getHiredHelpSize(isAutoRolling);
                generatedServices.push(serviceResult);
                console.log(`      ${chalk.magenta('Type:')} ${chalk.white(service.name)}`);
                if (serviceResult.size) console.log(`        ${chalk.magenta('Size:')} ${chalk.white(serviceResult.size.name)}`);
            }
        }

        return { key: step.key, value: { shops: generatedShops, services: generatedServices } };
    },

    OUTSIDE_THE_CITY: async (step, { choices, isAutoRolling }) => {
        const numberOfRolls = isAutoRolling
            ? (step.countSource[choices.size.name] || 0)
            : await promptList('Select the number of rolls for features outside the city:', [
                { name: `5 rolls (Typical for ${chalk.bold('Very Small')} cities)`, value: 5 },
                { name: `4 rolls (Typical for ${chalk.bold('Small')} cities)`, value: 4 },
                { name: `3 rolls (Typical for ${chalk.bold('Medium')} cities)`, value: 3 },
                { name: `2 rolls (Typical for ${chalk.bold('Large')} cities)`, value: 2 },
                { name: `1 roll (Typical for ${chalk.bold('Very Large')} cities)`, value: 1 },
            ]);
        console.log(`  ${chalk.magenta('Result:')} This city has ${chalk.white(numberOfRolls)} feature(s) outside its walls.`);
        if (numberOfRolls === 0) return { key: step.key, value: [] };

        const specialRules = choices.priority?.rules?.outsideTheCity;
        const generatedFeatures = [];
        for (let i = 0; i < numberOfRolls; i++) {
            console.log(chalk.cyan(`\n    -> Generating Outside Feature #${i + 1}...`));
            let feature;

            if (i === 0 && specialRules) {
                if (isAutoRolling) {
                    console.log(chalk.yellow("      -> Applying 'Production' Priority rule to first roll..."));
                    let roll;
                    do {
                        roll = rollDice(1, specialRules.diceOverride);
                    } while (roll >= specialRules.rerollRange[0] && roll <= specialRules.rerollRange[1]);
                    feature = step.table.find(item => roll >= item.min && roll <= item.max);
                    if (feature) console.log(chalk.gray(`      (Rolled a ${roll} on a d${specialRules.diceOverride}, resulting in "${feature.name}")`));
                } else {
                    console.log(chalk.yellow("      -> NOTE: The 'Production' Priority suggests rolling a d10 and rerolling 1-4 for this first feature."));
                }
            }

            if (!feature) {
                feature = isAutoRolling
                    ? rollOnTable(step.table)
                    : await promptList(`Select the feature for Outside Location #${i + 1}:`, step.table.map(item => ({
                        name: `[${item.min}-${item.max}] ${chalk.bold(item.name)}: ${item.description}`,
                        value: item,
                    })), { pageSize: 15 });
            }

            if (feature && feature.name !== 'None') {
                generatedFeatures.push(feature);
                console.log(`      ${chalk.magenta('Type:')} ${chalk.white(feature.name)}`);
            } else {
                console.log(`      ${chalk.magenta('Type:')} ${chalk.gray(feature ? feature.name : 'Invalid Roll')} (No new feature added for this roll)`);
            }
        }
        return { key: step.key, value: generatedFeatures };
    },

    // District generation is the deepest step: pick a count, roll each district's
    // type, then flesh out condition/housing/entry/crime/locations for every one.
    DISTRICTS: async (step, { choices, modifiers, isAutoRolling }) => {
        const numberTable = step.tables?.number || numberOfDistrictsTable;
        const numMod = modifiers.numberOfDistricts || 0;

        let numResult;
        if (isAutoRolling) {
            const finalScore = applyModifierAndClamp(rollDice(1, 20), numMod, 1, 20);
            numResult = numberTable.find(item => finalScore >= item.min && finalScore <= item.max);
        } else {
            if (!step.tables?.number) console.log(chalk.gray(`  (Current modifier for this roll is ${numMod >= 0 ? '+' : ''}${numMod})`));
            numResult = await promptList('Select the number of districts:', numberTable.map(item => ({
                name: step.tables?.number ? `[${item.min}-${item.max}] ${item.value}` : `[${item.min}-${item.max}] ${chalk.bold(item.name)}`,
                value: item,
            })));
        }

        const totalDistricts = numResult.value;
        console.log(`  ${chalk.magenta('Result:')} The settlement has ${chalk.white(totalDistricts)} districts.`);

        const generatedDistricts = [];
        const freeDistrictName = choices.priority?.rules?.districts?.free || choices.leadership?.rules?.districts?.free;
        if (freeDistrictName) {
            const freeDistrictType = districtTypeTable.find(d => d.name === freeDistrictName);
            if (freeDistrictType) {
                generatedDistricts.push({ type: freeDistrictType, locations: { included: [], notable: [], additional: [] } });
                console.log(chalk.yellow(`      -> Gained a free '${freeDistrictType.name}' district.`));
            }
        }

        const remainingDistricts = totalDistricts - generatedDistricts.length;
        const isWaterAdjacent = choices.environment?.name === 'Coastal' || choices.environment?.name === 'River';
        for (let i = 0; i < remainingDistricts; i++) {
            console.log(chalk.cyan(`\n    -> Generating District #${generatedDistricts.length + 1}...`));
            let districtType;
            do {
                districtType = isAutoRolling
                    ? rollOnTable(districtTypeTable)
                    : await promptList(`Select the type for District #${generatedDistricts.length + 1}:`, districtTypeTable.map(item => ({
                        name: `[${item.dice}] ${chalk.bold(item.name)}`,
                        value: item,
                        disabled: (item.name === 'Docks' && !isWaterAdjacent) ? 'City is not adjacent to water' : false,
                    })));
                if (districtType.name === 'Docks' && !isWaterAdjacent && isAutoRolling) {
                    console.log(chalk.yellow('      -> Rolled "Docks" but city is not near water. Rerolling...'));
                    continue;
                }
                break;
            } while (true);
            generatedDistricts.push({ type: districtType, locations: { included: [], notable: [], additional: [] } });
            console.log(`      ${chalk.magenta('Type:')} ${chalk.white(districtType.name)}`);
        }

        const generalConditionIndex = DISTRICT_CONDITION_ORDER.indexOf(choices.generalCondition.name);
        const generalCrimeName = choices.generalCrime ? choices.generalCrime.name : choices.crime.name;
        const generalCrimeIndex = DISTRICT_CRIME_ORDER.indexOf(generalCrimeName);

        for (const district of generatedDistricts) {
            await populateDistrict(district, {
                choices, modifiers, isAutoRolling, step,
                generalConditionIndex, generalCrimeIndex,
            });
        }

        return { key: 'districts', value: generatedDistricts };
    },

    NOTEWORTHY_OFFICIAL: async (step, { isAutoRolling }) => {
        console.log(chalk.cyan('\n    -> Generating a Noteworthy Official...'));
        const officialTable = step.table || officialsTable;
        const competenceTable = step.subTable || officialCompetenceTable;

        const official = isAutoRolling
            ? rollOnTable(officialTable)
            : await promptList("Select the official's role:", officialTable.map(item => ({
                name: `[${item.dice}] ${chalk.bold(item.name)}: ${item.description}`,
                value: item,
            })));
        console.log(`      ${chalk.magenta('Role:')} ${chalk.white(official.name)}`);

        const competence = isAutoRolling
            ? rollOnTable(competenceTable)
            : await promptList('Select their competence level:', competenceTable.map(item => ({
                name: `[${formatRangeLabel(item).slice(1, -1)}] ${chalk.bold(item.name)}: ${item.description}`,
                value: item,
            })));
        console.log(`      ${chalk.magenta('Competence:')} ${chalk.white(competence.name)}`);

        return { key: step.key, value: { official, competence } };
    },

    GENERATE_LOCATION_QUALITY: async (step, { choices, isAutoRolling }) => {
        if (!choices.districts || choices.districts.length === 0) return null;

        const shouldGenerate = isAutoRolling
            ? true
            : await promptConfirm('Do you want to generate a quality level for each location in the city?');
        if (!shouldGenerate) {
            console.log(chalk.gray('  Skipping location quality generation.'));
            return null;
        }

        console.log(chalk.bold.cyan('\n--- Generating Location Quality ---'));
        for (const district of choices.districts) {
            console.log(chalk.cyan(`\n  Processing locations in the ${district.type.name} District...`));
            const allLocations = [...district.locations.included, ...district.locations.notable, ...district.locations.additional];
            for (const location of allLocations) {
                if (location.name.includes('[')) continue;

                let quality;
                if (location.qualityOverride) {
                    quality = location.qualityOverride;
                } else if (isAutoRolling) {
                    quality = rollOnTable(LOCATION_QUALITY_TABLE, 12);
                } else {
                    quality = await promptList(`Select quality for: ${chalk.white(location.name)}`, LOCATION_QUALITY_TABLE.map(item => ({
                        name: `[${item.min}-${item.max}] ${item.name}`,
                        value: { name: item.name },
                    })));
                }
                if (quality) location.name = `${location.name} ${chalk.yellow(`[${quality.name}]`)}`;
            }
        }
        return null;
    },

    BENEATH_THE_SURFACE: async (step, { isAutoRolling }) => {
        console.log(chalk.cyan("\n    -> Determining what's happening beneath the surface..."));

        const intrigue = isAutoRolling
            ? rollOnTable(step.table)
            : await promptList('Select the hidden intrigue:', step.table.map(item => ({
                name: `[${item.dice}] ${chalk.bold(item.name)}: ${item.description}`,
                value: item,
            })));
        console.log(`      ${chalk.magenta('Intrigue:')} ${chalk.white(intrigue.name)}`);

        const awareness = isAutoRolling
            ? rollOnTable(step.subTable)
            : await promptList("Select the public's awareness level:", step.subTable.map(item => ({
                name: `[${item.dice}] ${chalk.bold(item.name)}: ${item.description}`,
                value: item,
            })));
        console.log(`      ${chalk.magenta('Awareness:')} ${chalk.white(awareness.name)}`);

        return { key: step.key, value: { intrigue, awareness } };
    },

    SUB_ROLL_MULTIPLE: async (step, { choices, isAutoRolling }) => {
        let numberOfRolls = 0;
        if (isAutoRolling) {
            numberOfRolls = step.countSource[choices.size.name] || 0;
        } else {
            const sizeChoices = Object.keys(step.countSource).map(key => ({
                name: `${step.countSource[key]} roll(s) (Typical for ${chalk.bold(key)} capitals)`,
                value: step.countSource[key],
            }));
            numberOfRolls = await promptList('Select the number of rolls for features outside the capital:', sizeChoices);
        }
        console.log(`  ${chalk.magenta('Result:')} This capital has ${chalk.white(numberOfRolls)} feature(s) outside its walls.`);
        if (numberOfRolls === 0) return { key: step.key, value: [] };

        const generatedFeatures = [];
        for (let i = 0; i < numberOfRolls; i++) {
            console.log(chalk.cyan(`\n    -> Generating Outside Feature #${i + 1}...`));
            let feature = isAutoRolling
                ? rollOnTable(step.table)
                : await promptList(`Select the feature for Outside Location #${i + 1}:`, step.table.map(item => ({
                    name: `[${item.min}-${item.max}] ${chalk.bold(item.name)}: ${item.description}`,
                    value: item,
                })));

            if (feature && feature.subTable) {
                console.log(chalk.cyan(`      -> Sub-roll required for "${feature.name}"...`));
                const subRoll = isAutoRolling
                    ? rollOnTable(feature.subTable, feature.subTableDice)
                    : await promptList('Select the sub-option:', feature.subTable.map(item => ({
                        name: `[${item.min}-${item.max}] ${item.text}`,
                        value: item,
                    })));
                feature = { ...feature, name: `${feature.name} (${subRoll.text})` };
            }

            if (feature && feature.name !== 'None') {
                generatedFeatures.push(feature);
                console.log(`      ${chalk.magenta('Type:')} ${chalk.white(feature.name)}`);
            } else {
                console.log(`      ${chalk.magenta('Type:')} ${chalk.gray(feature ? feature.name : 'Invalid Roll')} (No new feature added for this roll)`);
            }
        }
        return { key: step.key, value: generatedFeatures };
    },

    NUMBER_OF_LEADERS: async (step, { isAutoRolling }) => {
        const weightedRoll = () => {
            const roll = Math.random() * 100;
            if (roll < 5) return 1;
            if (roll < 15) return 2;
            if (roll < 35) return 3;
            if (roll < 55) return 4;
            if (roll < 75) return 5;
            if (roll < 85) return 6;
            if (roll < 90) return 7;
            if (roll < 95) return 8;
            return 9;
        };

        let numberOfLeaders;
        if (isAutoRolling) {
            numberOfLeaders = weightedRoll();
        } else {
            const choiceMethod = await promptList('How would you like to determine the number of leaders?', ['Auto-Roll (Weighted)', 'Manual Selection']);
            numberOfLeaders = choiceMethod === 'Auto-Roll (Weighted)'
                ? weightedRoll()
                : await promptList('Select the number of leaders:', Array.from({ length: 9 }, (_, i) => i + 1));
        }
        console.log(`  ${chalk.magenta('Result:')} The capital has ${chalk.white(numberOfLeaders)} leader(s).`);
        return { key: step.key, value: numberOfLeaders };
    },

    LEADER_DETAILS: async (step, { choices, isAutoRolling }) => {
        const count = choices.numberOfLeaders;
        const leaders = [];
        console.log(chalk.bold.cyan(`\n--- Generating Details for ${count} Leader(s) ---`));

        for (let i = 1; i <= count; i++) {
            console.log(chalk.cyan(`\n  -> Leader #${i}...`));

            const lifestyle = isAutoRolling
                ? rollOnTable(capitalLifestyleTable)
                : await promptList(`Select lifestyle for Leader #${i}:`, capitalLifestyleTable.map(item => ({
                    name: `[${item.min}-${item.max || item.min}] ${chalk.bold(item.name)}`,
                    value: item,
                })));
            console.log(`      ${chalk.magenta('Lifestyle:')} ${chalk.white(lifestyle.name)}`);

            const resMod = lifestyle.modifiers?.residence || 0;
            const maxDie = getTableDieSize(capitalResidenceTable);
            let residence;
            if (isAutoRolling) {
                const baseRoll = rollDice(1, maxDie);
                const finalScore = applyModifierAndClamp(baseRoll, resMod, 1, maxDie);
                residence = capitalResidenceTable.find(item => item.dice === finalScore);
                console.log(`      ${chalk.magenta('Residence:')} ${chalk.white(residence.name)} ${chalk.gray(`(Rolled ${baseRoll}, Mod ${resMod >= 0 ? '+' : ''}${resMod})`)}`);
            } else {
                console.log(chalk.gray(`      (Residence modifier from lifestyle: ${resMod >= 0 ? '+' : ''}${resMod})`));
                residence = await promptList(`Select residence for Leader #${i}:`, capitalResidenceTable.map(item => ({
                    name: `[${item.dice}] ${chalk.bold(item.name)}`,
                    value: item,
                })));
            }

            const intent = isAutoRolling
                ? rollOnTable(capitalIntentTable)
                : await promptList(`Select intent for Leader #${i}:`, capitalIntentTable.map(item => ({
                    name: `[${item.min}-${item.max}] ${chalk.bold(item.name)}`,
                    value: item,
                })));
            console.log(`      ${chalk.magenta('Intent:')} ${chalk.white(intent.name)}`);

            leaders.push({ id: i, lifestyle, residence, intent });
        }
        return { key: step.key, value: leaders };
    },

    NOTABLE_VISITORS: async (step, { isAutoRolling }) => {
        console.log(chalk.cyan('\n    -> Determining Notable Visitors...'));

        const count = isAutoRolling
            ? rollOnTable(step.countTable, 4).value
            : await promptList('Select the number of notable visitors:', step.countTable.map(item => ({ name: `[${item.dice}] ${item.name}`, value: item.value })));
        console.log(`      ${chalk.magenta('Number of Visitors:')} ${chalk.white(count)}`);
        if (count === 0) return { key: step.key, value: [] };

        const visitors = [];
        for (let i = 1; i <= count; i++) {
            console.log(chalk.cyan(`      -> Generating Visitor #${i}...`));
            let role;
            let reason;
            if (isAutoRolling) {
                role = rollOnTable(step.roleTable, 20);
                reason = rollOnTable(step.reasonTable, 20);
            } else {
                role = await promptList(`Select role for Visitor #${i}:`, step.roleTable.map(item => ({ name: `[${item.dice}] ${item.name}`, value: item })), { pageSize: 10 });
                reason = await promptList(`Select reason for Visitor #${i}:`, step.reasonTable.map(item => ({ name: `[${item.dice}] ${item.name}`, value: item })), { pageSize: 10 });
            }
            console.log(`        ${chalk.magenta('Role:')} ${chalk.white(role.name)}`);
            console.log(`        ${chalk.magenta('Reason:')} ${chalk.white(reason.name)}`);
            visitors.push({ id: i, role, reason });
        }
        return { key: step.key, value: visitors };
    },

    NOBILITY_RELATION_PEOPLE: async (step, { isAutoRolling, modifiers }) => {
        console.log(chalk.cyan('\n    -> Determining relationship with the people...'));

        const relationship = isAutoRolling
            ? rollOnTable(capitalNobilityPeopleRelationTable, 20)
            : await promptList('Select the relationship with the people:', capitalNobilityPeopleRelationTable.map(item => ({
                name: `[${item.min}-${item.max}] ${item.name}: ${item.description}`,
                value: item,
            })));
        console.log(`      ${chalk.magenta('Relationship:')} ${chalk.white(relationship.name)}`);

        const root = isAutoRolling
            ? rollOnTable(capitalNobilityRootTable, 10)
            : await promptList('Select the root cause of this relationship:', capitalNobilityRootTable.map(item => ({
                name: `[${item.min}-${item.max}] ${item.name}`,
                value: item,
            })));

        const rootDescription = relationship.isPositive ? root.positive : root.negative;
        const rootContext = relationship.isPositive ? 'Positive' : 'Negative';
        if (root.modifiers) {
            const mods = relationship.isPositive ? root.modifiers.positive : root.modifiers.negative;
            if (mods) {
                for (const [key, value] of Object.entries(mods)) {
                    modifiers[key] = (modifiers[key] || 0) + value;
                    console.log(chalk.gray(`      (Applied modifier: ${key} ${value >= 0 ? '+' : ''}${value})`));
                }
            }
        }
        console.log(`      ${chalk.magenta('Root Cause:')} ${chalk.white(root.name)} (${chalk.gray(rootContext)})`);
        console.log(`      ${chalk.gray(rootDescription)}`);

        return { key: step.key, value: { relationship, root, rootDescription } };
    },

    NOBILITY_COUNTS: async (step, { isAutoRolling }) => {
        console.log(chalk.bold.cyan('\n    -> Determining Nobility Counts & Details...'));

        const primaryCount = isAutoRolling
            ? rollOnTable(step.table, 20).value
            : await promptList('Select the number of Primary Nobles:', step.table.map(item => ({ name: `[${item.min}-${item.max}] ${item.name}`, value: item.value })));
        console.log(`      ${chalk.magenta('Primary Nobles Count:')} ${chalk.white(primaryCount)}`);

        const primaryNobles = [];
        if (primaryCount > 0) {
            console.log(chalk.cyan(`      -> Generating details for ${primaryCount} Primary Nobles...`));
            for (let i = 1; i <= primaryCount; i++) {
                primaryNobles.push(generateNobleDetails(i));
                const noble = primaryNobles[primaryNobles.length - 1];
                console.log(chalk.gray(`        Noble #${i}: ${noble.lifestyle.name}, ${noble.residence.name}, ${noble.intent.name}`));
            }
        }

        let lesserCount = 0;
        const lesserNobles = [];
        const generateLesser = isAutoRolling ? true : await promptConfirm('Do you want to generate Lesser Nobles as well?');
        if (generateLesser) {
            lesserCount = isAutoRolling
                ? rollOnTable(step.table, 20).value
                : await promptList('Select the number of Lesser Nobles:', step.table.map(item => ({ name: `[${item.min}-${item.max}] ${item.name}`, value: item.value })));
            console.log(`      ${chalk.magenta('Lesser Nobles Count:')} ${chalk.white(lesserCount)}`);

            if (lesserCount > 0) {
                console.log(chalk.cyan(`      -> Generating details for ${lesserCount} Lesser Nobles...`));
                for (let i = 1; i <= lesserCount; i++) {
                    lesserNobles.push(generateNobleDetails(i));
                    const noble = lesserNobles[lesserNobles.length - 1];
                    console.log(chalk.gray(`        Noble #${i}: ${noble.lifestyle.name}, ${noble.residence.name}, ${noble.intent.name}`));
                }
            }
        } else {
            console.log(chalk.gray('      (Skipping Lesser Nobles generation)'));
        }

        return { key: step.key, value: { primaryCount, lesserCount, primaryNobles, lesserNobles } };
    },
};

/** Rolls lifestyle/residence/intent for a single noble (always auto-rolled, per the original design). */
function generateNobleDetails(id) {
    const lifestyle = rollOnTable(capitalLifestyleTable);
    const resMod = lifestyle.modifiers?.residence || 0;
    const maxDie = getTableDieSize(capitalResidenceTable);
    const baseRoll = rollDice(1, maxDie);
    const finalScore = applyModifierAndClamp(baseRoll, resMod, 1, maxDie);
    const residence = capitalResidenceTable.find(item => item.dice === finalScore);
    const intent = rollOnTable(capitalIntentTable);
    return { id, lifestyle, residence, intent };
}

/** Rolls or prompts for one district's condition, housing, entry, crime and locations. */
async function populateDistrict(district, { choices, modifiers, isAutoRolling, step, generalConditionIndex, generalCrimeIndex }) {
    console.log(chalk.bold.cyan(`\n--- Populating the ${district.type.name} District ---`));

    const baseCondMod = modifiers.districtCondition || 0;
    const districtCondMod = district.type.modifiers?.districtCondition || 0;
    const totalCondMod = baseCondMod + districtCondMod;
    let conditionResult;
    if (district.type.rules?.condition?.diceOverride && isAutoRolling) {
        console.log(chalk.yellow(`      -> Applying '${district.type.name}' special rule to condition roll...`));
        const specialRoll = rollDice(1, district.type.rules.condition.diceOverride);
        conditionResult = districtConditionTable.find(item => specialRoll >= item.min && specialRoll <= item.max);
        console.log(chalk.gray(`      (Rolled a ${specialRoll} on a d${district.type.rules.condition.diceOverride})`));
    } else if (isAutoRolling) {
        const finalScore = applyModifierAndClamp(rollDice(1, 20), totalCondMod, 1, 20);
        conditionResult = districtConditionTable.find(item => finalScore >= item.min && finalScore <= item.max);
    } else {
        conditionResult = await promptList(
            `Select condition for the ${district.type.name} district (Mod: ${totalCondMod >= 0 ? '+' : ''}${totalCondMod}):`,
            districtConditionTable.map(item => ({ name: `[${item.min}-${item.max}] ${chalk.bold(item.name)}`, value: item })),
        );
    }
    const finalCondIndex = applyModifierAndClamp(generalConditionIndex, conditionResult.step, 0, DISTRICT_CONDITION_ORDER.length - 1);
    district.condition = { name: DISTRICT_CONDITION_ORDER[finalCondIndex], description: `(${conditionResult.name} relative to city)` };
    console.log(`      ${chalk.magenta('Condition:')} ${chalk.white(district.condition.name)} ${chalk.gray(district.condition.description)}`);

    const isResidentialDistrict = district.type.name === 'Slums' || district.type.name === 'Upper Class';
    let housingResult;
    if (isAutoRolling) {
        do {
            housingResult = rollOnTable(housingTable, 12);
        } while (isResidentialDistrict && housingResult.name === 'None');
    } else {
        housingResult = await promptList(`Select housing level for the ${district.type.name} district:`, housingTable.map(item => ({
            name: `[${item.min}-${item.max}] ${chalk.bold(item.name)}`,
            value: item,
            disabled: (isResidentialDistrict && item.name === 'None') ? 'This district must have housing' : false,
        })));
    }
    district.housing = housingResult;
    console.log(`      ${chalk.magenta('Housing:')} ${chalk.white(district.housing.name)}`);

    district.entry = isAutoRolling
        ? rollOnTable(districtEntryTable, 12)
        : await promptList(`Select entry for the ${district.type.name} district:`, districtEntryTable.map(item => ({
            name: `[${item.min}-${item.max}] ${chalk.bold(item.name)}`,
            value: item,
        })));
    console.log(`      ${chalk.magenta('Entry:')} ${chalk.white(district.entry.name)}`);

    const condCrimeMod = districtConditionCrimeModifiers[district.condition.name] || 0;
    const entryCrimeMod = district.entry.modifiers?.districtCrime || 0;
    const totalCrimeMod = condCrimeMod + entryCrimeMod;
    const crimeResult = isAutoRolling
        ? districtCrimeTable.find(item => {
            const finalScore = applyModifierAndClamp(rollDice(1, 20), totalCrimeMod, 1, 20);
            return finalScore >= item.min && finalScore <= item.max;
        })
        : await promptList(
            `Select crime level for the ${district.type.name} district (Mod: ${totalCrimeMod >= 0 ? '+' : ''}${totalCrimeMod}):`,
            districtCrimeTable.map(item => ({ name: `[${item.min}-${item.max}] ${chalk.bold(item.name)}`, value: item })),
        );
    const finalCrimeIndex = applyModifierAndClamp(generalCrimeIndex, crimeResult.step, 0, DISTRICT_CRIME_ORDER.length - 1);
    district.crime = { name: DISTRICT_CRIME_ORDER[finalCrimeIndex], description: `(${crimeResult.name} relative to city)` };
    district.urbanEncounterModifier = crimeDegreesData[district.crime.name]?.urbanEncounter || 0;
    console.log(`      ${chalk.magenta('Crime:')} ${chalk.white(district.crime.name)} ${chalk.gray(district.crime.description)}`);

    const notableTable = step.tables?.notable || districtNotableLocationsTable;
    const notabilityReasonTable = step.tables?.notability || null;
    district.notableLocationsCount = isAutoRolling
        ? rollOnTable(notableTable, 10)
        : await promptList(`Select number of notable locations for the ${district.type.name} district:`, notableTable.map(item => ({
            name: `[${item.min}-${item.max}] ${chalk.bold(item.name)}`,
            value: item,
        })));
    console.log(`      ${chalk.magenta('Notable Locations:')} ${chalk.white(district.notableLocationsCount.name)}`);

    district.locations.included = [];
    district.locations.notable = [];
    district.locations.additional = [];

    const includedData = districtData[district.type.name]?.includedLocations;
    if (Array.isArray(includedData)) {
        for (const loc of includedData) {
            let locName;
            if (typeof loc === 'string') locName = loc;
            else if (loc.subTable) locName = rollOnTable(loc.subTable).name;
            if (locName) district.locations.included.push(allCityLocations[locName] || { name: locName, category: 'unknown' });
        }
    }

    const additionalRolls = additionalLocationRollsCount[choices.size.name] || 0;
    const notableCount = district.notableLocationsCount.value;
    const totalNewLocations = additionalRolls + notableCount;
    if (totalNewLocations === 0) {
        console.log(chalk.gray('    -> No notable or additional locations to generate for this district.'));
        return;
    }

    for (let i = 0; i < totalNewLocations; i++) {
        const isNotable = i < notableCount;
        await generateDistrictLocation(district, { isAutoRolling, isNotable, index: isNotable ? i + 1 : i - notableCount + 1, notabilityReasonTable });
    }
}

/** Generates a single notable/additional location for a district, handling quality rerolls. */
async function generateDistrictLocation(district, { isAutoRolling, isNotable, index, notabilityReasonTable }) {
    const typeLabel = isNotable ? 'Notable' : 'Additional';
    const colorLabel = isNotable ? chalk.yellow : chalk.magenta;
    console.log(chalk.cyan(`    -> Generating ${colorLabel(typeLabel)} Location #${index}...`));

    let qualityMod = 0;
    let reroll;
    do {
        reroll = false;
        const locationTable = districtData[district.type.name]?.additionalLocationsTable;
        if (!locationTable) return;

        const rollResult = isAutoRolling
            ? rollOnTable(locationTable)
            : await promptList('Select location:', locationTable.map(item => ({ name: `[${item.min}-${item.max}] ${chalk.bold(item.name)}`, value: item })));

        if (rollResult.quality) {
            qualityMod += rollResult.quality;
            reroll = true;
            console.log(chalk.yellow(`      -> Quality modifier changed by ${rollResult.quality > 0 ? '+' : ''}${rollResult.quality}. Rerolling location...`));
            continue;
        }

        let finalLocationName = rollResult.name;
        if (rollResult.subTable) finalLocationName = rollOnTable(rollResult.subTable).name;
        const locationData = allCityLocations[finalLocationName] || { name: finalLocationName, category: 'unknown' };

        let notableReason = null;
        let qualityOverride = null;
        if (isNotable && notabilityReasonTable) {
            console.log(chalk.gray(`      -> Determining why ${finalLocationName} is notable...`));
            notableReason = isAutoRolling
                ? rollOnTable(notabilityReasonTable, 100)
                : await promptList(`Why is ${finalLocationName} notable?`, notabilityReasonTable.map(r => ({
                    name: `[${String(r.min).padStart(2, '0')}-${String(r.max).padStart(3, '0')}] ${r.name}`,
                    value: r,
                })), { pageSize: 10 });
            if (notableReason.qualityOverride) {
                qualityOverride = notableReason.qualityOverride;
                console.log(chalk.yellow(`        (Quality set to '${qualityOverride.name}' due to ${notableReason.name})`));
            }
        }

        const locationResult = { ...locationData, isNotable, qualityMod, notableReason, qualityOverride };
        const targetArray = isNotable ? district.locations.notable : district.locations.additional;
        targetArray.push(locationResult);
        console.log(`      ${chalk.magenta('Location:')} ${chalk.white(locationResult.name)} ${qualityMod !== 0 ? chalk.gray(`(Quality ${qualityMod > 0 ? '+' : ''}${qualityMod})`) : ''}`);
        if (notableReason) console.log(`        ${chalk.yellow('↳ Notable because:')} ${chalk.white(notableReason.name)}`);
    } while (reroll);
}
