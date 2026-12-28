"use strict";

var LASTWAVE = "https://clashgram.org";
var LRCLIB = "https://lrclib.net";
var BETTER = "https://api.betterlyrics.org";
var TOLERANCE = 2000;
var MAX_TEXT = 256 * 1024;
var MAX_LINES = 4096;
var MAX_WORDS = 256;
var XML_CHARS = /[\ud800-\udbff][\udc00-\udfff]|[\ud800-\udfff\u0000-\u0008\u000b\u000c\u000e-\u001f\ufffe\uffff]/g;
var XML_ENTITY = /&(?!amp;|lt;|gt;|quot;|apos;|#\d+;|#x[\da-fA-F]+;)/;
var cooldowns = Object.create(null);
var lrclibTail;

function text(value) {
  return typeof value === "string" ? value : "";
}

function key(value) {
  return text(value).normalize("NFKC").trim().replace(/\s+/g, " ").toLowerCase();
}

function artistKey(value) {
  return key(value).replace(/\s*(?:[,;、]|\s[&/×]\s|\s(?:feat\.?|ft\.?)\s)\s*/g, ",");
}

function validTime(value, limit) {
  return typeof value === "number" && value >= 0 && value <= limit && value % 1 === 0;
}

function matches(song, title, artist, durationMs) {
  return key(song.title) === key(title) && artistKey(song.artist) === artistKey(artist)
    && typeof durationMs === "number" && durationMs > 0 && Math.abs(durationMs - song.durationMs) <= TOLERANCE;
}

function query(params) {
  return Object.keys(params).filter(function (name) { return params[name] !== ""; }).map(function (name) {
    return name + "=" + encodeURIComponent(params[name]);
  }).join("&");
}

function retryAt(headers, now) {
  var names = Object.keys(headers || {});
  for (var i = 0; i < names.length; i++) {
    if (names[i].toLowerCase() !== "retry-after") continue;
    var value = text(headers[names[i]]).trim();
    var timestamp = /^\d+$/.test(value) ? now + Number(value) * 1000 : Date.parse(value);
    if (isFinite(timestamp)) return Math.max(now, timestamp);
  }
  return NaN;
}

function transport(request, userAgent) {
  var headers = {"User-Agent": userAgent, Accept: "application/json"};
  return function (service, path, params) {
    function send() {
      return Promise.resolve().then(function () {
        if (Date.now() < (cooldowns[service] || 0)) return null;
        return request({url: service + path + (params ? "?" + query(params) : ""), method: "GET",
          headers: headers, timeoutMs: 2000, followRedirects: false});
      }).then(function (response) {
        if (!response) return null;
        var status = response.status;
        if (status !== 200) {
          var now = Date.now(), until = retryAt(response.headers, now);
          if (status === 429 || isFinite(until)) {
            if (!isFinite(until)) until = now + 60000;
            if (service === LRCLIB) until += Math.ceil(Math.random() * (until - now) * 0.3);
            cooldowns[service] = Math.max(cooldowns[service] || 0, until);
            return null;
          }
          return {status: status};
        }
        var body = text(response.body), data = null;
        if (body && body.length <= 4 * MAX_TEXT) {
          try { data = JSON.parse(body); } catch (error) {}
        }
        return {status: status, data: data};
      }).catch(function () { return null; });
    }
    if (service !== LRCLIB) return send();
    lrclibTail = lrclibTail ? lrclibTail.then(send) : send();
    return lrclibTail;
  };
}

function source(format, value, rich) {
  return {payload: {assets: [{format: format, role: "original", text: value}]}, rich: rich};
}

function lrc(value, limit) {
  if (!value || value.length > MAX_TEXT) return null;
  var timed = false;
  var stamp = /^\[(\d+):(\d{1,2})(?:[.:](\d{1,3}))?\]/;
  var lines = value.split(/\r\n|\r|\n/);
  for (var i = 0; i < lines.length; i++) {
    var line = lines[i].trim(), first = true, match;
    while ((match = stamp.exec(line))) {
      var second = Number(match[2]);
      var time = Number(match[1]) * 60000 + second * 1000 + Number(((match[3] || "") + "000").slice(0, 3));
      if (second >= 60 || !validTime(time, limit)) return null;
      line = line.slice(match[0].length);
      first = false;
    }
    if (!first && line.trim()) timed = true;
  }
  return timed ? source("lrc", value, false) : null;
}

function xml(value) {
  return value.replace(XML_CHARS, function (match) { return match.length === 2 ? match : ""; })
    .replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
}

function timing(start, end) {
  return ' begin="' + (start / 1000).toFixed(3) + '" end="' + (end / 1000).toFixed(3) + '"';
}

function chars(value) {
  return value.replace(/\s/g, "").length;
}

function timedText(line, end, limit) {
  var words = line.words, value = line.text, parts = [], cursor = 0, timed = 0, distinct = 0;
  var lastStart = -1, lastEnd = -1;
  for (var i = 0; i < words.length && words.length <= MAX_WORDS; i++) {
    var word = words[i], start = word.start, next = words[i + 1];
    if (!word.text || !validTime(start, limit) || start < line.start || start >= end || start < lastStart) continue;
    var stop = word.end;
    if (stop == null) stop = next && next.start > start && next.start < end ? next.start : end;
    if (!validTime(stop, limit) || stop <= start || stop > end) continue;
    var segment = word.text, index = value.indexOf(segment, cursor);
    if (index < 0) {
      segment = segment.trim();
      index = value.indexOf(segment, cursor);
    }
    if (!segment || index < 0) continue;
    parts.push(xml(value.slice(cursor, index)), '<span' + timing(start, stop) + '>' + xml(segment) + '</span>');
    cursor = index + segment.length;
    var count = chars(segment);
    if (count && (start !== lastStart || stop !== lastEnd)) distinct++;
    timed += count;
    lastStart = start;
    lastEnd = stop;
  }
  if (!parts.length) return {body: '<span' + timing(line.start, end) + '>' + xml(value) + '</span>', timed: 0};
  parts.push(xml(value.slice(cursor)));
  return {body: parts.join(""), timed: distinct > 1 ? timed : 0};
}

function structured(lines, durationMs) {
  if (lines.length > MAX_LINES) return null;
  var limit = durationMs + TOLERANCE, groups = [], total = 0, timed = 0, duet = false;
  for (var i = 0; i < lines.length; i++) {
    var line = lines[i], start = line.start, end = line.end, next = lines[i + 1];
    if (!line.text.trim() || !validTime(start, limit) || start >= limit) continue;
    if (end == null || end === start) {
      end = next && validTime(next.start, limit) && next.start > start && !next.background
        ? next.start : (durationMs > start ? durationMs : limit);
      for (var j = 0; j < line.words.length; j++) {
        var word = line.words[j];
        if (validTime(word.end, limit) && word.end > end) end = word.end;
      }
    }
    if (!validTime(end, limit) || end <= start) continue;
    var value = timedText(line, end, limit), body = value.body;
    if (line.romanized) body += '<span ttm:role="x-roman">' + xml(line.romanized) + '</span>';
    if (line.background && groups.length) {
      groups[groups.length - 1].push('<span ttm:role="x-bg"' + timing(start, end) + '>' + body + '</span>');
    } else {
      var right = line.vocalist === "v2";
      duet = duet || right;
      groups.push(['<p' + timing(start, end) + ' ttm:agent="' + (right ? "v2" : "v1") + '">' + body]);
      total += chars(line.text);
      timed += value.timed;
    }
  }
  if (!total) return null;
  var paragraphs = groups.map(function (group) { return group.join("") + "</p>"; }).join("");
  if (paragraphs.length > MAX_TEXT * 2) return null;
  var head = duet ? '<head><metadata><ttm:agent xml:id="v1" type="person"/>'
    + '<ttm:agent xml:id="v2" type="person"/></metadata></head>' : "";
  return source("ttml", '<tt xmlns="http://www.w3.org/ns/ttml" xmlns:ttm="http://www.w3.org/ns/ttml#metadata">'
    + head + '<body><div>' + paragraphs + '</div></body></tt>', timed >= total * 0.8);
}

function rows(value, yaml) {
  if (!Array.isArray(value) || value.length > MAX_LINES) return [];
  var start = yaml ? "start_ms" : "start", end = yaml ? "end_ms" : "end";
  return value.filter(function (line) { return line && typeof line === "object"; }).map(function (line) {
    var words = Array.isArray(line.words) && line.words.length <= MAX_WORDS
      ? line.words.filter(function (word) { return word && typeof word === "object"; }) : [];
    return {text: text(line.text), start: line[start], end: line[end], background: line.isBg === true,
      vocalist: line.vocalist, romanized: text(line.romanized), words: words.map(function (word) {
        return {text: text(word.text), start: word[start], end: word[end]};
      })};
  });
}

function lastwave(get, song) {
  return get(LASTWAVE, "/v1/lyrics", {title: song.title, artist: song.artist, album: song.album,
    duration_ms: song.durationMs, tolerance: 2}).then(function (response) {
    var record = response && response.data;
    if (!record || !matches(song, record.title, record.artist, record.durationMs)) return [];
    var result = structured(rows(record.lines, false), song.durationMs);
    if (!result) return [];
    result.payload.attribution = {name: "Lastwave Lyrics", url: LASTWAVE + "/"};
    return [result];
  });
}

function lrcMatch(song, record) {
  return record && record.instrumental !== true && typeof record.duration === "number"
    && matches(song, record.trackName || record.name, record.artistName, record.duration * 1000)
    && (!song.album || key(song.album) === key(record.albumName));
}

function lyricsfile(record, song) {
  var value = text(record.lyricsfile);
  if (!value || value.length > MAX_TEXT) return null;
  try {
    var doc = require("./vendor/js-yaml-5.6.1")(value), meta = doc && doc.metadata;
    if (!doc || doc.version !== "1.0" || !meta || meta.instrumental === true
      || typeof meta.title !== "string" || typeof meta.artist !== "string"
      || key(meta.title) !== key(song.title) || artistKey(meta.artist) !== artistKey(song.artist)
      || (meta.duration_ms != null && !matches(song, meta.title, meta.artist, meta.duration_ms))) return null;
    return structured(rows(doc.lines, true), song.durationMs);
  } catch (error) { return null; }
}

function lrcRecord(record, song) {
  if (!lrcMatch(song, record)) return [];
  var line = lrc(text(record.syncedLyrics), song.durationMs + TOLERANCE);
  var word = record.hasWordSync !== false || !line ? lyricsfile(record, song) : null;
  if (word && (word.rich || !line)) return [word];
  return word ? [word, line] : line ? [line] : [];
}

function lrclib(get, song) {
  var params = {track_name: song.title, artist_name: song.artist};
  if (song.durationMs > 3600000) return Promise.resolve([]);
  return get(LRCLIB, "/api/get", {track_name: params.track_name, artist_name: params.artist_name,
    album_name: song.album, duration: song.durationMs / 1000}).then(function (response) {
    if (!response || (response.status !== 200 && response.status !== 404)) return [];
    var record = response.data, base = lrcRecord(record, song);
    if (base.some(function (result) { return result.rich; })) return base;
    return get(LRCLIB, "/api/v2/search", params).then(function (search) {
      var candidates = search && search.data, best = null;
      if (!Array.isArray(candidates)) return base;
      for (var i = 0; i < candidates.length; i++) {
        var candidate = candidates[i];
        if (!lrcMatch(song, candidate) || candidate.hasWordSync !== true
          || !validTime(candidate.id, 9007199254740991) || candidate.id <= 0
          || (record && candidate.id === record.id)) continue;
        if (!best || Math.abs(candidate.duration * 1000 - song.durationMs) < Math.abs(best.duration * 1000 - song.durationMs)) best = candidate;
      }
      if (!best) return base;
      return get(LRCLIB, "/api/get/" + best.id).then(function (detail) {
        return detail && detail.data && detail.data.id === best.id ? base.concat(lrcRecord(detail.data, song)) : base;
      });
    });
  });
}

function qrcEntities(value) {
  var named = {amp: "&", lt: "<", gt: ">", quot: '"', apos: "'"};
  return value.replace(/&(amp|lt|gt|quot|apos|#\d+|#x[\da-fA-F]+);/g, function (entity, name) {
    if (name.charAt(0) !== "#") return named[name];
    var n = name.charAt(1) === "x" ? parseInt(name.slice(2), 16) : Number(name.slice(1));
    if (n > 0x10ffff || (n >= 0xd800 && n <= 0xdfff)) return "\ufffd";
    return String.fromCodePoint(n);
  });
}

function qrc(value, durationMs) {
  if (!value || value.length > MAX_TEXT) return null;
  if (/^\s*</.test(value)) {
    var envelope = /<Lyric_1\b[^<>]*?\sLyricContent\s*=\s*(?:"([^"]*)"|'([^']*)')/.exec(value);
    if (!envelope) return null;
    value = qrcEntities(envelope[1] == null ? envelope[2] : envelope[1]);
  }
  var lines = [];
  value.split(/\r\n|\r|\n/).forEach(function (line) {
    var header = /^\s*\[(\d+),(\d+)\]/.exec(line);
    if (!header) return;
    var start = Number(header[1]), length = Number(header[2]), rest = line.slice(header[0].length);
    var token = /\((\d+),(\d+)\)/g, cursor = 0, words = [], parts = [], match;
    while ((match = token.exec(rest))) {
      var prefix = rest.slice(cursor, match.index), at = Number(match[1]), lengthMs = Number(match[2]);
      parts.push(prefix);
      words.push({text: prefix, start: at, end: lengthMs ? at + lengthMs : null});
      cursor = token.lastIndex;
    }
    parts.push(rest.slice(cursor));
    lines.push({text: parts.join(""), start: start, end: length ? start + length : null, words: words});
  });
  return structured(lines, durationMs);
}

