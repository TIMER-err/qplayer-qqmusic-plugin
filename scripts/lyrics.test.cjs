"use strict";

const assert = require("node:assert/strict");
const fs = require("node:fs");
const {createRequire} = require("node:module");
const {test} = require("node:test");
const vm = require("node:vm");
const manifest = require("../plugin.json");

const entry = require.resolve("../src/main");
const source = fs.readFileSync(entry, "utf8");
const mid = "0000Dso20pNy35";
const track = {mid, id: 1007608, name: "Window Light", title: "Window Light (Live)",
  singer: [{id: 23, name: "Test Artist"}], album: {mid: "album-mid", name: "Blue Rooms"}, interval: 120};
const text = "A little light across the test room";
const qq = {lyric: "[00:01.00]" + text, trans: "[00:01.00]测试房间里的一束光"};
const ttml = '<tt xmlns="http://www.w3.org/ns/ttml"><body><div><p begin="1" end="3">'
  + '<span begin="1" end="2">A little light </span>'
  + '<span begin="2" end="3">across the test room</span></p></div></body></tt>';
const lrcRecord = {trackName: track.title, artistName: track.singer[0].name, albumName: track.album.name,
  duration: 122, syncedLyrics: "[00:02.00]" + text};
const json = (value, status = 200) => ({status, body: JSON.stringify(value)});

function plugin({qqResponse = json(qq), amllById = {}, detail = track, lrclib = json(null, 404),
  better = json(null, 404), attributionSupported = false} = {}) {
  const requests = [];
  const unexpected = [];
  const context = {
    module: {exports: {}}, require: createRequire(entry),
    qplayer: {call: async (method, args) => {
      if (method === "credentials.get") return null;
      if (method !== "http.request") {
        unexpected.push(method);
        throw new Error(method);
      }
      const url = new URL(args.url);
      requests.push({url, headers: args.headers || {}});
      if (manifest.networkDomains.includes(url.hostname)) {
        if (url.hostname === "c.y.qq.com" && url.searchParams.get("songmid") === mid) {
          if (qqResponse instanceof Error) throw qqResponse;
          return qqResponse;
        }
        if (url.hostname === "u.y.qq.com" && JSON.parse(args.body).req_0.param.song_mid === mid) {
          return json({req_0: {data: {track_info: detail}}});
        }
        if (url.hostname === "api.amllhub.bikonoo.com" && url.pathname.startsWith("/api/v1/lyrics/qq-lyrics/")) {
          const id = url.pathname.split("/").pop().slice(0, -5);
          const response = amllById[id];
          if (response instanceof Error) throw response;
          return response || {status: 404, body: ""};
        }
        if (url.origin === "https://lrclib.net" && url.pathname === "/api/get") return lrclib;
        if (url.origin === "https://lrclib.net" && url.pathname === "/api/v2/search") return json([]);
        if (url.origin === "https://api.betterlyrics.org") {
          return url.pathname === "/getLyrics" ? better : json(null, 404);
        }
        if (url.origin === "https://clashgram.org") return json(null, 404);
      }
      unexpected.push(url.href);
      throw new Error(`Unexpected request: ${url}`);
    }}
  };
  vm.runInNewContext(source, context, {filename: entry});
  return {
    requests, unexpected,
    fetch: () => context.module.exports.handlers.lyrics({id: mid, attributionSupported})
  };
}

const asset = (format, value, role = "original") => ({format, role, text: value});
function expectAssets(result, ...assets) {
  assert.deepEqual(JSON.parse(JSON.stringify(result)), {assets});
}

for (const [label, id] of [["MID", mid], ["numeric ID", track.id]]) {
  test(`AMLL word timing wins for a QQ ${label}, without borrowing QQ's translation`, async () => {
    const fake = plugin({amllById: {[id]: {status: 200, body: ttml}}});
    expectAssets(await fake.fetch(), asset("ttml", ttml));
    assert.deepEqual(fake.requests.filter(r => r.url.hostname === "api.amllhub.bikonoo.com")
      .map(r => r.url.pathname), (id === mid ? [mid] : [mid, id]).map(x => `/api/v1/lyrics/qq-lyrics/${x}.ttml`));
    assert.equal(fake.requests.some(r => r.url.hostname === "lrclib.net"), false);
    assert.deepEqual(fake.unexpected, []);
  });
}

