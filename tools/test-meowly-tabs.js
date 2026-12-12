// 一个浏览器开着几个标签页时换账号（审查 NB1 的 takeover V1）：真页面 + 真构建的同步模块（web/js/meowly-sync.js），
// 几个 jsdom 窗口共用 localStorage（带 storage 事件，可以故意晚到）、IndexedDB（fake-indexeddb）、Web Locks、BroadcastChannel，
// 服务器是 client-sync 测试用的 FakeServer（现场用 esbuild 打成 JS），cookie 是谁 /api/me 和同步就按谁。
// A 的两个标签页在同步，B 在第三个标签页登录：不管 A 先退出登录、直接换人、还是 storage 事件晚到（接手同步的标签页先拿到锁），
// B 的空间里都不能出现 A 的任何东西，B 原来的数据也都在。
// 依赖 client-sync 的 devDependencies（esbuild、fake-indexeddb）和构建产物；缺了就跳过并说明。
//   用法：node web/tools/test-meowly-tabs.js
var fs = require("fs"), path = require("path"), Mod = require("module");
var P = require("./meowly-page.js");
var JSDOM, VirtualConsole;
try { ({ JSDOM, VirtualConsole } = require("jsdom")); }
catch (e) { console.error("需要 jsdom：pnpm install"); process.exit(2); }

var ROOT = path.join(__dirname, "..", "..");
var BUNDLE = P.BUNDLE, STAGING = P.STAGING, waitFor = P.waitFor, wait = P.wait;
var A = { id: "aaaaaaaa-0000-4000-8000-00000000000a", email: "a@example.test", name: "A" };
var B = { id: "aaaaaaaa-0000-4000-8000-00000000000b", email: "b@example.test", name: "B" };
var PA = "11111111-1111-4111-8111-11111111111a", PB = "11111111-1111-4111-8111-11111111111b";
var USERS = {}; USERS[A.id] = A; USERS[B.id] = B;
var A_SECRETS = ["A的秘密事件", "A私密分类"];

function deps() {
  try {
    var r = Mod.createRequire(path.join(ROOT, "client-sync", "package.json"));
    return { esbuild: r("esbuild"), fidb: r("fake-indexeddb") };
  } catch (e) { return null; }
}
function loadFakeServer(esbuild) {
  var file = path.join(ROOT, "client-sync", "test", "fakeServer.ts");
  var out = esbuild.buildSync({ entryPoints: [file], bundle: true, platform: "node", format: "cjs", write: false,
    alias: { "@meowly/shared": "./shared/src" }, absWorkingDir: ROOT, logLevel: "error" });
  var m = new Mod(file);
  m._compile(out.outputFiles[0].text, file + ".bundle.js");
  return m.exports.FakeServer;
}

// ---- 一个「浏览器」：几个标签页共用的东西 ----
function FakeLocks() { this.held = {}; this.queues = {}; }
FakeLocks.prototype.request = function (name, a, b) {
  var options = typeof a === "function" ? {} : a, cb = typeof a === "function" ? a : b, self = this;
  var q = this.queues[name] || (this.queues[name] = []);
  return new Promise(function (resolve, reject) {
    var signal = options && options.signal;
    if (signal && signal.aborted) { reject(new Error("AbortError")); return; }
    var req = { cb: cb, resolve: resolve, reject: reject, granted: false };
    q.push(req);
    if (signal) signal.addEventListener("abort", function () {
      if (req.granted) return;
      var i = q.indexOf(req); if (i >= 0) q.splice(i, 1);
      var e = new Error("锁请求被撤回"); e.name = "AbortError"; reject(e);
    }, { once: true });
    self.pump(name);
  });
};
FakeLocks.prototype.pump = function (name) {
  var self = this;
  if (this.held[name]) return;
  var next = (this.queues[name] || []).shift();
  if (!next) return;
  next.granted = true; this.held[name] = true;
  queueMicrotask(function () {
    Promise.resolve().then(function () { return next.cb({ name: name, mode: "exclusive" }); })
      .then(next.resolve, next.reject)
      .then(function () { self.held[name] = false; self.pump(name); });
  });
};

