// 新网址（meowly 驱动）整页启动的离线测试：把 index.html 放进 jsdom，网址是 staging，
// window.MeowlySync 换成桩（记下 /api/me 怎么回、建了几个客户端、通知了哪些键），
// fetch、service worker、Supabase 也都打桩；不加载任何外部脚本。
// 旧网址那一组用同样的桩，确认旧网站照旧（Supabase 照常起、不注册 sw.js、不碰 MeowlySync）。
// 最后一组用真构建出来的 web/js/meowly-sync.js（有就测，没构建就跳过）：核对页面用到的接口和文案，
// 再用它整页启动一次，看 /api/me → 建客户端 → 状态栏这条线真的接上了。
// 每页测完 window.close()（清掉页面和同步模块的定时器），最后按结果退出。
//   用法：node web/tools/test-meowly-boot.js
var P = require("./meowly-page.js");
var fs = P.fs, vm = P.vm, html = P.html, BUNDLE = P.BUNDLE, STAGING = P.STAGING, LEGACY = P.LEGACY, ME = P.ME, ME2 = P.ME2,
  OFFLINE = P.OFFLINE, AUTH = P.AUTH, ok200 = P.ok200, DEMO_TODOS = P.DEMO_TODOS, getJ = P.getJ, boot = P.boot,
  waitFor = P.waitFor, bannerShown = P.bannerShown, popupText = P.popupText, wait = P.wait;
var SIGNED = { tt_syncme: ME, tt_syncacct: { id: ME.id } };   // 这个浏览器上次就是 A，数据也是 A 的
var pass = 0, fail = 0;
function T(name, fn) { return { name: name, fn: fn }; }

