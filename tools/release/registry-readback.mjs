import timers from 'node:timers/promises';

// Only absence of expected public evidence can enter the post-upload wait.
// The same error outside that wait still stops planning or reconciliation.
export class RegistryPending extends Error {}

export async function waitForRegistry(read) {
  const deadline = performance.now() + 15 * 60_000;
  for (;;) {
    try {
      return await read();
    } catch (error) {
      if (!(error instanceof RegistryPending)) throw error;
      const remaining = deadline - performance.now();
      if (remaining <= 0) {
        throw new RegistryPending(
          `Registry verification timed out: ${error.message}. Reconcile the public record before considering another upload.`,
        );
      }
      await timers.setTimeout(Math.min(30_000, remaining));
    }
  }
}
