// 一条命令跑完 web/tools 下的旧测试（每个 test-*.js / test-*.py 都是独立脚本，退出码非 0 即失败）。
//
//   用法：node web/tools/run-legacy-tests.js [--browser] [--dir <目录>] [--only <子串>] [--timeout <秒>]
//     默认      跑所有不需要真实 Chrome 的测试（Node + Python）
//     --browser 只跑需要真实 Chrome 的（源码里有 --headless=new 的那几个；没有 Chrome 时它们自己跳过）
//     --dir     测试所在目录，默认 web/tools
//     --only    只跑文件名包含这个子串的
//     --timeout 单个测试的超时秒数，默认 600；超时算失败
//   工作目录固定为仓库根。末尾打印「通过 N  失败 M  跳过 K」并列出失败的文件；有失败退出 1。
"use strict";
const fs = require("fs");
const path = require("path");
const cp = require("child_process");

const ROOT = path.join(__dirname, "..", "..");
// 拼出来，免得本文件自己被认成浏览器测试
const BROWSER_MARK = "--head" + "less=new";

function classify(file, source) {
  if (file.endsWith(".py")) return "python";
  return source.includes(BROWSER_MARK) ? "browser" : "node";
}

function listTests(dir) {
  return fs
    .readdirSync(dir)
    .filter((f) => /^test-.+\.(js|py)$/.test(f))
    .sort()
    .map((file) => ({ file, kind: classify(file, fs.readFileSync(path.join(dir, file), "utf8")) }));
}

function parseArgs(argv) {
  const opts = { browser: false, dir: path.join(ROOT, "web", "tools"), only: "", timeout: 600 };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === "--browser") opts.browser = true;
    else if (a === "--dir") opts.dir = path.resolve(ROOT, argv[++i]);
    else if (a === "--only") opts.only = argv[++i] || "";
    else if (a === "--timeout") opts.timeout = Number(argv[++i]);
    else throw new Error(`不认识的参数：${a}`);
  }
  if (!(opts.timeout > 0)) throw new Error("--timeout 要是正数（秒）");
  return opts;
}

// 依次试 python3、python；都没有就返回 null（Python 测试记为跳过）
function findPython() {
  for (const cmd of ["python3", "python"]) {
    const r = cp.spawnSync(cmd, ["--version"], { stdio: "ignore" });
    if (!r.error && r.status === 0) return cmd;
  }
  return null;
}

function runOne(cmd, file, timeoutSec) {
  const r = cp.spawnSync(cmd, [file], { cwd: ROOT, stdio: "inherit", timeout: timeoutSec * 1000 });
  if (r.error && r.error.code === "ETIMEDOUT") {
    console.log(`  x 超时（${timeoutSec} 秒）：${path.basename(file)}`);
    return false;
  }
  return r.status === 0;
}

function main(argv) {
  const opts = parseArgs(argv);
  const tests = listTests(opts.dir).filter(
    (t) => (opts.browser ? t.kind === "browser" : t.kind !== "browser") && t.file.includes(opts.only),
  );
  const python = tests.some((t) => t.kind === "python") ? findPython() : null;
  let passed = 0;
  let skipped = 0;
  const failed = [];
  for (const t of tests) {
    const file = path.join(opts.dir, t.file);
    if (t.kind === "python" && !python) {
      console.log(`  跳过：${t.file}（找不到 python3 / python）`);
      skipped++;
      continue;
    }
    console.log(`\n### ${t.file}`);
    const okRun = runOne(t.kind === "python" ? python : process.execPath, file, opts.timeout);
    if (okRun) passed++;
    else failed.push(t.file);
  }
  console.log(`\n通过 ${passed}  失败 ${failed.length}  跳过 ${skipped}`);
  if (failed.length) console.log(`失败的文件：\n  ${failed.join("\n  ")}`);
  return failed.length ? 1 : 0;
}

module.exports = { classify, listTests };

if (require.main === module) {
  try {
    process.exitCode = main(process.argv.slice(2));
  } catch (e) {
    console.error(e.message);
    process.exitCode = 2;
  }
}
