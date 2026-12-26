"use strict";

// QQ 音乐源插件：搜索 / 歌曲详情 / 推荐歌单 / 播放地址(Vkey) / 歌词。
// 播放(Vkey)需要登录:QQ 音乐客户端 Cookie 中的 musickey(2026 起匿名 vkey 已收紧)。

var UA_PC = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/134.0.0.0 Safari/537.36";
var UA_MOBILE = "Mozilla/5.0 (iPhone; CPU iPhone OS 9_1 like Mac OS X) AppleWebKit/601.1.46 (KHTML, like Gecko) Version/9.0 Mobile/13B143 Safari/601.1";
var MUSICU = "https://u.y.qq.com/cgi-bin/musicu.fcg";
var SEARCH_HOST = "https://c.y.qq.com";
var STREAM_HOST = "https://ws.stream.qqmusic.qq.com/";
var REF_SEARCH = "https://y.qq.com/portal/search.html";
var REF_BASE = "https://y.qq.com/";
var REF_LYRIC = "https://y.qq.com/portal/player.html";
// QQ 扫码登录(网页 QQ 互联那条老登录链路,ptqrshow/ptqrlogin/oauth2.0):
// ptqrshow 直接返回一张 PNG,二维码内容只存在于图像像素里、response header 和
// cookie 都不会告诉你编的是什么——但这恰恰是网页版一直以来的用法,浏览器就是把
// 这张图原样 <img> 出来，手机 QQ 扫的也是这张图本身，不需要谁"解码"出文本。
// 宿主原先的登录协议只认"插件给一段文本、宿主自己画二维码"这一种模式，所以这条
// 路一直被跳过、退而求其次接了微信扫码；宿主加了 qrImageBase64 之后这里就能把
// 图片原样交给宿主显示了。appid/daid/pt_3rd_aid 是 QQ 音乐网页版登录固定用的
// 三个值，来自多个独立开源实现互相印证(网页 QQ 互联登录不是 QQ 音乐专属的，这
// 三个数字标识的是"QQ 音乐"这个接入方)。
var QQ_APPID = "716027609";
var QQ_DAID = "383";
var QQ_PT_3RD_AID = "100497308";
var PTQRSHOW = "https://ssl.ptlogin2.qq.com/ptqrshow";
var PTQRLOGIN = "https://ssl.ptlogin2.qq.com/ptqrlogin";
var CHECK_SIG = "https://ssl.ptlogin2.graph.qq.com/check_sig";
var OAUTH_AUTHORIZE = "https://graph.qq.com/oauth2.0/authorize";
var REF_XUI = "https://xui.ptlogin2.qq.com/";
var QQ_REDIRECT_URI = "https://y.qq.com/portal/wx_redirect.html?login_type=1&surl=https://y.qq.com/";
var qrcDecrypt = require("./qrc").qrcDecrypt;
// 账号自带的「我喜欢」歌单固定是 201 号目录,红心就是往它里面增删。
var FAV_DIR_ID = 201;
// 一次歌单详情最多取多少首:aiDissInfo 单页上限 1000,再多就分页续拉。
var DISS_PAGE = 500;
var MAX_PLAYLIST_SONGS = 3000;

function call(method, args) { return qplayer.call(method, args || {}); }

function secureUrl(value) {
  value = String(value || "");
  return value.indexOf("http://") === 0 ? "https://" + value.slice(7) : value;
}

// ---- 登录态(credentials:QQ 音乐 Cookie) ------------------------------------

function loadCookies() {
  return call("credentials.get", { key: "cookies" }).then(function (stored) {
    if (!stored) return {};
    try { return JSON.parse(stored); } catch (_) { return {}; }
  });
}

/**
 * 扫码登录拿到的是一份凭据对象而不是 cookie。它必须跟 "cookies" 分开存:
 * musicu() 会把 "cookies" 里的每个键都拼进 Cookie 请求头,
 * refresh_token/loginType 这类字段混进去会污染请求。
 */
function loadSession() {
  return call("credentials.get", { key: "session" }).then(function (stored) {
    if (!stored) return {};
    try { return JSON.parse(stored); } catch (_) { return {}; }
  }, function () { return {}; });
}

function saveSession(value) {
  return call("credentials.put", { key: "session", value: JSON.stringify(value) });
}

function httpGetText(url, referer, ua, timeoutMs) {
  return call("http.request", {
    url: url, method: "GET",
    headers: { "User-Agent": ua || UA_PC, "Referer": referer || REF_BASE },
    timeoutMs: timeoutMs || 15000
  }).then(function (response) {
    if (response.status < 200 || response.status >= 300) throw new Error("HTTP " + response.status);
    return String(response.body || "");
  });
}

function cookieValue(cookies, keys) {
  for (var i = 0; i < keys.length; i++) {
    var v = cookies[keys[i]];
    if (v) return String(v);
  }
  return "";
}

function musicKey(cookies) {
  return cookieValue(cookies, ["musickey", "qm_keyst", "qqmusic_key"]);
}

function musicUin(cookies) {
  var uin = cookieValue(cookies, ["musicid", "uin", "wxuin"]);
  if (!uin) return "0";
  var digits = String(uin).replace(/^[oO]0*/, "");
  return digits ? digits : String(uin);
}

function gtk(key) {
  var h = 5381;
  for (var i = 0; i < key.length; i++) h = (h + ((h << 5) + key.charCodeAt(i))) | 0;
  return h & 0x7fffffff;
}

/** Same shape as gtk() but seeded at 0 — this is the "ptqrtoken" flavour QQ's
 *  ptqrlogin polling expects, derived from the qrsig cookie rather than a skey. */
function hash33(str) {
  var h = 0;
  for (var i = 0; i < str.length; i++) h = (h + ((h << 5) + str.charCodeAt(i))) | 0;
  return h & 0x7fffffff;
}

function uuid4() {
  return "xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx".replace(/[xy]/g, function (c) {
    var r = (Math.random() * 16) | 0;
    var v = c === "x" ? r : (r & 0x3) | 0x8;
    return v.toString(16);
  });
}

/** One named cookie out of the raw Set-Cookie lines http.request hands back. */
function setCookieValue(setCookies, name) {
  for (var i = 0; i < (setCookies || []).length; i++) {
    var first = String(setCookies[i]).split(";")[0];
    var eq = first.indexOf("=");
    if (eq > 0 && first.slice(0, eq).trim() === name) return first.slice(eq + 1).trim();
  }
  return "";
}

/** Every Set-Cookie line joined into one Cookie header, so the next hop in a
 *  redirect chain (which http.request never sees the cookie jar for on its
 *  own — each call is stateless) can present them all at once. */
function cookieHeaderFromSetCookies(setCookies) {
  return (setCookies || []).map(function (line) {
    return String(line).split(";")[0];
  }).join("; ");
}

function formEncode(params) {
  return Object.keys(params).map(function (key) {
    return encodeURIComponent(key) + "=" + encodeURIComponent(String(params[key]));
  }).join("&");
}

/**
 * Low-level GET/POST that returns the whole http.request response (status,
 * headers, setCookies, body, optionally bodyBase64) instead of unwrapping it —
 * the QQ QR login chain needs the redirect Location header and the
 * intermediate cookies that httpGetText/httpPostJson throw away.
 */
function httpRaw(method, url, opts) {
  opts = opts || {};
  var headers = { "User-Agent": opts.ua || UA_PC, "Referer": opts.referer || REF_BASE };
  if (opts.cookie) headers["Cookie"] = opts.cookie;
  if (opts.contentType) headers["Content-Type"] = opts.contentType;
  return call("http.request", {
    url: url, method: method, headers: headers,
    body: opts.body,
    includeBase64: !!opts.base64,
    followRedirects: opts.followRedirects !== false,
    timeoutMs: opts.timeoutMs || 15000
  });
}

// ---- HTTP helpers ----------------------------------------------------------

function httpGetJson(url, referer, ua) {
  return call("http.request", {
    url: url, method: "GET",
    headers: { "User-Agent": ua || UA_MOBILE, "Referer": referer || REF_BASE },
    timeoutMs: 15000
  }).then(function (response) {
    if (response.status < 200 || response.status >= 300) throw new Error("HTTP " + response.status);
    return JSON.parse(response.body || "{}");
  });
}

function httpPostJson(url, body, referer, headers) {
  var all = { "User-Agent": UA_PC, "Content-Type": "application/json", "Referer": referer || REF_BASE };
  if (headers) {
    Object.keys(headers).forEach(function (key) { all[key] = headers[key]; });
  }
  return call("http.request", {
    url: url, method: "POST", headers: all,
    body: typeof body === "string" ? body : JSON.stringify(body),
    timeoutMs: 15000
  }).then(function (response) {
    if (response.status < 200 || response.status >= 300) throw new Error("HTTP " + response.status);
    return JSON.parse(response.body || "{}");
  });
}

/**
 * 歌单写接口(红心、增删歌曲、收藏歌单)只认客户端形态的 comm:web 的 ct=24/26
 * 会以 80105 被拒,响应里 dirId 回 0,即什么都没写进去。传 "write" 时由
 * musicu() 在拿到 uin 之后补齐 qq 字段。
 */
var WRITE_COMM = "write";

var ANDROID_COMM = { ct: 11, cv: 14090008, v: 14090008, chid: "10003505", tmeAppID: "qqmusic" };

/** musicu.fcg 批量请求;带登录 cookie 时使用真实 uin 与 musickey。 */
function musicuOnce(entries, override) {
  return Promise.all([loadCookies(), loadSession()]).then(function (both) {
    var cookies = both[0];
    var session = both[1] || {};
    var key = musicKey(cookies);
    var uin = key ? musicUin(cookies) : "0";
    var gtkValue = gtk(key);
    var comm = {
      cv: 4747474, ct: 24, format: "json", inCharset: "utf-8", outCharset: "utf-8",
      notice: 0, platform: "yqq.json", needNewCode: 1, uin: uin,
      g_tk: gtkValue, g_tk_new_20200303: gtkValue
    };
    if (override === WRITE_COMM) {
      Object.keys(ANDROID_COMM).forEach(function (k) { comm[k] = ANDROID_COMM[k]; });
      comm.qq = uin;
      comm.needNewCode = 0;
      delete comm.platform;
    } else if (override) {
      Object.keys(override).forEach(function (k) { comm[k] = override[k]; });
    }
    // 扫码登录的 musickey 要靠 authst + tmeLoginType 才被认;loginType 用服务端
    // 在 Login 响应里回的值,不写死(各家参考实现对这个编号的说法互相矛盾)。
    // 粘贴/网页登录拿到的 Cookie 自带 tmeLoginType,同样要带上,否则登录态只对
    // 读接口生效,写接口一律被拒。
    var loginType = Number(session.loginType || cookies.tmeLoginType || 0);
    if (key && loginType) {
      comm.authst = key;
      comm.tmeLoginType = loginType;
    }
    var body = { comm: comm };
    Object.keys(entries).forEach(function (k) { body[k] = entries[k]; });
    var headers = null;
    if (key) {
      var parts = [];
      Object.keys(cookies).forEach(function (name) {
        if (cookies[name]) parts.push(encodeURIComponent(name) + "=" + encodeURIComponent(String(cookies[name])));
      });
      if (parts.length) headers = { "Cookie": parts.join("; ") };
    }
    return httpPostJson(MUSICU, body, REF_BASE, headers);
  });
}

