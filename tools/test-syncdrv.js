// 同步驱动（syncdrv 代码块）的离线测试：legacy 驱动必须和原来的 Supabase 写法一模一样。
//
// 从 index.html 里按 `// ==== syncdrv:begin ====` / `// ==== syncdrv:end ====` 切出真代码，
// 放进带桩的 vm 上下文跑；再用正则检查调用点（save / pushCloud / waitSb）确实接上了。
//   用法：node tools/test-syncdrv.js
var fs = require("fs"), vm = require("vm"), path = require("path");

var NL = String.fromCharCode(10), CR = String.fromCharCode(13);
var SRC = fs.readFileSync(path.join(__dirname, "..", "index.html"), "utf8").split(CR).join("");
var src = SRC.split(NL);

function ln(pat, from) {
  for (var i = (from || 0); i < src.length; i++) if (src[i].indexOf(pat) >= 0) return i;
  throw new Error("找不到：" + pat);
}
var a = ln("// ==== syncdrv:begin ===="), b = ln("// ==== syncdrv:end ====", a);
var BLOCK = src.slice(a, b + 1).join(NL);

// 每组用例一套干净的运行环境。SOLO 默认 true：块末尾那句「meowly 驱动就启动」不在 vm 里自己跑，
// meowly 的用例直接调要测的函数。
function mk(over) {
  var ctx = {
    console: console, Date: Date, JSON: JSON, Object: Object, Array: Array, String: String,
    Promise: Promise, URLSearchParams: URLSearchParams, SOLO: true,
    SB: null, sbUser: null, sbUrl: "https://example.test", sbKey: "anon-key-1",
    LED: null, SYNC_KIND: "legacy", pulls: 0, statuses: [],
    pullCloud: function () { ctx.pulls++; },
    sbStatus: function (t, e) { ctx.statuses.push([t, !!e]); },
    fetchCalls: [],
    fetch: function (url, opt) {
      ctx.fetchCalls.push({ url: url, opt: opt });
      return Promise.resolve({ ok: true, status: 200, json: function () { return Promise.resolve({ access_token: "g1" }); } });
    }
  };
  Object.keys(over || {}).forEach(function (k) { ctx[k] = over[k]; });
  vm.createContext(ctx);
  // 切换开关（MOVE_OPEN、ROLLBACK_OPEN）每个用例自己显式定，不跟着页面里发布的值走（切换日会改成 true）：没传就是 false
  var block = BLOCK.replace(/var MOVE_OPEN=(true|false);/, function () { return "var MOVE_OPEN=" + !!(over && over.MOVE_OPEN) + ";"; })
    .replace(/var ROLLBACK_OPEN=(true|false);/, function () { return "var ROLLBACK_OPEN=" + !!(over && over.ROLLBACK_OPEN) + ";"; });
  vm.runInContext(block, ctx);
  return ctx;
}

var pass = 0, fail = 0;
var pending = [];
// 每个用例自己的 ok：异步断言也记在自己名下
function T(name, fn) {
  function ok(c, m) { if (c) pass++; else { fail++; console.log("  x [" + name + "] " + m); } }
  var r;
  try { r = fn(ok); } catch (e) { fail++; console.log("  x [" + name + "] " + e); return; }   // 同步抛错也只记在这个用例名下
  if (r && r.then) pending.push(r.catch(function (e) { fail++; console.log("  x [" + name + "] " + e); }));
}
var session = { data: { session: { access_token: "at1" } } };

T("pickSyncDriver", function (ok) {
  var c = mk();
  [
    ["kathychen47.github.io", "", "legacy"], ["kathychen47.github.io", "?sync=meowly", "legacy"],
    ["meowly.goalong.nz", "", "meowly"], ["meowly.goalong.nz", "?sync=legacy", "meowly"],
    ["meowly-staging.goalong.nz", "?sync=legacy", "legacy"], ["MEOWLY-STAGING.GOALONG.NZ", "", "meowly"],
    ["localhost", "", "meowly"], ["127.0.0.1", "?sync=legacy", "legacy"], ["", "", "legacy"], ["x.dev", "", "legacy"],
    ["x.dev", "?sync=meowly", "legacy"], ["localhost", "?sync=meowly", "meowly"]
  ].forEach(function (r) {
    ok(c.pickSyncDriver(r[0], new URLSearchParams(r[1])) === r[2], r[0] + r[1]);
  });
  ok(c.pickSyncDriver("localhost", null) === "meowly", "params 为 null 也不炸");
  ok(c.pickSyncDriver("kathychen47.github.io", null) === "legacy", "params 为 null 也不炸 (legacy)");
});

T("isMeowlyDriver 看 SYNC_KIND", function (ok) {
  ok(mk({ SYNC_KIND: "legacy" }).isMeowlyDriver() === false, "legacy");
  ok(mk({ SYNC_KIND: "meowly" }).isMeowlyDriver() === true, "meowly");
});

T("legacy cloudSignedIn 就是 SB&&sbUser", function (ok) {
  ok(mk({ SB: null, sbUser: { id: "u" } }).cloudSignedIn() === false, "SB=null");
  ok(mk({ SB: {}, sbUser: null }).cloudSignedIn() === false, "sbUser=null");
  ok(mk({ SB: {}, sbUser: { id: "u" } }).cloudSignedIn() === true, "都有");
});

T("legacy cloudUserId / cloudEmail", function (ok) {
  var c = mk({ SB: {}, sbUser: { id: "u1", email: "a@example.test" } });
  ok(c.cloudUserId() === "u1", "id");
  ok(c.cloudEmail() === "a@example.test", "email");
  var d = mk({ SB: {}, sbUser: { id: "u2" } });
  ok(d.cloudEmail() === "", "没有 email 字段 → 空串");
  var o = mk();
  ok(o.cloudUserId() === "" && o.cloudEmail() === "", "未登录 → 空串");
});

T("legacy cloudStore 原样返回 SB.storage.from(bucket)", function (ok) {
  var seen = [], bucket = { tag: "b" };
  var c = mk({ SB: { storage: { from: function (n) { seen.push(n); return bucket; } } }, sbUser: { id: "u" } });
  ok(c.cloudStore("dict") === bucket, "同一个对象");
  ok(seen.length === 1 && seen[0] === "dict", "from 的参数");
});

T("legacy gcalTokenRequest 打到 /functions/v1/gcal-token 并带会话", function (ok) {
  var c = mk({ SB: { auth: { getSession: function () { return Promise.resolve(session); } } }, sbUser: { id: "u" }, sbUrl: "https://example.test//" });
  return c.gcalTokenRequest().then(function (o) {
    var f = c.fetchCalls[0];
    ok(f && /\/functions\/v1\/gcal-token$/.test(f.url), "url " + (f && f.url));
    ok(f.url === "https://example.test/functions/v1/gcal-token", "尾斜杠被去掉");
    ok(f.opt.method === "POST", "POST");
    ok(f.opt.headers.Authorization === "Bearer at1", "Authorization");
    ok(f.opt.headers.apikey === "anon-key-1" && f.opt.headers["Content-Type"] === "application/json", "headers");
    ok(o && o.ok === true && o.st === 200 && o.j.access_token === "g1", "返回 {ok,st,j}");
  });
});

T("legacy gcalTokenRequest 没有 sbUrl 时返回 null", function (ok) {
  var c = mk({ SB: { auth: { getSession: function () { return Promise.resolve(session); } } }, sbUser: { id: "u" }, sbUrl: "" });
  return c.gcalTokenRequest().then(function (o) { ok(o === null, "null"); ok(c.fetchCalls.length === 0, "没发请求"); });
});

T("legacy gcalTokenRequest 没有会话时返回 null", function (ok) {
  var c = mk({ SB: { auth: { getSession: function () { return Promise.resolve({ data: { session: null } }); } } }, sbUser: { id: "u" } });
  return c.gcalTokenRequest().then(function (o) { ok(o === null, "null"); ok(c.fetchCalls.length === 0, "没发请求"); });
});

T("legacy akahuRequest 打到 /functions/v1/akahu-sync，body 原样", function (ok) {
  var c = mk({
    SB: { auth: { getSession: function () { return Promise.resolve(session); } } }, sbUser: { id: "u" }, sbUrl: "https://example.test//",
    fetch: function (url, opt) {
      c.fetchCalls.push({ url: url, opt: opt });
      return Promise.resolve({ ok: true, json: function () { return Promise.resolve({ txns: [] }); } });
    }
  });
  var body = JSON.stringify({ start: "2026-08-01T00:00:00Z" });
  return c.akahuRequest(body).then(function (o) {
    var f = c.fetchCalls[0];
    ok(/\/functions\/v1\/akahu-sync$/.test(f.url), "url");
    ok(f.url === "https://example.test/functions/v1/akahu-sync", "尾斜杠被去掉：" + f.url);
    ok(f.opt.method === "POST" && f.opt.headers.Authorization === "Bearer at1", "方法与会话");
    ok(f.opt.headers.apikey === "anon-key-1" && f.opt.headers["Content-Type"] === "application/json", "headers");
    ok(JSON.parse(f.opt.body).start === "2026-08-01T00:00:00Z" && f.opt.body === body, "body 原样");
    ok(o.ok === true && Array.isArray(o.j.txns), "返回 {ok,j}");
  });
});

T("legacy akahuRequest 响应不是 JSON → {ok:false,j:{error:bad_response}}", function (ok) {
  var c = mk({
    SB: { auth: { getSession: function () { return Promise.resolve(session); } } }, sbUser: { id: "u" },
    fetch: function () { return Promise.resolve({ ok: true, json: function () { return Promise.reject(new Error("x")); } }); }
  });
  return c.akahuRequest("{}").then(function (o) { ok(o.ok === false && o.j.error === "bad_response", "bad_response"); });
});

T("legacy akahuRequest 没有会话 → 拒绝 no_session（mnSync 靠它走连不上分支）", function (ok) {
  var c = mk({ SB: { auth: { getSession: function () { return Promise.resolve({ data: { session: null } }); } } }, sbUser: { id: "u" } });
  return c.akahuRequest("{}").then(function () { ok(false, "应拒绝"); }, function (e) { ok(e && e.message === "no_session", "no_session"); });
});

T("legacy cloudFnReady 要 SB、sbUser、sbUrl 都在", function (ok) {
  ok(mk({ SB: {}, sbUser: { id: "u" }, sbUrl: "https://example.test" }).cloudFnReady() === true, "齐全");
  ok(mk({ SB: {}, sbUser: { id: "u" }, sbUrl: "" }).cloudFnReady() === false, "sbUrl 空");
  ok(mk({ SB: null, sbUser: { id: "u" } }).cloudFnReady() === false, "SB 空");
  ok(mk({ SB: {}, sbUser: null }).cloudFnReady() === false, "sbUser 空");
  ok(mk({ SYNC_KIND: "meowly", SB: {}, sbUser: { id: "u" } }).cloudFnReady() === false, "meowly 暂为 false");
});

T("legacy akahuRequest sbUrl 为空 → 拒绝且不发请求", function (ok) {
  var c = mk({ SB: { auth: { getSession: function () { return Promise.resolve(session); } } }, sbUser: { id: "u" }, sbUrl: "" });
  return c.akahuRequest("{}").then(function () { ok(false, "应拒绝"); }, function () { ok(c.fetchCalls.length === 0, "没发请求"); });
});

