// 新网址换账号（A 用过的浏览器上 B 登录）的整页测试：jsdom 里跑 index.html，window.MeowlySync 用桩。
// 换账号的顺序（Task 11 第二轮修正）：tt_switching 标记 → 停一下让别的标签页停同步 → 删同步库 → 删上一个账号的键（腾地方）
// → tt_localforeign → tt_syncme → tt_syncacct（replace）→ 删标记 → 整页重新载入。
// 这里验：顺序、清掉了什么留下了什么、每一步失败 / 中途关掉之后（离线打开、联网打开）都不会把 A 的东西带进 B，
// 存储满了、别的标签页看到标记就停下只读、番茄钟跟随和牌子条这两处细节。
//   用法：node web/tools/test-meowly-switch.js
var P = require("./meowly-page.js");
var ME = P.ME, ME2 = P.ME2, OFFLINE = P.OFFLINE, ok200 = P.ok200, CLOUD_KEYS = P.CLOUD_KEYS, aData = P.aData,
  A_MARKS = P.A_MARKS, A_LOCAL = P.A_LOCAL, waitFor = P.waitFor, wait = P.wait, getJ = P.getJ, boot = P.boot;

var pass = 0, fail = 0;
function T(name, fn) { return { name: name, fn: fn }; }
function aLeft(store) { var d = JSON.stringify(store); return A_MARKS.filter(function (m) { return d.indexOf(m) >= 0; }); }
function cloudLeft(store) { return CLOUD_KEYS.filter(function (k) { return k in store; }); }
function marker(store) { return getJ(store, "tt_switching"); }
function idx(ops, kind, key) { for (var i = 0; i < ops.length; i++) if (ops[i][0] === kind && (key === undefined || ops[i][1] === key)) return i; return -1; }
function lastIdx(ops, kind, pred) { var n = -1; ops.forEach(function (op, i) { if (op[0] === kind && pred(op[1])) n = i; }); return n; }
function status(env) { return env.text("#set-sb-status") || ""; }
function storageEvent(env, key, newValue) {
  env.w.dispatchEvent(new env.w.StorageEvent("storage", { key: key, oldValue: null, newValue: newValue }));
}
// 重新载入之后的那一页：B 登录，replace 启动，内存里、盘上都没有 A 的东西
function page2(ok, raw, label) {
  return boot({ raw: raw, me: ok200(ME2) }).then(function (env) {
    ok(env.rec.reset === 0 && env.rec.created.length === 1 && env.rec.created[0].firstSyncMode === "replace", label + "：重新载入后 replace 启动、不再删库");
    ok(env.d.documentElement.getAttribute("data-theme") !== "dark", label + "：主题不是 A 的");
    var txt = env.$(".app").textContent;
    A_MARKS.forEach(function (m) { ok(txt.indexOf(m) < 0, label + "：页面上没有「" + m + "」"); });
    env.$("#settings-btn").click();
    env.$("#set-save").click();
    ok(aLeft(env.store).length === 0, label + "：存一下设置之后本机也没有 A 的东西：" + aLeft(env.store).join(","));
    ok(env.realErrs().length === 0, label + "：没报错：" + env.realErrs().join(" | "));
    env.close();
  });
}
// 换账号那一页跑到「重新载入」，返回那一刻的存储快照和操作顺序
function switchPage(o) {
  return boot(o).then(function (env) {
    return waitFor(function () { return env.navigations() > 0 || /换账号没/.test(status(env)); }, 4000).then(function () {
      var r = { env: env, snap: JSON.parse(JSON.stringify(env.store)), ops: env.ops.slice() };
      return r;
    });
  });
}

