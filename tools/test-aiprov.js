// AI 服务改走 Meowly 服务器（ai-provider 代码块）的离线测试。
//
// 新网站（meowly 驱动）：AI 助手、拆解、整理、身体数据和翻译默认走服务端代理 /api/ai/chat、/api/ai/translate，
// 不再要每人自己的 Gemini key；选了本机 Ollama 的照旧走 Ollama。旧网站（legacy 驱动）一切照旧。
//
// 两部分：
//   1) 从 index.html 按 `// ==== ai-provider:begin ====` / `// ==== ai-provider:end ====` 切出真代码，
//      加上 translateText / trAI / trAIChunk / seqRun / TRENG，放进 vm，注入假的 fetch、isMeowlyDriver、
//      gTranslate、ollamaText、geminiText。
//   2) 整页放进 jsdom（web/tools/meowly-page.js）：新网站上 AI 助手真的建出日历事件、错误原样转义显示、
//      设置面板只剩「Meowly 服务器 / 本机 Ollama」、看书的译文标「Meowly AI」；旧网站的这些都没变。
//   用法：node web/tools/test-aiprov.js
var fs = require("fs"), vm = require("vm"), path = require("path");

var NL = String.fromCharCode(10), CR = String.fromCharCode(13);
var SRC = fs.readFileSync(path.join(__dirname, "..", "index.html"), "utf8").split(CR).join("");
var src = SRC.split(NL);

function ln(pat, from) {
  for (var i = (from || 0); i < src.length; i++) if (src[i].indexOf(pat) >= 0) return i;
  throw new Error("找不到：" + pat);
}
// 从某一行起往下取，取到刚好能单独编译为止（函数声明、数组字面量都适用）
function stmt(head) {
  var a = ln(head);
  for (var i = a; i < src.length && i < a + 400; i++) {
    var code = src.slice(a, i + 1).join(NL);
    try { new vm.Script(code); return code; } catch (e) { /* 还没到结尾 */ }
  }
  throw new Error("切不出：" + head);
}
var a = ln("// ==== ai-provider:begin ===="), b = ln("// ==== ai-provider:end ====", a);
var BLOCK = src.slice(a, b + 1).join(NL);
var REST = [
  stmt("  function seqRun(arr,fn){"),
  stmt("  function translateText(text){"),
  stmt("  function trAIChunk(texts,tl){"),
  stmt("  function trAI(texts,tl,onp){"),
  stmt("  function translateBlocks(texts,onp,alive){"),
  stmt("  var TRENG=[")
].join(NL);

var QUOTA_MSG = "今天的 AI 用量到上限了，明天再试";
function res(status, body) {
  return {
    ok: status >= 200 && status < 300, status: status,
    json: function () { return body === undefined ? Promise.reject(new SyntaxError("Unexpected token <")) : Promise.resolve(body); }
  };
}
function errBody(code, message) { return { error: { code: code, message: message } }; }

// 每个用例一套干净的环境。MEOWLY 默认 true；ctx.reply(url, opt, body) 决定假服务器怎么回（默认 200 {text:"好"}）
function mk(over) {
  var ctx = {
    console: console, JSON: JSON, Object: Object, Array: Array, String: String, Promise: Promise, Error: Error,
    SyntaxError: SyntaxError, setTimeout: setTimeout, clearTimeout: clearTimeout, AbortController: AbortController,
    MEOWLY: true, aiProvider: "gemini", apiKey: "", apiModel: "gemini-flash-latest",
    ollamaUrl: "http://localhost:11434", ollamaModel: "qwen3:8b",
    trEngine: "ai", LANGN: { "zh-CN": "简体中文", en: "English" },
    trTL: function () { return "zh-CN"; },
    trLocal: function () { return Promise.reject(new Error("不该用到本地模型")); },
    myMemory: function () { return Promise.reject(new Error("不该用到 MyMemory")); },
    calls: [], gcalls: [], ocalls: [], mcalls: [],
    reply: function () { return Promise.resolve(res(200, { text: "好" })); },
    fetch: function (url, opt) {
      var body = null;
      try { body = opt && opt.body ? JSON.parse(opt.body) : null; } catch (e) { body = opt.body; }
      ctx.calls.push({ url: url, opt: opt, body: body });
      return ctx.reply(url, opt, body);
    },
    gTranslate: function (t, tl) { ctx.gcalls.push([t, tl]); return Promise.resolve("X"); },
    // 整页翻译的 Google 兜底：记下每次拿到哪几段；ctx.googleFails=true 时像真的那样「一段都没翻出来」
    trGoogle: function (texts, tl, onp) {
      ctx.google.push(texts.slice());
      if (ctx.googleFails) return Promise.reject(new Error("一段都没翻出来"));
      texts.forEach(function (t, i) { if (onp) onp(i + 1, texts.length); });
      return Promise.resolve(texts.map(function (t) { return "G:" + t; }));
    },
    google: [], googleFails: false,
    ollamaText: function (p) { ctx.ocalls.push(p); return Promise.resolve("ollama 回答"); },
    geminiText: function (p) { ctx.mcalls.push(p); return Promise.resolve("gemini 回答"); },
    setProviderSel: { innerHTML: "<option value=\"gemini\">云端 Gemini</option><option value=\"ollama\">本地 Ollama</option>" },
    trOpt: { textContent: "我的 AI（最准 · 走 Gemini 额度）" },
    document: { querySelector: function (s) { return s === "#tr-engine option[value=\"ai\"]" ? ctx.trOpt : null; } }
  };
  ctx.isMeowlyDriver = function () { return ctx.MEOWLY; };
  Object.keys(over || {}).forEach(function (k) { ctx[k] = over[k]; });
  vm.createContext(ctx);
  vm.runInContext(BLOCK + NL + REST, ctx);
  return ctx;
}

var pass = 0, fail = 0, pending = [];
// 每个用例自己的 ok：异步断言也记在自己名下；返回这个用例跑完的 Promise（整页用例要一个接一个跑）
function T(name, fn) {
  function ok(c, m) { if (c) pass++; else { fail++; console.log("  x [" + name + "] " + m); } }
  function boom(e) { fail++; console.log("  x [" + name + "] " + (e && e.stack || e)); }
  var r;
  try { r = fn(ok); } catch (e) { boom(e); return Promise.resolve(); }
  var w = (r && r.then) ? r.then(null, boom) : Promise.resolve();
  pending.push(w);
  return w;
}
function eq(x, y) { return JSON.stringify(x) === JSON.stringify(y); }
function rejects(p) { return p.then(function () { throw new Error("应该失败却成功了"); }, function (e) { return e; }); }