/**
 * musickey 只有几天寿命,过期后读接口大多还能匿名兜底,但凡是要登录的调用
 * (播放地址、红心、收藏歌单)都会拿到 code 1000 / retcode 104009 "invalidq"。
 * 界面上账号还挂着,操作却全部失败,所以这里在收到 1000 时自动换一次新 key。
 */
function needsRefresh(body) {
  if (!body || typeof body !== "object") return false;
  var keys = Object.keys(body);
  for (var i = 0; i < keys.length; i++) {
    var node = body[keys[i]];
    if (!node || typeof node !== "object") continue;
    if (Number(node.code) === 1000) return true;
    if (node.data && Number(node.data.retcode) === 104009) return true;
  }
  return false;
}

var refreshing = null;
var refreshedAt = 0;

/**
 * 换新 musickey。QQ 登录用 psrf_* 那组令牌,微信登录用扫码时存下的 refresh_token。
 * 注意不能带 refresh_key:实测把 cookie 里的 RK 当 refresh_key 传,服务端一律回
 * 1000,不传反而正常返回新 key。
 */
function refreshCredential() {
  var now = Date.now();
  if (refreshing) return refreshing;
  if (now - refreshedAt < 60000) return Promise.resolve(false);
  refreshing = Promise.all([loadCookies(), loadSession()]).then(function (both) {
    var cookies = both[0], session = both[1] || {};
    var key = musicKey(cookies);
    var uin = musicUin(cookies);
    if (!key || uin === "0") return false;
    var loginType = Number(session.loginType || cookies.tmeLoginType || 2);
    var param = loginType === 1
      ? {
          openid: String(cookies.wxopenid || session.openid || ""),
          refresh_token: String(session.refreshToken || cookies.wxrefresh_token || ""),
          str_musicid: String(uin), musickey: key,
          unionid: String(session.unionid || cookies.wxunionid || ""), loginMode: 2
        }
      : {
          openid: String(cookies.psrf_qqopenid || ""),
          access_token: String(cookies.psrf_qqaccess_token || ""),
          refresh_token: String(cookies.psrf_qqrefresh_token || ""),
          expired_in: Number(cookies.psrf_access_token_expiresAt || 0),
          musicid: Number(uin), musickey: key, loginMode: 2
        };
    var comm = { format: "json", inCharset: "utf-8", outCharset: "utf-8", notice: 0,
                 tmeLoginType: loginType };
    Object.keys(ANDROID_COMM).forEach(function (k) { comm[k] = ANDROID_COMM[k]; });
    return httpPostJson(MUSICU, {
      comm: comm,
      req: { module: "music.login.LoginServer", method: "Login", param: param }
    }, REF_BASE).then(function (body) {
      var data = (body.req || {}).data || {};
      var fresh = String(data.musickey || "");
      if (!fresh) return false;
      var id = String(data.musicid || data.str_musicid || uin);
      var updated = {};
      Object.keys(cookies).forEach(function (k) { updated[k] = cookies[k]; });
      updated.musickey = fresh;
      updated.qm_keyst = fresh;
      updated.qqmusic_key = fresh;
      updated.uin = id;
      updated.musicid = id;
      if (data.refresh_token) updated.psrf_qqrefresh_token = String(data.refresh_token);
      if (data.access_token) updated.psrf_qqaccess_token = String(data.access_token);
      if (data.expired_at) updated.psrf_access_token_expiresAt = String(data.expired_at);
      if (data.musickeyCreateTime) updated.psrf_musickey_createtime = String(data.musickeyCreateTime);
      return call("credentials.put", { key: "cookies", value: JSON.stringify(updated) })
        .then(function () { return true; });
    });
  }).catch(function () { return false; }).then(function (ok) {
    refreshing = null;
    refreshedAt = Date.now();
    return ok;
  });
  return refreshing;
}

function musicu(entries, override) {
  return musicuOnce(entries, override).then(function (body) {
    if (!needsRefresh(body)) return body;
    return refreshCredential().then(function (ok) {
      return ok ? musicuOnce(entries, override) : body;
    });
  });
}

// ---- DTO (宿主兼容字段,同 netease 插件) -----------------------------------

function artistsOf(list) {
  var out = [];
  (list || []).forEach(function (item) {
    var id = String((item && (item.mid || item.id)) || "");
    // 宿主的 MediaId 拒绝空 nativeId 并抛异常,会连带打挂整条结果,所以这里先滤掉。
    if (id) out.push({ id: id, name: (item && item.name) || "" });
  });
  return out;
}

/**
 * 宿主的歌曲标识是 mid,而收藏/歌单写接口只认数字 songId。凡是解析过的歌曲都
 * 顺手记下这层映射,红心一首刚播过的歌就不必再多一次 songDetails 往返。
 */
var numericIds = {};

function rememberNumericId(mid, id) {
  if (mid && id) numericIds[String(mid)] = Number(id);
}

function songDto(raw) {
  raw = raw || {};
  var album = raw.album || {};
  var mid = raw.songmid || raw.mid || "";
  rememberNumericId(mid, raw.songid || raw.id);
  return {
    id: mid,
    title: raw.songname || raw.name || raw.title || "",
    artists: artistsOf(raw.singer || raw.singers),
    album: album.mid ? { id: String(album.mid), name: album.name || "" } : null,
    durationMs: Number(raw.interval || 0) * 1000,
    artworkUrl: secureUrl(raw.albummid
      ? "https://y.gtimg.cn/music/photo_new/T002R300x300M000" + raw.albummid + ".jpg"
      : (album.pmid ? "https://y.gtimg.cn/music/photo_new/T002R300x300M000" + album.pmid + ".jpg" : "")),
    playable: true, trial: false
  };
}

/**
 * 宿主是整份解析歌曲列表的:parseSong 一遇到空 id 就抛 "song.id is empty",
 * 于是一首拿不到 mid 的歌(下架/无版权的曲目会以残缺条目回来)就能让整张歌单、
 * 整张专辑或整页搜索结果全部加载失败。批量映射一律走这里,把没有 mid 的条目
 * 丢掉,而不是让它毒死整个结果。
 */
function songsOf(list, pick) {
  var out = [];
  (list || []).forEach(function (row) {
    var dto = songDto(pick ? pick(row) : row);
    if (dto.id) out.push(dto);
  });
  return out;
}

/** QQ 的图片 mid 有两种形态:裸 mid 和带版本后缀的 pmid,两者都能取到图。 */
function photoUrl(prefix, id) {
  return id ? "https://y.gtimg.cn/music/photo_new/" + prefix + "R300x300M000" + id + ".jpg" : "";
}

/** "2003-07-31" → epoch ms;解析不出来就返回 0,由宿主当作未知发行日期。 */
function publishMs(text) {
  var parts = String(text || "").split("-");
  if (parts.length < 3) return 0;
  var year = Number(parts[0]), month = Number(parts[1]), day = Number(parts[2]);
  if (!year || !month || !day) return 0;
  return Date.UTC(year, month - 1, day);
}

/** 兼容 GetAlbumList 的扁平条目与 GetAlbumDetail 的 basicInfo。 */
function albumDto(raw, songs) {
  raw = raw || {};
  var mid = raw.albumMid || raw.mid || "";
  // GetAlbumList 只给 singerName、不给 mid,而宿主要求 artist id 非空,
  // 所以退回用首曲的歌手(带 mid)来标注专辑归属。
  var artists = raw.singerMid && raw.singerName
    ? [{ id: String(raw.singerMid), name: raw.singerName }]
    : ((songs && songs[0] && songs[0].artists) || []);
  return {
    id: String(mid),
    name: raw.albumName || raw.name || "",
    artworkUrl: secureUrl(photoUrl("T002", raw.pmid || mid)),
    publishTimeMs: publishMs(raw.publishDate),
    description: raw.desc || "",
    trackCount: Number(raw.totalNum || (songs || []).length || 0),
    artists: artists,
    songs: songs || []
  };
}

/** 推荐位/搜索等只给概要的歌单条目。 */
function playlistDto(raw) {
  raw = raw || {};
  return {
    id: String(raw.content_id || raw.tid || raw.id || ""),
    name: raw.title || raw.name || "",
    description: raw.desc || "",
    artworkUrl: secureUrl(raw.cover || raw.picUrl || raw.logo || ""),
    owner: ownerRef(raw.creator || raw.uin, raw.username || raw.nickname || raw.nick),
    trackCount: Number(raw.song_cnt || raw.total_song_num || raw.songnum || raw.songNum || 0),
    playCount: Number(raw.access_num || raw.play_count || raw.listen_num || 0),
    subscribed: false, owned: false
  };
}

/**
 * QQ 的 uin 有三种形态:数字、"o" 前缀的加密串和带 ** 的脱敏串。宿主要用它组
 * 成 MediaId,只有纯数字是可用的,其余一律当作没有作者信息。
 */
function ownerRef(uin, name) {
  var id = String(uin || "");
  if (!/^[0-9]+$/.test(id) || id === "0") id = "";
  var label = String(name || "");
  return id || label ? { id: id, name: label } : null;
}

/** aiDissInfo 的 dirinfo(歌单详情页)。 */
function dirinfoDto(dir, tid, songs, subscribed) {
  dir = dir || {};
  var dirid = Number(dir.dirid || 0);
  var owned = Number(dir.owndir || 0) === 1;
  return {
    id: String(tid),
    name: dir.title || "",
    description: dir.desc || "",
    artworkUrl: secureUrl(dir.picurl || dir.picurl2 || ""),
    owner: ownerRef(dir.host_uin, dir.host_nick),
    trackCount: Number(dir.songnum || (songs || []).length || 0),
    playCount: Number(dir.listennum || 0),
    subscribed: !owned && !!subscribed,
    owned: owned,
    mutable: owned,
    // 「我喜欢」是账号自带的固定歌单,删不掉。
    deletable: owned && dirid !== FAV_DIR_ID,
    songs: songs || []
  };
}

