// 找出 index.html 里没有任何地方用到的函数和变量；可以顺手删掉。
//
// 整段 JS 包在一个 "use strict" 的 IIFE 里，里面的名字外面拿不到（只有显式挂到 window 上的才行，
// 而挂的那一句本身就是对这个名字的引用）。所以一个顶层名字只要在下面三处都找不到，就确实没人用：
//   1. IIFE 里除了它自己那段声明，没有任何同名的 Identifier（属性名 a.foo、对象键 {foo: 1} 也算 —— 保守）；
//   2. index.html 全文里，除了要删的那几行，没有以单词边界出现的同名字符串（onclick="foo()"、分派表里的字符串）；
//   3. web/ 和 meeting-skill/ 下其他已跟踪的文件都没提到它（旧测试按函数名从 index.html 里切代码，
//      扩展、主题也可能伸手进页面）。
// 只看 IIFE 顶层的函数声明，和只有一个名字、初始值没有副作用（字面量、函数/箭头函数表达式、
// 只含字面量的对象/数组）的 var/let/const。宁可漏删，不可错删。
// 例外：IIFE 里一旦出现 eval / new Function / with / 给 setTimeout、setInterval 传字符串，
// 字符串就能拼出任何名字，上面的判断不再可靠 —— 直接报错，不做判断。
//
// 删除范围：声明所在的整行，加上紧挨在上面、中间没有空行的 // 注释行 —— 但这几行注释里有
// 分节标题（// ----、// ====）时整段留着：那是写给后面一整组代码的。声明和别的代码挤在同一行时
// 只删声明本身。删完上下都是空行的，顺手去掉一个，不留成片空行。
//
//   用法：node web/tools/find-dead-code.js [--check] [--fix]
//     默认    打印清单（行号、种类、名字，会一起删掉几行注释）
//     --check 有没人用的就退出 1（CI 用）
//     --fix   反复删，直到没有新的（删掉一个函数，它调用的函数可能也跟着没人用了），打印删了哪些
"use strict";
const fs = require("fs");
const path = require("path");
const cp = require("child_process");
const acorn = require("acorn");

const ROOT = path.join(__dirname, "..", "..");
const INDEX = "web/index.html";
// 规则 3 搜这些目录下已跟踪的文件
const SCOPES = ["web", "meeting-skill"];
// 这两个文件自己会写到测试里虚构的名字，不算"别处用到"
const SELF = ["web/tools/find-dead-code.js", "web/tools/test-find-dead-code.js"];

// 保留名单：上面三条判断为没人用、但人工看过决定留下的名字。每个都写清楚为什么。
// 2026-12 审查时没找到能按字符串够到 IIFE 里名字的写法：没有 eval / new Function / with / 字符串定时器，
// 页面和 JS 字符串里没有 onclick 这类内联处理器，挂到 window 上的只有 __ttLastClick 和 __SB，
// 没有 x[拼出来的名字]() 这种调用（[a+b] 取的全是数据表）。所以这里只有"测试换了个写法在用"的。
const KEEP = [
  // 录音转进日历。没人调用，但 test-gqueue.js 数 index.html 里 "gcalApply(ev,true)" 要 >= 3 处
  // （番茄钟、录音、背单词），录音那一处就在这个函数里，删了测试就挂。
  "recToCalendar",
];

const WORD = /[A-Za-z0-9_$]+/g;

// 一段文本里出现过的"整词"（[A-Za-z0-9_$] 连成的一串），name -> [位置…]；only 给了就只记这些名字
function wordsOf(text, only) {
  const m = new Map();
  WORD.lastIndex = 0;
  for (let r = WORD.exec(text); r; r = WORD.exec(text)) {
    if (only && !only.has(r[0])) continue;
    if (!m.has(r[0])) m.set(r[0], []);
    m.get(r[0]).push(r.index);
  }
  return m;
}

// 内联 <script>：单独一行的 <script> 到下一行单独的 </script> 之间（和 parse-check.js 一样）
function scriptBlocks(html) {
  const out = [];
  const re = /^[ \t]*<script>[ \t]*\r?$/gm;
  for (let m = re.exec(html); m; m = re.exec(html)) {
    const start = html.indexOf("\n", m.index) + 1;
    const close = /^[ \t]*<\/script>[ \t]*\r?$/gm;
    close.lastIndex = start;
    const c = close.exec(html);
    if (!start || !c) break;
    out.push({ start, end: Math.max(start, c.index - 1) });
    re.lastIndex = c.index;
  }
  return out;
}

