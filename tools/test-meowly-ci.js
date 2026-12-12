// test-meowly-tabs.js、test-meowly-boot.js 缺构建产物（web/js/meowly-sync.js）或依赖时：本机跳过、退出 0；
// CI 里（process.env.CI）算失败、退出 1，并说清缺什么（PR C 复审 M6）—— CI 先装依赖、先构建，缺了就是哪里坏了。
// 把这两个脚本连同 meowly-page.js、index.html 拷进临时目录跑：那里没有构建产物，也没有 client-sync 的依赖；
// jsdom 从仓库根的 node_modules 找（NODE_PATH）。
//   用法：node web/tools/test-meowly-ci.js
var fs = require("fs"), os = require("os"), path = require("path"), cp = require("child_process");

var pass = 0, fail = 0;
function ok(c, msg) { if (c) pass++; else { fail++; console.log("  x " + msg); } }

var ROOT = path.join(__dirname, "..", "..");
var tmp = fs.mkdtempSync(path.join(os.tmpdir(), "meowly-ci-"));
var tools = path.join(tmp, "web", "tools");
fs.mkdirSync(tools, { recursive: true });
["test-meowly-tabs.js", "test-meowly-boot.js", "meowly-page.js"].forEach(function (f) {
  fs.copyFileSync(path.join(__dirname, f), path.join(tools, f));
});
fs.copyFileSync(path.join(__dirname, "..", "index.html"), path.join(tmp, "web", "index.html"));

// ci：undefined = 环境里没有 CI；否则 CI 设成这个值
function run(file, ci) {
  var env = Object.assign({}, process.env, { NODE_PATH: path.join(ROOT, "node_modules") });
  delete env.CI;
  if (ci !== undefined) env.CI = ci;
  var r = cp.spawnSync(process.execPath, [path.join(tools, file)], { cwd: tmp, env: env, encoding: "utf8", timeout: 120000 });
  return { code: r.status, out: (r.stdout || "") + (r.stderr || "") };
}
function brief(r) { return "退出 " + r.code + "：" + r.out.trim().split("\n").slice(-3).join(" / "); }

try {
  var t = run("test-meowly-tabs.js");
  ok(t.code === 0 && /跳过：多标签页换账号/.test(t.out), "本机（没有 CI）缺构建产物：跳过、退出 0 —— " + brief(t));
  var f = run("test-meowly-tabs.js", "false");
  ok(f.code === 0 && /跳过/.test(f.out), "CI=false 不算 CI：照样跳过 —— " + brief(f));
  var tc = run("test-meowly-tabs.js", "true");
  ok(tc.code === 1, "CI 里缺构建产物：多标签页测试退出 1 —— " + brief(tc));
  ok(/CI 里缺 web\/js\/meowly-sync\.js/.test(tc.out) && /不能跳过/.test(tc.out), "说清缺什么 —— " + brief(tc));
  var bc = run("test-meowly-boot.js", "true");
  ok(bc.code === 1, "CI 里缺构建产物：启动测试退出 1 —— " + brief(bc));
  ok(/CI 里缺 web\/js\/meowly-sync\.js/.test(bc.out) && /fake-indexeddb/.test(bc.out) && /不能跳过/.test(bc.out), "说清缺什么 —— " + brief(bc));
} finally {
  fs.rmSync(tmp, { recursive: true, force: true });
}

console.log("meowly 测试在 CI 里不悄悄跳过：通过 " + pass + "  失败 " + fail);
process.exit(fail ? 1 : 0);