// ---------- 走哪个 AI ----------
T("meowly is default under meowly driver", function (ok) {
  var ctx = mk();
  ctx.aiProvider = "gemini"; ctx.MEOWLY = true; ok(ctx.aiProv() === "meowly", "存着 gemini → meowly");
  ctx.MEOWLY = false; ok(ctx.aiProv() === "gemini", "legacy 存着 gemini → gemini");
  ctx.aiProvider = "ollama"; ok(ctx.aiProv() === "ollama", "legacy ollama");
  ctx.MEOWLY = true; ok(ctx.aiProv() === "ollama", "meowly 选了 ollama 还是 ollama");
  ctx.aiProvider = "meowly"; ok(ctx.aiProv() === "meowly", "meowly 存着 meowly");
  ctx.aiProvider = ""; ok(ctx.aiProv() === "meowly", "meowly 存着空串 → meowly");
  ctx.MEOWLY = false; ctx.aiProvider = "meowly"; ok(ctx.aiProv() === "gemini", "legacy 不认 meowly：照旧当 Gemini（和原来「不是 ollama 就是 Gemini」一样）");
});

T("aiNeedsKey false for meowly", function (ok) {
  var ctx = mk();
  ok(ctx.aiNeedsKey() === false, "meowly 不要 key");
  ctx.MEOWLY = false; ok(ctx.aiNeedsKey() === true, "legacy Gemini 没 key → 要");
  ctx.apiKey = "k"; ok(ctx.aiNeedsKey() === false, "legacy 有 key");
  ctx.apiKey = ""; ctx.aiProvider = "ollama"; ok(ctx.aiNeedsKey() === false, "legacy ollama 不要 key");
  ctx.MEOWLY = true; ok(ctx.aiNeedsKey() === false, "meowly ollama 不要 key");
});

// ---------- 请求的样子 ----------
T("meowlyText posts to /api/ai/chat with X-Meowly", function (ok) {
  var ctx = mk();
  ctx.reply = function () { return Promise.resolve(res(200, { text: "  你好  " })); };
  return ctx.meowlyText("hi").then(function (t) {
    ok(t === "你好", "返回去掉首尾空白的 text：" + t);
    ok(ctx.calls.length === 1, "只发一次");
    var c = ctx.calls[0];
    ok(c.url === "/api/ai/chat", "url " + c.url);
    ok(c.opt.method === "POST", "POST");
    ok(c.opt.headers["X-Meowly"] === "1", "X-Meowly: 1");
    ok(c.opt.headers["Content-Type"] === "application/json", "Content-Type");
    ok(eq(c.body, { mode: "text", prompt: "hi", think: false }), "body " + JSON.stringify(c.body));
  });
});

T("meowlyText 的 opt：system、think", function (ok) {
  var ctx = mk();
  return ctx.meowlyText("p", { system: "S", think: true }).then(function () {
    ok(eq(ctx.calls[0].body, { mode: "text", prompt: "p", think: true, system: "S" }), "body " + JSON.stringify(ctx.calls[0].body));
  });
});

T("meowlyJSON parses server JSON text", function (ok) {
  var ctx = mk();
  ctx.reply = function () { return Promise.resolve(res(200, { text: '{"action":"answer","reply":"好"}' })); };
  return ctx.meowlyJSON("你是助手", "今天干嘛").then(function (o) {
    ok(o.action === "answer" && o.reply === "好", "解析出对象");
    ok(eq(ctx.calls[0].body, { mode: "json", prompt: "今天干嘛", think: false, system: "你是助手" }), "body " + JSON.stringify(ctx.calls[0].body));
  });
});

T("meowlyJSON：text 不是 JSON 对象 → ai_bad_json", function (ok) {
  var ctx = mk();
  var replies = ["不是 JSON", "[1,2]", "null"], i = 0;
  ctx.reply = function () { return Promise.resolve(res(200, { text: replies[i++] })); };
  return replies.reduce(function (p, r) {
    return p.then(function () { return rejects(ctx.meowlyJSON("s", "t")); }).then(function (e) {
      ok(e.code === "ai_bad_json" && /格式不对/.test(e.message), r + " → " + e.code + " " + e.message);
    });
  }, Promise.resolve());
});

T("meowlyText：太长不发请求", function (ok) {
  var ctx = mk();
  return rejects(ctx.meowlyText(new Array(24002).join("字"))).then(function (e) {
    ok(e.code === "too_long", "prompt 超 24000 → too_long");
    return rejects(ctx.meowlyText("p", { system: new Array(8002).join("字") }));
  }).then(function (e) {
    ok(e.code === "too_long", "system 超 8000 → too_long");
    return rejects(ctx.meowlyText(""));
  }).then(function (e) {
    ok(e.code === "bad_request", "空 prompt → bad_request");
    ok(ctx.calls.length === 0, "一个请求都没发");
    return ctx.meowlyText(new Array(24001).join("字"));
  }).then(function () { ok(ctx.calls.length === 1, "正好 24000 字照发"); });
});

// ---------- 错误 ----------
T("ai_quota error surfaces Chinese message", function (ok) {
  var ctx = mk();
  ctx.reply = function () { return Promise.resolve(res(429, errBody("ai_quota", QUOTA_MSG))); };
  return rejects(ctx.meowlyText("hi")).then(function (e) {
    ok(e instanceof Error || (e && e.name === "Error"), "是 Error");
    ok(e.code === "ai_quota", "code " + e.code);
    ok(e.message === QUOTA_MSG, "message 原样：" + e.message);
    ok(ctx.calls.length === 1, "不自动重试");
  });
});

T("ai_busy / rate_limited / ai_unavailable / ai_error / 401 都原样带出、都不重试", function (ok) {
  var cases = [
    [429, "ai_busy", "上一个 AI 请求还没完成"],
    [429, "rate_limited", "请求太频繁，请稍后再试"],
    [503, "ai_unavailable", "AI 正忙或暂时不可用，稍后再试"],
    [502, "ai_error", "AI 服务出错了，稍后再试"],
    [502, "ai_bad_json", "AI 返回的内容格式不对，请再试一次"],
    [400, "bad_request", "请求格式不对"],
    [401, "unauthenticated", "请先登录"]
  ];
  return cases.reduce(function (p, c) {
    return p.then(function () {
      var ctx = mk();
      ctx.reply = function () { return Promise.resolve(res(c[0], errBody(c[1], c[2]))); };
      return rejects(ctx.meowlyJSON("s", "t")).then(function (e) {
        ok(e.code === c[1] && e.message === c[2], c[1] + " → " + e.code + " " + e.message);
        ok(ctx.calls.length === 1, c[1] + " 只发一次");
      });
    });
  }, Promise.resolve());
});