// 包住一切的 IIFE 的函数体（照抄 scan-scope.js）
function findIIFE(ast) {
  for (const st of ast.body) {
    if (st.type !== "ExpressionStatement") continue;
    let x = st.expression;
    if (x.type === "UnaryExpression") x = x.argument;
    if (x.type === "CallExpression" &&
        (x.callee.type === "FunctionExpression" || x.callee.type === "ArrowFunctionExpression"))
      return x.callee.body;
  }
  return null;
}

function walk(node, visit, parent) {
  visit(node, parent);
  for (const k in node) {
    if (k === "loc") continue;
    const v = node[k];
    if (Array.isArray(v)) { for (const c of v) if (c && typeof c.type === "string") walk(c, visit, node); }
    else if (v && typeof v.type === "string") walk(v, visit, node);
  }
}

const TIMERS = new Set(["setTimeout", "setInterval"]);
function calleeName(c) {
  if (c.type === "Identifier") return c.name;
  if (c.type === "MemberExpression" && !c.computed && c.property.type === "Identifier") return c.property.name;
  return "";
}
// 能让字符串变成代码的写法；有一处就返回它的名字
function unsafeReason(body) {
  let why = "";
  // a.eval、{eval: 1} 只是属性名，不是那个 eval
  const isPropName = (n, p) => p && !p.computed &&
    ((p.type === "MemberExpression" && p.property === n) || (p.type === "Property" && p.key === n && !p.shorthand));
  walk(body, (n, p) => {
    if (why) return;
    if (n.type === "WithStatement") why = "with";
    else if (n.type === "Identifier" && n.name === "eval" && !isPropName(n, p)) why = "eval";
    else if ((n.type === "CallExpression" || n.type === "NewExpression") && calleeName(n.callee) === "Function") why = "new Function";
    else if (n.type === "CallExpression" && TIMERS.has(calleeName(n.callee)) && n.arguments[0]) {
      const a = n.arguments[0];
      if ((a.type === "Literal" && typeof a.value === "string") || a.type === "TemplateLiteral" || a.type === "BinaryExpression")
        why = calleeName(n.callee) + "(字符串)";
    }
  });
  return why;
}

// 字面量，或者只由字面量组成的数组/对象
function isLiteralish(n) {
  if (!n) return false;
  if (n.type === "Literal") return true;
  if (n.type === "TemplateLiteral") return n.expressions.length === 0;
  if (n.type === "UnaryExpression") return ["-", "+", "!"].includes(n.operator) && n.argument.type === "Literal";
  if (n.type === "ArrayExpression") return n.elements.every((e) => e === null || isLiteralish(e));
  if (n.type === "ObjectExpression")
    return n.properties.every((p) => p.type === "Property" && !p.computed && p.kind === "init" && !p.method && isLiteralish(p.value));
  return false;
}
function isPureInit(init) {
  return !init || isLiteralish(init) || init.type === "FunctionExpression" || init.type === "ArrowFunctionExpression";
}

// IIFE 顶层的候选声明
function candidates(body) {
  const out = [];
  for (const st of body.body) {
    if (st.type === "FunctionDeclaration" && st.id) out.push({ name: st.id.name, kind: "function", node: st });
    else if (st.type === "VariableDeclaration" && st.declarations.length === 1) {
      const d = st.declarations[0];
      if (d.id.type === "Identifier" && isPureInit(d.init)) out.push({ name: d.id.name, kind: "var", node: st });
    }
  }
  return out;
}

const lineStartOf = (html, i) => html.lastIndexOf("\n", i - 1) + 1;
const lineEndOf = (html, i) => { const j = html.indexOf("\n", i); return j < 0 ? html.length : j; };
const isBlank = (s) => /^[ \t\r]*$/.test(s);

