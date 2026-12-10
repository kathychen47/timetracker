// 录音录完自动记进日历。10 月照 Otter 重做录音页时，「结束后记入日历」的勾选框连同调用一起删掉了，
// recToCalendar 从此没人调；现在改成录完一律自动记（不再要勾选）。
// 从 index.html 里抽出真的 recFinish 和 recToCalendar，桩掉页面上的其他东西来跑。
//   用法：node web/tools/test-reccal.js
const fs = require("fs"), path = require("path"), vm = require("vm");
const html = fs.readFileSync(path.join(__dirname, "..", "index.html"), "utf8");

function grab(startPat, endPat) {
  const lines = html.split(/\r?\n/);
  const s = lines.findIndex(l => l.indexOf(startPat) >= 0);
  if (s < 0) throw new Error("抽不到 " + startPat);
  const e = lines.findIndex((l, i) => i >= s && l.indexOf(endPat) >= 0);
  if (e < 0) throw new Error("抽不到结尾 " + endPat);
  return lines.slice(s, e + 1).join("\n");
}
const SRC_FINISH = grab("async function recFinish(){", "recDiarize(recs[0],true);}");
const SRC_TOCAL = grab("function recToCalendar(r){", 'renderCal();}catch(e){}}');

let pass = 0, fail = 0;
function ok(cond, msg) { if (cond) pass++; else { fail++; console.log("  x " + msg); } }

// 一套新的沙盒：dur 秒的录音，putFails = 音频写不进本机数据库
function sandbox(dur, opts) {
  opts = opts || {};
  const el = id => (id === "rec-livetitle" ? { textContent: opts.title || "" }
    : id === "rec-lang" ? { value: "zh-CN" } : { classList: { remove() {} }, hidden: false });
  const ctx = {
    console, Date, Math, String, Blob: function () { this.size = 1234; },
    document: { getElementById: el },
    recChunks: [], recBlobType: "audio/webm", recLines: opts.lines || [{ s: "第一句话", t: 0 }], recT0: 1,
    recs: [], events: [], saved: {}, gcalCalls: [], notes: [], SRC: true, state: { tab: "rec" },
    gcalAuto: { pomo: opts.gcal !== false },
    segFlush() {}, recElapsed: () => dur, uid: () => "x1",
    pad: n => (n < 10 ? "0" : "") + n,
    fmt: d => d.getFullYear() + "-" + (d.getMonth() + 1 < 10 ? "0" : "") + (d.getMonth() + 1) + "-" + (d.getDate() < 10 ? "0" : "") + d.getDate(),
    recPut: async () => { if (opts.putFails) throw new Error("满了"); },
    recAttachLive() {}, saveRecs() {}, recRenderList() {}, recOpen() {}, ttAlert() {},
    recNote(m) { ctx.notes.push(m); }, tsLabel: s => s + "s",
    load: (k, d) => d, whisperRedo() {}, recDiarize() {},
    autoCat: () => ({ cat: "study", sub: "meeting" }),
    save(k, v) { ctx.saved[k] = v; },
    gcalApply(ev, b) { ctx.gcalCalls.push([ev.id, b]); },
    renderCal() {},
  };
  vm.createContext(ctx);
  vm.runInContext(SRC_TOCAL + "\n" + SRC_FINISH, ctx);
  return ctx;
}

(async function () {
  console.log("");
  console.log("== 录完自动记进日历 ==");
  let c = sandbox(90, { title: "组会" });
  await c.recFinish();
  ok(c.recs.length === 1, "录音存下来了");
  ok(c.events.length === 1, "日历里多了一条（得 " + c.events.length + "）");
  const ev = c.events[0] || {};
  ok(ev.title === "组会", "标题是录音标题：" + ev.title);
  ok(ev.done === true, "记成已完成");
  ok(ev.cat === "study" && ev.sub === "meeting", "分类按标题自动猜");
  ok(ev.note === "第一句话", "备注是第一句话");
  const toMin = s => +s.slice(0, 2) * 60 + +s.slice(3, 5);
  const span = (toMin(ev.end) - toMin(ev.start) + 1440) % 1440;
  ok(span === 1 || span === 2, "时长按录音算（90 秒 → 1–2 分钟的格子），得 " + ev.start + "–" + ev.end);
  ok(c.saved.tt_events === c.events, "events 存盘了");
  ok(c.gcalCalls.length === 1 && c.gcalCalls[0][1] === true, "开了 Google 日历自动同步的，跟着推一次");

  console.log("");
  console.log("== 边界 ==");
  c = sandbox(0.5);
  await c.recFinish();
  ok(c.recs.length === 0 && c.events.length === 0, "太短（<1 秒）不存录音，也不记日历");
  c = sandbox(60, { putFails: true });
  await c.recFinish();
  ok(c.recs.length === 1 && c.events.length === 1, "音频没写进去、文字存下来了 → 照样记日历");
  c = sandbox(60, { gcal: false });
  await c.recFinish();
  ok(c.events.length === 1 && c.gcalCalls.length === 0, "没开 Google 日历自动同步 → 只记本地");
  c = sandbox(60, { lines: [] });
  await c.recFinish();
  ok(c.events.length === 1 && c.events[0].note === null, "一句都没识别出来 → 照样记，备注为空");

  console.log("");
  console.log((fail ? "x" : "v") + " " + pass + " 条通过" + (fail ? "，" + fail + " 条失败" : ""));
  process.exit(fail ? 1 : 0);
})().catch(e => { console.log("x 测试本身出错：" + e.message); process.exit(1); });