T("错误响应不是标准形状：HTML 错误页、没有 body、message 不是字符串、message 超长", function (ok) {
  var ctx = mk(), seq = [
    res(502),                                                   // Cloudflare 的 HTML 错误页
    res(524),
    res(401),
    res(500, { error: { code: 5, message: { x: 1 } } }),
    res(503, { error: "ai_unavailable" }),
    res(429, errBody("ai_quota", new Array(500).join("长")))
  ], i = 0;
  ctx.reply = function () { return Promise.resolve(seq[i++]); };
  var got = [];
  function one() { return rejects(ctx.meowlyText("hi")).then(function (e) { got.push(e); }); }
  return one().then(one).then(one).then(one).then(one).then(one).then(function () {
    ok(got[0].code === "http_502" && /HTTP 502/.test(got[0].message) && /[一-鿿]/.test(got[0].message), "502 HTML → 中文说明 " + got[0].message);
    ok(got[1].code === "http_524", "524 → http_524");
    ok(got[2].code === "unauthenticated" && got[2].message === "请先登录", "401 没 body → 请先登录");
    ok(got[3].code === "http_500" && typeof got[3].message === "string" && /[一-鿿]/.test(got[3].message), "code/message 不是字符串 → 不用它们");
    ok(got[4].code === "http_503", "旧格式 {error:字符串} 也不炸");
    ok(got[5].code === "ai_quota" && got[5].message.length <= 200, "超长 message 截到 200 字");
  });
});

T("断网：fetch 直接失败 → offline，中文说明", function (ok) {
  var ctx = mk();
  ctx.reply = function () { return Promise.reject(new TypeError("Failed to fetch")); };
  return rejects(ctx.meowlyText("hi")).then(function (e) {
    ok(e.code === "offline", "code " + e.code);
    ok(/连不上 Meowly 服务器/.test(e.message), "message " + e.message);
    ok(ctx.calls.length === 1, "不重试");
  });
});

T("2xx 但内容不对 → bad_response", function (ok) {
  var ctx = mk(), seq = [res(200, { nope: 1 }), res(200), res(200, { text: 5 })], i = 0;
  ctx.reply = function () { return Promise.resolve(seq[i++]); };
  var got = [];
  function one() { return rejects(ctx.meowlyText("hi")).then(function (e) { got.push(e.code); }); }
  return one().then(one).then(one).then(function () { ok(eq(got, ["bad_response", "bad_response", "bad_response"]), got.join(",")); });
});

T("超时：服务器一直不回 → 中止请求，timeout", function (ok) {
  var ctx = mk(), aborted = false;
  ctx.MEOWLY_AI_TIMEOUT_MS = 30;
  ctx.reply = function (url, opt) {
    return new Promise(function (resolve, reject) {
      if (opt.signal) opt.signal.addEventListener("abort", function () { aborted = true; var e = new Error("aborted"); e.name = "AbortError"; reject(e); });
    });
  };
  return rejects(ctx.meowlyText("hi")).then(function (e) {
    ok(aborted, "fetch 被中止");
    ok(e.code === "timeout" && /太久/.test(e.message), e.code + " " + e.message);
  });
});

T("meowlyAI：成功时也清掉计时器（不留 100 秒的定时器）", function (ok) {
  var cleared = [], set = [];
  var ctx = mk({
    setTimeout: function (f, ms) { set.push(ms); return 42; },
    clearTimeout: function (id) { cleared.push(id); }
  });
  ctx.reply = function () { return Promise.resolve(res(200, { text: "x" })); };
  return ctx.meowlyAI("/api/ai/chat", { mode: "text", prompt: "p", think: false }).then(function (j) {
    ok(j.text === "x", "返回 JSON");
    ok(eq(set, [100000]) && eq(cleared, [42]), "set " + set + " cleared " + cleared);
  });
});

function fakeTimers() {
  var t = { q: [], cleared: [] };
  t.setTimeout = function (f, ms) { t.q.push({ f: f, ms: ms, id: t.q.length + 1 }); return t.q.length; };
  t.clearTimeout = function (id) { t.cleared.push(id); };
  t.fire = function (ms) { t.q.filter(function (x) { return x.ms === ms && t.cleared.indexOf(x.id) < 0; }).forEach(function (x) { x.f(); }); };
  return t;
}
function hang(ctx) {
  ctx.reply = function (url, opt) {
    return new Promise(function (resolve, reject) {
      opt.signal.addEventListener("abort", function () { ctx.aborted = (ctx.aborted || 0) + 1; var e = new Error("aborted"); e.name = "AbortError"; reject(e); });
    });
  };
}
function tick() { return new Promise(function (r) { setImmediate(r); }); }

T("translateText：服务器 9 秒没回 → 中止请求、退回 Google（查词 20 秒、边录边翻 12 秒之内）", function (ok) {
  var ft = fakeTimers(), ctx = mk({ setTimeout: ft.setTimeout, clearTimeout: ft.clearTimeout });
  hang(ctx);
  var done = null;
  ctx.translateText("hello").then(function (r) { done = r; });
  return tick().then(function () {
    ok(ctx.MEOWLY_TR_ONE_MS === 9000 && ctx.MEOWLY_TR_ONE_MS + 3000 <= 12000, "一句话的时限 9 秒，给 Google 留 3 秒：" + ctx.MEOWLY_TR_ONE_MS);
    ok(eq(ft.q.map(function (x) { return x.ms; }), [9000]), "只有一个 9 秒的计时器：" + ft.q.map(function (x) { return x.ms; }));
    ok(done === null && !ctx.aborted, "到点前不动");
    ft.fire(9000);
    return tick().then(tick);
  }).then(function () {
    ok(ctx.aborted === 1, "请求被中止（服务器见断开退额度）");
    ok(done && done.text === "X" && done.by === "Google（AI 不可用：AI 太久没回应，稍后再试）", "退回 Google：" + JSON.stringify(done));
    ok(eq(ctx.gcalls, [["hello", "zh-CN"]]), "Google 一次");
  });
});

T("计时器：一句话翻译 9 秒，对话 / 整页翻译每块 100 秒", function (ok) {
  var ft = fakeTimers(), ctx = mk({ setTimeout: ft.setTimeout, clearTimeout: ft.clearTimeout });
  hang(ctx);
  ctx.meowlyText("hi").then(null, function () { });
  ctx.translateBlocks(["a"], null).then(null, function () { });
  ctx.meowlyTranslate(["a"], "en", 1234).then(null, function () { });
  return tick().then(function () {
    ok(eq(ft.q.map(function (x) { return x.ms; }), [100000, 100000, 1234]), "时限：" + ft.q.map(function (x) { return x.ms; }));
    ft.fire(1234);
    return tick();
  }).then(function () {
    ok(ctx.aborted === 1, "只中止到点的那个");
  });
});

