import type { FamilyQuestRepository } from '@peterjokumsen/family-quest/domain';
import type { FamilyQuestRuntimeVerifier } from './runtime-verification';
import {
  SheetsFamilyQuestRepositoryV2,
  type SheetsFamilyQuestRepositoryV2Options,
} from './sheets-repository-v2';
import { createVerifiedFamilyQuestRepository } from './verified-repository';

export function createVerifiedFamilyQuestRepositoryV2(
  repositoryOptions: SheetsFamilyQuestRepositoryV2Options,
  verifier: FamilyQuestRuntimeVerifier,
): FamilyQuestRepository {
  const repository = new SheetsFamilyQuestRepositoryV2(repositoryOptions);
  return createVerifiedFamilyQuestRepository(repository, verifier);
}