var tests = [
  T("离线启动：横幅「离线，恢复后自动同步」，不弹登录，有缓存身份就启动客户端", function (ok) {
    return boot({ store: { tt_syncme: ME }, me: OFFLINE }).then(function (env) {
      ok(env.rec.me === 1, "问了一次 /api/me");
      ok(bannerShown(env) && env.text("#sync-banner") === "离线，恢复后自动同步", "横幅：" + env.text("#sync-banner"));
      ok(env.rec.created.length === 1, "createMeowlySync 被调 1 次，实际 " + env.rec.created.length);
      var opt = env.rec.created[0] || {};
      ok(opt.apiBase === "" && typeof opt.deviceName === "string" && opt.deviceName.length > 0, "apiBase 空串、deviceName：" + opt.deviceName);
      ok(opt.host && ["readKey", "writeKeyFromRemote", "afterRemoteApply", "setStatus"].every(function (f) { return typeof opt.host[f] === "function"; }), "host 四个回调齐全");
      ok(opt.firstSyncMode === "merge", "同一个账号：merge，实际 " + opt.firstSyncMode);
      ok(env.rec.started === 1, "start() 一次");
      ok(env.rec.loginUrl.length === 0, "没去登录页");
      ok(popupText(env) === "", "没有弹窗：" + popupText(env));
      ok(env.text("#acct-login") === "退出登录", "缓存的身份算已登录：" + env.text("#acct-login"));
      ok(getJ(env.store, "tt_syncme").id === ME.id, "缓存的身份留着");
      ok(env.ready >= 1 && env.realErrs().length === 0, "页面起来了、没报错：" + env.realErrs().join(" | "));
      env.close();
    });
  }),

  T("离线、没有缓存身份：只显示离线横幅，不启动客户端，不要求登录", function (ok) {
    return boot({ me: OFFLINE }).then(function (env) {
      ok(bannerShown(env) && env.text("#sync-banner") === "离线，恢复后自动同步", "横幅：" + env.text("#sync-banner"));
      ok(env.rec.created.length === 0, "不启动客户端");
      ok(env.rec.loginUrl.length === 0 && popupText(env) === "", "不要求登录");
      env.close();
    });
  }),

  T("在线未登录：账号按钮「用 Google 登录」，不启动客户端", function (ok) {
    return boot({ me: AUTH }).then(function (env) {
      ok(env.text("#acct-login") === "用 Google 登录", "账号页按钮：" + env.text("#acct-login"));
      ok(env.text("#set-sb-auth") === "用 Google 登录", "云同步页按钮（原来写的是「登录」）：" + env.text("#set-sb-auth"));
      ok(/还没登录/.test(env.text("#set-sb-status")), "状态：" + env.text("#set-sb-status"));
      ok(env.rec.created.length === 0, "不启动客户端");
      ok(!bannerShown(env), "没登录过：不出「登录已过期」横幅");
      ok(popupText(env) === "", "不弹窗");
      env.$("#acct-login").click();
      ok(env.rec.loginUrl.length === 1 && env.rec.loginUrl[0] === "/", "点按钮去登录，带回当前路径：" + JSON.stringify(env.rec.loginUrl));
      ok(env.realErrs().length === 0, "没报错：" + env.realErrs().join(" | "));
      env.close();
    });
  }),

  T("登录过期：横幅「登录已过期 —— 点这里重新登录」，删掉缓存身份，不弹窗", function (ok) {
    return boot({ store: { tt_syncme: ME }, me: AUTH }).then(function (env) {
      ok(bannerShown(env) && env.text("#sync-banner") === "登录已过期 —— 点这里重新登录", "横幅：" + env.text("#sync-banner"));
      ok(env.store.tt_syncme === undefined, "tt_syncme 删掉了");
      ok(env.rec.created.length === 0 && popupText(env) === "", "不启动客户端、不弹窗");
      ok(env.text("#acct-login") === "用 Google 登录", "账号页显示未登录");
      env.$("#sync-banner button").click();
      ok(env.rec.loginUrl.length === 1, "点横幅里的按钮去登录");
      env.close();
    });
  }),

  T("保存云同步键会 notifySaved，保存本机键不会", function (ok) {
    return boot({ me: ok200(ME) }).then(function (env) {
      ok(env.rec.created.length === 1, "登录了：启动客户端");
      ok(env.rec.notified.length === 0, "启动前页面自己存的那些不补通知：" + JSON.stringify(env.rec.notified));
      env.$("#theme-btn").click();                               // 改主题 → save("tt_settings")
      env.$('.rail button[data-tab="food"]').click();            // 换页 → save("tt_tab")（本机键）
      ok(JSON.stringify(env.rec.notified) === JSON.stringify(["tt_settings"]), "只通知 tt_settings：" + JSON.stringify(env.rec.notified));
      ok(env.store.tt_tab === '"food"', "tt_tab 确实存了（只是不通知）：" + env.store.tt_tab);
      ok(getJ(env.store, "tt_syncme").id === ME.id && getJ(env.store, "tt_syncacct").id === ME.id, "记下当前用户和本机数据属于谁");
      ok(env.realErrs().length === 0, "没报错：" + env.realErrs().join(" | "));
      env.close();
    });
  }),

  T("MeowlySync 没加载：页面照常起来，状态「同步模块没加载，先用本机数据」", function (ok) {
    return boot({ noMS: true }).then(function (env) {
      ok(env.text("#set-sb-status") === "同步模块没加载，先用本机数据", "状态：" + env.text("#set-sb-status"));
      ok(env.ready >= 1, "页面初始化走完了（tt-ext-ready）");
      ok(env.realErrs().length === 0, "没报错：" + env.realErrs().join(" | "));
      ok(env.rec.me === 0, "没模块就不问 /api/me");
      env.$("#theme-btn").click();
      ok(env.realErrs().length === 0, "照常能用（改主题不报错）");
      env.close();
    });
  }),

  T("注册了 sw.js", function (ok) {
    return boot({ me: OFFLINE }).then(function (env) {
      ok(env.sw.length === 1, "register 一次，实际 " + env.sw.length);
      ok(env.sw[0] && env.sw[0][0] === "/sw.js" && env.sw[0][1] && env.sw[0][1].scope === "/", "register('/sw.js',{scope:'/'})：" + JSON.stringify(env.sw[0]));
      env.close();
    });
  }),

  T("新站不铺示例数据", function (ok) {
    return boot({ me: AUTH }).then(function (env) {
      var ev = getJ(env.store, "tt_events");
      ok(ev === null || (Array.isArray(ev) && ev.length === 0), "tt_events 为 null 或 []：" + env.store.tt_events);
      var td = getJ(env.store, "tt_todos") || [];
      ok(!td.some(function (t) { return DEMO_TODOS.indexOf(t.title) >= 0; }), "tt_todos 不含示例标题：" + env.store.tt_todos);
      ok(getJ(env.store, "tt_memos") === null && getJ(env.store, "tt_goals") === null, "备忘、目标也不铺");
      env.close();
    });
  }),

  T("新站账号页有「导出旧格式（回滚用）」链接，没有恢复按钮（Task 15）", function (ok) {
    return boot({ me: ok200(ME), waitMs: 600 }).then(function (env) {
      var a = env.$('#rb-card a[href="/api/export/legacy-state"]');
      ok(a && a.getAttribute("download") === "meowly-legacy-state.json" && a.textContent === "导出旧格式（回滚用）", "导出链接");
      ok(env.$("#rb-go") === null && env.$("#rb-file") === null, "没有恢复按钮");
      ok(env.realErrs().length === 0, "没报错：" + env.realErrs().join(" | "));
      env.close();
    });
  }),

  T("新站不加载 Supabase", function (ok) {
    return boot({ me: AUTH, waitMs: 600 }).then(function (env) {
      ok(env.sb.created === 0, "window.supabase.createClient 从未被调，实际 " + env.sb.created);
      env.close();
    });
  }),

  T("旧网址照旧：Supabase 照常起、铺示例数据、不注册 sw.js、不碰 MeowlySync、卡片和横幅都藏着", function (ok) {
    return boot({ url: LEGACY, me: ok200(ME) }).then(function (env) {
      ok(env.sb.created === 1, "Supabase createClient 一次");
      ok(env.sw.length === 0, "不注册 service worker");
      ok(env.rec.me === 0 && env.rec.created.length === 0 && env.rec.apiOpts.length === 0, "MeowlySync 一样都没用");
      var td = getJ(env.store, "tt_todos") || [];
      ok(td.some(function (t) { return DEMO_TODOS.indexOf(t.title) >= 0; }), "新设备照旧铺示例待办");
      ok(env.$("#sess-card") === null && env.$("#sync-banner") === null, "登录的设备卡片、同步横幅根本不建（账号页版面不变）");
      ok(env.$("#set-sb-url").closest(".set-item").style.display === "", "Supabase 网址那一项还在");
      ok(env.realErrs().length === 0, "没报错：" + env.realErrs().join(" | "));
      env.close();
    });
  }),

  T("?solo=1 副屏：不建客户端、不注册 sw.js、不问 /api/me", function (ok) {
    return boot({ url: STAGING + "?solo=1", store: { tt_syncme: ME, tt_syncacct: { id: ME.id } }, me: ok200(ME) }).then(function (env) {
      ok(env.rec.created.length === 0 && env.sw.length === 0 && env.rec.me === 0, "客户端 " + env.rec.created.length + "、sw " + env.sw.length + "、/api/me " + env.rec.me);
      env.close();
    });
  }),

  T("同一个账号：不删同步库，merge 启动", function (ok) {
    return boot({ store: { tt_syncme: ME }, me: ok200(ME) }).then(function (env) {
      ok(env.rec.reset === 0, "不删库");
      ok(env.rec.created[0] && env.rec.created[0].firstSyncMode === "merge", "merge");
      ok(getJ(env.store, "tt_syncacct").id === ME.id && !getJ(env.store, "tt_syncacct").replace, "补记 tt_syncacct");
      env.close();
    });
  }),

  T("这个浏览器第一次登录：合并本机已有的数据（merge），不删库", function (ok) {
    return boot({ me: ok200(ME) }).then(function (env) {
      ok(env.rec.reset === 0 && env.rec.created[0] && env.rec.created[0].firstSyncMode === "merge", "merge");
      env.close();
    });
  }),

  T("换账号做到一半关了：下次打开还是 replace，但不再删库", function (ok) {
    return boot({ store: { tt_syncme: ME2, tt_syncacct: { id: ME2.id, replace: 1 } }, me: ok200(ME2) }).then(function (env) {
      ok(env.rec.reset === 0, "不再删库（删了就把已经拉下来的又丢掉）");
      ok(env.rec.created[0] && env.rec.created[0].firstSyncMode === "replace", "还是 replace");
      env.close();
    });
  }),

  T("登录被拒：提示「这个 Google 账号还没开通 Meowly，请找运维负责人」，去掉网址里的 login 参数", function (ok) {
    return boot({ url: STAGING + "?login=denied&sync=meowly", me: AUTH }).then(function (env) {
      ok(popupText(env).indexOf("这个 Google 账号还没开通 Meowly，请找运维负责人") >= 0, "提示：" + popupText(env));
      ok(env.w.location.search === "?sync=meowly", "login 参数去掉了、别的留着：" + env.w.location.search);
      env.close();
    });
  }),

  // ---- Task 12：日历、记账、共享账本、菜谱分享（整页）----
  T("?gcal=connected：登录后马上续一次日历 token，记下服务器上有授权，设置页说自动续期已开启，参数去掉", function (ok) {
    return boot({ url: STAGING + "?gcal=connected&sync=meowly", store: SIGNED, me: ok200(ME),
      gtok: { ok: true, st: 200, j: { access_token: "gtokNEW", expires_in: 3600 } } }).then(function (env) {
      ok(env.rec.googleToken === 1, "googleToken 一次：" + env.rec.googleToken);
      ok(getJ(env.store, "tt_gcalsrv") === true, "tt_gcalsrv=true");
      ok(getJ(env.store, "tt_gcal") === "1" && (getJ(env.store, "tt_gtok") || {}).t === "gtokNEW", "token 存下（日历马上能用）");
      ok(env.text("#gcal-auto") === "✅ 自动续期已开启 —— 授权存在 Meowly 服务器上，过期会自动续", "设置页：" + env.text("#gcal-auto"));
      ok(env.w.location.search === "?sync=meowly", "gcal 参数去掉、别的留着：" + env.w.location.search);
      ok(popupText(env) === "", "不弹窗：" + popupText(env));
      ok(env.realErrs().length === 0, "没报错：" + env.realErrs().join(" | "));
      env.close();
    });
  }),

  T("?gcal=error&reason=access_denied：说原因，参数去掉", function (ok) {
    return boot({ url: STAGING + "?gcal=error&reason=access_denied", store: SIGNED, me: ok200(ME) }).then(function (env) {
      ok(popupText(env).indexOf("连接 Google 日历没成功") >= 0, "提示：" + popupText(env));
      ok(env.w.location.search === "", "gcal、reason 都去掉：" + env.w.location.search);
      env.close();
    });
  }),

  T("登录后续一次日历 token（和旧驱动开页面时一样）；服务器上没授权 → 设置页说还没授权，点连接去 Google", function (ok) {
    return boot({ store: Object.assign({ tt_gcalsrv: true }, SIGNED), me: ok200(ME) }).then(function (env) {
      ok(env.rec.googleToken === 1, "googleToken 一次：" + env.rec.googleToken);
      ok(getJ(env.store, "tt_gcalsrv") === false, "404：记下服务器上没授权");
      ok(env.text("#gcal-auto") === "⚠️ 还没授权日历：点右边「连接 Google Calendar」授权一次", "设置页：" + env.text("#gcal-auto"));
      ok(env.text("#gcal-connect") === "连接 Google Calendar", "按钮：" + env.text("#gcal-connect"));
      ok(env.text("#gcal-status") === "已登录 a@example.test，日历还没授权", "状态：" + env.text("#gcal-status"));
      env.$("#gcal-connect").click();
      return wait(30).then(function () {
        ok(env.rec.googleConnect === 1, "googleConnect 一次");
        ok(env.navigations() === 1, "跳去 Google 授权页");
        env.close();
      });
    });
  }),

  T("离线启动不问日历 token", function (ok) {
    return boot({ store: Object.assign({ tt_gcal: "1", tt_gtok: { t: "old", exp: Date.now() - 1000 } }, SIGNED), me: OFFLINE }).then(function (env) {
      ok(env.rec.googleToken === 0, "googleToken 0 次：" + env.rec.googleToken);
      ok(env.text("#gcal-status") === "已登录 a@example.test，日历还没授权", "日历设置页显示已登录（缓存的身份）：" + env.text("#gcal-status"));
      env.close();
    });
  }),

  T("记账页（账本的可编辑成员）：🔄 同步 → 同步一轮，不调 Akahu", function (ok) {
    return boot({ store: Object.assign({ tt_mncfg: { since: "2026-12-01" }, tt_syncspaces: [{ id: "l", kind: "ledger", role: "editor", name: "家庭账本" }] }, SIGNED),
      me: ok200(ME) }).then(function (env) {
      env.$('.rail button[data-tab="money"]').click();
      env.$("#mn-sync").click();
      return wait(30).then(function () {
        ok(env.rec.pulls === 1, "pullNow 一次：" + env.rec.pulls);
        ok(env.rec.akahu.length === 0, "不调 Akahu");
        ok(/^银行流水由 .+ 那边同步 —— 这里拉的是共享账本里最新的。$/.test(env.text("#mn-status")), "状态：" + env.text("#mn-status"));
        ok(env.realErrs().length === 0, "没报错：" + env.realErrs().join(" | "));
        env.close();
      });
    });
  }),

  T("记账页（自己的账）：🔄 同步 → Akahu 收到 {start}（对象），新流水记进来", function (ok) {
    var txn = { id: "akahu_t1", acct: "acc1", cur: "NZD", date: "2026-12-05T00:00:00.000Z", desc: "COFFEE", amt: -4.5, type: "EFTPOS",
      merchant: "Test Cafe", acat: "", agrp: "", ref: "" };
    return boot({ store: Object.assign({ tt_mncfg: { since: "2026-12-01" } }, SIGNED), me: ok200(ME),
      akahu: { ok: true, j: { accounts: [], txns: [txn], start: "2026-12-01T00:00:00Z", truncated: false, at: "2026-12-12T00:00:00.000Z" } } }).then(function (env) {
      env.$('.rail button[data-tab="money"]').click();
      env.$("#mn-sync").click();
      return wait(30).then(function () {
        ok(env.rec.akahu.length === 1 && JSON.stringify(env.rec.akahu[0]) === '{"start":"2026-12-01T00:00:00Z"}', "akahuTransactions({start})：" + JSON.stringify(env.rec.akahu));
        ok(/^同步完成：新增 1 笔/.test(env.text("#mn-status")), "状态：" + env.text("#mn-status"));
        ok((getJ(env.store, "tt_txns") || []).some(function (t) { return t.id === "akahu_t1" && t.src === "akahu"; }), "流水存下");
        ok(env.realErrs().length === 0, "没报错：" + env.realErrs().join(" | "));
        env.close();
      });
    });
  }),

  T("记账页：Akahu 出错说中文（not_owner 说服务器上的 AKAHU_OWNER_EMAIL，不提 Edge Function）", function (ok) {
    return boot({ store: Object.assign({ tt_mncfg: { since: "2026-12-01" } }, SIGNED), me: ok200(ME), akahu: { ok: false, j: { error: "not_owner" } } }).then(function (env) {
      env.$('.rail button[data-tab="money"]').click();
      env.$("#mn-sync").click();
      return wait(30).then(function () {
        var t = env.text("#mn-status");
        ok(/AKAHU_OWNER_EMAIL/.test(t) && !/AKAHU_OWNER_UID|AKAHU\.md|Edge Function|Supabase/.test(t), "状态：" + t);
        ok(env.$("#mn-status").classList.contains("err"), "标红");
        env.close();
      });
    });
  }),

  T("记账页 👥 共享：账本窗口列出成员，所有者加人用 editor，看看谁做了啥", function (ok) {
    var members = { ok: true, status: 200, data: { members: [{ userId: ME.id, email: ME.email, name: "A", role: "owner" },
      { userId: ME2.id, email: ME2.email, name: "B", role: "editor" }], invites: [] } };
    var history = { ok: true, status: 200, data: { entries: [{ collection: "txns", id: "t1", rev: 1, deleted: false,
      data: { d: "2026-12-01", amt: -4.5, cur: "NZD", merchant: "Test Cafe" }, updatedAt: "2026-12-10T09:30:00.000Z", updatedBy: ME2.id }] } };
    return boot({ store: Object.assign({ tt_syncspaces: [{ id: "l", kind: "ledger", role: "owner", name: "家庭账本" }] }, SIGNED), me: ok200(ME),
      members: members, history: history }).then(function (env) {
      env.$('.rail button[data-tab="money"]').click();
      env.$("#mn-share").click();
      return wait(30).then(function () {
        var body = env.$("#wbtool-body");
        ok(env.$("#wbtool-overlay").classList.contains("on") && env.text("#wbtool-title") === "共享账本", "开了「共享账本」窗口");
        ok(body.textContent.indexOf("你的角色：所有者") >= 0 && body.textContent.indexOf("B · b@example.test · 可编辑") >= 0, "名单：" + body.textContent.slice(0, 300));
        ok(JSON.stringify(env.rec.members) === '["l"]', "读了账本的名单");
        body.querySelector("#msp-email").value = "c@example.test";
        body.querySelector('[data-msp="inv"]').click();
        return wait(30);
      }).then(function () {
        ok(JSON.stringify(env.rec.invite) === '[["l","c@example.test","editor"]]', "invite：" + JSON.stringify(env.rec.invite));
        ok(env.$("#wbtool-body").textContent.indexOf("c@example.test · 等对方登录") >= 0, "名单里有这个邀请");
        env.$("#wbtool-body").querySelector('[data-msp="hist"]').click();
        return wait(30);
      }).then(function () {
        ok(JSON.stringify(env.rec.history) === '[["l",{"limit":200}]]', "history：" + JSON.stringify(env.rec.history));
        ok(/ · B · 记了 2026-12-01 · -4\.50 NZD · Test Cafe/.test(env.$("#wbtool-body").textContent), "历史：" + env.$("#wbtool-body").textContent.slice(-200));
        ok(env.$("#mn-led").hidden, "旧的共享账本横幅不出来");
        ok(env.realErrs().length === 0, "没报错：" + env.realErrs().join(" | "));
        env.close();
      });
    });
  }),

  T("菜谱 → 👥 分享：卡片列出能看的人，加人用 viewer；整页不提 Supabase / SQL；看看别人分享了什么 = 同步一轮", function (ok) {
    var members = { ok: true, status: 200, data: { members: [{ userId: ME.id, email: ME.email, name: "A", role: "owner" },
      { userId: ME2.id, email: ME2.email, name: "B", role: "viewer" }], invites: [] } };
    return boot({ store: Object.assign({ tt_syncspaces: [{ id: "r", kind: "recipes", role: "owner", name: "A 的菜谱" }] }, SIGNED), me: ok200(ME),
      members: members }).then(function (env) {
      env.$('.rail button[data-tab="food"]').click();
      env.$('#food-tabs button[data-ft="share"]').click();
      return wait(30).then(function () {
        var fb = env.$("#food-body");
        ok(fb.textContent.indexOf("「A 的菜谱」") >= 0 && fb.textContent.indexOf("能看的人") >= 0 && fb.textContent.indexOf("B · b@example.test · 只能看") >= 0,
          "卡片：" + fb.textContent.slice(0, 300));
        ok(!/Supabase|SQL|allow_users/.test(fb.textContent), "整个分享页都不提 Supabase / SQL / allow_users");
        ok(!env.$("#sh-sqlbtn") && !env.$("#sh-on") && !env.$("#sh-push"), "没有 SQL 按钮、旧开关、立即上传");
        ok(!!env.$("#gh-token"), "GitHub 公共菜谱卡片还在");
        fb.querySelector("#msp-email").value = "c@example.test";
        fb.querySelector('[data-msp="inv"]').click();
        return wait(30);
      }).then(function () {
        ok(JSON.stringify(env.rec.invite) === '[["r","c@example.test","viewer"]]', "invite：" + JSON.stringify(env.rec.invite));
        ok(env.$("#food-body").textContent.indexOf("c@example.test · 等对方登录") >= 0, "名单重画");
        var p0 = env.rec.pulls;
        env.$("#sh-pull").click();
        return wait(30).then(function () {
          ok(env.rec.pulls === p0 + 1, "看看别人分享了什么：pullNow 一次");
          ok(env.realErrs().length === 0, "没报错：" + env.realErrs().join(" | "));
          env.close();
        });
      });
    });
  }),

  T("旧网址照旧：菜谱分享页有旧开关和 SQL 卡片、共享账本窗口是旧的、日历设置说 Supabase 那套", function (ok) {
    return boot({ url: LEGACY, me: ok200(ME) }).then(function (env) {
      ok(env.text("#gcal-auto") === "⚠️ 自动续期没开：现在每次授权只管 1 小时，过期要手动点一次。点右边开启。", "日历：" + env.text("#gcal-auto"));
      env.$('.rail button[data-tab="food"]').click();
      env.$('#food-tabs button[data-ft="share"]').click();
      ok(!!env.$("#sh-on") && !!env.$("#sh-sqlbtn") && !env.$("#food-body [data-msp]"), "旧的分享卡片");
      ok(/不占 Supabase 额度/.test(env.$("#food-body").textContent), "GitHub 卡片原文");
      env.$('.rail button[data-tab="money"]').click();
      env.$("#mn-share").click();
      ok(env.text("#wbtool-body").indexOf("要先登录：设置 → 👤 账号 → 用 Google 登录。") >= 0 && !env.$("#wbtool-body [data-msp]"), "旧的账本窗口：" + env.text("#wbtool-body"));
      ok(env.rec.members.length === 0 && env.rec.googleToken === 0 && env.rec.apiOpts.length === 0, "MeowlySync 一样都没用");
      ok(env.realErrs().length === 0, "没报错：" + env.realErrs().join(" | "));
      env.close();
    });
  })
];

