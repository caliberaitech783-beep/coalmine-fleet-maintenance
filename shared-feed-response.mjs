import zlib from 'node:zlib';
import {promisify} from 'node:util';

// On 13 Nov 2026 the Dashboard request feed was 21,061 rows and 44.7 MB of JSON. Every poll that
// followed a change filtered those rows, serialised them and compressed them again for each
// signed-in user, although users with the same role and site scope receive identical bytes.
//
// This holds the serialised rows, and each variant's compressed forms, for the rows object the
// request feed cache handed out. Callers with the same variant (feed, role, site scope) share one
// body. An entry is used only while the feed cache still returns the same rows object, so it can
// never outlive the read it was built from: a new read, for a write or an elapsed window, is a
// new object and builds a new body.
//
// Until 7 Dec 2026 each variant ran one JSON.stringify over its whole payload. That is a single
// uninterruptible call: at about 37 MB it held the only Node worker for seconds, five variants in
// a row after every save, and sign-in, health checks and static files all waited behind it until
// browsers and Azure Front Door gave up (HTTP 504). Three rules now keep that from recurring:
//   1. Rows are serialised one at a time and the event loop is handed back every few
//      milliseconds, so no build can hold the worker however large the feed grows.
//   2. A row is serialised once per read. Variants differ only in which rows they include, so
//      every variant after the first is assembled from rows already serialised.
//   3. Builds run one after another, and callers that arrive during a build wait for it instead
//      of starting their own.
// Variants also share the serialised rows in memory, so five variants hold one copy of the feed
// rather than five (185 MB against a 192 MB budget on 7 Dec, which evicted bodies still in use).

const brotliCompress = promisify(zlib.brotliCompress);
const gzipCompress = promisify(zlib.gzip);

const defaultEncoders = {
  // Prioritise worker time when several site variants change at once.
  br: (body) => brotliCompress(body, {params: {
    [zlib.constants.BROTLI_PARAM_QUALITY]: 1,
    [zlib.constants.BROTLI_PARAM_SIZE_HINT]: body.length,
  }}),
  gzip: (body) => gzipCompress(body),
};

const OPEN = Buffer.from('['), CLOSE = Buffer.from(']'), COMMA = Buffer.from(',');
// JSON.stringify returns undefined for a function or undefined; inside an array that is null.
const serialiseValue = (value) => Buffer.from(JSON.stringify(value) ?? 'null');

