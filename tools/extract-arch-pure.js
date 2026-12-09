// 把 index.html 里跟「Google 日历归档」有关的纯函数抽出来，供 test-arch.js 离线跑。
// 测的是文件里真正的代码，不是副本：test-arch.js 每次运行都现抽一遍，不落盘。
//   用法：require("./extract-arch-pure.js").extractArchPure(html) → 一段可以在 vm 里跑的代码
"use strict";

// 桩：index.html 里这些函数依赖的外部环境，换成测试可控的假货
const STUBS = [
  "// 自动生成，别手改 —— 见 web/tools/extract-arch-pure.js",
  "var LSmap={},SAVED={};",
  "function load(k,d){return LSmap[k]!==undefined?JSON.parse(JSON.stringify(LSmap[k])):d;}",
  "var saveFail=false;",
  "function save(k,v){if(saveFail)return false;LSmap[k]=JSON.parse(JSON.stringify(v));SAVED[k]=(SAVED[k]||0)+1;return true;}",
  "function evIsDemo(){return false;}",
  'function fmt(d){return d.getFullYear()+"-"+pad(d.getMonth()+1)+"-"+pad(d.getDate());}',
  'function pad(n){return(n<10?"0":"")+n;}',
  "function calToday(){return fmt(new Date());}",
  "function parentObj(){return null;}",
  "var gcalArchOn=true,gcalCount=false;",
];

// 从第 from 行到第 to 行（含），行号都从 0 开始
function lineRange(lines, from, to) {
  return lines.slice(from, to + 1).join("\n");
}

function lineOf(lines, marker) {
  const i = lines.findIndex((l) => l.includes(marker));
  if (i < 0) throw new Error(`index.html 里找不到：${marker}`);
  return i;
}

// 从 `function name(` 起，配对花括号找到函数结尾；跳过字符串和 // 注释里的括号
function functionSource(html, name) {
  const start = html.indexOf(`function ${name}(`);
  if (start < 0) throw new Error(`index.html 里找不到函数：${name}`);
  let depth = 0;
  let quote = null;
  for (let i = html.indexOf("{", start); i < html.length; i++) {
    const ch = html[i];
    if (quote) {
      if (ch === "\\") i++;
      else if (ch === quote) quote = null;
      continue;
    }
    if (ch === '"' || ch === "'" || ch === "`") quote = ch;
    else if (ch === "/" && html[i + 1] === "/") i = html.indexOf("\n", i) - 1;
    else if (ch === "{") depth++;
    else if (ch === "}" && --depth === 0) return html.slice(start, i + 1);
  }
  throw new Error(`函数 ${name} 的花括号没配上`);
}

function extractArchPure(html) {
  const lines = html.split(/\r?\n/);
  const born = lineOf(lines, "function evBorn");
  const bornEnd = lineOf(lines, "return Object.keys(kill).length");
  const overlap = lineOf(lines, "var ARCH_OVERLAP");
  const overlapEnd = lineOf(lines, "return {add:add,upd:upd,skip:skip};}");
  return [
    ...STUBS,
    lineRange(lines, born, bornEnd),
    functionSource(html, "uid"),
    functionSource(html, "toMin"),
    functionSource(html, "evStarted"),
    functionSource(html, "catNoStat"),
    functionSource(html, "evNoStat"),
    functionSource(html, "evRecorded"),
    functionSource(html, "evCounts"),
    lineRange(lines, overlap, overlapEnd),
    "",
  ].join("\n");
}

module.exports = { extractArchPure };