var tests = [
  T("换账号（第一页）：先写标记，再删库、删键、记本机书和录音、写新账号、删标记，最后整页重新载入；这页不启动客户端", function (ok) {
    var ext = { queue: [{ w: "aword" }], onlyDuringSwitch: true };
    var seeded = aData(), now = Date.now();
    // A 的搬家记录（PR C 复审 M2）：已恢复过、等着的搬家码、「没有要恢复的」那次检查 —— 换给 B 后都不该留着（B 要自己查、自己搬）
    seeded.tt_moved = { bundleId: "33333333-3333-4333-8333-333333333333", at: new Date(now - 3600000).toISOString() };
    seeded.tt_movecode = { issuedAt: new Date(now - 60000).toISOString(), t: now - 60000 };
    seeded.tt_movechk = { at: now - 60000 };
    return switchPage({ raw: {}, store: seeded, me: ok200(ME2), ext: ext }).then(function (r) {
      var env = r.env, snap = r.snap, ops = r.ops;
      env.close();
      ok(env.rec.reset === 1 && env.rec.created.length === 0 && env.navigations() === 1, "删库一次、不建客户端、重新载入一次");
      ok(cloudLeft(snap).length === 0, "云同步键一个不剩：" + cloudLeft(snap).join(","));
      A_LOCAL.forEach(function (k) { ok(!(k in snap), k + " 清掉了（含 GitHub token）"); });
      ["tt_moved", "tt_movecode", "tt_movechk"].forEach(function (k) { ok(!(k in snap), k + " 清掉了（A 的搬家记录）"); });
      ok(snap.tt_apikey === '"device-ai-key"' && snap.tt_lang === '"zh"', "AI key、界面语言留着");
      ok(!("tt_switching" in snap), "标记最后删掉");
      var lf = getJ(snap, "tt_localforeign"), a = getJ(snap, "tt_syncacct");
      ok(lf && lf.v === 2 && Array.isArray(lf.eras) && lf.eras.length === 1 && lf.eras[0].owner === ME.id && lf.eras[0].before > Date.now() - 60000 &&
        lf.who && typeof lf.who === "object", "tt_localforeign 记下主人（上一个账号 A）和换账号那一刻：" + JSON.stringify(lf));
      ok(getJ(snap, "tt_syncme").id === ME2.id && a.id === ME2.id && a.replace === 1, "新账号、replace");
      var iMark = idx(ops, "set", "tt_switching"), iReset = idx(ops, "reset"),
        iDel1 = idx(ops, "del", "tt_events"), iLF = idx(ops, "set", "tt_localforeign"), iMe = lastIdx(ops, "set", function (k) { return k === "tt_syncme"; }),
        iAcct = lastIdx(ops, "set", function (k) { return k === "tt_syncacct"; }), iUnmark = idx(ops, "del", "tt_switching"),
        iDelN = lastIdx(ops, "del", function (k) { return CLOUD_KEYS.indexOf(k) >= 0; });
      ok(iMark >= 0 && iMark < iReset && iReset < iDel1 && iDelN < iLF && iLF < iMe && iMe < iAcct && iAcct < iUnmark,
        "顺序：标记@" + iMark + " < 删库@" + iReset + " < 删键@" + iDel1 + "…" + iDelN + " < tt_localforeign@" + iLF + " < tt_syncme@" + iMe + " < tt_syncacct@" + iAcct + " < 删标记@" + iUnmark);
      ok(ext.queue.length === 0, "扩展里攒的生词（A 查的）丢掉了，队列清空");
      return page2(ok, snap, "第二页");
    });
  }),

  T("这页启动期间别的标签页换了账号：这页内存是上一个账号的，直接重新载入（不建客户端、不再删库、不写回）", function (ok) {
    var raw = {};
    return boot({ raw: raw, store: aData(), me: ok200(ME2), waitMs: 250, beforeMe: function (st) {
      Object.keys(st).forEach(function (k) { if (CLOUD_KEYS.indexOf(k) >= 0) delete st[k]; });
      st.tt_syncacct = JSON.stringify({ id: ME2.id, replace: 1 }); st.tt_syncme = JSON.stringify(ME2);
    } }).then(function (env) {
      return waitFor(function () { return env.navigations() > 0; }, 2000).then(function () {
        ok(env.navigations() === 1 && env.rec.created.length === 0 && env.rec.reset === 0, "重新载入，不建客户端、不再删库");
        ok(cloudLeft(raw).length === 0, "没把内存里 A 的东西存回去：" + cloudLeft(raw).join(","));
        env.close();
      });
    });
  }),

  T("退出登录后换人登录也认得出（tt_syncme 删了，tt_syncacct 还在）", function (ok) {
    return switchPage({ raw: {}, store: { tt_syncacct: { id: ME.id } }, me: ok200(ME2) }).then(function (r) {
      ok(r.env.rec.reset === 1 && r.env.rec.created.length === 0 && r.env.navigations() === 1, "删库、重新载入");
      r.env.close();
    });
  }),

  T("写标记就失败（存储满了）：换账号不开始，什么都没动；这页照常能用（好让她腾地方）", function (ok) {
    var raw = {};
    return switchPage({ raw: raw, store: aData(), me: ok200(ME2), failSet: function (k) { return k === "tt_switching"; } }).then(function (r) {
      var env = r.env;
      ok(/换账号没开始/.test(status(env)) && /存储/.test(status(env)), "状态：" + status(env));
      ok(env.rec.reset === 0 && env.rec.created.length === 0 && env.navigations() === 0, "不删库、不建客户端、不刷新");
      ok(getJ(raw, "tt_syncme").id === ME.id && getJ(raw, "tt_syncacct").id === ME.id && !("tt_switching" in raw), "身份没动、没有标记");
      ok(A_LOCAL.every(function (k) { return k in raw; }) && aLeft(raw).length === A_MARKS.length, "A 的数据都还在");
      env.$("#theme-btn").click();
      ok(getJ(raw, "tt_settings").theme !== "dark", "没冻住：还能存（改主题写进去了）");
      env.close();
    });
  })
];

