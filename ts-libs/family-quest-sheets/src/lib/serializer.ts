export interface WriteSerializer {
  runExclusive<T>(operation: () => Promise<T>): Promise<T>;
}

/**
 * Process-local serializer used by local/tests. Multi-instance live deployment
 * must provide an owner-approved distributed single-writer boundary; without a
 * serializer the repository rejects all mutations fail-closed.
 */
export function createInMemoryWriteSerializer(): WriteSerializer {
  let tail: Promise<void> = Promise.resolve();
  return {
    async runExclusive<T>(operation: () => Promise<T>): Promise<T> {
      const previous = tail;
      let release!: () => void;
      tail = new Promise<void>((resolve) => {
        release = resolve;
      });
      await previous;
      try {
        return await operation();
      } finally {
        release();
      }
    },
  };
}