T("meowlyAI：fetch 不认中止也照样按时失败", function (ok) {
  var ft = fakeTimers(), ctx = mk({ setTimeout: ft.setTimeout, clearTimeout: ft.clearTimeout, AbortController: undefined });
  ctx.reply = function () { return new Promise(function () { }); };   // 老浏览器：没有 AbortController
  var got = null;
  ctx.meowlyTranslate(["a"], "en", 500).then(null, function (e) { got = e; });
  return tick().then(function () {
    ok(ctx.calls[0].opt.signal === undefined, "没有 signal");
    ft.fire(500);
    return tick();
  }).then(function () { ok(got && got.code === "timeout", "按时 timeout：" + (got && got.code)); });
});

// ---------- 分派 ----------
T("aiAsk：meowly → 服务器；ollama → ollamaText；legacy → geminiText", function (ok) {
  var ctx = mk();
  return ctx.aiAsk("拆一下").then(function (t) {
    ok(t === "好" && ctx.calls.length === 1 && ctx.calls[0].url === "/api/ai/chat", "meowly 走 /api/ai/chat");
    ok(eq(ctx.calls[0].body, { mode: "text", prompt: "拆一下", think: false }), "body");
    ctx.aiProvider = "ollama";
    return ctx.aiAsk("拆一下");
  }).then(function (t) {
    ok(t === "ollama 回答" && ctx.ocalls.length === 1 && ctx.calls.length === 1, "meowly 下选了 ollama 走 ollamaText");
    ctx.MEOWLY = false; ctx.aiProvider = "gemini";
    return ctx.aiAsk("拆一下");
  }).then(function (t) {
    ok(t === "gemini 回答" && ctx.mcalls.length === 1 && ctx.calls.length === 1, "legacy 走 geminiText");
  });
});

T("aiAskJSON：meowly → meowlyJSON；legacy 没 key 照旧同步抛错；legacy ollama 照旧打 Ollama", function (ok) {
  var ctx = mk();
  ctx.reply = function (url) {
    if (url === "/api/ai/chat") return Promise.resolve(res(200, { text: '{"values":{"w":60}}' }));
    return Promise.resolve(res(200, { response: '{"values":{"w":61}}' }));
  };
  return ctx.aiAskJSON("提取", "体重60").then(function (o) {
    ok(o.values.w === 60, "meowly 解析");
    ok(eq(ctx.calls[0].body, { mode: "json", prompt: "体重60", think: false, system: "提取" }), "body");
    ctx.MEOWLY = false;
    var threw = null;
    try { ctx.aiAskJSON("提取", "体重60"); } catch (e) { threw = e; }
    ok(threw && threw.message === "还没设置 Gemini API Key", "legacy 没 key 同步抛");
    ok(ctx.calls.length === 1, "没发请求");
    ctx.aiProvider = "ollama";
    return ctx.aiAskJSON("提取", "体重61");
  }).then(function (o) {
    var c = ctx.calls[1];
    ok(o.values.w === 61, "ollama 解析");
    ok(c.url === "http://localhost:11434/api/generate", "ollama url " + c.url);
    ok(c.body.prompt === "提取\n\n用户：体重61\n\n直接输出 JSON：" && c.body.format === "json", "ollama body 原样");
  });
});

// ---------- 翻译 ----------
T("translateText falls back to Google on quota", function (ok) {
  var ctx = mk();
  ctx.reply = function () { return Promise.resolve(res(429, errBody("ai_quota", QUOTA_MSG))); };
  return ctx.translateText("hello").then(function (r) {
    ok(r.by.indexOf("Google") === 0, "by " + r.by);
    ok(r.text === "X", "text " + r.text);
    ok(r.by.indexOf(QUOTA_MSG) >= 0 && /不可用/.test(r.by), "说明原因（带「不可用」→ 不进单词缓存）：" + r.by);
    ok(ctx.calls.length === 1 && ctx.calls[0].url === "/api/ai/translate", "先问了服务器一次");
    ok(eq(ctx.calls[0].body, { texts: ["hello"], target: "zh-CN" }), "body " + JSON.stringify(ctx.calls[0].body));
    ok(ctx.calls[0].opt.headers["X-Meowly"] === "1", "X-Meowly");
    ok(eq(ctx.gcalls, [["hello", "zh-CN"]]), "Google 翻了一次");
  });
});

T("translateText：meowly 成功 → by「Meowly AI」", function (ok) {
  var ctx = mk();
  ctx.reply = function () { return Promise.resolve(res(200, { texts: [" 你好 "] })); };
  return ctx.translateText("hello").then(function (r) {
    ok(r.text === "你好" && r.by === "Meowly AI", JSON.stringify(r));
    ok(ctx.gcalls.length === 0 && ctx.mcalls.length === 0 && ctx.ocalls.length === 0, "没走别的");
  });
});

T("translateText：服务器任何失败都退回 Google（忙、不可用、断网、未登录、空译文、坏响应）", function (ok) {
  var cases = [
    ["ai_busy", function () { return Promise.resolve(res(429, errBody("ai_busy", "上一个 AI 请求还没完成"))); }],
    ["rate_limited", function () { return Promise.resolve(res(429, errBody("rate_limited", "请求太频繁，请稍后再试"))); }],
    ["ai_unavailable", function () { return Promise.resolve(res(503, errBody("ai_unavailable", "AI 正忙或暂时不可用，稍后再试"))); }],
    ["offline", function () { return Promise.reject(new TypeError("Failed to fetch")); }],
    ["401", function () { return Promise.resolve(res(401, errBody("unauthenticated", "请先登录"))); }],
    ["空译文", function () { return Promise.resolve(res(200, { texts: [""] })); }],
    ["条数不对", function () { return Promise.resolve(res(200, { texts: ["a", "b"] })); }],
    ["502 HTML", function () { return Promise.resolve(res(502)); }]
  ];
  return cases.reduce(function (p, c) {
    return p.then(function () {
      var ctx = mk();
      ctx.reply = c[1];
      return ctx.translateText("hello").then(function (r) {
        ok(r.by.indexOf("Google（AI 不可用：") === 0 && r.text === "X", c[0] + " → " + JSON.stringify(r));
        ok(ctx.calls.length === 1 && ctx.gcalls.length === 1, c[0] + " 服务器一次、Google 一次");
      });
    });
  }, Promise.resolve());
});

T("translateText：legacy 照旧（Gemini / Ollama，不碰服务器）", function (ok) {
  var ctx = mk({ MEOWLY: false, apiModel: "gemini-3-flash" });
  return ctx.translateText("hello").then(function (r) {
    ok(r.text === "gemini 回答" && r.by === "Gemini gemini-3-flash", JSON.stringify(r));
    ok(/翻译成简体中文/.test(ctx.mcalls[0]), "prompt 原样");
    ctx.aiProvider = "ollama";
    return ctx.translateText("hello");
  }).then(function (r) {
    ok(r.text === "ollama 回答" && r.by === "本地 qwen3:8b", JSON.stringify(r));
    ok(ctx.calls.length === 0, "legacy 一个服务器请求都没有");
  });
});

