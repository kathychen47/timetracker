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

// 每组用例一套干净的运行环境
function mk(over) {
  var ctx = {
    console: console, Date: Date, JSON: JSON, Object: Object, Array: Array, String: String,
    Promise: Promise, URLSearchParams: URLSearchParams,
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
  vm.runInContext(BLOCK, ctx);
  return ctx;
}

var pass = 0, fail = 0;
var pending = [];
// 每个用例自己的 ok：异步断言也记在自己名下
function T(name, fn) {
  function ok(c, m) { if (c) pass++; else { fail++; console.log("  x [" + name + "] " + m); } }
  var r = fn(ok);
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

T("meowly 分支返回安全值", function (ok) {
  var c = mk({ SYNC_KIND: "meowly", SB: {}, sbUser: { id: "u" } });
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
T("LEGACY_READONLY 默认 false", function (ok) { ok(/LEGACY_READONLY=false;/.test(SRC), "default"); });
T("块外不再直接碰 Supabase 的几处调用点", function (ok) {
  var outside = src.slice(0, a).concat(src.slice(b + 1)).join(NL);
  ok(!/SB\.storage\.from\(/.test(outside), "还有 SB.storage.from");
  ok(!/functions\/v1\/(gcal-token|akahu-sync)/.test(outside), "还有直连 Edge Function");
});

Promise.all(pending).then(function () {
  console.log("syncdrv：通过 " + pass + "  失败 " + fail);
  process.exit(fail ? 1 : 0);
});