function makeBrowser(server, fidb) {
  var br = { store: {}, idb: new fidb.IDBFactory(), tabs: [], cookie: { user: null }, net: { online: true },
    locks: new FakeLocks(), channels: [], delay: function () { return 0; } };
  // BroadcastChannel：发给同名的其他频道，下一个宏任务送到，送的是结构化克隆
  br.BC = function (name) { this.name = name; this.fns = []; this.closed = false; br.channels.push(this); };
  br.BC.prototype.postMessage = function (msg) {
    if (this.closed) return;
    var self = this, data = structuredClone(msg);
    br.channels.forEach(function (c) {
      if (c !== self && c.name === self.name && !c.closed) setImmediate(function () { if (!c.closed) c.fns.forEach(function (f) { f({ data: structuredClone(data) }); }); });
    });
  };
  br.BC.prototype.addEventListener = function (t, f) { if (t === "message") this.fns.push(f); };
  br.BC.prototype.close = function () { this.closed = true; };
  return br;
}
// 换账号那一页的书库（ttbooks）开得慢（书多的设备）：删同步库之后、删掉 A 的键之前那段时间拉长，
// 好让「别的标签页接手同步、拿 A 的数据推进 B」这个竞速真的有机会发生
function slowBooks(idb, ms) {
  return {
    open: function (name, version) {
      if (name !== "ttbooks") return idb.open(name, version);
      var req = { result: null, error: null };
      setTimeout(function () {
        var real = idb.open(name, version);
        real.onupgradeneeded = function (e) { req.result = real.result; if (req.onupgradeneeded) req.onupgradeneeded(e); };
        real.onsuccess = function (e) { req.result = real.result; if (req.onsuccess) req.onsuccess(e); };
        real.onerror = function (e) { req.error = real.error; if (req.onerror) req.onerror(e); };
        real.onblocked = function (e) { if (req.onblocked) req.onblocked(e); };
      }, ms);
      return req;
    },
    deleteDatabase: function (name) { return idb.deleteDatabase(name); },
    cmp: function (a, b) { return idb.cmp(a, b); }
  };
}
function json(status, body) { return new Response(JSON.stringify(body), { status: status, headers: { "content-type": "application/json" } }); }

// 开一个标签页：真页面 + 真同步模块
function openTab(br, server, name) {
  var page = P.html.replace('<script src="js/meowly-sync.js"></script>', function () {
    return "<script>" + fs.readFileSync(BUNDLE, "utf8") + "</scr" + "ipt>";
  });
  var tab = { name: name, errs: [], navs: 0 };
  var vc = new VirtualConsole();
  vc.on("jsdomError", function (e) { var m = String(e.message || "").split("\n")[0]; if (/navigation/.test(m)) tab.navs++; else tab.errs.push(m); });
  var dom = new JSDOM(page, {
    runScripts: "dangerously", pretendToBeVisual: true, url: STAGING, virtualConsole: vc,
    beforeParse: function (w) {
      var st = br.store;
      function emit(key, oldValue, newValue) {
        br.tabs.forEach(function (t) {
          if (t === tab || t.closed) return;
          setTimeout(function () {
            if (t.closed) return;
            t.w.dispatchEvent(new t.w.StorageEvent("storage", { key: key, oldValue: oldValue, newValue: newValue }));
          }, br.delay(t));
        });
      }
      Object.defineProperty(w, "localStorage", { configurable: true, value: {
        get length() { return Object.keys(st).length; },
        key: function (i) { return Object.keys(st)[i]; },
        getItem: function (k) { return Object.prototype.hasOwnProperty.call(st, k) ? st[k] : null; },
        setItem: function (k, v) { var o = this.getItem(k); st[k] = String(v); if (o !== st[k]) emit(k, o, st[k]); },
        removeItem: function (k) { var o = this.getItem(k); delete st[k]; if (o !== null) emit(k, o, null); },
        clear: function () { }
      } });
      w.fetch = function (input, init) {
        var url = String(input), u = br.cookie.user;
        if (url === "/api/me") return Promise.resolve(u ? json(200, USERS[u]) : json(401, { error: { code: "unauthenticated", message: "请先登录" } }));
        if (url === "/auth/logout") { br.cookie.user = null; return Promise.resolve(new Response(null, { status: 204 })); }
        if (url.indexOf("/api/sync/") === 0) {
          if (!u) return Promise.resolve(json(401, { error: { code: "unauthenticated", message: "请先登录" } }));
          return server.fetchFor(u, br.net)(input, init);
        }
        if (url.indexOf("/api/sessions") === 0) return Promise.resolve(json(200, { sessions: [] }));
        return new Promise(function () { });
      };
      w.indexedDB = (br.slowBooks && name === "B-switch") ? slowBooks(br.idb, br.slowBooks) : br.idb;
      w.IDBKeyRange = deps().fidb.IDBKeyRange;
      Object.defineProperty(w.navigator, "locks", { configurable: true, value: br.locks });
      Object.defineProperty(w.navigator, "serviceWorker", { configurable: true, value: { register: function () { return Promise.resolve({}); } } });
      w.BroadcastChannel = br.BC;
      w.Headers = Headers; w.Response = Response; w.Request = Request;
      w.structuredClone = structuredClone;
      w.matchMedia = function () { return { matches: false, addListener: function () { }, removeListener: function () { }, addEventListener: function () { }, removeEventListener: function () { } }; };
      w.scrollTo = function () { }; w.Element.prototype.scrollIntoView = function () { };
    }
  });
  tab.dom = dom; tab.w = dom.window; tab.d = dom.window.document;
  tab.status = function () { var el = tab.d.getElementById("set-sb-status"); return el ? el.textContent : ""; };
  tab.close = function () { tab.closed = true; try { dom.window.close(); } catch (e) { } };
  br.tabs.push(tab);
  return tab;
}