/** GetPlaylistByUin 的自建歌单条目。 */
function ownPlaylistDto(raw) {
  raw = raw || {};
  var dirid = Number(raw.dirId || 0);
  return {
    id: String(raw.tid || ""),
    name: raw.dirName || "",
    description: raw.desc || "",
    artworkUrl: secureUrl(raw.picUrl || raw.bigpicUrl || raw.albumPicUrl || ""),
    owner: ownerRef(raw.uin, raw.nick),
    trackCount: Number(raw.songNum || 0),
    playCount: Number(raw.play_cnt || 0),
    subscribed: false, owned: true,
    mutable: true, deletable: dirid !== FAV_DIR_ID
  };
}

/** GetPlaylistFavInfo 的收藏歌单条目(作者是别人,只能取消收藏)。 */
function favPlaylistDto(raw) {
  raw = raw || {};
  return {
    id: String(raw.tid || ""),
    name: raw.name || raw.dirName || "",
    description: raw.desc || "",
    artworkUrl: secureUrl(raw.logo || raw.picUrl || raw.albumPicUrl || ""),
    owner: ownerRef(raw.uin, raw.nickname || raw.nick),
    trackCount: Number(raw.songnum || raw.songNum || 0),
    playCount: 0,
    subscribed: true, owned: false,
    mutable: false, deletable: false
  };
}

// ---- Handlers --------------------------------------------------------------

function searchSongs(args) {
  var page = Math.max(1, Math.floor(Number(args.cursor || 0) / Math.max(1, Number(args.limit || 50))) + 1);
  var url = SEARCH_HOST + "/soso/fcgi-bin/search_for_qq_cp?w="
    + encodeURIComponent(args.query || "")
    + "&format=json&p=" + page + "&n=" + Number(args.limit || 50);
  return httpGetJson(url, REF_SEARCH, UA_MOBILE).then(function (body) {
    var data = (body.data || {}).song || {};
    var items = songsOf(data.list);
    var hasMore = page * Number(args.limit || 50) < Number(data.totalnum || items.length);
    return { items: items, nextCursor: hasMore ? String(page * Number(args.limit || 50)) : "" };
  });
}

function songDetails(args, includeRecordingTitle) {
  var mids = (args.ids || []).filter(Boolean);
  if (!mids.length) return Promise.resolve([]);
  var entries = {};
  mids.forEach(function (mid, index) {
    entries["req_" + index] = {
      module: "music.pf_song_detail_svr",
      method: "get_song_detail_yqq",
      param: { song_mid: mid }
    };
  });
  return musicu(entries).then(function (body) {
    var out = [];
    mids.forEach(function (mid, index) {
      var data = body["req_" + index] && body["req_" + index].data;
      if (data && data.track_info) {
        var track = data.track_info;
        var song = songDto(track);
        // 换源需要完整录音标题（例如「别错过 (Live)」）；不改变宿主显示的歌名。
        if (includeRecordingTitle) song.recordingTitle = track.title || song.title;
        out.push(song);
      }
    });
    return out;
  });
}

/** 歌单广场推荐位。比 get_hot_recommend 多出歌曲数、播放量和收藏状态,但要登录。 */
function squareDto(entry) {
  var basic = ((entry || {}).Playlist || {}).basic || {};
  var cover = basic.cover || {};
  return {
    id: String(basic.tid || ""),
    name: basic.title || "",
    description: basic.desc || "",
    artworkUrl: secureUrl(cover.medium_url || cover.small_url || cover.big_url || ""),
    owner: ownerRef((basic.creator || {}).uin, (basic.creator || {}).nick),
    trackCount: Number(basic.song_cnt || 0),
    playCount: Number(basic.play_cnt || 0),
    subscribed: Number(basic.fav || 0) === 1,
    owned: false
  };
}

// Daily picks and radar: adapted from hanson828/qplayer-qqmusic-plugin (MIT).
function findDailyCard(cards) {
  for (var i = 0; i < cards.length; i++) {
    var card = cards[i] || {};
    var title = String(card.title || "").replace(/\s+/g, "");
    if (/^[1-9]\d*$/.test(String(card.id || "")) &&
        /^(每日(?:推荐)?30首|每日推荐|30首日推)$/.test(title)) {
      return {
        id: String(card.id),
        name: String(card.title),
        description: "根据你的音乐口味每日更新",
        artworkUrl: secureUrl(card.cover || card.pic || card.logo || ""),
        trackCount: Number(card.cnt || 0) || 30,
        playCount: 0,
        subscribed: false,
        owned: false
      };
    }
  }
  return null;
}

function dailyPlaylistCard() {
  return musicu({
    feed: {
      module: "music.recommend.RecommendFeed",
      method: "get_recommend_feed",
      param: { direction: 0, page: 1, v_cache: [], v_uniq: [], s_num: 0 }
    }
  }).then(function (body) {
    var feed = body.feed || {};
    if (Number(feed.code || 0) !== 0) return null;
    var shelves = (feed.data || {}).v_shelf || [];
    for (var i = 0; i < shelves.length; i++) {
      var shelf = shelves[i] || {};
      var card = findDailyCard(shelf.v_card || []);
      if (card) return card;
      var niches = shelf.v_niche || [];
      for (var j = 0; j < niches.length; j++) {
        card = findDailyCard((niches[j] || {}).v_card || []);
        if (card) return card;
      }
    }
    return null;
  }).catch(function () { return null; });
}

var RECOMMENDED_SONGS_LIMIT = 30;

function radarSongs() {
  var songs = [];
  var seen = Object.create(null);
  function loadPage(page) {
    return musicu({
      radar: {
        module: "music.recommend.TrackRelationServer",
        method: "GetRadarSong",
        param: { LastToastTime: Date.now(), NeedNum: 149, Page: page, ReqType: 0 }
      }
    }).then(function (body) {
      var radar = body.radar || {};
      if (Number(radar.code || 0) !== 0) return;
      var rows = (radar.data || {}).VecSongs || [];
      var previousCount = songs.length;
      for (var i = 0; i < rows.length && songs.length < RECOMMENDED_SONGS_LIMIT; i++) {
        var row = rows[i] || {};
        var song = songDto(row.Track || row.track || row);
        if (song.id && !seen[song.id]) {
          seen[song.id] = true;
          songs.push(song);
        }
      }
      if (songs.length > previousCount && songs.length < RECOMMENDED_SONGS_LIMIT && page < 3) {
        return loadPage(page + 1);
      }
    }).catch(function () {});
  }
  return loadPage(1).then(function () { return songs; });
}

function hotSongs() {
  var url = SEARCH_HOST + "/v8/fcg-bin/fcg_v8_toplist_cp.fcg?topid=26&page=detail&type=top"
    + "&song_begin=0&song_num=" + RECOMMENDED_SONGS_LIMIT
    + "&format=json&inCharset=utf-8&outCharset=utf-8&notice=0&platform=yqq.json&needNewCode=1";
  return httpGetJson(url, REF_BASE, UA_PC).then(function (body) {
    return songsOf(body.songlist, function (row) { return row && (row.data || row); })
      .slice(0, RECOMMENDED_SONGS_LIMIT);
  }).catch(function () { return []; });
}

function recommendedSongs(uin) {
  if (!uin) return hotSongs();
  return radarSongs().then(function (songs) {
    return songs.length ? songs : hotSongs();
  });
}

function hotPlaylists(limit) {
  return musicu({
    recomPlaylist: {
      module: "playlist.HotRecommendServer",
      method: "get_hot_recommend",
      param: { async: 1, cmd: 2 }
    }
  }).then(function (body) {
    var data = body.recomPlaylist && body.recomPlaylist.data || {};
    return (data.v_hot || []).map(playlistDto).filter(function (item) {
      return item.id && item.name;
    }).slice(0, limit);
  }).catch(function () { return []; });
}

function homePlaylists(uin, limit) {
  if (!uin) return hotPlaylists(limit);
  // 歌单广场只接受已登录的请求。
  return musicu({
    square: {
      module: "music.playlist.PlaylistSquare",
      method: "GetRecommendFeed",
      param: { cmd: 2, category_id: 10000000, size: Math.min(50, limit) }
    }
  }).then(function (body) {
    var node = body.square || {};
    if (Number(node.code || 0) !== 0) return null;
    return ((node.data || {}).List || []).map(squareDto).filter(function (item) {
      return item.id && item.name;
    });
  }).catch(function () { return null; }).then(function (square) {
    return square && square.length ? square.slice(0, limit) : hotPlaylists(limit);
  });
}

function home(args) {
  var limit = Math.max(1, Math.min(100, Math.floor(Number(args && args.limit) || 12)));
  return requireUin().then(function (uin) {
    if (args && args.operation === "recommendSongs") return recommendedSongs(uin);
    return Promise.all([
      recommendedSongs(uin),
      homePlaylists(uin, limit),
      uin ? dailyPlaylistCard() : Promise.resolve(null)
    ]).then(function (results) {
      var daily = results[2];
      var playlists = results[1];
      if (daily) {
        playlists = [daily].concat(playlists.filter(function (item) {
          return item.id !== daily.id;
        })).slice(0, limit);
      }
      return { songs: results[0], playlists: playlists };
    });
  });
}

/** 一页歌单详情。第二页起只要歌曲,省掉重复的 dirinfo/标签。 */
function dissPage(tid, begin, num) {
  return loadCookies().then(function (cookies) {
    return musicu({
      req: {
        module: "music.srfDissInfo.aiDissInfo",
        method: "uniform_get_Dissinfo",
        param: {
          disstid: Number(tid), userinfo: 1, tag: 1, orderlist: 1,
          song_begin: begin, song_num: num, onlysonglist: begin > 0 ? 1 : 0,
          // 自己的私密歌单要靠这个加密 uin 才认领得到。
          enc_host_uin: String(cookies.euin || "")
        }
      }
    });
  }).then(function (body) {
    var node = body.req || {};
    if (Number(node.code || 0) !== 0) {
      throw new Error("歌单加载失败(" + node.code + ")");
    }
    return node.data || {};
  });
}

/**
 * 已收藏歌单的 tid 列表。歌单详情本身不带「我收藏了没有」这个状态(dirid 是
 * 歌单自己的编号,任何人读到的都一样),只能拿收藏列表比对。
 */
function favTids() {
  return requireUin().then(function (uin) {
    if (!uin) return [];
    return musicu({
      fav: {
        module: "music.musicasset.PlaylistFavRead",
        method: "GetPlaylistFavInfo",
        param: { uin: uin, offset: 0, size: 200 }
      }
    }).then(function (body) {
      return ((body.fav && body.fav.data || {}).v_list || []).map(function (item) {
        return String((item || {}).tid || "");
      });
    }, function () { return []; });
  });
}

