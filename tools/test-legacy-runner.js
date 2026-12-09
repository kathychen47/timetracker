// run-legacy-tests.js 自己的测试：分类、超时、--browser、--only、退出码。
//   用法：node web/tools/test-legacy-runner.js
var fs = require("fs"), os = require("os"), path = require("path"), cp = require("child_process");

var pass = 0, fail = 0;
function ok(c, msg) { if (c) pass++; else { fail++; console.log("  x " + msg); } }

var RUNNER = path.join(__dirname, "run-legacy-tests.js");
var ROOT = path.join(__dirname, "..", "..");
// 浏览器标记要拼出来，不然本文件自己会被归成浏览器测试
var MARK = "--head" + "less=new";

var tmp = fs.mkdtempSync(path.join(os.tmpdir(), "legacy-runner-"));
var files = {
  "test-pass.js": 'console.log("RAN:pass"); process.exit(0);\n',
  "test-fail.js": 'console.log("RAN:fail"); process.exit(1);\n',
  "test-chrome.js": '// 用 ' + MARK + ' 起 Chrome\nconsole.log("RAN:chrome"); process.exit(1);\n',
  "test-slow.js": 'console.log("RAN:slow"); setTimeout(function () {}, 5000);\n',
  "test-x.py": "import sys\nprint('RAN:py')\nsys.exit(0)\n",
  "helper.js": 'console.log("RAN:helper");\n',
};
Object.keys(files).forEach(function (f) { fs.writeFileSync(path.join(tmp, f), files[f]); });

function run(args) {
  var r = cp.spawnSync(process.execPath, [RUNNER].concat(args), { cwd: ROOT, encoding: "utf8", timeout: 60000 });
  return { code: r.status, out: (r.stdout || "") + (r.stderr || "") };
}

var runner;
try { runner = require(RUNNER); } catch (e) { runner = null; }
ok(runner && typeof runner.classify === "function" && typeof runner.listTests === "function", "导出 classify 和 listTests");

if (runner) {
  var kinds = {};
  runner.listTests(tmp).forEach(function (t) { kinds[t.file] = t.kind; });
  ok(kinds["test-pass.js"] === "node" && kinds["test-chrome.js"] === "browser" && kinds["test-x.py"] === "python", "分类：" + JSON.stringify(kinds));
  ok(!("helper.js" in kinds), "不是 test-* 的文件不算测试");
  ok(runner.classify("a.js", "x " + MARK) === "browser" && runner.classify("a.py", "") === "python" && runner.classify("a.js", "") === "node", "classify 直接调用");

  var real = runner.listTests(path.join(__dirname)).filter(function (t) { return t.kind === "browser"; })
    .map(function (t) { return t.file; }).sort();
  var want = ["test-ext-place.js", "test-ldoce.js", "test-pomomode.js", "test-realclick.js", "test-wholebook.js", "test-wordwall.js"];
  ok(JSON.stringify(real) === JSON.stringify(want), "web/tools 里的浏览器测试恰好是那 6 个，实际 " + real.join(","));
  var self = runner.listTests(path.join(__dirname)).filter(function (t) { return t.file === "test-legacy-runner.js"; })[0];
  ok(self && self.kind === "node", "本文件是普通 Node 测试");
}

var d = run(["--dir", tmp, "--timeout", "2"]);
ok(d.code === 1, "默认模式有失败时退出 1，实际 " + d.code);
ok(d.out.indexOf("失败 2") >= 0, "fail + slow（超时）两个失败");
ok(d.out.indexOf("test-fail.js") >= 0 && d.out.indexOf("test-slow.js") >= 0, "列出失败的文件");
ok(d.out.indexOf("RAN:chrome") < 0, "默认模式不跑浏览器测试");
ok(d.out.indexOf("RAN:pass") >= 0 && d.out.indexOf("RAN:py") >= 0, "Node 和 Python 测试都跑了");
ok(d.out.indexOf("RAN:helper") < 0, "不跑 test-* 以外的文件");

var b = run(["--dir", tmp, "--browser"]);
ok(b.code === 1, "--browser 退出 1，实际 " + b.code);
ok(b.out.indexOf("RAN:chrome") >= 0 && b.out.indexOf("RAN:pass") < 0, "--browser 只跑浏览器测试");

var o = run(["--dir", tmp, "--only", "pass"]);
ok(o.code === 0, "--only pass 退出 0，实际 " + o.code);
ok(o.out.indexOf("通过 1") >= 0 && o.out.indexOf("RAN:fail") < 0, "--only 只跑名字含子串的");

fs.rmSync(tmp, { recursive: true, force: true });

console.log("");
console.log("== 旧测试运行器 ==");
console.log("  通过 " + pass + "  失败 " + fail);
process.exit(fail ? 1 : 0);
