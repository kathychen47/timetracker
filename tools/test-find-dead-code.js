// find-dead-code.js 的测试：什么算"没人用"、删的时候删到哪儿、删完还能不能解析。
// 用内存里拼的小 HTML，外部文件一律传空（opts.corpus = ""），结果不受仓库里其他文件影响。
//   用法：node web/tools/test-find-dead-code.js
"use strict";
var fs = require("fs"), path = require("path");
var acorn = require("acorn");

var pass = 0, fail = 0;
function ok(c, msg) { if (c) pass++; else { fail++; console.log("  x " + msg); } }

var ROOT = path.join(__dirname, "..", "..");
var tool;
try { tool = require("./find-dead-code.js"); }
catch (e) { console.log("  x 加载不了 find-dead-code.js：" + e.message); process.exit(1); }
var findDead = tool.findDead, removeDead = tool.removeDead;

// 拼一页：body 是 IIFE 里面的代码，extra 是 <script> 之外的 HTML
function page(body, extra) {
  return "<!doctype html>\n<html><body>\n" + (extra || "") + "\n<script>\n" +
    "(function(){ \"use strict\";\n" + body + "\n})();\n</script>\n</body></html>\n";
}
var NONE = { corpus: "", keep: [] };
function names(html, opts) { return findDead(html, opts || NONE).map(function (d) { return d.name; }); }
function has(list, n) { return list.indexOf(n) >= 0; }
function parses(html) {
  var s = html.indexOf("<script>\n") + 9, e = html.indexOf("\n</script>");
  try { acorn.parse(html.slice(s, e), { ecmaVersion: "latest" }); return true; } catch (err) { return false; }
}

console.log("");
console.log("== 找没人用的函数和变量 ==");

(function () {
  var html = page([
    "function dead1(){ return 1; }",
    "function used(){ return 2; }",
    "used();",
  ].join("\n"));
  var n = names(html);
  ok(has(n, "dead1"), "dead1 没人调用，应该报出来；实际 " + JSON.stringify(n));
  ok(!has(n, "used"), "used 被调用了，不该报");
  var d = findDead(html, NONE).filter(function (x) { return x.name === "dead1"; })[0];
  ok(d && d.kind === "function", "dead1 的 kind 应为 function");
  ok(d && html.slice(d.start, d.end).indexOf("function dead1") >= 0, "start/end 应该框住 dead1 的声明");
  ok(d && (d.start === 0 || html[d.start - 1] === "\n"), "start 应在行首（整行删）");
})();

(function () {
  var html = page([
    "function chainA(){ chainB(); }",
    "function chainB(){ return 3; }",
  ].join("\n"));
  var n = names(html);
  ok(has(n, "chainA") && !has(n, "chainB"), "第一轮只该报 chainA（chainB 还被 chainA 调着）；实际 " + JSON.stringify(n));
  var r = removeDead(html, NONE);
  ok(has(r.removed, "chainA") && has(r.removed, "chainB"), "removeDead 两轮后 chainA、chainB 都该删掉；实际 " + JSON.stringify(r.removed));
  ok(r.html.indexOf("chainA") < 0 && r.html.indexOf("chainB") < 0, "删完 HTML 里不该再有 chainA / chainB");
  ok(parses(r.html), "删完的 HTML 应能被 acorn 解析");
})();

(function () {
  var html = page("function onHtml(){ return 4; }", '<button onclick="onHtml()">x</button>');
  ok(!has(names(html), "onHtml"), "onHtml 在 onclick 里出现，不该报");
})();

(function () {
  var html = page([
    "function inString(){ return 5; }",
    'const T = {"x": "inString"};',
    "console.log(T);",
  ].join("\n"));
  ok(!has(names(html), "inString"), "inString 在字符串分派表里出现，不该报");
})();

(function () {
  var html = page([
    "var deadVar = 3;",
    "var sideEffect = init();",
    "function init(){ return 6; }",
  ].join("\n"));
  var n = names(html);
  ok(has(n, "deadVar"), "deadVar 没人用、初始值是字面量，应该报；实际 " + JSON.stringify(n));
  ok(!has(n, "sideEffect"), "sideEffect 的初始值有副作用（调了函数），不该报");
  ok(!has(n, "init"), "init 被 sideEffect 的初始值调用，不该报");
  var d = findDead(html, NONE).filter(function (x) { return x.name === "deadVar"; })[0];
  ok(d && d.kind === "var", "deadVar 的 kind 应为 var");
})();