function playlistDetails(args) {
  var tid = String(args.id || "");
  if (!tid) throw new Error("缺少歌单 ID");
  return Promise.all([dissPage(tid, 0, DISS_PAGE), favTids()]).then(function (both) {
    var first = both[0];
    var subscribed = both[1].indexOf(tid) >= 0;
    var dir = first.dirinfo || {};
    var songs = (first.songlist || []).slice();
    var total = Math.min(MAX_PLAYLIST_SONGS,
      Number(dir.songnum || first.total_song_num || songs.length || 0));
    var offsets = [];
    for (var begin = songs.length; begin > 0 && begin < total; begin += DISS_PAGE) {
      offsets.push(begin);
    }
    // 顺序续拉:并发对同一个歌单会被限流,而歌单顺序本身也要保持。
    return offsets.reduce(function (chain, begin) {
      return chain.then(function () {
        return dissPage(tid, begin, DISS_PAGE).then(function (page) {
          songs = songs.concat(page.songlist || []);
        });
      });
    }, Promise.resolve()).then(function () {
      return dirinfoDto(dir, tid, songsOf(songs), subscribed);
    });
  });
}

/** 登录态下的真实 uin;未登录返回 ""。 */
function requireUin() {
  return loadCookies().then(function (cookies) {
    var uin = musicUin(cookies);
    return musicKey(cookies) && uin !== "0" ? uin : "";
  });
}

function userPlaylists(args) {
  var limit = Math.min(500, Math.max(1, Number(args.limit || 100)));
  return requireUin().then(function (uin) {
    if (!uin) return [];
    return musicu({
      mine: {
        module: "music.musicasset.PlaylistBaseRead",
        method: "GetPlaylistByUin",
        param: { uin: uin }
      },
      fav: {
        module: "music.musicasset.PlaylistFavRead",
        method: "GetPlaylistFavInfo",
        param: { uin: uin, offset: 0, size: Math.min(100, limit) }
      }
    }).then(function (body) {
      var out = [];
      var mine = (body.mine && body.mine.data || {}).v_playlist || [];
      mine.forEach(function (item) {
        var dto = ownPlaylistDto(item);
        // 「我喜欢」排在最前,和 QQ 音乐自己的顺序一致。
        if (dto.id && dto.name) {
          if (Number((item || {}).dirId || 0) === FAV_DIR_ID) out.unshift(dto);
          else out.push(dto);
        }
      });
      var fav = (body.fav && body.fav.data || {}).v_list || [];
      fav.forEach(function (item) {
        var dto = favPlaylistDto(item);
        if (dto.id && dto.name) out.push(dto);
      });
      return out.slice(0, limit);
    });
  });
}

/**
 * tid → {dirId, name, desc} for the cover-write path specifically — see
 * playlistCover()'s own comment for why it needs name/desc back alongside
 * dirId, unlike every other dirIdForTid() caller here.
 */
function playlistDirInfo(tid) {
  var wanted = String(tid || "");
  return requireUin().then(function (uin) {
    if (!uin) throw new Error("请先登录 QQ 音乐");
    return musicu({
      mine: {
        module: "music.musicasset.PlaylistBaseRead",
        method: "GetPlaylistByUin",
        param: { uin: uin }
      }
    }).then(function (body) {
      var list = (body.mine && body.mine.data || {}).v_playlist || [];
      for (var i = 0; i < list.length; i++) {
        var item = list[i] || {};
        if (String(item.tid || "") === wanted) {
          return { dirId: Number(item.dirId || 0), name: String(item.dirName || ""),
                    desc: String(item.desc || "") };
        }
      }
      throw new Error("这个歌单不是你创建的，无法修改");
    });
  });
}

/** tid → 本地目录号(写接口只认 dirId)。 */
function dirIdForTid(tid) {
  var wanted = String(tid || "");
  return requireUin().then(function (uin) {
    if (!uin) throw new Error("请先登录 QQ 音乐");
    return musicu({
      mine: {
        module: "music.musicasset.PlaylistBaseRead",
        method: "GetPlaylistByUin",
        param: { uin: uin }
      }
    }).then(function (body) {
      var list = (body.mine && body.mine.data || {}).v_playlist || [];
      for (var i = 0; i < list.length; i++) {
        if (String((list[i] || {}).tid || "") === wanted) return Number(list[i].dirId || 0);
      }
      throw new Error("这个歌单不是你创建的，无法修改");
    });
  });
}

/** 「我喜欢」的 tid;没登录或没有该目录时返回 0。 */
function favPlaylistTid() {
  return requireUin().then(function (uin) {
    if (!uin) return 0;
    return musicu({
      mine: {
        module: "music.musicasset.PlaylistBaseRead",
        method: "GetPlaylistByUin",
        param: { uin: uin }
      }
    }).then(function (body) {
      var list = (body.mine && body.mine.data || {}).v_playlist || [];
      for (var i = 0; i < list.length; i++) {
        if (Number((list[i] || {}).dirId || 0) === FAV_DIR_ID) return Number(list[i].tid || 0);
      }
      return 0;
    });
  });
}

function songNumericId(mid) {
  var key = String(mid || "");
  if (!key) return Promise.reject(new Error("缺少歌曲 ID"));
  if (numericIds[key]) return Promise.resolve(numericIds[key]);
  return songDetails({ ids: [key] }).then(function () {
    if (numericIds[key]) return numericIds[key];
    throw new Error("无法解析歌曲编号");
  });
}

/** 写接口的失败码翻译成用户看得懂的话。 */
function writeFailure(code, action) {
  if (Number(code) === 1000) return new Error("QQ 音乐登录已失效，请重新登录");
  if (Number(code) === 80105) return new Error(action + "失败，请稍后重试");
  return new Error(action + "失败(" + code + ")");
}

// ---- 歌单封面 --------------------------------------------------------------
//
// QQ 这边分两步,且跟本插件其余请求都不一样:
//   1. multipart 上传图片,换回一个 imageurl;
//   2. EditPlaylist 把那个 URL 写进歌单的 dirNewPicUrl。
// 也就是说 QQ 存的是图片地址而不是图片本身,跟网易云"上传拿 docId"的路子不同。
//
// 上传接口原来指向 s.plcloud.music.qq.com(http,依赖 clearTextNetwork),实测
// EditPlaylist 那一步会以 80082 拒绝换回来的 imageurl。跟一个独立实现
// (vtbmusic/VuterMusic-WPF 的 UploadAFile)逐字段对比后发现两处不一样：
// 1) host/path 是 https://c.y.qq.com/splcloud/fcgi-bin/fcg_upload_image.fcg，
//    不是 s.plcloud 那个；2) 表单里少了 crop/x/y/width/height/origin_size/png/
//    picformat 这一整组字段——猜测服务端就是靠这些字段才认定"这是一次合法的
//    封面上传"，缺了它们换回来的 imageurl 大概率是个 EditPlaylist 不认的格式。
// 未经真实账号验证，仍需要实测确认。
var UPLOAD_IMAGE = "https://c.y.qq.com/splcloud/fcgi-bin/fcg_upload_image.fcg";

function coverUploadKind(args) {
  var mime = String(args.mimeType || "").toLowerCase();
  var name = String(args.filename || "").toLowerCase();
  if (mime.indexOf("png") >= 0 || /\.png$/.test(name)) return { ext: "png", mime: "image/png", png: 1 };
  if (mime.indexOf("webp") >= 0 || /\.webp$/.test(name)) return { ext: "webp", mime: "image/webp", png: 0 };
  if (mime.indexOf("gif") >= 0 || /\.gif$/.test(name)) return { ext: "gif", mime: "image/gif", png: 0 };
  return { ext: "jpg", mime: "image/jpeg", png: 0 };
}

/** 把存下来的 cookie 拼成请求头,跟 musicu() 用的是同一套。 */
function cookieHeader(cookies) {
  var parts = [];
  Object.keys(cookies || {}).forEach(function (name) {
    if (cookies[name]) {
      parts.push(encodeURIComponent(name) + "=" + encodeURIComponent(String(cookies[name])));
    }
  });
  return parts.length ? parts.join("; ") : "";
}

/**
 * 更换歌单封面。宿主把用户选的图片原样丢过来,由插件走完各家私有的上传流程。
 *
 * mask 曾经固定用 4 —— 位掩码里只有"封面"那一位,图省事不用把名字/简介一并回传。
 * 实测这条路 EditPlaylist 会以 80082 拒绝：QQ 音乐生态里能找到的参考实现
 * (tlyanyu/multiPlatformMusicApi、YAQMC 的接口清单)在改这个接口时无一例外
 * 把 dirNewName/dirNewDesc/dirNewPicUrl 一起传、mask 覆盖全部字段——没有先例
 * 是单独只报封面这一位的。改成把现有名字/简介原样回填 + mask 7(名字+简介+
 * 封面三位,不含标签那一位，标签维持不动)，而不是只报封面单独一位。
 */