for (const [label, response] of [
  ["missing", {status: 404, body: ""}],
  ["malformed", {status: 200, body: ttml.replace("</tt>", "")}],
  ["incomplete", {status: 200, body: '<tt><body><p begin="1" end="3"><span begin="1" end="2">A</span>'
    + '<span begin="2" end="3">little</span></p></body></tt>'}],
  ["offline", new Error("test timeout")]
]) {
  test(`a ${label} AMLL lyric keeps the QQ original and translation`, async () => {
    const fake = plugin({amllById: {[mid]: response}});
    expectAssets(await fake.fetch(), asset("lrc", qq.lyric), asset("lrc", qq.trans, "translation"));
    assert.equal(fake.requests.some(r => r.url.hostname === "clashgram.org"), false);
    assert.deepEqual(fake.unexpected, []);
  });
}

test("cached Better Lyrics word timing upgrades a plain QQ lyric without mixing timelines", async () => {
  const fake = plugin({better: json({ttml}), attributionSupported: true});
  expectAssets(await fake.fetch(), asset("ttml", ttml));
  const lookup = fake.requests.find(r => r.url.origin === "https://api.betterlyrics.org");
  assert.deepEqual(Object.fromEntries(lookup.url.searchParams), {
    s: "Window Light (Live)", a: "Test Artist", al: "Blue Rooms", d: "120"
  });
  assert.equal(Object.keys(lookup.headers).some(name => /cookie|authorization|api-key/i.test(name)), false);
  assert.deepEqual(fake.unexpected, []);
});

test("LRCLIB supplies synced lyrics when neither primary source is usable", async () => {
  const fake = plugin({qqResponse: json({lyric: "untimed text"}), lrclib: json(lrcRecord)});
  expectAssets(await fake.fetch(), asset("lrc", lrcRecord.syncedLyrics));
  const lookup = fake.requests.find(r => r.url.hostname === "lrclib.net" && r.url.pathname === "/api/get");
  assert.deepEqual(Object.fromEntries(lookup.url.searchParams), {
    track_name: "Window Light (Live)", artist_name: "Test Artist", album_name: "Blue Rooms", duration: "120"
  });
  assert.equal(Object.keys(lookup.headers).some(name => /cookie|authorization/i.test(name)), false);
  assert.equal(fake.requests.filter(r => r.url.hostname === "u.y.qq.com").length, 1);
  assert.deepEqual(fake.unexpected, []);
});

for (const [label, change] of [
  ["different recording title", {trackName: track.name}], ["different artist", {artistName: "Another Artist"}],
  ["different album", {albumName: "Blue Rooms Remixes"}], ["different duration", {duration: 123}],
  ["plain text only", {syncedLyrics: null, plainLyrics: text}], ["instrumental", {instrumental: true}]
]) {
  test(`LRCLIB rejects ${label}`, async () => {
    const fake = plugin({qqResponse: json({}), lrclib: json({...lrcRecord, ...change})});
    expectAssets(await fake.fetch());
    assert.equal(fake.requests.filter(r => r.url.hostname === "lrclib.net" && r.url.pathname === "/api/get").length, 1);
    assert.deepEqual(fake.unexpected, []);
  });
}

test("an unavailable metadata lookup never makes an underspecified LRCLIB request", async () => {
  const fake = plugin({qqResponse: json({}), detail: null, lrclib: json(lrcRecord)});
  expectAssets(await fake.fetch());
  assert.equal(fake.requests.some(r => r.url.hostname === "lrclib.net"), false);
  assert.deepEqual(fake.unexpected, []);
});

test("LRCLIB can recover a primary network error but does not mask it on a miss", async () => {
  const error = new Error("QQ network failure");
  const amllById = {[mid]: {status: 503, body: ""}};
  expectAssets(await plugin({qqResponse: error, amllById, lrclib: json(lrcRecord)}).fetch(),
    asset("lrc", lrcRecord.syncedLyrics));
  await assert.rejects(plugin({qqResponse: error, amllById}).fetch(), /QQ network failure/);
});
