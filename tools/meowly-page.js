// test-meowly-boot.js、test-meowly-switch.js 共用：把 index.html 整页放进 jsdom 跑（网址默认 staging = meowly 驱动），
// localStorage、fetch、service worker、Supabase、window.MeowlySync 都打桩；不加载任何外部脚本。
// 不是 test-*，run-legacy-tests 不会单独跑它。
var fs = require("fs"), path = require("path"), vm = require("vm");
var JSDOM, VirtualConsole;
try { ({ JSDOM, VirtualConsole } = require("jsdom")); }
catch (e) { console.error("需要 jsdom：pnpm install"); process.exit(2); }

var html = fs.readFileSync(path.join(__dirname, "..", "index.html"), "utf8");
var BUNDLE = path.join(__dirname, "..", "js", "meowly-sync.js");
var STAGING = "https://meowly-staging.goalong.nz/";
var LEGACY = "https://kathychen47.github.io/timetracker/";
// CI 里（GitHub Actions 设 CI=true）：缺构建产物或依赖算失败，不悄悄跳过（CI=0 / false 不算）
var IN_CI = !!process.env.CI && !/^(0|false)$/i.test(process.env.CI);
var ME = { id: "11111111-1111-4111-8111-111111111111", email: "a@example.test", name: "A" };
var ME2 = { id: "22222222-2222-4222-8222-222222222222", email: "b@example.test", name: "B" };
var OFFLINE = { ok: false, kind: "offline", status: 0, message: "离线，恢复后自动同步" };
var AUTH = { ok: false, kind: "auth", status: 401, code: "unauthenticated", message: "请先登录" };
function ok200(me) { return { ok: true, status: 200, data: me }; }
var DEMO_TODOS = ["完成项目方案初稿", "回复客户邮件", "整理本周会议纪要"];
var CLOUD_KEYS = JSON.parse(html.match(/var CLOUD_KEYS=(\[[^\]]*\])/)[1]);
function ymd(d) { var p = function (n) { return (n < 10 ? "0" : "") + n; }; return d.getFullYear() + "-" + p(d.getMonth() + 1) + "-" + p(d.getDate()); }
// 上一个账号（A）留在这个浏览器里的东西：云同步键、A 自己的 Google 授权、跑着的番茄钟记录、旧书架、别人分享给 A 的，
// 再加两项本机设置（AI key、界面语言）—— 换账号时前面这些要清掉，后两项留着
function aData() {
  return {
    tt_syncacct: { id: ME.id }, tt_syncme: ME,
    tt_settings: { theme: "dark" },
    tt_cats: [{ key: "secretA", name: "A私密分类", color: "#f00", subs: [] }],
    tt_aimodel: "a-private-model", tt_ollamaurl: "http://a-lan.example.test:11434",
    tt_folders: [{ id: "fA", name: "A的文件夹", parent: "" }],
    tt_events: [{ id: "e1", date: ymd(new Date()), start: "09:00", end: "10:00", title: "A的事件", cat: "secretA", done: true }],
    tt_sharedin: [{ owner_id: "x", owner_email: "x@example.test", data: { recipes: [{ name: "A的分享菜" }] } }],
    tt_syncspaces: [{ id: "s", kind: "private", role: "owner", name: "A 的空间" }],
    tt_gtok: { t: "tokA", exp: Date.now() + 3600000 }, tt_gcal: "1", tt_gpend: { gA: 1 }, tt_grt_old: true, tt_grtdiag: { ok: true },
    tt_pomolost: [{ sec: 1500, end: Date.now() - 3600000, task: "A的番茄", cat: "", tocal: true, logged: false }],
    tt_rdfolders: [{ id: "r1", name: "A旧书架" }],
    tt_ghtoken: "ghtokA-secret", tt_apikey: "device-ai-key", tt_lang: "zh"
  };
}
var A_MARKS = ["A私密分类", "a-private-model", "a-lan.example.test", "A的文件夹", "A的事件", "A的分享菜", "tokA", "A的番茄", "A旧书架", "ghtokA"];
var A_LOCAL = ["tt_sharedin", "tt_syncspaces", "tt_gtok", "tt_gcal", "tt_gpend", "tt_grt_old", "tt_grtdiag", "tt_pomolost", "tt_rdfolders", "tt_ghtoken"];
function waitFor(pred, ms) {
  var t0 = Date.now();
  return new Promise(function (r) { (function poll() { if (pred() || Date.now() - t0 > ms) r(); else setTimeout(poll, 20); })(); });
}