function playlistCover(args) {
  var imageBase64 = String(args.imageBase64 || "");
  if (!imageBase64) throw new Error("图片为空");
  var kind = coverUploadKind(args);
  return Promise.all([playlistDirInfo(args.playlistId), requireUin(), loadCookies()])
    .then(function (all) {
      var dir = all[0];
      var uin = all[1];
      var cookies = all[2];
      if (!uin) throw new Error("请先登录 QQ 音乐");
      // Confirmed live: EditPlaylist rejects dirId 201 ("我喜欢") with 80082
      // regardless of what else is sent — upload succeeded, picUrl was a normal
      // p.qpic.cn address, dirId/name were both correct. This is QQ 音乐 itself
      // refusing to let the auto-generated favourites playlist's cover be
      // touched (same reason it's excluded from deletable in ownPlaylistDto),
      // not a parameter bug — fail fast with a real reason instead of a second
      // round trip that was always going to come back 80082.
      if (dir.dirId === FAV_DIR_ID) {
        throw new Error("「我喜欢」是系统歌单，不支持更换封面");
      }
      // Referer/fields mirror a real client's edit-page request as closely as
      // this plugin can (see the block comment above) — the server appears to
      // key off more than just auth_appid+uin to accept the upload.
      var headers = {
        "User-Agent": UA_PC,
        "Referer": "https://y.qq.com/portal/mymusic_edit.html?dirid=" + dir.dirId
      };
      var cookie = cookieHeader(cookies);
      if (cookie) headers["Cookie"] = cookie;
      // Multipart is assembled in the host from the original image bytes.
      // Building it here meant decoding the file into a JS string and
      // re-encoding the whole form — a multi-megabyte cover froze the UI.
      return call("http.request", {
        url: UPLOAD_IMAGE,
        method: "POST",
        headers: headers,
        multipart: {
          fields: {
            auth_appid: "music_cover",
            parentid: "/",
            fileid: String(Date.now()),
            uin: String(uin),
            crop: "0",
            x: "0",
            y: "0",
            width: "0",
            height: "0",
            origin_size: "1",
            png: String(kind.png),
            picformat: kind.ext
          },
          file: {
            field: "data",
            filename: "cover." + kind.ext,
            mimeType: kind.mime,
            bodyBase64: imageBase64
          }
        },
        timeoutMs: 30000
      }).then(function (response) {
        if (response.status < 200 || response.status >= 300) {
          throw new Error("上传封面失败 HTTP " + response.status);
        }
        var data;
        try { data = parseLooseJson(response.body); }
        catch (_) {
          throw new Error("上传封面失败：响应无法解析");
        }
        var nested = data.data || {};
        var imageUrl = String(data.imageurl || data.picurl || nested.imageurl || nested.picurl || "");
        if (Number(data.retcode || data.code || 0) !== 0 || !imageUrl) {
          throw new Error(data.msg || data.message || "上传封面失败");
        }
        return musicu({
          req: {
            module: "music.musicasset.PlaylistBaseWrite",
            method: "EditPlaylist",
            param: {
              dirId: dir.dirId, mask: 7,
              dirNewName: dir.name, dirNewDesc: dir.desc,
              dirNewPicUrl: secureUrl(imageUrl)
            }
          }
        }, WRITE_COMM).then(function (result) {
          var node = result.req || {};
          if (Number(node.code || 0) !== 0) throw writeFailure(node.code, "更换封面");
          return { success: true };
        });
      });
    });
}

// ---- 歌单内歌曲排序 ---------------------------------------------------------
//
// QQ 没有「只改顺序」的接口。网页端 y.qq.com/portal/mymusic_edit.html 的拖动排序
// 走的是整张歌单的保存表单:标题、简介、封面、标签、可见性和完整的 mid 顺序一起
// POST 上去。musicu 那套 PlaylistDetailWrite 只有 AddSonglist/DelSonglist,翻遍
// 公开实现也没有第三个方法,所以这里只能照抄网页端这条路。
//
// 于是 reorder 必须先把歌单现有的元信息原样读回来再一起回传 —— 少传一项就等于
// 用空值把它覆盖掉。读的 fcg_musiclist_getinfo_cp.fcg 正是网页端填这张表单时用
// 的那个接口,字段进出都不加工,并且任何一项缺失就直接抛错退出:宁可排序不生效,
// 也不能拿空值覆盖用户的歌单信息。
var LIST_INFO = "https://c.y.qq.com/splcloud/fcgi-bin/fcg_musiclist_getinfo_cp.fcg";
var MODIFY_SONGLIST = "https://c.y.qq.com/splcloud/fcgi-bin/fcg_unified_modify_songlist.fcg";

function formBody(fields) {
  var parts = [];
  Object.keys(fields).forEach(function (name) {
    parts.push(encodeURIComponent(name) + "=" + encodeURIComponent(String(fields[name])));
  });
  return parts.join("&");
}

/** 这两个老 CGI 就算要了 format=json,回来的也可能仍裹着 jsonCallback(...)。 */
function parseLooseJson(text) {
  var body = String(text || "");
  var start = body.indexOf("{");
  var end = body.lastIndexOf("}");
  if (start < 0 || end <= start) throw new Error("响应无法解析");
  return JSON.parse(body.slice(start, end + 1));
}

/** 带登录态读歌单的编辑态信息(私密歌单也要靠 cookie 才读得到)。 */
function songlistInfo(uin, dirId) {
  return loadCookies().then(function (cookies) {
    var url = LIST_INFO + "?uin=" + encodeURIComponent(uin)
      + "&dirid=" + Number(dirId)
      + "&new=0&dirinfo=1&user=qqmusic&miniportal=1&fromDir2Diss=1&comPic=0&format=json";
    var headers = { "User-Agent": UA_PC, "Referer": REF_BASE };
    var cookie = cookieHeader(cookies);
    if (cookie) headers["Cookie"] = cookie;
    return call("http.request", {
      url: url, method: "GET", headers: headers, timeoutMs: 20000
    }).then(function (response) {
      if (response.status < 200 || response.status >= 300) {
        throw new Error("读取歌单信息失败 HTTP " + response.status);
      }
      var data = parseLooseJson(response.body);
      if (Number(data.code || 0) !== 0) {
        throw new Error("读取歌单信息失败(" + data.code + ")");
      }
      return data;
    });
  });
}

/**
 * 还原网页端给每首歌算 types 的那段逻辑。player.js 的 formatMusic 先по type 定
 * mtype,mymusic_edit.js 再把 mtype 折成表单要的 1/3 两档:
 *   mtype = type 非 0 ? "net" : "qqmusic";111/112/113 强制 "qqmusic"
 *   type 为 0 且 action.soso 为 1 时,type 改判 3、mtype 改判 "net"
 *   表单 types = (mtype 是 "qqmusic" 或 (mtype 是 "net" 且 type 是 3)) ? 3 : 1
 */
function songlistEntryType(entry) {
  var raw = Number((entry || {}).type || 0) % 10 === 1 ? entry : (entry || {}).data;
  raw = raw || {};
  var type = Number(raw.type || 0);
  var mtype = type !== 0 ? "net" : "qqmusic";
  if (type === 0 && Number((raw.action || {}).soso || 0) === 1) {
    type = 3;
    mtype = "net";
  }
  if (type === 111 || type === 112 || type === 113) mtype = "qqmusic";
  return (mtype === "qqmusic" || (mtype === "net" && type === 3)) ? 3 : 1;
}

function songlistEntryMid(entry) {
  var raw = Number((entry || {}).type || 0) % 10 === 1 ? entry : (entry || {}).data;
  return String((raw || {}).songmid || "");
}

function playlistReorder(args) {
  var wanted = (args.songIds || []).map(String);
  if (!wanted.length) throw new Error("歌曲列表为空");
  return Promise.all([dirIdForTid(args.playlistId), requireUin()]).then(function (both) {
    var dirId = both[0];
    var uin = both[1];
    if (!uin) throw new Error("请先登录 QQ 音乐");
    return songlistInfo(uin, dirId).then(function (info) {
      // 整单覆盖,所以宁可什么都不做也不能带着缺失字段上去。
      var title = String(info.Title || "");
      if (!title) throw new Error("读不到歌单名称，已放弃排序以免清空歌单信息");
      if (info.show === undefined || info.show === null) {
        throw new Error("读不到歌单可见性，已放弃排序以免清空歌单信息");
      }
      var tagIds;
      if (typeof info.tagList === "string") {
        tagIds = info.tagList;
      } else if (Object.prototype.toString.call(info.tags) === "[object Array]") {
        tagIds = info.tags.map(function (tag) { return String((tag || {}).id || ""); })
          .filter(Boolean).join(",");
      } else {
        throw new Error("读不到歌单标签，已放弃排序以免清空歌单信息");
      }

      var byMid = {};
      (info.SongList || []).forEach(function (entry) {
        var mid = songlistEntryMid(entry);
        if (mid) byMid[mid] = songlistEntryType(entry);
      });
      var mids = [];
      var types = [];
      for (var i = 0; i < wanted.length; i++) {
        var type = byMid[wanted[i]];
        // 宿主那份列表和服务端对不上(别处刚改过),照这个顺序回传会把对不上的歌
        // 一并删掉。让它失败,宿主会重新拉一次歌单。
        if (type === undefined) throw new Error("歌单内容已变化，请刷新后重试");
        mids.push(wanted[i]);
        types.push(type);
      }
      if (mids.length !== (info.SongList || []).length) {
        throw new Error("歌单内容已变化，请刷新后重试");
      }

      var fields = {
        uin: String(uin),
        // 表单是整单覆盖:这四项都是原样读回来再写回去,不是在改它们。
        moddirnames: title.replace(/,/g, "，"),
        moddesc: String(info.Desc || ""),
        moddirids: Number(dirId),
        dirid: Number(dirId),
        modFPicUrl: String(info.PicUrl || ""),
        dir_pic_url2: String(info.DirPicUrl2 || ""),
        moddirshows: String(info.show),
        modtagidList: tagIds,
        ismodifylist: 1,
        mids: mids.join(","),
        types: types.join(","),
        source: 103,
        modnum: 1,
        formsender: 1
      };
      return loadCookies().then(function (cookies) {
        var headers = {
          "Content-Type": "application/x-www-form-urlencoded; charset=utf-8",
          "User-Agent": UA_PC,
          "Referer": REF_BASE
        };
        var cookie = cookieHeader(cookies);
        if (cookie) headers["Cookie"] = cookie;
        return call("http.request", {
          url: MODIFY_SONGLIST, method: "POST", headers: headers,
          body: formBody(fields), timeoutMs: 30000
        });
      }).then(function (response) {
        if (response.status < 200 || response.status >= 300) {
          throw new Error("保存排序失败 HTTP " + response.status);
        }
        var result = parseLooseJson(response.body);
        if (Number(result.code || 0) !== 0) {
          throw new Error(result.msg || "保存排序失败(" + result.code + ")");
        }
        return { success: true };
      });
    });
  });
}

/** 往目录里增删歌曲。写接口的 comm 必须是 WRITE_COMM,参数名也是驼峰的 dirId。 */
function writeSonglist(dirId, songIds, add) {
  var songs = songIds.map(function (id) { return { songId: Number(id), songType: 0 }; });
  return musicu({
    req: {
      module: "music.musicasset.PlaylistDetailWrite",
      method: add ? "AddSonglist" : "DelSonglist",
      param: { dirId: Number(dirId), v_songInfo: songs }
    }
  }, WRITE_COMM).then(function (body) {
    var node = body.req || {};
    if (Number(node.code || 0) !== 0) throw writeFailure(node.code, add ? "添加歌曲" : "移除歌曲");
    return true;
  });
}

