import { upstream } from "./adapters.js";

const DAY = 86_400_000;
const MINUTE = 60_000;
export const STREAMING_REGION = "US";
export const STREAMING_BATCH = 20;
const TITLE_KEY = /^(movie|tv):([1-9]\d{0,8})$/;

export function streamingKeys(query) {
  if (typeof query !== "string") return null;
  const keys = query.split(",");
  return keys.length <= STREAMING_BATCH &&
    keys.every((key) => TITLE_KEY.test(key))
    ? [...new Set(keys)]
    : null;
}

// null means unknown (unsupported/malformed upstream response), [] means no US subscription providers were returned.
export function subscriptionProviders(rows, region = STREAMING_REGION) {
  if (!Array.isArray(rows)) return null;
  const entry = rows.find((row) => row?.iso_3166_1 === region);
  if (!entry) return [];
  if (!Array.isArray(entry.flatrate)) return entry.flatrate == null ? [] : null;
  const providers = new Map();
  for (const item of entry.flatrate) {
    if (
      !Number.isSafeInteger(item?.id) ||
      item.id < 1 ||
      typeof item.name !== "string" ||
      !item.name.trim() ||
      item.name.length > 120
    )
      continue;
    providers.set(item.id, { id: item.id, name: item.name.trim() });
  }
  return providers.size || !entry.flatrate.length
    ? [...providers.values()]
    : null;
}

export function createStreamingLookup({
  read = upstream,
  now = Date.now,
  concurrency = 4,
} = {}) {
  const cache = new Map(),
    waiting = [];
  let running = 0;
  function pump() {
    while (running < concurrency && waiting.length) {
      running++;
      const { run, resolve } = waiting.shift();
      Promise.resolve()
        .then(run)
        .then(resolve, () => resolve(null))
        .finally(() => {
          running--;
          pump();
        });
    }
  }
  function find(key, { base, apiKey, region = STREAMING_REGION }) {
    const match = TITLE_KEY.exec(key);
    if (!match || !base || !apiKey) return Promise.resolve(null);
    const cacheKey = JSON.stringify([base, apiKey, region, key]);
    const hit = cache.get(cacheKey);
    if (hit && hit.until > now()) return hit.result;
    if (waiting.length >= 120) return Promise.resolve(null);
    if (cache.size >= 4096) {
      const oldest = [...cache].find(([, entry]) => entry.until !== Infinity);
      if (oldest) cache.delete(oldest[0]);
    }
    const [, type, id] = match;
    const entry = { until: Infinity, result: null };
    entry.result = new Promise((resolve) => {
      waiting.push({
        resolve,
        run: async () => {
          const data = await read(base, `/api/v1/${type}/${id}`, {
            headers: { "X-Api-Key": apiKey },
          });
          return data?.id === Number(id)
            ? subscriptionProviders(data.watchProviders, region)
            : null;
        },
      });
    }).then((result) => {
      entry.until = now() + (result === null ? MINUTE : DAY);
      return result;
    });
    cache.set(cacheKey, entry);
    pump();
    return entry.result;
  }
  return { find };
}