(function () {
  var html = page([
    "let deadLet = [1, \"a\", {b: null, c: [true]}];",
    "const deadArrow = (x) => x + 1;",
    "const deadFnExpr = function(){ return 7; };",
    "var deadNeg = -1, other = 2;",
    "var objWithCall = {a: f()};",
    "var bare;",
    "function f(){ return other + bare; }",
  ].join("\n"));
  var n = names(html);
  ok(has(n, "deadLet"), "只含字面量的数组/对象，没人用，应该报");
  ok(has(n, "deadArrow"), "箭头函数表达式，没人用，应该报");
  ok(has(n, "deadFnExpr"), "函数表达式，没人用，应该报");
  ok(!has(n, "deadNeg"), "一条声明里有两个名字的不碰");
  ok(!has(n, "objWithCall"), "对象里调了函数，算有副作用，不该报");
  ok(!has(n, "bare"), "bare 被 f 用到，不该报");
})();

(function () {
  var html = page([
    "function recur(n){ return n ? recur(n - 1) : 0; }",
    "function propUse(){ return 8; }",
    "var o = {}; o.propUse = 1; console.log(o);",
    "if (window.x) { function nested(){ return 9; } }",
  ].join("\n"));
  var n = names(html);
  ok(has(n, "recur"), "只有自己调自己的函数也算没人用");
  ok(!has(n, "propUse"), "属性名 o.propUse 也算出现（保守），不该报");
  ok(!has(n, "nested"), "不在 IIFE 顶层的声明不碰");
})();

console.log("");
console.log("== 仓库里其他文件、保留名单 ==");

(function () {
  var html = page("function fromTool(){ return 1; }");
  ok(has(names(html), "fromTool"), "没有外部引用时 fromTool 应该报");
  ok(!has(names(html, { corpus: "grab(\"function fromTool(\")", keep: [] }), "fromTool"),
    "web/ 下别的文件提到 fromTool，不该报");
  ok(!has(names(html, { corpus: "fromToolX", keep: [] }), "fromToolX") && has(names(html, { corpus: "fromToolX", keep: [] }), "fromTool"),
    "外部文件只有 fromToolX（不是整词）时 fromTool 仍该报");
  ok(!has(names(html, { corpus: "", keep: ["fromTool"] }), "fromTool"), "在保留名单里的不该报");
  ok(Array.isArray(tool.KEEP), "应导出保留名单 KEEP（数组）");
})();

(function () {
  var html = page("function nobody(){ return 1; }\neval(\"1\");");
  var threw = false;
  try { findDead(html, NONE); } catch (e) { threw = /eval/.test(e.message); }
  ok(threw, "IIFE 里有 eval 时分析不可靠，应抛错并在信息里说 eval");
  var html2 = page("function nobody(){ return 1; }\nsetTimeout(\"go()\", 10);");
  var threw2 = false;
  try { findDead(html2, NONE); } catch (e) { threw2 = /setTimeout/.test(e.message); }
  ok(threw2, "setTimeout 传字符串时应抛错");
  var html3 = page("function nobody(){ return 1; }\nvar m = {eval: 1}; m.eval = 2; console.log(m);\nsetTimeout(function(){}, 10);");
  var threw3 = false;
  try { findDead(html3, NONE); } catch (e) { threw3 = true; }
  ok(!threw3, "属性名叫 eval、setTimeout 传函数，都不该抛错");
})();

console.log("");
console.log("== 删除范围 ==");

(function () {
  var html = page([
    "used2();",
    "",
    "// 这条说明隔了一个空行，要留着",
    "",
    "// 紧挨着的说明",
    "// 第二行说明",
    "function deadC(){",
    "  return 10;",
    "}",
    "",
    "function used2(){ return 11; }",
  ].join("\n"));
  var r = removeDead(html, NONE);
  ok(has(r.removed, "deadC"), "deadC 应被删掉");
  ok(r.html.indexOf("紧挨着的说明") < 0 && r.html.indexOf("第二行说明") < 0, "紧挨在上面的 // 注释应一起删掉");
  ok(r.html.indexOf("这条说明隔了一个空行，要留着") >= 0, "隔一个空行的注释应保留");
  ok(r.html.indexOf("\n\n\n") < 0, "删完不该留下连着的两个以上空行");
  ok(r.html.indexOf("function used2(){ return 11; }") >= 0, "后面的 used2 应原样保留");
  ok(parses(r.html), "删完的 HTML 应能被 acorn 解析");
})();