function like(args) {
  switch (args.operation) {
    case "list":
      return favPlaylistTid().then(function (tid) {
        if (!tid) return [];
        return dissPage(tid, 0, DISS_PAGE).then(function (data) {
          var total = Math.min(MAX_PLAYLIST_SONGS,
            Number((data.dirinfo || {}).songnum || 0));
          var songs = (data.songlist || []).slice();
          var offsets = [];
          for (var begin = songs.length; begin > 0 && begin < total; begin += DISS_PAGE) {
            offsets.push(begin);
          }
          return offsets.reduce(function (chain, begin) {
            return chain.then(function () {
              return dissPage(tid, begin, DISS_PAGE).then(function (page) {
                songs = songs.concat(page.songlist || []);
              });
            });
          }, Promise.resolve()).then(function () {
            return songs.map(function (song) {
              rememberNumericId((song || {}).mid, (song || {}).id);
              return String((song || {}).mid || "");
            }).filter(Boolean);
          });
        });
      });
    case "set":
      return songNumericId(args.id).then(function (songId) {
        return writeSonglist(FAV_DIR_ID, [songId], args.liked !== false);
      });
    default:
      throw new Error("未知收藏操作");
  }
}

function playlistMutation(args) {
  switch (args.operation) {
    case "create": {
      var name = String(args.name || "").trim();
      if (!name) throw new Error("歌单名称为空");
      return musicu({
        req: {
          module: "music.musicasset.PlaylistBaseWrite",
          method: "AddPlaylist",
          param: { dirName: name }
        }
      }, WRITE_COMM).then(function (body) {
        var node = body.req || {};
        if (Number(node.code || 0) !== 0) throw writeFailure(node.code, "创建歌单");
        var result = (node.data || {}).result || {};
        return { id: String(result.tid || "") };
      });
    }
    case "delete":
      return dirIdForTid(args.playlistId).then(function (dirId) {
        if (dirId === FAV_DIR_ID) throw new Error("「我喜欢」不能删除");
        return musicu({
          req: {
            module: "music.musicasset.PlaylistBaseWrite",
            method: "DelPlaylist",
            param: { dirId: dirId }
          }
        }, WRITE_COMM).then(function (body) {
          var node = body.req || {};
          if (Number(node.code || 0) !== 0) throw writeFailure(node.code, "删除歌单");
          return true;
        });
      });
    case "add":
    case "remove": {
      var adding = args.operation === "add";
      var mids = (args.songIds || []).filter(Boolean);
      if (!mids.length) return true;
      return dirIdForTid(args.playlistId).then(function (dirId) {
        return Promise.all(mids.map(songNumericId)).then(function (ids) {
          return writeSonglist(dirId, ids, adding);
        });
      });
    }
    case "subscribe":
    case "unsubscribe": {
      var tid = Number(args.playlistId || 0);
      if (!tid) throw new Error("缺少歌单 ID");
      var canceling = args.operation === "unsubscribe";
      return loadCookies().then(function (cookies) {
        var param = { uin: String(cookies.euin || ""), v_playlistId: [tid] };
        if (!canceling) param.opType = 1;
        return musicu({
          req: {
            module: "music.musicasset.PlaylistFavWrite",
            method: canceling ? "CancelFavPlaylist" : "FavPlaylist",
            param: param
          }
        }, WRITE_COMM);
      }).then(function (body) {
        var node = body.req || {};
        if (Number(node.code || 0) !== 0) {
          throw writeFailure(node.code, canceling ? "取消收藏" : "收藏歌单");
        }
        return true;
      });
    }
    default:
      throw new Error("未知歌单操作");
  }
}

function artistDetails(args) {
  var mid = String(args.id || "");
  if (!mid) throw new Error("缺少歌手 ID");
  var limit = Math.min(100, Math.max(1, Number(args.limit || 50)));
  return musicu({
    info: {
      module: "music.musichallSinger.SingerInfoInter",
      method: "GetSingerDetail",
      param: { singer_mids: [mid], pic: 1, group_singer: 1, wiki_singer: 1, ex_singer: 1 }
    },
    songs: {
      module: "musichall.song_list_server",
      method: "GetSingerSongList",
      param: { singerMid: mid, begin: 0, num: limit, order: 1 }
    },
    albums: {
      module: "music.musichallAlbum.AlbumListServer",
      method: "GetAlbumList",
      param: { singerMid: mid, begin: 0, num: limit, order: 1 }
    }
  }).then(function (body) {
    var singer = ((body.info && body.info.data || {}).singer_list || [])[0] || {};
    var basic = singer.basic_info || {};
    var extra = singer.ex_info || {};
    var songData = body.songs && body.songs.data || {};
    var albumData = body.albums && body.albums.data || {};
    var songs = songsOf(songData.songList, function (row) { return (row || {}).songInfo; });
    var albums = (albumData.albumList || []).map(function (row) { return albumDto(row, null); });
    return {
      id: mid,
      name: basic.name || "",
      artworkUrl: secureUrl(photoUrl("T001", basic.singer_pmid || mid)),
      description: extra.desc || "",
      albumCount: Number(albumData.total || albums.length || 0),
      songCount: Number(songData.totalNum || songs.length || 0),
      songs: songs,
      albums: albums
    };
  });
}

function albumDetails(args) {
  var mid = String(args.id || "");
  if (!mid) throw new Error("缺少专辑 ID");
  return musicu({
    info: {
      module: "music.musichallAlbum.AlbumInfoServer",
      method: "GetAlbumDetail",
      param: { albumMid: mid }
    },
    songs: {
      module: "music.musichallAlbum.AlbumSongList",
      method: "GetAlbumSongList",
      param: { albumMid: mid, begin: 0, num: 100, order: 1 }
    }
  }).then(function (body) {
    var basic = (body.info && body.info.data || {}).basicInfo || {};
    var songData = body.songs && body.songs.data || {};
    var songs = songsOf(songData.songList, function (row) { return (row || {}).songInfo; });
    if (!basic.albumMid) basic.albumMid = mid;
    if (!basic.totalNum) basic.totalNum = songData.totalNum;
    return albumDto(basic, songs);
  });
}

function streamFilenames(mid, quality) {
  var m500 = "M500" + mid + mid + ".mp3";
  var m800 = "M800" + mid + mid + ".mp3";
  var f000 = "F000" + mid + mid + ".flac";
  var q = String(quality || "exhigh");
  if (q === "standard") return [m500, m800];
  if (q === "lossless" || q === "hires") return [f000, m800, m500];
  return [m800, m500];
}

function streamMime(filename) {
  return String(filename || "").indexOf("F000") === 0 ? "audio/flac" : "audio/mpeg";
}

function resolveStream(args) {
  var mid = String(args.id || "");
  if (!mid) throw new Error("缺少歌曲 ID");
  var guid = String(Math.floor(1000000000 + Math.random() * 9000000000));
  var filenames = streamFilenames(mid, args.quality);
  var songmid = [];
  var songtype = [];
  for (var n = 0; n < filenames.length; n++) {
    songmid.push(mid);
    songtype.push(0);
  }
  return loadCookies().then(function (cookies) {
    // 登录态下 param.uin 必须是真实 uin;写死 "0" 会让 vkey 服务按匿名处理,
    // 于是连会员歌也拿不到 purl。
    var uin = musicKey(cookies) ? musicUin(cookies) : "0";
    return musicu({
      req_1: {
        module: "music.vkey.GetVkey",
        method: "UrlGetVkey",
        param: {
          guid: guid, songmid: songmid, songtype: songtype,
          uin: uin, loginflag: 1, platform: "20", filename: filenames
        }
      }
    });
  }).then(function (body) {
    var data = body.req_1 && body.req_1.data || {};
    // 不要用 data.sip:它目前恒为 aqqmusic.tc.qq.com,不在 plugin.json 的
    // networkDomains 里,宿主会以 "stream URL outside its grant" 拒收整首歌。
    // 各 CDN 主机对同一个 purl 可互换,固定用已声明的 STREAM_HOST 即可。
    var host = STREAM_HOST;
    var infos = data.midurlinfo || [];
    for (var i = 0; i < filenames.length; i++) {
      for (var j = 0; j < infos.length; j++) {
        var info = infos[j] || {};
        if (String(info.filename) === filenames[i] && info.purl) {
          return {
            url: host + info.purl, headers: {}, mimeType: streamMime(filenames[i]),
            expiresAtMs: Date.now() + 15 * 60 * 1000, trial: false, cacheable: true
          };
        }
      }
    }
    // 官方拿不到 purl(会员歌/无版权/未登录)时先试音源解锁,它关掉或没命中才报错。
    return unblock.resolve({
      songId: mid,
      quality: args.quality,
      songDetails: function () { return songDetails({ ids: [mid] }, true); }
    }).then(function (stream) {
      if (stream) return stream;
      return loadCookies().then(function (cookies) {
        throw new Error(musicKey(cookies)
          ? "歌曲暂无可用播放地址(可能是 VIP 歌曲或无版权)"
          : "需要登录:请到设置 → QQ音乐 → 登录(粘贴 QQ 音乐 Cookie)后播放");
      });
    });
  }, function (error) {
    var text = error && error.message ? String(error.message) : String(error || "");
    if (/timed?\s*out|timeout|connect|reset|unreachable|network|ECONN|ETIMEDOUT|socket/i.test(text)) {
      throw new Error("官方音源暂时连不上,请稍后重试");
    }
    throw error;
  });
}

var BASE64_CHARS = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";

function decodeBase64Utf8(input) {
  var clean = String(input || "")
      .replace(/\s+/g, "")
      .replace(/-/g, "+")
      .replace(/_/g, "/");
  if (!clean) return "";
  var bytes = [];
  for (var i = 0; i < clean.length; i += 4) {
    var c1 = BASE64_CHARS.indexOf(clean.charAt(i));
    var c2 = i + 1 < clean.length ? BASE64_CHARS.indexOf(clean.charAt(i + 1)) : -1;
    if (c1 < 0 || c2 < 0) break;
    bytes.push((c1 << 2) | (c2 >> 4));
    var ch3 = i + 2 < clean.length ? clean.charAt(i + 2) : "=";
    var c3 = ch3 === "=" ? -1 : BASE64_CHARS.indexOf(ch3);
    if (c3 >= 0) {
      bytes.push(((c2 & 15) << 4) | (c3 >> 2));
      var ch4 = i + 3 < clean.length ? clean.charAt(i + 3) : "=";
      var c4 = ch4 === "=" ? -1 : BASE64_CHARS.indexOf(ch4);
      if (c4 >= 0) {
        bytes.push(((c3 & 3) << 6) | c4);
      }
    }
  }
  var out = "";
  var j = 0;
  while (j < bytes.length) {
    var b1 = bytes[j];
    if (b1 < 0x80) {
      out += String.fromCharCode(b1);
      j += 1;
    } else if ((b1 & 0xE0) === 0xC0 && j + 1 < bytes.length && (bytes[j + 1] & 0xC0) === 0x80) {
      var cp2 = ((b1 & 0x1F) << 6) | (bytes[j + 1] & 0x3F);
      out += cp2 >= 0x80 ? String.fromCharCode(cp2) : "\uFFFD";
      j += 2;
    } else if ((b1 & 0xF0) === 0xE0 && j + 2 < bytes.length
        && (bytes[j + 1] & 0xC0) === 0x80 && (bytes[j + 2] & 0xC0) === 0x80) {
      var cp3 = ((b1 & 0x0F) << 12) | ((bytes[j + 1] & 0x3F) << 6) | (bytes[j + 2] & 0x3F);
      out += (cp3 >= 0x800 && (cp3 < 0xD800 || cp3 > 0xDFFF)) ? String.fromCharCode(cp3) : "\uFFFD";
      j += 3;
    } else if ((b1 & 0xF8) === 0xF0 && j + 3 < bytes.length
        && (bytes[j + 1] & 0xC0) === 0x80 && (bytes[j + 2] & 0xC0) === 0x80
        && (bytes[j + 3] & 0xC0) === 0x80) {
      var cp4 = ((b1 & 0x07) << 18) | ((bytes[j + 1] & 0x3F) << 12)
          | ((bytes[j + 2] & 0x3F) << 6) | (bytes[j + 3] & 0x3F);
      if (cp4 >= 0x10000 && cp4 <= 0x10FFFF) {
        var offset = cp4 - 0x10000;
        out += String.fromCharCode(0xD800 + (offset >> 10), 0xDC00 + (offset & 0x3FF));
      } else {
        out += "\uFFFD";
      }
      j += 4;
    } else {
      out += "\uFFFD";
      j += 1;
    }
  }
  return out;
}

