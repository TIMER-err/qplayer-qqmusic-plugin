"use strict";

const assert = require("node:assert/strict");
const fs = require("node:fs");
const {createRequire} = require("node:module");
const {test} = require("node:test");
const vm = require("node:vm");

const entry = require.resolve("../src/public-lyrics");
const source = fs.readFileSync(entry, "utf8");
const song = {title: "雨の窓 (Live)", artist: "李青 / Zoë", album: "海辺", durationMs: 120000};
const lrclib = "lrclib.net";
const better = "api.betterlyrics.org";
const lastwave = "clashgram.org";
const lineLrc = "[00:01.00]灯の影\n[00:04.00]走る猫";
const baseRecord = {id: 1, trackName: song.title, artistName: "李青、Zoe\u0308", albumName: song.album,
  duration: 120, hasWordSync: false, syncedLyrics: lineLrc};
const wordFile = `version: '1.0'
metadata: {title: '雨の窓 (Live)', artist: '李青; Zoë', album: '海辺', duration_ms: 120000}
lines:
- text: "灯 & <影>"
  start_ms: 1000
  end_ms: 3200
  words:
  - {text: '灯 & ', start_ms: 1000, end_ms: 2000}
  - {text: '<影>', start_ms: 2400}
- text: >-
    走る
    猫
  start_ms: 4000
  words:
  - {text: '走る ', start_ms: 4000, end_ms: 4500}
  - {text: '猫', start_ms: 4600, end_ms: 4950}
plain: |
  灯 & <影>
  走る 猫`;
const json = (value, status = 200, headers) => ({status, headers, body: JSON.stringify(value)});

function fixture(handle) {
  const calls = [];
  let now = Date.UTC(2026, 0, 1);
  const context = {module: {exports: {}}, require: createRequire(entry),
    Date: {now: () => now, parse: Date.parse}, Math: Object.create(Math)};
  context.Math.random = () => 0.5;
  vm.runInNewContext(source, context, {filename: entry});
  return {calls, advance: ms => { now += ms; },
    async fetch(credit, track = song) {
      const result = await context.module.exports(async args => {
        const url = new URL(args.url);
        calls.push({url, args});
        return (await handle(url)) || {status: 404, body: ""};
      }, track, credit, "Fixture/1.0 (https://example.test)");
      return JSON.parse(JSON.stringify(result));
    },
    paths: host => calls.filter(c => c.url.hostname === host).map(c => c.url.pathname)};
}

const asset = (format, text) => ({assets: [{format, role: "original", text}]});

test("Lastwave needs explicit attribution support and matches the recording across release albums", async () => {
  const fake = fixture(url => url.hostname === lastwave ? json({title: "雨の窓 （LIVE）", artist: "李青 feat. Zoe\u0308",
    album: "別の版", durationMs: 122000, lines: [
      {start: 1000, end: 3250, text: "灯 & <影>", vocalist: "v1", words: [
        {text: "灯 & ", start: 1000, end: 1800}, {text: "<影>", start: 2000}]},
      {start: 2120, end: 3200, text: "はぁ", isBg: true},
      {start: 4100, end: 5080, text: "走る猫", vocalist: "v2", romanized: "hashiru <neko>"}
    ]}) : null);
  assert.deepEqual(await fake.fetch("true"), []);
  assert.deepEqual(fake.paths(lastwave), []);
  const [result] = await fake.fetch(true);
  assert.deepEqual(result.attribution, {name: "Lastwave Lyrics", url: "https://clashgram.org/"});
  const [{text}] = result.assets;
  assert.match(text, /<p begin="1.000" end="3.250" ttm:agent="v1"><span begin="1.000" end="1.800">灯 &amp; <\/span><span begin="2.000" end="3.250">&lt;影&gt;<\/span><span ttm:role="x-bg"/);
  assert.match(text, /<p begin="4.100" end="5.080" ttm:agent="v2"><span begin="4.100" end="5.080">走る猫<\/span><span ttm:role="x-roman">hashiru &lt;neko&gt;/);
  const requested = fake.calls.find(c => c.url.hostname === lastwave);
  assert.equal(requested.url.searchParams.get("title"), song.title);
  assert.equal(requested.url.searchParams.get("artist"), song.artist);
  assert.equal(requested.args.headers["User-Agent"], "Fixture/1.0 (https://example.test)");
});

