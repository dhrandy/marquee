import { upstream } from "./adapters.js";
import { primaryTvNetwork } from "./model.js";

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

// Stable family keys group subscription tiers and third-party channel sales.
// The labels are catalog groupings, not a claim that one subscription includes another.
const providerFamilies = [
  [119, "Prime Video", /^(?:amazon )?prime video(?: with ads)?$/i],
  [350, "Apple TV", /^apple tv(?:\s*\+| plus)?(?: amazon channel)?$/i],
  [1899, "HBO Max", /^(?:hbo max|max)(?: with ads| amazon channel)?$/i],
  [8, "Netflix", /^netflix(?: standard with ads| with ads)?$/i],
  [337, "Disney+", /^disney(?:\s*\+| plus)(?: with ads)?$/i],
  [15, "Hulu", /^hulu(?: with ads| no ads)?$/i],
  [386, "Peacock", /^peacock(?: premium(?: plus)?)?$/i],
  [257, "fuboTV", /^fubo(?:tv)?(?: elite| pro| premier)?$/i],
  [283, "Crunchyroll", /^crunchyroll(?: amazon channel)?$/i],
  [
    531,
    "Paramount+",
    /^paramount(?:\s*\+| plus)(?: essential| premium| with showtime| apple tv channel| amazon channel| roku premium channel)?$/i,
  ],
];
function providerFamily(item) {
  const name = item.name.trim().replace(/\s+/g, " ");
  const known = providerFamilies.find(([, , matches]) => matches.test(name));
  return known ? { id: known[0], name: known[1] } : { id: item.id, name };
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
    const provider = providerFamily(item);
    providers.set(provider.id, provider);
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
            ? {
                providers: subscriptionProviders(data.watchProviders, region),
                network: type === "tv" ? primaryTvNetwork(data) : null,
              }
            : null;
        },
      });
    }).then((result) => {
      entry.until =
        now() + (result?.providers == null && !result?.network ? MINUTE : DAY);
      return result;
    });
    cache.set(cacheKey, entry);
    pump();
    return entry.result;
  }
  return { find };
}