(function () {
  // 分节标题加总说明是写给后面一整组代码的，组里头一个没人用了，说明也还要留给后面的
  var html = page([
    "used6();",
    "",
    "// ---------- 分节标题 ----------",
    "// 这一节的总说明，讲的是下面一整组",
    "var deadH = 1;",
    "function used6(){ return 18; }",
    "// ===== 另一节 =====",
    "function deadH2(){ return 19; }",
  ].join("\n"));
  var r = removeDead(html, NONE);
  ok(has(r.removed, "deadH") && has(r.removed, "deadH2"), "deadH、deadH2 应被删掉；实际 " + JSON.stringify(r.removed));
  ok(r.html.indexOf("分节标题") >= 0 && r.html.indexOf("这一节的总说明") >= 0 && r.html.indexOf("另一节") >= 0,
    "紧挨着的注释里有分节标题（// ---- / // ====）时整段留着");
  ok(r.html.indexOf("var deadH") < 0 && r.html.indexOf("function deadH2") < 0, "声明本身照删");
})();

(function () {
  var html = page([
    "function deadT(){ return 12; }   // 行尾注释跟着一起删",
    "used3();",
    "function used3(){ return 13; }",
  ].join("\n"));
  var r = removeDead(html, NONE);
  ok(has(r.removed, "deadT") && r.html.indexOf("行尾注释跟着一起删") < 0, "声明行尾的 // 注释跟着整行删");
  ok(r.html.indexOf("used3();\nfunction used3") >= 0, "相邻的行不受影响");
})();

(function () {
  // 和别的代码挤在同一行：不整行删，只删声明本身，同一行的其他代码原样留下
  var html = page([
    "used4(); function deadS(){ return 14; } function used4(){ return 15; }",
  ].join("\n"));
  var r = removeDead(html, NONE);
  ok(has(r.removed, "deadS"), "同一行里的 deadS 也该删掉");
  ok(r.html.indexOf("used4(); function used4(){ return 15; }") >= 0, "同一行的其他代码应原样保留；实际 " + JSON.stringify(r.html.split("\n")[5]));
  ok(parses(r.html), "删完的 HTML 应能被 acorn 解析");
})();

(function () {
  // 前一句没分号、后一句以 ( 开头：中间的声明一删，两句就粘成一句（1(function…)()）。宁可不删，报错让人看
  var html = page([
    "var a = 1",
    "function deadAsi(){ return 20; }",
    "(function(){ console.log(a); })()",
  ].join("\n"));
  ok(has(names(html), "deadAsi"), "deadAsi 本身算没人用");
  var msg = "";
  try { removeDead(html, NONE); } catch (e) { msg = e.message; }
  ok(/deadAsi/.test(msg) && /分号/.test(msg), "删了会让前后两句粘在一起时应抛错，信息里有名字和「分号」；实际 " + JSON.stringify(msg));
})();

(function () {
  var html = page("function deadR(){ return 16; }\r\nused5();\r\nfunction used5(){ return 17; }");
  var r = removeDead(html, NONE);
  ok(has(r.removed, "deadR") && r.html.indexOf("\r\nused5();") < 0 && r.html.indexOf("used5();") >= 0,
    "CRLF 的行也能整行删掉，不留半个换行");
})();

console.log("");
console.log("== 真实的 index.html ==");

(function () {
  var html = fs.readFileSync(path.join(ROOT, "web", "index.html"), "utf8");
  var list = findDead(html);
  ok(Array.isArray(list), "findDead(index.html) 应返回数组");
  ok(list.every(function (d) { return d.name && (d.kind === "function" || d.kind === "var") && d.start < d.end; }),
    "每一项都应有 name、kind、start < end");
})();

console.log("");
console.log((fail ? "x " + fail + " 条不通过，" : "") + "v " + pass + " 条通过");
process.exit(fail ? 1 : 0);