// ---- 真构建的同步模块（有才测）----
var realTests = [
  T("真同步模块：页面用到的接口和文案都在", function (ok) {
    var ctx = { console: console };
    vm.createContext(ctx);
    vm.runInContext(fs.readFileSync(BUNDLE, "utf8"), ctx);
    var M = ctx.MeowlySync;
    ok(M && ["createMeowlySync", "createApi", "resetSyncStore"].every(function (f) { return typeof M[f] === "function"; }), "createMeowlySync / createApi / resetSyncStore");
    ok(M && M.STATUS && M.STATUS.offline === "离线，恢复后自动同步", "STATUS.offline 和页面的横幅文案一致");
    ok(M && M.STATUS && typeof M.STATUS.authExpired === "string" && M.STATUS.authExpired.length > 0, "STATUS.authExpired");
    ok(M && M.STATUS && typeof M.STATUS.syncing === "string" && M.STATUS.syncing.length > 0, "STATUS.syncing（离线横幅靠它不在重试时闪）");
    var api = M.createApi({ apiBase: "" });
    ok(["me", "loginUrl", "logout", "sessions", "deleteSession"].every(function (f) { return typeof api[f] === "function"; }), "api 的五个方法");
    ok(api.loginUrl("/?a=1") === "/auth/google/start?returnTo=%2F%3Fa%3D1", "loginUrl：" + api.loginUrl("/?a=1"));
    return Promise.resolve();
  }),

  T("真同步模块整页启动：/api/me → 建客户端 → 状态栏显示客户端给的状态", function (ok) {
    var reqs = [];
    var fetch = function (url, init) {
      reqs.push({ url: String(url), method: (init && init.method) || "GET", cred: init && init.credentials });
      if (String(url) === "/api/me") {
        return Promise.resolve(new Response(JSON.stringify(ME), { status: 200, headers: { "content-type": "application/json" } }));
      }
      return new Promise(function () { });
    };
    return boot({ real: true, fetch: fetch, waitMs: 400 }).then(function (env) {
      var me = reqs.filter(function (r) { return r.url === "/api/me"; });
      ok(me.length === 1 && me[0].method === "GET" && me[0].cred === "same-origin", "GET /api/me 一次，带 cookie：" + JSON.stringify(me));
      ok(getJ(env.store, "tt_syncme") && getJ(env.store, "tt_syncme").id === ME.id, "记下当前用户");
      // jsdom 没有能用的 IndexedDB → 客户端说同步关了（这句是客户端经 host.setStatus 给的）
      ok(env.text("#set-sb-status") === env.w.MeowlySync.STATUS.noIdb, "状态栏：" + env.text("#set-sb-status"));
      ok(env.text("#acct-login") === "退出登录", "账号页：已登录");
      ok(env.realErrs().length === 0, "没报错：" + env.realErrs().join(" | "));
      env.close();
    });
  })
];