function setup(FakeServer, fidb) {
  var server = new FakeServer();
  server.addSpace({ id: PA, kind: "private", name: "A" }, (function () { var m = {}; m[A.id] = "owner"; return m; })());
  server.addSpace({ id: PB, kind: "private", name: "B" }, (function () { var m = {}; m[B.id] = "owner"; return m; })());
  server.seed(PB, "events", "b1", { id: "b1", date: "2026-12-01", start: "09:00", end: "10:00", title: "B的事件" });
  var br = makeBrowser(server, fidb);
  br.slowBooks = 1500;
  br.store.tt_events = JSON.stringify([{ id: "a1", date: "2026-12-01", start: "09:00", end: "10:00", title: "A的秘密事件" }]);
  br.store.tt_cats = JSON.stringify([{ key: "s", name: "A私密分类", color: "#f00", subs: [] }]);
  br.cookie.user = A.id;
  return { server: server, br: br };
}
function bLeak(server) {
  var w = JSON.stringify(server.writes.filter(function (x) { return x.space === PB; }));
  return A_SECRETS.filter(function (m) { return w.indexOf(m) >= 0; });
}
// A 的 n 个标签页开起来，等 A 的数据同步上去
function aTabs(env, n) {
  var tabs = [];
  for (var i = 0; i < n; i++) tabs.push(openTab(env.br, env.server, "A-" + (i + 1)));
  return waitFor(function () { return env.server.live(PA, "events").has("a1"); }, 12000).then(function () { return wait(500); }).then(function () { return tabs; });
}
// B 在第三个标签页登录：等它换完账号（重新载入），再开「重新载入后」的那一页，等 B 的数据拉下来
function bLogsIn(env) {
  env.br.cookie.user = B.id;
  var x = openTab(env.br, env.server, "B-switch");
  return waitFor(function () { return x.navs > 0; }, 8000).then(function () {
    return wait(1500);                                   // 让还活着的 A 标签页有机会犯错
  }).then(function () {
    x.close();
    var y = openTab(env.br, env.server, "B-after");
    return waitFor(function () { return /b1/.test(env.br.store.tt_events || "") && /已同步/.test(y.status()); }, 12000)
      .then(function () { return wait(2500); })          // 防抖 1.5 秒：有要推的话这时已经推了
      .then(function () { return { x: x, y: y }; });
  });
}
function check(ok, env, label) {
  ok(bLeak(env.server).length === 0, label + "：B 的空间里没有 A 的东西：" + bLeak(env.server).join(","));
  ok(env.server.live(PB, "events").has("b1"), label + "：B 原来的事件还在");
  var local = JSON.stringify(env.br.store);
  ok(A_SECRETS.every(function (m) { return local.indexOf(m) < 0; }), label + "：本机也没有 A 的东西了");
  ok(/B的事件/.test(env.br.store.tt_events || ""), label + "：本机是 B 的数据");
}