function clock(value) {
  if (!/^(?:\d+:){0,2}\d+(?:\.\d+)?$/.test(value)) return NaN;
  return Math.round(value.split(":").reduce(function (seconds, part) { return seconds * 60 + Number(part); }, 0) * 1000);
}

function ttml(value, limit) {
  if (!value || value.length > MAX_TEXT) return null;
  var tokens = /<!--[\s\S]*?-->|<\?xml\s[^<>]*\?>|<!\[CDATA\[[\s\S]*?\]\]>|<\/?[A-Za-z_](?:[^>"'<]|"[^"<]*"|'[^'<]*')*>|[^<]+/g;
  var stack = [], paragraphs = [], match, position = 0, root = false;
  while ((match = tokens.exec(value))) {
    if (position !== match.index) return null;
    position = tokens.lastIndex;
    var token = match[0], parent = stack[stack.length - 1];
    if (token.indexOf("<!--") === 0 || token.indexOf("<?xml") === 0) continue;
    if (token.charAt(0) !== "<" || token.indexOf("<![CDATA[") === 0) {
      var cdata = token.charAt(0) === "<", content = cdata ? token.slice(9, -3) : token;
      if (!cdata && XML_ENTITY.test(content)) return null;
      if (!parent && content.trim()) return null;
      if (parent && parent.line && !parent.sidecar && content.trim()) {
        var count = chars(content);
        parent.line.total += count;
        if (parent.word) {
          parent.line.timed += count;
          parent.line.words[parent.word] = true;
        }
      }
      continue;
    }
    var tag = /^<(\/?)([\w:.-]+)([\s\S]*?)(\/?)>$/.exec(token);
    if (!tag) return null;
    var name = tag[2];
    if (tag[1]) {
      if (!parent || name !== parent.name || tag[3].trim() || tag[4]) return null;
      stack.pop();
      continue;
    }
    if (stack.length >= 32) return null;
    if (!parent) {
      if (root || name !== "tt") return null;
      root = true;
    }
    var attr = /\s+([\w:.-]+)\s*=\s*(?:"([^"]*)"|'([^']*)')/g;
    var pair, offset = 0, attrs = Object.create(null), raw = tag[3];
    while ((pair = attr.exec(raw))) {
      var attrValue = pair[2] == null ? pair[3] : pair[2];
      if (pair.index !== offset || attrs[pair[1]] !== undefined || XML_ENTITY.test(attrValue)) return null;
      attrs[pair[1]] = attrValue;
      offset = attr.lastIndex;
    }
    if (raw.slice(offset).trim()) return null;
    var begin = clock(attrs.begin), end = clock(attrs.end), dur = clock(attrs.dur);
    if ((attrs.begin != null && !validTime(begin, limit)) || (attrs.end != null && !validTime(end, limit))
      || (attrs.dur != null && !validTime(dur, limit)) || end < begin || begin + dur > limit) return null;
    var role = attrs["ttm:role"] || attrs.role || "";
    var frame = {name: name, body: name === "body" || !!(parent && parent.body), line: parent && parent.line,
      word: parent && parent.word, sidecar: /^x-(?:bg|translation|roman)/i.test(role) || !!(parent && parent.sidecar)};
    if (name === "p" && frame.body) {
      frame.line = {total: 0, timed: 0, words: Object.create(null), lineTimed: end > begin};
      paragraphs.push(frame.line);
    }
    if (name === "span" && end > begin) frame.word = begin + ":" + end;
    if (!tag[4]) stack.push(frame);
  }
  if (!root || stack.length || position !== value.length) return null;
  var total = 0, words = 0;
  for (var i = 0; i < paragraphs.length; i++) {
    var line = paragraphs[i], segments = Object.keys(line.words).length;
    if (!line.lineTimed && !segments) continue;
    total += line.total;
    if (segments > 1) words += line.timed;
  }
  return total ? source("ttml", value, words >= total * 0.8) : null;
}

function betterLyrics(get, song) {
  var params = {s: song.title, a: song.artist, al: song.album, d: Math.round(song.durationMs / 1000)};
  var found = [], limit = song.durationMs + TOLERANCE;
  function fallback(response) {
    return response && (response.status === 200 || response.status === 401 || response.status === 404 || response.status === 503);
  }
  return get(BETTER, "/getLyrics", params).then(function (cache) {
    var cached = cache && cache.data && ttml(text(cache.data.ttml), limit);
    if (cached) found.push(cached);
    if ((cached && cached.rich) || !fallback(cache)) return found;
    return get(BETTER, "/qq/getLyrics", params).then(function (qq) {
      var qrcResult = qq && qq.data && qrc(text(qq.data.lyrics), song.durationMs);
      if (qrcResult) found.push(qrcResult);
      if ((qrcResult && qrcResult.rich) || !fallback(qq)) return found;
      return get(BETTER, "/kugou/getLyrics", params).then(function (kg) {
        var line = kg && kg.data && lrc(text(kg.data.lyrics), limit);
        if (line) found.push(line);
        return found;
      });
    });
  });
}

module.exports = function requestPublicLyrics(request, song, attributionSupported, userAgent) {
  if (!song || !key(song.title) || !artistKey(song.artist) || !validTime(song.durationMs, 86400000)
    || song.durationMs <= 0) return Promise.resolve([]);
  var metadata = {title: text(song.title).trim(), artist: text(song.artist).trim(),
    album: text(song.album).trim(), durationMs: song.durationMs};
  var get = transport(request, userAgent || "QPlayer (https://github.com/TIMER-err/qplayer)");
  var services = [lrclib(get, metadata), betterLyrics(get, metadata)];
  if (attributionSupported === true) services.unshift(lastwave(get, metadata));
  return Promise.all(services.map(function (service) { return service.catch(function () { return []; }); }))
    .then(function (results) {
      return [].concat.apply([], results).map(function (result) { return result.payload; });
    });
};