// Task 12：真同步模块的 createApi 打到对的接口、回应形状和页面对得上（假服务器按 P1a 的真回应格式回）
realTests.push(T("真同步模块：日历 token、Akahu、共享账本名单和历史、词典文件打到对的接口", function (ok) {
  var reqs = [];
  var J = function (status, body) { return Promise.resolve(new Response(JSON.stringify(body), { status: status, headers: { "content-type": "application/json" } })); };
  var members = { members: [{ userId: ME.id, email: ME.email, name: "A", role: "owner" }, { userId: ME2.id, email: ME2.email, name: "B", role: "editor" }], invites: [] };
  var entries = [{ collection: "txns", id: "t1", rev: 1, deleted: false, data: { d: "2026-12-01", amt: -4.5, cur: "NZD", merchant: "Test Cafe" },
    updatedAt: "2026-12-10T09:30:00.000Z", updatedBy: ME2.id }];
  var txn = { id: "akahu_t1", acct: "acc1", cur: "NZD", date: "2026-12-05T00:00:00.000Z", desc: "COFFEE", amt: -4.5, type: "EFTPOS",
    merchant: "Test Cafe", acat: "", agrp: "", ref: "" };
  var fetch = function (url, init) {
    var u = String(url), m = (init && init.method) || "GET";
    reqs.push({ url: u, method: m, meowly: !!(init && init.headers && (init.headers["X-Meowly"] || (init.headers.get && init.headers.get("X-Meowly")))) });
    if (u === "/api/me") return J(200, ME);
    if (u === "/api/google/calendar/token") return J(404, { error: "no_refresh_token" });
    if (u.indexOf("/api/akahu/transactions") === 0) return J(200, { accounts: [], txns: [txn], start: "2026-12-01T00:00:00Z", truncated: false, at: "2026-12-12T00:00:00.000Z" });
    if (u === "/api/spaces/l/members") return J(200, members);
    if (u.indexOf("/api/spaces/l/history") === 0) return J(200, { entries: entries });
    if (u === "/api/files/dict") return J(200, { files: [{ name: "oald.tsv.gz", size: 1048576, updatedAt: "2026-12-01T00:00:00.000Z" }] });
    return new Promise(function () { });
  };
  return boot({ real: true, fetch: fetch, waitMs: 400,
    store: { tt_syncme: ME, tt_syncacct: { id: ME.id }, tt_gcalsrv: true, tt_mncfg: { since: "2026-12-01" },
      tt_syncspaces: [{ id: "l", kind: "ledger", role: "owner", name: "家庭账本" }] } }).then(function (env) {
    var tok = reqs.filter(function (r) { return r.url === "/api/google/calendar/token"; });
    ok(tok.length === 1 && tok[0].method === "POST" && tok[0].meowly, "登录后 POST /api/google/calendar/token 一次（带 X-Meowly）：" + JSON.stringify(tok));
    ok(getJ(env.store, "tt_gcalsrv") === false, "404 → tt_gcalsrv=false");
    env.$('.rail button[data-tab="money"]').click();
    env.$("#mn-sync").click();
    return P.waitFor(function () { return /同步完成/.test(env.text("#mn-status")); }, 2000).then(function () {
      var ak = reqs.filter(function (r) { return r.url.indexOf("/api/akahu/transactions") === 0; });
      ok(ak.length === 1 && ak[0].method === "GET" && ak[0].url === "/api/akahu/transactions?start=2026-12-01T00%3A00%3A00Z", "GET /api/akahu/transactions?start=…：" + JSON.stringify(ak));
      ok(/^同步完成：新增 1 笔/.test(env.text("#mn-status")), "记账状态：" + env.text("#mn-status"));
      env.$("#mn-share").click();
      return P.waitFor(function () { return env.text("#wbtool-body").indexOf("B · b@example.test") >= 0; }, 2000);
    }).then(function () {
      ok(env.text("#wbtool-body").indexOf("B · b@example.test · 可编辑") >= 0, "名单：" + env.text("#wbtool-body").slice(0, 200));
      env.$('#wbtool-body [data-msp="hist"]').click();
      return P.waitFor(function () { return env.text("#wbtool-body").indexOf("Test Cafe") >= 0; }, 2000);
    }).then(function () {
      ok(reqs.some(function (r) { return r.url === "/api/spaces/l/history?limit=200" && r.method === "GET"; }), "GET /api/spaces/l/history?limit=200");
      ok(/ · B · 记了 2026-12-01 · -4\.50 NZD · Test Cafe/.test(env.text("#wbtool-body")), "历史：" + env.text("#wbtool-body").slice(-120));
      // cloudStore(bucket) 在 meowly 下就是 meowlyApi().storage(bucket)（test-syncdrv 验过）：这里核对真外壳的形状和旧页面读的字段一样
      return env.w.MeowlySync.createApi({ apiBase: "" }).storage("dict").list("", { limit: 100 });
    }).then(function (ls) {
      ok(ls && !ls.error && ls.data.length === 1 && ls.data[0].name === "oald.tsv.gz" && ls.data[0].metadata.size === 1048576 &&
        ls.data[0].updated_at === "2026-12-01T00:00:00.000Z", "词典列表的形状和旧页面读的一样（name、metadata.size、updated_at）：" + JSON.stringify(ls));
      return env.w.MeowlySync.createApi({ apiBase: "" }).storage("recaudio").createSignedUrl(ME.id + "/rabc123", 21600);
    }).then(function (su) {
      ok(su && su.data && su.data.signedUrl === "/api/files/audio/rabc123", "录音地址：/api/files/audio/<录音id>：" + JSON.stringify(su));
      ok(env.realErrs().length === 0, "没报错：" + env.realErrs().join(" | "));
      env.close();
    });
  });
}));