T("mnSync 的闸用 cloudFnReady()", function (ok) {
  ok(/function mnSync\(\)\{[\s\S]{0,400}?if\(!cloudFnReady\(\)\)\{\s*mnStatus\("要先登录才能同步/.test(SRC), "mnSync gate");
});

T("legacy ledIsMember", function (ok) {
  ok(mk({ LED: null }).ledIsMember() === false, "无账本");
  ok(mk({ LED: { role: "owner" } }).ledIsMember() === false, "owner");
  ok(mk({ LED: { role: "member" } }).ledIsMember() === true, "member");
});

T("legacy syncSaved 空操作 / syncPullNow 调 pullCloud 并返回 Promise", function (ok) {
  var c = mk();
  ok(c.syncSaved("tt_x") === undefined, "syncSaved 无返回");
  ok(c.pulls === 0, "syncSaved 不拉取");
  var p = c.syncPullNow();
  ok(p && typeof p.then === "function", "返回 Promise");
  ok(c.pulls === 1, "调了 pullCloud");
  return p;
});

T("legacyReadonlyNote 写状态栏", function (ok) {
  var c = mk();
  c.legacyReadonlyNote();
  ok(c.statuses.length === 1 && c.statuses[0][0] === "旧网站已只读（数据在新网站）", "文案");
});

T("meowly 分支返回安全值（同步模块没加载时）", function (ok) {
  var c = mk({ SYNC_KIND: "meowly", SB: {}, sbUser: { id: "u" }, window: {} });
  ok(c.cloudSignedIn() === false, "cloudSignedIn false");
  var st = c.cloudStore("dict");
  var ps = ["upload", "download", "list", "createSignedUrl", "remove"].map(function (m) {
    return st[m]("x").then(function (r) { ok(r.data === null && r.error && r.error.message === "未登录", m); });
  });
  return Promise.all(ps.concat([
    c.gcalTokenRequest().then(function (o) { ok(o === null, "gcal null"); }),
    c.akahuRequest("{}").then(function (o) { ok(o.ok === false && o.j.error === "no_auth", "akahu no_auth"); }),
    c.syncPullNow().then(function () { ok(c.pulls === 0, "meowly 不调 pullCloud"); })
  ]));
});

// ---- 调用点 ----
T("pushCloud 开头先看 LEGACY_READONLY", function (ok) { ok(/function pushCloud\(\)\{if\(LEGACY_READONLY\)\{legacyReadonlyNote\(\);return;\}/.test(SRC), "pushCloud"); });
T("shareUp 开头先看 LEGACY_READONLY", function (ok) { ok(/function shareUp\(\)\{if\(LEGACY_READONLY\)\{legacyReadonlyNote\(\);return Promise\.resolve\(\);\}/.test(SRC), "shareUp"); });
T("save() 里账本推送也受 LEGACY_READONLY 管", function (ok) { ok(/if\(!LEGACY_READONLY&&LED&&!ledApplying/.test(SRC), "save ledger"); });
T("save() 末尾调用 syncSaved", function (ok) { ok(/schedulePush\(k\);syncSaved\(k\);return true;\}/.test(SRC), "save tail"); });
T("只有 legacy 才启动 Supabase", function (ok) { ok(/if\(!SOLO&&SYNC_KIND==="legacy"\)\(function waitSb/.test(SRC), "waitSb"); });
T("三个切换开关（LEGACY_READONLY、MOVE_OPEN、ROLLBACK_OPEN）都是布尔常量：只查形状，不钉值（切换日、回滚时会改值，测试自己显式设）", function (ok) {
  ok(/,LEGACY_READONLY=(true|false);/.test(SRC), "LEGACY_READONLY");
  ok(/var MOVE_OPEN=(true|false);/.test(SRC), "MOVE_OPEN");
  ok(/var ROLLBACK_OPEN=(true|false);/.test(SRC), "ROLLBACK_OPEN");
});
T("块外不再直接碰 Supabase 的几处调用点", function (ok) {
  var outside = src.slice(0, a).concat(src.slice(b + 1)).join(NL);
  ok(!/SB\.storage\.from\(/.test(outside), "还有 SB.storage.from");
  ok(!/functions\/v1\/(gcal-token|akahu-sync)/.test(outside), "还有直连 Edge Function");
});

// ======== meowly 驱动（Task 11）========
var JSDOM = require("jsdom").JSDOM;
// 页面真正的 esc（切同一行进来，转义规则和页面一字不差）
var ESC_SRC = src[ln("  function esc(s){")];
// 页面真正的笔记本镜像（pgOfScope、noteRow、noteMirror、reconcileNotes）：在块外，切出来放进 meowly 的上下文跑
var NOTES_SRC = src.slice(ln("  function pgOfScope(sc){"), ln("  var nbBooks={};")).join(NL);

function fakeLS(init, full) {
  var store = {};
  Object.keys(init || {}).forEach(function (k) { store[k] = init[k]; });
  return {
    store: store,
    get length() { return Object.keys(store).length; },
    key: function (i) { return Object.keys(store)[i]; },
    getItem: function (k) { return Object.prototype.hasOwnProperty.call(store, k) ? store[k] : null; },
    setItem: function (k, v) {
      if (full) { var e = new Error("The quota has been exceeded."); e.name = "QuotaExceededError"; throw e; }
      store[k] = String(v);
    },
    removeItem: function (k) { delete store[k]; }
  };
}

var IPHONE = "Mozilla/5.0 (iPhone; CPU iPhone OS 18_1 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.1 Mobile/15E148 Safari/604.1";
var WIN_CHROME = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36";
var SID1 = "a".repeat(64), SID2 = "b".repeat(64);
function sessionList() {
  return [
    { id: SID1, current: true, userAgent: IPHONE, createdAt: "2026-12-01T01:00:00.000Z", lastSeenAt: "2026-12-10T20:30:00.000Z" },
    { id: SID2, current: false, userAgent: WIN_CHROME, createdAt: "2026-12-02T01:00:00.000Z", lastSeenAt: "2026-12-09T03:05:00.000Z" }
  ];
}
function localWhen(iso) {
  var d = new Date(iso), p = function (n) { return (n < 10 ? "0" : "") + n; };
  return d.getFullYear() + "-" + p(d.getMonth() + 1) + "-" + p(d.getDate()) + " " + p(d.getHours()) + ":" + p(d.getMinutes());
}

// MeowlySync.createApi 的桩：记下每次调用，回应可以按用例换
// GET /api/spaces/:id/members 的默认回应（Task 12 简报里的那份）
function membersFixture() {
  return {
    members: [{ userId: "u1", email: "a@example.com", name: "A", role: "owner" }, { userId: "u2", email: "b@example.com", name: "B", role: "editor" }],
    invites: [{ email: "c@example.com", role: "editor" }]
  };
}
function fakeApi() {
  var api = {
    calls: { sessions: 0, deleteSession: [], logout: 0, me: 0, loginUrl: [], storage: [], googleToken: 0, googleConnect: 0, akahu: [],
      members: [], invite: [], removeMember: [], revokeInvite: [], history: [], create: [], order: [] },
    sessionsResult: { ok: true, status: 200, data: { sessions: sessionList() } },
    deleteResult: { ok: true, status: 204, data: null },
    logoutResult: { ok: true, status: 204, data: null },
    sessions: function () { api.calls.sessions++; return Promise.resolve(api.sessionsResult); },
    deleteSession: function (id) { api.calls.deleteSession.push(id); return Promise.resolve(api.deleteResult); },
    logout: function () { api.calls.logout++; return Promise.resolve(api.logoutResult); },
    loginUrl: function (r) { api.calls.loginUrl.push(r); return "/auth/google/start?returnTo=" + encodeURIComponent(r); },
    me: function () { api.calls.me++; return Promise.resolve({ ok: false, kind: "offline", status: 0, message: "离线，恢复后自动同步" }); },
    // ---- Task 12 ----
    buckets: {},
    storage: function (b) { api.calls.storage.push(b); return api.buckets[b] || (api.buckets[b] = { bucket: b }); },
    googleTokenResult: { ok: false, st: 404, j: { error: "no_refresh_token" } },
    googleToken: function () { api.calls.googleToken++; return Promise.resolve(api.googleTokenResult); },
    googleConnectResult: { ok: true, status: 200, data: { url: "https://accounts.google.com/o/oauth2/v2/auth?client_id=x" } },
    googleConnect: function () { api.calls.googleConnect++; return Promise.resolve(api.googleConnectResult); },
    akahuResult: { ok: true, j: { accounts: [], txns: [], start: "2026-12-01T00:00:00Z", truncated: false, at: "2026-12-12T00:00:00.000Z" } },
    akahuTransactions: function (b) { api.calls.akahu.push(b); return Promise.resolve(api.akahuResult); },
    membersResult: { ok: true, status: 200, data: membersFixture() },
    inviteResult: null,                                  // null = 照服务器那样回加了人之后的名单
    removeResult: { ok: true, status: 204, data: null },
    revokeResult: { ok: true, status: 204, data: null },
    historyResult: { ok: true, status: 200, data: { entries: [] } },
    createResult: { ok: true, status: 201, data: { space: { id: "ns", kind: "ledger", name: "家庭账本", role: "owner" }, copied: 3 } },
    spaces: {
      create: function (kind) { api.calls.create.push(kind); api.calls.order.push("create:" + kind); return Promise.resolve(api.createResult); },
      members: function (id) { api.calls.members.push(id); return Promise.resolve(api.membersResult); },
      invite: function (id, email, role) {
        api.calls.invite.push([id, email, role]); api.calls.order.push("invite:" + id + ":" + email + ":" + role);
        if (api.inviteResult) return Promise.resolve(api.inviteResult);
        var d = membersFixture(); d.invites.push({ email: email, role: role });
        api.membersResult = { ok: true, status: 200, data: d };
        return Promise.resolve({ ok: true, status: 200, data: d });
      },
      removeMember: function (id, uid) { api.calls.removeMember.push([id, uid]); api.calls.order.push("remove:" + id + ":" + uid); return Promise.resolve(api.removeResult); },
      revokeInvite: function (id, email) { api.calls.revokeInvite.push([id, email]); return Promise.resolve(api.revokeResult); },
      history: function (id, q) { api.calls.history.push([id, q]); return Promise.resolve(api.historyResult); }
    }
  };
  return api;
}
function fakeClient() {
  var cl = { notified: [], stopped: 0, pulls: 0 };
  cl.notifySaved = function (k, o) { cl.notified.push([k, o && o.intentional ? "intentional" : ""]); };
  cl.pullNow = function () { cl.pulls++; return Promise.resolve(); };
  cl.stop = function () { cl.stopped++; };
  cl.start = function () { return Promise.resolve(); };
  return cl;
}

// meowly 的 vm 环境：document 是一份只有相关元素的 jsdom，window.MeowlySync 是桩
function mkM(over) {
  over = over || {};
  // 和页面一样：横幅、登录的设备卡片都不在静态 HTML 里（meowly 下才由 JS 建）
  var dom = new JSDOM('<!DOCTYPE html><div id="set-sb-status"></div>' +
    // 和页面一样：账号页里只有登录那一块；搬家卡片、登录的设备卡片都是要用时才由 JS 建
    '<div class="set-pane" data-pane="account"><div class="set-item"><button id="acct-login">用 Google 登录</button><div id="acct-status"></div></div></div>' +
    '<button id="set-sb-auth">登录</button>' +
    '<div class="set-item"><input id="set-sb-url"></div><div class="set-item"><input id="set-sb-key"></div>' +
    // Task 12：日历设置那几个、记账页「👥 共享」按钮和它开的窗口、菜谱页
    '<div id="gcal-status">未连接</div><div id="gcal-auto"></div><button id="gcal-connect">重新授权</button><button id="gcal-relink" style="display:none">开启自动续期</button>' +
    '<button id="mn-share">👥 共享</button><div id="wbtool-body"></div><div id="food-body"></div>' +
    '<audio id="lt-audio"></audio><div id="lt-nomedia" hidden></div>');
  var api = fakeApi();
  var rec = { lsWarn: [], confirms: [], alerts: [], reloads: 0, reloadAll: 0, applyingDuring: [], archive: 0, reconcile: 0, extReady: 0, renders: 0,
    draws: 0, drawApplying: [], ltFix: 0 };
  var base = {
    SYNC_KIND: "meowly", document: dom.window.document, Error: Error, setTimeout: setTimeout, clearTimeout: clearTimeout,
    window: { MeowlySync: { createApi: function (o) { api.opts = o; return api; }, STATUS: { authExpired: "登录已过期，请重新登录", offline: "离线，恢复后自动同步", syncing: "同步中…" } },
      addEventListener: function () { } },
    navigator: { userAgent: IPHONE },
    location: { pathname: "/", search: "", hash: "", hostname: "meowly-staging.goalong.nz", href: "https://meowly-staging.goalong.nz/", reload: function () { rec.reloads++; } },
    LS: fakeLS(over.lsInit, over.lsFull),
    lsWarn: function (k) { rec.lsWarn.push(k); },
    ttConfirm: function (msg) { rec.confirms.push(msg); return Promise.resolve(rec.confirmAnswer !== false); },
    ttAlert: function (msg) { rec.alerts.push(msg); return Promise.resolve(); },
    load: function (k, d) { try { var v = base.LS.getItem(k); return v ? JSON.parse(v) : d; } catch (e) { return d; } },
    CLOUD_KEYS: ["tt_events", "tt_settings", "tt_words", "tt_txns", "tt_taxrec", "tt_wbtrash"],
    applyingCloud: false, pulledOnce: false, sbSettled: false, sharedIn: [], foodTab: "lib", state: { tab: "calendar" },
    // 真的 reloadAllFromStorage(later)：变量当场重读；传了 later 就把重画攒进去
    reloadAllFromStorage: function (later) {
      rec.reloadAll++; rec.applyingDuring.push(c.applyingCloud);
      var draw = function () { rec.draws++; rec.drawApplying.push(c.applyingCloud); };
      if (later) later.push(draw); else draw();
    },
    ltCfg: { view: "one" }, ltCfgFix: function () { rec.ltFix++; },
    gcalArchive: function () { rec.archive++; },
    reconcileNotes: function () { rec.reconcile++; return Promise.resolve(); },
    extReady: function () { rec.extReady++; },
    renderFood: function () { rec.renders++; },
    // ---- Task 12：页面里块外的几样（save 照页面那样写 JSON；记账页窗口和页面一样：mnOpenWin 把 fn() 画进 #wbtool-body）----
    save: function (k, v) { base.LS.setItem(k, JSON.stringify(v)); return true; },
    mnRulesWin: false, mnWinBtn: "", mnWinFn: null,
    mnOpenWin: function (title, fn, btnId) {
      rec.wins = (rec.wins || []).concat([title]);
      dom.window.document.getElementById("wbtool-body").innerHTML = fn();
      c.mnRulesWin = true; c.mnWinFn = fn; c.mnWinBtn = btnId;
    },
    wbtClose: function () { c.mnRulesWin = false; c.mnWinFn = null; c.mnWinBtn = ""; rec.closed = (rec.closed || 0) + 1; },
    shStatus: function (t, bad) { rec.sh = (rec.sh || []).concat([[t, !!bad]]); }
  };
  Object.keys(over).forEach(function (k) { if (k !== "lsInit" && k !== "lsFull") base[k] = over[k]; });
  var c = mk(base);
  vm.runInContext(ESC_SRC, c);
  c.rec = rec; c.api = api; c.doc = dom.window.document;
  return c;
}
function signIn(c) { c.meowlyMe = { id: "11111111-1111-4111-8111-111111111111", email: "a@example.test", name: "A" }; }
// 等异步链走完（几轮微任务 + 一个宏任务）
function settle() { return new Promise(function (r) { setTimeout(r, 0); }).then(function () { return new Promise(function (r) { setTimeout(r, 0); }); }); }

T("meowlyHost.writeKeyFromRemote 写满时抛错并调用 lsWarn", function (ok) {
  var c = mkM({ lsFull: true }), threw = null;
  try { c.meowlyHost.writeKeyFromRemote("tt_events", [{ id: "e1" }]); } catch (e) { threw = e; }
  ok(threw && threw.name === "QuotaExceededError", "原样重新抛出：" + (threw && threw.name));
  ok(c.rec.lsWarn.length === 1 && c.rec.lsWarn[0] === "tt_events", "lsWarn(k)：" + JSON.stringify(c.rec.lsWarn));
  ok(c.applyingCloud === false, "抛错之后 applyingCloud 也复原了");
  var d = mkM();
  d.meowlyHost.writeKeyFromRemote("tt_events", [{ id: "e1" }]);
  ok(d.LS.store.tt_events === '[{"id":"e1"}]', "正常写成 JSON");
  d.meowlyHost.writeKeyFromRemote("tt_events", undefined);
  ok(!("tt_events" in d.LS.store), "undefined = 删掉这个键");
  ok(d.rec.lsWarn.length === 0 && d.statuses.length === 0, "正常写不报警、不改状态");
});

T("meowlyHost.writeKeyFromRemote 写的时候 applyingCloud 为 true，且从不通知同步", function (ok) {
  var c = mkM(), seen = [];
  var cl = fakeClient();
  c.meowlyClient = cl;
  var real = c.LS.setItem;
  c.LS.setItem = function (k, v) { seen.push(c.applyingCloud); return real.call(c.LS, k, v); };
  c.meowlyHost.writeKeyFromRemote("tt_settings", { theme: "dark" });
  ok(seen.length === 1 && seen[0] === true, "写盘那一刻 applyingCloud=true");
  ok(c.applyingCloud === false, "写完复原");
  ok(cl.notified.length === 0, "不调 notifySaved");
});

T("meowlyHost.readKey 解析失败返回 undefined", function (ok) {
  var c = mkM({ lsInit: { tt_events: "{bad json", tt_settings: '{"theme":"dark"}', tt_todos: "null" } });
  ok(c.meowlyHost.readKey("tt_events") === undefined, "坏 JSON → undefined");
  ok(c.meowlyHost.readKey("tt_words") === undefined, "没有 → undefined");
  ok(c.meowlyHost.readKey("tt_settings").theme === "dark", "好的照常解析");
  ok(c.meowlyHost.readKey("tt_todos") === null, "存的是 null 就是 null");
  var d = mkM();
  d.LS.getItem = function () { throw new Error("SecurityError"); };
  ok(d.meowlyHost.readKey("tt_events") === undefined, "localStorage 读不了 → undefined，不抛");
});

T("meowlyHost.afterRemoteApply：重读内存；merge 也等第一次「已同步」（整个拉完）才补「对完账」那几步（PR C 复审 M3）", function (ok) {
  var c = mkM();
  c.meowlyHost.afterRemoteApply(["tt_events"]);
  ok(c.rec.reloadAll === 1 && c.rec.applyingDuring[0] === true, "applyingCloud=true 时 reloadAllFromStorage");
  ok(c.applyingCloud === false, "之后复原");
  ok(c.pulledOnce === false && c.sbSettled === false, "拉到第一页还不算对完账：pulledOnce、sbSettled 没动");
  ok(c.rec.archive === 0 && c.rec.reconcile === 0 && c.rec.extReady === 0, "拉到第一页：不归档、不对笔记、不叫扩展");
  c.meowlyHost.afterRemoteApply(["tt_settings"]);
  ok(c.rec.reloadAll === 2, "每次都重读");
  c.meowlyHost.setStatus("同步中…", "busy");
  ok(c.rec.archive === 0 && c.pulledOnce === false, "「同步中…」也不算");
  c.meowlyHost.setStatus("已同步 ✓（09:30）", "ok");
  ok(c.pulledOnce === true && c.sbSettled === true, "第一次「已同步」：pulledOnce、sbSettled");
  ok(c.rec.archive === 1 && c.rec.reconcile === 1 && c.rec.extReady === 1, "gcalArchive、reconcileNotes、extReady 各一次");
  c.meowlyHost.afterRemoteApply(["tt_events"]);
  c.meowlyHost.setStatus("已同步 ✓（09:31）", "ok");
  ok(c.rec.archive === 1 && c.rec.reconcile === 1 && c.rec.extReady === 1, "之后不再补");
  var d = mkM();
  d.reloadAllFromStorage = function () { throw new Error("boom"); };
  var threw = false;
  try { d.meowlyHost.afterRemoteApply(["tt_events"]); } catch (e) { threw = true; }
  ok(threw && d.applyingCloud === false, "重读抛错：错误交给同步客户端记，applyingCloud 复原");
});

T("meowly 重读：变量当场重读，重画攒成一拍（一阵连续的 afterRemoteApply 只画一次）", function (ok) {
  var c = mkM();
  c.meowlyHost.afterRemoteApply(["tt_events"]);
  c.meowlyHost.afterRemoteApply(["tt_settings"]);
  c.meowlyHost.afterRemoteApply(["tt_words"]);
  ok(c.rec.reloadAll === 3, "变量每次都当场重读（合同：afterRemoteApply 返回时内存已经对齐）");
  ok(c.rec.draws === 0, "重画没有当场做，实际 " + c.rec.draws);
  return settle().then(function () {
    ok(c.rec.draws === 1, "下一拍只画一次，实际 " + c.rec.draws);
    ok(c.rec.drawApplying[0] === true && c.applyingCloud === false, "重画时 applyingCloud=true（applyTheme 那次存盘不算本机改动），之后复原");
    c.meowlyHost.afterRemoteApply(["tt_events"]);
    return settle();
  }).then(function () {
    ok(c.rec.draws === 2, "下一阵再画一次");
  });
});

T("meowly 重读也重读精听设置 tt_ltcfg（旧的重读漏了它）", function (ok) {
  var c = mkM({ lsInit: { tt_ltcfg: '{"view":"all","speed":1.5}' } });
  c.meowlyHost.afterRemoteApply(["tt_ltcfg"]);
  ok(c.ltCfg.view === "all" && c.ltCfg.speed === 1.5, "ltCfg 换成盘上的：" + JSON.stringify(c.ltCfg));
  ok(c.rec.ltFix === 1, "再补一遍默认值（ltCfgFix）");
  var d = mkM();
  d.meowlyHost.afterRemoteApply(["tt_ltcfg"]);
  ok(JSON.stringify(d.ltCfg) === "{}" && d.rec.ltFix === 1, "盘上没有：不留旧的，从默认值重来");
});

T("meowly 换账号（replace）：清本机那一下不算对完账，第一次「已同步」才补归档那几步", function (ok) {
  var c = mkM();
  c.meowlyHost.afterRemoteApply(["tt_events", "tt_settings"]);   // 客户端清掉本机云键
  ok(c.rec.archive === 0 && c.rec.reconcile === 0 && c.rec.extReady === 0 && c.sbSettled === false, "清本机时不归档、不对笔记");
  c.meowlyHost.afterRemoteApply(["tt_events"]);                  // 拉到的第一页
  ok(c.rec.archive === 0, "拉第一页也还不算（要等整个拉完）");
  c.meowlyHost.setStatus("已同步 ✓（09:30）", "ok");
  ok(c.rec.archive === 1 && c.rec.reconcile === 1 && c.rec.extReady === 1 && c.sbSettled === true, "第一次「已同步」：补上");
});

T("meowlyHost.afterRemoteApply：tt_sharedin 重新读进内存，在菜谱分享页时重画", function (ok) {
  var c = mkM({ lsInit: { tt_sharedin: '[{"owner_id":"x"}]' } });
  c.meowlyHost.afterRemoteApply(["tt_sharedin"]);
  ok(c.sharedIn.length === 1 && c.sharedIn[0].owner_id === "x", "sharedIn 换成盘上的");
  ok(c.rec.renders === 0, "不在分享页不重画");
  c.state.tab = "food"; c.foodTab = "share";
  c.meowlyHost.afterRemoteApply(["tt_syncspaces"]);
  ok(c.rec.renders === 1, "空间变了、正在分享页 → 重画");
  c.meowlyHost.afterRemoteApply(["tt_events"]);
  ok(c.rec.renders === 1, "无关的键不重画");
});

T("meowlyHost.setStatus：状态栏按文字显示，离线和登录过期出横幅，同步好了收起", function (ok) {
  var c = mkM();
  c.meowlyHost.setStatus("同步中…", "busy");
  ok(c.statuses[0][0] === "同步中…" && c.statuses[0][1] === false, "busy 不标红");
  ok(c.doc.getElementById("sync-banner") === null, "横幅要用到才建（页面里没有静态的）");
  c.meowlyHost.setStatus("离线，恢复后自动同步（3 条待上传）", "offline");
  var bn = c.doc.getElementById("sync-banner");
  ok(!bn.hidden && bn.textContent === "离线，恢复后自动同步（3 条待上传）", "离线横幅：" + bn.textContent);
  c.meowlyHost.setStatus("同步中…", "busy");
  ok(!bn.hidden, "离线时每次重试先报「同步中…」：横幅不跟着闪");
  c.meowlyHost.setStatus("同步出错：<img src=x onerror=alert(1)>", "error");
  ok(c.statuses[c.statuses.length - 1][1] === true, "error 标红");
  ok(bn.hidden, "不是离线就收起离线横幅");
  c.meowlyHost.setStatus("登录已过期，请重新登录", "error");
  ok(!bn.hidden && bn.getAttribute("data-kind") === "auth", "登录过期出横幅");
  ok(bn.querySelector("button[data-relogin]") && /重新登录/.test(bn.textContent), "带「重新登录」按钮");
  c.meowlyHost.setStatus("<b>x</b>", "offline");
  ok(bn.querySelector("b") === null && bn.textContent === "<b>x</b>", "横幅里的状态是纯文字，不当 HTML");
  c.meowlyHost.setStatus("已同步 ✓（09:30）", "ok");
  ok(bn.hidden, "同步好了收起");
  ok(c.sbSettled === true && c.rec.archive === 1, "第一次「已同步」也算对完账（空账号拉不到东西时）");
});

T("meowlyHost.setStatus：换账号后第一次同步好了，清掉「用服务器的盖掉本机」标记", function (ok) {
  var c = mkM({ lsInit: { tt_syncacct: '{"id":"11111111-1111-4111-8111-111111111111","replace":1}' } });
  signIn(c);
  c.meowlyHost.setStatus("同步中…", "busy");
  ok(JSON.parse(c.LS.store.tt_syncacct).replace === 1, "没同步好之前留着");
  c.meowlyHost.setStatus("已同步 ✓（09:30）", "ok");
  var a = JSON.parse(c.LS.store.tt_syncacct);
  ok(a.id === "11111111-1111-4111-8111-111111111111" && !a.replace, "同步好了只留账号 id：" + c.LS.store.tt_syncacct);
});

T("meowlyDeviceName", function (ok) {
  var c = mkM();
  [
    [WIN_CHROME, "Windows · Chrome"],
    ["Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.1 Safari/605.1.15", "Mac · Safari"],
    [IPHONE, "iPhone · Safari"],
    ["Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Mobile Safari/537.36", "Android · Chrome"],
    [WIN_CHROME + " Edg/131.0.0.0", "Windows · Edge"],
    ["Mozilla/5.0 (iPhone; CPU iPhone OS 18_1 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) CriOS/131.0 Mobile/15E148 Safari/604.1", "iPhone · Chrome"],
    ["Mozilla/5.0 (Macintosh; Intel Mac OS X 14.1; rv:133.0) Gecko/20100101 Firefox/133.0", "Mac · Firefox"],
    ["", "浏览器"], ["curl/8.4.0", "浏览器"]
  ].forEach(function (r) {
    var got = c.meowlyDeviceName(r[0]);
    ok(got === r[1], JSON.stringify(r[0].slice(0, 40)) + " → " + got + "（要 " + r[1] + "）");
  });
  ok(c.meowlyDeviceName(null) === "浏览器" && c.meowlyDeviceName(undefined) === "浏览器", "null/undefined 也不炸");
});

T("meowlySessionsHtml 纯函数：设备名、最近使用、这台设备、按钮", function (ok) {
  var c = mkM();
  var h = c.meowlySessionsHtml(sessionList());
  var box = c.doc.createElement("div");
  box.innerHTML = h;
  var rows = box.querySelectorAll("[data-sess]");
  ok(rows.length === 2, "两行各一个按钮");
  ok(rows[0].getAttribute("data-sess") === "self" && rows[0].textContent === "退出登录", "本机：退出登录 data-sess=self");
  ok(rows[1].getAttribute("data-sess") === SID2 && rows[1].textContent === "退出这台设备", "别的设备：退出这台设备 data-sess=<id>");
  var txt = box.textContent;
  ok(txt.indexOf("iPhone · Safari") >= 0 && txt.indexOf("Windows · Chrome") >= 0, "设备名");
  ok(txt.indexOf("这台设备") >= 0, "标出这台设备");
  ok(txt.indexOf("iPhone · Safari · 最近使用 " + localWhen("2026-12-10T20:30:00.000Z")) >= 0, "「设备名 · 最近使用 YYYY-MM-DD HH:MM」：" + txt);
  ok(txt.indexOf("Windows · Chrome · 最近使用 " + localWhen("2026-12-09T03:05:00.000Z")) >= 0, "第二行的时间");
  ok(txt.indexOf("没有其他登录的设备") < 0, "有别的设备时不说「没有其他」");
  var only = c.doc.createElement("div");
  only.innerHTML = c.meowlySessionsHtml([sessionList()[0]]);
  ok(only.textContent.indexOf("没有其他登录的设备") >= 0, "只有本机一条：没有其他登录的设备");
  var evil = c.doc.createElement("div");
  evil.innerHTML = c.meowlySessionsHtml([{ id: SID2, current: false, userAgent: null, lastSeenAt: "2026-12-09T03:05:00.000Z" }]);
  ok(evil.textContent.indexOf("浏览器 · 最近使用") >= 0, "userAgent 为 null → 浏览器");
});

T("meowly 登录的设备：标出这台设备，其他设备能退出", function (ok) {
  var c = mkM();
  signIn(c);
  return c.meowlySessionsRender().then(function () {
    var card = c.doc.getElementById("sess-card");
    ok(card && !card.hidden, "卡片显示");
    ok(card.parentNode === c.doc.querySelector('.set-pane[data-pane="account"]') && card.classList.contains("set-item"), "建在账号页里（.set-item）");
    ok(card.textContent.indexOf("🔐 登录的设备") >= 0, "标题");
    ok(card.textContent.indexOf("这台设备") >= 0 && card.textContent.indexOf("iPhone · Safari") >= 0 && card.textContent.indexOf("Windows · Chrome") >= 0, "列表：" + card.textContent);
    var b2 = card.querySelector('[data-sess="' + SID2 + '"]');
    ok(!!b2, "有 data-sess=s2 的按钮");
    ok(c.api.calls.sessions === 1, "读了一次 sessions");
    b2.click();
    return settle();
  }).then(function () {
    ok(c.rec.confirms.length === 1 && c.rec.confirms[0] === "让这台设备退出登录？它下次打开要重新登录。", "先确认：" + c.rec.confirms[0]);
    ok(c.api.calls.deleteSession.length === 1 && c.api.calls.deleteSession[0] === SID2, "deleteSession(s2) 一次");
    ok(c.api.calls.sessions === 2, "退出后重新读列表");
  });
});

T("meowly 登录的设备：确认框点取消就不退", function (ok) {
  var c = mkM();
  signIn(c);
  c.rec.confirmAnswer = false;
  return c.meowlySessionsRender().then(function () {
    c.doc.querySelector('[data-sess="' + SID2 + '"]').click();
    return settle();
  }).then(function () {
    ok(c.api.calls.deleteSession.length === 0, "没调 deleteSession");
    ok(c.api.calls.sessions === 1, "也没重读");
  });
});

T("meowly 登录的设备：服务器拒绝时显示它的中文原因", function (ok) {
  var c = mkM();
  signIn(c);
  c.api.deleteResult = { ok: false, kind: "bad_request", status: 404, code: "not_found", message: "没有这个会话" };
  return c.meowlySessionsRender().then(function () {
    c.doc.querySelector('[data-sess="' + SID2 + '"]').click();
    return settle();
  }).then(function () {
    var card = c.doc.getElementById("sess-card");
    ok(card.textContent.indexOf("没有这个会话") >= 0, "显示服务器的 message：" + card.textContent);
    var b = card.querySelector('[data-sess="' + SID2 + '"]');
    ok(b && !b.disabled, "按钮恢复可点");
  });
});

T("meowly 登录的设备：列表读不到时说原因（纯文字）", function (ok) {
  var c = mkM();
  signIn(c);
  c.api.sessionsResult = { ok: false, kind: "server", status: 500, message: "<i>服务器出错</i>" };
  return c.meowlySessionsRender().then(function () {
    var card = c.doc.getElementById("sess-card");
    ok(card.textContent.indexOf("<i>服务器出错</i>") >= 0 && !card.querySelector("i"), "原因按文字显示：" + card.innerHTML);
  });
});

T("meowly 登录的设备：点「退出登录」走 meowlyAuthClick", function (ok) {
  var c = mkM({ lsInit: { tt_syncme: '{"id":"11111111-1111-4111-8111-111111111111","email":"a@example.test","name":"A"}' } });
  signIn(c);
  var cl = fakeClient(), order = [];
  cl.pullNow = function () { order.push("pullNow"); cl.pulls++; return Promise.resolve(); };
  var logout0 = c.api.logout;
  c.api.logout = function () { order.push("logout"); return logout0(); };
  c.meowlyClient = cl;
  return c.meowlySessionsRender().then(function () {
    c.doc.querySelector('[data-sess="self"]').click();
    return settle();
  }).then(function () {
    ok(c.rec.confirms.length === 0, "退出自己不弹「让这台设备退出」");
    ok(c.api.calls.logout === 1, "api.logout() 一次");
    ok(c.api.calls.deleteSession.length === 0, "不是走 deleteSession");
    ok(c.rec.reloads === 1, "然后 location.reload()");
    ok(!("tt_syncme" in c.LS.store), "删掉缓存的身份（下次打开不当成登录过期）");
    ok(cl.stopped === 1, "先停掉同步客户端");
    ok(JSON.stringify(order) === JSON.stringify(["pullNow", "logout"]), "退出前先把没传的改动传上去（pullNow），再退出：" + JSON.stringify(order));
  });
});

T("meowlyAuthClick：退出前那次同步最多等 MEOWLY_FLUSH_MS，过了照样退出", function (ok) {
  var timers = [];   // 这个用例的定时器自己掌握（并发的用例多，真定时器靠不住）
  var c = mkM({ lsInit: { tt_syncme: '{"id":"x"}' },
    setTimeout: function (fn, ms) { timers.push({ fn: fn, ms: ms }); return timers.length; }, clearTimeout: function () { } });
  signIn(c);
  var cl = fakeClient();
  cl.pullNow = function () { cl.pulls++; return new Promise(function () { }); };   // 卡住（服务器没回应）
  c.meowlyClient = cl;
  ok(c.MEOWLY_FLUSH_MS === 5000, "默认等 5 秒");
  c.meowlyAuthClick();
  return settle().then(function () {
    ok(cl.pulls === 1 && c.api.calls.logout === 0, "还在等那次同步：pulls " + cl.pulls + " logout " + c.api.calls.logout);
    var t = timers.filter(function (x) { return x.ms === 5000; });
    ok(t.length === 1, "排了一个 5 秒的兜底");
    if (t[0]) t[0].fn();
    return settle();
  }).then(function () {
    ok(c.api.calls.logout === 1 && c.rec.reloads === 1, "等够了照样退出、刷新");
  });
});

T("legacy 下没有登录的设备卡片", function (ok) {
  var c = mkM({ SYNC_KIND: "legacy" });
  signIn(c);
  return Promise.resolve(c.meowlySessionsRender()).then(function () {
    ok(c.doc.getElementById("sess-card") === null, "卡片根本不建（旧网站账号页的版面一点不变）");
    ok(c.api.calls.sessions === 0, "没调 api.sessions");
  }).then(function () {
    ok(!/<div[^>]*\bid="sess-card"/.test(SRC), "页面静态 HTML 里没有登录的设备卡片");
    ok(!/<div[^>]*\bid="sync-banner"/.test(SRC), "页面静态 HTML 里没有同步横幅");
  });
});

T("meowly 未登录时登录的设备卡片也隐藏", function (ok) {
  var c = mkM();
  return Promise.resolve(c.meowlySessionsRender()).then(function () {
    var el = c.doc.getElementById("sess-card");
    ok((el === null || el.hidden === true) && c.api.calls.sessions === 0, "未登录：不显示、不读");
  });
});

T("meowlyAuthClick：未登录 → 跳到登录地址（带回当前路径）", function (ok) {
  var c = mkM();
  c.location.pathname = "/"; c.location.search = "?sync=meowly";
  c.meowlyAuthClick();
  ok(c.api.calls.loginUrl.length === 1 && c.api.calls.loginUrl[0] === "/?sync=meowly", "loginUrl(pathname+search)");
  ok(c.location.href === "/auth/google/start?returnTo=%2F%3Fsync%3Dmeowly", "location.href：" + c.location.href);
});

T("meowlyAuthClick：退出登录失败（断网）不刷新，告诉她原因", function (ok) {
  var c = mkM({ lsInit: { tt_syncme: '{"id":"x"}' } });
  signIn(c);
  c.api.logoutResult = { ok: false, kind: "offline", status: 0, message: "离线，恢复后自动同步" };
  c.meowlyAuthClick();
  return settle().then(function () {
    ok(c.rec.reloads === 0, "不刷新");
    ok(c.rec.alerts.length === 1 && c.rec.alerts[0].indexOf("离线，恢复后自动同步") >= 0, "提示原因：" + c.rec.alerts[0]);
    ok("tt_syncme" in c.LS.store, "身份还留着");
  });
});

T("meowlyUpdateUI：按钮文字、账号状态、云同步页藏起 Supabase 两项", function (ok) {
  var c = mkM();
  c.meowlyUpdateUI();
  var d = c.doc;
  ok(d.getElementById("set-sb-auth").textContent === "用 Google 登录" && d.getElementById("acct-login").textContent === "用 Google 登录", "未登录：用 Google 登录");
  ok(/还没登录/.test(d.getElementById("acct-status").textContent), "账号页：还没登录");
  ok(d.getElementById("set-sb-url").closest(".set-item").style.display === "none" && d.getElementById("set-sb-key").closest(".set-item").style.display === "none", "Supabase 网址和 key 藏起来");
  signIn(c);
  c.meowlyUpdateUI();
  ok(d.getElementById("set-sb-auth").textContent === "退出登录" && d.getElementById("acct-login").textContent === "退出登录", "已登录：退出登录");
  ok(d.getElementById("acct-status").textContent.indexOf("a@example.test") >= 0, "账号页显示邮箱");
  ok(c.api.calls.sessions === 1, "已登录时画登录的设备");
  c.meowlyMe = { id: "x", email: "<b>e@example.test</b>", name: "" };
  c.meowlyUpdateUI();
  ok(d.getElementById("acct-status").querySelector("b b") === null && d.getElementById("acct-status").textContent.indexOf("<b>e@example.test</b>") >= 0, "邮箱按文字显示");
});

T("meowly cloudSignedIn / cloudUserId / cloudEmail 取自当前用户", function (ok) {
  var c = mkM();
  ok(c.cloudSignedIn() === false && c.cloudUserId() === "" && c.cloudEmail() === "", "未知用户");
  signIn(c);
  ok(c.cloudSignedIn() === true, "已知用户 → true");
  ok(c.cloudUserId() === "11111111-1111-4111-8111-111111111111" && c.cloudEmail() === "a@example.test", "id / email");
  ok(c.cloudFnReady() === true, "cloudFnReady 跟着 cloudSignedIn");
  var l = mkM({ SYNC_KIND: "legacy", SB: {}, sbUser: { id: "u9", email: "l@example.test" } });
  l.meowlyMe = { id: "x", email: "y@example.test" };
  ok(l.cloudUserId() === "u9" && l.cloudEmail() === "l@example.test" && l.cloudSignedIn() === true, "legacy 照旧用 sbUser");
});

T("meowly syncSaved：云同步键且客户端在时 notifySaved，别的不通知", function (ok) {
  var c = mkM();
  c.syncSaved("tt_settings");
  var cl = fakeClient();
  c.meowlyClient = cl;
  c.syncSaved("tt_settings");
  c.syncSaved("tt_tab");
  c.CLOUD_KEYS = undefined;
  c.syncSaved("tt_events");
  ok(JSON.stringify(cl.notified) === JSON.stringify([["tt_settings", ""]]), "只有 tt_settings：" + JSON.stringify(cl.notified));
  var l = mkM({ SYNC_KIND: "legacy" });
  l.meowlyClient = fakeClient();
  l.syncSaved("tt_settings");
  ok(l.meowlyClient.notified.length === 0, "legacy 不通知");
});

T("meowly syncCleared：有意清空的键告诉客户端（intentional），legacy 什么都不做", function (ok) {
  var c = mkM(), cl = fakeClient();
  c.syncCleared("tt_events");
  c.meowlyClient = cl;
  c.syncCleared("tt_events");
  c.syncCleared("tt_tab");
  ok(JSON.stringify(cl.notified) === JSON.stringify([["tt_events", "intentional"]]), "只有云同步键：" + JSON.stringify(cl.notified));
  var l = mkM({ SYNC_KIND: "legacy" });
  l.meowlyClient = fakeClient();
  ok(l.syncCleared("tt_events") === undefined && l.meowlyClient.notified.length === 0, "legacy 空操作");
});

T("meowly syncPullNow → client.pullNow()", function (ok) {
  var c = mkM();
  var p0 = c.syncPullNow();
  ok(p0 && typeof p0.then === "function", "没客户端也返回 Promise");
  var cl = fakeClient();
  c.meowlyClient = cl;
  return c.syncPullNow().then(function () {
    ok(cl.pulls === 1, "调了 pullNow");
    ok(c.pulls === 0, "不调 pullCloud");
  });
});

T("meowly 别的标签页换了账号：这页重新载入；只是退出登录（键被删）不刷新", function (ok) {
  var c = mkM();
  signIn(c);
  c.meowlyBooted = true;
  var cl = fakeClient();
  c.meowlyClient = cl;
  c.meowlyOnStorage({ key: "tt_syncme", newValue: '{"id":"11111111-1111-4111-8111-111111111111","email":"a@example.test","name":"A 改名"}' });
  ok(c.rec.reloads === 0, "同一个账号（只是名字变了）不刷新");
  c.meowlyOnStorage({ key: "tt_events", newValue: "[]" });
  ok(c.rec.reloads === 0, "别的键不管");
  c.meowlyOnStorage({ key: "tt_syncme", newValue: '{"id":"22222222-2222-4222-8222-222222222222","email":"b@example.test","name":"B"}' });
  ok(c.rec.reloads === 1 && cl.stopped === 1, "换了账号：停同步并刷新");
  ok(c.meowlyLeaving === true, "标记要离开");
  c.meowlyXtab();
  ok(c.rec.reloadAll === 0, "要离开的这页不再重读内存（不然会把上一个账号的内存存回去）");
  var d = mkM();
  signIn(d);
  d.meowlyBooted = true;
  var dcl = fakeClient();
  d.meowlyClient = dcl;
  d.meowlyOnStorage({ key: "tt_syncme", newValue: null });
  ok(d.rec.reloads === 0, "退出登录（键被删）：不刷新");
  ok(dcl.stopped === 1 && d.meowlyClient === null, "但马上停掉这页的同步（不然别人一登录，它会带着上一个账号的内存跟着新 cookie 同步）");
  ok(d.cloudSignedIn() === false && d.meowlyLeaving === false && d.meowlyReadOnly === false, "这页显示未登录，照常能用（只是不同步）");
  d.meowlyOnStorage({ key: "tt_syncme", newValue: '{"id":""}' });
  ok(d.rec.reloads === 0, "空 id 也不算换了人");
  var e = mkM();
  e.meowlyBooted = true;
  e.meowlyOnStorage({ key: "tt_syncme", newValue: '{"id":"22222222-2222-4222-8222-222222222222"}' });
  ok(e.rec.reloads === 1, "这页没登录、别的页登录了：刷新");
  var f = mkM();
  f.meowlyOnStorage({ key: "tt_syncme", newValue: '{"id":"22222222-2222-4222-8222-222222222222"}' });
  ok(f.rec.reloads === 0, "这页还在等 /api/me：不刷新（结果回来自己会对上）");
});

T("meowly 别的标签页开始换账号（tt_switching 出现）：这页马上停同步、只读，不刷新；换完（tt_syncme 换人）再刷新", function (ok) {
  var c = mkM();
  signIn(c);
  c.meowlyBooted = true;
  var cl = fakeClient();
  c.meowlyClient = cl;
  c.meowlyOnStorage({ key: "tt_switching", newValue: '{"to":"22222222-2222-4222-8222-222222222222","t":1}' });
  ok(cl.stopped === 1 && c.meowlyClient === null, "同步停了");
  ok(c.rec.reloads === 0, "不刷新（等它换完）");
  ok(c.meowlyLeaving === true && c.meowlyReadOnly === true, "只读、不再重读内存");
  ok(/别的标签页正在换账号/.test(c.statuses[c.statuses.length - 1][0]), "状态说明：" + c.statuses[c.statuses.length - 1][0]);
  var bn = c.doc.getElementById("sync-banner");
  ok(bn && !bn.hidden && bn.getAttribute("data-kind") === "readonly", "只读横幅");
  c.meowlyXtab();
  ok(c.rec.reloadAll === 0, "云同步键被删的事件不再重读内存（不把旧内存存回去）");
  c.meowlyHost.setStatus("已同步 ✓（09:30）", "ok");
  ok(/别的标签页正在换账号/.test(c.statuses[c.statuses.length - 1][0]), "冻住之后客户端再报的状态不覆盖说明");
  c.meowlyOnStorage({ key: "tt_syncme", newValue: '{"id":"22222222-2222-4222-8222-222222222222"}' });
  ok(c.rec.reloads === 1, "换完了（tt_syncme 换成新账号）：刷新");
  var d = mkM();
  d.meowlyOnStorage({ key: "tt_switching", newValue: null });
  ok(d.meowlyLeaving === false, "标记被删（换完）不算开始换");
});

T("meowly 同步客户端一开工就看到 tt_switching（storage 事件还没到）：马上停下，这一轮什么都不发", function (ok) {
  var c = mkM({ lsInit: { tt_switching: '{"to":"22222222-2222-4222-8222-222222222222","t":1}' } });
  signIn(c);
  var cl = fakeClient();
  c.meowlyClient = cl;
  c.meowlyHost.setStatus("同步中…", "busy");   // 接手的标签页刚拿到锁，开始第一轮
  ok(cl.stopped === 1 && c.meowlyClient === null, "当场 stop()（库随之关闭，这一轮后面的读写都失败，不会推送）");
  ok(c.meowlyReadOnly === true, "这页只读");
  var d = mkM({ lsInit: { tt_switching: '{"to":"x","t":1}' } });
  d.meowlySwitchingHere = true;
  var dcl = fakeClient();
  d.meowlyClient = dcl;
  d.meowlyHost.setStatus("同步中…", "busy");
  ok(dcl.stopped === 0, "正在换账号的那一页自己不算");
});

T("syncSaveBlocked：只读时 save() 什么都不写；legacy 和平时都不拦", function (ok) {
  var l = mkM({ SYNC_KIND: "legacy" });
  l.meowlyReadOnly = true;
  ok(l.syncSaveBlocked() === false, "legacy 不拦");
  var c = mkM();
  ok(c.syncSaveBlocked() === false, "平时不拦");
  c.meowlyReadOnly = true;
  ok(c.syncSaveBlocked() === true, "只读时拦");
  ok(/save\(k,v\)\{\s*\n\s*if\(syncSaveBlocked\(\)\)return false;/.test(SRC), "save() 第一句就问它");
});

T("syncDiscardWords：只有正在换账号的那一页把扩展递来的生词丢掉（回 tt-ext-merged 让扩展清队列）", function (ok) {
  var c = mkM(), sent = [];
  c.CustomEvent = function (type, init) { this.type = type; this.detail = init && init.detail; };
  c.window.dispatchEvent = function (ev) { sent.push(ev); };
  ok(c.syncDiscardWords([{ w: "apple" }]) === false, "平时不丢");
  c.meowlySwitchingHere = true;
  ok(c.syncDiscardWords([{ w: "apple" }, { w: "pear" }, null]) === true, "换账号时丢");
  ok(sent.length === 1 && sent[0].type === "tt-ext-merged" && JSON.stringify(sent[0].detail.took) === '["apple","pear"]', "告诉扩展都收下了（它就清队列）：" + JSON.stringify(sent[0] && sent[0].detail));
  var l = mkM({ SYNC_KIND: "legacy" });
  l.meowlySwitchingHere = true;
  ok(l.syncDiscardWords([{ w: "apple" }]) === false, "legacy 不丢");
});

T("非负责人标签页退出登录：先请负责人同步，等到下一个「已同步」（最多 5 秒）再退出", function (ok) {
  var timers = [];
  var c = mkM({ lsInit: { tt_syncme: '{"id":"x"}' },
    setTimeout: function (fn, ms) { timers.push({ fn: fn, ms: ms }); return timers.length; }, clearTimeout: function () { } });
  signIn(c);
  var cl = fakeClient();
  cl.isLeader = function () { return false; };
  c.meowlyClient = cl;
  c.meowlyAuthClick();
  return settle().then(function () {
    ok(cl.pulls === 1, "请负责人同步了");
    ok(c.api.calls.logout === 0, "pullNow 马上返回，但还没退出：等负责人的状态");
    c.meowlyHost.setStatus("同步中…", "busy");
    return settle();
  }).then(function () {
    ok(c.api.calls.logout === 0, "「同步中…」不算");
    c.meowlyHost.setStatus("已同步 ✓（09:30）", "ok");
    return settle();
  }).then(function () {
    ok(c.api.calls.logout === 1 && c.rec.reloads === 1, "看到「已同步」才退出");
    var d = mkM({ lsInit: { tt_syncme: '{"id":"x"}' },
      setTimeout: function (fn, ms) { timers.push({ fn: fn, ms: ms }); return timers.length; }, clearTimeout: function () { } });
    signIn(d);
    var dl = fakeClient();
    dl.isLeader = function () { return false; };
    d.meowlyClient = dl;
    timers.length = 0;
    d.meowlyAuthClick();
    return settle().then(function () {
      var t = timers.filter(function (x) { return x.ms === 5000; });
      ok(t.length === 1 && d.api.calls.logout === 0, "负责人一直不回：排了 5 秒兜底");
      if (t[0]) t[0].fn();
      return settle();
    }).then(function () {
      ok(d.api.calls.logout === 1, "5 秒后照样退出");
    });
  });
});

T("meowly 别的标签页同步下来 tt_sharedin：这页也重读", function (ok) {
  var c = mkM({ lsInit: { tt_sharedin: '[{"owner_id":"y"}]' } });
  c.state.tab = "food"; c.foodTab = "share";
  c.meowlyOnStorage({ key: "tt_sharedin", newValue: '[{"owner_id":"y"}]' });
  ok(c.sharedIn.length === 1 && c.sharedIn[0].owner_id === "y" && c.rec.renders === 1, "重读并重画");
});

T("meowlyXtab：别的标签页改了云同步键，下一拍就重读内存（不等 400 毫秒）；一阵连着来的只重读一次（PR C 复审 M4）", function (ok) {
  var c = mkM();
  c.meowlyBooted = true;
  for (var i = 0; i < 6; i++) c.meowlyXtab();
  ok(c.rec.reloadAll === 0, "当场不重读（攒成一拍），实际 " + c.rec.reloadAll);
  return settle().then(function () {
    ok(c.rec.reloadAll === 1, "6 个 storage 事件只重读一次，实际 " + c.rec.reloadAll);
    ok(c.rec.applyingDuring[0] === true && c.applyingCloud === false, "applyingCloud 包着 reloadAllFromStorage");
    c.meowlyXtab(); c.meowlyXtab();
    return settle();
  }).then(function () {
    ok(c.rec.reloadAll === 2, "下一阵再重读一次，实际 " + c.rec.reloadAll);
    c.meowlyXtab();
    c.meowlyLeaving = true;                          // 这一拍里这页开始离开（换账号）：排着的那次不做
    return settle();
  }).then(function () {
    ok(c.rec.reloadAll === 2, "排着的时候这页要离开了：不重读，实际 " + c.rec.reloadAll);
  });
});

T("meowlyXtab：还在等 /api/me 的页面先记下，启动时再重读一次（不在不知道是谁的时候动内存）", function (ok) {
  var c = mkM();
  c.meowlyXtab();
  c.meowlyXtab();
  ok(c.rec.reloadAll === 0 && c.meowlyXtabLater === true, "先记下，不重读");
  c.meowlyBoot({ ok: false, kind: "auth", status: 401, message: "请先登录" });
  ok(c.rec.reloadAll === 1 && c.meowlyXtabLater === false, "启动完补一次");
});

T("meowlyLoginNote：?login= 的三种结果各说一句，参数从网址里去掉，别的参数和 # 留着", function (ok) {
  [["denied", "这个 Google 账号还没开通 Meowly，请找运维负责人"], ["error", "登录没成功，请再试一次"], ["cancelled", "已取消登录"],
    ["__proto__", null], ["", null]].forEach(function (r) {
    var replaced = [];
    var c = mkM({ history: { state: null, replaceState: function (s, t, u) { replaced.push(u); } } });
    c.location.search = "?login=" + r[0] + "&sync=meowly"; c.location.hash = "#x";
    c.meowlyLoginNote();
    ok(replaced.length === 1 && replaced[0] === "/?sync=meowly#x", r[0] + "：网址改成 " + replaced[0]);
    ok(r[1] ? (c.rec.alerts.length === 1 && c.rec.alerts[0] === r[1]) : c.rec.alerts.length === 0, r[0] + "：提示 " + JSON.stringify(c.rec.alerts));
  });
  var replaced = [];
  var d = mkM({ history: { state: null, replaceState: function (s, t, u) { replaced.push(u); } } });
  d.location.search = "?sync=meowly";
  d.meowlyLoginNote();
  ok(replaced.length === 0 && d.rec.alerts.length === 0, "没有 login 参数：什么都不做");
});

T("localForeign：换账号时记下的本机书 / 录音（上一个账号的）认得出来；legacy 一律不是", function (ok) {
  var T0 = Date.UTC(2026, 11, 10);
  var old = "b" + (T0 - 86400000).toString(36) + "abcde", fresh = "b" + (T0 + 3600000).toString(36) + "fghij";
  var lf = JSON.stringify({ before: T0, books: ["legacy-import-1"], recs: ["r-old"] });
  var c = mkM({ lsInit: { tt_localforeign: lf } });
  ok(c.localForeign("books", "legacy-import-1") === true, "名单上的书");
  ok(c.localForeign("recs", "r-old") === true, "名单上的录音");
  ok(c.localForeign("books", "r-old") === false, "名单分种类");
  ok(c.localForeign("books", old) === true, "名单漏了（当时读书库失败）也认得出：id 里的时间早于换账号那一刻");
  ok(c.localForeign("books", fresh) === false, "换账号之后才加的书不是");
  ok(c.localForeign("books", "") === false && c.localForeign("books", null) === false, "空 id 不是");
  var n = mkM();
  ok(n.localForeign("books", old) === false, "没换过账号：都不是");
  var l = mkM({ SYNC_KIND: "legacy", lsInit: { tt_localforeign: lf } });
  ok(l.localForeign("books", "legacy-import-1") === false, "legacy 一律 false（旧网站行为不变）");
});

T("本机→云的镜像都跳过上一个账号的书（reconcileNotes、noteMirror）", function (ok) {
  ok(/async function reconcileNotes\(\)\{[\s\S]{0,200}?var all=await bAll\(\),here=\{\};\s*\n\s*all=all\.filter\(function\(b\)\{return !\(b&&localForeign\("books",b\.id\)\);\}\);/.test(SRC), "reconcileNotes");
  ok(/function noteMirror\(b\)\{\s*if\(!b\|\|!b\.id\)return;\s*\n\s*if\(localForeign\("books",b\.id\)\)return;/.test(SRC), "noteMirror");
});

T("reloadAllFromStorage(later)：重画都走 rdDraw（legacy 不传 later，当场画，顺序不变）", function (ok) {
  var a2 = ln("  function reloadAllFromStorage(later){"), b2 = ln("  function pullCloud(){", a2);
  var body = src.slice(a2, b2).join(NL);
  ["renderFood()", "renderSkills()", "recRenderList()", "renderBody()", "railApply()", "mnRender()", "renderTax()", "renderCatSettings()", "renderCal()", "applyTheme("].forEach(function (f) {
    var i = body.indexOf(f);
    var before = body.slice(Math.max(0, body.lastIndexOf("\n", i)), i);
    ok(i > 0 && /rdDraw\(later,function\(\)\{/.test(before), f + " 包在 rdDraw 里");
  });
  ok(/function rdDraw\(later,fn\)\{if\(later\)later\.push\(fn\);else fn\(\);\}/.test(SRC), "rdDraw：没传 later 就当场调");
  ok(/pSlots\.push\(x\);\}\);renderSlots\(true\);\}catch\(e\)\{\}taxRecs=/.test(body), "番茄钟牌子当场重画（它的点击按位置找牌子，不能等下一拍）");
  // 去掉 rdDraw 那层包装之后，和 Task 11 之前（eed1800）的原文一字不差 —— legacy 下执行顺序、抛错路径都没变。
  // 钉的是原文的 sha256（CI 是浅克隆，拿不到 eed1800）。以后真要改这个函数，连这个哈希一起改，并说明为什么旧网站行为不变。
  var unwrap = body.replace(/rdDraw\(later,function\(\)\{([\s\S]*?)\}\);/g, function (m0, inner) { return inner; })
    .replace("function reloadAllFromStorage(later){", "function reloadAllFromStorage(){");
  var h = require("crypto").createHash("sha256").update(unwrap).digest("hex");
  ok(h === "741b8fe8b4a489addab168611d388cc86f66ad502265510e0f38a82e0d1d7fe0", "去掉 rdDraw 包装后与 eed1800 的 reloadAllFromStorage 完全相同（sha256 " + h + "）");
});

T("精听设置的默认值补成一个函数（ltCfgFix），启动时照旧调一次", function (ok) {
  ok(/var ltCfg=load\("tt_ltcfg",null\)\|\|\{\};\s*\n\s*function ltCfgFix\(\)\{/.test(SRC) && /\n  ltCfgFix\(\);\n/.test(SRC), "ltCfgFix");
});

T("换账号 / 只读时页面自己的 storage 监听（番茄钟跟随等）整个不管；扩展递来的生词先问 syncDiscardWords", function (ok) {
  ok(/window\.addEventListener\("storage",function\(e\)\{\s*\n\s*if\(!e\.key\)return;[^\n]*\n\s*if\(syncLeaving\(\)\)return;/.test(SRC), "storage 监听开头");
  ok(/window\.addEventListener\("tt-ext-words",function\(e\)\{\s*\n\s*var list=\(e\.detail&&e\.detail\.list\)\|\|\[\];if\(!list\.length\)return;\s*\n\s*if\(syncDiscardWords\(list\)\)return;/.test(SRC), "tt-ext-words");
  var l = mkM({ SYNC_KIND: "legacy" });
  l.meowlyLeaving = true;
  ok(l.syncLeaving() === false, "legacy 一律 false");
  var c = mkM();
  ok(c.syncLeaving() === false, "平时 false");
  c.meowlyLeaving = true;
  ok(c.syncLeaving() === true, "要离开 / 冻住时 true");
});

// ---- Task 11 的调用点 ----
T("新站不铺示例数据：SEEDED 在 meowly 下为真", function (ok) { ok(/var SEEDED=hasCloudSession\(\)\|\|SYNC_KIND==="meowly";/.test(SRC), "SEEDED"); });
T("cloudAuthClick / updateSbUI 开头分流到 meowly", function (ok) {
  ok(/function cloudAuthClick\(\)\{\s*if\(SYNC_KIND==="meowly"\)return meowlyAuthClick\(\);/.test(SRC), "cloudAuthClick");
  ok(/function updateSbUI\(\)\{if\(SYNC_KIND==="meowly"\)return meowlyUpdateUI\(\);/.test(SRC), "updateSbUI");
});
T("initSupabase 开头：只有 legacy 才往下走", function (ok) { ok(/function initSupabase\(\)\{\s*if\(SYNC_KIND!=="legacy"\)return;/.test(SRC), "initSupabase"); });
T("syncdrv 块末尾：meowly 驱动、不是副屏才启动", function (ok) {
  ok(/if\(!SOLO&&SYNC_KIND==="meowly"\)meowlyStart\(\);\s*\n\s*\/\/ ==== syncdrv:end ====/.test(SRC), "meowlyStart gate");
});
T("跨标签页的 storage 事件：meowly 下云同步键马上重读", function (ok) {
  ok(/if\(CLOUD_KEYS\.indexOf\(e\.key\)<0\)return;\s*\n\s*if\(SYNC_KIND==="meowly"\)\{meowlyXtab\(\);return;\}\s*\n\s*if\(xtabT\)clearTimeout\(xtabT\);/.test(SRC), "storage handler");
});
T("批量清空的几处先声明 intentional", function (ok) {
  ok(/function archPurge\(\)\{[\s\S]{0,600}?syncCleared\("tt_events"\);save\("tt_events",events\);/.test(SRC), "archPurge");
  ok(/if\(v==="all"\)syncCleared\("tt_words"\);\s*\n\s*saveWords\(\);/.test(SRC), "词书连词删");
  ok(/wbTrash=\{\};syncCleared\("tt_wbtrash"\);saveWbTrash\(\);/.test(SRC), "清空这个记录");
  ok(/function mnClear\(kind\)\{[\s\S]{0,900}?if\(tn\)\{syncCleared\("tt_taxrec"\);saveTax\(\);\}\s*\n\s*mnTxns=keep;syncCleared\("tt_txns"\);mnSave\(\);/.test(SRC), "mnClear");
});

// ======== Task 12：日历续期、银行同步、文件、菜谱分享名单、共享账本成员与历史 ========
function meU1(c) { c.meowlyMe = { id: "u1", email: "a@example.com", name: "A" }; }
var NO_MS = { addEventListener: function () { } };      // window 里没有 MeowlySync（同步模块没加载）
// 有账本空间（角色 role）、登录的是 u1 的 meowly 页面
function mkL(role, more) {
  var c = mkM({ lsInit: { tt_syncspaces: JSON.stringify([{ id: "l", kind: "ledger", role: role, name: "家庭账本" }].concat(more || [])) } });
  meU1(c);
  return c;
}
function textOf(c, html) { var d = c.doc.createElement("div"); d.innerHTML = html; return d; }
// 块外的几段：按函数开头切到下一个函数开头
function cut(from, to) { var i = ln(from), j = ln(to, i + 1); return src.slice(i, j).join(NL); }
// shared/src/api.ts 的 FileName（新后端文件名规则）
var FILE_NAME = (function () {
  var t = fs.readFileSync(path.join(__dirname, "..", "..", "shared", "src", "api.ts"), "utf8");
  var m = t.match(/export const FileName = z\s*\.string\(\)\s*\.regex\(\/(.+)\/\)/);
  return new RegExp(m[1]);
})();

T("meowly cloudStore 用 api.storage(bucket)", function (ok) {
  var c = mkM();
  var d = c.cloudStore("dict"), r = c.cloudStore("recaudio");
  ok(JSON.stringify(c.api.calls.storage) === '["dict","recaudio"]', "storage(bucket)：" + JSON.stringify(c.api.calls.storage));
  ok(d === c.api.buckets.dict && r === c.api.buckets.recaudio, "原样交回 api.storage 的外壳（词典下载、列表、上传和录音都走它）");
  ok(c.api.opts && c.api.opts.apiBase === "", "createApi({apiBase:''})");
  var e = mkM({ window: NO_MS });
  return e.cloudStore("dict").download("oald.tsv.gz").then(function (x) {
    ok(x.data === null && x.error && x.error.message === "未登录", "同步模块没加载：退回 Task 2 的安全值");
    ok(e.api.calls.storage.length === 0, "没碰 api");
  });
});

T("录音 id（\"r\"+uid()）是新后端的合法文件名，云端路径最后一段就是它", function (ok) {
  var c = mkM();
  meU1(c);
  vm.runInContext(src[ln("  function uid(){")] + NL + src[ln("  function ltCloudPath(id){")], c);
  ok(FILE_NAME.test("r123abc") && !FILE_NAME.test("../x") && !FILE_NAME.test("_x"), "FileName 规则读对了：" + FILE_NAME);
  var bad = [];
  for (var i = 0; i < 300; i++) { var id = "r" + c.uid(); if (!FILE_NAME.test(id) || id.indexOf("..") >= 0) bad.push(id); }
  ok(bad.length === 0, "不合法的 id：" + bad.join(","));
  var p = c.ltCloudPath("r" + c.uid());
  ok(/^u1\/r[0-9a-z]+$/.test(p) && FILE_NAME.test(p.split("/").pop()), "路径 <用户id>/<录音id>，最后一段合法：" + p);
});

T("meowly gcalTokenRequest：200 记 tt_gcalsrv=true，410 记 false", function (ok) {
  var c = mkM();
  meU1(c);
  c.api.googleTokenResult = { ok: true, st: 200, j: { access_token: "g1", expires_in: 3600 } };
  return c.gcalTokenRequest().then(function (o) {
    ok(o && o.ok === true && o.st === 200 && o.j.access_token === "g1", "原样交回 {ok,st,j}");
    ok(c.LS.store.tt_gcalsrv === "true", "200 → tt_gcalsrv=true：" + c.LS.store.tt_gcalsrv);
    c.api.googleTokenResult = { ok: false, st: 410, j: { error: "revoked" } };
    return c.gcalTokenRequest();
  }).then(function (o) {
    ok(o.st === 410 && c.LS.store.tt_gcalsrv === "false", "410 → false：" + c.LS.store.tt_gcalsrv);
    c.LS.store.tt_gcalsrv = "true";
    c.api.googleTokenResult = { ok: false, st: 404, j: { error: "no_refresh_token" } };
    return c.gcalTokenRequest();
  }).then(function () {
    ok(c.LS.store.tt_gcalsrv === "false", "404 → false");
    c.LS.store.tt_gcalsrv = "true";
    c.api.googleTokenResult = null;                       // 断网 / Cloudflare 报错页
    return c.gcalTokenRequest();
  }).then(function (o) {
    ok(o === null && c.LS.store.tt_gcalsrv === "true", "离线 → null，不动记号");
    c.api.googleTokenResult = { ok: false, st: 502, j: { error: "refresh_failed" } };
    return c.gcalTokenRequest();
  }).then(function (o) {
    ok(o.st === 502 && c.LS.store.tt_gcalsrv === "true", "502 refresh_failed 不动记号");
    ok(c.api.calls.googleToken === 5, "一次调用一个请求：" + c.api.calls.googleToken);
    return mkM({ window: NO_MS }).gcalTokenRequest().then(function (x) { ok(x === null, "同步模块没加载：null"); });
  });
});

// 日历中转（块外的 gcalBroker / gcalRenew）切进来，和块里真的 gcalTokenRequest 一起跑
var BROKER = cut("  var gBrokerT=null,gBrokerDead=0;", "  function adoptProviderToken(tok){");
function mkBroker(kind) {
  var c = kind === "meowly" ? mkM() : mkM({ SYNC_KIND: "legacy", SB: {}, sbUser: { id: "u" } });
  if (kind === "meowly") meU1(c);
  c.gToken = null; c.gSilentFail = 0; c.rec.silent = 0; c.rec.connected = 0;
  c.trySilentGcal = function () { c.rec.silent++; };
  c.onGcalConnected = function () { c.rec.connected++; };
  c.rec.ui = 0; c.updateGcalUI = function () { c.rec.ui++; };
  vm.runInContext(BROKER, c);
  return c;
}
T("meowly 日历中转：离线（null）退避几分钟不再捶；续不到也不退回旧的 Google 弹窗；续到了照旧存 token", function (ok) {
  var c = mkBroker("meowly"), t0 = Date.now();
  c.api.googleTokenResult = null;
  return c.gcalBroker().then(function (t) {
    ok(t === null, "null");
    ok(c.gBrokerDead >= t0 + 60000 && c.gBrokerDead <= Date.now() + 30 * 60000, "退避 1–30 分钟：" + (c.gBrokerDead - t0) + " ms");
    return c.gcalBroker();
  }).then(function () {
    ok(c.api.calls.googleToken === 1, "退避期间不再发请求：" + c.api.calls.googleToken);
    c.gBrokerDead = 0;
    c.api.googleTokenResult = { ok: false, st: 404, j: { error: "no_refresh_token" } };
    return c.gcalRenew(false);                            // 不安静：旧驱动这里会退回 trySilentGcal（GIS 弹窗）
  }).then(function (t) {
    ok(t === null && c.rec.silent === 0, "meowly 不退回 GIS：trySilentGcal 调了 " + c.rec.silent + " 次");
    ok(c.LS.store.tt_gcalsrv === "false" && c.gBrokerDead > Date.now() + 3600000, "404：记下服务器上没授权，几小时内不再问");
    c.gBrokerDead = 0;
    c.api.googleTokenResult = { ok: true, st: 200, j: { access_token: "g2", expires_in: 3600 } };
    return c.gcalRenew(false);
  }).then(function (t) {
    ok(t === "g2" && c.gToken === "g2" && c.rec.connected === 1, "200：拿到 token、onGcalConnected");
    ok(JSON.parse(c.LS.store.tt_gcal) === "1" && JSON.parse(c.LS.store.tt_gtok).t === "g2", "存 tt_gcal、tt_gtok");
    ok(c.LS.store.tt_gcalsrv === "true", "tt_gcalsrv=true");
  });
});
T("legacy 日历中转照旧：null 不退避；续不到（不安静）退回 trySilentGcal；请求失败退避半小时", function (ok) {
  var c = mkBroker("legacy");
  c.gcalTokenRequest = function () { return Promise.resolve(null); };
  return c.gcalBroker().then(function (t) {
    ok(t === null && c.gBrokerDead === 0, "null 不设退避（原样）");
    return c.gcalRenew(false);
  }).then(function (t) {
    ok(t === null && c.rec.silent === 1, "不安静 → trySilentGcal 一次（原样）");
    c.gcalTokenRequest = function () { return Promise.reject(new Error("net")); };
    var t0 = Date.now();
    return c.gcalBroker().then(function () { ok(c.gBrokerDead >= t0 + 30 * 60000, "请求失败 → 半小时（原样）"); });
  });
});

// 日历设置页的文案（块外的 gcalHasRT / updateGcalUI）
var GCALUI = src[ln("  function gcalHasRT(){")] + NL + cut("  function updateGcalUI(){", "  function gcalConnect(){");
function mkUI(kind, ls, over) {
  var c = mkM({ SYNC_KIND: kind, lsInit: ls || {} });
  Object.keys(over || {}).forEach(function (k) { c[k] = over[k]; });   // 块里的 var 会把建环境时给的值重置掉，所以建好再设
  c.gConnectBtn = c.doc.getElementById("gcal-connect"); c.gStatusEl = c.doc.getElementById("gcal-status"); c.gToken = null;
  vm.runInContext(GCALUI, c);
  c.updateGcalUI();
  c.t = function (id) { return c.doc.getElementById(id).textContent; };
  return c;
}
T("meowly 日历设置：授权在 Meowly 服务器上 / 还没授权，账号取自新驱动", function (ok) {
  var c = mkUI("meowly", { tt_gcalsrv: "true" }, { meowlyMe: { id: "u1", email: "a@example.com", name: "A" } });
  ok(c.gcalHasRT() === true, "gcalHasRT 看 tt_gcalsrv");
  ok(c.t("gcal-auto") === "✅ 自动续期已开启 —— 授权存在 Meowly 服务器上，过期会自动续", "已授权：" + c.t("gcal-auto"));
  ok(c.t("gcal-connect") === "重新授权", "按钮：" + c.t("gcal-connect"));
  ok(c.doc.getElementById("gcal-relink").style.display === "none", "「开启自动续期」那颗不显示（和连接是同一件事）");
  ok(c.t("gcal-status") === "已登录 a@example.com，日历授权待续期…", "状态：" + c.t("gcal-status"));
  var d = mkUI("meowly", {}, { meowlyMe: { id: "u1", email: "a@example.com", name: "A" } });
  ok(d.gcalHasRT() === false, "没有 tt_gcalsrv");
  ok(d.t("gcal-auto") === "⚠️ 还没授权日历：点右边「连接 Google Calendar」授权一次", "没授权：" + d.t("gcal-auto"));
  ok(d.t("gcal-connect") === "连接 Google Calendar", "按钮和文案对得上：" + d.t("gcal-connect"));
  ok(d.t("gcal-status") === "已登录 a@example.com，日历还没授权", "状态：" + d.t("gcal-status"));
  ok(d.doc.getElementById("gcal-relink").style.display === "none", "relink 不显示");
  var e = mkUI("meowly", { tt_grtdiag: '{"why":"db","msg":"x"}' });
  ok(e.t("gcal-status") === "未连接（先在「👤 账号」用 Google 登录）", "没登录：" + e.t("gcal-status"));
  ok(!/Supabase|refresh token/.test(e.t("gcal-auto")), "旧的 Supabase 诊断不显示：" + e.t("gcal-auto"));
  e.gToken = "tok"; e.gStatusEl.textContent = "已连接 ✓（本区间 3 个事件）"; e.updateGcalUI();
  ok(e.t("gcal-connect") === "连接 Google Calendar", "手上有 token 但服务器上没授权：按钮还是「连接」（和上面那句对得上）");
  ok(e.t("gcal-status") === "已连接 ✓（本区间 3 个事件）", "手上有 token：状态留给 fetchGcal 写");
  c.gToken = "tok"; c.updateGcalUI();
  ok(c.t("gcal-connect") === "重新授权", "有 token、服务器上有授权：重新授权");
});
T("legacy 日历设置文案原样", function (ok) {
  var c = mkUI("legacy", { tt_gcalsrv: "true" }, { sbUser: { id: "u9", email: "x@example.test" }, SB: {} });
  ok(c.gcalHasRT() === false, "legacy 不看 tt_gcalsrv");
  ok(c.t("gcal-auto") === "⚠️ 自动续期没开：现在每次授权只管 1 小时，过期要手动点一次。点右边开启。", c.t("gcal-auto"));
  ok(c.doc.getElementById("gcal-relink").style.display === "", "relink 显示");
  ok(c.t("gcal-connect") === "重新授权" && c.t("gcal-status") === "已登录 x@example.test，日历授权待续期…", c.t("gcal-status"));
  var d = mkUI("legacy", { tt_grt_u9: "true" }, { sbUser: { id: "u9", email: "x@example.test" }, SB: {} });
  ok(d.t("gcal-auto") === "✅ 自动续期已开启 —— 授权存在你自己的 Supabase 里，过期会自动续，不会再弹窗", d.t("gcal-auto"));
  ok(d.doc.getElementById("gcal-relink").style.display === "none", "relink 藏起");
  var e = mkUI("legacy", { tt_grtdiag: '{"why":"nort"}' });
  ok(/^⚠️ 上次登录 Google 没有回传 refresh token/.test(e.t("gcal-auto")), e.t("gcal-auto"));
  ok(e.t("gcal-connect") === "连接 Google Calendar" && e.t("gcal-status") === "未连接（先在「👤 账号」用 Google 登录）", e.t("gcal-status"));
  var f = mkUI("legacy", { tt_grtdiag: '{"why":"db","msg":"HTTP 409"}' });
  ok(f.t("gcal-auto") === "⚠️ refresh token 拿到了，但存不进数据库：HTTP 409", f.t("gcal-auto"));
});

T("meowly 连接 Google 日历：googleConnect 拿到网址就跳过去；失败说原因", function (ok) {
  var c = mkM();
  meU1(c);
  return c.meowlyGcalConnect().then(function () {
    ok(c.api.calls.googleConnect === 1, "调 googleConnect 一次");
    ok(c.location.href === "https://accounts.google.com/o/oauth2/v2/auth?client_id=x", "跳到授权页：" + c.location.href);
    var d = mkM();
    meU1(d);
    d.api.googleConnectResult = { ok: false, kind: "rate_limited", status: 429, code: "rate_limited", message: "请求太频繁，请稍后再试" };
    return d.meowlyGcalConnect().then(function () {
      ok(d.rec.alerts.length === 1 && d.rec.alerts[0] === "连接 Google 日历没成功：请求太频繁，请稍后再试", "说服务器的原因：" + d.rec.alerts[0]);
      ok(d.location.href === "https://meowly-staging.goalong.nz/", "不跳");
    });
  }).then(function () {
    var e = mkM();
    meU1(e);
    e.api.googleConnectResult = { ok: true, status: 200, data: { url: "javascript:alert(1)" } };
    return e.meowlyGcalConnect().then(function () {
      ok(e.location.href === "https://meowly-staging.goalong.nz/" && e.rec.alerts.length === 1, "不是 https 的网址不跳");
    });
  }).then(function () {
    var f = mkM();
    return Promise.resolve(f.meowlyGcalConnect()).then(function () {
      ok(f.api.calls.googleConnect === 0 && f.rec.alerts.length === 1 && /先登录/.test(f.rec.alerts[0]), "没登录：先说要登录：" + f.rec.alerts[0]);
    });
  });
});

T("meowlyGcalNote：?gcal=connected 记下来等登录后续 token；?gcal=error&reason= 说原因；参数从网址去掉", function (ok) {
  function run(search) {
    var hist = [];
    var c = mkM({ history: { state: null, replaceState: function (s, t, u) { hist.push(u); } } });
    c.location.search = search; c.location.hash = "#x";
    c.meowlyGcalNote();
    return { c: c, hist: hist };
  }
  var a = run("?gcal=connected&sync=meowly");
  ok(a.c.meowlyGcalBack === true && a.c.rec.alerts.length === 0, "connected：记下，不弹窗");
  ok(a.hist.length === 1 && a.hist[0] === "/?sync=meowly#x", "去掉 gcal，别的参数和 # 留着：" + a.hist[0]);
  var b = run("?gcal=error&reason=access_denied");
  ok(b.hist[0] === "/#x", "gcal、reason 都去掉：" + b.hist[0]);
  ok(b.c.meowlyGcalBack === false && b.c.rec.alerts.length === 1 && b.c.rec.alerts[0].indexOf("连接 Google 日历没成功：") === 0 &&
    /没有同意/.test(b.c.rec.alerts[0]), "说原因：" + b.c.rec.alerts[0]);
  ["scope", "no_refresh_token", "session", "state", "exchange"].forEach(function (r) {
    var x = run("?gcal=error&reason=" + r);
    ok(x.c.rec.alerts.length === 1 && x.c.rec.alerts[0].indexOf(r) < 0 && x.c.rec.alerts[0].length > 14, r + "：" + x.c.rec.alerts[0]);
  });
  var d = run("?gcal=error&reason=__proto__");
  ok(d.c.rec.alerts.length === 1 && /请再试一次/.test(d.c.rec.alerts[0]), "认不出的原因：通用说法：" + d.c.rec.alerts[0]);
  var e = run("?sync=meowly");
  ok(e.hist.length === 0 && !e.c.meowlyGcalBack && e.c.rec.alerts.length === 0, "没有 gcal 参数：什么都不做");
});

T("meowly akahuRequest 透传 start", function (ok) {
  var c = mkM();
  meU1(c);
  return c.akahuRequest({ start: "2026-12-01T00:00:00Z" }).then(function (o) {
    ok(c.api.calls.akahu.length === 1 && c.api.calls.akahu[0].start === "2026-12-01T00:00:00Z", "start 原样（对象，不是 JSON 字符串）：" + JSON.stringify(c.api.calls.akahu));
    ok(o === c.api.akahuResult, "回应原样交回 {ok,j}");
    return c.akahuRequest({});
  }).then(function () {
    ok(JSON.stringify(c.api.calls.akahu[1]) === "{}", "没起始日期：{}");
    return mkM({ window: NO_MS }).akahuRequest({ start: "x" }).then(function (o) { ok(o.ok === false && o.j.error === "no_auth", "同步模块没加载：no_auth"); });
  });
});

T("meowly 记账同步出错文案（U10）：限流、请求不对、离线、没登录都有中文；not_owner 说 AKAHU_OWNER_EMAIL", function (ok) {
  var c = mkM();
  function txt(j) { return textOf(c, c.meowlyMnErr(j)).textContent; }
  ok(/AKAHU_OWNER_EMAIL/.test(txt({ error: "not_owner" })) && !/AKAHU_OWNER_UID|AKAHU\.md/.test(txt({ error: "not_owner" })), "not_owner：" + txt({ error: "not_owner" }));
  ["rate_limited", "bad_request", "invalid_response", "offline", "no_auth", "bad_response", "bad_jwt", "akahu_auth", "akahu_txn"].forEach(function (code) {
    var t = txt({ error: code });
    ok(t.length > 6 && t.indexOf("同步失败：") < 0 && t.indexOf(code) < 0 && !/Supabase|Edge Function|AKAHU\.md|AKAHU_OWNER_UID/.test(t), code + "：" + t);
  });
  ok(txt({ error: "bad_response" }) === txt({ error: "offline" }), "不是 JSON 的 4xx（Access 的 HTML 403）和离线一个说法");
  ok(/AKAHU_OWNER_EMAIL|登录/.test(txt({ error: "bad_jwt" })), "bad_jwt：" + txt({ error: "bad_jwt" }));
  var w = textOf(c, c.meowlyMnErr({ error: "weird<b>", detail: "<img src=x>" }));
  ok(w.textContent === "同步失败：weird<b> (<img src=x>)" && !w.querySelector("b") && !w.querySelector("img"), "认不出的码和 detail 都按文字：" + w.textContent);
  ok(txt({ error: "__proto__" }) === "同步失败：__proto__" && txt(null) === "同步失败：未知错误", "原型链上的名字不当文案");
});

T("meowly ledIsMember：账本空间 role 为 editor 时为真", function (ok) {
  ok(mkL("editor").ledIsMember() === true, "editor");
  ok(mkL("owner").ledIsMember() === false, "owner");
  ok(mkM().ledIsMember() === false, "没有空间表");
  ok(mkM({ lsInit: { tt_syncspaces: "{bad" } }).ledIsMember() === false, "坏 JSON");
  ok(mkM({ lsInit: { tt_syncspaces: '{"id":"l"}' } }).ledIsMember() === false, "不是数组");
  var c = mkL("editor");
  c.LED = { role: "owner" };
  ok(c.ledIsMember() === true && c.meowlyLedgerRole() === "editor", "meowly 不看旧的 LED");
});

T("meowlyMySpace：和 resolveSpaces 同样的挑法（账本先 owner 后 editor、菜谱只要 owner，各按 id 取第一个）", function (ok) {
  var all = [{ id: "z", kind: "ledger", role: "owner", name: "Z" }, { id: "b", kind: "ledger", role: "editor", name: "B" },
    { id: "a", kind: "ledger", role: "editor", name: "A" }, { id: "c", kind: "ledger", role: "owner", name: "C" },
    { id: "r2", kind: "recipes", role: "viewer", name: "别人的" }, { id: "r9", kind: "recipes", role: "owner", name: "我的" },
    { id: "r5", kind: "recipes", role: "owner", name: "我的另一个" }, { id: "p", kind: "private", role: "owner", name: "私人" },
    null, 5, { kind: "ledger", role: "owner" }, { id: "y", kind: "ledger", role: "viewer", name: "Y" }];
  var c = mkM({ lsInit: { tt_syncspaces: JSON.stringify(all) } });
  ok(JSON.stringify(c.meowlyMySpace("ledger")) === '{"id":"c","name":"C","role":"owner"}', "账本：" + JSON.stringify(c.meowlyMySpace("ledger")));
  ok(JSON.stringify(c.meowlyMySpace("recipes")) === '{"id":"r5","name":"我的另一个","role":"owner"}', "菜谱：" + JSON.stringify(c.meowlyMySpace("recipes")));
  ok(c.meowlyMySpace("private") === null, "只认 ledger / recipes");
  var d = mkM({ lsInit: { tt_syncspaces: JSON.stringify(all.filter(function (s) { return !s || s.role !== "owner"; })) } });
  ok(d.meowlyMySpace("ledger").id === "a" && d.meowlyLedgerRole() === "editor", "没有 owner 的账本：按 id 第一个 editor");
  ok(d.meowlyMySpace("recipes") === null, "菜谱只看别人的（viewer）：没有自己的");
  ok(mkM().meowlyMySpace("ledger") === null && mkM().meowlyLedgerRole() === "", "没有空间表：null / 空串");
});

T("meowly 共享账本窗口文案", function (ok) {
  var c = mkL("editor");
  var t = textOf(c, c.meowlyLedgerHtml()).textContent;
  ok(t.indexOf("这本账在共享空间「家庭账本」里，你的角色：可编辑。") >= 0, t);
  ok(t.indexOf("一起共享的：流水、税务记录、分类和规则、周期记账、银行账户；各看各的：币种、汇率、时间范围。") >= 0, "共享什么");
  ok(t.indexOf("找运维负责人") < 0, "不含「找运维负责人」");
  ok(t.indexOf("读取中…") >= 0, "名单未到：读取中…");
  var b = textOf(c, c.meowlyLedgerHtml()).querySelector('[data-msp="hist"]');
  ok(b && b.textContent === "看看谁做了啥" && t.indexOf("历史记录") >= 0, "历史记录 + 按钮");
  ok(!/Supabase|SQL/.test(c.meowlyLedgerHtml()), "不提 Supabase / SQL");
  ok(textOf(c, mkL("owner").meowlyLedgerHtml()).textContent.indexOf("你的角色：所有者。") >= 0, "所有者");
  ok(textOf(c, mkM().meowlyLedgerHtml()).textContent.indexOf("要先登录：设置 → 👤 账号 → 用 Google 登录。") >= 0, "没登录");
  var n = mkM();
  meU1(n);
  ok(textOf(c, n.meowlyLedgerHtml()).textContent.indexOf("现在没有共享账本。新网站上开共享账本的功能之后再做。") < 0, "没有账本：不再说「之后再做」");
  var e = mkM({ lsInit: { tt_syncspaces: JSON.stringify([{ id: "l", kind: "ledger", role: "owner", name: "<img src=x>" }]) } });
  meU1(e);
  var eb = textOf(c, e.meowlyLedgerHtml());
  ok(!eb.querySelector("img") && eb.textContent.indexOf("「<img src=x>」") >= 0, "空间名按文字");
});

T("meowly 账本窗口：所有者看到成员、邀请、按钮和加人表单", function (ok) {
  var c = mkM();
  var h = c.meowlyMembersHtml({ id: "l", name: "家庭账本", role: "owner" }, membersFixture(), "u1", { addRole: "editor", title: "一起记账的人" });
  ok(h.indexOf('data-msp="rm" data-uid="u2"') >= 0, "B 有「停止共享」");
  ok(h.indexOf('data-uid="u1"') < 0, "自己没有");
  ok(h.indexOf('data-msp="revoke" data-email="c@example.com"') >= 0, "邀请可撤回");
  ok(/<input[^>]*id="msp-email"[^>]*type="email"/.test(h), "加人表单 <input id=msp-email type=email>");
  var box = textOf(c, h), t = box.textContent;
  ok(box.querySelector('[data-msp="rm"]').textContent === "停止共享" && box.querySelector('[data-msp="revoke"]').textContent === "撤回邀请" &&
    box.querySelector('[data-msp="inv"]').textContent === "加上", "按钮文字");
  ok(t.indexOf("一起记账的人") >= 0, "标题");
  ok(t.indexOf("A · a@example.com · 所有者") >= 0 && t.indexOf("B · b@example.com · 可编辑") >= 0, "成员一行一个：" + t);
  ok(t.indexOf("c@example.com · 等对方登录") >= 0, "邀请：" + t);
  var odd = { members: [{ userId: "u3", email: "dd@example.com", name: "", role: "viewer" }, { userId: "u4", email: "e@example.com", name: "<img src=x>", role: "editor" }], invites: [] };
  var ob = textOf(c, c.meowlyMembersHtml({ id: "r", name: "菜谱", role: "owner" }, odd, "u1", { addRole: "viewer", title: "能看的人" }));
  ok(ob.textContent.indexOf("dd · dd@example.com · 只能看") >= 0, "名字空：用邮箱前缀：" + ob.textContent);
  ok(!ob.querySelector("img") && ob.textContent.indexOf("<img src=x> · e@example.com") >= 0, "名字按文字");
  var gb = textOf(c, c.meowlyMembersHtml({ id: "r", role: "owner" }, { members: "x" }, "u1", { addRole: "viewer", title: "能看的人" }));
  ok(gb.textContent.indexOf("能看的人") >= 0 && !!gb.querySelector("#msp-email"), "回应不像样也不炸");
});

T("meowly 账本窗口：可编辑的人只看名单", function (ok) {
  var c = mkM();
  var h = c.meowlyMembersHtml({ id: "l", name: "家庭账本", role: "editor" }, membersFixture(), "u2", { addRole: "editor", title: "一起记账的人" });
  ok(textOf(c, h).textContent.indexOf("B · b@example.com · 可编辑") >= 0, "有 B");
  ok(h.indexOf('data-msp="rm"') < 0 && h.indexOf('data-msp="revoke"') < 0 && h.indexOf("msp-email") < 0 && h.indexOf('data-msp="inv"') < 0, "没有按钮和表单");
});

T("meowly 加人调用 invite(账本, 邮箱, 'editor')；停止共享确认后调用 removeMember('l','u2')；撤回调用 revokeInvite('l','c@example.com')", function (ok) {
  var c = mkL("owner"), body = c.doc.getElementById("wbtool-body");
  c.meowlyLedgerBind();
  c.doc.getElementById("mn-share").click();
  ok(c.rec.wins && c.rec.wins[0] === "共享账本" && c.mnWinBtn === "mn-share" && c.mnWinFn === c.meowlyLedgerHtml, "mnOpenWin(共享账本, meowlyLedgerHtml, mn-share)");
  return settle().then(function () {
    ok(JSON.stringify(c.api.calls.members) === '["l"]', "打开时读账本的名单：" + JSON.stringify(c.api.calls.members));
    ok(body.textContent.indexOf("B · b@example.com · 可编辑") >= 0, "名单回来后重画：" + body.textContent);
    body.querySelector("#msp-email").value = " D@Example.com ";
    body.querySelector('[data-msp="inv"]').click();
    return settle();
  }).then(function () {
    ok(JSON.stringify(c.api.calls.invite) === '[["l","d@example.com","editor"]]', "invite：" + JSON.stringify(c.api.calls.invite));
    ok(body.textContent.indexOf("d@example.com · 等对方登录") >= 0, "加上后名单里有这个邀请（用 invite 的回应重画）");
    c.rec.confirmAnswer = false;
    body.querySelector('[data-msp="rm"][data-uid="u2"]').click();
    return settle();
  }).then(function () {
    ok(c.rec.confirms[0] === "停止和 B 共享？对方刷新后就看不到了。", "先确认：" + c.rec.confirms[0]);
    ok(c.api.calls.removeMember.length === 0, "点了取消：不删");
    c.rec.confirmAnswer = true;
    body.querySelector('[data-msp="rm"][data-uid="u2"]').click();
    return settle();
  }).then(function () {
    ok(JSON.stringify(c.api.calls.removeMember) === '[["l","u2"]]', "removeMember：" + JSON.stringify(c.api.calls.removeMember));
    ok(c.api.calls.members.length === 2, "停止共享后重读名单：" + c.api.calls.members.length);
    body.querySelector('[data-msp="revoke"][data-email="c@example.com"]').click();
    return settle();
  }).then(function () {
    ok(JSON.stringify(c.api.calls.revokeInvite) === '[["l","c@example.com"]]', "revokeInvite：" + JSON.stringify(c.api.calls.revokeInvite));
    ok(c.api.calls.members.length === 3, "撤回后重读名单");
    c.doc.getElementById("mn-share").click();
    ok(c.rec.closed === 1 && c.mnRulesWin === false, "再点「👥 共享」关窗口");
    var n = c.api.calls.invite.length;
    body.querySelector('[data-msp="inv"]').click();
    ok(c.api.calls.invite.length === n, "窗口关着时里面的按钮不起作用");
  });
});

T("meowly 服务器拒绝时显示中文原因", function (ok) {
  var c = mkL("owner"), body = c.doc.getElementById("wbtool-body");
  c.meowlyLedgerBind();
  c.doc.getElementById("mn-share").click();
  c.api.removeResult = { ok: false, kind: "bad_request", status: 409, code: "last_owner", message: "不能移除唯一的所有者" };
  return settle().then(function () {
    body.querySelector('[data-msp="rm"]').click();
    return settle();
  }).then(function () {
    var m = body.querySelector("#msp-msg");
    ok(m && m.textContent.indexOf("不能移除唯一的所有者") >= 0 && / err/.test(m.className), "#msp-msg：" + (m && m.textContent));
    c.api.inviteResult = { ok: false, kind: "bad_request", status: 409, code: "already_member", message: "<b>已经在名单上了</b>" };
    body.querySelector("#msp-email").value = "b@example.com";
    body.querySelector('[data-msp="inv"]').click();
    return settle();
  }).then(function () {
    var m = body.querySelector("#msp-msg");
    ok(m.textContent.indexOf("<b>已经在名单上了</b>") >= 0 && !m.querySelector("b"), "服务器的字按文字：" + m.innerHTML);
    var n = c.api.calls.invite.length;
    body.querySelector("#msp-email").value = "not-an-email";
    body.querySelector('[data-msp="inv"]').click();
    ok(c.api.calls.invite.length === n && /邮箱/.test(body.querySelector("#msp-msg").textContent), "邮箱不对：不发请求，说一声");
    c.api.historyResult = { ok: false, kind: "forbidden", status: 403, code: "forbidden", message: "你不在这个空间里" };
    body.querySelector('[data-msp="hist"]').click();
    return settle();
  }).then(function () {
    ok(body.querySelector("#msp-msg").textContent.indexOf("你不在这个空间里") >= 0, "历史读不出来也说原因（重画之后还在）：" + body.querySelector("#msp-msg").textContent);
  });
});

var HIST = [
  { collection: "txns", id: "t1", rev: 3, deleted: true, data: null, updatedAt: "2026-12-10T09:30:00.000Z", updatedBy: "u2" },
  { collection: "txns", id: "t1", rev: 2, deleted: false, data: { d: "2026-12-01", amt: -4.5, cur: "NZD", merchant: "Test Cafe" }, updatedAt: "2026-12-09T08:00:00.000Z", updatedBy: "u1" },
  { collection: "txns", id: "t1", rev: 1, deleted: false, data: { d: "2026-12-01", amt: -4, cur: "NZD", merchant: "Test Cafe" }, updatedAt: "2026-12-08T07:00:00.000Z", updatedBy: null }
];
T("meowly 账本历史：history('l',{limit:200})，新到旧，改/删/导入", function (ok) {
  var c = mkL("editor"), body = c.doc.getElementById("wbtool-body");
  c.api.historyResult = { ok: true, status: 200, data: { entries: HIST } };
  c.meowlyLedgerBind();
  c.doc.getElementById("mn-share").click();
  return settle().then(function () {
    body.querySelector('[data-msp="hist"]').click();
    ok(body.textContent.indexOf("读取中…") >= 0, "先说读取中");
    return settle();
  }).then(function () {
    ok(JSON.stringify(c.api.calls.history) === '[["l",{"limit":200}]]', "history('l',{limit:200})：" + JSON.stringify(c.api.calls.history));
    var rows = body.querySelectorAll(".led-h");
    ok(rows.length === 3, "三行：" + rows.length);
    var r = [].map.call(rows, function (x) { return x.textContent; });
    ok(r[0] === localWhen(HIST[0].updatedAt) + " · B · 删掉 2026-12-01 · -4.50 NZD · Test Cafe", r[0]);
    ok(r[1] === localWhen(HIST[1].updatedAt) + " · A · 改了 2026-12-01 · -4.50 NZD · Test Cafe", r[1]);
    ok(r[2] === localWhen(HIST[2].updatedAt) + " · 导入 · 记了 2026-12-01 · -4.00 NZD · Test Cafe", r[2]);
    ok(body.querySelector('[data-msp="hist"]').textContent === "刷新", "按钮变成「刷新」");
  });
});

T("meowlyHistHtml：税务记录、设置名、机器自己写的不列、删了又没有更早的只写 id、不认识的人、按文字", function (ok) {
  var c = mkM();
  var E = function (o) { return Object.assign({ rev: 1, deleted: false, data: null, updatedAt: "2026-12-10T09:30:00.000Z", updatedBy: "u1" }, o); };
  var box = textOf(c, c.meowlyHistHtml([
    E({ collection: "taxrec", id: "x1", data: { date: "2026-11-30", gross: 1200, payer: "ACME" } }),
    E({ collection: "mncfg", id: "accts", data: [] }),
    E({ collection: "mncfg", id: "lastSync", data: 1 }),
    E({ collection: "mnrules", id: "food", data: ["cafe"] }),
    E({ collection: "taxrates", id: "gst", data: 0.15 }),
    E({ collection: "txns", id: "t9", deleted: true, updatedBy: "u9" }),
    E({ collection: "txns", id: "t8", data: { d: "2026-12-02", amt: 20, merchant: "<img src=x>" } }),
    E({ collection: "mncfg", id: "recur", deleted: true, updatedBy: "u1" }),
    E({ collection: "mncfg", id: "recur", data: [{ n: 1 }] })
  ], { u1: "A" }));
  var r = [].map.call(box.querySelectorAll(".led-h"), function (x) { return x.textContent.slice(localWhen("2026-12-10T09:30:00.000Z").length); });
  ok(r.length === 8, "lastSync（机器自己写的）不列：" + r.length);
  ok(r[0] === " · A · 记了 2026-11-30 · 税务收入 1200.00 · ACME", r[0]);
  ok(r[1] === " · A · 记了 银行账户", r[1]);
  ok(r[2] === " · A · 记了 分类规则" && r[3] === " · A · 记了 税率", r[2] + " / " + r[3]);
  ok(r[4] === " · 某人 · 删掉 t9", "不认识的人、删了又没有更早的：" + r[4]);
  ok(r[5] === " · A · 记了 2026-12-02 · +20.00 NZD · <img src=x>" && !box.querySelector("img"), "按文字：" + r[5]);
  ok(r[6] === " · A · 删掉 周期记账" && r[7] === " · A · 记了 周期记账", r[6] + " / " + r[7]);
  ok(textOf(c, c.meowlyHistHtml([], {})).textContent === "还没有记录。", "空");
  ok(textOf(c, c.meowlyHistHtml([null, 5, "x"], null)).textContent === "还没有记录。", "不像样的条目跳过");
});

T("meowly 菜谱分享卡片：列出能看的人，加人用 viewer，不含 Supabase/SQL 字样", function (ok) {
  var c = mkM({ lsInit: { tt_syncspaces: JSON.stringify([{ id: "r", kind: "recipes", role: "owner", name: "A 的菜谱" }]) } });
  meU1(c);
  c.api.membersResult = { ok: true, status: 200, data: { members: [{ userId: "u1", email: "a@example.com", name: "A", role: "owner" }, { userId: "u2", email: "b@example.com", name: "B", role: "viewer" }], invites: [] } };
  var fb = c.doc.getElementById("food-body");
  fb.innerHTML = c.meowlyShareCardHtml();
  ok(fb.textContent.indexOf("你的菜谱和点单存在菜谱共享空间「A 的菜谱」里，名单上的家人登录新网站就能看到（只能看，不能改）。") >= 0, fb.textContent);
  ok(fb.querySelector("#msp-list") && fb.querySelector("#msp-list").textContent === "读取名单中…", "先画「读取名单中…」");
  var card = fb.firstElementChild;
  c.meowlyShareCardLoad();
  return settle().then(function () {
    ok(JSON.stringify(c.api.calls.members) === '["r"]', "读菜谱空间的名单");
    ok(fb.firstElementChild === card, "只重画 #msp-list，卡片本身没换");
    var t = fb.textContent;
    ok(t.indexOf("能看的人") >= 0 && t.indexOf("B · b@example.com · 只能看") >= 0, t);
    ok(!/Supabase|SQL|allow_users/.test(fb.innerHTML), "全文不含 Supabase、SQL、allow_users");
    ok(!fb.querySelector("#sh-on") && !fb.querySelector("#sh-push") && !fb.querySelector("#sh-sqlbtn"), "旧的开关、上传、SQL 按钮都没有");
    fb.querySelector("#msp-email").value = "d@example.com";
    c.meowlyShareAct(fb.querySelector('[data-msp="inv"]'));
    return settle();
  }).then(function () {
    ok(JSON.stringify(c.api.calls.invite) === '[["r","d@example.com","viewer"]]', "invite('r','d@example.com','viewer')：" + JSON.stringify(c.api.calls.invite));
    ok(fb.textContent.indexOf("d@example.com · 等对方登录") >= 0, "重画了名单");
    c.api.membersResult = { ok: false, kind: "offline", status: 0, message: "离线，恢复后自动同步" };
    fb.innerHTML = c.meowlyShareCardHtml();
    ok(fb.textContent.indexOf("读取名单中…") < 0 && fb.textContent.indexOf("d@example.com · 等对方登录") >= 0, "再画时先用上次的名单（invite 回来的那份）");
    c.meowlyShareCardLoad();
    return settle();
  }).then(function () {
    ok(fb.querySelector("#msp-list").textContent.indexOf("d@example.com") >= 0, "读不到新的就留着上次的");
    var d = mkM({ lsInit: { tt_syncspaces: JSON.stringify([{ id: "r", kind: "recipes", role: "owner", name: "A 的菜谱" }]) } });
    meU1(d);
    d.api.membersResult = { ok: false, kind: "offline", status: 0, message: "离线，恢复后自动同步" };
    var db = d.doc.getElementById("food-body");
    db.innerHTML = d.meowlyShareCardHtml();
    d.meowlyShareCardLoad();
    return settle().then(function () {
      ok(db.querySelector("#msp-list").textContent.indexOf("读不到名单：离线，恢复后自动同步") >= 0, "从没读到过：说原因：" + db.querySelector("#msp-list").textContent);
    });
  });
});

T("meowly 没有菜谱空间时卡片说明会在导入时建", function (ok) {
  var c = mkM();
  meU1(c);
  var fb = c.doc.getElementById("food-body");
  fb.innerHTML = c.meowlyShareCardHtml();
  ok(fb.textContent.indexOf("还没有菜谱共享空间（导入旧数据时会自动建）。") < 0 && !!fb.querySelector('[data-msp="start"]'), "换成开始分享：" + fb.textContent);
  c.meowlyShareCardLoad();
  ok(c.api.calls.members.length === 0, "不读名单");
  var d = mkM({ lsInit: { tt_syncspaces: JSON.stringify([{ id: "r2", kind: "recipes", role: "viewer", name: "B 的菜谱" }]) } });
  meU1(d);
  ok(!!textOf(d, d.meowlyShareCardHtml()).querySelector('[data-msp="start"]'), "只看得到别人的（viewer）：一样可以开始分享");
  var e = mkM({ lsInit: { tt_syncspaces: JSON.stringify([{ id: "r", kind: "recipes", role: "owner", name: "A 的菜谱" }]) } });
  ok(/还没登录/.test(textOf(e, e.meowlyShareCardHtml()).textContent), "没登录：先说要登录");
});

T("meowly 菜谱「看看别人分享了什么」：同步一轮，再从 tt_sharedin 读，分享页重画", function (ok) {
  var c = mkM({ lsInit: { tt_sharedin: '[{"owner_id":"s1","owner_email":"B 的菜谱","data":{"recipes":[],"orders":[]},"updated_at":"x"}]' } });
  meU1(c);
  var cl = fakeClient();
  c.meowlyClient = cl; c.foodTab = "share";
  return c.meowlyShareDown().then(function () {
    ok(cl.pulls === 1, "pullNow 一次");
    ok(c.sharedIn.length === 1 && c.sharedIn[0].owner_id === "s1", "sharedIn 从 tt_sharedin 读");
    ok(c.rec.renders === 1, "重画");
    var d = mkM();
    return d.meowlyShareDown().then(function () {
      ok(d.rec.sh && /登录/.test(d.rec.sh[0][0]) && d.rec.sh[0][1] === true, "没登录：说一声");
    });
  });
});

T("meowly 空间表变了（同步来的 / 别的标签页的）：开着的共享账本窗口跟着重画", function (ok) {
  var c = mkL("editor"), body = c.doc.getElementById("wbtool-body");
  c.meowlyLedgerBind();
  c.doc.getElementById("mn-share").click();
  ok(/你的角色：可编辑/.test(body.textContent), "开着");
  c.LS.store.tt_syncspaces = JSON.stringify([{ id: "l", kind: "ledger", role: "owner", name: "家庭账本" }]);
  c.meowlyHost.afterRemoteApply(["tt_syncspaces"]);
  ok(/你的角色：所有者/.test(body.textContent), "同步来的空间表：重画：" + body.textContent);
  c.LS.store.tt_syncspaces = "[]";
  c.meowlyOnStorage({ key: "tt_syncspaces", newValue: "[]" });
  ok(!!body.querySelector('[data-msp="start"]'), "别的标签页写的：也重画");
  c.wbtClose();
  body.innerHTML = "X";
  c.meowlyHost.afterRemoteApply(["tt_syncspaces"]);
  ok(body.innerHTML === "X", "窗口关了不画");
});

T("meowly 名单：先后读了两次，后发的那次说了算（先发的晚回来也不盖掉）", function (ok) {
  var c = mkL("owner"), sp = { id: "l", name: "家庭账本", role: "owner" }, resolvers = [];
  c.api.spaces.members = function (id) { c.api.calls.members.push(id); return new Promise(function (r) { resolvers.push(r); }); };
  var p1 = c.meowlyMembersLoad(sp), p2 = c.meowlyMembersLoad(sp);
  return settle().then(function () {
    var newer = membersFixture(); newer.invites = [];
    resolvers[1]({ ok: true, status: 200, data: newer });
    resolvers[0]({ ok: true, status: 200, data: membersFixture() });
    return Promise.all([p1, p2]);
  }).then(function () {
    ok(c.api.calls.members.length === 2, "两次请求");
    ok(c.meowlyMembers.l.invites.length === 0, "留下的是后发的那次：" + JSON.stringify(c.meowlyMembers.l.invites));
  });
});

T("meowly 空间 id 是原型链上的名字、同步模块没加载：都不炸", function (ok) {
  var c = mkM({ lsInit: { tt_syncspaces: JSON.stringify([{ id: "__proto__", kind: "ledger", role: "owner", name: "怪" }, { id: "constructor", kind: "recipes", role: "owner", name: "怪" }]) } });
  meU1(c);
  ok(textOf(c, c.meowlyLedgerHtml()).textContent.indexOf("读取中…") >= 0, "账本窗口：读取中…（没当成读到过）");
  ok(textOf(c, c.meowlyShareCardHtml()).querySelector("#msp-list").textContent === "读取名单中…", "菜谱卡片：读取名单中…");
  ok(c.meowlyLedgerOwner() === "账本的所有者", "所有者泛称");
  var d = mkL("owner");
  d.window = NO_MS;
  var b = textOf(d, '<div data-mspbox="ledger"><button data-msp="inv"></button><div id="msp-msg"></div></div>').querySelector("button");
  var threw = null;
  try { d.meowlySpaceAct("inv", b, { id: "l", role: "owner" }, "editor", function () { }); } catch (e) { threw = e; }
  ok(threw === null && d.api.calls.invite.length === 0, "同步模块没加载：点名单上的按钮不抛错、不发请求：" + threw);
});

// ======== Task 12 修正第 1 轮 ========
// 录音「收回本机」：块外的 LT_BUCKET…ltDropCloud 和 ltMoveAudio 切进来跑
var LTCODE = cut('  var LT_BUCKET="recaudio";', "  // ================= 播放引擎 =================") + NL +
  cut("  async function ltMoveAudio(to){", "  async function ltDropAudio(){");
var AUDIO = new Blob(["ID3-fake-mp3"], { type: "audio/mpeg" });
function mkAudio(kind, dl, rm) {
  var c = kind === "meowly" ? mkM() : mkM({ SYNC_KIND: "legacy" });
  if (kind === "meowly") meU1(c);
  c.rec.put = []; c.rec.removed = []; c.rec.notes = []; c.rec.saved = 0;
  c.ltCur = { id: "rabc123", cloud: "u1/rabc123" };
  c.recGet = function () { return Promise.resolve(null); };
  c.recPut = function (id, b) { c.rec.put.push([id, b]); return Promise.resolve(); };
  c.ltProg = function () { }; c.ltNote = function (m) { c.rec.notes.push(m); };
  c.saveRecs = function () { c.rec.saved++; }; c.ltRenderSetPanels = function () { }; c.ltRenderList = function () { };
  var bucket = {
    download: function (p) { c.rec.dl = p; return Promise.resolve(dl); },
    remove: function (ps) { c.rec.removed.push(ps); return Promise.resolve(rm || { data: null, error: null }); },
    createSignedUrl: function (p) { return Promise.resolve({ data: { signedUrl: "https://x.example.test/sig/" + p }, error: null }); }
  };
  c.api.buckets.recaudio = bucket;
  if (kind !== "meowly") { c.SB = { storage: { from: function () { return bucket; } } }; c.sbUser = { id: "u1" }; }
  vm.runInContext(LTCODE, c);
  return c;
}
T("meowly 收回本机：取不回来（离线 / 登录过期 / 已经没了）→ 什么都不存、不删云端、说原因", function (ok) {
  var cases = [
    [{ data: null, error: { message: "离线，恢复后自动同步" } }, "离线，恢复后自动同步"],
    [{ data: null, error: { message: "请先登录" } }, "请先登录"],
    [{ data: null, error: { message: "HTTP 404" } }, "HTTP 404"]
  ];
  return cases.reduce(function (p, cs) {
    return p.then(function () {
      var c = mkAudio("meowly", cs[0]);
      return c.ltMoveAudio("local").then(function () {
        ok(c.rec.dl === "u1/rabc123", "用 download(path) 取（会看 res.ok）");
        ok(c.rec.put.length === 0 && c.rec.removed.length === 0, cs[1] + "：没存、没删云端");
        ok(c.ltCur.cloud === "u1/rabc123" && c.rec.saved === 0, cs[1] + "：记录还指着云端");
        ok(c.rec.alerts.length === 1 && c.rec.alerts[0].indexOf("收回失败：云端那份取不回来") === 0 && /本机和云端都没动/.test(c.rec.alerts[0]),
          cs[1] + "：说清楚：" + c.rec.alerts[0]);
        ok(c.rec.notes.indexOf("收回本机了，云端那份已经删掉。") < 0, "不说「已经删掉」");
      });
    });
  }, Promise.resolve()).then(function () {
    var d = mkAudio("meowly", { data: null, error: { message: "HTTP 403" } });
    return d.ltMoveAudio("local").then(function () {
      ok(d.rec.alerts[0].indexOf("HTTP 403") < 0 && /门禁|登录/.test(d.rec.alerts[0]), "不是标准错误体的 403：换成中文：" + d.rec.alerts[0]);
    });
  });
});
T("meowly 收回本机：拿回来的不像音频（HTML 页、JSON、空的）→ 不存不删", function (ok) {
  var bad = [new Blob(["<html>Bad gateway</html>"], { type: "text/html" }), new Blob(['{"error":"x"}'], { type: "application/json" }), new Blob([], { type: "audio/mpeg" })];
  return bad.reduce(function (p, b) {
    return p.then(function () {
      var c = mkAudio("meowly", { data: b, error: null });
      return c.ltMoveAudio("local").then(function () {
        ok(c.rec.put.length === 0 && c.rec.removed.length === 0 && c.ltCur.cloud === "u1/rabc123", (b.type + " " + b.size) + "：没存、没删");
        ok(c.rec.alerts.length === 1 && /不像音频/.test(c.rec.alerts[0]), "说清楚：" + c.rec.alerts[0]);
      });
    });
  }, Promise.resolve());
});
T("meowly 收回本机：取回来了先存本机再删云端；删不掉就留着云端（本机那份当缓存）并说清楚", function (ok) {
  var c = mkAudio("meowly", { data: AUDIO, error: null });
  return c.ltMoveAudio("local").then(function () {
    ok(c.rec.put.length === 1 && c.rec.put[0][0] === "rabc123" && c.rec.put[0][1] === AUDIO, "存了本机");
    ok(JSON.stringify(c.rec.removed) === '[["u1/rabc123"]]', "再删云端：" + JSON.stringify(c.rec.removed));
    ok(c.ltCur.cloud === null && c.rec.saved === 1 && c.rec.notes.indexOf("收回本机了，云端那份已经删掉。") >= 0, "记录改成本机");
    var d = mkAudio("meowly", { data: AUDIO, error: null }, { data: null, error: { message: "离线，恢复后自动同步" } });
    return d.ltMoveAudio("local").then(function () {
      ok(d.rec.put.length === 1 && d.rec.removed.length === 1, "存了、试着删了");
      ok(d.ltCur.cloud === "u1/rabc123" && d.rec.saved === 0, "删不掉：记录还指着云端（不会把云端那份变成没人管的）");
      ok(d.rec.alerts.length === 1 && /本机已经存好了一份，但云端那份这次没删掉/.test(d.rec.alerts[0]), "说清楚：" + d.rec.alerts[0]);
    });
  });
});
T("legacy 收回本机照旧：签名地址 fetch → 存本机 → 删云端", function (ok) {
  var c = mkAudio("legacy", null), fetched = [];
  c.fetch = function (u) { fetched.push(u); return Promise.resolve({ blob: function () { return Promise.resolve(AUDIO); } }); };
  return c.ltMoveAudio("local").then(function () {
    ok(JSON.stringify(fetched) === '["https://x.example.test/sig/u1/rabc123"]', "fetch 签名地址：" + JSON.stringify(fetched));
    ok(c.rec.dl === undefined, "不走 download");
    ok(c.rec.put.length === 1 && c.rec.removed.length === 1 && c.ltCur.cloud === null, "存、删、改记录（原样）");
  });
});

T("meowly 云端音频放不出来（<audio> 出错）：说「云端音频取不回来…」；已经换成别的地址就不管", function (ok) {
  var c = mkM(), au = c.doc.getElementById("lt-audio"), miss = c.doc.getElementById("lt-nomedia");
  au.setAttribute("src", "/api/files/audio/rabc123");
  c.meowlyAudioWatch(au, "/api/files/audio/rabc123");
  c.meowlyAudioWatch(au, "/api/files/audio/rabc123");               // 每次 ltOpen 都会调：只挂一个监听
  au.dispatchEvent(new c.doc.defaultView.Event("error"));
  ok(!miss.hidden && /^云端音频取不回来/.test(miss.textContent) && !/桶/.test(miss.textContent), "提示：" + miss.textContent);
  miss.hidden = true; miss.textContent = "";
  au.setAttribute("src", "blob:local-copy");
  au.dispatchEvent(new c.doc.defaultView.Event("error"));
  ok(miss.hidden && miss.textContent === "", "放的是本机那份：不说云端的事");
});

T("meowly 日历续不到（不管安静不安静）：日历设置页的字跟着改；legacy 不多调", function (ok) {
  var c = mkBroker("meowly");
  c.api.googleTokenResult = { ok: false, st: 410, j: { error: "revoked" } };
  return c.gcalRenew(true).then(function () {
    ok(c.rec.ui === 1 && c.LS.store.tt_gcalsrv === "false", "安静续（心跳）失败也刷新：" + c.rec.ui);
    c.gBrokerDead = 0;
    return c.gcalRenew(false);
  }).then(function () {
    ok(c.rec.ui === 2, "不安静失败也刷新（不再停在「授权过期，正在自动续…」）");
    c.gBrokerDead = 0;
    c.api.googleTokenResult = { ok: true, st: 200, j: { access_token: "g3", expires_in: 3600 } };
    return c.gcalRenew(false);
  }).then(function () {
    ok(c.rec.ui === 2, "续到了不多调（onGcalConnected 自己会画）");
    var d = mkBroker("legacy");
    d.gcalTokenRequest = function () { return Promise.resolve(null); };
    return d.gcalRenew(false).then(function () { ok(d.rec.ui === 0, "legacy 不调"); });
  });
});

T("meowly gcalHasRT 要登录（和旧驱动要 sbUser 一样）", function (ok) {
  var c = mkUI("meowly", { tt_gcalsrv: "true" });
  ok(c.gcalHasRT() === false, "没登录：false");
  c.meowlyMe = { id: "u1", email: "a@example.com", name: "A" };
  ok(c.gcalHasRT() === true, "登录了：true");
});

T("meowly 空间表以外的同步（tt_sharedin）不重画账本窗口；空间表变了重画时留住正在填的邮箱和提示", function (ok) {
  var c = mkL("owner"), body = c.doc.getElementById("wbtool-body");
  c.meowlyLedgerBind();
  c.doc.getElementById("mn-share").click();
  return settle().then(function () {
    var em = body.querySelector("#msp-email"), mg = body.querySelector("#msp-msg");
    em.value = "half@exa"; mg.textContent = "没成功：不能移除唯一的所有者"; mg.className = "led-msg err";
    var panel = body.firstElementChild;
    c.meowlyHost.afterRemoteApply(["tt_sharedin"]);
    c.meowlyOnStorage({ key: "tt_sharedin", newValue: "[]" });
    ok(body.firstElementChild === panel, "别人分享的菜谱变了：账本窗口不重画");
    c.LS.store.tt_syncspaces = JSON.stringify([{ id: "l", kind: "ledger", role: "owner", name: "新名字" }]);
    c.meowlyHost.afterRemoteApply(["tt_syncspaces"]);
    ok(body.firstElementChild !== panel && /「新名字」/.test(body.textContent), "空间表变了：重画");
    ok(body.querySelector("#msp-email").value === "half@exa", "正在填的邮箱留着");
    var m2 = body.querySelector("#msp-msg");
    ok(m2.textContent === "没成功：不能移除唯一的所有者" && / err/.test(m2.className), "提示留着");
  });
});

T("meowly 打开账本窗口后名单回来重画：留住已经开始填的邮箱；菜谱名单回来也一样", function (ok) {
  var c = mkL("owner"), body = c.doc.getElementById("wbtool-body"), resolve = null;
  c.meowlyMembers.l = membersFixture();                                  // 上次读到过：窗口一打开就有表单
  c.api.spaces.members = function (id) { c.api.calls.members.push(id); return new Promise(function (r) { resolve = r; }); };
  c.meowlyLedgerBind();
  c.doc.getElementById("mn-share").click();
  body.querySelector("#msp-email").value = "typing@ex";
  return settle().then(function () {
    resolve({ ok: true, status: 200, data: membersFixture() });
    return settle();
  }).then(function () {
    ok(body.querySelector("#msp-email").value === "typing@ex", "账本：没被名单回来那次重画清掉");
    var d = mkM({ lsInit: { tt_syncspaces: JSON.stringify([{ id: "r", kind: "recipes", role: "owner", name: "A 的菜谱" }]) } });
    meU1(d);
    d.meowlyMembers.r = membersFixture();
    var fb = d.doc.getElementById("food-body");
    fb.innerHTML = d.meowlyShareCardHtml();
    fb.querySelector("#msp-email").value = "typing@ex";
    d.meowlyShareCardLoad();
    return settle().then(function () { ok(fb.querySelector("#msp-email").value === "typing@ex", "菜谱：也留着"); });
  });
});

T("meowly 「看看别人分享了什么」：真同步上了才说 ✓；没同步上（离线 / 没有客户端）说是上次的；非负责人等负责人的「已同步」", function (ok) {
  var c = mkM({ lsInit: { tt_sharedin: '[{"owner_id":"s1","owner_email":"B 的菜谱","data":{"recipes":[],"orders":[]},"updated_at":"x"}]' } });
  meU1(c);
  var cl = fakeClient();
  cl.pullNow = function () { cl.pulls++; c.meowlyHost.setStatus("已同步 ✓（09:30）", "ok"); return Promise.resolve(); };
  c.meowlyClient = cl; c.foodTab = "share";
  return c.meowlyShareDown().then(function () {
    var last = c.rec.sh[c.rec.sh.length - 1];
    ok(last[0] === "收到 1 份分享 ✓" && last[1] === false, "负责人同步上了：" + JSON.stringify(last));
    cl.pullNow = function () { c.meowlyHost.setStatus("离线，恢复后自动同步", "offline"); return Promise.resolve(); };
    return c.meowlyShareDown();
  }).then(function () {
    var last = c.rec.sh[c.rec.sh.length - 1];
    ok(/上次同步/.test(last[0]) && last[0].indexOf("✓") < 0 && last[1] === true, "离线：说是上次的：" + JSON.stringify(last));
    var d = mkM();
    meU1(d);
    return d.meowlyShareDown().then(function () {
      ok(/上次同步/.test(d.rec.sh[d.rec.sh.length - 1][0]), "没有客户端：说是上次的");
    });
  }).then(function () {
    var e = mkM(), fol = fakeClient();
    meU1(e);
    fol.isLeader = function () { return false; };
    fol.pullNow = function () { fol.pulls++; setTimeout(function () { e.meowlyHost.setStatus("已同步 ✓（09:31）", "ok"); }, 30); return Promise.resolve(); };
    e.meowlyClient = fol;
    return e.meowlyShareDown().then(function () {
      ok(fol.pulls === 1 && e.rec.sh[e.rec.sh.length - 1][0] === "目前没有别人分享给你 ✓", "非负责人：等到负责人的「已同步」：" + JSON.stringify(e.rec.sh));
    });
  });
});

T("meowly 名单按钮：请求还没回来时再点不重发；停止共享成功但名单刷新失败：名单先去掉这个人并说一声", function (ok) {
  var c = mkL("owner"), body = c.doc.getElementById("wbtool-body"), confirmResolve = null;
  c.ttConfirm = function (m) { c.rec.confirms.push(m); return new Promise(function (r) { confirmResolve = r; }); };
  c.meowlyLedgerBind();
  c.doc.getElementById("mn-share").click();
  return settle().then(function () {
    var rm = body.querySelector('[data-msp="rm"][data-uid="u2"]');
    rm.click(); rm.click();
    ok(c.rec.confirms.length === 1 && rm.disabled, "确认框只弹一次，按钮先禁用");
    c.api.membersResult = { ok: false, kind: "offline", status: 0, message: "离线，恢复后自动同步" };
    confirmResolve(true);
    return settle();
  }).then(function () {
    ok(JSON.stringify(c.api.calls.removeMember) === '[["l","u2"]]', "只删一次");
    ok(body.textContent.indexOf("B · b@example.com") < 0, "名单里已经没有 B（服务器答应了）");
    var m = body.querySelector("#msp-msg").textContent;
    ok(/^已停止和 B 共享，但名单没能刷新（离线，恢复后自动同步）/.test(m), "说一声：" + m);
    var inv = body.querySelector('[data-msp="inv"]');
    body.querySelector("#msp-email").value = "d@example.com";
    var slow = null;
    c.api.spaces.invite = function (id, email, role) { c.api.calls.invite.push([id, email, role]); return new Promise(function (r) { slow = r; }); };
    inv.click(); inv.click();
    ok(c.api.calls.invite.length === 1, "加上：连点两次只发一次");
    c.meowlySpaceAct("inv", inv, { id: "l", name: "家庭账本", role: "owner" }, "editor", function () { });
    ok(c.api.calls.invite.length === 1, "请求还没回来时直接再调（不经点击）也不重发");
    slow({ ok: true, status: 200, data: membersFixture() });
    return settle();
  }).then(function () {
    c.api.revokeResult = { ok: true, status: 204, data: null };
    body.querySelector('[data-msp="revoke"][data-email="c@example.com"]').click();
    return settle();
  }).then(function () {
    ok(body.textContent.indexOf("c@example.com · 等对方登录") < 0, "撤回后（名单刷新失败）也先去掉");
    ok(/^已撤回给 c@example\.com 的邀请，但名单没能刷新/.test(body.querySelector("#msp-msg").textContent), body.querySelector("#msp-msg").textContent);
  });
});

T("meowly 服务器没给中文原因时（门禁的 HTML 403、旧格式 csrf / internal）换成中文", function (ok) {
  var c = mkM();
  ok(/门禁|登录/.test(c.meowlyFailText({ ok: false, kind: "forbidden", status: 403, message: "HTTP 403" })) &&
    c.meowlyFailText({ kind: "forbidden", status: 403, message: "HTTP 403" }).indexOf("HTTP") < 0, "HTML 403：" + c.meowlyFailText({ message: "HTTP 403" }));
  ok(/登录/.test(c.meowlyFailText({ kind: "auth", status: 401, message: "HTTP 401" })), "401");
  ok(/频繁/.test(c.meowlyFailText({ message: "HTTP 429" })), "429");
  ok(/服务器出错/.test(c.meowlyFailText({ message: "HTTP 500" })), "500");
  ok(/安全检查/.test(c.meowlyFailText({ kind: "forbidden", status: 403, code: "csrf", message: "HTTP 403" })), "旧格式 csrf");
  ok(/服务器出错/.test(c.meowlyFailText({ kind: "server", status: 500, code: "internal", message: "HTTP 500" })), "旧格式 internal");
  ok(c.meowlyFailText({ kind: "bad_request", status: 409, code: "last_owner", message: "不能移除唯一的所有者" }) === "不能移除唯一的所有者", "服务器的中文原样");
  ok(c.meowlyFailText("离线，恢复后自动同步") === "离线，恢复后自动同步" && c.meowlyFailText(new Error("x")) === "x" && c.meowlyFailText(null) === "未知原因", "字符串 / Error / 空");
  var d = mkL("owner"), body = d.doc.getElementById("wbtool-body");
  d.api.membersResult = { ok: false, kind: "forbidden", status: 403, message: "HTTP 403" };
  d.meowlyLedgerBind();
  d.doc.getElementById("mn-share").click();
  return settle().then(function () {
    ok(/读不到名单：.*(门禁|登录)/.test(body.textContent) && body.textContent.indexOf("HTTP 403") < 0, "名单读不到：中文：" + body.textContent);
  });
});

T("meowly 记账同步出错（U10 补）：2xx 正文不对不说离线；不是 JSON 的 4xx 按离线说；旧格式 csrf / internal 有中文", function (ok) {
  var c = mkM();
  function txt(j, st) { return textOf(c, c.meowlyMnErr(j, st)).textContent; }
  var off = txt({ error: "offline" }, 0);
  ok(txt({ error: "bad_response" }, 403) === off, "门禁的 HTML 403：按离线说");
  ok(txt({ error: "bad_response" }, 200) !== off && /服务器返回的内容不对/.test(txt({ error: "bad_response" }, 200)), "2xx 不合 schema：" + txt({ error: "bad_response" }, 200));
  ok(txt({ error: "invalid_response" }, 200) === txt({ error: "bad_response" }, 200), "invalid_response 用同一句");
  ok(/安全检查/.test(txt({ error: "csrf" }, 403)) && /服务器出错/.test(txt({ error: "internal" }, 500)), "csrf / internal");
  ok(txt({ error: "akahu_txn", detail: "invalid_response" }, 502).indexOf("Akahu 那边取流水出错了") === 0, "服务器把 invalid_response 放在 detail：主句还是 akahu_txn 的");
});

T("meowly 账本窗口：可编辑的人看到怎么退出共享", function (ok) {
  var c = mkL("editor");
  ok(textOf(c, c.meowlyLedgerHtml()).textContent.indexOf("要退出共享，请所有者在名单上点「停止共享」") < 0 && !!textOf(c, c.meowlyLedgerHtml()).querySelector('[data-msp="leave"]'), "换成退出共享按钮");
  ok(!textOf(c, mkL("owner").meowlyLedgerHtml()).querySelector('[data-msp="leave"]'), "所有者看不到");
});

// ---- P1b：开始共享 / 退出共享 / 开始分享 ----
var SHARE_MSG = "要联网、同步成功之后才能开始共享，等会儿再试";
// 登录的 u1、没有任何账本 / 菜谱空间；客户端每次 pullNow 都「已同步」一次（okSync=false 时不同步上），顺序记在 api.calls.order
function mkS(okSync) {
  var c = mkM();
  meU1(c);
  var cl = fakeClient();
  cl.pullNow = function () { cl.pulls++; c.api.calls.order.push("flush"); if (okSync !== false) c.meowlyHost.setStatus("已同步 ✓（09:30）", "ok"); return Promise.resolve(); };
  c.meowlyClient = cl;
  return c;
}
function spaceAfterCreate(c) {
  c.api.spaces.create = (function (orig) { return function (k) {
    return orig(k).then(function (r) { c.LS.store.tt_syncspaces = JSON.stringify([{ id: "ns", kind: "ledger", role: "owner", name: "家庭账本" }]); return r; });
  }; })(c.api.spaces.create);
}
function openLedgerWin(c) { c.meowlyLedgerBind(); c.doc.getElementById("mn-share").click(); return c.doc.getElementById("wbtool-body"); }

T("没有账本空间时显示开始共享表单", function (ok) {
  var c = mkS(), body = openLedgerWin(c);
  var t = body.textContent;
  ok(t.indexOf("把你的账本放进共享空间，和家人一起记。一起共享的：流水、税务记录、分类和规则、周期记账、银行账户；各看各的：币种、汇率、时间范围。") >= 0, t);
  var em = body.querySelector("#msp-email"), b = body.querySelector('[data-msp="start"]');
  ok(em && em.getAttribute("placeholder") === "对方登录用的 Google 邮箱", "邮箱输入");
  ok(b && b.textContent === "开始共享" && !!body.querySelector("#msp-msg"), "按钮和消息栏");
  ok(!!body.querySelector('[data-mspbox="ledger"] [data-msp="start"]'), "在 data-mspbox 里");
});

T("开始共享：先同步，再建空间、加人、再同步，按顺序", function (ok) {
  var c = mkS(), body = openLedgerWin(c);
  body.querySelector("#msp-email").value = "  D@Example.TEST ";
  var b = body.querySelector('[data-msp="start"]');
  c.api.spaces.create = (function (orig) { return function (k) {
    return orig(k).then(function (r) { c.LS.store.tt_syncspaces = JSON.stringify([{ id: "ns", kind: "ledger", role: "owner", name: "家庭账本" }]); return r; });
  }; })(c.api.spaces.create);
  b.click();
  ok(b.disabled, "请求没回来前按钮禁用");
  b.click();
  return settle().then(function () {
    ok(JSON.stringify(c.api.calls.order) === JSON.stringify(["flush", "create:ledger", "invite:ns:d@example.test:editor", "flush"]), JSON.stringify(c.api.calls.order));
    ok(c.doc.getElementById("wbtool-body").querySelector('[data-msp="start"]') === null, "重画了：现在是有空间的窗口");
    var lb = c.doc.getElementById("wbtool-body");
    ok(lb.querySelector("#msp-list").textContent.indexOf("d@example.test · 等对方登录") >= 0 && !!lb.querySelector('[data-msp="inv"]'), "名单里有刚邀请的人和加人表单：" + lb.querySelector("#msp-list").textContent);
    var m = c.doc.getElementById("wbtool-body").querySelector("#msp-msg").textContent;
    ok(m === "开始共享了 ✓ 已放进共享账本 3 条。让对方用这个邮箱登录新网站，打开记账页就行。", m);
  });
});

T("开始共享：邮箱不对什么都不发", function (ok) {
  var c = mkS(), body = openLedgerWin(c);
  body.querySelector("#msp-email").value = "nope";
  body.querySelector('[data-msp="start"]').click();
  return settle().then(function () {
    ok(c.api.calls.order.length === 0, "什么请求都没发：" + JSON.stringify(c.api.calls.order));
    ok(body.querySelector("#msp-msg").textContent === "邮箱格式不对：填对方登录用的 Google 邮箱", body.querySelector("#msp-msg").textContent);
    ok(!body.querySelector('[data-msp="start"]').disabled, "按钮没卡住");
  });
});

T("开始共享：同步没成功就不建空间", function (ok) {
  var c = mkS(false), body = openLedgerWin(c);
  body.querySelector("#msp-email").value = "d@example.test";
  body.querySelector('[data-msp="start"]').click();
  return settle().then(function () {
    ok(JSON.stringify(c.api.calls.order) === '["flush"]', JSON.stringify(c.api.calls.order));
    ok(body.querySelector("#msp-msg").textContent === SHARE_MSG, body.querySelector("#msp-msg").textContent);
    var d = mkM(); meU1(d);                                     // 没有同步客户端：一样不建
    var db = openLedgerWin(d);
    db.querySelector("#msp-email").value = "d@example.test";
    db.querySelector('[data-msp="start"]').click();
    return settle().then(function () { ok(d.api.calls.create.length === 0 && db.querySelector("#msp-msg").textContent === SHARE_MSG, "没有客户端：不建"); });
  });
});

T("开始共享：建空间 409 就不加人，说原因", function (ok) {
  var c = mkS(), body = openLedgerWin(c);
  c.api.createResult = { ok: false, kind: "conflict", status: 409, code: "already_shared", message: "你已经在共享账本里了" };
  body.querySelector("#msp-email").value = "d@example.test";
  body.querySelector('[data-msp="start"]').click();
  return settle().then(function () {
    ok(JSON.stringify(c.api.calls.order) === '["flush","create:ledger"]', JSON.stringify(c.api.calls.order));
    ok(body.querySelector("#msp-msg").textContent === "没成功：你已经在共享账本里了" && body.querySelector("#msp-msg").className.indexOf("err") >= 0, body.querySelector("#msp-msg").textContent);
    ok(!body.querySelector('[data-msp="start"]').disabled, "按钮放开");
    ok(/已经在共享/.test(c.meowlyFailText({ code: "already_shared", message: "HTTP 409" })) && /所有者/.test(c.meowlyFailText({ code: "last_owner", message: "HTTP 409" })), "兜底中文");
  });
});

T("开始共享：加人失败说空间已建好", function (ok) {
  var c = mkS(), body = openLedgerWin(c);
  spaceAfterCreate(c);
  c.api.inviteResult = { ok: false, kind: "bad_request", status: 400, code: "bad_request", message: "邮箱不对" };
  body.querySelector("#msp-email").value = "d@example.test";
  body.querySelector('[data-msp="start"]').click();
  return settle().then(function () {
    ok(JSON.stringify(c.api.calls.order) === '["flush","create:ledger","invite:ns:d@example.test:editor","flush"]', JSON.stringify(c.api.calls.order));
    var m = c.doc.getElementById("wbtool-body").querySelector("#msp-msg").textContent;
    ok(m === "共享空间建好了，但加人没成功：邮箱不对。在名单里再加一次", m);
    var lb = c.doc.getElementById("wbtool-body");
    ok(c.api.calls.members.length === 1 && lb.querySelector("#msp-list").textContent.indexOf("读取中") < 0 && !!lb.querySelector('[data-msp="inv"]'), "名单读出来了，有加人表单：" + lb.querySelector("#msp-list").textContent);
    ok(m === lb.querySelector("#msp-msg").textContent, "读名单后重画，消息还在");
  });
});

T("编辑者看到退出共享按钮，所有者看不到", function (ok) {
  var e = textOf(mkL("editor"), mkL("editor").meowlyLedgerHtml());
  var b = e.querySelector('[data-msp="leave"]');
  ok(b && b.textContent === "退出共享", "编辑者有");
  ok(e.textContent.indexOf("银行流水由账本的所有者那边同步") >= 0, "银行流水那句还在");
  ok(!textOf(mkL("owner"), mkL("owner").meowlyLedgerHtml()).querySelector('[data-msp="leave"]'), "所有者没有");
});

T("退出共享：确认后移除自己并同步；取消什么都不发", function (ok) {
  var c = mkL("editor"), cl = fakeClient();
  cl.pullNow = function () { c.api.calls.order.push("flush"); c.LS.store.tt_syncspaces = "[]"; return Promise.resolve(); };
  c.meowlyClient = cl; c.meowlyMe = { id: "u2", email: "b@example.com", name: "B" };
  var body = c.doc.getElementById("wbtool-body");
  c.rec.confirmAnswer = false;
  c.meowlyLedgerBind(); c.doc.getElementById("mn-share").click();
  body.querySelector('[data-msp="leave"]').click();
  return settle().then(function () {
    ok(c.rec.confirms[0] === "退出共享账本？你这边回到加入之前自己的记账（没有就是空的）；要回来请所有者再把你加进名单。", c.rec.confirms[0]);
    ok(c.api.calls.order.length === 0, "取消：什么都不发");
    c.rec.confirmAnswer = true;
    body.querySelector('[data-msp="leave"]').click();
    return settle();
  }).then(function () {
    ok(JSON.stringify(c.api.calls.order) === '["remove:l:u2","flush"]', JSON.stringify(c.api.calls.order));
    ok(body.querySelector("#msp-msg").textContent === "已经退出共享账本，你这边回到加入之前自己的记账（没有就是空的）；要回来请所有者再把你加进名单。", body.querySelector("#msp-msg").textContent);
    ok(!!body.querySelector('[data-msp="start"]'), "重画：没有共享账本了");
  });
});

T("开始共享：填自己的邮箱什么都不发", function (ok) {
  var c = mkS(), body = openLedgerWin(c);
  body.querySelector("#msp-email").value = " A@Example.COM ";
  body.querySelector('[data-msp="start"]').click();
  return settle().then(function () {
    ok(c.api.calls.order.length === 0, "什么请求都没发：" + JSON.stringify(c.api.calls.order));
    ok(body.querySelector("#msp-msg").textContent === "这是你自己的邮箱：填对方登录用的 Google 邮箱" && body.querySelector("#msp-msg").className.indexOf("err") >= 0, body.querySelector("#msp-msg").textContent);
    ok(!body.querySelector('[data-msp="start"]').disabled, "按钮没卡住");
  });
});

function mkSecondFlushFails(kind) {
  var c = mkS(), n = 0;
  c.meowlyClient.pullNow = function () { n++; c.api.calls.order.push("flush"); if (n === 1) c.meowlyHost.setStatus("已同步 ✓（09:30）", "ok"); return Promise.resolve(); };
  if (kind === "recipes") c.api.createResult = { ok: true, status: 201, data: { space: { id: "rs", kind: "recipes", name: "A 的菜谱", role: "owner" }, copied: 0 } };
  return c;
}
T("开始共享：建好后这台设备没同步上，提醒别记账", function (ok) {
  var c = mkSecondFlushFails("ledger"), body = openLedgerWin(c);
  spaceAfterCreate(c);
  body.querySelector("#msp-email").value = "d@example.test";
  body.querySelector('[data-msp="start"]').click();
  return settle().then(function () {
    var m = c.doc.getElementById("wbtool-body").querySelector("#msp-msg");
    ok(m.textContent === "共享空间建好了，但这台设备还没同步上：等状态显示「已同步」之后再记账" && m.className.indexOf("err") >= 0, m.textContent);
  });
});
T("开始分享：建好后这台设备没同步上，提醒别改菜谱", function (ok) {
  var c = mkSecondFlushFails("recipes"), fb = c.doc.getElementById("food-body");
  c.foodTab = "share";
  fb.innerHTML = c.meowlyShareCardHtml();
  fb.querySelector("#msp-email").value = "d@example.test";
  c.meowlyShareAct(fb.querySelector('[data-msp="start"]'));
  return settle().then(function () {
    var m = fb.querySelector("#msp-msg").textContent;
    ok(m === "共享空间建好了，但这台设备还没同步上：等状态显示「已同步」之后再改菜谱", m);
  });
});
T("退出共享：没成功就说原因、按钮放开、不同步", function (ok) {
  var c = mkL("editor"), cl = fakeClient();
  cl.pullNow = function () { c.api.calls.order.push("flush"); return Promise.resolve(); };
  c.meowlyClient = cl; c.meowlyMe = { id: "u2", email: "b@example.com", name: "B" };
  c.api.removeResult = { ok: false, kind: "bad_request", status: 409, code: "last_owner", message: "不能移除唯一的所有者" };
  c.rec.confirmAnswer = true;
  c.meowlyLedgerBind(); c.doc.getElementById("mn-share").click();
  var body = c.doc.getElementById("wbtool-body"), b = body.querySelector('[data-msp="leave"]');
  b.click();
  return settle().then(function () {
    ok(JSON.stringify(c.api.calls.order) === '["remove:l:u2"]', JSON.stringify(c.api.calls.order));
    var m = body.querySelector("#msp-msg");
    ok(m.textContent.indexOf("没成功：") === 0 && m.className.indexOf("err") >= 0, m.textContent);
    ok(!b.disabled, "按钮放开");
  });
});

T("菜谱：没有自己的空间时显示开始分享，邀请角色是 viewer", function (ok) {
  var c = mkS(), fb = c.doc.getElementById("food-body");
  c.foodTab = "share";
  fb.innerHTML = c.meowlyShareCardHtml();
  ok(fb.textContent.indexOf("把你的菜谱和点单分享给家人（对方只能看，不能改）。") >= 0, fb.textContent);
  var b = fb.querySelector('[data-msp="start"]');
  ok(b && b.textContent === "开始分享" && !!fb.querySelector("#msp-email") && !!fb.querySelector("#msp-msg"), "表单");
  c.api.createResult = { ok: true, status: 201, data: { space: { id: "rs", kind: "recipes", name: "A 的菜谱", role: "owner" }, copied: 0 } };
  fb.querySelector("#msp-email").value = "d@example.test";
  c.meowlyShareAct(b);
  return settle().then(function () {
    ok(JSON.stringify(c.api.calls.order) === JSON.stringify(["flush", "create:recipes", "invite:rs:d@example.test:viewer", "flush"]), JSON.stringify(c.api.calls.order));
    ok(c.rec.renders === 1, "重画分享页");
    ok(fb.querySelector("#msp-msg").textContent === "开始分享了 ✓ 对方用这个邮箱登录新网站，在「看看别人分享了什么」里就能看到。", fb.querySelector("#msp-msg").textContent);
  });
});

// ---- Task 12 的调用点 ----
T("日历：gcalHasRT / gcalConnect / gcalRelink / gcalRenew / 续期心跳 分流到 meowly", function (ok) {
  ok(/function gcalHasRT\(\)\{if\(SYNC_KIND==="meowly"\)return cloudSignedIn\(\)&&!!load\("tt_gcalsrv",false\);return !!\(sbUser&&load\("tt_grt_"\+sbUser\.id,false\)\);\}/.test(SRC), "gcalHasRT");
  ok(/function gcalRelink\(\)\{\s*\n\s*if\(SYNC_KIND==="meowly"\)return meowlyGcalConnect\(\);\s*\n\s*if\(!SB\)/.test(SRC), "gcalRelink");
  ok(/function gcalConnect\(\)\{[^\n]*\n\s*if\(SYNC_KIND==="meowly"\)return meowlyGcalConnect\(\);\s*\n\s*silentMode=false;/.test(SRC), "gcalConnect");
  ok(/if\(t\|\|quiet\)return t;\s*\n\s*if\(SYNC_KIND==="meowly"\)return null;[^\n]*\n\s*trySilentGcal\(\);/.test(SRC), "gcalRenew 不退回 GIS");
  ok(/else if\(\(!s\|\|!s\.t\|\|s\.exp<=Date\.now\(\)\)&&\(SYNC_KIND==="meowly"\?cloudSignedIn\(\):sbUser\)\)gcalRenew\(true\);/.test(SRC), "过期了的心跳：meowly 看 cloudSignedIn");
  ok(/gcalKeepAlive\(\);\s*\n\s*if\(SYNC_KIND==="meowly"\)return;[^\n]*\n\s*gStatusEl\.textContent="Google 授权过期了，正在尝试自动续…";/.test(SRC),
    "开页面时 token 过期：meowly 不在这里续（还不知道是谁），也不写旧的「约管 1 小时」");
  ok(/meowlyStartClient\(a&&a\.replace&&a\.id===mine\.id\?"replace":"merge"\);\s*\n\s*meowlyGcalResume\(\);\}/.test(SRC), "登录确认后续日历 token");
  ok(/meowlyLoginNote\(\);\s*\n\s*meowlyGcalNote\(\);/.test(SRC), "启动时读 ?gcal=");
});
T("记账：mnSync 成员分支、Akahu 参数、出错文案；ledBind 调用处", function (ok) {
  ok(/function mnSync\(\)\{\s*\n\s*if\(ledIsMember\(\)\)\{\s*\n[^\n]*\n\s*return \(SYNC_KIND==="meowly"\?syncPullNow\(\):ledPull\(false\)\)\.then\(function\(\)\{\}\);\}/.test(SRC), "成员：meowly 用 syncPullNow");
  ok(/esc\(SYNC_KIND==="meowly"\?meowlyLedgerOwner\(\):ledOwnerName\(\)\)/.test(SRC), "成员：所有者的名字");
  ok(/var aq=mnCfg\.since\?\{start:mnCfg\.since\+"T00:00:00Z"\}:\{\};\s*\n\s*return akahuRequest\(SYNC_KIND==="meowly"\?aq:JSON\.stringify\(aq\)\)\.then/.test(SRC), "Akahu：meowly 传对象");
  ok(/if\(!o\.ok\)\{\s*\n\s*if\(SYNC_KIND==="meowly"\)\{mnStatus\(meowlyMnErr\(o\.j,o\.st\),true\);return;\}/.test(SRC), "出错文案（带状态码）");
  ok(/mnStatus\(\(SYNC_KIND==="meowly"\?"银行同步出错":"连不上 Edge Function/.test(SRC), "请求本身抛错：meowly 不提 Edge Function");
  ok(/if\(SYNC_KIND==="legacy"\)ledBind\(\);else meowlyLedgerBind\(\);/.test(SRC), "ledBind 调用处");
});
T("菜谱分享：shareUpSoon / shareDown / renderFoodShare / #food-body 点击 分流到 meowly", function (ok) {
  ok(/function shareUpSoon\(\)\{\s*\n\s*if\(SYNC_KIND==="meowly"\)return;/.test(SRC), "shareUpSoon");
  ok(/function shareDown\(\)\{\s*\n\s*if\(SYNC_KIND==="meowly"\)return meowlyShareDown\(\);/.test(SRC), "shareDown");
  ok(/function renderFoodShare\(box\)\{[^\n]*\n[^\n]*\n\s*var html=SYNC_KIND==="meowly"\?meowlyShareCardHtml\(\):\('<div class="sh-card"><h4>把我的菜谱和点单分享出去/.test(SRC), "renderFoodShare 顶部卡片");
  ok(/box\.innerHTML=html;\s*\n\s*if\(SYNC_KIND==="meowly"\)meowlyShareCardLoad\(\);\}/.test(SRC), "画完读名单");
  ok(/getElementById\("food-body"\)\.addEventListener\("click",async function\(e\)\{\s*\n\s*if\(SYNC_KIND==="meowly"&&e\.target\.closest\("\[data-msp\]"\)\)\{meowlyShareAct\(e\.target\.closest\("\[data-msp\]"\)\);return;\}/.test(SRC), "#food-body 点击");
  ok(/>这条路不用登录'\+\(SYNC_KIND==="meowly"\?"":"、不占 Supabase 额度"\)\+'：菜谱直接存进你仓库的/.test(SRC), "GitHub 卡片 meowly 下不提 Supabase");
});
T("录音：收回本机走 download / 删不掉就抛错；云端音频放不出来时说一声（meowly）", function (ok) {
  ok(/if\(SYNC_KIND==="meowly"\)blob=await meowlyAudioDownload\(ltCur\.cloud\);[^\n]*\n\s*else\{\s*\n\s*var u=await ltCloudURL\(ltCur\.cloud\);\s*\n\s*if\(!u\)throw new Error\("拿不到下载地址"\);\s*\n\s*blob=await \(await fetch\(u\)\)\.blob\(\);\}/.test(SRC), "下载");
  ok(/await recPut\(id,blob\);\s*\n\s*if\(SYNC_KIND==="meowly"\)await meowlyAudioDrop\(ltCur\.cloud\);[^\n]*\n\s*else await ltDropCloud\(ltCur\.cloud\);/.test(SRC), "删云端");
  ok(/if\(!blob&&r\.cloud\)\{ltCacheCloud\(r\.id,r\.cloud\);if\(SYNC_KIND==="meowly"\)meowlyAudioWatch\(au,ltURL\);\}\}/.test(SRC), "ltOpen 挂 <audio> 出错的提示");
  ok(/\?\(SYNC_KIND==="meowly"\?MEOWLY_AUDIO_MISS:"云端音频取不回来（可能没登录，或者桶里已经没有了）。文字都在，可以只看不听。"\)/.test(SRC), "取不到地址时 meowly 不说「桶」");
});
T("词典 / 录音：meowly 下出错不提 SQL / Supabase 存储桶", function (ok) {
  ok(/if\(r\.error\)\{dictProg\("上传失败："\+r\.error\.message\+\(SYNC_KIND==="legacy"\?"　—— 多半是还没跑配置 SQL":""\)\);if\(SYNC_KIND==="legacy"\)showCloudSQL\(\);return;\}/.test(SRC), "上传失败");
  ok(/catch\(err\)\{dictProg\("上传失败："\+String\(err&&err\.message\|\|err\)\);if\(SYNC_KIND==="legacy"\)showCloudSQL\(\);return;\}\}/.test(SRC), "上传抛错");
  ok(/if\(SYNC_KIND==="legacy"&&\/not \*found\|bucket\|does not exist\/i\.test\(m\)\)/.test(SRC), "录音存储桶提示只在 legacy");
});

// ======== Task 13：搬家（旧网站上传、新网站恢复、已搬家设备列表）========
var MOVE_DESC = "先在新网站登录，拿到搬家码，10 分钟内填在这里。会把这台设备上的界面设置、书、录音和图片搬过去；密钥和旧的同步设置不搬。";
var MOVE_RO = "已搬到新网站 meowly.goalong.nz，这里只读。还没搬家的设备：设置 → 👤 账号 → 搬家到新网站";
var MOVE_HOLD = "有从旧网站搬过来的数据，点这里恢复到这台设备";
var BID1 = "33333333-3333-4333-8333-333333333333", BID2 = "44444444-4444-4444-8444-444444444444";
// 页面的轮询、倒计时用 setTimeout：测试里 unref，断言失败时也不会把进程吊住
function unrefTimeout(fn, ms) { var t = setTimeout(fn, ms); if (t && t.unref) t.unref(); return t; }
// MeowlySync.move 的桩：记下 uploadDevice / restoreBundle 的参数，回应可以按用例换
function fakeMove() {
  var m = { uploads: [], restores: [], labels: [] };
  m.uploadResult = { bundleId: BID1, keys: 3, entries: 2, skipped: [], dropped: [] };
  m.uploadDevice = function (o) { m.uploads.push(o); return m.onUpload ? m.onUpload(o) : Promise.resolve(m.uploadResult); };
  m.restoreResult = { keys: 2, entries: 3, kept: 0, failed: 0 };
  m.restoreBundle = function (o) { m.restores.push(o); return m.onRestore ? m.onRestore(o) : Promise.resolve(m.restoreResult); };
  m.moveCodeLabel = function (code, host) {
    m.labels.push([code, host]);
    return (String(host).toLowerCase() === "meowly-staging.goalong.nz" ? "S-" : "") + code;
  };
  return m;
}
function bundleRow(o) {
  var b = { id: BID1, deviceLabel: "iPhone · Safari", createdAt: "2026-12-12T01:00:00.000Z", completedAt: "2026-12-12T01:05:00.000Z",
    restoredAt: null, keyCount: 3, entries: [] };
  Object.keys(o || {}).forEach(function (k) { b[k] = o[k]; });
  return b;
}
function bundlesOk(list) { return { ok: true, status: 200, data: { bundles: list } }; }
function mkMove(over) {
  over = over || {};
  if (!("LEGACY_READONLY" in over)) over.LEGACY_READONLY = false;
  over.setTimeout = unrefTimeout;
  var logs = [];
  over.console = { log: console.log, error: function () { logs.push([].slice.call(arguments).map(String).join(" ")); } };   // 出错用例里 meowlyLog 的输出收起来
  var c = mkM(over);
  c.logs = logs;
  c.move = fakeMove();
  c.window.MeowlySync.move = c.move;
  c.window.indexedDB = { tag: "idb" };
  var mv = c.api.move = {
    calls: { createCode: 0, bundles: 0 },
    codeResult: { ok: true, status: 200, data: { code: "AB12-CD34", expiresAt: new Date(Date.now() + 600000).toISOString() } },
    bundlesResult: bundlesOk([]),
    createCode: function () { mv.calls.createCode++; return Promise.resolve(mv.codeResult); },
    bundles: function () { mv.calls.bundles++; return Promise.resolve(mv.bundlesResult); }
  };
  // jsdom 不开 pretendToBeVisual 时 document.hidden 恒为 true：这里由用例决定标签页在不在前台（默认在）
  c.tabHidden = false;
  Object.defineProperty(c.doc, "hidden", { configurable: true, get: function () { return !!c.tabHidden; } });
  c.visible = function (on) { c.tabHidden = !on; c.doc.dispatchEvent(new c.doc.defaultView.Event("visibilitychange")); };
  return c;
}
// 录音库（ttrec）的桩：audio 仓库的游标逐个给出 keys() 里的 id（全走微任务，settle() 之内走完）
function fakeRecDB(keys) {
  return function () {
    return Promise.resolve({ transaction: function () { return { objectStore: function () { return { openCursor: function () {
      var rq = { result: null }, ks = keys().slice(), i = 0;
      function step() { rq.result = i < ks.length ? { key: ks[i], continue: function () { i++; Promise.resolve().then(step); } } : null; rq.onsuccess(); }
      Promise.resolve().then(step);
      return rq;
    } }; } }; } });
  };
}
// 搬家 + 笔记本镜像：页面真的 noteMirror / reconcileNotes，书库（bAll）、录音库（recDB）是桩；c.books、c.recKeys 是本机现在有的
function mkNotes(over) {
  var c = mkMove(over);
  c.books = []; c.recKeys = []; c.notes = [];
  c.bAll = function () { return Promise.resolve(c.books.map(function (b) { return typeof b === "string" ? { id: b } : b; })); };
  c.recDB = fakeRecDB(function () { return c.recKeys; });
  c.saveNotes = function () { c.LS.setItem("tt_notes", JSON.stringify(c.notes)); };
  vm.runInContext(NOTES_SRC, c);
  return c;
}
var ACCT_A = "11111111-1111-4111-8111-111111111111", ACCT_B = "22222222-2222-4222-8222-222222222222";
function bookId(t, r) { return "b" + t.toString(36) + r; }
function asUser(c, id, name) {
  c.LS.setItem("tt_syncacct", JSON.stringify({ id: id }));
  c.meowlyMe = { id: id, email: name.toLowerCase() + "@example.test", name: name };
}
function byId(c, id) { return c.doc.getElementById(id); }
// 旧网站：切换日前卡片只在网址带 ?move=1 时出现（open 默认 true = 演练的网址）
function mkLegacy(over, open) {
  var o = { SYNC_KIND: "legacy" };
  Object.keys(over || {}).forEach(function (k) { o[k] = over[k]; });
  var c = mkMove(o);
  if (open !== false) c.location.search = "?move=1";
  return c;
}

T("legacy 账号页有搬家卡片：#move-code、#move-go", function (ok) {
  var c = mkLegacy();
  c.moveCardRender();
  var card = byId(c, "move-card");
  ok(card && !card.hidden, "卡片显示");
  ok(byId(c, "move-code") && byId(c, "move-go"), "#move-code、#move-go");
  ok(card.textContent.indexOf("🚚 搬家到新网站") >= 0, "标题");
  ok(card.textContent.indexOf(MOVE_DESC) >= 0, "说明原文");
  ok(byId(c, "move-label") && byId(c, "move-label").value === "iPhone · Safari", "设备名默认 meowlyDeviceName(navigator.userAgent)");
  ok(byId(c, "move-go").textContent === "开始搬家", "按钮文字");
  ok(!byId(c, "move-new-code"), "没有新网站的按钮");
  ok(byId(c, "sync-banner") === null, "LEGACY_READONLY 为假：没有横幅");
  ok(c.api.move.calls.bundles === 0 && c.api.move.calls.createCode === 0, "旧网站不碰新网站的接口");
  var d = mkLegacy();
  d.window.MeowlySync = undefined;
  d.moveCardRender();
  ok(byId(d, "move-go") && !byId(d, "move-card").hidden, "同步模块没加载也照样画（点了再说）");
  var pane = c.doc.querySelector('.set-pane[data-pane="account"]');
  ok(pane.lastElementChild === card && card.className === "set-item", "建在账号页里（登录那一块之后）");
});

T("meowly 账号页有 #move-new-code，没有 #move-code", function (ok) {
  var c = mkMove(); signIn(c);
  c.api.move.bundlesResult = bundlesOk([bundleRow(),
    bundleRow({ id: BID2, deviceLabel: "Mac · Chrome", restoredAt: "2026-12-12T02:00:00.000Z" }),
    bundleRow({ id: "55555555-5555-4555-8555-555555555555", deviceLabel: "<b>Win</b>", completedAt: null, createdAt: new Date(Date.now() - 3 * 3600000).toISOString() })]);
  return Promise.resolve(c.moveCardRender()).then(function () {
    var card = byId(c, "move-card");
    ok(card && !card.hidden, "登录了：卡片显示");
    ok(byId(c, "move-new-code") && byId(c, "move-new-code").textContent === "获取搬家码", "#move-new-code");
    ok(!byId(c, "move-code") && !byId(c, "move-go"), "没有旧网站的输入框");
    ok(card.textContent.indexOf("🚚 从旧网站搬家") >= 0, "标题");
    ok(card.textContent.indexOf("已搬家的设备") >= 0, "列表标题");
    var rows = card.querySelectorAll("#move-list .sess-row");
    ok(rows.length === 3, "三个包：" + rows.length);
    ok(rows[0].textContent.indexOf("iPhone · Safari · " + localWhen("2026-12-12T01:05:00.000Z") + " · 未恢复") === 0, "设备名 · 时间 · 未恢复：" + rows[0].textContent);
    ok(!!rows[0].querySelector('[data-move-restore="' + BID1 + '"]'), "未恢复的带恢复按钮");
    ok(rows[1].textContent.indexOf("Mac · Chrome · ") === 0 && rows[1].textContent.indexOf("已恢复") > 0 && !rows[1].querySelector("[data-move-restore]"), "已恢复的没有按钮");
    ok(rows[2].textContent.indexOf("<b>Win</b>") === 0 && rows[2].querySelector("b") === null, "设备名按文字显示");
    ok(rows[2].textContent.indexOf("没传完") > 0 && !rows[2].querySelector("[data-move-restore]"), "没传完的没有按钮");
    var d = mkMove();
    d.moveCardRender();
    ok(byId(d, "move-card") === null && d.api.move.calls.bundles === 0, "没登录：卡片根本不建，不查");
    var e = mkMove(); signIn(e);
    e.window.MeowlySync.move = undefined;
    e.moveCardRender();
    ok(byId(e, "move-card") === null, "同步模块里没有 move（旧缓存）：不建");
    var f = mkMove(); signIn(f);
    f.api.move.bundlesResult = { ok: false, kind: "offline", status: 0, message: "离线，恢复后自动同步" };
    return Promise.resolve(f.moveCardRender()).then(function () {
      ok(/读不到已搬家的设备：离线/.test(byId(f, "move-list").textContent), "读不到说原因：" + byId(f, "move-list").textContent);
      var g = mkMove(); signIn(g);
      return Promise.resolve(g.moveCardRender()).then(function () {
        ok(/还没有/.test(byId(g, "move-list").textContent), "一个都没有");
      });
    });
  });
});

T("legacy 开始搬家：调 MeowlySync.move.uploadDevice，进度、完成、跳过的大文件和没搬的键逐个列出", function (ok) {
  var c = mkLegacy();
  c.moveCardRender();
  byId(c, "move-go").click();
  ok(/先填/.test(byId(c, "move-msg").textContent) && c.move.uploads.length === 0, "没填码：不搬");
  byId(c, "move-code").value = " s-ab12-cd34 ";
  byId(c, "move-label").value = "  厨房 iPad ";
  var release = null;
  c.move.onUpload = function (o) {
    o.onProgress(3, 40, "书《小王子》");
    ok(byId(c, "move-msg").textContent === "正在上传 3/40：书《小王子》 …", "进度行：" + byId(c, "move-msg").textContent);
    ok(byId(c, "move-go").disabled, "搬的时候按钮禁用");
    return new Promise(function (r) { release = r; });
  };
  byId(c, "move-go").click();
  byId(c, "move-go").click();
  c.moveGo();                                          // 按钮禁用之外，函数自己也不重进
  ok(c.move.uploads.length === 1, "只开始一次");
  var u = c.move.uploads[0] || {};
  ok(u.code === "s-ab12-cd34" && u.deviceLabel === "厨房 iPad", "码和设备名（去掉首尾空白）：" + u.code + "|" + u.deviceLabel);
  ok(u.ls === c.LS && u.idb === c.window.indexedDB, "这台设备的 localStorage 和 indexedDB");
  ok(typeof u.onProgress === "function", "onProgress");
  return settle().then(function () {
    release({ bundleId: BID1, keys: 3, entries: 37, dropped: ["tt_has space"], skipped: [
      { db: "ttbooks", store: "blob", key: "b1", reason: "too_large", what: "书《大部头》", name: "大部头" },
      { db: "ttrec", store: "audio", key: "r1", reason: "unreadable", what: "录音《周会》", name: "周会" },
      { db: "ttbooks", store: "trans", key: "k", reason: "invalid_data", what: "书的翻译" },
      { db: "ttbooks", store: "blob", key: "b2", reason: "too_large", what: "书", name: "<img src=x onerror=alert(1)>" }] });
    return settle();
  }).then(function () {
    ok(byId(c, "move-msg").textContent === "搬家完成 ✓ 回到新网站，点「恢复到这台设备」", "完成：" + byId(c, "move-msg").textContent);
    var lines = [].map.call(c.doc.querySelectorAll("#move-skip > div"), function (d) { return d.textContent; });
    ok(lines.indexOf("《大部头》太大（超过 95 MB），请在新网站重新导入") >= 0, "大文件：" + JSON.stringify(lines));
    ok(lines.indexOf("没搬：tt_has space") >= 0, "没搬的键（C15）");
    ok(lines.indexOf("录音《周会》读不出来或传不上去，没搬") >= 0, "读不出来的");
    ok(lines.indexOf("书的翻译里有存不下的字符，没搬") >= 0, "有存不下的字符的");
    ok(lines.indexOf("《<img src=x onerror=alert(1)>》太大（超过 95 MB），请在新网站重新导入") >= 0, "书名按文字显示");
    ok(c.doc.querySelector("#move-skip img") === null, "书名里的标签不当 HTML");
    ok(lines.length === 5, "一共 5 行");
    ok(!byId(c, "move-go").disabled, "完成后按钮恢复");
  });
});

T("legacy 搬家出错：原因按文字说、按钮恢复；同步模块没加载就说一声", function (ok) {
  var c = mkLegacy();
  c.moveCardRender();
  byId(c, "move-code").value = "AB12CD34";
  c.move.onUpload = function () { var e = new Error("<b>搬家码</b>不对"); e.code = "code_invalid"; return Promise.reject(e); };
  byId(c, "move-go").click();
  return settle().then(function () {
    var m = byId(c, "move-msg");
    ok(m.textContent === "搬家没成功：<b>搬家码</b>不对", "原因：" + m.textContent);
    ok(m.querySelector("b") === null, "不当 HTML");
    ok(!byId(c, "move-go").disabled, "按钮恢复");
    var d = mkLegacy();
    d.moveCardRender();
    d.window.MeowlySync = undefined;
    byId(d, "move-code").value = "AB12CD34";
    byId(d, "move-go").click();
    ok(byId(d, "move-msg").textContent === "搬家模块没加载，刷新页面再试", "没加载：" + byId(d, "move-msg").textContent);
    var e = mkLegacy();
    e.moveCardRender();
    byId(e, "move-code").value = "AB12CD34";
    byId(e, "move-label").value = "   ";
    byId(e, "move-go").click();
    ok(e.move.uploads[0] && e.move.uploads[0].deviceLabel === "iPhone · Safari", "设备名空着就用默认的");
    var f = mkLegacy();
    f.moveCardRender();
    byId(f, "move-code").value = "AB12CD34";
    f.move.onUpload = function () { throw new Error("同步抛错"); };
    byId(f, "move-go").click();
    return settle().then(function () {
      ok(byId(f, "move-msg").textContent === "搬家没成功：同步抛错" && !byId(f, "move-go").disabled, "uploadDevice 同步抛错也接住");
    });
  });
});

T("LEGACY_READONLY：旧网站顶部横幅指向搬家卡片；点它打开设置的账号页", function (ok) {
  var c = mkLegacy({ LEGACY_READONLY: true });
  c.doc.body.insertAdjacentHTML("beforeend", '<button id="settings-btn"></button><button class="set-nav-i" data-pane="account"></button>');
  var clicks = [];
  byId(c, "settings-btn").addEventListener("click", function () { clicks.push("settings"); });
  c.doc.querySelector('.set-nav-i[data-pane="account"]').addEventListener("click", function () { clicks.push("account"); });
  c.moveCardRender();
  var b = byId(c, "sync-banner");
  ok(b && !b.hidden, "横幅");
  ok(b && b.textContent === MOVE_RO, "原文：" + (b && b.textContent));
  b.querySelector("[data-move-open]").click();
  ok(clicks.join(",") === "settings,account", "打开设置 → 账号：" + clicks);
  ok(!b.hidden, "旧网站只读的横幅一直在");
  ok(byId(c, "move-go"), "卡片照常");
});

T("meowly 获取搬家码：显示码（staging 加 S-）和倒计时，写 tt_movecode；收到包 → 「收到「设备名」的数据」+ 恢复按钮", function (ok) {
  var c = mkMove(); signIn(c);
  var exp = Date.now() + 600000;
  c.api.move.codeResult = { ok: true, status: 200, data: { code: "AB12-CD34", expiresAt: new Date(exp).toISOString() } };
  return Promise.resolve(c.moveCardRender()).then(function () {
    byId(c, "move-new-code").click();
    return settle();
  }).then(function () {
    ok(c.api.move.calls.createCode === 1, "要了一个码");
    ok(c.move.labels.length === 1 && c.move.labels[0][1] === "meowly-staging.goalong.nz", "按网址决定前缀");
    var box = byId(c, "move-code-box").textContent;
    ok(box.indexOf("S-AB12-CD34") >= 0, "staging 的码前面加 S-：" + box);
    ok(/还剩 (9:5\d|10:00)/.test(box), "10 分钟倒计时：" + box);
    var mc = JSON.parse(c.LS.store.tt_movecode || "null") || {};
    ok(mc.issuedAt === new Date(exp - 600000).toISOString(), "tt_movecode.issuedAt = 服务器发码的时刻：" + c.LS.store.tt_movecode);
    ok(c.LS.store.tt_movecode.indexOf("AB12") < 0, "码本身不存");
    // 发码之前的包、没传完的不算
    c.api.move.bundlesResult = bundlesOk([
      bundleRow({ id: BID2, createdAt: new Date(exp - 700000).toISOString() }),
      bundleRow({ createdAt: new Date(exp - 590000).toISOString(), completedAt: null, entries: [{}, {}] })]);
    return c.movePollOnce();
  }).then(function () {
    var inc = byId(c, "move-incoming");
    ok(/正在接收「iPhone · Safari」的数据…（已收到 2 条）/.test(inc.textContent), "还在传：" + inc.textContent);
    ok(!inc.querySelector("[data-move-restore]"), "没传完不给恢复");
    c.api.move.bundlesResult = bundlesOk([bundleRow({ createdAt: new Date(exp - 590000).toISOString() })]);
    return c.movePollOnce();
  }).then(function () {
    var inc = byId(c, "move-incoming");
    ok(inc.textContent.indexOf("收到「iPhone · Safari」的数据") === 0, "收到：" + inc.textContent);
    var btn = inc.querySelector('[data-move-restore="' + BID1 + '"]');
    ok(btn && btn.textContent === "恢复到这台设备", "恢复按钮");
    ok(!("tt_movecode" in c.LS.store), "收到了：tt_movecode 删掉");
    ok(byId(c, "move-code-box").textContent === "", "码那行收起");
    var n = c.api.move.calls.bundles;
    return c.movePollOnce().then(function () { ok(c.api.move.calls.bundles === n, "不再查"); });
  }).then(function () { c.moveStopPoll(); });
});

T("搬家码：拿不到说原因；过期了说一声、删 tt_movecode；刷新后接着等（tt_movecode 还在有效期）", function (ok) {
  var c = mkMove(); signIn(c);
  c.api.move.codeResult = { ok: false, kind: "rate_limited", status: 429, code: "rate_limited", message: "请求太频繁，请稍后再试" };
  return Promise.resolve(c.moveCardRender()).then(function () {
    byId(c, "move-new-code").click();
    return settle();
  }).then(function () {
    ok(/没拿到搬家码：请求太频繁/.test(byId(c, "move-msg").textContent), "拿不到：" + byId(c, "move-msg").textContent);
    ok(!("tt_movecode" in c.LS.store) && !byId(c, "move-new-code").disabled, "什么都没记、按钮恢复");
    var d = mkMove(); signIn(d);
    var old = Date.now() - 700000;
    d.LS.store.tt_movecode = JSON.stringify({ issuedAt: new Date(old).toISOString(), t: old });
    return Promise.resolve(d.moveCardRender()).then(function () { return d.movePollOnce(); }).then(function () {
      ok(!("tt_movecode" in d.LS.store), "过期：删掉 tt_movecode");
      ok(/搬家码过期了/.test(byId(d, "move-code-box").textContent), "说过期了：" + byId(d, "move-code-box").textContent);
      d.moveStopPoll();
    });
  }).then(function () {
    var e = mkMove(); signIn(e);
    var t0 = Date.now() - 60000;
    e.LS.store.tt_movecode = JSON.stringify({ issuedAt: new Date(t0).toISOString(), t: t0 });
    e.api.move.bundlesResult = bundlesOk([bundleRow({ createdAt: new Date(t0 + 1000).toISOString() })]);
    e.moveAfterLogin();
    return settle().then(function () {
      ok(e.api.move.calls.bundles >= 1, "登录后接着查");
      var b = byId(e, "sync-banner");
      ok(b && !b.hidden && b.textContent === MOVE_HOLD, "收到了：横幅提示（设置没打开也看得到）");
      ok(!("tt_movecode" in e.LS.store), "删掉 tt_movecode");
      e.moveStopPoll();
    });
  });
});

T("恢复到这台设备：调 restoreBundle，成功后整页重新载入；有失败先说再载入；出错说原因", function (ok) {
  var c = mkMove(); signIn(c);
  c.api.move.bundlesResult = bundlesOk([bundleRow()]);
  return Promise.resolve(c.moveCardRender()).then(function () {
    c.doc.querySelector('[data-move-restore="' + BID1 + '"]').click();
    return settle();
  }).then(function () {
    var r = c.move.restores[0] || {};
    ok(c.move.restores.length === 1 && r.bundleId === BID1, "restoreBundle(bundleId)");
    ok(r.api === c.api && r.ls === c.LS && r.idb === c.window.indexedDB, "api、ls、idb");
    ok(c.rec.reloads === 1, "恢复完 location.reload()");
    var d = mkMove(); signIn(d);
    d.api.move.bundlesResult = bundlesOk([bundleRow()]);
    d.move.restoreResult = { keys: 1, entries: 2, kept: 0, failed: 2 };
    return Promise.resolve(d.moveCardRender()).then(function () {
      d.doc.querySelector("[data-move-restore]").click();
      return settle();
    }).then(function () {
      ok(d.rec.alerts.length === 1 && /2 条没恢复成功/.test(d.rec.alerts[0]), "有失败先说：" + d.rec.alerts[0]);
      ok(d.rec.reloads === 1, "说完再载入");
    });
  }).then(function () {
    var e = mkMove(); signIn(e);
    e.api.move.bundlesResult = bundlesOk([bundleRow()]);
    e.move.onRestore = function (o) {
      o.onProgress(2, 5);
      ok(byId(e, "move-msg").textContent === "正在恢复 2/5 …", "进度：" + byId(e, "move-msg").textContent);
      ok(e.doc.querySelector("[data-move-restore]").disabled, "恢复中按钮禁用");
      return Promise.reject(new Error("离线，恢复后自动同步"));
    };
    return Promise.resolve(e.moveCardRender()).then(function () {
      e.doc.querySelector("[data-move-restore]").click();
      e.doc.querySelector("[data-move-restore]").click();
      return settle();
    }).then(function () {
      ok(e.move.restores.length === 1, "连点只恢复一次");
      ok(byId(e, "move-msg").textContent === "恢复没成功：离线，恢复后自动同步", "出错说原因：" + byId(e, "move-msg").textContent);
      ok(e.rec.reloads === 0, "出错不载入");
      ok(!e.doc.querySelector("[data-move-restore]").disabled, "按钮恢复");
    });
  });
});

T("登录后：有没恢复的包、本机没有 tt_moved → 横幅；点它打开账号页的搬家卡片", function (ok) {
  var c = mkMove(); signIn(c);
  c.api.move.bundlesResult = bundlesOk([bundleRow()]);
  c.doc.body.insertAdjacentHTML("beforeend", '<button id="settings-btn"></button><button class="set-nav-i" data-pane="account"></button>');
  var clicks = [];
  byId(c, "settings-btn").addEventListener("click", function () { clicks.push("settings"); });
  c.doc.querySelector('.set-nav-i[data-pane="account"]').addEventListener("click", function () { clicks.push("account"); });
  return c.moveBannerCheck().then(function () {
    var b = byId(c, "sync-banner");
    ok(b && !b.hidden && b.getAttribute("data-kind") === "move", "横幅");
    ok(b && b.textContent === MOVE_HOLD, "原文：" + (b && b.textContent));
    b.querySelector("[data-move-open]").click();
    ok(clicks.join(",") === "settings,account", "打开设置 → 账号：" + clicks);
    ok(b.hidden, "点过就收起");
    var d = mkMove(); signIn(d);
    d.LS.store.tt_moved = JSON.stringify({ bundleId: BID1, at: "2026-12-12T03:00:00.000Z" });
    return d.moveBannerCheck().then(function () {
      ok(d.api.move.calls.bundles === 0 && byId(d, "sync-banner") === null, "本机有 tt_moved：不查、不提示");
    });
  }).then(function () {
    var e = mkMove(); signIn(e);
    e.api.move.bundlesResult = bundlesOk([bundleRow({ restoredAt: "2026-12-12T02:00:00.000Z" }), bundleRow({ id: BID2, completedAt: null })]);
    return e.moveBannerCheck().then(function () {
      ok(byId(e, "sync-banner") === null, "都恢复过 / 没传完：没有横幅");
    });
  }).then(function () {
    var f = mkMove(); signIn(f);
    f.api.move.bundlesResult = bundlesOk([bundleRow()]);
    f.syncBanner("离线，恢复后自动同步", "offline");
    return f.moveBannerCheck().then(function () {
      ok(byId(f, "sync-banner").getAttribute("data-kind") === "offline", "不盖掉离线横幅");
    });
  }).then(function () {
    var g = mkMove();
    return g.moveBannerCheck().then(function () { ok(g.api.move.calls.bundles === 0, "没登录不查"); });
  }).then(function () {
    var h = mkMove(); signIn(h);
    h.api.move.bundlesResult = bundlesOk([bundleRow()]);
    h.moveAfterLogin();
    return settle().then(function () {
      ok(h.api.move.calls.bundles === 1 && byId(h, "sync-banner").textContent === MOVE_HOLD, "moveAfterLogin 没有搬家码时就查横幅");
    });
  });
});

T("搬家的调用点（U12）", function (ok) {
  ok(!/id="move-card"/.test(SRC.split("<script")[0]) && !/<div[^>]*\bid="move-card"/.test(SRC), "静态 HTML 里没有搬家卡片（旧网站账号页默认一点不变）");
  ok(/function meowlyUpdateUI\(\)\{meowlyAccountUI\(\);moveCardRender\(\);return meowlySessionsRender\(\);\}/.test(SRC), "meowly：打开设置时画");
  ok(/if\(!SOLO&&SYNC_KIND==="legacy"\)try\{moveCardRender\(\);\}catch\(e\)\{meowlyLog\("搬家卡片",e\);\}/.test(SRC), "legacy：启动时画一次（出错不拦着页面）");
  ok(/meowlyPut\("tt_syncacct",\{id:mine\.id\}\);\s*\n\s*moveAfterLogin\(\);\s*\n\s*meowlyStartClient\(/.test(SRC), "登录确认后：接着等搬家码 / 查横幅");
  ok(/#move-card\[hidden\]/.test(SRC), "CSS：hidden 真的藏起来");
});

T("旧网站只读后：还没上传的改动（tt_touch）出一条提醒；LEGACY_READONLY 为假或没有未上传改动时一点不画", function (ok) {
  var touch = JSON.stringify({ tt_events: Date.now(), tt_txns: Date.now(), tt_notacloudkey: Date.now() });
  var a = mkLegacy({ LEGACY_READONLY: false, lsInit: { tt_touch: touch } });
  a.moveCardRender();
  ok(byId(a, "touch-note") === null, "LEGACY_READONLY=false：不画（旧网站一点不变）");
  var b = mkLegacy({ LEGACY_READONLY: true });
  b.moveCardRender();
  ok(byId(b, "touch-note") === null, "只读但没有未上传的改动：不画");
  var c = mkLegacy({ LEGACY_READONLY: true, lsInit: { tt_touch: touch } });
  c.moveCardRender();
  var n = byId(c, "touch-note");
  ok(n && !n.hidden && n.textContent === "这台设备还有 2 项改动没上传，搬家后请在新网站重新录入：tt_events、tt_txns", "只读且有 2 项：按键名（模块没给标签时）：" + (n && n.textContent));
  var d = mkLegacy({ LEGACY_READONLY: true, lsInit: { tt_touch: touch } });
  d.window.MeowlySync = { keyLabel: function (k) { return { tt_events: "日历", tt_txns: "记账" }[k] || k; } };
  d.moveCardRender();
  ok(byId(d, "touch-note").textContent === "这台设备还有 2 项改动没上传，搬家后请在新网站重新录入：日历、记账", "用同步模块的中文标签");
  d.LS.setItem("tt_touch", "{}");
  d.legacyTouchNote();
  ok(byId(d, "touch-note").hidden === true, "没有了就收起");
  var f = mkLegacy({ LEGACY_READONLY: true });
  f.LS.setItem("tt_touch", JSON.stringify({ tt_events: Date.now() }));
  f.legacyReadonlyNote();
  ok(byId(f, "touch-note") && byId(f, "touch-note").textContent.indexOf("1 项") >= 0, "只读页上又改了东西：pushCloud 走到 legacyReadonlyNote 时提醒跟着出来");
  var e = mkMove({ lsInit: { tt_touch: touch }, LEGACY_READONLY: true });
  e.legacyTouchNote();
  ok(byId(e, "touch-note") === null, "新网站（meowly 驱动）不画");
});

T("旧网站的搬家卡片：切换日前只有 ?move=1 才出现，MOVE_OPEN=true 时一直在（控制者裁定）", function (ok) {
  var c = mkLegacy(null, false);
  c.moveCardRender();
  ok(byId(c, "move-card") === null && c.doc.querySelectorAll(".set-pane .set-item").length === 1, "默认：不建卡片，账号页一点不变");
  c.location.search = "?a=1&move=0";
  c.moveCardRender();
  ok(byId(c, "move-card") === null, "?move=0 也不出现");
  c.location.search = "?a=1&move=1";
  c.moveCardRender();
  ok(!!byId(c, "move-go"), "?move=1（演练）：出现");
  var d = mkLegacy({ LEGACY_READONLY: true }, false);
  d.moveCardRender();
  ok(byId(d, "move-card") === null && byId(d, "sync-banner") === null, "只读横幅也跟着卡片：卡片没开就不挂（它指向卡片）");
  d.MOVE_OPEN = true;
  d.moveCardRender();
  ok(!!byId(d, "move-go") && byId(d, "sync-banner") && !byId(d, "sync-banner").hidden, "MOVE_OPEN=true：卡片和只读横幅都在");
  var e = mkMove();
  e.location.search = "?move=1";
  e.moveCardRender();
  ok(byId(e, "move-card") === null, "新网站没登录：?move=1 也不建");
});

T("新网站的搬家卡片建在「登录的设备」前面", function (ok) {
  var c = mkMove(); signIn(c);
  return Promise.resolve(c.meowlySessionsRender()).then(function () {
    return c.moveCardRender();
  }).then(function () {
    var card = byId(c, "move-card"), sess = byId(c, "sess-card");
    ok(card && sess && card.nextElementSibling === sess, "顺序：登录 → 搬家 → 登录的设备");
  });
});

T("等旧网站传过来时：发码之后传来的包已经恢复过了（别的标签页）→ 不再等；10 秒查一次", function (ok) {
  var c = mkMove(); signIn(c);
  var t0 = Date.now() - 60000;
  c.LS.store.tt_movecode = JSON.stringify({ issuedAt: new Date(t0).toISOString(), t: t0 });
  c.api.move.bundlesResult = bundlesOk([bundleRow({ createdAt: new Date(t0 + 1000).toISOString(), restoredAt: new Date().toISOString() })]);
  ok(c.MOVE_POLL_MS === 10000, "查包间隔 10 秒（列表连着全部条目）：" + c.MOVE_POLL_MS);
  return c.movePollOnce().then(function () {
    ok(!("tt_movecode" in c.LS.store) && c.movePollT === null, "不再等，tt_movecode 删掉");
    ok(byId(c, "sync-banner") === null, "不挂横幅");
    c.moveStopPoll();
  });
});

T("横幅检查：没有要恢复的就记下（tt_movechk），12 小时内不再查；查不成不记；拿新码时清掉", function (ok) {
  var c = mkMove(); signIn(c);
  c.api.move.bundlesResult = bundlesOk([bundleRow({ restoredAt: "2026-12-12T02:00:00.000Z" })]);
  return c.moveBannerCheck().then(function () {
    var chk = JSON.parse(c.LS.store.tt_movechk || "null");
    ok(chk && Math.abs(chk.at - Date.now()) < 5000, "记下查过的时刻：" + c.LS.store.tt_movechk);
    return c.moveBannerCheck();
  }).then(function () {
    ok(c.api.move.calls.bundles === 1, "12 小时内不再查");
    c.LS.store.tt_movechk = JSON.stringify({ at: Date.now() - 13 * 3600000 });
    c.api.move.bundlesResult = bundlesOk([bundleRow()]);
    return c.moveBannerCheck();
  }).then(function () {
    ok(c.api.move.calls.bundles === 2 && byId(c, "sync-banner").textContent === MOVE_HOLD, "过了 12 小时再查：有了就挂横幅");
    var d = mkMove(); signIn(d);
    d.api.move.bundlesResult = { ok: false, kind: "offline", status: 0, message: "离线，恢复后自动同步" };
    return d.moveBannerCheck().then(function () {
      ok(!("tt_movechk" in d.LS.store), "查不成：不记，下次打开再查");
    });
  }).then(function () {
    var e = mkMove(); signIn(e);
    e.LS.store.tt_movechk = JSON.stringify({ at: Date.now() });
    return Promise.resolve(e.moveCardRender()).then(function () {
      byId(e, "move-new-code").click();
      return settle();
    }).then(function () {
      ok(!("tt_movechk" in e.LS.store), "拿了新码：清掉「没有要恢复的」那次记录");
      e.moveStopPoll();
    });
  });
});

// ======== PR C 复审 M1：tt_localforeign 记下书和录音的主人 ========
T("换账号记下主人（M1）：A→B 后 B 不镜像 A 的书；B 搬家恢复进来的旧书照常镜像；B→A 后 A 自己的书又镜像、B 的不镜像", function (ok) {
  var DAY = 86400000, T1 = Date.now() - 3 * DAY;
  var aOld = bookId(T1 - 30 * DAY, "aaaaa"), aMissed = bookId(T1 - 20 * DAY, "mmmmm"), aImport = "legacy-import-A",
    restored = bookId(Date.parse("2025-06-01T00:00:00Z"), "rrrrr"), bNew = bookId(T1 + DAY, "bbbbb");
  var ann = [{ id: "n1", c: "划线", ts: 1 }];
  var c = mkNotes();
  asUser(c, ACCT_A, "A");
  // A → B：换账号那一刻本机有 aOld、aImport 和一段录音（aMissed 当时没读出来）
  c.LS.setItem("tt_localforeign", JSON.stringify(c.meowlyForeignMerge({ books: [aOld, aImport], recs: ["r-a1"] }, ACCT_A, ACCT_B, T1)));
  asUser(c, ACCT_B, "B");
  [aOld, aImport, aMissed].forEach(function (id) { ok(c.localForeign("books", id) === true, "B：A 的书 " + id + " 是外来的"); });
  ok(c.localForeign("recs", "r-a1") === true, "B：A 的录音是外来的");
  ok(c.localForeign("books", bNew) === false, "B：换账号之后加的书是 B 自己的");
  c.noteMirror({ id: aOld, name: "A的书", ann: ann });
  ok(!/A的书/.test(c.LS.getItem("tt_notes") || ""), "B 不镜像 A 的书");
  // B 搬家：恢复进来一本旧网站上的书（id 里的时间早于换账号那一刻）和一段录音
  c.books = [aOld, aImport]; c.recKeys = ["r-a1"];
  c.api.move.bundlesResult = bundlesOk([bundleRow()]);
  c.move.onRestore = function () {
    c.books = c.books.concat([restored]); c.recKeys = c.recKeys.concat(["r-b-restored"]);
    return Promise.resolve(c.move.restoreResult);
  };
  return Promise.resolve(c.moveCardRender()).then(function () {
    c.doc.querySelector('[data-move-restore="' + BID1 + '"]').click();
    return settle();
  }).then(function () {
    ok(c.move.restores.length === 1 && c.rec.reloads === 1, "恢复完照常重新载入");
    ok(c.localForeign("books", restored) === false, "恢复进来的旧书是 B 自己的（不按 id 里的时间认成 A 的）");
    ok(c.localForeign("recs", "r-b-restored") === false, "恢复进来的录音也是 B 的");
    [aOld, aImport, aMissed].forEach(function (id) { ok(c.localForeign("books", id) === true, "恢复之后 A 的书 " + id + " 还是外来的"); });
    ok(c.localForeign("recs", "r-a1") === true, "恢复之后 A 的录音还是外来的");
    c.noteMirror({ id: restored, name: "B的旧书", ann: ann });
    ok(/B的旧书/.test(c.LS.getItem("tt_notes") || ""), "恢复进来的书的标注镜像进 B 的笔记本");
    // B → A：本机有 aOld、aImport、aMissed（这回读出来了，没点过名：按时间认是 A 的）、restored、bNew
    var T2 = Date.now();
    c.LS.setItem("tt_localforeign", JSON.stringify(c.meowlyForeignMerge({ books: [aOld, aImport, aMissed, restored, bNew], recs: ["r-a1", "r-b-restored"] }, ACCT_B, ACCT_A, T2)));
    asUser(c, ACCT_A, "A");
    [aOld, aImport, aMissed].forEach(function (id) { ok(c.localForeign("books", id) === false, "A 回来：自己的书 " + id + " 不再是外来的"); });
    ok(c.localForeign("recs", "r-a1") === false, "A 回来：自己的录音不是外来的");
    [restored, bNew].forEach(function (id) { ok(c.localForeign("books", id) === true, "A 回来：B 的书 " + id + " 是外来的"); });
    ok(c.localForeign("recs", "r-b-restored") === true, "A 回来：B 恢复进来的录音是外来的");
    ok(c.localForeign("books", bookId(T2 + 1000, "zzzzz")) === false, "再之后加的书是 A 的");
    c.LS.setItem("tt_notes", "[]");
    c.noteMirror({ id: aOld, name: "A的书", ann: ann });
    c.noteMirror({ id: bNew, name: "B的新书", ann: ann });
    var n = c.LS.getItem("tt_notes") || "";
    ok(/A的书/.test(n) && !/B的新书/.test(n), "A 的书又镜像进 A 的笔记本，B 的不镜像：" + n);
    c.books = [{ id: aOld, name: "A的书", ann: ann }, { id: restored, name: "B的旧书", ann: ann }];
    c.LS.setItem("tt_notes", "[]");
    return c.reconcileNotes();
  }).then(function () {
    var n = c.LS.getItem("tt_notes") || "";
    ok(/A的书/.test(n) && !/B的旧书/.test(n), "reconcileNotes 也一样：" + n);
    // 再换给 B（A→B→A→B）：A 的书仍按最早那一段认，不会因为后来的换账号被算到 B 头上
    var T3 = Date.now() + 1;
    c.LS.setItem("tt_localforeign", JSON.stringify(c.meowlyForeignMerge({ books: [aOld, restored, bNew], recs: [] }, ACCT_A, ACCT_B, T3)));
    asUser(c, ACCT_B, "B");
    ok(c.localForeign("books", aMissed) === true && c.localForeign("books", aOld) === true, "A→B→A→B：A 的书对 B 还是外来的");
    ok(c.localForeign("books", restored) === false && c.localForeign("books", bNew) === false, "A→B→A→B：B 自己的书又是自己的");
  });
});

T("换账号记下主人（M1）：上次换到一半（tt_syncacct 已经是新账号）再做一遍不改名单；旧形状照旧当外来的", function (ok) {
  var c = mkNotes();
  var T1 = Date.now() - 86400000, a1 = bookId(T1 - 1000, "aaaaa");
  var lf = c.meowlyForeignMerge({ books: [a1], recs: [] }, ACCT_A, ACCT_B, T1);
  c.LS.setItem("tt_localforeign", JSON.stringify(lf));
  var again = c.meowlyForeignMerge({ books: [a1, "bx"], recs: [] }, ACCT_B, ACCT_B, Date.now());
  ok(JSON.stringify(again) === JSON.stringify(lf), "prev 就是新账号：原样返回：" + JSON.stringify(again));
  var u = mkNotes({ lsInit: { tt_localforeign: JSON.stringify({ before: T1, books: ["legacy-1"], recs: ["r-1"] }) } });
  asUser(u, ACCT_A, "A");
  ok(u.localForeign("books", "legacy-1") === true && u.localForeign("recs", "r-1") === true && u.localForeign("books", a1) === true,
    "旧形状（没记主人）：谁登录都算外来的（和原来一样）");
  var m = u.meowlyForeignMerge({ books: ["legacy-1", "a-new"], recs: [] }, ACCT_A, ACCT_B, Date.now());
  u.LS.setItem("tt_localforeign", JSON.stringify(m));
  asUser(u, ACCT_B, "B");
  ok(u.localForeign("books", "legacy-1") === true && u.localForeign("books", "a-new") === true, "旧形状并进新形状：旧名单还在，新的算 A 的");
  asUser(u, ACCT_A, "A");
  ok(u.localForeign("books", "legacy-1") === true && u.localForeign("books", "a-new") === false, "A 回来：A 的不外来，旧名单（不知道是谁的）照旧外来");
  var g = mkNotes({ lsInit: { tt_localforeign: '{"v":2,"eras":"x","who":{"__proto__":{"books":["p1"]},"x":null}}' } });
  asUser(g, ACCT_A, "A");
  ok(g.localForeign("books", "p1") === true && g.localForeign("books", "zz") === false, "坏数据不炸：" + g.localForeign("books", "p1"));
});

T("搬家恢复记下主人（M1）：中途出错也记下已经恢复进来的；恢复前数不清本机有什么就不记（不把别的账号的书认成自己的）", function (ok) {
  var T1 = Date.now() - 86400000, old = bookId(T1 - 86400000 * 400, "ooooo"), a1 = bookId(T1 - 1000, "aaaaa");
  var c = mkNotes();
  c.LS.setItem("tt_localforeign", JSON.stringify(c.meowlyForeignMerge({ books: [a1], recs: [] }, ACCT_A, ACCT_B, T1)));
  asUser(c, ACCT_B, "B");
  c.books = [a1];
  c.api.move.bundlesResult = bundlesOk([bundleRow()]);
  c.move.onRestore = function () { c.books = c.books.concat([old]); return Promise.reject(new Error("离线，恢复后自动同步")); };
  return Promise.resolve(c.moveCardRender()).then(function () {
    c.doc.querySelector("[data-move-restore]").click();
    return settle();
  }).then(function () {
    ok(byId(c, "move-msg").textContent === "恢复没成功：离线，恢复后自动同步", "出错照常说原因：" + byId(c, "move-msg").textContent);
    ok(c.localForeign("books", old) === false && c.localForeign("books", a1) === true, "出错之前恢复进来的那本记成 B 的；A 的不动");
    var d = mkNotes();
    d.LS.setItem("tt_localforeign", JSON.stringify(d.meowlyForeignMerge({ books: [], recs: [] }, ACCT_A, ACCT_B, T1)));
    asUser(d, ACCT_B, "B");
    var before = d.LS.getItem("tt_localforeign");
    var bAllOk = d.bAll, nAll = 0;
    d.bAll = function () { return ++nAll === 1 ? Promise.reject(new Error("blocked")) : bAllOk(); };   // 恢复前那一遍读不出来，恢复后读得出
    d.books = [a1];
    d.api.move.bundlesResult = bundlesOk([bundleRow()]);
    d.move.onRestore = function () { d.books = d.books.concat([old]); return Promise.resolve(d.move.restoreResult); };
    return Promise.resolve(d.moveCardRender()).then(function () {
      d.doc.querySelector("[data-move-restore]").click();
      return settle();
    }).then(function () {
      ok(d.rec.reloads === 1, "恢复照常做完、重新载入");
      ok(d.LS.getItem("tt_localforeign") === before, "恢复前书库读不出来：数不清恢复了哪些，不记（恢复后那一遍读得出也不记）");
      ok(nAll === 1, "恢复前没数清：恢复后不用再数，实际读了 " + nAll + " 遍");
      ok(d.localForeign("books", a1) === true, "A 的书没被认成 B 的");
    });
  }).then(function () {
    var e = mkNotes();
    asUser(e, ACCT_A, "A");
    e.books = [];
    e.api.move.bundlesResult = bundlesOk([bundleRow()]);
    e.move.onRestore = function () { e.books = [old]; return Promise.resolve(e.move.restoreResult); };
    return Promise.resolve(e.moveCardRender()).then(function () {
      e.doc.querySelector("[data-move-restore]").click();
      return settle();
    }).then(function () {
      ok(e.localForeign("books", old) === false, "没换过账号的设备：恢复进来的书是自己的");
      var m = e.meowlyForeignMerge({ books: [old, "x2"], recs: [] }, ACCT_A, ACCT_B, Date.now());
      e.LS.setItem("tt_localforeign", JSON.stringify(m));
      asUser(e, ACCT_B, "B");
      ok(e.localForeign("books", old) === true && e.localForeign("books", "x2") === true, "之后换给 B：A 恢复进来的、A 的都是外来的");
    });
  });
});

// ======== PR C 复审 M5：后台标签页不查搬家包 ========
T("等旧网站传过来时：标签页在后台（document.hidden）不查包，回到前台马上接着查（M5）", function (ok) {
  var c = mkMove(); signIn(c);
  var t0 = Date.now() - 60000;
  c.LS.store.tt_movecode = JSON.stringify({ issuedAt: new Date(t0).toISOString(), t: t0 });
  c.api.move.bundlesResult = bundlesOk([bundleRow({ createdAt: new Date(t0 + 1000).toISOString(), completedAt: null, entries: [{}] })]);
  c.tabHidden = true;
  return c.movePollStart().then(function () {
    ok(c.api.move.calls.bundles === 0 && c.movePollT === null, "在后台：不查、不排下一次");
    c.visible(true);
    return settle();
  }).then(function () {
    ok(c.api.move.calls.bundles === 1 && c.movePollT !== null, "回到前台：马上查一次，再排下一次：" + c.api.move.calls.bundles);
    c.visible(true);
    return settle();
  }).then(function () {
    ok(c.api.move.calls.bundles === 1, "本来就在查：再来一个 visibilitychange 不多查");
    c.tabHidden = true;
    return c.movePollOnce();                         // 下一次轮到时又在后台了
  }).then(function () {
    ok(c.api.move.calls.bundles === 1 && c.movePollT === null, "又到后台：停下");
    c.visible(true);
    return settle();
  }).then(function () {
    ok(c.api.move.calls.bundles === 2, "再回来：接着查");
    c.tabHidden = true;
    return c.movePollOnce();
  }).then(function () {
    c.tabHidden = false;
    return c.movePollStart();                        // 停着的时候重新开始等（比如拿了新码）
  }).then(function () {
    ok(c.api.move.calls.bundles === 3, "重新开始：查一次");
    c.visible(true);
    return settle();
  }).then(function () {
    ok(c.api.move.calls.bundles === 3, "重新开始之后，之前那次「停下」不再作数：回到前台不多查");
    c.tabHidden = true;
    return c.movePollOnce();
  }).then(function () {
    c.moveForget();                                  // 停着的时候收到了 / 换了码
    c.visible(true);
    return settle();
  }).then(function () {
    ok(c.api.move.calls.bundles === 3 && c.movePollT === null, "不用再等了：回到前台也不查");
    c.moveStopPoll();
  });
});

// ---- 回滚：旧网站从新网站导出的旧格式文件恢复 ----
var RB_CLOUD_KEYS = JSON.parse(SRC.match(/var CLOUD_KEYS=(\[[^\]]*\])/)[1]);
var RB_LEDGER = { tt_txns: 1, tt_taxrec: 1, tt_taxrates: 1, tt_mnrules: 1 };
// 桩：记录每次调用的先后；evTombMerge/gdelMerge 只改内存（和真函数一样），写盘要靠恢复函数自己
function mkRb(over) {
  var log = [], store = {};
  var ctx = mk(Object.assign({
    CLOUD_KEYS: RB_CLOUD_KEYS, LEDGER_KEYS: RB_LEDGER, LEGACY_READONLY: false, SB: {}, sbUser: { id: "u" },
    evTomb: { old1: 100 }, gTomb: { g1: "2026-01-01" },
    LS: { setItem: function (k, v) { log.push(["set", k]); store[k] = v; }, getItem: function (k) { return store[k] === undefined ? null : store[k]; } },
    markLocal: function (k) { log.push(["mark", k]); },
    lsWarn: function (k) { log.push(["lsWarn", k]); },
    reloadAllFromStorage: function () { log.push(["reload"]); },
    pushCloud: function () { log.push(["push"]); },
    ledPush: function () { log.push(["ledPush"]); return Promise.resolve(0); }
  }, over || {}));
  ctx.evTombMerge = function (o) { Object.keys(o).forEach(function (k) { if (!ctx.evTomb[k] || ctx.evTomb[k] < o[k]) ctx.evTomb[k] = o[k]; }); };
  ctx.gdelMerge = function (o) { Object.keys(o).forEach(function (k) { if (!ctx.gTomb[k]) ctx.gTomb[k] = o[k]; }); };
  ctx.log = log; ctx.store = store;
  return ctx;
}
function rbCalls(c, name) { return c.log.filter(function (x) { return x[0] === name; }).length; }

T("恢复写入所有云同步键（含账本键），忽略未知键", function (ok) {
  var c = mkRb();
  var r = c.legacyRestoreFromExport({ tt_events: [{ id: "e1" }], tt_txns: [{ id: "t1" }], tt_x: 1 });
  ok(JSON.stringify(r.written) === JSON.stringify(["tt_events", "tt_txns"]), "written " + JSON.stringify(r.written));
  ok(JSON.stringify(r.ignored) === JSON.stringify(["tt_x"]), "ignored " + JSON.stringify(r.ignored));
  ok(c.store.tt_events === '[{"id":"e1"}]' && c.store.tt_txns === '[{"id":"t1"}]', "原样写入");
  ok(c.store.tt_x === undefined, "未知键没写");
  ok(c.log.filter(function (x) { return x[0] === "mark"; }).map(function (x) { return x[1]; }).join() === "tt_events,tt_txns", "每个写入的键都 markLocal");
  ok(rbCalls(c, "reload") === 1, "reloadAllFromStorage 一次");
  var ci = mkRb({ LED: { id: "L" } });                    // 账本开着也一样写（不管 LED 开没开）
  ok(ci.legacyRestoreFromExport({ tt_txns: [] }).written.join() === "tt_txns", "LED 开着：账本键照写");
  ok(c.legacyRestoreFromExport({}).written.length === 0, "空对象：什么都没写");
});

T("每个云同步键都有形状规则；形状不对的值不写、记进 ignored", function (ok) {
  var c = mkRb();
  var all = {};
  RB_CLOUD_KEYS.forEach(function (k) { all[k] = "垃圾"; });  // 字符串：只有字符串型的键能收
  var r = c.legacyRestoreFromExport(all);
  ok(r.written.every(function (k) { return ["tt_aimodel", "tt_aiprovider", "tt_ollamaurl", "tt_ollamamodel", "tt_donedef"].indexOf(k) >= 0; }), "只有字符串型/不限型的键收字符串：" + r.written.join());
  ok(r.written.length + r.ignored.length === RB_CLOUD_KEYS.length, "每个键要么写要么忽略（都有规则）");
  var c2 = mkRb();
  var r2 = c2.legacyRestoreFromExport({ tt_events: { a: 1 }, tt_settings: [1], tt_shareon: "yes", tt_gcalarch: 1, tt_cats: null, tt_todos: [] });
  ok(r2.written.join() === "tt_todos", "只有形状对的写：" + r2.written.join());
  ok(r2.ignored.join() === "tt_events,tt_settings,tt_shareon,tt_gcalarch,tt_cats", "其余记进 ignored：" + r2.ignored.join());
  ok(c2.store.tt_events === undefined && c2.store.tt_cats === undefined, "垃圾没进 localStorage");
  var r3 = mkRb().legacyRestoreFromExport({ tt_events: [], tt_settings: {}, tt_shareon: true, tt_aimodel: "m", tt_pstats: {} });
  ok(r3.ignored.length === 0 && r3.written.length === 5, "各形状的好值都收");
});

T("墓碑与本机取并集", function (ok) {
  var c = mkRb();
  var r = c.legacyRestoreFromExport({ tt_evdel: { old1: 50, new1: 200 }, tt_gdel: { g1: "2030-01-01", g2: "2026-02-02" } });
  ok(r.written.join() === "tt_evdel,tt_gdel", "写了两张墓碑：" + r.written.join());
  ok(JSON.stringify(JSON.parse(c.store.tt_evdel)) === JSON.stringify({ old1: 100, new1: 200 }), "evdel 并集（删得晚的为准）：" + c.store.tt_evdel);
  ok(JSON.stringify(JSON.parse(c.store.tt_gdel)) === JSON.stringify({ g1: "2026-01-01", g2: "2026-02-02" }), "gdel 并集（已有的日期保留）：" + c.store.tt_gdel);
  ok(c.log.indexOf(c.log.filter(function (x) { return x[0] === "set" && x[1] === "tt_evdel"; })[0]) < c.log.map(function (x) { return x[0]; }).indexOf("reload"), "先写墓碑再 reload");
  var c2 = mkRb();                                          // 墓碑里的坏值不进盘
  c2.legacyRestoreFromExport({ tt_evdel: { a: "x", b: { z: 1 }, c: 5 }, tt_gdel: { g: { z: 1 }, h: "2026-03-03" } });
  ok(JSON.stringify(JSON.parse(c2.store.tt_evdel)) === JSON.stringify({ old1: 100, c: 5 }), "evdel 只收数字：" + c2.store.tt_evdel);
  ok(JSON.stringify(JSON.parse(c2.store.tt_gdel)) === JSON.stringify({ g1: "2026-01-01", h: "2026-03-03" }), "gdel 只收字符串：" + c2.store.tt_gdel);
});

T("写完后 pushCloud；有账本时再 ledPush", function (ok) {
  var c = mkRb();
  var r = c.legacyRestoreFromExport({ tt_events: [] });
  var seq = c.log.map(function (x) { return x[0]; }).join();
  ok(seq === "set,mark,reload,push", "顺序：写、标记、重载、推：" + seq);
  ok(r.pushing === true, "登录着：pushing 为真");
  var cl = mkRb({ LED: { id: "L" } });
  cl.legacyRestoreFromExport({ tt_events: [] });
  ok(cl.log.map(function (x) { return x[0]; }).join() === "set,mark,reload,push,ledPush", "有账本：最后 ledPush");
  var cn = mkRb({ sbUser: null });                          // 没登录：函数照做，但不假装在上传
  ok(cn.legacyRestoreFromExport({ tt_events: [] }).pushing === false, "没登录：pushing 为假");
  var cz = mkRb();                                           // 一个有效键都没有：不重载、不推
  cz.legacyRestoreFromExport({ tt_x: 1 });
  ok(cz.log.length === 0, "没有可写的键：什么都不动：" + JSON.stringify(cz.log));
});

T("只读时不推", function (ok) {
  var c = mkRb({ LEGACY_READONLY: true, LED: { id: "L" } });
  var r = c.legacyRestoreFromExport({ tt_events: [] });
  ok(rbCalls(c, "push") === 0 && rbCalls(c, "ledPush") === 0, "pushCloud / ledPush 都没调用");
  ok(rbCalls(c, "reload") === 1 && r.written.join() === "tt_events", "本机照常恢复");
  ok(r.pushing === false, "pushing 为假");
});

T("不是对象时报错且什么都不写", function (ok) {
  [null, undefined, 5, "x", true, [], [{ tt_events: [] }]].forEach(function (bad) {
    var c = mkRb(), threw = "";
    try { c.legacyRestoreFromExport(bad); } catch (e) { threw = String(e.message); }
    ok(/文件|对象|JSON/.test(threw), "抛中文错：" + JSON.stringify(bad) + " → " + threw);
    ok(c.log.length === 0, "什么都没写：" + JSON.stringify(bad));
  });
});

T("存储写满：先写大的；一个键存不下就停，不推云端、报 lsWarn、结果标未完成", function (ok) {
  var c = mkRb({ LED: { id: "L" } });
  var orig = c.LS.setItem, order = [];
  c.LS.setItem = function (k, v) { order.push(k); if (k === "tt_todos") throw new Error("quota"); orig(k, v); };
  var big = []; for (var i = 0; i < 50; i++) big.push({ id: "e" + i, title: "x" });
  var r = c.legacyRestoreFromExport({ tt_goals: [], tt_todos: [{ id: "t", title: "yy" }], tt_events: big, tt_x: 1 });
  ok(order[0] === "tt_events" && order[1] === "tt_todos", "大的先写：" + order.join());
  ok(r.failed.join() === "tt_todos,tt_goals", "存不下的和因此没写的都记 failed：" + r.failed.join());
  ok(r.written.join() === "tt_events" && r.ignored.join() === "tt_x", "written/ignored 不混进存储失败：" + r.written + " | " + r.ignored);
  ok(rbCalls(c, "push") === 0 && rbCalls(c, "ledPush") === 0 && r.pushing === false, "不推 Supabase、不推账本");
  ok(c.log.some(function (x) { return x[0] === "lsWarn" && x[1] === "tt_todos"; }), "lsWarn 报了存不下的键");
  ok(rbCalls(c, "reload") === 1, "内存跟盘上对齐一次");
  ok(c.store.tt_goals === undefined, "停下之后的键不再写");
  var c2 = mkRb();
  var r2 = c2.legacyRestoreFromExport({ tt_goals: [] });
  ok(r2.failed.length === 0, "没出错时 failed 为空");
});

T("tt_aiprovider 为 meowly 时旧网站不坏：恢复时落成 gemini，设置下拉框不出垃圾", function (ok) {
  [["meowly", "gemini"], ["", "gemini"], ["zzz", "gemini"], ["gemini", "gemini"], ["ollama", "ollama"]].forEach(function (p) {
    var c = mkRb();
    var r = c.legacyRestoreFromExport({ tt_aiprovider: p[0], tt_aimodel: "gemini-x" });
    ok(r.written.join() === "tt_aiprovider,tt_aimodel" && c.store.tt_aiprovider === JSON.stringify(p[1]), "[" + p[0] + "] 存成 " + p[1] + "：" + c.store.tt_aiprovider);
  });
  // 设置页：打开时 select.value = aiProvider，保存时 aiProvider = select.value；落盘的值必须是下拉框里真有的选项
  var opts = (SRC.match(/<select id="set-provider">([\s\S]*?)<\/select>/) || [])[1] || "";
  ok(/value="gemini"/.test(opts) && /value="ollama"/.test(opts) && !/value="meowly"/.test(opts), "旧网站下拉框只有 gemini / ollama");
  ok(/setProviderSel\.value=\(isMeowlyDriver\(\)\?aiProv\(\):aiProvider\)/.test(SRC), "旧网站打开设置时直接用存着的 aiProvider（所以存的值必须是下拉框里有的）");
  var m = SRC.match(/function aiProv\(\)\{[\s\S]*?\}\s*\/\/[^\n]*\n/);
  ok(!!m, "找得到 aiProv");
  var v = { aiProvider: "meowly", SYNC_KIND: "legacy", isMeowlyDriver: function () { return v.SYNC_KIND === "meowly"; } };
  vm.createContext(v); vm.runInContext(m[0] + "\nthis.out=aiProv();", v);
  ok(v.out === "gemini", "即使盘上还有 meowly：legacy 的 aiProv 当 gemini：" + v.out);
});

T("meowly 云同步页有导出链接，legacy 页有恢复按钮", function (ok) {
  var c = mk();
  var h = c.rbCardHtml("meowly");
  ok(h.indexOf('<a href="/api/export/legacy-state" download="meowly-legacy-state.json">导出旧格式（回滚用）</a>') >= 0, "meowly 链接原文");
  ok(h.indexOf("rb-go") < 0 && h.indexOf("<input") < 0, "meowly 没有恢复按钮");
  var l = c.rbCardHtml("legacy");
  ok(l.indexOf("从新网站恢复（回滚用）") >= 0 && l.indexOf('type="file"') >= 0 && l.indexOf("/api/export") < 0, "legacy 只有恢复按钮和文件选择");
  ok(/function meowlyAccountUI\(\)\{[\s\S]*?try\{rbCardRender\(\);\}catch\(e\)\{meowlyLog\("回滚卡片",e\);\}\}\s*\n\s*function meowlyUpdateUI/.test(SRC), "meowly 账号页刷新时画这张卡");
  ok(/SYNC_KIND==="legacy"\)try\{rbCardRender\(\)/.test(SRC), "legacy 启动时调用 rbCardRender（里面按闸门决定画不画）");
  ok(!/id="rb-card"/.test(SRC.split("<script")[0]), "静态 HTML 里没有回滚卡片");
});

T("回滚卡片的闸门：legacy 只有 ?rollback=1 或 ROLLBACK_OPEN 才出现；meowly 一直有导出链接", function (ok) {
  var c = mkLegacy(null, false);
  c.rbCardRender();
  ok(byId(c, "rb-card") === null && c.doc.querySelectorAll(".set-pane .set-item").length === 1, "默认：不建卡片，账号页一点不变");
  c.location.search = "?a=1&rollback=0";
  c.rbCardRender();
  ok(byId(c, "rb-card") === null, "?rollback=0 不算");
  c.location.search = "?rollback=1";
  c.rbCardRender();
  ok(byId(c, "rb-card") && byId(c, "rb-go") && byId(c, "rb-file"), "?rollback=1：出现恢复按钮");
  var d = mkLegacy(null, false);
  d.ROLLBACK_OPEN = true; d.rbCardRender();
  ok(byId(d, "rb-go"), "ROLLBACK_OPEN=true：不带参数也出现");
  var m = mkMove({ SYNC_KIND: "meowly" });
  m.rbCardRender();
  ok(byId(m, "rb-card") && byId(m, "rb-card").querySelector('a[href="/api/export/legacy-state"]') && !byId(m, "rb-go"), "meowly：只有导出链接，不看闸门");
});

T("恢复界面：未登录/只读/超大/坏 JSON 都不写；确认后才写；结果如实", function (ok) {
  var alerts = [], confirms = [], c;
  function ui(over, text, size) {
    alerts = []; confirms = [];
    c = mkRb(Object.assign({
      ttAlert: function (m) { alerts.push(m); return Promise.resolve(); },
      ttConfirm: function (m, o) { confirms.push([m, o]); return Promise.resolve(true); }
    }, over || {}));
    var f = { size: size === undefined ? (text || "").length : size, text: function () { return Promise.resolve(text); } };
    return c.rbFileGo(f);
  }
  var good = JSON.stringify({ tt_events: [{ id: "e" }], tt_x: 1 });
  return ui({}, good).then(function () {
    ok(confirms.length === 1 && confirms[0][0] === "用新网站导出的数据覆盖这台设备和云端？只在回滚时用。" && confirms[0][1].danger === true, "确认框原文 + danger");
    ok(c.store.tt_events && alerts.length === 1 && alerts[0].indexOf("已恢复 1 项，已开始上传") >= 0, "结果：" + alerts[0]);
    ok(alerts[0].indexOf("tt_x") >= 0, "忽略的键也告诉她：" + alerts[0]);
    return ui({ sbUser: null }, good);
  }).then(function () {
    ok(Object.keys(c.store).length === 0 && confirms.length === 0 && /登录/.test(alerts[0]) && alerts[0].indexOf("已开始上传") < 0, "没登录：不写、不假装上传：" + alerts[0]);
    return ui({ LEGACY_READONLY: true }, good);
  }).then(function () {
    ok(Object.keys(c.store).length === 0 && /只读/.test(alerts[0]), "只读：不写：" + alerts[0]);
    return ui({}, good, 31 * 1024 * 1024);
  }).then(function () {
    ok(Object.keys(c.store).length === 0 && /太大/.test(alerts[0]) && c.log.length === 0, "超大：不写：" + alerts[0]);
    return ui({}, "{不是json");
  }).then(function () {
    ok(Object.keys(c.store).length === 0 && /JSON|读不出/.test(alerts[0]), "坏 JSON：不写：" + alerts[0]);
    return ui({}, "[1,2]");
  }).then(function () {
    ok(Object.keys(c.store).length === 0 && /不是|对象|格式/.test(alerts[0]), "数组：不写：" + alerts[0]);
    return ui({}, JSON.stringify({ tt_x: 1, tt_events: "坏" }));
  }).then(function () {
    ok(Object.keys(c.store).length === 0 && confirms.length === 0 && /没有可恢复/.test(alerts[0]), "一个有效键都没有：不问不写：" + alerts[0]);
    var failing = { LS: { setItem: function () { throw new Error("quota"); }, getItem: function () { return null; } } };
    return ui(failing, good).then(function () {
      ok(rbCalls(c, "push") === 0 && /没有完成/.test(alerts[0]) && /重新/.test(alerts[0]) && alerts[0].indexOf("已开始上传") < 0 && alerts[0].indexOf("tt_events") >= 0, "写满：说没完成、没上传、要腾空间重来：" + alerts[0]);
      return ui({ ttConfirm: function () { return Promise.resolve(false); } }, good);
    });
  }).then(function () {
    ok(Object.keys(c.store).length === 0 && c.log.length === 0, "不确认：不写");
  });
});

// 记账页两处「先配 Edge Function」的提示：meowly 驱动下不能再叫人去配 supabase/AKAHU.md，legacy 一字不变。
// 从 index.html 里切出 mnRender 空账本那句 和 mnInit 的「还没同步过」那句，放进 vm 里按驱动各跑一遍。
T("记账页同步提示（按驱动）", function (ok) {
  var s0 = ln('body.innerHTML=\'<div class="mn-empty">还没有任何流水');
  var s1 = ln("</div>';", s0);
  var emptyCode = src.slice(s0, s1 + 1).join(NL);
  var st = src[ln('mnStatus(SYNC_KIND==="meowly"?"还没同步过')].trim();
  function run(kind) {
    var c = { SYNC_KIND: kind, body: { innerHTML: "" }, mnCfg: { lastSync: 0 }, out: [], mnStatus: function (t) { c.out.push(t); } };
    vm.createContext(c);
    vm.runInContext(emptyCode + NL + st, c);
    return { empty: c.body.innerHTML, status: c.out[0] };
  }
  var m = run("meowly"), l = run("legacy");
  var bad = /supabase|Edge Function|AKAHU\.md/i;
  ok(!bad.test(m.empty) && !bad.test(m.status), "meowly：不再提 supabase / Edge Function / AKAHU.md");
  ok(m.empty.indexOf("点「🔄 同步」从银行拉流水（银行账户由账号主人在服务器上连好）。<br>") >= 0, "meowly 空账本新句子：" + m.empty);
  ok(m.status === "还没同步过 —— 点 🔄 同步从银行拉流水", "meowly 状态行新句子：" + m.status);
  ok(l.empty.indexOf("点「🔄 同步」从 Westpac 拉（要先照 supabase/AKAHU.md 配好）。<br>") >= 0, "legacy 空账本旧句子不变");
  ok(l.status === "还没同步过 —— 点 🔄 同步（要先照 <code>supabase/AKAHU.md</code> 配好 Edge Function）", "legacy 状态行旧句子不变");
  // 英文表：新两句整句有译文，旧句译文保留
  ok(SRC.indexOf('"点「🔄 同步」从银行拉流水（银行账户由账号主人在服务器上连好）。":"Tap “🔄 Sync” to pull transactions from the bank (the account owner connects the bank on the server).",') >= 0, "en 表：空账本新句");
  ok(SRC.indexOf('"还没同步过 —— 点 🔄 同步从银行拉流水":"Never synced — tap 🔄 Sync to pull transactions from the bank",') >= 0, "en 表：状态行新句");
  ok(SRC.indexOf('"点「🔄 同步」从 Westpac 拉（要先照 supabase/AKAHU.md 配好）。":') >= 0, "en 表：旧句译文保留");
});

Promise.all(pending).then(function () {
  console.log("syncdrv：通过 " + pass + "  失败 " + fail);
  process.exit(fail ? 1 : 0);
});