test("unknown or mismatched recordings cannot pass metadata filtering", async () => {
  for (const metadata of [{title: "雨の窓"}, {artist: "李青"}, {durationMs: 0}, {durationMs: 122001}]) {
    const fake = fixture(url => url.hostname === lastwave ? json({title: song.title, artist: song.artist,
      durationMs: song.durationMs, lines: [{text: "走る猫", start: 1000, end: 3000}], ...metadata}) : null);
    assert.deepEqual(await fake.fetch(true), []);
  }
  const fake = fixture(() => { throw new Error("unexpected request"); });
  for (const track of [{...song, title: " "}, {...song, artist: " "}, {...song, durationMs: 0}]) {
    assert.deepEqual(await fake.fetch(true, track), []);
  }
  assert.deepEqual(fake.calls, []);
});

test("LRCLIB checks only the best matching word record and renders YAML without dropping line fallback", async () => {
  const word = {...baseRecord, id: 2, duration: 121.8, hasWordSync: true};
  const fake = fixture(url => {
    if (url.hostname !== lrclib) return null;
    if (url.pathname === "/api/get") return json(baseRecord);
    if (url.pathname === "/api/v2/search") return json([
      {...word, id: 3, trackName: "雨の窓", duration: 120},
      {...word, id: 4, duration: 122.001},
      {...word, id: 5, artistName: "李青", duration: 120},
      {...word, id: 6, albumName: "other album", duration: 120},
      word,
      {...word, id: 7, duration: 118}
    ]);
    if (url.pathname === "/api/get/2") return json({...word, lyricsfile: wordFile});
    throw new Error("unexpected lyric detail");
  });
  const [line, wordResult] = await fake.fetch(false);
  assert.deepEqual(line, asset("lrc", lineLrc));
  assert.equal(wordResult.assets[0].format, "ttml");
  assert.match(wordResult.assets[0].text, /<span begin="1.000" end="2.000">灯 &amp; <\/span><span begin="2.400" end="3.200">&lt;影&gt;<\/span>/);
  assert.match(wordResult.assets[0].text, /<p begin="4.000"[^>]*><span begin="4.000" end="4.500">走る <\/span><span begin="4.600" end="4.950">猫<\/span>/);
  assert.deepEqual(fake.paths(lrclib), ["/api/get", "/api/v2/search", "/api/get/2"]);
});

test("LRCLIB rejects mismatched detail metadata and doesn't guess a different ID", async () => {
  const word = {...baseRecord, id: 2, hasWordSync: true};
  const fake = fixture(url => url.hostname !== lrclib ? null : json(url.pathname === "/api/get" ? baseRecord
    : url.pathname === "/api/v2/search" ? [word, {...word, id: 3}]
      : {...word, albumName: "unknown", lyricsfile: wordFile}));
  assert.deepEqual(await fake.fetch(false), [asset("lrc", lineLrc)]);
  assert.deepEqual(fake.paths(lrclib), ["/api/get", "/api/v2/search", "/api/get/2"]);
});

test("invalid, unbounded or foreign Lyricsfile documents leave stable LRC usable", async () => {
  for (const value of [wordFile + "\nversion: '1.0'", wordFile + "\nignored: !foreign value",
    wordFile + "\ny: &a {x: y}\nz: *a", wordFile + "\nlarge: " + "[".repeat(30) + "1" + "]".repeat(30),
    wordFile + "\n#" + "x".repeat(256 * 1024), wordFile.replace("'1.0'", "'99.0'"),
    wordFile.replace("title: '雨の窓 (Live)'", "title: '雨の窓'"), wordFile + "\n---\nfoo: bar"]) {
    const fake = fixture(url => url.hostname === lrclib && url.pathname === "/api/get"
      ? json({...baseRecord, hasWordSync: true, lyricsfile: value}) : null);
    assert.deepEqual(await fake.fetch(false), [asset("lrc", lineLrc)]);
  }
});

test("a cached Better Lyrics word document keeps both lines and skips provider-specific requests", async () => {
  const ttml = '<?xml version="1.0"?><tt xmlns="http://www.w3.org/ns/ttml"><body><div>'
    + '<p begin="00:00:01.000" end="3.2"><span begin="1" end="2">灯 </span><span begin="2.4" end="3.2">影</span></p>'
    + '<p begin="4" end="5"><span begin="4" end="4.5">走る</span><span begin="4.6" end="5">猫</span></p>'
    + '</div></body></tt>';
  const fake = fixture(url => {
    if (url.hostname === lrclib) throw new Error("network unavailable");
    if (url.hostname === better && url.pathname === "/getLyrics") return json({ttml});
    return null;
  });
  assert.deepEqual(await fake.fetch(false), [asset("ttml", ttml)]);
  assert.deepEqual(fake.paths(better), ["/getLyrics"]);
  assert.deepEqual(fake.paths(lrclib), ["/api/get"]);
  const betterRequest = fake.calls.find(c => c.url.hostname === better);
  assert.deepEqual(Object.fromEntries(betterRequest.url.searchParams), {s: song.title, a: song.artist, al: song.album, d: "120"});
  assert.equal(betterRequest.args.headers["X-API-Key"], undefined);
});