function wait(ms) { return new Promise(function (r) { setTimeout(r, ms); }); }

// o.failSet(k, v) 返回 true = 这次写入抛 QuotaExceededError；ops 记下每次写、删（换账号的先后顺序要验）
function lsFor(w, store, o, ops) {
  Object.defineProperty(w, "localStorage", {
    value: {
      get length() { return Object.keys(store).length; },
      key: function (i) { return Object.keys(store)[i]; },
      getItem: function (k) { return Object.prototype.hasOwnProperty.call(store, k) ? store[k] : null; },
      setItem: function (k, v) {
        if (o && o.failSet && o.failSet(k, String(v))) { var e = new Error("The quota has been exceeded."); e.name = "QuotaExceededError"; throw e; }
        ops.push(["set", k]); store[k] = String(v);
      },
      removeItem: function (k) { ops.push(["del", k]); delete store[k]; },
      clear: function () { Object.keys(store).forEach(function (k) { delete store[k]; }); }
    }, configurable: true
  });
}
function getJ(store, k) { return Object.prototype.hasOwnProperty.call(store, k) ? JSON.parse(store[k]) : null; }

// window.MeowlySync 的桩：api.me() 按用例回；客户端记下 start / notifySaved
// o.beforeMe(store)：/api/me 回来之前先跑（模拟别的标签页在这页启动期间换了账号）
// Task 12 的接口：o.gtok（googleToken 的回应）、o.akahu（akahuTransactions 的回应）、o.members（spaces.members 的回应）、
// o.history（spaces.history 的回应）；调用都记在 rec 里
function fakeMeowlySync(meResult, o, store, ops) {
  var rec = { created: [], order: [], notified: [], started: 0, reset: 0, me: 0, loginUrl: [], apiOpts: [],
    googleToken: 0, googleConnect: 0, akahu: [], members: [], invite: [], removeMember: [], revokeInvite: [], history: [], pulls: 0, storage: [] };
  var NO_SPACE = { ok: true, status: 200, data: { members: [], invites: [] } };
  var api = {
    me: function () {
      rec.me++;
      if (!o.beforeMe) return Promise.resolve(meResult);
      return new Promise(function (r) { setTimeout(function () { o.beforeMe(store); r(meResult); }, 30); });
    },
    loginUrl: function (r) { rec.loginUrl.push(r); return "/auth/google/start?returnTo=" + encodeURIComponent(r); },
    logout: function () { return Promise.resolve({ ok: true, status: 204, data: null }); },
    sessions: function () { return Promise.resolve({ ok: true, status: 200, data: { sessions: [] } }); },
    deleteSession: function () { return Promise.resolve({ ok: true, status: 204, data: null }); },
    googleToken: function () { rec.googleToken++; return Promise.resolve(o.gtok === undefined ? { ok: false, st: 404, j: { error: "no_refresh_token" } } : o.gtok); },
    googleConnect: function () { rec.googleConnect++; return Promise.resolve({ ok: true, status: 200, data: { url: "https://accounts.google.com/o/oauth2/v2/auth?x=1" } }); },
    akahuTransactions: function (b) {
      rec.akahu.push(b);
      return Promise.resolve(o.akahu || { ok: true, j: { accounts: [], txns: [], start: "", truncated: false, at: "2026-12-12T00:00:00.000Z" } });
    },
    storage: function (b) {
      rec.storage.push(b);
      var nope = function () { return Promise.resolve({ data: null, error: { message: "测试里没有文件" } }); };
      return { upload: nope, download: nope, list: nope, createSignedUrl: nope, remove: nope };
    },
    spaces: {
      members: function (id) { rec.members.push(id); return Promise.resolve(o.members || NO_SPACE); },
      invite: function (id, email, role) {
        rec.invite.push([id, email, role]);
        var d = JSON.parse(JSON.stringify((o.members || NO_SPACE).data));
        d.invites.push({ email: email, role: role });
        return Promise.resolve({ ok: true, status: 200, data: d });
      },
      removeMember: function (id, uid) { rec.removeMember.push([id, uid]); return Promise.resolve({ ok: true, status: 204, data: null }); },
      revokeInvite: function (id, email) { rec.revokeInvite.push([id, email]); return Promise.resolve({ ok: true, status: 204, data: null }); },
      history: function (id, q) { rec.history.push([id, q]); return Promise.resolve(o.history || { ok: true, status: 200, data: { entries: [] } }); }
    }
  };
  var ms = {
    STATUS: { offline: "离线，恢复后自动同步", authExpired: "登录已过期，请重新登录", syncing: "同步中…" },
    createApi: function (o) { rec.apiOpts.push(o); return api; },
    resetSyncStore: function () { rec.reset++; rec.order.push("reset"); ops.push(["reset"]); return Promise.resolve(); },
    createMeowlySync: function (o) {
      rec.created.push(o); rec.order.push("create");
      return {
        start: function () { rec.started++; return Promise.resolve(); },
        stop: function () { rec.stopped = (rec.stopped || 0) + 1; },
        notifySaved: function (k) { rec.notified.push(k); },
        pullNow: function () { rec.pulls++; return Promise.resolve(); }
      };
    }
  };
  return { rec: rec, ms: ms };
}