// 分节标题：// ----、// ====、// ── 这类开头的注释行
const SECTION = /^[ \t]*\/\/[ \t]*(-{3,}|={3,}|─{2,}|━{2,}|#{2,}|\*{3,})/;

// 紧挨在 ls 那行上面、中间没有空行的 // 注释行从哪儿开始（必须真是注释，不是字符串里的 //）。
// 这几行里有分节标题的，整段是写给后面一组代码的，不跟着删，原样返回 ls。
function commentsAbove(html, ls, lineComments) {
  let start = ls;
  while (start > 0) {
    const ps = lineStartOf(html, start - 1), line = html.slice(ps, start - 1);
    const at = line.search(/\S/);
    if (at < 0 || !line.startsWith("//", at) || !lineComments.has(ps + at)) break;
    if (SECTION.test(line)) return ls;
    start = ps;
  }
  return start;
}

// 要删的字符范围 [start, end)。lineComments：脚本里每条 // 注释的起点（html 里的位置）
function removalRange(html, s, e, lineComments) {
  const ls = lineStartOf(html, s), le = lineEndOf(html, e);
  const alone = isBlank(html.slice(ls, s)) && /^[ \t;]*(\/\/.*)?\r?$/.test(html.slice(e, le));
  if (!alone) {
    // 和别的代码挤在同一行：只删声明本身和它后面的空格；删完行尾只剩空白的，把前面的空格也去掉
    let a = s, b = e;
    while (html[b] === " " || html[b] === "\t") b++;
    if (b === le || html[b] === "\r") { b = e; while (a > ls && (html[a - 1] === " " || html[a - 1] === "\t")) a--; }
    return { start: a, end: b };
  }
  const start = commentsAbove(html, ls, lineComments);
  const end = le < html.length ? le + 1 : le;
  // 上下都是空行时去掉下面那个，不留成片空行
  if (start > 0 && end < html.length) {
    const prev = html.slice(lineStartOf(html, start - 1), start - 1);
    const nextEnd = lineEndOf(html, end);
    if (isBlank(prev) && isBlank(html.slice(end, nextEnd))) return { start, end: Math.min(html.length, nextEnd + 1) };
  }
  return { start, end };
}

// 规则 3 的文本：web/、meeting-skill/ 下已跟踪的文件，除了 index.html 和本工具自己
function defaultCorpus() {
  const r = cp.spawnSync("git", ["ls-files", "-z", "--", ...SCOPES], { cwd: ROOT, encoding: "utf8", maxBuffer: 1 << 26 });
  if (r.error || r.status !== 0) throw new Error("git ls-files 跑不了，找不到要对照的文件：" + (r.error ? r.error.message : r.stderr));
  return r.stdout.split("\0")
    .filter((f) => f && f !== INDEX && !SELF.includes(f) && fs.existsSync(path.join(ROOT, f)))
    .map((f) => fs.readFileSync(path.join(ROOT, f), "utf8"))
    .join("\n");
}
function corpusWords(opts) {
  if (opts.corpusWords) return opts.corpusWords;
  return new Set(wordsOf(opts.corpus === undefined ? defaultCorpus() : String(opts.corpus)).keys());
}

// 一个 <script> 块里的候选，带上 html 里的删除范围
function blockCandidates(html, blk) {
  const js = html.slice(blk.start, blk.end);
  const lineComments = new Set();
  const ast = acorn.parse(js, {
    ecmaVersion: "latest", ranges: true,
    onComment: (block, _text, s) => { if (!block) lineComments.add(blk.start + s); },
  });
  const body = findIIFE(ast);
  if (!body) return null;
  const why = unsafeReason(body);
  if (why) throw new Error("IIFE 里用了 " + why + "：字符串能拼出任何名字，按名字找引用不可靠，不做判断");
  const ids = new Map();
  walk(body, (n) => {
    if (n.type !== "Identifier") return;
    if (!ids.has(n.name)) ids.set(n.name, []);
    ids.get(n.name).push(blk.start + n.start);
  });
  return candidates(body).map((c) => {
    const r = removalRange(html, blk.start + c.node.start, blk.start + c.node.end, lineComments);
    return { name: c.name, kind: c.kind, start: r.start, end: r.end, ids: ids.get(c.name) || [] };
  });
}

function findDead(html, opts) {
  opts = opts || {};
  const keep = new Set(opts.keep || KEEP);
  let all = [], seen = false;
  for (const blk of scriptBlocks(html)) {
    const cs = blockCandidates(html, blk);
    if (cs) { seen = true; all = all.concat(cs); }
  }
  if (!seen && scriptBlocks(html).length) throw new Error("没找到包住一切的 IIFE");
  const outside = (c, pos) => pos < c.start || pos >= c.end;
  all = all.filter((c) => !keep.has(c.name) && !c.ids.some((p) => outside(c, p)));     // 规则 1
  if (!all.length) return [];
  const text = wordsOf(html, new Set(all.map((c) => c.name)));
  all = all.filter((c) => !(text.get(c.name) || []).some((p) => outside(c, p)));             // 规则 2
  if (!all.length) return [];
  const ext = corpusWords(opts);
  return all.filter((c) => !ext.has(c.name))                                          // 规则 3
    .map((c) => ({ name: c.name, kind: c.kind, start: c.start, end: c.end }));
}

// IIFE 顶层每条语句的源码（html 里的位置 + 文本）
function topStatements(html) {
  const out = [];
  for (const blk of scriptBlocks(html)) {
    const body = findIIFE(acorn.parse(html.slice(blk.start, blk.end), { ecmaVersion: "latest" }));
    if (body) for (const st of body.body) out.push({ start: blk.start + st.start, end: blk.start + st.end, text: html.slice(blk.start + st.start, blk.start + st.end) });
  }
  return out;
}

// 删掉 take 里的范围。删完别的语句必须一字不差：前一句没分号、后一句以 ( [ ` 开头时，
// 中间那句一删，两句会被自动分号插入粘成一句 —— 还能解析，意思全变了。遇到就报错，不删。
function cut(html, take) {
  const names = take.map((d) => d.name).join(" ");
  const inside = (st) => take.some((d) => st.start >= d.start && st.end <= d.end);
  const want = topStatements(html).filter((st) => !inside(st)).map((st) => st.text);
  let out = html;
  for (let i = take.length - 1; i >= 0; i--) out = out.slice(0, take[i].start) + out.slice(take[i].end);
  let got;
  try { got = topStatements(out).map((st) => st.text); }
  catch (e) { throw new Error("删掉 " + names + " 之后解析不了：" + e.message); }
  const bad = got.findIndex((t, i) => t !== want[i]);
  if (bad >= 0 || got.length !== want.length)
    throw new Error("删掉 " + names + " 之后，别的语句跟着变了（多半是前一句没写分号、后一句以 ( 或 [ 开头）。" +
      "先给前一句补上分号，或者把名字加进 KEEP。变了的那句：" + String(got[bad] || want[got.length] || "").slice(0, 80));
  return out;
}

// 反复找、反复删，直到没有新的。一轮里的范围有重叠的，后面那个留到下一轮
function removeDead(html, opts) {
  opts = Object.assign({}, opts || {});
  opts.corpusWords = corpusWords(opts);
  const removed = [];
  for (;;) {
    const dead = findDead(html, opts).sort((a, b) => a.start - b.start);
    const take = [];
    for (const d of dead) if (!take.length || d.start >= take[take.length - 1].end) take.push(d);
    if (!take.length) break;
    html = cut(html, take);
    take.forEach((d) => removed.push(d.name));
  }
  return { html, removed };
}

module.exports = { findDead, removeDead, KEEP };

// ---- 命令行 ----
const lineNo = (html, i) => html.slice(0, i).split("\n").length;
const lineCount = (html) => html.split("\n").length - (html.endsWith("\n") ? 1 : 0);

function printList(html, dead) {
  for (const d of dead) {
    const first = html.slice(d.start, d.end).split("\n").find((l) => /\S/.test(l) && !/^\s*\/\//.test(l)) || "";
    const notes = html.slice(d.start, d.end).split("\n").filter((l) => /^\s*\/\//.test(l)).length;
    console.log("  " + String(lineNo(html, d.start)).padStart(6) + "  " + d.kind.padEnd(8) + " " + d.name.padEnd(24) +
      (notes ? " (+" + notes + " 行注释)" : "") + "  " + first.trim().slice(0, 60));
  }
}

function main(argv) {
  const file = path.join(ROOT, INDEX);
  const html = fs.readFileSync(file, "utf8");
  if (argv.includes("--fix")) {
    const r = removeDead(html);
    if (r.removed.length) fs.writeFileSync(file, r.html);
    console.log("删掉 " + r.removed.length + " 个：" + r.removed.join(" "));
    console.log("index.html " + Buffer.byteLength(html) + " → " + Buffer.byteLength(r.html) + " 字节，" +
      lineCount(html) + " → " + lineCount(r.html) + " 行");
    return 0;
  }
  const dead = findDead(html).sort((a, b) => a.start - b.start);
  console.log("== 没人用的函数和变量 ==");
  printList(html, dead);
  console.log(dead.length ? "  共 " + dead.length + " 个（--fix 会删掉它们，以及删完之后新变成没人用的）" : "v 没有");
  return argv.includes("--check") && dead.length ? 1 : 0;
}

if (require.main === module) {
  try { process.exitCode = main(process.argv.slice(2)); }
  catch (e) { console.error("x " + e.message); process.exitCode = 2; }
}