// 每一步失败：那一页冻住（只读）；离线再打开不建客户端；联网再打开把换账号做完；之后干干净净
["tt_localforeign", "tt_syncme", "tt_syncacct"].forEach(function (bad) {
  tests.push(T("换账号写 " + bad + " 失败：这页只读、不同步；离线打开不建客户端；联网打开接着换完，A 的东西一样不剩", function (ok) {
    var raw = {};
    return switchPage({ raw: raw, store: aData(), me: ok200(ME2),
      failSet: function (k, v) { return k === bad && (bad !== "tt_syncacct" || v.indexOf('"replace":1') >= 0); } }).then(function (r) {
      var env = r.env;
      ok(/换账号没做完/.test(status(env)), "状态：" + status(env));
      ok(env.rec.created.length === 0 && env.navigations() === 0, "不建客户端、不刷新");
      ok(marker(raw) && marker(raw).to === ME2.id, "标记留着（下次打开认得出没换完）");
      var bn = env.$("#sync-banner");
      ok(bn && !bn.hidden && bn.getAttribute("data-kind") === "readonly", "只读横幅");
      var before = JSON.stringify(raw);
      env.$("#theme-btn").click();
      env.$("#settings-btn").click();
      env.$("#set-save").click();
      ok(JSON.stringify(raw) === before, "这页什么都不写（改主题、存设置都不落盘）");
      env.close();
      return boot({ raw: raw, me: OFFLINE });
    }).then(function (env) {
      ok(env.rec.created.length === 0, "离线打开：不建客户端");
      ok(/上次换账号没做完/.test(status(env)), "离线打开：状态 " + status(env));
      env.close();
      return switchPage({ raw: raw, me: ok200(ME2) });
    }).then(function (r) {
      ok(r.env.navigations() === 1 && r.env.rec.created.length === 0, "联网打开：接着换完、重新载入");
      ok(!("tt_switching" in r.snap) && cloudLeft(r.snap).length === 0 && aLeft(r.snap).length === 0, "换完：没有标记，没有 A 的东西：" + aLeft(r.snap).join(","));
      r.env.close();
      return page2(ok, r.snap, "换完之后");
    });
  }));
});