// Task 12 修正：「收回本机」用真同步模块的存储外壳。服务器回门禁 / 报错页 / 登录过期 / 没有这个文件时什么都不存、不发 DELETE、说原因
realTests.push(T("真同步模块：收回本机遇到 502 HTML / 403 HTML / 401 / 404 / 200 HTML → 不存不删；200 音频 → 存好再删", function (ok) {
  var src = html.split("\n");
  var at = function (pat, from) { for (var i = from || 0; i < src.length; i++) if (src[i].indexOf(pat) >= 0) return i; throw new Error("找不到：" + pat); };
  var b0 = at("// ==== syncdrv:begin ===="), b1 = at("// ==== syncdrv:end ====", b0);
  var BLOCK = src.slice(b0, b1 + 1).join("\n");
  var l0 = at('  var LT_BUCKET="recaudio";'), l1 = at("  // ================= 播放引擎 =================", l0);
  var m0 = at("  async function ltMoveAudio(to){"), m1 = at("  async function ltDropAudio(){", m0);
  var LT = src.slice(l0, l1).join("\n") + "\n" + src.slice(m0, m1).join("\n");
  var bundle = fs.readFileSync(BUNDLE, "utf8");
  var J = function (st, o) { return [st, JSON.stringify(o), "application/json"]; };
  function run(reply) {
    var calls = [];
    var ctx = { console: console, URL: URL, Blob: Blob, Response: Response, Headers: Headers, AbortController: AbortController,
      setTimeout: setTimeout, clearTimeout: clearTimeout, URLSearchParams: URLSearchParams, SOLO: true, SYNC_KIND: "meowly",
      fetch: function (u, init) {
        var m = (init && init.method) || "GET";
        calls.push(m + " " + u);
        if (m === "DELETE") return Promise.resolve(new Response(null, { status: 204 }));
        return Promise.resolve(new Response(reply[1], { status: reply[0], headers: { "content-type": reply[2] } }));
      } };
    vm.createContext(ctx);
    vm.runInContext(bundle, ctx);
    ctx.window = { MeowlySync: ctx.MeowlySync, addEventListener: function () { } };
    vm.runInContext(BLOCK, ctx);
    ctx.meowlyMe = { id: ME.id, email: ME.email, name: "A" };
    ctx.alerts = []; ctx.notes = []; ctx.stored = null; ctx.saved = 0;
    vm.runInContext("var ltCur={id:'rabc123',cloud:'" + ME.id + "/rabc123'};" +
      "function recGet(){return Promise.resolve(null);}function recPut(id,b){stored={id:id,type:b.type,size:b.size};return Promise.resolve();}" +
      "function ttAlert(m){alerts.push(m);return Promise.resolve();}function ltNote(m){notes.push(m);}function ltProg(){}" +
      "function saveRecs(){saved++;}function ltRenderSetPanels(){}function ltRenderList(){}\n" + LT, ctx);
    return vm.runInContext("ltMoveAudio('local')", ctx).then(function () {
      return { calls: calls, stored: ctx.stored, cloud: vm.runInContext("ltCur.cloud", ctx), alerts: ctx.alerts, notes: ctx.notes, saved: ctx.saved };
    });
  }
  var bad = [
    [[502, "<html>Bad gateway (Cloudflare)</html>", "text/html"], "离线，恢复后自动同步"],
    [[403, "<html>Cloudflare Access</html>", "text/html"], "门禁"],
    [J(401, { error: { code: "unauthenticated", message: "请先登录" } }), "请先登录"],
    [J(404, { error: { code: "not_found", message: "文件不存在" } }), "文件不存在"],
    [[200, "<html>not audio</html>", "text/html"], "不像音频"]
  ];
  return bad.reduce(function (p, c) {
    return p.then(function () {
      return run(c[0]).then(function (r) {
        var tag = c[0][0] + " " + c[0][2];
        ok(JSON.stringify(r.calls) === JSON.stringify(["GET /api/files/audio/rabc123"]), tag + "：只 GET，没有 DELETE：" + JSON.stringify(r.calls));
        ok(r.stored === null && r.cloud === ME.id + "/rabc123" && r.saved === 0, tag + "：没存、记录还指着云端");
        ok(r.alerts.length === 1 && r.alerts[0].indexOf("收回失败：") === 0 && r.alerts[0].indexOf(c[1]) >= 0 && r.alerts[0].indexOf("HTTP") < 0,
          tag + "：说中文原因：" + r.alerts[0]);
      });
    });
  }, Promise.resolve()).then(function () {
    return run([200, new Uint8Array([73, 68, 51, 4, 0, 0, 1, 2]), "audio/mpeg"]).then(function (r) {
      ok(JSON.stringify(r.calls) === JSON.stringify(["GET /api/files/audio/rabc123", "DELETE /api/files/audio/rabc123"]), "200 音频：先取再删：" + JSON.stringify(r.calls));
      ok(r.stored && r.stored.id === "rabc123" && r.stored.size === 8 && r.stored.type === "audio/mpeg" && r.cloud === null && r.saved === 1, "存好了、记录改成本机：" + JSON.stringify(r.stored));
      ok(r.notes.indexOf("收回本机了，云端那份已经删掉。") >= 0 && r.alerts.length === 0, "说收回了");
    });
  });
}));