export function createSharedFeedResponses({
  maxBytes = 192 * 1024 * 1024,
  idleMs = 90_000,
  now = Date.now,
  encoders = defaultEncoders,
  // The longest the event loop is held before other requests are let through.
  sliceMs = 4,
  clock = () => performance.now(),
  // setImmediate runs after pending I/O and timers, so waiting requests are served in between.
  yieldToLoop = () => new Promise((resolve) => setImmediate(resolve)),
} = {}) {
  const entries = new Map();
  // Serialised row, by the row object of a feed read. It is released with that read's rows.
  const fragments = new WeakMap();
  // Bytes of serialised rows held for each rows object, counted once however many variants use them.
  const held = new WeakMap();
  let queue = Promise.resolve();
  let builds = 0;
  let reuses = 0;
  let rowsSerialised = 0;
  let rowsReused = 0;
  let pendingBuilds = 0;
  let abandoned = 0;

  function totalBytes() {
    const sources = new Set();
    let total = 0;
    for (const entry of entries.values()) {
      sources.add(entry.source);
      for (const size of entry.sizes.values()) total += size;
    }
    for (const source of sources) total += held.get(source)?.bytes || 0;
    return total;
  }

  function prune(keep) {
    const time = now();
    for (const [key, entry] of entries) {
      if (entry !== keep && time - entry.usedAt > idleMs) entries.delete(key);
    }
    // Least recently used first; the entry being served is never dropped. Serialised rows are
    // released once no variant of their read is left.
    for (const [key, entry] of [...entries].sort((a, b) => a[1].usedAt - b[1].usedAt)) {
      if (totalBytes() <= maxBytes) break;
      if (entry === keep) continue;
      entries.delete(key);
    }
  }

  async function serialise(source, payload, wanted) {
    const tally = held.get(source) || {bytes: 0};
    held.set(source, tally);
    if (!Array.isArray(payload)) {
      const whole = serialiseValue(payload);
      tally.bytes += whole.length;
      return {parts: [whole], byteLength: whole.length, list: false};
    }
    const parts = new Array(payload.length);
    let byteLength = 2 + Math.max(0, payload.length - 1);
    let sliceStarted = clock();
    for (let index = 0; index < payload.length; index += 1) {
      const row = payload[index];
      const shareable = row !== null && typeof row === 'object';
      let fragment = shareable ? fragments.get(row) : undefined;
      if (fragment) {
        rowsReused += 1;
      } else {
        fragment = serialiseValue(row);
        rowsSerialised += 1;
        tally.bytes += fragment.length;
        if (shareable) fragments.set(row, fragment);
        if (clock() - sliceStarted >= sliceMs) {
          await yieldToLoop();
          if (!wanted()) return null;
          sliceStarted = clock();
        }
      }
      parts[index] = fragment;
      byteLength += fragment.length;
    }
    return {parts, byteLength, list: true};
  }

  // The whole JSON document. Assembled on demand (a copy, not a serialisation) and not kept:
  // browsers are sent the compressed form, which is.
  function assemble(entry) {
    if (!entry.list) return entry.parts[0];
    const body = Buffer.allocUnsafe(entry.byteLength);
    let offset = OPEN.copy(body, 0);
    for (let index = 0; index < entry.parts.length; index += 1) {
      if (index) offset += COMMA.copy(body, offset);
      offset += entry.parts[index].copy(body, offset);
    }
    CLOSE.copy(body, offset);
    return body;
  }

  // `source` is the rows object from the feed cache; `build` returns what this variant may see.
  // Resolves to the variant's entry: `byteLength` is the size of its JSON and `body` the JSON.
  async function body(source, variant, build, {group, active = () => true} = {}) {
    if (!source || typeof source !== 'object') throw new TypeError('A shared feed response needs the rows object it was built from.');
    const key = String(variant);
    // A seldom-used site variant must not pin a whole obsolete feed in memory.
    // In-flight callers retain their reference until they finish.
    if (group) {
      for (const [other, entry] of entries) {
        if (entry.group === group && entry.source !== source) entries.delete(other);
      }
    }
    let entry = entries.get(key);
    if (entry && entry.source === source && entry.group === group) {
      reuses += 1;
    } else {
      builds += 1;
      const building = {source, group, callers: new Set(), parts: [], byteLength: 0, list: false, encoded: new Map(), sizes: new Map(), usedAt: now(),
        get body() { return assemble(building); }};
      pendingBuilds += 1;
      const wanted = () => {
        for (const live of building.callers) if (live()) return true;
        return false;
      };
      const ready = queue.then(async () => {
        try {
          const result = wanted() && await serialise(source, build(), wanted);
          if (!result) {
            abandoned += 1;
            if (entries.get(key) === building) entries.delete(key);
            return null;
          }
          return Object.assign(building, result);
        } finally {
          pendingBuilds -= 1;
        }
      });
      queue = ready.catch(() => {});
      building.ready = ready;
      // A failed build is not kept; the next caller builds it again.
      ready.catch(() => { if (entries.get(key) === building) entries.delete(key); });
      entries.set(key, building);
      entry = building;
    }
    entry.usedAt = now();
    entry.callers.add(active);
    try {
      if (!await entry.ready || !active()) return null;
    } finally {
      entry.callers.delete(active);
    }
    entry.usedAt = now();
    prune(entry);
    return entry;
  }

  // One compression per entry and encoding, shared by every caller that asks while it runs.
  function encoded(entry, encoding) {
    const encode = encoders[encoding];
    if (!encode) return Promise.resolve(null);
    let pending = entry.encoded.get(encoding);
    if (!pending) {
      pending = Promise.resolve().then(() => encode(entry.body)).then((buffer) => {
        entry.sizes.set(encoding, buffer.length);
        return buffer;
      });
      entry.encoded.set(encoding, pending);
      // A failed compression is not kept; the caller falls back to the plain body.
      pending.catch(() => { if (entry.encoded.get(encoding) === pending) entry.encoded.delete(encoding); });
    }
    return pending;
  }

  return {
    body,
    encoded,
    clear() { entries.clear(); },
    get stats() {
      return {builds, reuses, entries: entries.size, bytes: totalBytes(), rowsSerialised, rowsReused, pendingBuilds, abandoned};
    },
  };
}

// Sends a shared body with the caller's own ETag. The compressed form is chosen from the
// request's Accept-Encoding exactly as the compression middleware would choose it, and the
// middleware leaves a response alone once Content-Encoding is set.
export async function sendSharedFeedJson(req, res, responses, {source, group, variant, build, etag, setHeaders = () => {}}) {
  const active = () => !res.destroyed && !res.writableEnded;
  if (!active()) return;
  const entry = await responses.body(source, variant, build, {group, active});
  if (!entry || !active()) return;
  // Browsers list gzip before br at equal weight; br is smaller, so it is preferred when offered.
  const accepts = (name) => typeof req.acceptsEncodings === 'function' && req.acceptsEncodings(name) === name;
  const encoding = accepts('br') ? 'br' : accepts('gzip') ? 'gzip' : false;
  let compressed;
  if (encoding) {
    try { compressed = await responses.encoded(entry, encoding); }
    catch { /* The middleware can still compress the plain body. */ }
    if (!active()) return;
  }
  setHeaders(res, etag);
  res.set('X-Payload-Bytes', String(entry.byteLength));
  res.type('application/json');
  res.vary('Accept-Encoding');
  if (compressed) res.set('Content-Encoding', encoding);
  return res.send(compressed || entry.body);
}