T("translateText：meowly 下选了 ollama 照旧走 Ollama", function (ok) {
  var ctx = mk({ aiProvider: "ollama" });
  return ctx.translateText("hello").then(function (r) {
    ok(r.by === "本地 qwen3:8b" && ctx.calls.length === 0, JSON.stringify(r));
  });
});

T("meowlyTranslate：空段不发、原位补空串；全空不发请求", function (ok) {
  var ctx = mk();
  ctx.reply = function (url, opt, body) {
    return Promise.resolve(res(200, { texts: body.texts.map(function (t) { return t.toUpperCase(); }) }));
  };
  return ctx.meowlyTranslate(["a", "", "  ", "b"], "en").then(function (out) {
    ok(eq(out, ["A", "", "", "B"]), JSON.stringify(out));
    ok(eq(ctx.calls[0].body, { texts: ["a", "b"], target: "en" }), "只发非空的 " + JSON.stringify(ctx.calls[0].body));
    return ctx.meowlyTranslate(["", " "], "en");
  }).then(function (out) {
    ok(eq(out, ["", ""]) && ctx.calls.length === 1, "全空：不发请求");
  });
});

T("meowlyTranslate：超出服务器上限（20 条、单条 4000、合计 8000）或不支持的语言 → 不发请求直接失败", function (ok) {
  var ctx = mk();
  var s = function (n) { return new Array(n + 1).join("a"); };
  var many = []; for (var i = 0; i < 21; i++) many.push("x");
  var twenty = many.slice(0, 20);
  return rejects(ctx.meowlyTranslate(many, "en")).then(function (e) {
    ok(e.code === "too_long", "21 条 → " + e.code);
    return rejects(ctx.meowlyTranslate([s(4001)], "en"));
  }).then(function (e) {
    ok(e.code === "too_long", "单条 4001 → " + e.code);
    return rejects(ctx.meowlyTranslate([s(4000), s(4000), "a"], "en"));
  }).then(function (e) {
    ok(e.code === "too_long", "合计 8001 → " + e.code);
    return rejects(ctx.meowlyTranslate(["a"], "auto"));
  }).then(function (e) {
    ok(e.code === "bad_request", "auto 不是服务器认的目标 → " + e.code);
    ok(ctx.calls.length === 0, "一个请求都没发");
    ctx.reply = function (url, opt, body) { return Promise.resolve(res(200, { texts: body.texts })); };
    return ctx.meowlyTranslate([s(4000), s(4000)], "ja");
  }).then(function () {
    return ctx.meowlyTranslate(twenty, "zh-TW");
  }).then(function (out) {
    ok(ctx.calls.length === 2 && out.length === 20, "正好 8000 字、正好 20 条照发");
  });
});

T("meowlyTranslate：服务器回的不是字符串数组 → bad_response", function (ok) {
  var ctx = mk(), seq = [res(200, { texts: "a" }), res(200, { texts: [1] }), res(200, {})], i = 0;
  ctx.reply = function () { return Promise.resolve(seq[i++]); };
  var got = [];
  function one() { return rejects(ctx.meowlyTranslate(["a"], "en")).then(function (e) { got.push(e.code); }); }
  return one().then(one).then(one).then(function () { ok(eq(got, ["bad_response", "bad_response", "bad_response"]), got.join(",")); });
});

function segs(n, len) { var out = []; for (var i = 0; i < n; i++) out.push(String.fromCharCode(97 + (i % 26)) + new Array(len).join("x")); return out; }

function aiOut(texts) { return texts.map(function (t) { return "AI:" + t; }); }
function served(ctx) { return ctx.calls.filter(function (c) { return c.url === "/api/ai/translate"; }); }
function okTr(url, opt, body) { return Promise.resolve(res(200, { texts: aiOut(body.texts) })); }
function count(out, re) { return out.filter(function (x) { return re.test(x); }).length; }

T("整页翻译：meowly 每块 ≤6 段 / ≤1200 字一次 /api/ai/translate，按顺序拼回，进度连续", function (ok) {
  var ctx = mk(), prog = [];
  ctx.reply = okTr;
  var texts = segs(23, 100);
  return ctx.translateBlocks(texts, function (d, t) { prog.push(d + "/" + t); }).then(function (out) {
    ok(eq(served(ctx).map(function (c) { return c.body.texts.length; }), [6, 6, 6, 5]), "23 段 → 6/6/6/5：" + served(ctx).map(function (c) { return c.body.texts.length; }));
    ok(served(ctx).every(function (c) { return c.body.target === "zh-CN" && c.opt.headers["X-Meowly"] === "1"; }), "目标语言、X-Meowly");
    ok(eq(out, aiOut(texts)), "按原顺序拼回");
    ok(eq(prog, ["6/23", "12/23", "18/23", "23/23"]), "进度 " + prog.join(","));
    ok(ctx.google.length === 0 && ctx.mcalls.length === 0 && ctx.ocalls.length === 0, "没走 Google / Gemini / Ollama");
  });
});

T("整页翻译：meowly 按 1200 字切块（中文原文也一样），每块都远在 90 秒期限、20 条 / 8000 字之内", function (ok) {
  var ctx = mk();
  ctx.reply = okTr;
  var zh = []; for (var i = 0; i < 9; i++) zh.push(new Array(500).join("中"));   // 每段 499 个汉字
  return ctx.translateBlocks(segs(7, 500).concat(zh), null).then(function (out) {
    var sizes = served(ctx).map(function (c) { return c.body.texts.join("").length; });
    ok(out.length === 16 && count(out, /^AI:/) === 16, "16 段都由服务器翻好");
    ok(sizes.every(function (n) { return n <= 1200; }), "每块 ≤1200 字：" + sizes.join(","));
    ok(served(ctx).every(function (c) { return c.body.texts.length <= 6; }), "每块 ≤6 段");
  });
});

T("(a) 单段超过 4000 字：只这块用 Google（没发请求），其余照旧问服务器", function (ok) {
  var ctx = mk(), prog = [];
  ctx.reply = okTr;
  var big = new Array(4102).join("y");
  var texts = segs(12, 20).concat([big]).concat(segs(7, 20));
  return ctx.translateBlocks(texts, function (d) { prog.push(d); }).then(function (out) {
    ok(served(ctx).length === 4, "大段没发，其余 4 块照问服务器：" + served(ctx).length);
    ok(!served(ctx).some(function (c) { return c.body.texts.indexOf(big) >= 0; }), "大段从没发给服务器");
    ok(ctx.google.length === 1 && eq(ctx.google[0], [big]), "Google 只翻了那一段");
    ok(out[12] === "G:" + big, "大段用 Google 的");
    ok(count(out, /^AI:/) === 19, "其余 19 段都是服务器的：" + count(out, /^AI:/));
    ok(prog[prog.length - 1] === 20 && prog.every(function (v, i) { return i === 0 || v >= prog[i - 1]; }), "进度只增不减、收在 20：" + prog.join(","));
  });
});