var pass = 0, fail = 0;
function T(name, fn) { return { name: name, fn: fn }; }
var tests = [
  T("A 开着三个标签页、在其中一个退出登录，B 在第四个标签页登录：A 剩下的标签页不会接手同步、把 A 的数据推进 B", function (ok, ctx) {
    var env = setup(ctx.FakeServer, ctx.fidb), tabs;
    return aTabs(env, 3).then(function (t) {
      tabs = t;
      ok(env.server.live(PA, "events").has("a1"), "前提：A 的数据已经在 A 的空间里");
      tabs[0].d.getElementById("acct-login").click();          // A 退出登录（会先同步一轮）
      return waitFor(function () { return tabs[0].navs > 0; }, 8000);
    }).then(function () {
      ok(!env.br.store.tt_syncme, "退出登录删了 tt_syncme");
      return wait(300);
    }).then(function () {
      ok(/已在别的标签页退出登录/.test(tabs[1].status()) && /已在别的标签页退出登录/.test(tabs[2].status()), "A 剩下的标签页都停了同步：" + tabs[1].status() + " / " + tabs[2].status());
      return bLogsIn(env);
    }).then(function (r) {
      check(ok, env, "先退出再换人");
      env.br.tabs.forEach(function (t) { t.close(); });
    });
  }),

  T("B 直接在第三个标签页登录（A 没退出）：A 的两个标签页看到换账号标记就停下，B 的空间里没有 A 的东西", function (ok, ctx) {
    var env = setup(ctx.FakeServer, ctx.fidb), tabs;
    return aTabs(env, 2).then(function (t) {
      tabs = t;
      return bLogsIn(env);
    }).then(function () {
      ok(tabs[0].navs > 0 && tabs[1].navs > 0, "A 的两个标签页在换完之后都重新载入了");
      check(ok, env, "直接换人");
      env.br.tabs.forEach(function (t) { t.close(); });
    });
  }),

  T("storage 事件晚到（A 的标签页先因为删库丢了负责人、另一个接手）：接手的那个一开工就看到标记停下，B 的空间里没有 A 的东西", function (ok, ctx) {
    var env = setup(ctx.FakeServer, ctx.fidb), tabs;
    return aTabs(env, 2).then(function (t) {
      tabs = t;
      env.br.delay = function (tab) { return tab === tabs[0] || tab === tabs[1] ? 4000 : 0; };   // 给 A 的两个标签页的事件都晚 4 秒
      return bLogsIn(env);
    }).then(function () {
      check(ok, env, "事件晚到");
      ok(tabs.some(function (t) { return /别的标签页正在换账号/.test(t.status()); }), "接手同步的那个标签页因为标记停下了：" + tabs.map(function (t) { return t.status(); }).join(" / "));
      env.br.tabs.forEach(function (t) { t.close(); });
    });
  })
];

if (!fs.existsSync(BUNDLE) || !deps()) {
  // CI 里（process.env.CI）缺了就算失败（PR C 复审 M6）：CI 先装依赖、先构建，缺了说明哪里坏了，不能悄悄跳过
  if (P.IN_CI) {
    console.error("  x CI 里缺" + (!fs.existsSync(BUNDLE) ? " web/js/meowly-sync.js（先 pnpm --filter @meowly/client-sync build）" : "") +
      (!deps() ? " client-sync 的 esbuild / fake-indexeddb（先 pnpm install）" : "") + "：多标签页换账号不能跳过");
    console.log("meowly 多标签页：通过 0  失败 1");
    process.exit(1);
  }
  console.log("  跳过：多标签页换账号（要先 pnpm install 和 pnpm --filter @meowly/client-sync build）");
  console.log("meowly 多标签页：通过 0  失败 0");
  process.exit(0);
}
var ctx = { FakeServer: loadFakeServer(deps().esbuild), fidb: deps().fidb };
var unhandled = [];
process.on("unhandledRejection", function (r) { unhandled.push(String(r && r.message || r)); });
tests.reduce(function (p, t) {
  return p.then(function () {
    function ok(c, m) { if (c) pass++; else { fail++; console.log("  x [" + t.name + "] " + m); } }
    return Promise.resolve().then(function () { return t.fn(ok, ctx); })
      .catch(function (e) { fail++; console.log("  x [" + t.name + "] " + (e && e.stack || e)); });
  });
}, Promise.resolve()).then(function () {
  if (unhandled.length) { fail++; console.log("  x 有没接住的 Promise 拒绝：" + unhandled.join(" | ")); }
  console.log("meowly 多标签页：通过 " + pass + "  失败 " + fail);
  process.exit(fail ? 1 : 0);
});