// Task 13：真同步模块 + 页面的搬家卡片（syncdrv 块原样切出来）走一遍：旧网站上传 → 新网站恢复
var FAKE_IDB = null;
try { FAKE_IDB = require(P.path.join(__dirname, "..", "..", "client-sync", "node_modules", "fake-indexeddb")).IDBFactory; } catch (e) { FAKE_IDB = null; }
// 假搬家服务器（规则同 server/src/move/**：码用一次、按 (db,store,key) 去重、收尾条数要对上）
function moveServer() {
  var S = { bundles: [], reqs: [], codes: { AB12CD34: 1 } };
  var J = function (st, o) { return Promise.resolve(new Response(JSON.stringify(o), { status: st, headers: { "content-type": "application/json" } })); };
  var uuid = function (n) { return "00000000-0000-4000-8000-" + String(n).padStart(12, "0"); };
  S.fetch = function (url, init) {
    init = init || {};
    var u = String(url), m = init.method || "GET", body = init.body, h = new Headers(init.headers);
    S.reqs.push({ url: u, method: m, cred: init.credentials, mode: init.mode, headers: Array.from(h.keys()).sort().join(","), form: body instanceof FormData });
    if (u.slice(-16) === "/api/move/upload") {
      if (body instanceof FormData) {
        var b = S.bundles.filter(function (x) { return x.id === body.get("bundleId") && x.token === body.get("uploadToken"); })[0];
        if (!b) return J(401, { error: { code: "upload_invalid", message: "x" } });
        var e = JSON.parse(body.get("entry")), same = b.entries.filter(function (x) { return x.db === e.db && x.store === e.store && JSON.stringify(x.key) === JSON.stringify(e.key); })[0];
        if (same) return J(200, { entryId: same.entryId });
        var blobs = []; for (var i = 0; body.has("blob" + i); i++) blobs.push(body.get("blob" + i));
        var ent = { entryId: uuid(100 + S.bundles.length * 50 + b.entries.length), db: e.db, store: e.store, key: e.key, json: JSON.parse(JSON.stringify(e.json)), blobs: blobs };
        b.entries.push(ent);
        return J(200, { entryId: ent.entryId });
      }
      var o = JSON.parse(body);
      if (o.done) { var d = S.bundles.filter(function (x) { return x.id === o.bundleId; })[0]; d.completedAt = "2026-12-12T01:05:00.000Z"; return J(200, { ok: true }); }
      var code = String(o.code).replace(/-/g, "");
      if (!S.codes[code]) return J(401, { error: { code: "code_invalid", message: "搬家码无效或已过期" } });
      delete S.codes[code];
      var nb = { id: uuid(S.bundles.length + 1), token: new Array(44).join("t"), deviceLabel: o.deviceLabel, localKeys: o.localKeys, entries: [],
        createdAt: "2026-12-12T01:00:00.000Z", completedAt: null, restoredAt: null };
      S.bundles.push(nb);
      return J(200, { bundleId: nb.id, uploadToken: nb.token });
    }
    if (u === "/api/move/bundle") return J(200, { bundles: S.bundles.map(function (b) {
      return { id: b.id, deviceLabel: b.deviceLabel, createdAt: b.createdAt, completedAt: b.completedAt, restoredAt: b.restoredAt,
        keyCount: Object.keys(b.localKeys).length, entries: b.entries.map(function (x) { return { entryId: x.entryId, db: x.db, store: x.store, size: 1 }; }) };
    }) });
    var mm = /^\/api\/move\/bundle\/([^/]+)\/(keys|restored|entry\/([^/]+)(?:\/blob\/(\d+))?)$/.exec(u);
    var bb = mm && S.bundles.filter(function (x) { return x.id === mm[1]; })[0];
    if (!bb) return J(404, { error: { code: "not_found", message: "找不到" } });
    if (mm[2] === "keys") return J(200, { localKeys: bb.localKeys });
    if (mm[2] === "restored") { bb.restoredAt = "2026-12-12T02:00:00.000Z"; return Promise.resolve(new Response(null, { status: 204 })); }
    var en = bb.entries.filter(function (x) { return x.entryId === mm[3]; })[0];
    if (mm[4] === undefined) return J(200, { db: en.db, store: en.store, key: en.key, json: en.json, blobCount: en.blobs.length });
    var bl = en.blobs[+mm[4]];
    return Promise.resolve(new Response(bl, { status: 200, headers: { "content-type": bl.type || "application/octet-stream" } }));
  };
  return S;
}
function idbDo(idb, fn) {
  return new Promise(function (res, rej) { var r = idb.open(fn.db, fn.v); r.onupgradeneeded = function () { (fn.up || function () { })(r.result); };
    r.onsuccess = function () { var db = r.result; Promise.resolve(fn.run(db)).then(function (x) { db.close(); res(x); }, rej); }; r.onerror = function () { rej(r.error); }; });
}
function idbAll(db, store) { return new Promise(function (res) { var q = db.transaction(store, "readonly").objectStore(store).getAll(); q.onsuccess = function () { res(q.result); }; }); }
// 一台设备：真同步模块 + syncdrv 块 + 账号页 jsdom；o.kind legacy / meowly
function moveDevice(o) {
  var src = html.split("\n");
  var at = function (pat, from) { for (var i = from || 0; i < src.length; i++) if (src[i].indexOf(pat) >= 0) return i; throw new Error("找不到：" + pat); };
  var b0 = at("// ==== syncdrv:begin ===="), b1 = at("// ==== syncdrv:end ====", b0);
  // 和页面一样：账号页里只有登录那一块，搬家卡片由 JS 建
  var dom = new (require("jsdom").JSDOM)('<!DOCTYPE html><div class="set-pane" data-pane="account"><div class="set-item"></div></div><div id="set-sb-status"></div>');
  var store = o.store || {}, reloads = { n: 0 };
  var LS = { get length() { return Object.keys(store).length; }, key: function (i) { return Object.keys(store)[i]; },
    getItem: function (k) { return Object.prototype.hasOwnProperty.call(store, k) ? store[k] : null; },
    setItem: function (k, v) { store[k] = String(v); }, removeItem: function (k) { delete store[k]; } };
  var ctx = { console: { log: console.log, error: function () { } }, URL: URL, Blob: Blob, File: File, FormData: FormData, Response: Response, Headers: Headers,
    AbortController: AbortController, TextEncoder: TextEncoder, DOMException: DOMException, setTimeout: setTimeout, clearTimeout: clearTimeout,
    URLSearchParams: URLSearchParams, fetch: o.fetch, document: dom.window.document, navigator: { userAgent: "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36" },
    // 旧网站切换日前只有 ?move=1（演练）才有搬家卡片
    location: { hostname: o.kind === "legacy" ? "kathychen47.github.io" : "meowly-staging.goalong.nz", pathname: "/", search: o.kind === "legacy" ? "?move=1" : "", hash: "", reload: function () { reloads.n++; } },
    SOLO: true, SYNC_KIND: o.kind, LEGACY_READONLY: false, LS: LS, lsWarn: function () { }, CLOUD_KEYS: P.CLOUD_KEYS,
    ttAlert: function () { return Promise.resolve(); } };
  vm.createContext(ctx);
  vm.runInContext(fs.readFileSync(BUNDLE, "utf8"), ctx);
  ctx.window = { MeowlySync: ctx.MeowlySync, indexedDB: o.idb, addEventListener: function () { } };
  vm.runInContext(src[at("  function esc(s){")] + "\n" + src.slice(b0, b1 + 1).join("\n"), ctx);
  return { ctx: ctx, doc: dom.window.document, store: store, reloads: reloads, close: function () { dom.window.close(); } };
}
if (FAKE_IDB) realTests.push(T("真同步模块 + 搬家卡片：旧网站上传（跨域、不带 cookie）→ 新网站恢复（本机键、书、录音），云同步键和密钥不搬", function (ok) {
  var S = moveServer(), oldIdb = new FAKE_IDB(), newIdb = new FAKE_IDB();
  var books = { db: "ttbooks", v: 3, up: function (db) { ["meta", "blob"].forEach(function (s) { db.createObjectStore(s, { keyPath: "id" }); });
    db.createObjectStore("trans", { keyPath: "k" }); db.createObjectStore("fs", { keyPath: "k" }); } };
  return idbDo(oldIdb, { db: books.db, v: books.v, up: books.up, run: function (db) {
    return new Promise(function (res) { var tx = db.transaction(["meta", "blob", "fs"], "readwrite");
      tx.objectStore("meta").put({ id: "b1", name: "小王子", type: "pdf" }); tx.objectStore("blob").put({ id: "b1", blob: new Blob(["%PDF 小王子"], { type: "application/pdf" }) });
      tx.objectStore("fs").put({ k: "bookdir", h: { kind: "directory" } }); tx.oncomplete = res; }); } }).then(function () {
    var dev = moveDevice({ kind: "legacy", fetch: S.fetch, idb: oldIdb,
      store: { tt_tab: '"read"', tt_zoom: "1.2", tt_apikey: '"AIza-secret"', tt_events: "[]", tt_syncme: '{"id":"x"}', tt_ledger: "{}" } });
    dev.ctx.moveCardRender();
    dev.doc.getElementById("move-code").value = " s-ab12-cd34 ";
    dev.doc.getElementById("move-go").click();
    return P.waitFor(function () { return /完成|没成功/.test(dev.doc.getElementById("move-msg").textContent); }, 3000).then(function () {
      ok(dev.doc.getElementById("move-msg").textContent === "搬家完成 ✓ 回到新网站，点「恢复到这台设备」", "旧网站：完成：" + dev.doc.getElementById("move-msg").textContent);
      ok(S.reqs.every(function (r) { return r.url === "https://meowly-staging.goalong.nz/api/move/upload" && r.method === "POST" && r.cred === "omit" && r.mode === "cors"; }),
        "S- 的码 → staging；POST、credentials:omit、mode:cors：" + JSON.stringify(S.reqs[0]));
      ok(S.reqs.every(function (r) { return r.headers === (r.form ? "x-meowly" : "content-type,x-meowly"); }), "请求头只有 CORS 放行的 content-type、x-meowly：" + S.reqs.map(function (r) { return r.headers; }).join(" | "));
      ok(S.reqs.length === 4 && S.reqs[1].form && S.reqs[2].form, "开包、两条（书的信息、书；fs 句柄不搬）、收尾：" + S.reqs.length);
      var b = S.bundles[0] || { localKeys: {} };
      ok(JSON.stringify(b.localKeys) === JSON.stringify({ tt_tab: '"read"', tt_zoom: "1.2" }), "只传本机键（云同步键、密钥、簿记都不传）：" + JSON.stringify(b.localKeys));
      ok(b.deviceLabel === "Mac · Chrome", "设备名：" + b.deviceLabel);
      ok(b.completedAt !== null, "收尾了");
      dev.close();
      var nd = moveDevice({ kind: "meowly", fetch: S.fetch, idb: newIdb, store: { tt_events: '[{"id":"cloud"}]' } });
      nd.ctx.meowlyMe = { id: ME.id, email: ME.email, name: "A" };
      return Promise.resolve(nd.ctx.moveCardRender()).then(function () {
        var btn = nd.doc.querySelector('[data-move-restore="' + b.id + '"]');
        ok(!!btn, "新网站：已搬家的设备里有恢复按钮");
        if (btn) btn.click();
        return P.waitFor(function () { return nd.reloads.n > 0 || /没成功/.test(nd.doc.getElementById("move-msg").textContent); }, 3000);
      }).then(function () {
        ok(nd.reloads.n === 1, "恢复完重新载入：" + nd.doc.getElementById("move-msg").textContent);
        ok(nd.store.tt_tab === '"read"' && nd.store.tt_zoom === "1.2" && nd.store.tt_events === '[{"id":"cloud"}]' && !("tt_apikey" in nd.store), "本机键写回，云同步键没被盖");
        ok(JSON.parse(nd.store.tt_moved || "{}").bundleId === b.id, "tt_moved");
        ok(b.restoredAt !== null, "服务器上标记已恢复");
        return idbDo(newIdb, { db: "ttbooks", run: function (db) {
          return Promise.all([idbAll(db, "meta"), idbAll(db, "blob"), Promise.resolve(Array.prototype.slice.call(db.objectStoreNames)), Promise.resolve(db.version)]); } });
      }).then(function (r) {
        ok(r[3] === 3 && r[2].join(",") === "blob,fs,meta,trans", "按原版本建库、全部仓库：" + r[3] + " " + r[2]);
        ok(r[0].length === 1 && r[0][0].name === "小王子", "书的信息");
        var bl = r[1][0] && r[1][0].blob;
        return bl ? bl.text().then(function (t) { ok(bl.type === "application/pdf" && t === "%PDF 小王子", "书的文件原样：" + bl.type + " " + t); }) : ok(false, "书的文件没恢复");
      }).then(function () { nd.close(); });
    });
  });
}));