tests.push(
  T("写完标记就关掉了（还没删库）：离线打开不建客户端；联网打开（是谁登录就换成谁）换完", function (ok) {
    var raw = {}, seeded = aData();
    seeded.tt_switching = { to: ME2.id, t: Date.now() - 5000 };
    return boot({ raw: raw, store: seeded, me: OFFLINE }).then(function (env) {
      ok(env.rec.created.length === 0 && /上次换账号没做完/.test(status(env)), "离线：不建客户端，状态 " + status(env));
      env.$("#theme-btn").click();
      ok(getJ(raw, "tt_settings").theme === "dark", "离线这页也只读（不把改动写进马上要清掉的数据里）");
      env.close();
      return switchPage({ raw: raw, me: ok200(ME) });   // A 又登录回来了：也照样清干净，按 A 重新同步
    }).then(function (r) {
      ok(r.env.navigations() === 1 && r.env.rec.reset === 1, "联网：删库、重新载入");
      var a = getJ(r.snap, "tt_syncacct");
      ok(a.id === ME.id && a.replace === 1 && aLeft(r.snap).length === 0 && !("tt_switching" in r.snap), "换成现在登录的 A、replace、本机清干净");
      r.env.close();
    });
  }),

  T("旧版本中途留下的不一致状态（tt_syncme 是 B、tt_syncacct 是 A、没有标记）：离线打开不建客户端", function (ok) {
    var seeded = aData();
    seeded.tt_syncme = ME2;
    return boot({ raw: {}, store: seeded, me: OFFLINE }).then(function (env) {
      ok(env.rec.created.length === 0, "不建客户端（不在空库上 merge）");
      ok(/上次换账号没做完/.test(status(env)), "状态：" + status(env));
      env.close();
    });
  }),

  T("存储快满了：标记写得下就能换完（后面几样是在删掉 A 的键、腾出地方之后才写的）", function (ok) {
    var raw = {}, quota = Infinity;
    function size(st) { var n = 0; Object.keys(st).forEach(function (k) { n += k.length + st[k].length; }); return n; }
    var seeded = aData();
    seeded.tt_events = seeded.tt_events.concat(Array.from({ length: 300 }, function (x, i) { return { id: "big" + i, date: "2026-01-01", start: "09:00", end: "10:00", title: "A的事件" + i }; }));
    return switchPage({ raw: raw, store: seeded, me: ok200(ME2),
      beforeMe: function (st) { quota = size(st) + 100; },           // 只剩 100 个字符的空间：标记写得下，别的都写不下
      failSet: function (k, v) { var n = size(raw) - (k in raw ? k.length + raw[k].length : 0) + k.length + v.length; return n > quota; } }).then(function (r) {
      ok(r.env.navigations() === 1, "换完、重新载入：" + status(r.env));
      ok(cloudLeft(r.snap).length === 0 && getJ(r.snap, "tt_syncacct").id === ME2.id && !("tt_switching" in r.snap), "A 的键都清了、新账号写进去了");
      r.env.close();
    });
  }),

  T("别的标签页开始换账号（tt_switching 的 storage 事件）：这页停同步、只读、不再跟别的标签页互动；换完（tt_syncme 换人）再刷新", function (ok) {
    var raw = {};
    var CATS = [{ key: "uco", name: "UC Online", color: "#2fb39a", kw: [], subs: [] }, { key: "cms", name: "CMS", color: "#e0b93a", kw: [], subs: [] }];
    return boot({ raw: raw, store: { tt_syncme: ME, tt_syncacct: { id: ME.id }, tt_settings: { theme: "dark" }, tt_cats: CATS, tt_pomoslots: [{ cat: "uco", sub: null }] }, me: ok200(ME) }).then(function (env) {
      var labels = function () { return [].map.call(env.d.querySelectorAll("#pomo-slots .pomo-slot .ps-t"), function (x) { return x.textContent; }).join("|"); };
      ok(env.rec.created.length === 1, "本来在同步");
      raw.tt_switching = JSON.stringify({ to: ME2.id, t: Date.now() });
      storageEvent(env, "tt_switching", raw.tt_switching);
      ok(env.rec.stopped === 1, "同步客户端马上停");
      ok(env.navigations() === 0, "先不刷新");
      env.$("#theme-btn").click();
      ok(getJ(raw, "tt_settings").theme === "dark", "只读：改主题不落盘");
      ok(/别的标签页正在换账号/.test(status(env)), "状态：" + status(env));
      raw.tt_pomoslots = JSON.stringify([{ cat: "cms", sub: null }]);   // 别的标签页改了番茄钟牌子
      storageEvent(env, "tt_pomoslots", raw.tt_pomoslots);
      ok(labels() === "UC Online", "冻住的页面不再理别的标签页的 storage 事件（牌子条没跟着变）：" + labels());
      raw.tt_syncme = JSON.stringify(ME2);
      storageEvent(env, "tt_syncme", raw.tt_syncme);
      ok(env.navigations() === 1, "换完了：刷新");
      env.close();
    });
  }),

  T("冻住的页面里番茄钟跟随不再动作：别的标签页的计时存档被删，这页不把 A 的那段写进黑匣子（tt_pomoseen）", function (ok) {
    var raw = {}, run = { mode: "up", run: true, startAt: Date.now() - 300000, base: 0, total: 1500, owner: "tab-other", at: Date.now(),
      rid: "rid-a", task: "A的番茄任务", cat: "", sub: "", tocal: true };
    var beat = null;
    return boot({ raw: raw, store: { tt_syncme: ME, tt_syncacct: { id: ME.id }, tt_pomorun: run }, me: ok200(ME), waitMs: 200 }).then(function (env) {
      beat = setInterval(function () { if (raw.tt_pomorun) { var r = JSON.parse(raw.tt_pomorun); r.at = Date.now(); raw.tt_pomorun = JSON.stringify(r); } }, 100);
      return wait(900).then(function () {
        ok(env.$("#pomo-start") === null || /接管/.test(env.d.body.textContent), "这页在跟随别的标签页的计时");
        raw.tt_switching = JSON.stringify({ to: ME2.id, t: Date.now() });
        storageEvent(env, "tt_switching", raw.tt_switching);
        clearInterval(beat);
        delete raw.tt_pomorun;                                     // 换账号的那一页把它删了
        storageEvent(env, "tt_pomorun", null);
        return wait(1200);
      }).then(function () {
        ok(!raw.tt_pomoseen || raw.tt_pomoseen.indexOf("A的番茄任务") < 0, "黑匣子里没有 A 的那段：" + raw.tt_pomoseen);
        ok(!raw.tt_pomorun, "也没有把计时存档写回去");
        env.close();
      });
    });
  }),

  T("番茄钟的牌子条：别的设备改了 tt_pomoslots，afterRemoteApply 返回时牌子条就已经是新的（点击按位置找牌子）", function (ok) {
    var CATS = [{ key: "uco", name: "UC Online", color: "#2fb39a", kw: [], subs: [{ key: "d401", name: "DATA401", kw: [] }] },
      { key: "phd", name: "PhD", color: "#e05a47", kw: [], subs: [{ key: "res", name: "Research", kw: [] }] },
      { key: "cms", name: "CMS", color: "#e0b93a", kw: [], subs: [] }];
    return boot({ raw: {}, store: { tt_syncme: ME, tt_syncacct: { id: ME.id }, tt_cats: CATS, tt_pomoslots: [{ cat: "uco", sub: "d401" }, { cat: "phd", sub: "res" }] }, me: ok200(ME) }).then(function (env) {
      var labels = function () { return [].map.call(env.d.querySelectorAll("#pomo-slots .pomo-slot .ps-t"), function (x) { return x.textContent; }).join("|"); };
      ok(labels() === "UC Online - DATA401|PhD - Research", "开始两块：" + labels());
      var host = env.rec.created[0].host;
      host.writeKeyFromRemote("tt_pomoslots", [{ cat: "cms", sub: null }, { cat: "uco", sub: "d401" }]);
      host.afterRemoteApply(["tt_pomoslots"]);
      ok(labels() === "CMS|UC Online - DATA401", "当场就是新的（不等下一拍）：" + labels());
      var x = env.d.querySelectorAll("#pomo-slots .pomo-slot .ps-x")[0];
      x.click();
      ok(JSON.parse(env.store.tt_pomoslots).map(function (s) { return s.cat; }).join(",") === "uco", "点第一块的 ✕ 删的是 CMS 那块：" + env.store.tt_pomoslots);
      env.close();
    });
  })
);

var unhandled = [];
process.on("unhandledRejection", function (r) { unhandled.push(String(r && r.message || r)); });
tests.reduce(function (p, t) {
  return p.then(function () {
    function ok(c, m) { if (c) pass++; else { fail++; console.log("  x [" + t.name + "] " + m); } }
    return Promise.resolve().then(function () { return t.fn(ok); })
      .catch(function (e) { fail++; console.log("  x [" + t.name + "] " + (e && e.stack || e)); });
  });
}, Promise.resolve()).then(function () {
  if (unhandled.length) { fail++; console.log("  x 有没接住的 Promise 拒绝：" + unhandled.join(" | ")); }
  console.log("meowly 换账号：通过 " + pass + "  失败 " + fail);
  process.exit(fail ? 1 : 0);
});
