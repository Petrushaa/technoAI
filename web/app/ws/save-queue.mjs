export function createSaveQueue() {
  let tail = Promise.resolve();
  return {
    add(fn) {
      const job = tail.then(fn);
      tail = job.catch(() => {});
      return job;
    },
    async idle() {
      let pending;
      do {
        pending = tail;
        await pending;
      } while (pending !== tail);
    },
  };
}