// 控制者裁定（Task 13 修正）：旧网站的搬家卡片在切换日（MOVE_OPEN=true）之前只在网址带 ?move=1 时出现
tests.push(T("旧网址整页：默认没有搬家卡片（账号页一点不变）；?move=1 才有", function (ok) {
  return boot({ url: LEGACY }).then(function (env) {
    ok(env.$("#move-card") === null && env.$('.set-pane[data-pane="account"]').children.length === 2 && env.$("#rb-card") === null, "默认：没有搬家卡片、没有回滚卡片（账号页一点不变）");
    ok(env.realErrs().length === 0, "没报错：" + env.realErrs().join(" | "));
    env.close();
    return boot({ url: LEGACY + "?move=1" });
  }).then(function (env) {
    var card = env.$("#move-card");
    ok(card && !card.hidden && env.$("#move-go") && env.$("#move-code"), "?move=1：卡片在，#move-code、#move-go");
    ok(card && card.parentNode === env.$('.set-pane[data-pane="account"]'), "在账号页里");
    ok(env.realErrs().length === 0, "没报错：" + env.realErrs().join(" | "));
    env.close();
  });
}));

// 切换日：LEGACY_READONLY 和 MOVE_OPEN 一起改成 true 之后，旧网址整页不带参数就有卡片和只读横幅（开关由用例显式设，不看页面里发布的值）
tests.push(T("旧网址整页：LEGACY_READONLY 和 MOVE_OPEN 都开：不带参数就有搬家卡片和只读横幅", function (ok) {
  return boot({ url: LEGACY, flags: { LEGACY_READONLY: true, MOVE_OPEN: true } }).then(function (env) {
    ok(env.$("#move-card") && env.$("#move-go"), "MOVE_OPEN：不带 ?move=1 也有卡片");
    var b = env.$("#sync-banner");
    ok(b && !b.hidden && b.textContent.indexOf("已搬到新网站") >= 0, "只读横幅在：" + (b && b.textContent));
    ok(env.realErrs().length === 0, "没报错：" + env.realErrs().join(" | "));
    env.close();
  });
}));

