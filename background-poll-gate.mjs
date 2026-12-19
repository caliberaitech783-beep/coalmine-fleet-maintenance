// Keep routine polling out of the operational pool's connection queue until
// a slot is available. User actions and active remote-control commands bypass it.
const backgroundPollPaths = new Set([
  '/api/remote-assistance/current',
  '/api/session-messages',
  '/api/announcements/pending',
  '/api/notifications',
]);

export function createBackgroundPollGate({concurrency = 3} = {}) {
  const queued = [];
  let active = 0;

  function drain() {
    while (active < concurrency && queued.length) {
      const item = queued.shift();
      if (item.res.destroyed || item.res.writableEnded) continue;
      active += 1;
      let released = false;
      const release = () => {
        if (released) return;
        released = true;
        active -= 1;
        drain();
      };
      item.res.once('finish', release);
      item.res.once('close', release);
      item.req.releaseBackgroundPoll = release;
      item.next();
    }
  }

  return {
    middleware(req, res, next) {
      if (req.method !== 'GET' || !backgroundPollPaths.has(req.path)) return next();
      const item = {req, res, next};
      queued.push(item);
      res.once('close', () => {
        const index = queued.indexOf(item);
        if (index !== -1) queued.splice(index, 1);
      });
      drain();
    },
    get stats() { return {slots: concurrency, active, waiting: queued.length}; },
  };
}
