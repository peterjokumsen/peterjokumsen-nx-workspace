import {
  createDeterministicClock,
  createSystemClock,
  DEFAULT_DETERMINISTIC_CLOCK_START,
} from './clock';
import { DomainValidationError } from './errors';

describe('createSystemClock', () => {
  it('returns a wall-clock UTC timestamp', () => {
    const clock = createSystemClock();
    const timestamp = clock.now();
    expect(timestamp).toMatch(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/);
  });
});

describe('createDeterministicClock', () => {
  it('returns deterministic sequential timestamps from the default start', () => {
    const first = createDeterministicClock();
    const second = createDeterministicClock();

    expect(first.now()).toBe(DEFAULT_DETERMINISTIC_CLOCK_START);
    expect(first.now()).toBe('2026-01-10T00:01:00.000Z');
    expect(second.now()).toBe(DEFAULT_DETERMINISTIC_CLOCK_START);
  });

  it('supports an explicit start and step', () => {
    const clock = createDeterministicClock('2026-05-01T00:00:00.000Z', 1000);
    expect(clock.now()).toBe('2026-05-01T00:00:00.000Z');
    expect(clock.now()).toBe('2026-05-01T00:00:01.000Z');
  });

  it.each([
    ['invalid start', 'not-a-timestamp', 1000],
    ['non-integer step', '2026-05-01T00:00:00.000Z', 1.5],
    ['non-positive step', '2026-05-01T00:00:00.000Z', 0],
  ])('rejects invalid clock configuration: %s', (_name, start, step) => {
    expect(() => createDeterministicClock(start, step)).toThrow(
      DomainValidationError,
    );
  });
});