// Task 15（控制者裁定）：旧网站的回滚恢复卡片只在网址带 ?rollback=1 时出现
tests.push(T("旧网址整页：?rollback=1 才有「从新网站恢复」按钮", function (ok) {
  return boot({ url: LEGACY + "?rollback=1" }).then(function (env) {
    var go = env.$("#rb-card #rb-go");
    ok(go && go.textContent === "从新网站恢复（回滚用）" && env.$("#rb-file") && env.$('#rb-card a[href="/api/export/legacy-state"]') === null, "?rollback=1：恢复按钮和文件选择在，没有导出链接");
    ok(env.realErrs().length === 0, "没报错：" + env.realErrs().join(" | "));
    env.close();
  });
}));

// PR C 复审 M4：别的标签页一口气改了好几个云同步键（比如它拉到了一页），这页只重读一次内存（每次重读 10–35 ms）
tests.push(T("别的标签页连着改了 5 个云同步键：这页当场不重读，下一拍只重读一次", function (ok) {
  return boot({ store: SIGNED, me: ok200(ME) }).then(function (env) {
    var ls = env.w.localStorage, get = ls.getItem, reads = 0;
    ls.getItem = function (k) { if (k === "tt_evdel") reads++; return get.call(ls, k); };   // reloadAllFromStorage 第一句读它
    ["tt_events", "tt_todos", "tt_memos", "tt_goals", "tt_words"].forEach(function (k) {
      env.w.dispatchEvent(new env.w.StorageEvent("storage", { key: k, oldValue: null, newValue: "[]" }));
    });
    var sync = reads;
    return wait(60).then(function () {
      ok(sync === 0, "storage 事件当场不重读（攒成一拍），实际 " + sync);
      ok(reads === 1, "5 个事件只重读一次，实际 " + reads);
      ok(env.realErrs().length === 0, "没报错：" + env.realErrs().join(" | "));
      env.close();
    });
  });
}));

// PR C 复审 M6：CI 里（process.env.CI）缺了构建产物或依赖就算失败，不能悄悄跳过
if (P.IN_CI && (!fs.existsSync(BUNDLE) || !FAKE_IDB)) {
  console.error("  x CI 里缺" + (!fs.existsSync(BUNDLE) ? " web/js/meowly-sync.js（先 pnpm --filter @meowly/client-sync build）" : "") +
    (!FAKE_IDB ? " client-sync 的 fake-indexeddb（先 pnpm install）" : "") + "：真同步模块那几组不能跳过");
  console.log("meowly 启动：通过 0  失败 1");
  process.exit(1);
}
var all = tests.concat(fs.existsSync(BUNDLE) ? realTests : []);
if (!fs.existsSync(BUNDLE)) console.log("  跳过：真同步模块那两组（web/js/meowly-sync.js 还没构建：pnpm --filter @meowly/client-sync build）");
if (fs.existsSync(BUNDLE) && !FAKE_IDB) console.log("  跳过：真同步模块的搬家往返（client-sync 的 fake-indexeddb 没装：pnpm install）");

var unhandled = [];
process.on("unhandledRejection", function (r) { unhandled.push(String(r && r.message || r)); });

all.reduce(function (p, t) {
  return p.then(function () {
    function ok(c, m) { if (c) pass++; else { fail++; console.log("  x [" + t.name + "] " + m); } }
    return Promise.resolve().then(function () { return t.fn(ok); })
      .catch(function (e) { fail++; console.log("  x [" + t.name + "] " + (e && e.stack || e)); });
  });
}, Promise.resolve()).then(function () {
  if (unhandled.length) { fail++; console.log("  x 有没接住的 Promise 拒绝：" + unhandled.join(" | ")); }
  console.log("meowly 启动：通过 " + pass + "  失败 " + fail);
  process.exit(fail ? 1 : 0);
});