// 起一页。o.url、o.store（预置的 localStorage，值是 JS 对象）、o.me（api.me 的结果）、o.noMS（不放 MeowlySync）、
// o.real（用真构建的同步模块，o.fetch 是假服务器）
function boot(o) {
  o = o || {};
  var errs = [], store = o.raw || {}, sw = [], sb = { created: 0 }, env = { ready: 0 }, ops = [];
  Object.keys(o.store || {}).forEach(function (k) { store[k] = JSON.stringify(o.store[k]); });
  var fake = fakeMeowlySync(o.me || OFFLINE, o, store, ops);
  var vc = new VirtualConsole();
  vc.on("jsdomError", function (e) { errs.push(String(e.message || "").split("\n")[0].slice(0, 200)); });
  // 真同步模块：像浏览器那样在 <head> 里同步加载（把那行 <script src> 换成内联的构建产物）
  // 三个切换开关每次起页自己显式定（默认全 false），不跟着页面里发布的值走：切换日 LEGACY_READONLY、MOVE_OPEN 会改成 true
  var flags = Object.assign({ LEGACY_READONLY: false, MOVE_OPEN: false, ROLLBACK_OPEN: false }, o.flags || {});
  var base = html
    .replace(/,LEGACY_READONLY=(true|false);/, function () { return ",LEGACY_READONLY=" + !!flags.LEGACY_READONLY + ";"; })
    .replace(/var MOVE_OPEN=(true|false);/, function () { return "var MOVE_OPEN=" + !!flags.MOVE_OPEN + ";"; })
    .replace(/var ROLLBACK_OPEN=(true|false);/, function () { return "var ROLLBACK_OPEN=" + !!flags.ROLLBACK_OPEN + ";"; });
  var page = o.real ? base.replace('<script src="js/meowly-sync.js"></script>', function () {
    return "<script>" + fs.readFileSync(BUNDLE, "utf8") + "</scr" + "ipt>";
  }) : base;
  var dom = new JSDOM(page, {
    runScripts: "dangerously", pretendToBeVisual: true, url: o.url || STAGING, virtualConsole: vc,
    beforeParse: function (w) {
      lsFor(w, store, o, ops);
      w.fetch = o.fetch || function () { return new Promise(function () { }); };
      w.matchMedia = function () { return { matches: false, addListener: function () { }, removeListener: function () { }, addEventListener: function () { }, removeEventListener: function () { } }; };
      w.scrollTo = function () { };
      w.Element.prototype.scrollIntoView = function () { };
      // jsdom 没有 IndexedDB：给一个总是打不开的（页面里的词典库、同步库都走「打不开」那条路）
      w.indexedDB = { open: function () { var r = {}; setTimeout(function () { if (r.onerror) r.onerror({ target: r }); }, 0); return r; }, deleteDatabase: function () { return {}; } };
      Object.defineProperty(w.navigator, "serviceWorker", { configurable: true,
        value: { register: function (u, opt) { sw.push([u, opt]); return Promise.resolve({}); } } });
      w.supabase = { createClient: function () {
        sb.created++;
        return { auth: { onAuthStateChange: function () { }, getSession: function () { return Promise.resolve({ data: { session: null } }); } } };
      } };
      if (o.real) { w.Headers = Headers; w.Response = Response; w.Request = Request; }   // jsdom 没有这几个，用 Node 的
      else if (!o.noMS) w.MeowlySync = fake.ms;
      w.addEventListener("tt-ext-ready", function () {
        env.ready++;
        // o.ext：假扩展。页面喊 ready 就把攒着的生词递过去；页面回 tt-ext-merged 收下了，就从队列里删掉（和 extension/sync.js 一样）
        if (o.ext && o.ext.queue.length && (!o.ext.onlyDuringSwitch || store.tt_switching)) {
          var list = o.ext.queue.slice();
          setTimeout(function () { w.dispatchEvent(new w.CustomEvent("tt-ext-words", { detail: { list: list } })); }, 0);
        }
      });
      if (o.ext) w.addEventListener("tt-ext-merged", function (e) {
        var took = (e.detail && e.detail.took) || [];
        o.ext.queue = o.ext.queue.filter(function (x) { return took.indexOf(x.w) < 0; });
      });
    }
  });
  env.dom = dom; env.w = dom.window; env.d = dom.window.document; env.store = store; env.errs = errs;
  env.sw = sw; env.sb = sb; env.rec = fake.rec; env.ops = ops;
  env.$ = function (s) { return env.d.querySelector(s); };
  env.text = function (s) { var el = env.$(s); return el ? el.textContent : null; };
  env.realErrs = function () { return errs.filter(function (m) { return !/Not implemented: navigation/.test(m); }); };
  // location.reload()（和去登录页）在 jsdom 里报「Not implemented: navigation」
  env.navigations = function () { return errs.filter(function (m) { return /Not implemented: navigation/.test(m); }).length; };
  env.close = function () { try { dom.window.close(); } catch (e) { } };
  return wait(o.waitMs || 150).then(function () { return env; });
}
function bannerShown(env) { var b = env.$("#sync-banner"); return !!b && !b.hidden; }
function popupText(env) { var p = env.$("#tt-pop.on"); return p ? p.textContent : ""; }

module.exports = {
  fs: fs, path: path, vm: vm, html: html, BUNDLE: BUNDLE, STAGING: STAGING, LEGACY: LEGACY, IN_CI: IN_CI, ME: ME, ME2: ME2,
  OFFLINE: OFFLINE, AUTH: AUTH, ok200: ok200, DEMO_TODOS: DEMO_TODOS, CLOUD_KEYS: CLOUD_KEYS, ymd: ymd, aData: aData,
  A_MARKS: A_MARKS, A_LOCAL: A_LOCAL, waitFor: waitFor, wait: wait, getJ: getJ, boot: boot,
  bannerShown: bannerShown, popupText: popupText
};
