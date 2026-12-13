import test from "node:test";
import assert from "node:assert/strict";
import {
  originalTvOutlet,
  streamingKeys,
  subscriptionProviders,
  createStreamingLookup,
} from "../src/streaming.js";

const us = {
  iso_3166_1: "US",
  flatrate: [
    { id: 8, name: "Netflix" },
    { id: 8, name: "Netflix" },
  ],
  buy: [{ id: 10, name: "Not subscription" }],
};
test("uses US subscription data only, dedupes and distinguishes missing data", () => {
  assert.deepEqual(
    subscriptionProviders([
      us,
      { iso_3166_1: "GB", flatrate: [{ id: 2, name: "Other" }] },
    ]),
    [{ id: 8, name: "Netflix" }],
  );
  assert.deepEqual(
    subscriptionProviders([{ iso_3166_1: "US", buy: us.buy }]),
    [],
  );
  assert.deepEqual(subscriptionProviders([]), []);
  assert.equal(subscriptionProviders(undefined), null);
  assert.equal(
    subscriptionProviders([{ iso_3166_1: "US", flatrate: [{ id: null }] }]),
    null,
  );
});
test("only accepts bounded exact movie and TV identifiers", () => {
  assert.deepEqual(streamingKeys("movie:42,tv:42,movie:42"), [
    "movie:42",
    "tv:42",
  ]);
  for (const invalid of [
    null,
    ["movie:42"],
    "tv:0",
    "movie:../42",
    "person:42",
    "movie:10,",
    Array(21).fill("tv:1").join(","),
  ])
    assert.equal(streamingKeys(invalid), null);
});
test("dedupes in flight, bounds concurrency and caches errors only briefly", async () => {
  let active = 0,
    peak = 0,
    calls = 0,
    t = 1000;
  const config = { base: "http://example.invalid", apiKey: "test" };
  const lookup = createStreamingLookup({
    now: () => t,
    concurrency: 2,
    read: async (base, path, request) => {
      assert.equal(base, config.base);
      assert.deepEqual(request.headers, { "X-Api-Key": "test" });
      calls++;
      active++;
      peak = Math.max(peak, active);
      await new Promise((resolve) => setTimeout(resolve, 5));
      active--;
      const id = Number(path.split("/").at(-1));
      if (id === 2 && t < 62000) throw new Error("upstream");
      return {
        id: id === 3 ? 4 : id,
        watchProviders: [us],
        networks: [{ name: "First Network" }],
        privateOtherData: {},
      };
    },
  });
  const result = await Promise.all(
    ["movie:1", "movie:1", "tv:1", "tv:2", "tv:3"].map((key) =>
      lookup.find(key, config),
    ),
  );
  assert.equal(calls, 4);
  assert.equal(peak, 2);
  const providers = [{ id: 8, name: "Netflix" }];
  assert.deepEqual(result, [
    { providers, network: null },
    { providers, network: null },
    { providers, network: "First Network" },
    null,
    null,
  ]);
  assert.equal(await lookup.find("tv:2", config), null);
  t = 62000;
  assert.deepEqual(await lookup.find("tv:2", config), {
    providers,
    network: "First Network",
  });
  await lookup.find("movie:1", config);
  assert.equal(calls, 5);
});

test("provider families consolidate real tiers and channel variants without counting titles twice", () => {
  const names = [
    "Amazon Prime Video with Ads",
    "Amazon Prime Video",
    "Apple TV Amazon Channel",
    "Apple TV",
    "HBO Max Amazon Channel",
    "HBO Max",
    "Netflix Standard with Ads",
    "Netflix",
    "Disney Plus",
    "Paramount+",
    "Paramount Plus Premium",
    "Peacock Premium",
    "Peacock Premium Plus",
    "BritBox Amazon Channel",
    "BritBox",
  ];
  const data = [
    {
      iso_3166_1: "US",
      flatrate: names.map((name, index) => ({ id: 10000 + index, name })),
    },
  ];
  assert.deepEqual(
    subscriptionProviders(data).map((p) => p.name),
    [
      "Prime Video",
      "Apple TV",
      "HBO Max",
      "Netflix",
      "Disney+",
      "Paramount+",
      "Peacock",
      "BritBox Amazon Channel",
      "BritBox",
    ],
  );
});

test("original TV outlets are independent of provider availability and network order", () => {
  for (const [id, name] of [
    [290856, "CBS"],
    [126027, "CBS"],
    [3670, "Fox"],
    [342072, "Netflix"],
    [286801, "Netflix"],
  ]) {
    assert.equal(
      originalTvOutlet({ id, networks: [{ name: "Later Network" }, { name }] }),
      name,
    );
  }
  assert.equal(
    originalTvOutlet({ networks: [{ name: " CBS " }, { name: "cbs" }] }),
    "CBS",
  );
  assert.equal(
    originalTvOutlet({
      networks: [{ name: "Later Network" }, { name: "Earlier Network" }],
    }),
    null,
  );
  assert.equal(
    originalTvOutlet({ networks: [{ name: "Only known" }, {}] }),
    null,
  );
  assert.equal(originalTvOutlet({ watchProviders: [us] }), null);
});

test("Cops and Monster series identity beats a later sole network while availability stays intact", async () => {
  const lookup = createStreamingLookup({
    read: async (_base, path) => {
      const id = Number(path.split("/").at(-1));
      const [name, provider] =
        id === 3670
          ? ["Fox Nation", { id: 257, name: "fuboTV" }]
          : ["Crunchyroll", { id: 283, name: "Crunchyroll" }];
      return {
        id,
        networks: [{ name }],
        watchProviders: [{ iso_3166_1: "US", flatrate: [provider] }],
      };
    },
  });
  const config = { base: "https://example.invalid", apiKey: "test" };
  assert.deepEqual(await lookup.find("tv:3670", config), {
    network: "Fox",
    providers: [{ id: 257, name: "fuboTV" }],
  });
  assert.deepEqual(await lookup.find("tv:342072", config), {
    network: "Netflix",
    providers: [{ id: 283, name: "Crunchyroll" }],
  });
});