T("(b) 第 3 块用完额度：已翻好的 12 段留着，剩下 13 段一次交给 Google，服务器不再问、不重试", function (ok) {
  var ctx = mk(), prog = [];
  ctx.reply = function (url, opt, body) {
    if (served(ctx).length === 3) return Promise.resolve(res(429, errBody("ai_quota", QUOTA_MSG)));
    return okTr(url, opt, body);
  };
  var texts = segs(25, 10);
  return ctx.translateBlocks(texts, function (d, t) { prog.push(d + "/" + t); }).then(function (out) {
    ok(served(ctx).length === 3, "问了服务器 3 次就停：" + served(ctx).length);
    ok(eq(out.slice(0, 12), aiOut(texts.slice(0, 12))), "前 12 段（服务器已记用量）留着");
    ok(ctx.google.length === 1 && eq(ctx.google[0], texts.slice(12)), "剩下 13 段一次给 Google：" + JSON.stringify(ctx.google.map(function (g) { return g.length; })));
    ok(eq(out.slice(12), texts.slice(12).map(function (t) { return "G:" + t; })), "后 13 段是 Google 的");
    ok(prog[0] === "6/25" && prog[1] === "12/25" && prog[2] === "13/25" && prog[prog.length - 1] === "25/25", "进度接着 12 往下数：" + prog.join(","));
  });
});

T("(b) 第 1 块就断网 / 服务器不可用 / 没登录：整份一次交给 Google，只问服务器一次", function (ok) {
  var cases = [
    ["offline", function () { return Promise.reject(new TypeError("Failed to fetch")); }],
    ["ai_unavailable", function () { return Promise.resolve(res(503, errBody("ai_unavailable", "AI 正忙或暂时不可用，稍后再试"))); }],
    ["unauthenticated", function () { return Promise.resolve(res(401, errBody("unauthenticated", "请先登录"))); }],
    ["ai_busy", function () { return Promise.resolve(res(429, errBody("ai_busy", "上一个 AI 请求还没完成"))); }]
  ];
  return cases.reduce(function (p, c) {
    return p.then(function () {
      var ctx = mk();
      ctx.reply = c[1];
      var texts = segs(14, 10);
      return ctx.translateBlocks(texts, null).then(function (out) {
        ok(ctx.calls.length === 1, c[0] + " 只问一次：" + ctx.calls.length);
        ok(ctx.google.length === 1 && eq(ctx.google[0], texts), c[0] + " Google 一次翻全部");
        ok(count(out, /^G:/) === 14, c[0] + " 全是 Google 的");
      });
    });
  }, Promise.resolve());
});

T("(b) Google 也翻不出来：服务器翻好的照样交出去（剩下的留空）；一段都没有才算失败", function (ok) {
  var ctx = mk();
  ctx.googleFails = true;
  ctx.reply = function (url, opt, body) {
    if (served(ctx).length === 2) return Promise.resolve(res(503, errBody("ai_unavailable", "AI 正忙或暂时不可用，稍后再试")));
    return okTr(url, opt, body);
  };
  var texts = segs(10, 10);
  return ctx.translateBlocks(texts, null).then(function (out) {
    ok(eq(out.slice(0, 6), aiOut(texts.slice(0, 6))) && out.slice(6).every(function (x) { return x === ""; }), "前 6 段留着、后 4 段空：" + JSON.stringify(out));
    var d = mk();
    d.googleFails = true;
    d.reply = function () { return Promise.reject(new TypeError("Failed to fetch")); };
    return rejects(d.translateBlocks(segs(3, 10), null));
  }).then(function (e) {
    ok(/一段都没翻出来/.test(e.message), "全空 → 失败：" + e.message);
  });
});

T("翻页 / 换章后（alive 为 false）不再发下一块，也不去问 Google", function (ok) {
  var ctx = mk(), live = true;
  ctx.reply = function (url, opt, body) { live = false; return okTr(url, opt, body); };   // 第 1 块回来之前用户翻页了
  return rejects(ctx.translateBlocks(segs(20, 10), null, function () { return live; })).then(function (e) {
    ok(e.code === "cancelled", "按取消失败：" + e.code);
    ok(ctx.calls.length === 1 && ctx.google.length === 0, "只发了第 1 块，没有 Google：" + ctx.calls.length + "/" + ctx.google.length);
    var d = mk(), on = true;
    d.reply = function () { on = false; return Promise.resolve(res(429, errBody("ai_quota", QUOTA_MSG))); };
    return rejects(d.translateBlocks(segs(20, 10), null, function () { return on; })).then(function (e2) {
      ok(e2.code === "cancelled" && d.google.length === 0, "服务器失败时页面已经不要了：也不去问 Google");
    });
  });
});

T("整页翻译：legacy 照旧走 trAI（失败整批交 Google），不碰服务器", function (ok) {
  var ctx = mk({ MEOWLY: false });
  ctx.geminiText = function (p) { ctx.mcalls.push(p); return Promise.reject(new Error("还没填 Gemini API Key")); };
  return ctx.translateBlocks(["one", "two"], null, function () { return false; }).then(function (out) {
    ok(eq(out, ["G:one", "G:two"]) && ctx.google.length === 1, "trAI 失败 → trGoogle 全部：" + JSON.stringify(out));
    ok(ctx.mcalls.length === 1 && ctx.calls.length === 0, "问的是 Gemini，不碰服务器");
  });
});

T("trAI：legacy 照旧走 trAIChunk（Gemini）", function (ok) {
  var ctx = mk({ MEOWLY: false });
  ctx.geminiText = function (p) { ctx.mcalls.push(p); return Promise.resolve("<<1>> 一\n<<2>> 二"); };
  return ctx.trAI(["one", "two"], "zh-CN").then(function (out) {
    ok(eq(out, ["一", "二"]), JSON.stringify(out));
    ok(ctx.mcalls.length === 1 && /<<1>> one/.test(ctx.mcalls[0]), "Gemini 逐段 prompt");
    ok(ctx.calls.length === 0, "不碰服务器");
  });
});

// ---------- 界面文字 ----------
T("TRENG 里「我的 AI」的说明：meowly 用服务器上的模型，legacy 照旧", function (ok) {
  var m = mk(), l = mk({ MEOWLY: false });
  var ai = function (c) { return c.TRENG.filter(function (x) { return x.v === "ai"; })[0]; };
  ok(ai(m).h === "最准 · 用 Meowly 服务器上的模型", "meowly " + ai(m).h);
  ok(ai(l).h === "最准 · 走 Gemini 额度", "legacy " + ai(l).h);
  ok(ai(m).n === "我的 AI" && ai(l).n === "我的 AI", "名字不变");
});