function fromCodePointSafe(cp) {
  if (!isFinite(cp) || cp < 0 || cp > 0x10FFFF) return "";
  if (cp >= 0xD800 && cp <= 0xDFFF) return "\uFFFD";
  if (cp <= 0xFFFF) return String.fromCharCode(cp);
  var offset = cp - 0x10000;
  return String.fromCharCode(0xD800 + (offset >> 10), 0xDC00 + (offset & 0x3FF));
}

function decodeLyricEntities(text) {
  return String(text || "")
      .replace(/&#x([0-9a-fA-F]+);/g, function (match, hex) {
        var decoded = fromCodePointSafe(parseInt(hex, 16));
        return decoded || match;
      })
      .replace(/&#(\d+);/g, function (match, dec) {
        var decoded = fromCodePointSafe(parseInt(dec, 10));
        return decoded || match;
      })
      .replace(/&lt;/g, "<")
      .replace(/&gt;/g, ">")
      .replace(/&quot;/g, "\"")
      .replace(/&apos;/g, "'")
      .replace(/&amp;/g, "&");
}

function decodeLyricField(raw) {
  var text = String(raw || "");
  if (!text || !text.replace(/\s+/g, "")) return "";
  if (/^\s*\[/.test(text)) return decodeLyricEntities(text);
  return decodeLyricEntities(decodeBase64Utf8(text));
}

function cleanTranslationLrc(raw) {
  var text = String(raw || "");
  if (!text) return "";
  var lines = text.split(/\r\n|\r|\n/);
  var kept = [];
  var timedCount = 0;
  for (var i = 0; i < lines.length; i++) {
    var line = lines[i].replace(/^\uFEFF/, "").replace(/^\s+|\s+$/g, "");
    if (!line) continue;
    var rest = line;
    var hasTime = false;
    while (/^\[\d+:\d+(?:[.:]\d+)?\]/.test(rest)) {
      hasTime = true;
      rest = rest.replace(/^\[\d+:\d+(?:[.:]\d+)?\]/, "");
    }
    if (hasTime) {
      var body = rest.replace(/^\s+|\s+$/g, "");
      if (!body || body === "//") continue;
      timedCount += 1;
      kept.push(line);
    } else {
      kept.push(line);
    }
  }
  return timedCount > 0 ? kept.join("\n") : "";
}

function isValidDecodedLyric(text) {
  var s = String(text || "");
  if (!s || !/\[\d+:\d+/.test(s)) return false;
  if (/[\x00-\x08\x0B\x0C\x0E-\x1F]/.test(s)) return false;
  var nonSpace = 0;
  var bad = 0;
  for (var i = 0; i < s.length; i++) {
    var code = s.charCodeAt(i);
    if (code <= 0x20) continue;
    nonSpace += 1;
    if (code === 0xFFFD) bad += 1;
  }
  return nonSpace > 0 && bad * 10 <= nonSpace;
}

function buildLyricAssets(lyricText, transText) {
  var lyric = String(lyricText || "");
  if (!isValidDecodedLyric(lyric)) return { assets: [] };
  var assets = [{ format: "lrc", role: "original", text: lyric }];
  var trans = cleanTranslationLrc(transText);
  if (isValidDecodedLyric(trans)) {
    assets.push({ format: "lrc", role: "translation", text: trans });
  }
  return { assets: assets };
}

function legacyLyrics(mid) {
  // 旧接口在 2026 年起常返回空 trans,仅作 PlayLyricInfo 无结果或失败时的兜底。
  return httpGetJson(SEARCH_HOST + "/lyric/fcgi-bin/fcg_query_lyric_new.fcg?songmid="
      + encodeURIComponent(mid) + "&format=json&nobase64=1&g_tk=5381",
      REF_LYRIC, UA_MOBILE).then(function (body) {
    return buildLyricAssets(
      decodeLyricEntities(body && body.lyric ? body.lyric : ""),
      decodeLyricEntities(body && body.trans ? body.trans : "")
    );
  });
}

function fetchPlayLyricInfo(mid, anonymous) {
  var lyricReq = {
    module: "music.musichallSong.PlayLyricInfo",
    method: "GetPlayLyricInfo",
    param: { songMID: mid, trans: 1, roma: 0, qrc: 0, crypt: 0 }
  };
  var callPromise = anonymous
      ? httpPostJson(MUSICU, {
          comm: {
            cv: 4747474, ct: 24, format: "json", inCharset: "utf-8", outCharset: "utf-8",
            notice: 0, platform: "yqq.json", needNewCode: 1, uin: "0",
            g_tk: 5381, g_tk_new_20200303: 5381
          },
          lyric: lyricReq
        }, REF_BASE)
      : musicu({ lyric: lyricReq });
  return callPromise.then(function (body) {
    var node = (body && body.lyric) || {};
    var data = node.data || {};
    return buildLyricAssets(
      decodeLyricField(data.lyric),
      decodeLyricField(data.trans)
    );
  });
}

function lyrics(args) {
  var mid = String((args && args.id) || "");
  if (!mid) return Promise.resolve({ assets: [] });
  return loadCookies().then(function (cookies) {
    if (!musicKey(cookies)) {
      return fetchPlayLyricInfo(mid, true).then(function (payload) {
        return payload.assets.length > 0 ? payload : legacyLyrics(mid);
      }, function () {
        return legacyLyrics(mid);
      });
    }
    return fetchPlayLyricInfo(mid, false).then(function (payload) {
      if (payload.assets.length > 0) return payload;
      return fetchPlayLyricInfo(mid, true).then(function (anonPayload) {
        return anonPayload.assets.length > 0 ? anonPayload : legacyLyrics(mid);
      }, function () {
        return legacyLyrics(mid);
      });
    }, function () {
      return fetchPlayLyricInfo(mid, true).then(function (anonPayload) {
        return anonPayload.assets.length > 0 ? anonPayload : legacyLyrics(mid);
      }, function () {
        return legacyLyrics(mid);
      });
    });
  });
}

function account() {
  return Promise.all([loadCookies(), loadSession()]).then(function (both) {
    var cookies = both[0];
    var session = both[1] || {};
    var uin = musicUin(cookies);
    var key = musicKey(cookies);
    if (!key || uin === "0") return { loggedIn: false };
    // 扫码登录时服务端顺带回了昵称,粘贴/网页登录没有,所以昵称统一去用户资料
    // 接口取,拿不到才退回会话里的旧值,最后才是 QQ 号。
    var fallback = {
      loggedIn: true, id: uin,
      displayName: session.nick || ("QQ " + uin),
      avatarUrl: secureUrl(session.logo || ""),
      membershipTier: 0, level: 0, signature: ""
    };
    return musicu({
      info: {
        module: "userInfo.BaseUserInfoServer",
        method: "get_user_baseinfo_v2",
        param: { vec_uin: [uin] }
      },
      vip: {
        module: "userInfo.VipQueryServer",
        method: "SRFVipQuery_V2",
        param: { uin_list: [uin] }
      }
    }).then(function (body) {
      var profile = ((body.info && body.info.data || {}).map_userinfo || {})[uin] || {};
      var vip = ((body.vip && body.vip.data || {}).infoMap || {})[uin] || {};
      return {
        loggedIn: true, id: uin,
        displayName: profile.nick || fallback.displayName,
        avatarUrl: secureUrl(profile.headurl || session.logo || ""),
        // 宿主只用它区分普通/会员,超级会员单列一档。
        membershipTier: Number(vip.iSuperVip || 0) ? 2 : (Number(vip.iVipFlag || 0) ? 1 : 0),
        level: Number(vip.iCurLevel || 0),
        signature: profile.desc || profile.mark || ""
      };
    }, function () { return fallback; });
  });
}

/** ptqrshow returns the QR as a PNG directly; the qrsig cookie it also sets is
 *  this whole challenge's identity — ptqrtoken and the poll below are both
 *  derived from it, never from anything read out of the image itself. */
function qqBeginChallenge() {
  var query = formEncode({
    appid: QQ_APPID, e: 2, l: "M", s: 3, d: 72, v: 4, t: Math.random(),
    daid: QQ_DAID, pt_3rd_aid: QQ_PT_3RD_AID
  });
  return httpRaw("GET", PTQRSHOW + "?" + query, { referer: REF_XUI, base64: true })
      .then(function (response) {
        if (response.status < 200 || response.status >= 300) {
          throw new Error("获取二维码失败: HTTP " + response.status);
        }
        var qrsig = setCookieValue(response.setCookies, "qrsig");
        var png = String(response.bodyBase64 || "");
        if (!qrsig || !png) throw new Error("未能获取登录二维码");
        return {
          id: qrsig, methodId: "qqqr", status: "waiting",
          qrImageBase64: png,
          expiresAtMs: Date.now() + 5 * 60 * 1000
        };
      });
}

/** ptqrlogin's body is old-school JSONP: ptuiCB('<code>','0','<url or empty>',
 *  '0','',''). Codes: 0 done (url carries uin + ptsigx), 66 waiting, 67 scanned
 *  awaiting confirmation, 65 expired, 68 refused on the phone. Anything else —
 *  including a network hiccup, this is effectively a 20s long poll — is treated
 *  as still waiting, same defensive default the old WeChat poll used. */
function qqPollOnce(qrsig) {
  var params = formEncode({
    u1: "https://graph.qq.com/oauth2.0/login_jump", ptqrtoken: hash33(qrsig),
    ptredirect: 0, h: 1, t: 1, g: 1, from_ui: 1, ptlang: 2052,
    action: "0-0-" + Date.now(), js_ver: 20102616, js_type: 1, pt_uistyle: 40,
    aid: QQ_APPID, daid: QQ_DAID, pt_3rd_aid: QQ_PT_3RD_AID, has_onekey: 1
  });
  return httpRaw("GET", PTQRLOGIN + "?" + params,
      { referer: REF_XUI, cookie: "qrsig=" + qrsig, timeoutMs: 20000 }).then(function (response) {
    var args = [];
    var re = /'((?:\\.|[^'])*)'/g, m;
    while ((m = re.exec(String(response.body || "")))) args.push(m[1]);
    if (!args.length) return { status: "waiting" };
    switch (args[0]) {
      case "0": return { status: "success", url: args[2] || "" };
      case "67": return { status: "scanned" };
      case "65": return { status: "expired" };
      case "68": return { status: "failed", message: "已在手机上取消登录" };
      default: return { status: "waiting" };
    }
  });
}

