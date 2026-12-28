import {
  DomainValidationError,
  parseIsoDate,
  parseIsoDateTime,
  type Ability,
  type Adventure,
  type Campaign,
  type GuideBlock,
  type InventoryItem,
  type Location,
  type Prompt,
  type QuestMilestone,
  type Villain,
} from '@peterjokumsen/family-quest/domain';
import {
  decodeAbilityRowV2,
  decodeAdventureRowV2,
  decodeCampaignRowV2,
  decodeGuideBlockRowV2,
  decodeInventoryRowV2,
  decodeLocationRowV2,
  decodePromptRowV2,
  decodeQuestMilestoneRowV2,
  decodeVillainRowV2,
  encodeAbilityRowV2,
  encodeAdventureRowV2,
  encodeCampaignRowV2,
  encodeGuideBlockRowV2,
  encodeInventoryRowV2,
  encodeLocationRowV2,
  encodePromptRowV2,
  encodeQuestMilestoneRowV2,
  encodeVillainRowV2,
  parseV2Id,
} from './rows';
import {
  FAMILY_QUEST_V2_SHEET_HEADERS,
  type FamilyQuestV2SheetName,
} from './schema';

const T0 = parseIsoDateTime('2026-01-10T00:00:00.000Z');
const D0 = parseIsoDate('2026-02-01');

function expectRow(
  sheet: FamilyQuestV2SheetName,
  row: readonly string[],
): void {
  expect(row).toHaveLength(FAMILY_QUEST_V2_SHEET_HEADERS[sheet].length);
}

function expectRejects(
  decode: (row: readonly string[]) => unknown,
  row: readonly string[],
  replacements: readonly (readonly [number, string])[],
): void {
  for (const [index, value] of replacements) {
    const bad = [...row];
    bad[index] = value;
    expect(() => decode(bad)).toThrow(DomainValidationError);
  }
  expect(() => decode([...row, 'extra'])).toThrow(DomainValidationError);
}

