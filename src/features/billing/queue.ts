/** What waits for a license's books, by license id: the last change queued. */
const queues = new Map<string, Promise<unknown>>();

/**
 * Changes a license's books one at a time (TASK-11.2): two payments delivered at once (a card and Stars, two checkouts)
 * would both price a switch from the same old windows and count them twice, and a refund in the middle of a switch
 * would miss the bonus it was about to open. The backend runs as one instance, so a queue in memory is enough.
 */
export const oneAtATime = <T>(license: string, work: () => Promise<T>): Promise<T> => {
  const run = (queues.get(license) ?? Promise.resolve()).then(work);
  const settled = run.then(
    () => undefined,
    () => undefined,
  );
  queues.set(license, settled);
  void settled.then(() => queues.get(license) === settled && queues.delete(license));
  return run;
};