/**
 * Finishes a successful scan. check_sig mints the graph.qq.com session
 * cookies (its own redirect is never followed — followRedirects: false — the
 * redirect exists only to set them), oauth2.0/authorize exchanges that
 * session for a one-time code (found in ITS OWN redirect's Location, same
 * reason neither hop can auto-follow), and QQLogin turns the code into a QQ
 * 音乐 musickey.
 */
function qqAuthorize(uin, ptsigx) {
  var checkSigParams = formEncode({
    uin: uin, pttype: 1, service: "ptqrlogin", nodirect: 0, ptsigx: ptsigx,
    s_url: "https://graph.qq.com/oauth2.0/login_jump", ptlang: 2052, ptredirect: 100,
    aid: QQ_APPID, daid: QQ_DAID, j_later: 0, low_login_hour: 0, regmaster: 0,
    pt_login_type: 3, pt_aid: 0, pt_aaid: 16, pt_light: 0, pt_3rd_aid: QQ_PT_3RD_AID
  });
  return httpRaw("GET", CHECK_SIG + "?" + checkSigParams, { referer: REF_XUI, followRedirects: false })
      .then(function (checkSigResp) {
        var pSkey = setCookieValue(checkSigResp.setCookies, "p_skey");
        if (!pSkey) throw new Error("登录会话建立失败(未取得 p_skey)");
        var authorizeBody = formEncode({
          response_type: "code", client_id: QQ_PT_3RD_AID, redirect_uri: QQ_REDIRECT_URI,
          scope: "get_user_info,get_app_friends", state: "state", switch: "", from_ptlogin: 1,
          src: 1, update_auth: 1, openapi: "1010_1030", g_tk: gtk(pSkey),
          auth_time: Date.now(), ui: uuid4()
        });
        return httpRaw("POST", OAUTH_AUTHORIZE, {
          referer: REF_XUI, followRedirects: false,
          contentType: "application/x-www-form-urlencoded", body: authorizeBody,
          cookie: cookieHeaderFromSetCookies(checkSigResp.setCookies)
        });
      }).then(function (authorizeResp) {
        var location = headerValue(authorizeResp.headers, "Location");
        var match = /[?&]code=([^&]+)/.exec(location || "");
        if (!match) throw new Error("登录换取凭据失败(未取得 code)");
        return qqExchangeCode(decodeURIComponent(match[1]));
      });
}

function headerValue(headers, name) {
  var key = Object.keys(headers || {}).filter(function (k) {
    return k.toLowerCase() === name.toLowerCase();
  })[0];
  return key ? headers[key] : "";
}

/** Same musicu() exchange shape the old WeChat flow used, just pointed at
 *  QQConnectLogin.LoginServer/QQLogin instead of music.login.LoginServer/Login
 *  (and no strAppid — that was WeChat's OAuth app id, meaningless here). */
function qqExchangeCode(code) {
  return httpPostJson(MUSICU, {
    comm: { tmeLoginType: 2, format: "json", inCharset: "utf-8", outCharset: "utf-8" },
    req_1: { module: "QQConnectLogin.LoginServer", method: "QQLogin", param: { code: code } }
  }, REF_BASE).then(function (body) {
    var data = body.req_1 && body.req_1.data || {};
    var key = String(data.musickey || "");
    var id = String(data.musicid || data.str_musicid || data.uin || "");
    if (!key || !id) throw new Error("QQ 登录未返回有效凭据");
    // "cookies" 只放 cookie 形态的字段 —— musicu() 会把它整份拼进 Cookie 头。
    var cookies = {
      uin: id, musicid: id, musickey: key, qqmusic_key: key, qm_keyst: key
    };
    var session = {
      loginType: Number(data.loginType || 2),
      refreshToken: String(data.refresh_token || ""),
      unionid: String(data.unionid || ""),
      nick: String(data.nick || data.nickname || ""),
      logo: String(data.logo || data.headurl || "")
    };
    return call("credentials.put", { key: "cookies", value: JSON.stringify(cookies) })
      .then(function () { return saveSession(session); })
      .then(function () {
        return {
          loggedIn: true, id: id,
          displayName: session.nick || ("QQ " + id),
          avatarUrl: session.logo, membershipTier: 0, level: 0, signature: ""
        };
      });
  });
}

function login(args) {
  switch (args.operation) {
    case "methods": {
      return [{
        // The real QQ-scan QR (ptqrshow) used to be unreachable here: it only
        // returns a PNG, and the host's login protocol used to only accept a
        // text string it would encode into a QR itself — so this used to fall
        // back to "scan with WeChat" instead, which confused anyone who
        // naturally reached for the QQ app. qrImageBase64 (below) is what
        // closes that gap.
        id: "qqqr", type: "qr", label: "QQ 扫码",
        instructions: "打开手机 QQ,「扫一扫」这个二维码即可登录。"
      }, {
        id: "web", type: "web", label: "QQ / 微信登录",
        instructions: "打开 QQ 音乐官方登录页，用 QQ 或微信登录后自动返回。",
        webUrl: "https://y.qq.com/portal/profile.html",
        cookieUrl: "https://y.qq.com",
        credentialCookieName: "qm_keyst"
      }, {
        id: "cookie", type: "credential", label: "Cookie",
        instructions: "在 QQ 音乐客户端/网页登录后,复制含 musickey 的 Cookie(如抓包 qqmusic.music.qq.com 请求头)。" +
          "插件会提取 musickey 与 uin 并加密保存,用于 Vkey 播放。",
        credentialLabel: "QQ 音乐 Cookie"
      }];
    }
    case "begin":
      if (args.methodId !== "qqqr") {
        throw new Error("该登录方式不需要创建挑战");
      }
      return qqBeginChallenge();
    case "poll": {
      var qrsig = String(args.challengeId || "");
      if (!qrsig) throw new Error("缺少登录挑战 ID");
      var waiting = { id: qrsig, methodId: "qqqr", status: "waiting" };
      return qqPollOnce(qrsig).then(function (result) {
        if (result.status === "scanned" || result.status === "expired") {
          return { id: qrsig, methodId: "qqqr", status: result.status };
        }
        if (result.status === "failed") {
          return { id: qrsig, methodId: "qqqr", status: "failed", message: result.message || "" };
        }
        if (result.status === "success") {
          var uinMatch = /[?&]uin=([^&]+)/.exec(result.url || "");
          var sigxMatch = /[?&]ptsigx=([^&]+)/.exec(result.url || "");
          if (!uinMatch || !sigxMatch) {
            return { id: qrsig, methodId: "qqqr", status: "failed", message: "登录响应缺少必要参数" };
          }
          return qqAuthorize(decodeURIComponent(uinMatch[1]), decodeURIComponent(sigxMatch[1]))
              .then(function (profile) {
                return { id: qrsig, methodId: "qqqr", status: "success", account: profile };
              }, function (error) {
                return { id: qrsig, methodId: "qqqr", status: "failed",
                  message: String(error && error.message || error) };
              });
        }
        return waiting;
      }, function () { return waiting; });
    }
    case "submit": {
      var cookieStr = String(args.credential || "");
      if (!cookieStr) return { methodId: args.methodId, status: "failed", message: "Cookie 为空" };
      var parsed = {};
      cookieStr.split(";").forEach(function (part) {
        var at = part.indexOf("=");
        if (at <= 0) return;
        var name = part.slice(0, at).trim();
        var value = part.slice(at + 1).trim();
        if (name) parsed[decodeURIComponent(name)] = decodeURIComponent(value);
      });
      var uin = musicUin(parsed);
      var key = musicKey(parsed);
      if (!key) {
        return { methodId: args.methodId, status: "failed",
          message: "Cookie 中找不到 musickey/qm_keyst/qqmusic_key" };
      }
      return call("credentials.put", { key: "cookies", value: JSON.stringify(parsed) })
        // 上一次扫码登录留下的 session 会用它自己的 loginType/昵称盖掉这份新
        // Cookie 的登录态,必须一起清掉。
        .then(function () { return call("credentials.delete", { key: "session" }); },
              function () { return call("credentials.delete", { key: "session" }); })
        .then(function () { return account(); }, function () { return null; })
        .then(function (profile) {
          return { methodId: args.methodId, status: "success",
            account: profile && profile.loggedIn ? profile
              : { loggedIn: true, id: uin, displayName: "QQ " + uin,
                  avatarUrl: "", membershipTier: 0, level: 0, signature: "" } };
        });
    }
    case "logout":
      return call("credentials.delete", { key: "cookies" })
        .then(function () { return call("credentials.delete", { key: "session" }); },
              function () { return call("credentials.delete", { key: "session" }); })
        .then(function () { return true; }, function () { return true; });
    default:
      throw new Error("未知登录操作");
  }
}

var unblock = require("./unblock");

module.exports = {
  handlers: {
    searchSongs: searchSongs,
    songDetails: songDetails,
    playlistDetails: playlistDetails,
    artistDetails: artistDetails,
    albumDetails: albumDetails,
    home: home,
    userPlaylists: userPlaylists,
    resolveStream: resolveStream,
    lyrics: lyrics,
    account: account,
    like: like,
    playlistMutation: playlistMutation,
    playlistReorder: playlistReorder,
    playlistCover: playlistCover,
    login: login,
    "ui.unblock": unblock.ui
  }
};
