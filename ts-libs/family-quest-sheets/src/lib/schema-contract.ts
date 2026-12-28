import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

export const FAMILY_QUEST_CANONICAL_SCHEMA_DIGEST =
  '85d33707b60a60e8fd12d6be5f32458130141ecee0f6e2bb63a3ab81b0fcf351';

export interface FamilyQuestSchemaColumnContract {
  readonly name: string;
  readonly type:
    | 'string'
    | 'integer'
    | 'boolean'
    | 'date'
    | 'datetime'
    | 'json';
  readonly requiredOnNewRow: boolean;
  readonly pattern?: string;
  readonly maxLength?: number;
  readonly enum?: readonly string[];
  readonly minimum?: number;
  readonly jsonType?: string;
  readonly references?: string;
  readonly referenceMode?: string;
  readonly format?: string;
  readonly blankMeansNull?: boolean;
  readonly addedInVersion?: number;
  readonly legacy?: boolean;
}

export interface FamilyQuestSchemaSheetContract {
  readonly primaryKey: string;
  readonly requiredTab: boolean;
  readonly existingHeaderCount?: number;
  readonly ownership?: string;
  readonly columns: readonly FamilyQuestSchemaColumnContract[];
  readonly invariants?: readonly string[];
}

export interface FamilyQuestSchemaContract {
  readonly contractFormatVersion: number;
  readonly schemaVersion: number;
  readonly contractName: string;
  readonly status: string;
  readonly authority: Readonly<Record<string, string>>;
  readonly baseline: {
    readonly schemaVersion: null;
    readonly layoutName: string;
    readonly sheets: Readonly<Record<string, readonly string[]>>;
  };
  readonly repositoryV1: {
    readonly schemaVersion: 1;
    readonly layoutName: string;
    readonly sheets: Readonly<Record<string, readonly string[]>>;
  };
  readonly target: {
    readonly schemaVersion: 2;
    readonly headerRow: number;
    readonly sheets: Readonly<Record<string, FamilyQuestSchemaSheetContract>>;
  };
  readonly structures: Readonly<Record<string, unknown>>;
  readonly validation: Readonly<Record<string, unknown>>;
}

export interface LoadedFamilyQuestSchemaContract {
  readonly raw: string;
  readonly digest: string;
  readonly contract: FamilyQuestSchemaContract;
}

export function sha256Hex(value: string | Uint8Array): string {
  return createHash('sha256').update(value).digest('hex');
}

let cachedContract: LoadedFamilyQuestSchemaContract | undefined;

/**
 * Loads the bundled canonical schema.json bytes and verifies their reviewed
 * SHA-256 digest before returning parsed contract metadata. This never reads
 * Drive or spreadsheet data as code.
 */
export function loadCanonicalFamilyQuestSchemaContract(): LoadedFamilyQuestSchemaContract {
  if (cachedContract !== undefined) {
    return cachedContract;
  }
  const raw = readFileSync(
    resolve(__dirname, '..', '..', 'schema.json'),
    'utf8',
  );
  const digest = sha256Hex(raw);
  if (digest !== FAMILY_QUEST_CANONICAL_SCHEMA_DIGEST) {
    throw new Error('Bundled canonical schema contract digest mismatch.');
  }
  const contract = JSON.parse(raw) as FamilyQuestSchemaContract;
  cachedContract = { raw, digest, contract };
  return cachedContract;
}