test("a cache-only 401 probes clear-text QQ, preserving QRC gaps and zero-length line timing", async () => {
  const response = '<QrcInfos><LyricInfo><Lyric_1 LyricType="1" LyricContent="[ti:雨の窓]\n'
    + '[1000,2200]灯 &amp;amp; (1000,800)&lt;影&gt;(2400,800)\n'
    + '[4000,0]走る(4000,500)&#x1f408;(4600,350)\n"/></LyricInfo></QrcInfos>';
  const fake = fixture(url => url.hostname !== better ? null : url.pathname === "/getLyrics"
    ? json({error: "API key required"}, 401) : json({lyrics: response}));
  const [result] = await fake.fetch(false);
  assert.match(result.assets[0].text, /<span begin="1.000" end="1.800">灯 &amp;amp; <\/span><span begin="2.400" end="3.200">&lt;影&gt;<\/span>/);
  assert.match(result.assets[0].text, /<span begin="4.000" end="4.500">走る<\/span><span begin="4.600" end="4.950">🐈<\/span>/);
  assert.deepEqual(fake.paths(better), ["/getLyrics", "/qq/getLyrics"]);
});

test("Kugou survives a cache miss, unusable QQ times and invalid or unsafe cached TTML", async () => {
  const good = '<tt><body><div><p begin="1" end="2">影</p></div></body></tt>';
  const invalid = [null, good.replace('end="2"', 'end="0"'), '<!DOCTYPE tt>' + good,
    good.replace('影', '&undeclared;'), good.replace('end="2"', 'end="123"')];
  for (const response of invalid) {
    const fake = fixture(url => {
      if (url.hostname !== better) return null;
      if (url.pathname === "/getLyrics") return response ? json({ttml: response}) : json({}, 401);
      if (url.pathname === "/qq/getLyrics") return json({lyrics: "[200000,240]走る(200000,240)"});
      if (url.pathname === "/kugou/getLyrics") return json({lyrics: lineLrc});
      return null;
    });
    assert.deepEqual(await fake.fetch(false), [asset("lrc", lineLrc)]);
    assert.deepEqual(fake.paths(better), ["/getLyrics", "/qq/getLyrics", "/kugou/getLyrics"]);
  }
});

test("Retry-After blocks all routes on the limited service and LRCLIB adds jitter", async () => {
  let first = true;
  const fake = fixture(url => {
    if (url.hostname === lrclib && first) return {status: 429, headers: {"RETRY-AFTER": "10"}, body: "rate limited"};
    if (url.hostname === better && first) return {status: 503, headers: {"Retry-After": "Thu, 01 Jan 2026 00:00:08 GMT"}};
    if (url.hostname === lrclib && url.pathname === "/api/get") return json(baseRecord);
    return null;
  });
  assert.deepEqual(await fake.fetch(false), []);
  assert.deepEqual(fake.paths(lrclib), ["/api/get"]);
  assert.deepEqual(fake.paths(better), ["/getLyrics"]);
  first = false;
  fake.advance(7999);
  assert.deepEqual(await fake.fetch(false), []);
  assert.equal(fake.calls.length, 2);
  fake.advance(3500);
  assert.deepEqual(await fake.fetch(false), []);
  assert.deepEqual(fake.paths(lrclib), ["/api/get"]);
  assert.deepEqual(fake.paths(better), ["/getLyrics", "/getLyrics", "/qq/getLyrics", "/kugou/getLyrics"]);
  fake.advance(1);
  assert.deepEqual(await fake.fetch(false), [asset("lrc", lineLrc)]);
  assert.deepEqual(fake.paths(lrclib), ["/api/get", "/api/get", "/api/v2/search"]);
});

test("LRCLIB stops queued requests when an in-flight response rate limits the client", async () => {
  let release;
  const limit = new Promise(resolve => { release = resolve; });
  const fake = fixture(url => url.hostname === lrclib ? limit : null);
  const first = fake.fetch(false);
  const queued = fake.fetch(false, {...song, title: "別の窓"});
  await new Promise(resolve => setImmediate(resolve));
  assert.deepEqual(fake.paths(lrclib), ["/api/get"]);
  release({status: 429, headers: {"Retry-After": "10"}});
  assert.deepEqual(await Promise.all([first, queued]), [[], []]);
  assert.deepEqual(fake.paths(lrclib), ["/api/get"]);
});
