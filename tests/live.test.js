import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import { spawn } from "node:child_process";

const calls = [];
const imageHits = [];
const authDeviceIds = [];
let maliciousArtwork = null;
let watchLaterImageTags = false;
const service = http.createServer(async (req, res) => {
  const url = new URL(req.url, "http://localhost");
  calls.push({
    path: url.pathname,
    query: url.searchParams,
    authorization: req.headers.authorization,
    apiKey: req.headers["x-api-key"],
  });
  if (/^\/Items\/[^/]+\/Images\/(Primary|Backdrop)$/.test(url.pathname)) {
    imageHits.push(url.pathname);
    res.setHeader("Content-Type", "image/jpeg");
    return res.end(Buffer.from([1, 2, 3, 4]));
  }
  res.setHeader("Content-Type", "application/json");
  const accountPath = new URL(req.url, "http://localhost").pathname;
  if (/^\/Users\/[^/]+$/.test(accountPath) && accountPath !== "/Users/AuthenticateByName") {
    const id = decodeURIComponent(accountPath.split("/").pop());
    if (id === "revoked-viewer") { res.writeHead(401); return res.end("{}"); }
    return res.end(JSON.stringify({ Id: id, Name: id, Policy: { IsAdministrator: id === "admin" } }));
  }

  if (url.pathname === "/Users/AuthenticateByName") {
    authDeviceIds.push(/DeviceId="([^"]+)"/.exec(req.headers.authorization)?.[1]);
    let body = "";
    for await (const chunk of req) body += chunk;
    const { Username, Pw } = JSON.parse(body);
    if (Pw !== "mock-password") {
      res.writeHead(401);
      return res.end("{}");
    }
    return res.end(
      JSON.stringify({
        User: {
          Id: Username,
          Name: Username,
          Policy: { IsAdministrator: Username === "admin" },
        },
        AccessToken: `token-${Username}`,
      }),
    );
  }
  if (/^\/Users\/[^/]+\/FavoriteItems\//.test(url.pathname)) {
    const [, , user, , id] = url.pathname.split("/");
    assert.ok(req.headers.authorization.includes(`token-${user}`));
    const key = `favorite-${user}-${id}`;
    calls.push({ path: key, method: req.method });
    res.writeHead(204); return res.end();
  }
  if (/^\/Users\/[^/]+\/Items\/(great-series|watched-film|series-alice)$/.test(url.pathname)) {
    const user = url.pathname.split("/")[2], id = url.pathname.split("/").pop();
    return res.end(JSON.stringify({ Id: id, Type: id === "watched-film" ? "Movie" : "Series", Name: "Favorite title", ProviderIds: { Tmdb: "7" }, UserData: { IsFavorite: calls.filter(c => c.path === `favorite-${user}-${id}`).at(-1)?.method === "POST" } }));
  }
  if (/^\/Users\/[^/]+\/Items\/Resume$/.test(url.pathname) || url.pathname === "/Shows/NextUp") {
    const user = url.searchParams.get("UserId");
    assert.ok(req.headers.authorization.includes(`token-${user}`));
    if (url.searchParams.has("ParentId") || url.searchParams.has("SeriesId")) {
      const parent = url.searchParams.get("ParentId") || url.searchParams.get("SeriesId");
      if (["great-series","great-season"].includes(parent) && url.pathname !== "/Shows/NextUp") return res.end(JSON.stringify({ Items: [{ Id: "great-episode", Type: "Episode", SeriesId: "great-series", SeriesName: "The Great", Name: "The Wedding", ParentIndexNumber: 2, IndexNumber: 4, RunTimeTicks: 24000000000, UserData: { LastPlayedDate: new Date().toISOString(), PlaybackPositionTicks: 12000000000 } }] }));
      if (parent === "landman-series" && url.pathname === "/Shows/NextUp") return res.end(JSON.stringify({ Items: [{ Id: "landman-episode", Type: "Episode", SeriesId: parent, SeriesName: "Landman", Name: "Next chapter", ParentIndexNumber: 1, IndexNumber: 3, UserData: {LastPlayedDate: new Date().toISOString()} }] }));
      if (parent === "broken-series") { res.writeHead(500); return res.end("{}"); }
      return res.end(JSON.stringify({ Items: [] }));
    }
    if (url.pathname === "/Shows/NextUp") {
      const cutoff=Date.parse(url.searchParams.get("NextUpDateCutoff"));assert.ok(Math.abs(cutoff-(Date.now()-180*86400000))<5000);
      assert.equal(url.searchParams.get("EnableResumable"), "false");
      assert.equal(url.searchParams.get("EnableRewatching"), "false");
    }
    return res.end(JSON.stringify({ Items: [{ Id: `episode-${user}`, SeriesId: `series-${user}`, SeriesName: `Personal ${user}`, Name: "The next episode", Type: "Episode", ParentIndexNumber: 1, IndexNumber: 2, RunTimeTicks: 24000000000, UserData: { LastPlayedDate: new Date().toISOString(), PlaybackPositionTicks: 12000000000 }, ImageTags: { Primary: "tag" } }, { Id: "great-series", Name: "The Great", Type: "Series", UserData: {LastPlayedDate: new Date().toISOString()}, ProductionYear: 2020 }, { Id: "landman-series", Name: "Landman", Type: "Series", UserData: {LastPlayedDate: new Date().toISOString()}, ProductionYear: 2024 }, { Id: "personal-movie", Name: "A film", Type: "Movie", UserData: {LastPlayedDate: new Date().toISOString()}, ProductionYear: 2026 }, { Id: "broken-series", Name: "Unresolved show", Type: "Series", UserData: {LastPlayedDate: new Date().toISOString()}, ProductionYear: 2022 }, ...(url.pathname !== "/Shows/NextUp" ? [{Id:"great-episode",Type:"Episode",SeriesId:"great-series",SeriesName:"The Great",Name:"The Wedding",ParentIndexNumber:2,IndexNumber:4,RunTimeTicks:24000000000,UserData:{LastPlayedDate:new Date().toISOString(),PlaybackPositionTicks:12000000000}}, {Id:"great-season",Type:"Season",SeriesId:"great-series",Name:"Season 2",UserData:{LastPlayedDate:new Date().toISOString()}}] : [])] }));
  }
  if (/^\/Users\/[^/]+\/Items$/.test(url.pathname) && url.searchParams.get("IncludeItemTypes") === "Movie,Series") {
    const user = url.searchParams.get("UserId");
    assert.equal(url.pathname, `/Users/${user}/Items`);
    assert.ok(req.headers.authorization.includes(`token-${user}`));
    const start = Number(url.searchParams.get("StartIndex"));
    const rows = [{Id:`${user}-tv`,Name:"TV fixture",Type:"Series",ProviderIds:{Tmdb:"9003"}}, {Id:"virtual",Name:"Not available",Type:"Movie",LocationType:"Virtual"}];
    return res.end(JSON.stringify({Items:start===0 ? rows : [{Id:`${user}-movie`,Name:"Movie fixture",Type:"Movie",ProviderIds:{Tmdb:"9001"}}],TotalRecordCount:3}));
  }
  if (url.pathname === "/Items") {
    if(url.searchParams.get("Recursive")==="false") {
      const user=url.searchParams.get("UserId");assert.ok(req.headers.authorization?.includes(`token-${user}`));
      return res.end(JSON.stringify({Items:user==="bob" ? [{Id:"regular",Name:"Movies",CollectionType:"movies"}] : [{Id:"regular",Name:"Movies",CollectionType:"movies"},{Id:"kids",Name:"Kids Movies",CollectionType:"movies"},{Id:"kids-shows",Name:"Kids Shows",CollectionType:"tvshows"}]}));
    }
    if(url.searchParams.get("Limit")==="0" && url.searchParams.get("EnableImages")==="false") {
      const user=url.searchParams.get("UserId");assert.ok(req.headers.authorization?.includes(`token-${user}`));assert.equal(url.searchParams.get("EnableTotalRecordCount"),"true");assert.equal(url.searchParams.get("IsMissing"),"false");assert.equal(url.searchParams.get("IsPlaceHolder"),"false");assert.equal(url.searchParams.get("ExcludeLocationTypes"),"Virtual");
      const type=url.searchParams.get("IncludeItemTypes"),parent=url.searchParams.get("ParentId");assert.ok(!parent || (user!=="bob" && ["kids","kids-shows"].includes(parent)));
      return res.end(JSON.stringify({Items:[],TotalRecordCount:parent==="kids" ? 167 : parent==="kids-shows" ? (type==="Series" ? 38 : 1422) : ({Movie:user==="bob"?40:1168,Series:211,Episode:15834})[type]}));
    }
    if (url.searchParams.get("UserId") === "revoked-viewer") { res.writeHead(401); return res.end("{}"); }
    const user = url.searchParams.get("UserId");
    if (!req.headers.authorization?.includes(`token-${user}`)) {
      res.writeHead(403);
      return res.end("{}");
    }
    const outletFixtureIds = { "cops-parent": {Tmdb:"3670"}, "monster-parent": {Tmdb:"342072"}, "monster-tvdb": {Tvdb:"389492"}, "octonauts-tvdb": {Tvdb:"409173"}, "octonauts-tmdb":{Tmdb:"132983"} };
    if (url.searchParams.has("Ids")) return res.end(JSON.stringify({Items:url.searchParams.get("Ids").split(",").filter(Id=>user==="alice" || (Id!=="stream-fixture" && !Object.hasOwn(outletFixtureIds,Id))).map(Id=>({Id,Type:Id==="stream-fixture"?"Movie":"Series",...(Id==="stream-fixture"?{ProviderIds:{Tmdb:"9001"}}:Object.hasOwn(outletFixtureIds,Id)?{ProviderIds:outletFixtureIds[Id]}:{}),...(watchLaterImageTags?{ImageTags:{Primary:"tag"}}:{})}))}));
    if (url.searchParams.get("SortBy") === "PremiereDate,SortName") {
      assert.equal(url.searchParams.get("IncludeItemTypes"),"Movie");assert.equal(url.searchParams.get("IsPlayed"),"false");assert.equal(url.searchParams.get("MinCommunityRating"),"7");assert.equal(url.searchParams.get("SortOrder"),"Descending");
      const movie=(n,extra={})=>({Id:`top-${user}-${n}`,Name:`Top ${n}`,Type:"Movie",CommunityRating:8,UserData:{Played:false},...extra});
      return res.end(JSON.stringify({Items:[...Array.from({length:12},(_,n)=>movie(n)),movie("low",{CommunityRating:6.5}),movie("resumed",{UserData:{Played:false,PlaybackPositionTicks:50}}),movie("seen",{UserData:{Played:true}}),movie("gone",{IsMissing:true})]}));
    }
    if (url.searchParams.get("IsPlayed") === "false") {
      assert.equal(url.searchParams.get("SortBy"),"Random");assert.equal(url.searchParams.get("IncludeItemTypes"),"Movie,Series");assert.equal(url.searchParams.get("Limit"),"18");
      assert.equal(url.searchParams.get("ExcludeLocationTypes"),"Virtual");assert.equal(url.searchParams.get("IsMissing"),"false");assert.equal(url.searchParams.get("IsPlaceHolder"),"false");
      return res.end(JSON.stringify({Items:[
      {Id:`pick-${user}`,Name:`Unwatched ${user}`,Type:"Movie",UserData:{Played:false},ImageTags:{Primary:"tag"}},
      {Id:`show-${user}`,Name:"Fresh series",Type:"Series",UserData:{Played:false,PlayedPercentage:0}},
      ...[{Played:true},{Played:false,PlaybackPositionTicks:100},{Played:false,PlayedPercentage:20}].map((UserData,i)=>({Id:`skip-${i}`,Name:"Skip",Type:"Series",UserData})),
      ...[{IsMissing:true},{IsPlaceHolder:true},{LocationType:"Virtual"}].map((extra,i)=>({Id:`virtual-${i}`,Type:"Movie",UserData:{Played:false},...extra}))]}));
    }
    if (url.searchParams.get("IsPlayed") === "true") {
      assert.equal(url.searchParams.get("SortBy"), "DatePlayed");
      return res.end(JSON.stringify({ Items: user === "bob" ? [] : [{ Id: "no-tmdb", Type: "Movie", Name: "Missing ID", UserData: { Played: true } }, { Id: "great-episode", Type: "Episode", SeriesId: "great-series", UserData: { Played: true } }, { Id: "great-episode-2", Type: "Episode", SeriesId: "great-series", UserData: { Played: true } }, ...[8,9,10,11,12].map(id => ({ Id: `history-${id}`, Type: id % 2 ? "Series" : "Movie", Name: `Watched ${id}`, ProviderIds: { Tmdb: String(id) }, UserData: { Played: true } }))] }));
    }
    if (url.searchParams.get("IsFavorite") === "true") {
      const favorite = calls.filter(c => c.path?.startsWith(`favorite-${user}-`)).reduce((all, call) => { const id = call.path.slice(`favorite-${user}-`.length); all[id] = call.method === "POST"; return all; }, {});
      return res.end(JSON.stringify({ Items: Object.entries(favorite).filter(([,saved]) => saved).map(([id]) => ({ Id: id, Type: "Series", Name: "Favorite title", UserData: { IsFavorite: true, Played: true }, ImageTags: { Primary: "tag" } })) }));
    }
    if (url.searchParams.has("SearchTerm") && url.searchParams.get("Fields") === "ProviderIds") {
      return res.end(JSON.stringify({ Items: [
        { Id: "watched-film", Name: "Film", Type: "Movie", ProviderIds: { Tmdb: "9001" }, UserData: { Played: user === "alice" } },
        { Id: "unwatched-owned", Name: "Unwatched owned", Type: "Movie", ProviderIds: { Tmdb: "9003" }, UserData: { Played: false } },
        { Id: "wrong-match", Name: "Same title", Type: "Movie", ProviderIds: { Tmdb: "9002" }, UserData: { Played: true } },
        { Id: "watched-series", Name: "Series", Type: "Series", ProviderIds: { Tmdb: "7" }, UserData: { Played: user === "alice" } },
      ] }));
    }
    if (url.searchParams.has("ParentId")) {
      if (user === "count-failure-viewer") { res.writeHead(500); return res.end("{}"); }
      return res.end(JSON.stringify({ TotalRecordCount: 4 }));
    }
    if (user === "physical-viewer") {
      assert.equal(url.searchParams.get("ExcludeLocationTypes"), "Virtual");
      assert.equal(url.searchParams.get("IsMissing"), "false");
      assert.equal(url.searchParams.get("IsPlaceHolder"), "false");
      return res.end(
        JSON.stringify({
          Items: [
            {
              Id: "virtual-future",
              Type: "Episode",
              SeasonId: "s1",
              SeriesId: "series1",
              SeriesName: "Example show",
              ParentIndexNumber: 1,
              IndexNumber: 8,
              IsMissing: true,
              LocationType: "Virtual",
            },
            {
              Id: "physical-episode", PremiereDate: "2026-10-08T00:00:00Z",
              Type: "Episode",
              SeasonId: "s1",
              SeriesId: "series1",
              SeriesName: "Example show",
              ParentIndexNumber: 1,
              IndexNumber: 4,
              Name: "Actual new episode",
              Overview: "Synthetic overview",
              Genres: ["Adventure"],
              Studios: [{ Name: "Example Network" }],
              OfficialRating: "TV-MA",
              RunTimeTicks: 25200000000,
              ProductionYear: 2026,
              LocationType: "FileSystem",
            },
          ],
        }),
      );
    }
    if (user === "bulk-viewer") {
      const allItems = Array.from({ length: 220 }, (_, i) => ({
        Id: `bulk-${i}`,
        SeriesId: `bulk-series-${Math.floor(i / 110)}`,
        SeasonId: `bulk-season-${Math.floor(i / 110)}`,
        SeriesName: `Imported show ${Math.floor(i / 110)}`,
        Type: "Episode",
        ParentIndexNumber: 1,
        DateCreated: "2026-10-08T10:00:00Z",
      }));
      allItems.unshift(
        ...Array.from({ length: 120 }, (_, i) => ({
          Id: `special-${i}`,
          SeriesId: "bulk-series-0",
          SeasonId: "special-season",
          SeriesName: "Imported show 0",
          Type: "Episode",
          ParentIndexNumber: 0,
          IndexNumber: i + 1,
          Name: "Official podcast",
        })),
      );
      allItems.push(
        ...Array.from({ length: 25 }, (_, i) => ({
          Id: `older-${i}`,
          Name: `Older movie ${i}`,
          Type: "Movie",
          DateCreated: "2026-10-07T10:00:00Z",
        })),
      );
      const start = Number(url.searchParams.get("StartIndex") || 0);
      const take = Number(url.searchParams.get("Limit") || 18);
      return res.end(
        JSON.stringify({
          Items: allItems.slice(start, start + take),
          TotalRecordCount: allItems.length,
        }),
      );
    }

    return res.end(
      JSON.stringify({
        Items: [
          {
            Id: "episode-1",
            SeriesId: `series-${user}`,
            SeasonId: "season-1",
            Name: "<script>alert(1)</script>",
            SeriesName: `${user} private series`,
            OfficialRating: "TV-MA",
            Type: "Episode",
            ParentIndexNumber: user === "missing-season" ? undefined : 2,
            IndexNumber: 1,
            DateCreated: "2026-10-07T10:00:00Z",
            ImageTags: { Primary: "tag-episode-1" },
            SeriesPrimaryImageTag: "tag-series-1",
          },
          {
            Id: "episode-2",
            SeriesId: `series-${user}`,
            SeasonId: "season-1",
            Name: "Second episode",
            SeriesName: `${user} private series`,
            OfficialRating: "TV-MA",
            Type: "Episode",
            ParentIndexNumber: 2,
            IndexNumber: 2,
          },
        ],
      }),
    );
  }
  if (url.pathname === "/Users/missing-season/Items/season-1")
    return res.end(JSON.stringify({ IndexNumber: 1 }));
  if (url.pathname === "/api/v3/calendar" && maliciousArtwork)
    return res.end(
      JSON.stringify([
        {
          id: 1,
          series: {
            id: 17,
            title: "Synthetic show",
            monitored: true,
            images: [{ coverType: "fanart", remoteUrl: maliciousArtwork }],
          },
          title: "Pilot",
          seasonNumber: 1,
          episodeNumber: 1,
          airDateUtc: "2026-10-07T20:00:00Z",
          hasFile: true,
          monitored: true,
        },
      ]),
    );
  if (url.pathname === "/api/v3/calendar")
    return res.end(
      JSON.stringify([
        {
          id: 1,
          series: {
            id: 17,
            title: "Demo show",
            monitored: true,
            images: [
              { coverType: "poster", url: "/MediaCover/17/poster.jpg" },
              {
                coverType: "fanart",
                url: "/MediaCover/17/fanart.jpg?lastWrite=123",
                remoteUrl: "https://artworks.thetvdb.com/missing.jpg",
              },
            ],
          },
          title: "Pilot",
          seasonNumber: 1,
          episodeNumber: 1,
          airDateUtc: "2026-10-07T20:00:00Z",
          hasFile: true,
          monitored: true,
        },
      ]),
    );
  if (
    ["/MediaCover/17/fanart.jpg", "/MediaCover/17/poster.jpg"].includes(
      url.pathname,
    )
  ) {
    assert.equal(req.headers["x-api-key"], "mock-key");
    res.setHeader("Content-Type", "image/png");
    return res.end(Buffer.from("89504e470d0a1a0a", "hex"));
  }
  if (url.pathname === "/api/v1/user")
    return res.end(
      JSON.stringify({
        pageInfo: { results: 4 },
        results: [
          { id: 4, jellyfinUserId: "alice", permissions: 32 | 16384 },
          { id: 5, jellyfinUserId: "bob", permissions: 262144 },
          { id: 6, jellyfinUserId: "tvonly", permissions: 524288 },
          { id: 9, jellyfinUserId: "cache-checker", permissions: 262144 },
        ],
      }),
    );
  if (/^\/api\/v1\/user\/\d+\/quota$/.test(url.pathname))
    return res.end(
      JSON.stringify({
        movie: { restricted: req.headers["x-api-user"] === "5" },
        tv: { restricted: false },
      }),
    );
  if (
    ["/api/v1/discover/movies", "/api/v1/discover/tv"].includes(url.pathname) &&
    !url.searchParams.has("studio")
  ) {
    assert.equal(req.headers["x-api-user"], "4");
    assert.equal(req.headers["x-api-key"], "seerr-mock");
    assert.equal(url.searchParams.get("sortBy"), "popularity.desc");
    return res.end(
      JSON.stringify({
        results: Array.from({ length: 20 }, (_, i) => ({
          id: 200 + i + Number(url.searchParams.get("page")) * 100,
          genreIds: i < 16 && url.pathname.endsWith("tv") ? [10767] : [18],
          mediaType: url.pathname.endsWith("tv") ? "tv" : "movie",
          title: `Popular ${i}`,
          name: `Popular ${i}`,
          posterPath: "/abc.jpg",
          mediaInfo: {
            status: i === 0 ? 5 : 2,
            requests: i === 0 ? [] : [{ id: 8 }],
          },
        })),
      }),
    );
  }
  if (url.pathname === "/api/v1/search" && url.searchParams.get("query") === "forbidden") {
    res.statusCode = 403;
    return res.end("{}");
  }
  if (url.pathname === "/api/v1/search" && url.searchParams.get("query") === "karla and the") {
    // Real Seerr answers 400 when spaces arrive as "+".
    if (!req.url.includes("query=karla%20and%20the&")) {
      res.statusCode = 400;
      return res.end("{}");
    }
    return res.end(JSON.stringify({ results: [] }));
  }
  if (url.pathname === "/api/v1/search" && url.searchParams.get("query") === "flaky") {
    globalThis.__flaky = (globalThis.__flaky || 0) + 1;
    if (globalThis.__flaky === 1) {
      res.statusCode = 500;
      return res.end("{}");
    }
    return res.end(JSON.stringify({ results: [] }));
  }
  if (url.pathname === "/api/v1/search/company")
    return res.end(JSON.stringify({ results: [
      { id: 420, name: "Signal Studios" },
      { id: 421, name: "Unrelated Co" },
    ] }));
  if (url.pathname === "/api/v1/search/keyword")
    return res.end(JSON.stringify({ results: [] }));
  if (url.pathname === "/api/v1/discover/movies" && url.searchParams.get("studio") === "420")
    return res.end(JSON.stringify({ results: [
      { id: 7, title: "Signal Duplicate", posterPath: "/abc.jpg", mediaInfo: { status: 5 } },
      { id: 880, title: "Franchise Film", posterPath: "/abc.jpg" },
    ] }));
  if (url.pathname === "/api/v1/person/55/combined_credits")
    return res.end(JSON.stringify({ cast: [
      { id: 900, mediaType: "movie", title: "Old Role", releaseDate: "1999-01-01", posterPath: "/abc.jpg" },
      { id: 901, mediaType: "tv", name: "New Role", firstAirDate: "2025-05-01", posterPath: "/abc.jpg" },
    ] }));
  if (url.pathname === "/api/v1/search" && url.searchParams.get("query") === "jane star")
    return res.end(JSON.stringify({ results: [{ id: 55, mediaType: "person", name: "Jane Star" }] }));
  if (url.pathname === "/api/v1/search")
    return res.end(
      JSON.stringify({
        results: [
          {
            id: 7,
            mediaType: "movie",
            title: "<b>Signal</b>",
            releaseDate: "2026-01-01",
            posterPath: "/abc.jpg",
            overview: "ok",
            mediaInfo: { status: 1 },
          },
          { id: 8, mediaType: "person", name: "Someone" },
        ],
      }),
    );
  if (/^\/api\/v1\/(movie|tv)\/\d+\/recommendations$/.test(url.pathname)) {
    assert.equal(req.headers["x-api-user"], "4"); assert.equal(url.searchParams.get("page"), "1");
    const id = Number(url.pathname.split("/")[4]);
    return res.end(JSON.stringify({ results: [{id:9003,title:"Unwatched owned",name:"Unwatched owned",releaseDate:"2024-01-01",firstAirDate:"2024-01-01"}, ...[4,5].flatMap(status => ["status","status4k"].map(key => ({id:50000 + status*10 + (key === "status4k" ? 1 : 0),title:"Owned excluded",name:"Owned excluded",releaseDate:"2024-01-01",firstAirDate:"2024-01-01",mediaInfo:{[key]:status}}))), { id, name: "Seed excluded", title: "Seed excluded" }, { id: 9001, name: "A recommendation", title: "A recommendation", firstAirDate: "2024-01-01", releaseDate: "2024-01-01" }, { id: 10000 + id, name: `Suggestion ${id}`, title: `Suggestion ${id}`, firstAirDate: "2023-01-01", releaseDate: "2023-01-01" }] }));
  }
  if (url.pathname === "/api/v1/request" && req.method === "GET") {
    if (url.searchParams.has("requestedBy")) { assert.ok(["4","5","6"].includes(url.searchParams.get("requestedBy"))); return res.end(JSON.stringify({ results: [{ id: 99, type: "movie", requestedBy: { id: Number(url.searchParams.get("requestedBy")), displayName: "Sample viewer" }, media: { mediaType: "movie", tmdbId: 9001 } }] })); }
    if (req.headers["x-api-user"]) assert.equal(req.headers["x-api-user"], "4");
    return res.end(
      JSON.stringify({
        results: [
          {
            id: 1,
            status: 2,
            createdAt: "2026-10-06T10:00:00Z",
            type: "movie",
            requestedBy: {
              displayName: "Sample viewer",
              email: "private@example.test",
            },
            media: { mediaType: "movie", tmdbId: 9001, status: 3 },
          },
          {
            id: 2,
            status: 1,
            type: "movie",
            requestedBy: {
              displayName: "Another viewer",
              email: "other-private@example.test",
            },
            media: { mediaType: "movie", tmdbId: 9001, status: 2 },
          },
        ],
      }),
    );
  }
  if (["/api/v1/movie/9002/ratingscombined","/api/v1/tv/9003/ratings"].includes(url.pathname)) {
    assert.equal(req.headers["x-api-user"], "4");
    assert.equal(req.headers["x-api-key"], "seerr-mock");
    if (url.pathname.includes("9002")) { res.statusCode=503; return res.end(JSON.stringify({error:"ratings unavailable"})); }
    return res.end(JSON.stringify({criticsScore:81,audienceScore:72}));
  }
  if (["/api/v1/movie/9002","/api/v1/tv/9003"].includes(url.pathname)) {
    if (req.headers["x-api-user"]) assert.equal(req.headers["x-api-user"], "4");
    return res.end(JSON.stringify({title:"Fallback Film",name:"Sample Show",networks:[{name:" First Network "},{name:"First Network"},{name:"Other Network"}],status:"Returning Series",firstAirDate:"2025-02-17",originalLanguage:"en",relatedVideos:[{type:"Clip",site:"YouTube",key:"bQ5kbGTkYIY"}]}));
  }
  if (url.pathname === "/api/v1/movie/9001/ratingscombined") {
    assert.equal(req.headers["x-api-user"], "4");
    assert.equal(req.headers["x-api-key"], "seerr-mock");
    return res.end(JSON.stringify({rt:{criticsScore:90,audienceScore:97},imdb:{criticsScore:8}}));
  }
  if (["/api/v1/tv/3670", "/api/v1/tv/342072"].includes(url.pathname)) {
    const id = Number(url.pathname.split("/").at(-1));
    const provider = id === 3670 ? {id:257,name:"fuboTV"} : {id:283,name:"Crunchyroll"};
    return res.end(JSON.stringify({id,networks:[{name:id === 3670 ? "Fox Nation" : "Crunchyroll"}],watchProviders:[{iso_3166_1:"US",flatrate:[provider]}]}));
  }
  if (url.pathname === "/api/v1/movie/9001") {
    assert.ok(!req.headers["x-api-user"] || ["4","5"].includes(req.headers["x-api-user"]));
    assert.equal(req.headers["x-api-key"], "seerr-mock");
    return res.end(
      JSON.stringify({
        id:9001, watchProviders:[{iso_3166_1:"US",flatrate:[{id:8,name:"Netflix"}],buy:[{id:99,name:"Rent store"}]},{iso_3166_1:"GB",flatrate:[{id:16,name:"Outside US"}]}],
        mediaInfo:{status:2,requests:[{requestedBy:{id:1,displayName:"Alex Sample"}},{requestedBy:{id:1,displayName:"Alex Sample"}},{requestedBy:{id:2,username:"Morgan Example"}}]},title: "Requested Film",
        relatedVideos: [
          { type: "Teaser", site: "YouTube", key: "M7lc1UVf-VE" },
          { type: "Clip", site: "YouTube", key: "bQ5kbGTkYIY" },
          { type: "Trailer", site: "YouTube", key: "9qhL2_UxXM0" },
          { type: "Trailer", site: "YouTube", key: "bad key!" },
        ],
        status:"Released", originalLanguage:"en",
        productionCountries:[{iso_3166_1:"US",name:"United States"}],
        releases: {
          results: [
            { iso_3166_1: "US", release_dates: [{ certification: "PG-13", type:3, release_date:"2026-07-31T00:00:00Z" }] },
          ],
        },
        credits: {
          cast: [
            { name: "Alex Sample", order: 0 },
            { name: "Morgan Example", order: 1 },
          ],
        },
        voteAverage: 8.4,
        voteCount: 50,
        posterPath: "/abc.jpg",
        genres: [{ name: "Drama" }],
        productionCompanies: [{ name: "Sample Studio" }],
      }),
    );
  }
  if (url.pathname === "/api/v1/tv/77")
    return res.end(
      JSON.stringify({
        seasons: [
          { seasonNumber: 0, episodeCount: 2 },
          { seasonNumber: 1, episodeCount: 10 },
          { seasonNumber: 2, episodeCount: 8 },
        ],
        mediaInfo: { seasons: [{ seasonNumber: 1, status: 5 }], requests: [] },
      }),
    );
  if (url.pathname === "/api/v1/service/radarr")
    return res.end(JSON.stringify([
      { id: 9, name: "4K", is4k: true, isDefault: false },
      { id: 3, name: "HD", is4k: false, isDefault: true, activeProfileId: 6, activeDirectory: "/movies" },
    ]));
  if (url.pathname === "/api/v1/service/radarr/3")
    return res.end(JSON.stringify({
      server: { id: 3 },
      profiles: [{ id: 5, name: "Any", extra: "x" }, { id: 6, name: "HD" }],
      rootFolders: [{ id: 1, path: "/movies", freeSpace: 100 }, { id: 2, path: "/other", freeSpace: 50 }],
    }));
  if (/^\/api\/v1\/request\/\d+$/.test(url.pathname) && req.method === "GET") {
    const id = Number(url.pathname.split("/").pop());
    assert.equal(req.headers["x-api-key"], "seerr-mock");
    if (id === 1)
      return res.end(JSON.stringify({ id: 1, status: 1, type: "movie", requestedBy: { id: 4, displayName: "Sample viewer" }, media: { mediaType: "movie", tmdbId: 9001 } }));
    if (id === 2)
      return res.end(JSON.stringify({ id: 2, status: 1, type: "movie", requestedBy: { id: 6, displayName: "Another viewer" }, media: { mediaType: "movie", tmdbId: 9001 } }));
    if (id === 3)
      return res.end(JSON.stringify({ id: 3, status: 2, type: "movie", requestedBy: { id: 4, displayName: "Sample viewer" }, media: { mediaType: "movie", tmdbId: 9001 } }));
    res.writeHead(404);
    return res.end("{}");
  }
  if (/^\/api\/v1\/request\/\d+$/.test(url.pathname) && req.method === "DELETE") {
    calls.push({ path: "seerr-request-delete", id: url.pathname.split("/").pop(), actor: req.headers["x-api-user"], apiKey: req.headers["x-api-key"] });
    res.writeHead(204);
    return res.end();
  }
  if (url.pathname === "/api/v1/request" && req.method === "POST") {
    let body = "";
    for await (const chunk of req) body += chunk;
    calls.push({
      path: "seerr-request-body",
      body: JSON.parse(body),
      apiKey: req.headers["x-api-key"],
      actor: req.headers["x-api-user"],
    });
    return res.end(JSON.stringify({ id: 1, status: 1 }));
  }
  if (url.pathname === "/System/Info/Public")
    return res.end(JSON.stringify({ Version: "10.10.0" }));
  if (url.pathname === "/api/v3/system/status")
    return res.end(JSON.stringify({ version: "4.0.0" }));
  if (url.pathname === "/api/v1/status")
    return res.end(JSON.stringify({ version: "2.0.0" }));
  if (url.pathname === "/t/p/w342/abc.jpg") {
    res.setHeader("Content-Type", "image/png");
    return res.end(Buffer.from("89504e470d0a1a0a", "hex"));
  }
  res.writeHead(404);
  res.end("{}");
});
await new Promise((resolve) => service.listen(18740, "127.0.0.1", resolve));
const settingsDir = await mkdtemp(join(tmpdir(), "marquee-live-test-"));
const server = spawn(process.execPath, ["src/server.js"], {
  env: {
    ...process.env,
    PORT: "18739",
    MARQUEE_DATA_DIR: settingsDir,
    DEMO_MODE: "false",
    COOKIE_SECURE: "false",
    JELLYFIN_URL: "http://127.0.0.1:18740",
    SONARR_URL: " 127.0.0.1:18740/// ",
    SONARR_API_KEY: "mock-key",
    RADARR_URL: "",
    JELLYFIN_WEB_URL: "https://jellyfin.example.test",
    RADARR_API_KEY: "",
    SEERR_URL: "http://127.0.0.1:18740",
    SEERR_API_KEY: "seerr-mock",
    TMDB_IMAGE_BASE: "http://127.0.0.1:18740",
  },
  stdio: "ignore",
});
const base = "http://127.0.0.1:18739";
async function signin(username, password = "mock-password") {
  return fetch(`${base}/api/login`, {
    method: "POST",
    headers: { Origin: base, "Content-Type": "application/json" },
    body: JSON.stringify({ username, password }),
  });
}
try {
  for (let i = 0; i < 100; i++) {
    try {
      if ((await fetch(`${base}/api/config`)).ok) break;
    } catch {
      /* starting */
    }
    await new Promise((resolve) => setTimeout(resolve, 25));
  }
  await test("library counts are viewer-scoped, separate kids movies and reject inaccessible selected libraries",async()=>{
    assert.equal((await fetch(`${base}/api/library-stats`)).status,401);
    const alice=(await signin("alice")).headers.get("set-cookie"),bob=(await signin("bob")).headers.get("set-cookie");
    const read=async(cookie,query="")=>(await fetch(`${base}/api/library-stats${query}`,{headers:{Cookie:cookie}})).json();
    const a=await read(alice);assert.deepEqual(a.counts,{movies:1001,kidsMovies:167,tvShows:173,kidsShows:38,episodes:14412,kidsEpisodes:1422});assert.equal(a.kidsLibrary,"kids");assert.equal(a.libraries.length,3);
    const b=await read(bob,"?kidsLibrary=kids");assert.equal(b.selectionUnavailable,true);assert.equal(b.kidsLibrary,"");assert.deepEqual(b.counts,{movies:null,kidsMovies:null,tvShows:null,kidsShows:null,episodes:null,kidsEpisodes:null});
    assert.equal((await fetch(`${base}/api/library-stats?kidsLibrary=${"x".repeat(101)}`,{headers:{Cookie:alice}})).status,400);
  });
  await test("live adapters preserve user identity and season counts without exposing credentials", async () => {
    const first = await signin("alice");
    assert.equal(first.status, 200);
    const cookie = first.headers.get("set-cookie").split(";")[0];
    const result = await fetch(`${base}/api/recent`, {
      headers: { Cookie: cookie },
    });
    const text = await result.text();
    const data = JSON.parse(text);
    assert.equal(data.items.length, 1);
    assert.equal(data.items[0].detail.contentRating, "TV-MA");
    assert.equal(data.items[0].title, "alice private series");
    assert.equal(
      data.items[0].subtitle,
      "Season 2 / 4 Episodes · Episode 1: <script>alert(1)</script>",
    );
    assert.match(
      data.items[0].link,
      /^https:\/\/jellyfin\.example\.test\/web\/index\.html#!\/details\?id=episode-1/,
    );
    assert.equal(text.includes("token-alice"), false);
    assert.equal(text.includes("mock-key"), false);
    const second = await signin("bob");
    const cookie2 = second.headers.get("set-cookie").split(";")[0];
    const bob = await (
      await fetch(`${base}/api/recent`, { headers: { Cookie: cookie2 } })
    ).json();
    assert.equal(bob.items[0].title, "bob private series");
    const calendar = await (
      await fetch(`${base}/api/calendar?start=2026-10-01&end=2026-11-01`, {
        headers: { Cookie: cookie },
      })
    ).json();
    assert.equal(calendar.events[0].title, "Demo show");
    assert.equal(calendar.events[0].status, "available");
    assert.equal(calendar.events[0].monitored, true);
    assert.equal(calendar.warnings.length, 1);
    assert.equal(
      (
        await fetch(`${base}/api/image/series-bob`, {
          headers: { Cookie: cookie },
        })
      ).status,
      404,
    );
    assert.equal(
      (
        await fetch(`${base}/api/calendar?start=invalid&end=bad`, {
          headers: { Cookie: cookie },
        })
      ).status,
      400,
    );
    await fetch(`${base}/api/logout`, {
      method: "POST",
      headers: {
        Origin: base,
        Cookie: cookie,
        "Content-Type": "application/json",
      },
      body: "{}",
    });
    assert.equal(
      (await fetch(`${base}/api/me`, { headers: { Cookie: cookie } })).status,
      401,
    );
    assert.equal(
      (await fetch(`${base}/api/me`, { headers: { Cookie: cookie2 } })).status,
      200,
    );
  });
  await test("jellyfin poster proxy caches tagged artwork immutably and revalidates without an upstream fetch", async () => {
    const cookie = (await signin("alice")).headers.get("set-cookie").split(";")[0];
    const me = await (
      await fetch(`${base}/api/me`, { headers: { Cookie: cookie } })
    ).json();
    assert.match(me.imageKey, /^[a-f0-9]{32}$/);
    const recent = await (
      await fetch(`${base}/api/recent`, { headers: { Cookie: cookie } })
    ).json();
    assert.equal(recent.items[0].image, true);
    assert.equal(recent.items[0].imageTag, "tag-series-1");
    const url = `${base}/api/image/series-alice?k=${me.imageKey}&v=tag-series-1`;
    const tagged = await fetch(url, { headers: { Cookie: cookie } });
    assert.equal(tagged.status, 200);
    assert.equal(tagged.headers.get("content-type"), "image/jpeg");
    assert.equal(
      tagged.headers.get("cache-control"),
      "private, max-age=31536000, immutable",
    );
    assert.equal(tagged.headers.get("etag"), '"series-alice-Primary-tag-series-1"');
    await tagged.arrayBuffer();
    const hits = imageHits.length;
    const revalidate = await fetch(url, {
      headers: { Cookie: cookie, "If-None-Match": '"series-alice-Primary-tag-series-1"' },
    });
    assert.equal(revalidate.status, 304);
    assert.equal(
      revalidate.headers.get("cache-control"),
      "private, max-age=31536000, immutable",
    );
    assert.equal(imageHits.length, hits);
    // A tag the session was never told about (stale or invented) gets bytes
    // with no-store, never immutable caching.
    const staleTag = await fetch(`${base}/api/image/series-alice?k=${me.imageKey}&v=zzz999`, {
      headers: { Cookie: cookie },
    });
    assert.equal(staleTag.status, 200);
    assert.equal(staleTag.headers.get("cache-control"), "no-store");
    assert.notEqual(staleTag.headers.get("etag"), '"series-alice-Primary-zzz999"');
    await staleTag.arrayBuffer();
    const untagged = await fetch(`${base}/api/image/series-alice?k=${me.imageKey}`, {
      headers: { Cookie: cookie },
    });
    assert.equal(untagged.status, 200);
    assert.equal(untagged.headers.get("cache-control"), "no-store");
    await untagged.arrayBuffer();
    // No per-login key, no artwork - even with a valid tag.
    assert.equal(
      (await fetch(`${base}/api/image/series-alice?v=tag-series-1`, { headers: { Cookie: cookie } })).status,
      404,
    );
    // Another account cannot reuse this account's exact cached URL.
    const cookie2 = (await signin("bob")).headers.get("set-cookie").split(";")[0];
    const me2 = await (
      await fetch(`${base}/api/me`, { headers: { Cookie: cookie2 } })
    ).json();
    assert.notEqual(me2.imageKey, me.imageKey);
    assert.equal((await fetch(url, { headers: { Cookie: cookie2 } })).status, 404);
    assert.equal(
      (
        await fetch(`${base}/api/image/series-alice?k=${me2.imageKey}&v=tag-series-1`, {
          headers: { Cookie: cookie2 },
        })
      ).status,
      404,
    );
  });
  await test("seerr search, request allowlist, image proxy, and requests list", async () => {
    const login = await signin("alice");
    const cookie = login.headers.get("set-cookie").split(";")[0];
    const me = await (
      await fetch(`${base}/api/me`, { headers: { Cookie: cookie } })
    ).json();
    assert.equal(me.canRequest, true);
    const search = await (
      await fetch(`${base}/api/seerr/search?query=signal`, {
        headers: { Cookie: cookie },
      })
    ).json();
    // The literal match, then the studio's movies (the duplicate id is dropped).
    assert.deepEqual(search.results.map((r) => r.id), [7, 880]);
    assert.equal(search.results[0].title, "<b>Signal</b>");
    assert.equal(search.results[0].poster, "/abc.jpg");
    assert.equal(
      (
        await fetch(`${base}/api/seerr/search?query=${"x".repeat(121)}`, {
          headers: { Cookie: cookie },
        })
      ).status,
      400,
    );
    assert.equal(
      (
        await fetch(`${base}/api/seerr/search?query=ok&page=0`, {
          headers: { Cookie: cookie },
        })
      ).status,
      400,
    );
    const refused = await fetch(`${base}/api/seerr/search?query=forbidden`, {
      headers: { Cookie: cookie },
    });
    assert.equal(refused.status, 403);
    assert.match((await refused.json()).error, /refused this account \(HTTP 403\)/);
    assert.equal(
      (await fetch(`${base}/api/seerr/search?query=${encodeURIComponent("  karla  and the ")}`, { headers: { Cookie: cookie } })).status,
      200,
    );
    const person = await (await fetch(`${base}/api/seerr/search?query=jane%20star`, { headers: { Cookie: cookie } })).json();
    assert.deepEqual(person.results.map((r) => r.id), [901, 900]);
    const flaky = await fetch(`${base}/api/seerr/search?query=flaky`, {
      headers: { Cookie: cookie },
    });
    assert.equal(flaky.status, 200);
    assert.ok(globalThis.__flaky >= 2);
    const img = await fetch(
      `${base}/api/seerr/image?path=${encodeURIComponent("/abc.jpg")}`,
      { headers: { Cookie: cookie } },
    );
    assert.equal(img.status, 200);
    assert.match(img.headers.get("content-type"), /image\/png/);
    assert.equal(
      (
        await fetch(
          `${base}/api/seerr/image?path=${encodeURIComponent("/../secret")}`,
          { headers: { Cookie: cookie } },
        )
      ).status,
      400,
    );
    const requests = await (
      await fetch(`${base}/api/seerr/requests`, { headers: { Cookie: cookie } })
    ).json();
    assert.equal(requests.requests[0].title, "Requested Film");
    assert.equal(requests.requests[0].status, 2);
    assert.equal(requests.viewAllRequests,true);
    const restrictedRequests=await (await fetch(`${base}/api/seerr/requests`,{headers:{Cookie:(await signin("bob")).headers.get("set-cookie")}})).json();assert.equal(restrictedRequests.viewAllRequests,true);assert.deepEqual(restrictedRequests.requests.map(r=>r.requestedBy),["Sample viewer","Another viewer"]);assert.ok(!JSON.stringify(restrictedRequests).includes("private@example.test"));
    assert.equal(requests.requests[0].requestedBy, "Sample viewer");
    assert.equal(requests.requests[1].requestedBy, "Another viewer");
    assert.equal(
      JSON.stringify(requests).includes("other-private@example.test"),
      false,
    );
    assert.equal(
      JSON.stringify(requests).includes("private@example.test"),
      false,
    );
    const req = await fetch(`${base}/api/seerr/request`, {
      method: "POST",
      headers: {
        Origin: base,
        "Content-Type": "application/json",
        Cookie: cookie,
      },
      body: JSON.stringify({ mediaType: "movie", mediaId: 7 }),
    });
    assert.equal(req.status, 200);
    const sent = calls.find((c) => c.path === "seerr-request-body");
    assert.deepEqual(sent.body, { mediaType: "movie", mediaId: 7 });
    assert.equal(sent.apiKey, "seerr-mock");
    assert.equal(sent.actor, "4");
    const postReq = (c, body) =>
      fetch(`${base}/api/seerr/request`, {
        method: "POST",
        headers: { Origin: base, "Content-Type": "application/json", Cookie: c },
        body: JSON.stringify(body),
      });
    const optsUrl = `${base}/api/seerr/request-options?mediaType=`;
    const tvOpts = await (await fetch(`${optsUrl}tv&mediaId=77`, { headers: { Cookie: cookie } })).json();
    assert.deepEqual(tvOpts.seasons, [
      { number: 1, episodes: 10, status: 5 },
      { number: 2, episodes: 8, status: 0 },
    ]);
    const movieOpts = await (await fetch(`${optsUrl}movie&mediaId=7`, { headers: { Cookie: cookie } })).json();
    if (me.requestAccess.advanced) {
      assert.deepEqual(movieOpts.advanced.profiles, [{ id: 5, name: "Any" }, { id: 6, name: "HD" }]);
      assert.equal(movieOpts.advanced.serverId, 3);
      assert.equal(movieOpts.advanced.defaultProfileId, 6);
      assert.equal(movieOpts.advanced.defaultRootFolder, "/movies");
      assert.equal((await postReq(cookie, { mediaType: "movie", mediaId: 7, profileId: 99, serverId: 3 })).status, 400);
      assert.equal((await postReq(cookie, { mediaType: "movie", mediaId: 7, profileId: 5, serverId: 3, rootFolder: "/other" })).status, 200);
      const last = calls.filter((c) => c.path === "seerr-request-body").pop();
      assert.deepEqual(last.body, { mediaType: "movie", mediaId: 7, serverId: 3, profileId: 5, rootFolder: "/other" });
    } else {
      assert.equal(movieOpts.advanced, null);
      assert.equal((await postReq(cookie, { mediaType: "movie", mediaId: 7, profileId: 5 })).status, 403);
    }
    assert.equal((await postReq(cookie, { mediaType: "tv", mediaId: 77, seasons: [] })).status, 400);
    assert.equal((await postReq(cookie, { mediaType: "movie", mediaId: 7, seasons: [1] })).status, 400);
    assert.equal((await postReq(cookie, { mediaType: "tv", mediaId: 77, seasons: [2, 2] })).status, 200);
    assert.deepEqual(calls.filter((c) => c.path === "seerr-request-body").pop().body, { mediaType: "tv", mediaId: 77, seasons: [2] });
    const bobLogin = await signin("bob");
    const bobCookie = bobLogin.headers.get("set-cookie").split(";")[0];
    const bobMe = await (
      await fetch(`${base}/api/me`, { headers: { Cookie: bobCookie } })
    ).json();
    assert.equal(bobMe.canRequest, false);
    const bobReq = await fetch(`${base}/api/seerr/request`, {
      method: "POST",
      headers: {
        Origin: base,
        "Content-Type": "application/json",
        Cookie: bobCookie,
      },
      body: JSON.stringify({ mediaType: "movie", mediaId: 7 }),
    });
    assert.equal(bobReq.status, 403);
    const bad = await fetch(`${base}/api/seerr/request`, {
      method: "POST",
      headers: {
        Origin: base,
        "Content-Type": "application/json",
        Cookie: cookie,
      },
      body: JSON.stringify({ mediaType: "movie", mediaId: "7" }),
    });
    assert.equal(bad.status, 400);
    const badType = await fetch(`${base}/api/seerr/request`, {
      method: "POST",
      headers: {
        Origin: base,
        "Content-Type": "application/json",
        Cookie: cookie,
      },
      body: JSON.stringify({ mediaType: "person", mediaId: 7 }),
    });
    assert.equal(badType.status, 400);
    // Cancel your own request: pending and yours only, acting as the user.
    const cancel = (c, id) =>
      fetch(`${base}/api/seerr/request/${id}`, {
        method: "DELETE",
        headers: { Origin: base, Cookie: c },
      });
    assert.equal((await cancel(cookie, 1)).status, 200);
    const removed = calls.filter((c) => c.path === "seerr-request-delete");
    assert.equal(removed.length, 1);
    assert.equal(removed[0].id, "1");
    assert.equal(removed[0].actor, "4");
    assert.equal(removed[0].apiKey, "seerr-mock");
    assert.equal((await cancel(cookie, 2)).status, 404);
    assert.equal((await cancel(cookie, 3)).status, 409);
    assert.equal((await cancel(cookie, 9)).status, 404);
    assert.equal((await cancel(cookie, "abc")).status, 400);
    assert.equal(calls.filter((c) => c.path === "seerr-request-delete").length, 1);
    const post = (body) =>
      fetch(`${base}/api/test-connection`, {
        method: "POST",
        headers: {
          Origin: base,
          "Content-Type": "application/json",
          Cookie: cookie,
        },
        body: JSON.stringify(body),
      }).then((r) => ({ status: r.status, body: r.json() }));
    const jellyfin = await post({ service: "jellyfin" });
    assert.deepEqual(await jellyfin.body, { ok: true });
    const sonarr = await post({ service: "sonarr" });
    assert.deepEqual(await sonarr.body, { ok: true });
    const seerr = await post({ service: "seerr" });
    assert.deepEqual(await seerr.body, { ok: true });
    const radarr = await post({ service: "radarr" });
    const radarrBody = await radarr.body;
    assert.equal(radarrBody.ok, false);
    assert.match(radarrBody.error, /not configured/i);
    assert.equal((await post({ service: "nope" })).status, 400);
  });
  await test("only Jellyfin administrators can save the shared display name", async () => {
    const viewer = (await signin("alice")).headers
      .get("set-cookie")
      .split(";")[0];
    const admin = (await signin("admin")).headers
      .get("set-cookie")
      .split(";")[0];
    const update = (cookie, name, origin = base) =>
      fetch(`${base}/api/display-name`, {
        method: "POST",
        headers: {
          Cookie: cookie,
          Origin: origin,
          "Content-Type": "application/json",
        },
        body: JSON.stringify({ name }),
      });
    assert.equal((await update(viewer, "Nope")).status, 403);
    assert.equal(
      (await update(admin, "Safe name", "https://evil.invalid")).status,
      403,
    );
    assert.equal((await update(admin, "<script>bad</script>")).status, 400);
    assert.equal((await update(admin, "x".repeat(41))).status, 400);
    assert.equal((await update(admin, "Movie Room")).status, 200);
    assert.equal(
      (await (await fetch(`${base}/api/config`)).json()).name,
      "Movie Room",
    );
    const stored = JSON.parse(
      await (
        await import("node:fs/promises")
      ).readFile(join(settingsDir, "settings.json"), "utf8"),
    );
    assert.equal(stored.name, "Movie Room");
    assert.equal((await update(admin, "Marquee")).status, 200);
  });

  await test("Seerr maps Jellyfin IDs and enforces media permissions, quotas, and trusted target IDs", async () => {
    const postRequest = (cookie, data) =>
      fetch(`${base}/api/seerr/request`, {
        method: "POST",
        headers: {
          Cookie: cookie,
          Origin: base,
          "Content-Type": "application/json",
        },
        body: JSON.stringify(data),
      });
    const cookieFor = async (name) =>
      (await signin(name)).headers.get("set-cookie").split(";")[0];
    const tv = await cookieFor("tvonly");
    const me = await (
      await fetch(`${base}/api/me`, { headers: { Cookie: tv } })
    ).json();
    assert.equal(me.requestAccess.movie, false);
    assert.equal(me.requestAccess.tv, true);
    assert.equal(
      (await postRequest(tv, { mediaType: "movie", mediaId: 11, userId: 1 }))
        .status,
      403,
    );
    assert.equal(
      (
        await postRequest(tv, {
          mediaType: "tv",
          mediaId: 12,
          userId: 1,
          ignoreQuota: true,
        })
      ).status,
      200,
    );
    const sent = calls.filter((c) => c.path === "seerr-request-body").at(-1);
    assert.deepEqual(sent.body, {
      mediaType: "tv",
      mediaId: 12,
      seasons: "all",
    });
    // The request is made AS the linked Seerr user so Seerr applies that
    // user's own approval rules; a client-supplied userId is ignored.
    assert.equal(sent.actor, "6");
    const missing = await cookieFor("unimported");
    const denied = await postRequest(missing, {
      mediaType: "movie",
      mediaId: 13,
    });
    assert.equal(denied.status, 403);
    assert.match((await denied.json()).error, /import your Jellyfin account/i);
  });
  await test("recent shelf fills 18 distinct cards after bulk episode imports", async () => {
    const login = await signin("bulk-viewer");
    const cookie = login.headers.get("set-cookie").split(";")[0];
    const response = await fetch(`${base}/api/recent`, {
      headers: { Cookie: cookie },
    });
    assert.equal(response.status, 200);
    const data = await response.json();
    assert.equal(data.items.length, 18);
    assert.deepEqual(
      data.items.slice(0, 2).map((i) => i.title),
      ["Imported show 0", "Imported show 1"],
    );
    assert.equal(data.items[2].title, "Older movie 0");
    assert.equal(data.items[17].title, "Older movie 15");
    const pages = calls.filter(
      (c) =>
        c.path === "/Items" &&
        c.query.get("UserId") === "bulk-viewer" &&
        !c.query.has("ParentId"),
    );
    assert.equal(pages.length, 4);
    for (const call of pages)
      assert.match(call.authorization, /token-bulk-viewer/);
  });
  await test("Settings reads connected Jellyfin version without disclosing server info", async () => {
    assert.equal((await fetch(`${base}/api/jellyfin-version`)).status, 401);
    const response = await signin("alice");
    const cookie = response.headers.get("set-cookie").split(";")[0];
    const result = await fetch(`${base}/api/jellyfin-version`, { headers: { Cookie: cookie } });
    assert.deepEqual(await result.json(), { version: "10.10.0", online: true });
  });
  await test("Sonarr status and calendar use the normalized API URL and key", async () => {
    const login = await signin("alice");
    const cookie = login.headers.get("set-cookie").split(";")[0];
    const result = await fetch(`${base}/api/test-connection`, {
      method: "POST",
      headers: {
        Cookie: cookie,
        Origin: base,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({ service: "sonarr" }),
    });
    assert.deepEqual(await result.json(), { ok: true });
    const statusCall = calls.find((c) => c.path === "/api/v3/system/status");
    assert.equal(statusCall.apiKey, "mock-key");
  });
  await test("identity read reuses the short permission cache across page loads", async () => {
    const cookie = (await signin("cache-checker")).headers
      .get("set-cookie")
      .split(";")[0];
    const identityCalls = () =>
      calls.filter(
        (c) =>
          c.path === "/api/v1/user" ||
          /^\/api\/v1\/user\/\d+\/quota$/.test(c.path),
      ).length;
    const before = identityCalls();
    const first = await fetch(`${base}/api/me`, {
      headers: { Cookie: cookie },
    });
    assert.equal(first.status, 200);
    const me = await first.json();
    assert.equal(me.name, "cache-checker");
    assert.equal(me.canRequest, true);
    assert.equal(me.requestAccess.movie, true);
    assert.equal(me.requestAccess.tv, false);
    const afterFirst = identityCalls();
    const second = await fetch(`${base}/api/me`, {
      headers: { Cookie: cookie },
    });
    assert.equal(second.status, 200);
    // First read: one Seerr user-list lookup plus its quota read. The repeat
    // within the cache window adds none, so page loads stop paying for it.
    assert.equal(afterFirst - before, 2);
    assert.equal(identityCalls() - afterFirst, 0);
  });
  await test("HTML points at versioned assets and code files cache immutably", async () => {
    const page = await fetch(`${base}/`);
    assert.equal(page.status, 200);
    assert.equal(
      page.headers.get("cache-control"),
      "public, max-age=0, must-revalidate",
    );
    const html = await page.text();
    assert.match(html, /\/app\.js\?v=[0-9A-Za-z.%-]+/);
    assert.match(html, /\/style\.css\?v=[0-9A-Za-z.%-]+/);
    const etag = page.headers.get("etag");
    assert.ok(etag);
    const revalidate = await fetch(`${base}/`, {
      headers: { "If-None-Match": etag },
    });
    assert.equal(revalidate.status, 304);
    for (const path of ["/app.js", "/app.js?v=0.0.0-test", "/style.css"]) {
      const asset = await fetch(`${base}${path}`);
      assert.equal(asset.status, 200);
      assert.equal(
        asset.headers.get("cache-control"),
        "public, max-age=31536000, immutable",
      );
    }
    // Artwork and icons keep their short cache; API answers stay uncacheable.
    const art = await fetch(`${base}/art/placeholder.svg`);
    assert.equal(art.headers.get("cache-control"), "public, max-age=300");
  });
  await test("recent season number falls back to Jellyfin season metadata, with episode title", async () => {
    const login = await signin("missing-season");
    const cookie = login.headers.get("set-cookie").split(";")[0];
    const data = await (
      await fetch(`${base}/api/recent`, { headers: { Cookie: cookie } })
    ).json();
    assert.match(
      data.items[0].subtitle,
      /^Season 1 \/ 4 Episodes · Episode 1:/,
    );
  });
  await test("popular lists use linked Seerr user and return ten titles per type with availability", async () => {
    const login = await signin("alice");
    const cookie = login.headers.get("set-cookie").split(";")[0];
    const response = await fetch(`${base}/api/seerr/popular`, {
      headers: { Cookie: cookie },
    });
    assert.equal(response.status, 200);
    const data = await response.json();
    assert.equal(data.movies.length, 10);
    assert.equal(data.tv.length, 10);
    assert.equal(data.movies[0].availability, 5);
    assert.equal(data.tv[1].requested, true);
    assert.equal(data.tv[0].mediaType, "tv");
    assert.equal(data.tv[0].title, "Popular 16");
    assert.equal(data.tv[4].title, "Popular 16");
    assert.equal(new Set(data.tv.map((item) => item.id)).size, 10);
    assert.equal(
      (
        await fetch(`${base}/api/calendar-image/arbitrary`, {
          headers: { Cookie: cookie },
        })
      ).status,
      404,
    );
  });
  await test("calendar images use Sonarr cached covers with its server key", async () => {
    const login = await signin("alice");
    const cookie = login.headers.get("set-cookie").split(";")[0];
    const data = await (
      await fetch(`${base}/api/calendar?start=2026-10-01&end=2026-10-31`, {
        headers: { Cookie: cookie },
      })
    ).json();
    assert.equal(data.events[0].backdrop, "/api/calendar-image/tv-1");
    assert.equal(data.events[0].poster, "/api/calendar-image/tv-1-poster");
    assert.equal(
      (
        await fetch(`${base}${data.events[0].poster}`, {
          headers: { Cookie: cookie },
        })
      ).status,
      200,
    );
    const image = await fetch(`${base}${data.events[0].backdrop}`, {
      headers: { Cookie: cookie },
    });
    assert.equal(image.status, 200);
    assert.match(image.headers.get("content-type"), /image/);
  });
  await test("recent card and deep link use the same physical episode, never missing metadata", async () => {
    const login = await signin("physical-viewer");
    const cookie = login.headers.get("set-cookie").split(";")[0];
    const data = await (
      await fetch(`${base}/api/recent`, { headers: { Cookie: cookie } })
    ).json();
    assert.equal(data.items.length, 1);
    assert.match(data.items[0].subtitle, /Episode 4: Actual new episode/);
    assert.match(data.items[0].link, /id=physical-episode$/);
    assert.equal(data.items[0].detail.overview, "Synthetic overview");
    assert.equal(data.items[0].detail.runtime, 42);
    assert.equal(data.items[0].detail.episodeAirDate, "2026-10-08T00:00:00Z");
    assert.deepEqual(data.items[0].detail.genres, ["Adventure"]);
    assert.equal(data.items[0].detail.network, "Example Network");
    assert.equal(JSON.stringify(data).includes("virtual-future"), false);
  });
  await test("calendar proxy rejects forged artwork hosts and isolates image maps by session", async () => {
    const a = await signin("alice");
    const cookieA = a.headers.get("set-cookie").split(";")[0];
    const b = await signin("bob");
    const cookieB = b.headers.get("set-cookie").split(";")[0];
    for (const art of [
      "http://127.0.0.1/secret",
      "https://image.tmdb.org.evil.invalid/x.jpg",
      "https://image.tmdb.org@evil.invalid/x.jpg",
      "https://image.tmdb.org:444/x.jpg",
      "https://user:pass@image.tmdb.org/x.jpg",
      "https://evil.invalid/x.jpg",
    ]) {
      maliciousArtwork = art;
      const data = await (
        await fetch(`${base}/api/calendar?start=2026-10-01&end=2026-10-31`, {
          headers: { Cookie: cookieA },
        })
      ).json();
      assert.equal(data.events[0].backdrop, null, art);
      assert.equal(
        (
          await fetch(`${base}/api/calendar-image/tv-1`, {
            headers: { Cookie: cookieA },
          })
        ).status,
        404,
      );
    }
    maliciousArtwork = null;
    await fetch(`${base}/api/calendar?start=2026-10-01&end=2026-10-31`, {
      headers: { Cookie: cookieA },
    });
    assert.equal(
      (
        await fetch(`${base}/api/calendar-image/tv-1`, {
          headers: { Cookie: cookieB },
        })
      ).status,
      404,
    );
  });
  await test("popular details read metadata as linked user", async () => {
    const login = await signin("alice");
    const cookie = login.headers.get("set-cookie").split(";")[0];
    const data = await (
      await fetch(`${base}/api/seerr/details/movie/9001`, {
        headers: { Cookie: cookie },
      })
    ).json();
    assert.equal(data.title, "Requested Film");
    assert.equal(data.subtitle, "Movie");
    assert.deepEqual(data.facts.scores,{critics:90,audience:97,imdb:8,tmdb:84});
    assert.equal(data.facts.status,"Released");
    assert.equal(data.facts.originalLanguage,"en");
    assert.equal(data.facts.productionCountries[0].name,"United States");
    assert.equal(data.facts.releases[0].date,"2026-07-31");
    assert.equal(data.contentRating, "PG-13");
    assert.deepEqual(data.facts.requestedBy,["Alex Sample","Morgan Example"]);
    assert.deepEqual(data.cast, ["Alex Sample", "Morgan Example"]);
    assert.deepEqual(data.rating, { value: 8.4, source: "TMDB" });
    assert.deepEqual(data.genres, ["Drama"]);
    assert.equal(data.network, "Sample Studio");
    assert.equal(data.backdrop, "/api/seerr/image?path=%2Fabc.jpg");
    assert.equal(data.trailer, "9qhL2_UxXM0");
  });
  await test("optional movie ratings failure and TV ratings keep detail usable",async()=>{
    const cookie=(await signin("alice")).headers.get("set-cookie").split(";")[0];
    const get=async path=>{const response=await fetch(`${base}/api/seerr/details/${path}`,{headers:{Cookie:cookie}});assert.equal(response.status,200);return response.json();};
    const movie=await get("movie/9002");
    assert.equal(movie.title,"Fallback Film");assert.deepEqual(movie.facts.requestedBy,[]);
    assert.equal(movie.trailer, null);
    assert.deepEqual(movie.facts.scores,{critics:null,audience:null,imdb:null,tmdb:null});
    const tv=await get("tv/9003");
    assert.equal(tv.network,"First Network");
    assert.deepEqual(tv.facts.scores,{critics:81,audience:72,imdb:null,tmdb:null});
    assert.deepEqual(tv.facts.releases,[{type:"First aired",date:"2025-02-17",region:null}]);
  });
  await test("accessibility preference is isolated by user and validates writes", async () => {
    const alice = (await signin("alice")).headers.get("set-cookie");
    const bob = (await signin("bob")).headers.get("set-cookie");
    const read = async (cookie) =>
      (
        await fetch(`${base}/api/accessibility-settings`, {
          headers: { Cookie: cookie },
        })
      ).json();
    assert.deepEqual(await read(alice), { colorblind: false });
    assert.equal(
      (
        await fetch(`${base}/api/accessibility-settings`, {
          method: "POST",
          headers: {
            Origin: base,
            Cookie: alice,
            "Content-Type": "application/json",
          },
          body: JSON.stringify({ colorblind: true }),
        })
      ).status,
      200,
    );
    assert.deepEqual(await read(alice), { colorblind: true });
    assert.deepEqual(await read(bob), { colorblind: false });
    assert.deepEqual(
      await read((await signin("alice")).headers.get("set-cookie")),
      { colorblind: true },
    );
    assert.equal(
      (
        await fetch(`${base}/api/accessibility-settings`, {
          method: "POST",
          headers: {
            Origin: base,
            Cookie: bob,
            "Content-Type": "application/json",
          },
          body: JSON.stringify({ colorblind: "true" }),
        })
      ).status,
      400,
    );
  });
  await test("recent shelf tolerates count failures and rejected Jellyfin tokens require a clear sign-in", async () => {
    const countCookie = (await signin("count-failure-viewer")).headers.get("set-cookie");
    const shelf = await fetch(`${base}/api/recent`, { headers: { Cookie: countCookie } });
    assert.equal(shelf.status, 200);
    assert.ok((await shelf.json()).items.length > 0);
    const revoked = (await signin("revoked-viewer")).headers.get("set-cookie");
    const denied = await fetch(`${base}/api/recent`, { headers: { Cookie: revoked } });
    assert.equal(denied.status, 401);
    assert.match((await denied.json()).error, /Jellyfin ended this sign-in/);
    assert.equal((await fetch(`${base}/api/me`, { headers: { Cookie: revoked } })).status, 401);
  });
  await test("sign-ins use separate Jellyfin device identities", async () => {
    const start = authDeviceIds.length;
    await signin("alice"); await signin("alice");
    assert.equal(new Set(authDeviceIds.slice(start)).size, 2);
    assert.ok(authDeviceIds.slice(start).every(id => id.startsWith("marquee-")));
  });
  await test("missing TMDB key returns a clean setup response only to signed-in users", async () => {
    assert.equal((await fetch(`${base}/api/in-theaters`)).status, 401);
    const cookie = (await signin("alice")).headers.get("set-cookie");
    const response = await fetch(`${base}/api/in-theaters`, { headers: { Cookie: cookie } });
    assert.equal(response.status, 503);
    assert.deepEqual(await response.json(), { error: "In theaters needs a TMDB API key in the server settings." });
  });
  await test("library service browsing uses the signed-in viewer, honours pages and excludes virtual titles", async () => {
    assert.equal((await fetch(`${base}/api/library-services`)).status,401);
    const cookieFor = async user => (await signin(user)).headers.get("set-cookie");
    const read = (cookie,start=0) => fetch(`${base}/api/library-services?start=${start}`,{headers:{Cookie:cookie}});
    const alice = await cookieFor("alice"), bob = await cookieFor("bob");
    const first = await (await read(alice)).json();
    assert.deepEqual(first.items.map(({id,tmdbId})=>[id,tmdbId]),[["alice-tv",9003]]);
    assert.equal(first.next,2);
    const next = await (await read(alice,first.next)).json();
    assert.deepEqual(next.items.map(x=>x.id),["alice-movie"]);
    assert.equal(next.next,null);
    assert.deepEqual((await (await read(bob)).json()).items.map(x=>x.id),["bob-tv"]);
    assert.equal((await read(alice,-1)).status,400);
  });

  await test("streaming API requires sign-in and returns only bounded subscription metadata", async () => {
    assert.equal((await fetch(`${base}/api/streaming?titles=movie:9001`)).status,401);
    const cookie = (await signin("alice")).headers.get("set-cookie");
    const get = query => fetch(`${base}/api/streaming?${query}`, { headers: { Cookie:cookie } });
    assert.equal((await get("titles=person:7")).status,400);
    const before = calls.filter(c=>c.path === "/api/v1/movie/9001").length;
    const body = await (await get("titles=movie:9001,movie:9001,tv:9003&library=stream-fixture,series-alice")).json();
    assert.deepEqual(body, {region:"US",titles:{"movie:9001":[{id:8,name:"Netflix"}],"tv:9003":null,"library:stream-fixture":[{id:8,name:"Netflix"}],"library:series-alice":null},networks:{}});
    await get("titles=movie:9001");
    const bob = (await signin("bob")).headers.get("set-cookie");
    const denied = await (await fetch(`${base}/api/streaming?library=stream-fixture`, { headers: { Cookie:bob } })).json();
    assert.deepEqual(denied.titles, {"library:stream-fixture":null});
    assert.equal(calls.filter(c=>c.path === "/api/v1/movie/9001").length,before+1);
  });

  await test("series lookup yields original outlets separately from current providers", async () => {
    const cookie = (await signin("alice")).headers.get("set-cookie");
    const result = await fetch(`${base}/api/streaming?library=cops-parent,monster-parent`, {headers:{Cookie:cookie}});
    assert.equal(result.status,200);
    assert.deepEqual(await result.json(),{region:"US",titles:{"library:cops-parent":[{id:257,name:"fuboTV"}],"library:monster-parent":[{id:283,name:"Crunchyroll"}]},networks:{"library:cops-parent":"Fox","library:monster-parent":"Netflix"}});
  });

  await test("verified TVDB-only parents and Seerr failures still yield premiere outlets", async () => {
    const query = `${base}/api/streaming?library=monster-tvdb,octonauts-tvdb,octonauts-tmdb`;
    const get = async who => (await fetch(query,{headers:{Cookie:(await signin(who)).headers.get("set-cookie")}})).json();
    const titles = {"library:monster-tvdb":null,"library:octonauts-tvdb":null,"library:octonauts-tmdb":null};
    assert.deepEqual(await get("alice"),{region:"US",titles,networks:{"library:monster-tvdb":"Netflix","library:octonauts-tvdb":"Netflix","library:octonauts-tmdb":"Netflix"}});
    assert.deepEqual(await get("bob"),{region:"US",titles,networks:{}});
  });

  await test("personal shelves, watchlist and synced display preferences stay account scoped", async () => {
    const alice = (await signin("alice")).headers.get("set-cookie");
    const bob = (await signin("bob")).headers.get("set-cookie");
    const get = async (path, cookie) => (await fetch(`${base}${path}`, { headers: { Cookie: cookie } })).json();
    const post = async (path, cookie, body) => fetch(`${base}${path}`, { method: "POST", headers: { Origin: base, Cookie: cookie, "Content-Type": "application/json" }, body: JSON.stringify(body) });
    for (const kind of ["continueWatching", "nextUp"]) {
      const data = await get(`/api/personal/${kind}`, alice);
      assert.equal(data.items[0].title, "Personal alice");
      assert.equal(data.items[0].subtitle, "S1E2 · The next episode");
      assert.equal(data.items[1].subtitle, kind === "continueWatching" ? "S2E4 · The Wedding" : "2020 · Series");
      if (kind === "continueWatching") { assert.equal(data.items.length,5);assert.equal(data.items.filter(item=>item.subtitle==="S2E4 · The Wedding").length,1);assert.equal(data.items[1].progress, 50); assert.match(data.items[1].link, /great-episode/); }
      assert.equal(data.items[2].subtitle, "S1E3 · Next chapter");
      assert.equal(data.items[3].subtitle, "2026 · Movie");
      assert.equal(data.items[4].subtitle, "2022 · Series");
      assert.equal(data.items[0].progress, 50);
      assert.equal(data.items[0].remaining, 20);
      if (data.items[0].link) assert.match(data.items[0].link, /episode-alice/);
    }
    assert.equal((await fetch(`${base}/api/personal/continueWatching`)).status, 401);
    await post("/api/display-preferences", alice, { search: false, nextUp: true, token: "must-not-store" });
    assert.deepEqual((await get("/api/display-preferences", alice)).preferences, { search: false, nextUp: true });
    assert.equal((await get("/api/display-preferences", bob)).preferences, null);
    assert.deepEqual((await get("/api/display-preferences", (await signin("alice")).headers.get("set-cookie"))).preferences, { search: false, nextUp: true });
    const { withWatched } = await import("../src/adapters.js");
    const oldUrl = process.env.JELLYFIN_URL; process.env.JELLYFIN_URL = `http://127.0.0.1:${service.address().port}`;
    try {
      const titles = [{ title: "Film", mediaType: "movie", id: 9001 }, { title: "Series", mediaType: "tv", id: 7 }, { title: "Same title", mediaType: "movie", id: 100001 }];
      assert.deepEqual((await withWatched({ id: "alice", token: "token-alice" }, titles)).map(t => t.watched), [true, true, null]);
      assert.deepEqual((await withWatched({ id: "bob", token: "token-bob" }, titles)).map(t => t.watched), [false, false, null]);
      const owned = await withWatched({ id: "alice", token: "token-alice" }, titles);
      assert.match(owned[0].playLink, /details\?id=/); assert.equal(owned[2].playLink, null);
    } finally { if (oldUrl === undefined) delete process.env.JELLYFIN_URL; else process.env.JELLYFIN_URL = oldUrl; }
    const callStart = calls.length;
    const watchNext = await get("/api/personal/watchNext",alice);
    assert.deepEqual(watchNext.items.map(i=>i.id),["pick-alice","show-alice"]);
    assert.equal(calls.slice(callStart).filter(c=>c.path === "/Items").length,1);
    assert.ok(!calls.slice(callStart).some(c=>c.path.startsWith("/api/v1") || c.path === "/Shows/NextUp"));
    assert.deepEqual((await get("/api/personal/watchNext",bob)).items.map(i=>i.id),["pick-bob","show-bob"]);
    assert.equal((await fetch(`${base}/api/personal/watchNext`)).status,401);
    const top = await get("/api/personal/topUnwatched", alice);
    assert.deepEqual(top.items.map(i=>i.id), Array.from({length:10},(_,n)=>`top-alice-${n}`));
    assert.ok(top.items.every(i=>i.watched === false && i.detail.mediaType === "movie"));
    assert.equal((await fetch(`${base}/api/personal/topUnwatched`)).status,401);
    const suggestions = await get("/api/recommendations", alice);
    assert.equal(suggestions.seed, "Favorite title");
    assert.deepEqual(suggestions.seeds, ["Favorite title", "Watched 8", "Watched 9", "Watched 10", "Watched 11"]);
    assert.equal(suggestions.items.length, 7);
    assert.ok(!suggestions.items.some(item => item.id >= 50000 || item.mediaType === "movie" && [9001,9003].includes(item.id)));
    assert.ok(suggestions.items.every(item => item.libraryOwned !== true));
    assert.ok(suggestions.items.some(item => item.mediaType === "movie"));
    assert.equal(new Set(suggestions.items.map(item => `${item.mediaType}:${item.id}`)).size, suggestions.items.length);
    assert.ok(!suggestions.items.some(item => [7,8,9,10,11].includes(item.id)));
    assert.ok(suggestions.items.some(item => item.mediaType === "tv" && item.id === 9001));
    assert.deepEqual(await get("/api/recommendations", bob), { seed: null, seeds: [], items: [] });
    const noMetadata = (await get("/api/personal/nextUp", alice)).items[0];
    assert.equal(noMetadata.favoriteId, "series-alice");
    assert.equal((await post("/api/watchlist", alice, { itemId: noMetadata.favoriteId, saved: true })).status, 200);
    await post("/api/watchlist", alice, { itemId: noMetadata.favoriteId, saved: false });
    const before = calls.filter(c => c.path === "/api/v1/request").length;
    assert.equal((await post("/api/watchlist", alice, { itemId: "great-series", saved: true })).status, 200);
    assert.equal((await get("/api/watchlist", alice)).items[0].title, "Favorite title");
    assert.equal((await get("/api/watchlist", alice)).items[0].watched, true);
    const catalog=(await get("/api/watchlist",alice)).items[0];
    const unowned=(await get("/api/seerr/search?query=Signal",alice)).results.find(item=>!item.favoriteId);assert.equal(unowned?.watchKey,undefined);
    assert.ok(catalog.watchKey);assert.equal((await post("/api/watch-later",alice,{key:catalog.watchKey,saved:true})).status,200);
    assert.equal((await post("/api/watch-later",alice,{key:catalog.watchKey,saved:true})).status,200);
    assert.equal((await get("/api/watch-later",alice)).items.length,1);assert.equal((await get("/api/watch-later",bob)).items.length,0);
    assert.equal((await get("/api/watch-later",(await signin("alice")).headers.get("set-cookie"))).items.length,1);
    // A poster added or replaced on Jellyfin after starring still reaches the Watchlist:
    // the saved snapshot's image flag is refreshed from Jellyfin on every load.
    assert.equal((await get("/api/watch-later",alice)).items[0].image,false);
    watchLaterImageTags=true;
    const watchLaterWithArt = (await get("/api/watch-later",alice)).items[0];
    assert.equal(watchLaterWithArt.image,true);
    assert.equal(watchLaterWithArt.imageTag,"tag");
    watchLaterImageTags=false;
    assert.equal((await post("/api/watch-later",bob,{key:catalog.watchKey,saved:true})).status,404);
    assert.equal((await post("/api/watch-later",alice,{key:"tmdb:movie:99999999",saved:true})).status,404);
    assert.equal((await post("/api/watch-later",alice,{key:catalog.watchKey,saved:false})).status,200);
    assert.equal((await get("/api/watch-later",alice)).items.length,0);
    const order = ["watchNext", "calendar", "search", "watchlist", "watchLater", "topUnwatched", "continueWatching", "nextUp", "recent", "leavingSoon", "recommendations", "popular", "inTheaters", "requests"];
    assert.equal((await post("/api/section-order", alice, { order })).status, 200);
    assert.deepEqual((await get("/api/section-order", alice)).order, order);
    assert.notDeepEqual((await get("/api/section-order", bob)).order, order);
    assert.deepEqual((await get("/api/section-order", (await signin("alice")).headers.get("set-cookie"))).order, order);
    assert.equal((await post("/api/section-order", alice, { order: ["calendar", "calendar"] })).status, 400);
    assert.equal((await get("/api/watchlist", bob)).items.length, 0);
    assert.equal((await get("/api/favorite/great-series", alice)).favorite, true);
    assert.equal((await get("/api/favorite/great-series", bob)).favorite, false);
    assert.equal((await post("/api/watchlist", alice, { itemId: "not-a-library-item", saved: true })).status, 502);
    const mine = await get("/api/seerr/requests?mine=true", alice);
    assert.equal(mine.requests.length, 1); assert.equal(mine.requests[0].id, 99);
    assert.equal(calls.filter(c => c.path === "/api/v1/request").length, before + 1);
    await post("/api/watchlist", alice, { itemId: "great-series", saved: false });
    assert.equal((await get("/api/watchlist", alice)).items.length, 0);
  });
  await test("bad passwords are rejected, repeated attempts are limited", async () => {
    for (let i = 0; i < 10; i++)
      assert.equal((await signin("alice", "wrong")).status, 401);
    assert.equal((await signin("alice", "wrong")).status, 429);
  });
} finally {
  server.kill();
  service.close();
  await rm(settingsDir, { recursive: true, force: true });
}
