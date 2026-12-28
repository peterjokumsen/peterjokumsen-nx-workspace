import {
  type AssetMetadata,
  type AssetPresentationStyle,
  type AssetPurpose,
  type AssetStyle,
  type AssetTheme,
} from './models';

export function normalizeAssetStyle(
  style: AssetStyle,
): AssetPresentationStyle | 'any' {
  if (style === 'pixel-art') {
    return 'pixel';
  }
  return style;
}

export interface AssetSelectionCriteria {
  readonly purpose: AssetPurpose;
  readonly entityType?: string;
  readonly entityId?: string;
  readonly screen?: string;
  readonly style?: AssetStyle;
  readonly theme?: AssetTheme;
}

function styleRank(
  assetStyle: AssetStyle,
  desired: AssetStyle | undefined,
): number | null {
  if (desired === undefined) {
    return assetStyle === 'any' ? 1 : 0;
  }
  if (assetStyle === desired) {
    return 0;
  }
  const normalizedAsset = normalizeAssetStyle(assetStyle);
  const normalizedDesired = normalizeAssetStyle(desired);
  if (normalizedAsset === normalizedDesired) {
    return 1;
  }
  return assetStyle === 'any' ? 2 : null;
}

function themeRank(
  assetTheme: AssetTheme,
  desired: AssetTheme | undefined,
): number | null {
  if (desired === undefined) {
    return assetTheme === 'any' ? 1 : 0;
  }
  if (assetTheme === desired) {
    return 0;
  }
  return assetTheme === 'any' ? 1 : null;
}

/**
 * Deterministic metadata selection for a private asset. Only enabled rows with
 * a Drive file can be selected; callers still resolve bytes only through the
 * verified private transport. `pixel-art` matches `pixel` and style `any` is a
 * fallback after exact/alias matches.
 */
export function selectFamilyQuestAsset(
  assets: readonly AssetMetadata[],
  criteria: AssetSelectionCriteria,
): AssetMetadata | null {
  const candidates = assets
    .filter(
      (asset) =>
        asset.enabled &&
        asset.purpose === criteria.purpose &&
        typeof asset.driveFileId === 'string' &&
        asset.driveFileId.trim() !== '' &&
        (criteria.entityType === undefined ||
          asset.entityType === criteria.entityType) &&
        (criteria.entityId === undefined ||
          asset.entityId === criteria.entityId) &&
        (criteria.screen === undefined || asset.screen === criteria.screen),
    )
    .map((asset) => ({
      asset,
      style: styleRank(asset.style, criteria.style),
      theme: themeRank(asset.theme, criteria.theme),
    }))
    .filter(
      (entry): entry is typeof entry & { style: number; theme: number } =>
        entry.style !== null && entry.theme !== null,
    )
    .sort(
      (left, right) =>
        left.style - right.style ||
        left.theme - right.theme ||
        left.asset.sortOrder - right.asset.sortOrder ||
        right.asset.version - left.asset.version ||
        left.asset.id.localeCompare(right.asset.id),
    );
  return candidates[0]?.asset ?? null;
}

export function resolveAssetPresentationStyle(
  style: AssetStyle,
  fallback: AssetPresentationStyle,
): AssetPresentationStyle {
  const normalized = normalizeAssetStyle(style);
  return normalized === 'any' ? fallback : normalized;
}