describe('Family Quest v2 content row mappers', () => {
  it('round-trips every field across all content tabs', () => {
    const ability: Ability = {
      id: parseV2Id('ability-beacon', 'ability', 'id'),
      characterId: parseV2Id('character-luna', 'character', 'characterId'),
      name: 'Beacon',
      description: 'Lights the way',
      isUltimate: true,
      isSignature: false,
      sortOrder: 0,
      revision: 1,
    };
    const abilityRow = encodeAbilityRowV2(ability);
    expectRow('Abilities', abilityRow);
    expect(decodeAbilityRowV2(abilityRow)).toEqual(ability);

    const milestone: QuestMilestone = {
      id: parseV2Id('milestone-shelves', 'milestone', 'id'),
      questId: parseV2Id('quest-library-map', 'quest', 'questId'),
      title: 'Sort shelves',
      description: 'Sort every shelf',
      dueDate: D0,
      isCompleted: false,
      sortOrder: 2,
      sourceBlockId: 'block-milestone',
    };
    const milestoneRow = encodeQuestMilestoneRowV2(milestone);
    expectRow('QuestMilestones', milestoneRow);
    expect(decodeQuestMilestoneRowV2(milestoneRow)).toEqual(milestone);

    const adventure: Adventure = {
      id: parseV2Id('adventure-library', 'adventure', 'id'),
      episode: 4,
      title: 'Library lantern',
      questId: parseV2Id('quest-library-map', 'quest', 'questId'),
      locationId: parseV2Id('location-library', 'location', 'locationId'),
      occurredDate: D0,
      description: 'Synthetic adventure',
      newCanon: 'Lanterns are friendly',
      xp: 25,
      status: 'published',
      revision: 3,
      updatedAt: T0,
      sourceBlockId: 'block-adventure',
    };
    const adventureRow = encodeAdventureRowV2(adventure);
    expectRow('Adventures', adventureRow);
    expect(decodeAdventureRowV2(adventureRow)).toEqual(adventure);

    const item: InventoryItem = {
      id: parseV2Id('item-lantern', 'item', 'id'),
      name: 'Lantern',
      rarity: 'common',
      effect: 'Glows',
      characterId: parseV2Id('character-luna', 'character', 'characterId'),
      revision: 2,
      sourceBlockId: 'block-item',
    };
    const itemRow = encodeInventoryRowV2(item);
    expectRow('Inventory', itemRow);
    expect(decodeInventoryRowV2(itemRow)).toEqual(item);

    const location: Location = {
      id: parseV2Id('location-library', 'location', 'id'),
      name: 'Library',
      description: 'Quiet room',
      status: 'visited',
      questId: parseV2Id('quest-library-map', 'quest', 'questId'),
      revision: 5,
      sourceBlockId: 'block-location',
    };
    const locationRow = encodeLocationRowV2(location);
    expectRow('Locations', locationRow);
    expect(decodeLocationRowV2(locationRow)).toEqual(location);

    const villain: Villain = {
      id: parseV2Id('villain-fog', 'villain', 'id'),
      name: 'The Fog',
      description: 'Loses keys',
      revision: 1,
      sourceBlockId: 'block-villain',
    };
    const villainRow = encodeVillainRowV2(villain);
    expectRow('Villains', villainRow);
    expect(decodeVillainRowV2(villainRow)).toEqual(villain);

    const prompt: Prompt = {
      id: parseV2Id('prompt-portrait', 'prompt', 'id'),
      name: 'Portrait',
      style: 'cartoon',
      prompt: 'Draw a friendly lamp',
      sourceBlockId: 'block-prompt',
    };
    const promptRow = encodePromptRowV2(prompt);
    expectRow('Prompts', promptRow);
    expect(decodePromptRowV2(promptRow)).toEqual(prompt);

    const campaign: Campaign = {
      id: parseV2Id('campaign-ember', 'campaign', 'id'),
      title: 'Ember Hollow',
      content: 'Chapter one',
      revision: 2,
      sourceBlockId: 'block-campaign',
    };
    const campaignRow = encodeCampaignRowV2(campaign);
    expectRow('Campaign', campaignRow);
    expect(decodeCampaignRowV2(campaignRow)).toEqual(campaign);

    const block: GuideBlock = {
      blockId: 'guide-block-1',
      sortOrder: 0,
      markdown: '# Guide',
      sourcePage: 'page-1',
      sourceSequence: 1,
    };
    const blockRow = encodeGuideBlockRowV2(block);
    expectRow('GuideBlocks', blockRow);
    expect(decodeGuideBlockRowV2(blockRow)).toEqual(block);
  });

  it('omits undefined optional fields instead of fabricating values', () => {
    const milestone: QuestMilestone = {
      id: parseV2Id('milestone-minimal', 'milestone', 'id'),
      questId: parseV2Id('quest-minimal', 'quest', 'questId'),
      title: 'Minimal',
      isCompleted: true,
      sortOrder: 0,
    };
    const milestoneDecoded = decodeQuestMilestoneRowV2(
      encodeQuestMilestoneRowV2(milestone),
    );
    expect(milestoneDecoded).toEqual(milestone);
    expect(milestoneDecoded).not.toHaveProperty('description');
    expect(milestoneDecoded).not.toHaveProperty('dueDate');
    expect(milestoneDecoded).not.toHaveProperty('sourceBlockId');

    const adventure: Adventure = {
      id: parseV2Id('adventure-minimal', 'adventure', 'id'),
      title: 'Minimal',
      status: 'draft',
      revision: 1,
    };
    const adventureDecoded = decodeAdventureRowV2(
      encodeAdventureRowV2(adventure),
    );
    expect(adventureDecoded).toEqual(adventure);
    expect(adventureDecoded).not.toHaveProperty('episode');

    const item: InventoryItem = {
      id: parseV2Id('item-minimal', 'item', 'id'),
      name: 'Minimal',
      revision: 1,
    };
    expect(decodeInventoryRowV2(encodeInventoryRowV2(item))).toEqual(item);

    const location: Location = {
      id: parseV2Id('location-minimal', 'location', 'id'),
      name: 'Minimal',
      revision: 1,
    };
    expect(decodeLocationRowV2(encodeLocationRowV2(location))).toEqual(
      location,
    );

    const villain: Villain = {
      id: parseV2Id('villain-minimal', 'villain', 'id'),
      name: 'Minimal',
      revision: 1,
    };
    expect(decodeVillainRowV2(encodeVillainRowV2(villain))).toEqual(villain);

    const prompt: Prompt = {
      id: parseV2Id('prompt-minimal', 'prompt', 'id'),
      name: 'Minimal',
      style: 'rpg',
      prompt: 'Minimal prompt',
    };
    expect(decodePromptRowV2(encodePromptRowV2(prompt))).toEqual(prompt);

    const campaign: Campaign = {
      id: parseV2Id('campaign-minimal', 'campaign', 'id'),
      title: 'Minimal',
      content: 'Minimal content',
      revision: 1,
    };
    expect(decodeCampaignRowV2(encodeCampaignRowV2(campaign))).toEqual(
      campaign,
    );
  });

  it('rejects malformed identifiers, booleans, integers, dates and required fields', () => {
    const abilityRow = encodeAbilityRowV2({
      id: parseV2Id('ability-beacon', 'ability', 'id'),
      characterId: parseV2Id('character-luna', 'character', 'characterId'),
      name: 'Beacon',
      description: 'Lights the way',
      isUltimate: false,
      isSignature: true,
      sortOrder: 0,
      revision: 1,
    });
    expectRejects(decodeAbilityRowV2, abilityRow, [
      [0, 'character-luna'],
      [1, 'bad-character'],
      [2, ''],
      [3, ''],
      [4, 'TRUE'],
      [5, '1'],
      [6, '-1'],
      [6, '01'],
      [7, '0'],
    ]);
    expect(() =>
      encodeAbilityRowV2({
        ...decodeAbilityRowV2(abilityRow),
        isUltimate: 'true' as unknown as boolean,
      }),
    ).toThrow(DomainValidationError);
    expect(() =>
      encodeAbilityRowV2({
        ...decodeAbilityRowV2(abilityRow),
        sortOrder: -1,
      }),
    ).toThrow(DomainValidationError);

    const milestoneRow = encodeQuestMilestoneRowV2({
      id: parseV2Id('milestone-shelves', 'milestone', 'id'),
      questId: parseV2Id('quest-library-map', 'quest', 'questId'),
      title: 'Sort shelves',
      dueDate: D0,
      isCompleted: false,
      sortOrder: 0,
    });
    expectRejects(decodeQuestMilestoneRowV2, milestoneRow, [
      [0, 'quest-library-map'],
      [1, 'location-library'],
      [2, ''],
      [4, '2026-02-30'],
      [5, 'False'],
      [6, '1.5'],
      [6, '-1'],
    ]);

    const adventureRow = encodeAdventureRowV2({
      id: parseV2Id('adventure-library', 'adventure', 'id'),
      episode: 1,
      title: 'Library lantern',
      questId: parseV2Id('quest-library-map', 'quest', 'questId'),
      locationId: parseV2Id('location-library', 'location', 'locationId'),
      occurredDate: D0,
      xp: 10,
      status: 'published',
      revision: 1,
      updatedAt: T0,
    });
    expectRejects(decodeAdventureRowV2, adventureRow, [
      [0, 'bad-adventure'],
      [1, '-1'],
      [2, ''],
      [3, 'character-luna'],
      [4, 'quest-library-map'],
      [5, '2026-13-01'],
      [8, '-5'],
      [9, ''],
      [10, '0'],
      [11, '2026-01-10'],
    ]);

    const itemRow = encodeInventoryRowV2({
      id: parseV2Id('item-lantern', 'item', 'id'),
      name: 'Lantern',
      characterId: parseV2Id('character-luna', 'character', 'characterId'),
      revision: 1,
    });
    expectRejects(decodeInventoryRowV2, itemRow, [
      [0, 'ability-beacon'],
      [1, ''],
      [4, 'quest-library-map'],
      [5, '0'],
    ]);

    const locationRow = encodeLocationRowV2({
      id: parseV2Id('location-library', 'location', 'id'),
      name: 'Library',
      questId: parseV2Id('quest-library-map', 'quest', 'questId'),
      revision: 1,
    });
    expectRejects(decodeLocationRowV2, locationRow, [
      [0, 'milestone-shelves'],
      [1, ''],
      [4, 'character-luna'],
      [5, '0'],
    ]);

    const villainRow = encodeVillainRowV2({
      id: parseV2Id('villain-fog', 'villain', 'id'),
      name: 'The Fog',
      revision: 1,
    });
    expectRejects(decodeVillainRowV2, villainRow, [
      [0, 'location-library'],
      [1, ''],
      [3, '0'],
    ]);

    const promptRow = encodePromptRowV2({
      id: parseV2Id('prompt-portrait', 'prompt', 'id'),
      name: 'Portrait',
      style: 'cartoon',
      prompt: 'Draw a friendly lamp',
    });
    expectRejects(decodePromptRowV2, promptRow, [
      [0, 'villain-fog'],
      [1, ''],
      [2, 'photo'],
      [3, ''],
    ]);

    const campaignRow = encodeCampaignRowV2({
      id: parseV2Id('campaign-ember', 'campaign', 'id'),
      title: 'Ember Hollow',
      content: 'Chapter one',
      revision: 1,
    });
    expectRejects(decodeCampaignRowV2, campaignRow, [
      [0, 'prompt-portrait'],
      [1, ''],
      [2, ''],
      [3, '0'],
    ]);

    const blockRow = encodeGuideBlockRowV2({
      blockId: 'guide-block-1',
      sortOrder: 0,
      markdown: '# Guide',
      sourcePage: 'page-1',
      sourceSequence: 1,
    });
    expectRejects(decodeGuideBlockRowV2, blockRow, [
      [0, ''],
      [1, '-1'],
      [1, '01'],
      [2, ''],
      [3, ''],
      [4, '-1'],
    ]);
  });
});
