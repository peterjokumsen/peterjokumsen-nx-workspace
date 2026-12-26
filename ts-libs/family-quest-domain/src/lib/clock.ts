import { DomainValidationError } from './errors';
import type { IsoDateTime } from './models';
import { parseIsoDateTime } from './validation';

export interface Clock {
  now(): IsoDateTime;
}

export const DEFAULT_DETERMINISTIC_CLOCK_START = '2026-01-10T00:00:00.000Z';

export function createDeterministicClock(
  start: string = DEFAULT_DETERMINISTIC_CLOCK_START,
  stepMs = 60_000,
): Clock {
  const startIso = parseIsoDateTime(start, 'clock.start');
  if (!Number.isInteger(stepMs) || stepMs <= 0) {
    throw new DomainValidationError(
      'clock.stepMs must be a positive integer.',
      {
        field: 'clock.stepMs',
      },
    );
  }

  let currentMs = Date.parse(startIso);
  return {
    now(): IsoDateTime {
      const timestamp = new Date(currentMs).toISOString() as IsoDateTime;
      currentMs += stepMs;
      return timestamp;
    },
  };
}

export function createSystemClock(): Clock {
  return {
    now(): IsoDateTime {
      return new Date().toISOString() as IsoDateTime;
    },
  };
}
