import { TestBed } from '@angular/core/testing';
import {
  FAMILY_QUEST_DATA_MODE,
  FAMILY_QUEST_REPOSITORY,
  HttpQuestRepository,
  SyntheticQuestRepository,
} from '@peterjokumsen/family-quest/data-access';
import { environment } from '../environments/environment';
import { environment as stagingLocalEnvironment } from '../environments/environment.staging-local';
import { createFamilyQuestDataSourceProvider } from './data-source.provider';

describe('Family Quest data source selection', () => {
  it('defaults to credential-free synthetic data and reserves HTTP for staging-local', () => {
    expect(environment.repositoryMode).toBe('synthetic');
    expect(stagingLocalEnvironment.repositoryMode).toBe('http');
  });

  it('uses the synthetic repository by default for credential-free development', () => {
    TestBed.configureTestingModule({
      providers: [createFamilyQuestDataSourceProvider('synthetic')],
    });
    expect(TestBed.inject(FAMILY_QUEST_DATA_MODE)).toBe('synthetic');
    expect(TestBed.inject(FAMILY_QUEST_REPOSITORY)).toBeInstanceOf(
      SyntheticQuestRepository,
    );
  });

  it('uses the same-origin HTTP repository only for explicit staging local mode without synthetic fallback', () => {
    TestBed.configureTestingModule({
      providers: [createFamilyQuestDataSourceProvider('http')],
    });
    expect(TestBed.inject(FAMILY_QUEST_DATA_MODE)).toBe('http');
    expect(TestBed.inject(FAMILY_QUEST_REPOSITORY)).toBeInstanceOf(
      HttpQuestRepository,
    );
  });
});