T("设置面板选项：meowly 只有 Meowly 服务器 / 本机 Ollama；legacy 不动", function (ok) {
  var m = mk(), l = mk({ MEOWLY: false });
  ok(/value="meowly"[^>]*>Meowly 服务器（推荐）</.test(m.setProviderSel.innerHTML), "meowly 选项 " + m.setProviderSel.innerHTML);
  ok(/value="ollama"[^>]*>本机 Ollama</.test(m.setProviderSel.innerHTML), "本机 Ollama 选项");
  ok(!/gemini/i.test(m.setProviderSel.innerHTML), "没有 Gemini 选项");
  ok(m.trOpt.textContent === "我的 AI（最准 · 用 Meowly 服务器上的模型）", "翻译引擎下拉里的说明 " + m.trOpt.textContent);
  ok(/value="gemini"/.test(l.setProviderSel.innerHTML) && l.trOpt.textContent === "我的 AI（最准 · 走 Gemini 额度）", "legacy 原样");
});

// ---------- 调用点（正则查真代码）----------
T("调用点都改成了 aiAsk / aiNeedsKey，块外不再自己判 Gemini/Ollama", function (ok) {
  var outside = src.slice(0, a).concat(src.slice(b + 1)).join(NL);
  ok(!/await \(\(aiProvider==="ollama"\)\?ollamaText\(prompt\):geminiText\(prompt\)\)/.test(outside), "技能拆解、rcAITidy 不再自己分派");
  ok(/txt=await aiAsk\(prompt\);/.test(outside), "技能拆解用 aiAsk");
  ok(/var t=await aiAsk\(prompt\);/.test(outside), "rcAITidy 用 aiAsk");
  ok(!/function aiAsk\(|function aiAskJSON\(/.test(outside), "aiAsk / aiAskJSON 只在块里定义");
  ok(!/aiProvider!=="ollama"&&!apiKey/.test(outside), "「没填 Gemini key」的判断都换成 aiNeedsKey()");
  ok((outside.match(/aiNeedsKey\(\)/g) || []).length >= 3, "aiReady、技能拆解、aiSend 都用 aiNeedsKey()");
  ok(a < ln("// ---------- AI assistant") + 2 && a > ln("// ==== syncdrv:end ===="), "块在 syncdrv:end 之后、AI 助手段开头");
  ok(!/meowly/i.test(stmt("  function trAI(texts,tl,onp){")), "trAI 只是 legacy 那条路（新网站走 meowlyTrBlocks）");
  ok(/translateBlocks\(blocks\.map\(function\(b\)\{return b\.t;\}\),onp,alive\)/.test(outside), "pdfPageTrans 把 alive 传下去");
  ok(/translateBlocks\(bs\.map\(function\(b\)\{return b\.t;\}\),onp,alive\)/.test(outside), "flowTrans 把 alive 传下去");
  ok(/var alive=function\(\)\{return seq===biSeq&&biOn&&curBook===book;\};/.test(outside), "biRun：翻页、关对照、换书后 alive 为 false");
  ok(/await pdfPageTrans\(curPdf\.page\|\|1,null,alive\):await flowTrans\(null,alive\)/.test(outside), "biRun 把 alive 交给这一页的翻译");
  ok(/if\(seq!==biSeq\|\|\(e&&e\.code==="cancelled"\)\)return;/.test(outside), "biRun：取消了的不显示「翻译失败」");
});

// ---------- 整页（jsdom）----------
var P = require("./meowly-page");
var EVENT = { action: "create_event", title: "开会", date: "2026-12-13", start: "15:00", end: "16:00", category: "", reply: "好的，已经加上" };
function pageFetch(log, handler) {
  return function (url, opt) {
    var body = null;
    try { body = opt && opt.body ? JSON.parse(opt.body) : null; } catch (e) { body = null; }
    log.push({ url: String(url), opt: opt || {}, body: body });
    var r = handler(String(url), opt, body);
    return r || new Promise(function () { });
  };
}
function sendAI(env, text) {
  env.$("#ai-btn").click();
  env.$("#ai-input").value = text;
  env.$("#ai-send").click();
}
var pageTests = [];
function PT(name, fn) { pageTests.push([name, fn]); }

PT("新网站：AI 助手说一句 → 走 /api/ai/chat（json 模式）→ 日历里多一条事件", function (ok) {
  var log = [];
  return P.boot({
    store: { tt_aiprovider: "gemini", tt_events: [] },
    fetch: pageFetch(log, function (url) {
      if (url === "/api/ai/chat") return Promise.resolve(res(200, { text: JSON.stringify(EVENT) }));
    })
  }).then(function (env) {
    ok(!("tt_apikey" in env.store), "本机没有 Gemini key");
    sendAI(env, "明天下午三点到四点开会");
    return P.waitFor(function () { return !!env.$("#ai-result .ai-msg.ok"); }, 2000).then(function () {
      var chat = log.filter(function (c) { return c.url === "/api/ai/chat"; });
      ok(chat.length === 1, "发了一次 /api/ai/chat：" + chat.length);
      var c = chat[0] || { opt: { headers: {} }, body: {} };
      ok(c.opt.method === "POST" && c.opt.headers["X-Meowly"] === "1", "POST + X-Meowly");
      ok(c.body.mode === "json" && c.body.prompt === "明天下午三点到四点开会" && c.body.think === false, "json 模式，prompt 是用户原话");
      ok(/你是个人时间管理 App 的助手/.test(c.body.system || ""), "system 是助手的说明");
      ok(!log.some(function (x) { return /generativelanguage|11434/.test(x.url); }), "没碰 Gemini / Ollama");
      var evs = P.getJ(env.store, "tt_events") || [];
      var ev = evs.filter(function (e) { return e.title === "开会"; })[0];
      ok(ev && ev.date === "2026-12-13" && ev.start === "15:00" && ev.end === "16:00", "事件存进日历 " + JSON.stringify(ev));
      ok(/好的，已经加上/.test(env.text("#ai-result")), "显示 AI 的确认");
      ok(env.realErrs().length === 0, "没有页面错误 " + env.realErrs().join(" | "));
      env.close();
    });
  });
});

PT("新网站：服务器的中文错误原样显示、按文字转义（不当 HTML）", function (ok) {
  var log = [], evil = QUOTA_MSG + "<img src=x onerror=alert(1)>";
  return P.boot({
    fetch: pageFetch(log, function (url) {
      if (url === "/api/ai/chat") return Promise.resolve(res(429, errBody("ai_quota", evil)));
    })
  }).then(function (env) {
    sendAI(env, "明天开会");
    return P.waitFor(function () { return !!env.$("#ai-result .ai-msg.err"); }, 2000).then(function () {
      var box = env.$("#ai-result .ai-msg.err");
      ok(box && box.textContent.indexOf(evil) >= 0, "原样显示：" + (box && box.textContent));
      ok(box && !box.querySelector("img"), "没有被当成 HTML");
      ok(log.filter(function (c) { return c.url === "/api/ai/chat"; }).length === 1, "不自动重试");
      env.close();
    });
  });
});

PT("新网站：设置面板只有 Meowly 服务器 / 本机 Ollama，Gemini key 框藏起来；选 Ollama 显示 Ollama 设置", function (ok) {
  return P.boot({ store: { tt_aiprovider: "gemini" } }).then(function (env) {
    env.$("#settings-btn").click();
    var sel = env.$("#set-provider");
    var vals = Array.prototype.map.call(sel.options, function (o) { return o.value + "=" + o.textContent; });
    ok(eq(vals, ["meowly=Meowly 服务器（推荐）", "ollama=本机 Ollama"]), "选项 " + vals.join(" / "));
    ok(sel.value === "meowly", "存着 gemini 也显示成 Meowly 服务器：" + sel.value);
    ok(env.$("#gemini-fields").style.display === "none", "Gemini key 框藏起来");
    ok(env.$("#ollama-fields").style.display === "none", "Ollama 设置也先不显示");
    sel.value = "ollama"; sel.dispatchEvent(new env.w.Event("change"));
    ok(env.$("#gemini-fields").style.display === "none" && env.$("#ollama-fields").style.display === "", "选了 Ollama：显示 Ollama 设置，Gemini 仍藏着");
    sel.value = "meowly"; sel.dispatchEvent(new env.w.Event("change"));
    env.$("#set-save").click();
    ok(P.getJ(env.store, "tt_aiprovider") === "meowly", "保存成 meowly：" + env.store.tt_aiprovider);
    var te = env.$('#tr-engine option[value="ai"]');
    ok(te && te.textContent === "我的 AI（最准 · 用 Meowly 服务器上的模型）", "翻译引擎说明 " + (te && te.textContent));
    ok(env.realErrs().length === 0, "没有页面错误 " + env.realErrs().join(" | "));
    env.close();
  });
});

PT("新网站：看书划一句、引擎「我的 AI」→ 走 /api/ai/translate，标「Meowly AI」；用完额度退回 Google", function (ok) {
  var log = [], quota = false;
  return P.boot({
    store: { tt_trengine: "ai", tt_trlang: "zh-CN", tt_trlangv2: true },
    fetch: pageFetch(log, function (url, opt, body) {
      if (url === "/api/ai/translate") {
        if (quota) return Promise.resolve(res(429, errBody("ai_quota", QUOTA_MSG)));
        return Promise.resolve(res(200, { texts: body.texts.map(function () { return "你好，世界"; }) }));
      }
      if (/translate\.googleapis\.com/.test(url)) return Promise.resolve(res(200, [[["谷歌译文"]]]));
    })
  }).then(function (env) {
    function ask(text) {
      var card = env.d.createElement("div");
      card.className = "dict-card";
      card.innerHTML = '<button class="dict-add" data-trgo="' + text + '">🌐 翻译这段</button>';
      env.d.body.appendChild(card);
      card.querySelector("button").click();
      return P.waitFor(function () { return !!card.querySelector(".rd-tr"); }, 2000).then(function () { return card; });
    }
    return ask("Hello, world.").then(function (card) {
      var tr = log.filter(function (c) { return c.url === "/api/ai/translate"; });
      ok(tr.length === 1 && eq(tr[0].body, { texts: ["Hello, world."], target: "zh-CN" }), "请求 " + JSON.stringify(tr[0] && tr[0].body));
      ok(tr.length === 1 && tr[0].opt.headers["X-Meowly"] === "1", "X-Meowly");
      ok(card.querySelector(".rd-tr").textContent === "你好，世界", "译文");
      ok(/翻译 · Meowly AI/.test(card.textContent), "标注 Meowly AI：" + card.textContent);
      quota = true;
      return ask("Second sentence.");
    }).then(function (card) {
      ok(card.querySelector(".rd-tr").textContent === "谷歌译文", "额度用完 → Google 的译文");
      ok(/Google（AI 不可用：今天的 AI 用量到上限了，明天再试）/.test(card.textContent), "说明退回原因：" + card.textContent);
      ok(log.filter(function (c) { return c.url === "/api/ai/translate"; }).length === 2, "服务器只问了一次（不重试）");
      env.close();
    });
  });
});

PT("旧网站：设置面板、翻译说明、没 key 的提示都和原来一样，不碰 /api/ai", function (ok) {
  var log = [];
  return P.boot({
    url: P.LEGACY, store: { tt_aiprovider: "gemini", tt_trengine: "ai", tt_trlang: "zh-CN", tt_trlangv2: true },
    fetch: pageFetch(log, function (url) {
      if (/translate\.googleapis\.com/.test(url)) return Promise.resolve(res(200, [[["谷歌译文"]]]));
    })
  }).then(function (env) {
    env.$("#settings-btn").click();
    var sel = env.$("#set-provider");
    var vals = Array.prototype.map.call(sel.options, function (o) { return o.value; });
    ok(eq(vals, ["gemini", "ollama"]) && sel.value === "gemini", "选项原样 " + vals.join(","));
    ok(env.$("#gemini-fields").style.display === "", "Gemini key 框照常显示");
    ok(env.$('#tr-engine option[value="ai"]').textContent === "我的 AI（最准 · 走 Gemini 额度）", "翻译说明原样");
    env.$("#settings-close") && env.$("#settings-close").click();
    sendAI(env, "明天开会");
    ok(/还没设置 Gemini API Key/.test(env.text("#ai-result")), "没 key 的提示原样：" + env.text("#ai-result"));
    var card = env.d.createElement("div");
    card.className = "dict-card";
    card.innerHTML = '<button class="dict-add" data-trgo="Hello.">x</button>';
    env.d.body.appendChild(card);
    card.querySelector("button").click();
    return P.waitFor(function () { return !!card.querySelector(".rd-tr"); }, 2000).then(function () {
      ok(/Google（AI 不可用：还没填 Gemini API Key）/.test(card.textContent), "翻译：没 key 照旧退回 Google：" + card.textContent);
      ok(!log.some(function (c) { return /^\/api\/ai\//.test(c.url); }), "一个 /api/ai 请求都没有");
      env.close();
    });
  });
});

Promise.all(pending).then(function () {
  return pageTests.reduce(function (p, t) { return p.then(function () { return T(t[0], t[1]); }); }, Promise.resolve());
}).then(function () {
  console.log("aiprov：通过 " + pass + "  失败 " + fail);
  process.exit(fail ? 1 : 0);
});
