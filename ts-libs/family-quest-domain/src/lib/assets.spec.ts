import {
  normalizeAssetStyle,
  resolveAssetPresentationStyle,
  selectFamilyQuestAsset,
} from './assets';
import { parseAssetId } from './ids';
import type { AssetMetadata } from './models';

function asset(overrides: Partial<AssetMetadata>): AssetMetadata {
  return {
    id: parseAssetId('map-default'),
    purpose: 'map',
    style: 'rpg',
    theme: 'any',
    driveFileId: 'synthetic-drive-file',
    version: 1,
    sortOrder: 0,
    enabled: true,
    ...overrides,
  };
}

describe('asset presentation compatibility', () => {
  it('normalizes pixel-art as a pixel alias and resolves any to a fallback', () => {
    expect(normalizeAssetStyle('pixel-art')).toBe('pixel');
    expect(normalizeAssetStyle('pixel')).toBe('pixel');
    expect(normalizeAssetStyle('any')).toBe('any');
    expect(resolveAssetPresentationStyle('pixel-art', 'rpg')).toBe('pixel');
    expect(resolveAssetPresentationStyle('any', 'cartoon')).toBe('cartoon');
  });

  it('selects enabled assets deterministically with exact, alias and any style fallback', () => {
    const exact = asset({
      id: parseAssetId('asset-map-exact'),
      purpose: 'map',
      style: 'rpg',
      theme: 'light',
      sortOrder: 1,
    });
    const alias = asset({
      id: parseAssetId('asset-map-alias'),
      purpose: 'map',
      style: 'pixel-art',
      theme: 'any',
      sortOrder: 0,
    });
    const fallback = asset({
      id: parseAssetId('asset-map-any'),
      purpose: 'map',
      style: 'any',
      theme: 'any',
      sortOrder: 0,
    });
    const disabled = asset({
      id: parseAssetId('asset-map-disabled'),
      purpose: 'map',
      style: 'rpg',
      enabled: false,
    });
    const missingFile = asset({
      id: parseAssetId('asset-map-no-file'),
      purpose: 'map',
      style: 'rpg',
      driveFileId: '',
    });
    const otherPurpose = asset({
      id: parseAssetId('asset-crest'),
      purpose: 'crest',
      style: 'rpg',
    });

    const assets = [
      fallback,
      disabled,
      alias,
      missingFile,
      otherPurpose,
      exact,
    ];
    expect(
      selectFamilyQuestAsset(assets, { purpose: 'map', style: 'rpg' })?.id,
    ).toBe('asset-map-exact');
    expect(
      selectFamilyQuestAsset(assets, { purpose: 'map', style: 'pixel' })?.id,
    ).toBe('asset-map-alias');
    expect(
      selectFamilyQuestAsset(assets, { purpose: 'map', style: 'cartoon' })?.id,
    ).toBe('asset-map-any');
    expect(selectFamilyQuestAsset(assets, { purpose: 'card' })).toBeNull();
    expect(
      selectFamilyQuestAsset([missingFile, disabled], { purpose: 'map' }),
    ).toBeNull();
  });
});
