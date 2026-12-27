import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

describe('Family Quest canonical schema contract', () => {
  it('parses and matches the reviewed contract digest', () => {
    const path = resolve(__dirname, '..', '..', 'schema.json');
    const raw = readFileSync(path, 'utf8');
    const parsed = JSON.parse(raw) as {
      contractFormatVersion: number;
      schemaVersion: number;
      contractName: string;
    };
    expect(parsed.contractFormatVersion).toBe(1);
    expect(parsed.schemaVersion).toBe(2);
    expect(parsed.contractName).toBe('family-quest');
    const digest = createHash('sha256').update(raw).digest('hex');
    expect(digest).toBe(
      '85d33707b60a60e8fd12d6be5f32458130141ecee0f6e2bb63a3ab81b0fcf351',
    );
  });
});
