// 记账里的收入来源识别、显示名替换、账户归属名、分类猜测都只从用户自己的数据读（mnCfg / mnRules），
// 代码里不带任何人的个人规则；没有就用通用默认。离线测试。
// 从 index.html 里现抽 mnPayerRules / mnPayerRule / mnAlias / mnAcctLabel / mnPayer / mnGuess
// 及其依赖（按「var 名=」「function 名(」认开头，括号配平认结尾），测的是文件里真正跑的代码。
// 数据全是虚构的。
//   用法：node web/tools/test-mnpii.js
var fs=require("fs"),vm=require("vm"),path=require("path");
var src=fs.readFileSync(path.join(__dirname,"..","index.html"),"utf8").split(/\r?\n/);
function ln(pat){for(var i=0;i<src.length;i++)if(src[i].indexOf(pat)>=0)return i;throw new Error("找不到："+pat);}
// 从标记那一行开始，数 {} [] 直到配平。先抹掉字符串和行尾注释，免得里面的括号捣乱。
function grab(pat){
  var i=ln(pat),depth=0,seen=false,out=[];
  for(;i<src.length;i++){
    out.push(src[i]);
    var s=src[i].replace(/"(?:[^"\\]|\\.)*"|'(?:[^'\\]|\\.)*'/g,'""').replace(/\/\/.*$/,"");
    for(var j=0;j<s.length;j++){var c=s[j];
      if(c==="{"||c==="["){depth++;seen=true;}
      else if(c==="}"||c==="]")depth--;}
    if(seen&&depth<=0)return out.join("\n");}
  throw new Error("括号配不平："+pat);}

var pass=0,fail=0,cur="";
function ok(c,m){if(c)pass++;else{fail++;console.log("  x ["+cur+"] "+m);}}
function same(a,b){return JSON.stringify(a)===JSON.stringify(b);}

var code;
try{
  code=[
    grab("function mnHit(hay,list){"),
    grab("var MN_IRD="),grab("var MN_PAYER_DEF="),
    grab("function mnBigPay(){"),grab("function mnOwnerOf(id){"),
    grab("function mnPayerRules(){"),grab("function mnPayerRule(t,hay){"),
    grab("function mnAlias(s){"),grab("function mnAcctLabel(a){"),grab("function mnPayer(t){"),
    // 分类猜测
    grab("var MN_CATS=["),grab("var MN_CAT={};"),grab("function mnCatsRaw(){"),grab("function mnCats(){"),grab("function mnCatIdx(){"),
    grab("var MN_IN_OK="),grab("function mnDirOk(k,inc){"),grab("var MN_KW={"),grab("var MN_KW_ZH={"),
    grab("var MN_NZ_GROUP={"),grab("var MN_NZ_CAT={"),grab("var MN_NZ_WORD=["),
    grab("function mnMerchKey(t){"),grab("function mnTaxKind(t){"),grab("function mnGuess(t){")
  ].join("\n");
}catch(e){console.log("  x "+e.message);console.log("");console.log("x 抽不出要测的代码");process.exit(1);}

// 只放这些函数用得到的全局；页面里别的东西（同步、账本……）一概没有 —— 用到了就会报错，说明又依赖上了别的数据来源。
function mk(cfg,rules){
  var ctx={console:console,JSON:JSON,Object:Object,Array:Array,String:String,Math:Math,RegExp:RegExp,isFinite:isFinite,
    lang:"zh",trv:function(x){return x;},mnCfg:cfg||{},mnRules:rules||{},mnTxns:[]};
  vm.createContext(ctx);vm.runInContext(code,ctx);ctx.mnCatIdx();
  return ctx;}

function accts(){return [{id:"a1",name:"Joint Account"},{id:"a2",name:"Everyday"}];}
// 一份虚构的「用户自己的识别规则」
function myRules(){return [{n:"Alex 工资",kw:["acme corp"]},{n:"Alex 工资",own:"Alex",min:"big"}];}

console.log("");
console.log("== 收入来源：用户自己的规则，没有就用通用默认 ==");
(function(){
  cur="a. 没有 payerRules：用通用默认";
  var C=mk({accts:accts()});
  ok(C.mnPayer({amt:800,desc:"INLAND REVENUE DEPT TAX REFUND 123",acct:""})==="IRD 退税",
    "得 "+C.mnPayer({amt:800,desc:"INLAND REVENUE DEPT TAX REFUND 123",acct:""}));
  ok(C.mnPayerRules()===C.MN_PAYER_DEF,"mnPayerRules() 应退回 MN_PAYER_DEF");
  ok(same(C.MN_PAYER_DEF.map(function(r){return r.n;}),["IRD 退税","代付回款","定期利息","定期利息","退款"]),
    "通用默认只有这几条，得 "+JSON.stringify(C.MN_PAYER_DEF.map(function(r){return r.n;})));
  ok(C.mnPayer({amt:5000,desc:"ZZQ 4471",acct:"a1"})==="其他收入","通用默认不认人：大额进账归「其他收入」");
  ok(C.mnPayer({amt:40,desc:"T/D INT 0001",acct:"a2"})==="定期利息","定期利息照旧认得");
  C.mnCfg.payerRules="坏了";
  ok(C.mnPayerRules()===C.MN_PAYER_DEF,"payerRules 不是数组（同步来的坏数据）也退回默认");
})();
(function(){
  cur="b. 用户自己的 payerRules + 归属名";
  var C=mk({accts:accts(),payerRules:myRules(),owners:{a1:"Alex"}});
  ok(C.mnPayerRules()===C.mnCfg.payerRules,"mnPayerRules() 应返回 mnCfg.payerRules");
  ok(C.mnPayer({amt:2000,desc:"ZZQ 4471",acct:"a1"})==="Alex 工资","进 a1 的 2000 得 "+C.mnPayer({amt:2000,desc:"ZZQ 4471",acct:"a1"}));
  ok(C.mnPayer({amt:300,desc:"ACME CORP PAYROLL",acct:"a2"})==="Alex 工资","摘要含 acme corp 得 "+C.mnPayer({amt:300,desc:"ACME CORP PAYROLL",acct:"a2"}));
  ok(C.mnPayer({amt:500,desc:"ZZQ 4471",acct:"a1"})==="其他收入","不到门槛的不算工资");
  ok(C.mnPayer({amt:2000,desc:"ZZQ 4471",acct:"a2"})==="其他收入","别的账户不算");
  C.mnCfg.payMin=400;
  ok(C.mnPayer({amt:500,desc:"ZZQ 4471",acct:"a1"})==="Alex 工资","门槛跟着设置走");
  C.mnCfg.payerRules=[];
  ok(C.mnPayer({amt:800,desc:"INLAND REVENUE DEPT TAX REFUND 123",acct:""})!=="IRD 退税","删光了就是空表，不退回默认");
})();

console.log("");
console.log("== 账户归属名、显示名替换 ==");
(function(){
  cur="c. 户名只给默认，归属名只来自设置";
  var C=mk({});
  ok(C.mnAcctLabel({id:"a1",name:"Joint Account"})==="Joint Account","得 "+C.mnAcctLabel({id:"a1",name:"Joint Account"}));
  ok(C.mnAcctLabel({id:"x",name:"My Term Deposit"})==="定期","得 "+C.mnAcctLabel({id:"x",name:"My Term Deposit"}));
  ok(C.mnAcctLabel({id:"z",name:"Joint Term Deposit"})==="定期","户名里有 joint 也不认人，得 "+C.mnAcctLabel({id:"z",name:"Joint Term Deposit"}));
  ok(C.mnAcctLabel({id:"y",bank:"Some Bank"})==="Some Bank","没有户名时用银行名");
  ok(C.mnAcctLabel({id:"w"})==="账户","什么都没有时叫「账户」");
  C.mnCfg.owners={a1:"Alex",z:"Sam"};
  ok(C.mnAcctLabel({id:"a1",name:"Joint Account"})==="Alex","设置里的归属名优先");
  ok(C.mnAcctLabel({id:"z",name:"Joint Term Deposit"})==="Sam","设置里的归属名排在「定期」前面");
  ok(C.mnOwnerOf("a1")===""&&C.mnOwnerOf("nope")==="","账户不在 accts 里时归属为空");
  C.mnCfg.accts=accts();
  ok(C.mnOwnerOf("a1")==="Alex"&&C.mnOwnerOf("a2")==="Everyday","mnOwnerOf 走同一套：得 "+C.mnOwnerOf("a1")+" / "+C.mnOwnerOf("a2"));
})();
(function(){
  cur="d. 显示名替换读 mnCfg.alias（字面量、全部替换）";
  var C=mk({alias:[["小名","Alex"]]});
  ok(C.mnAlias("小名工资")==="Alex工资","得 "+C.mnAlias("小名工资"));
  ok(C.mnAlias("小名和小名")==="Alex和Alex","要全部替换，得 "+C.mnAlias("小名和小名"));
  C.mnCfg.alias=[["a.b","X"]];
  ok(C.mnAlias("axb a.b")==="axb X","按字面量，不当正则，得 "+C.mnAlias("axb a.b"));
  C.mnCfg.alias=undefined;
  ok(C.mnAlias("小名工资")==="小名工资","没设就原样");
  ok(C.mnAlias(null)==="","null 变空串");
  ok(C.mnPayer({amt:80,desc:"小名工资 红包",acct:""})==="小名工资","没设 alias 时按摘要分组也不替换，得 "+C.mnPayer({amt:80,desc:"小名工资 红包",acct:""}));
  C.mnCfg.alias=[["小名","Alex"]];
  ok(C.mnPayer({amt:80,desc:"小名工资 红包",acct:""})==="Alex工资","设了 alias 后按摘要分组的名字跟着换，得 "+C.mnPayer({amt:80,desc:"小名工资 红包",acct:""}));
})();

console.log("");
console.log("== 分类猜测：内置英文表 MN_KW + 用户自己的分类规则 ==");
(function(){
  cur="e. mnGuess";
  var C=mk({},{});
  ok(C.mnGuess({amt:-30,desc:"VODAFONE NZ 123"})==="telco","内置表认得通讯，得 "+C.mnGuess({amt:-30,desc:"VODAFONE NZ 123"}));
  ok(C.mnGuess({amt:-500,desc:"TFR 12-3456 SAVINGS"})==="transfer","内置表认得转账，得 "+C.mnGuess({amt:-500,desc:"TFR 12-3456 SAVINGS"}));
  ok(C.mnGuess({amt:30,desc:"VODAFONE NZ 123"})==="income","进账不许落到通讯（内置表管方向），得 "+C.mnGuess({amt:30,desc:"VODAFONE NZ 123"}));
  ok(C.mnGuess({amt:-50,desc:"ZORBCO 1"})==="other","没有用户规则时认不出的出账算其他，得 "+C.mnGuess({amt:-50,desc:"ZORBCO 1"}));
  ok(C.mnGuess({amt:1500,desc:"ZORBCO 1"})==="income","没有用户规则时认不出的进账算收入，得 "+C.mnGuess({amt:1500,desc:"ZORBCO 1"}));
  C.mnRules={housing:["zorbco"],transfer:["zed quill"],fun:["vodafone"]};
  ok(C.mnGuess({amt:-50,desc:"ZORBCO 1"})==="housing","用户的住房词，得 "+C.mnGuess({amt:-50,desc:"ZORBCO 1"}));
  ok(C.mnGuess({amt:1500,desc:"ZORBCO 1"})==="housing","用户自己写的规则不受进账方向限制，得 "+C.mnGuess({amt:1500,desc:"ZORBCO 1"}));
  ok(C.mnGuess({amt:-50,desc:"ZED QUILL 1"})==="transfer"&&C.mnGuess({amt:1500,desc:"ZED QUILL 1"})==="transfer",
    "用户的转账词两个方向都认成转账");
  ok(C.mnGuess({amt:-30,desc:"VODAFONE NZ 123"})==="fun","用户规则排在内置表前面，得 "+C.mnGuess({amt:-30,desc:"VODAFONE NZ 123"}));
})();

console.log("");
console.log("== 接线 ==");
(function(){
  cur="f. 这几个字段跟共享账本同步";
  var whole=src.join("\n");
  var led=whole.match(/var LED_CFG=\[([^\]]*)\]/);
  // piiMoved 是一次性迁移留下的数据字段，没有代码再读它；留在表里是为了旧数据原样往返
  ok(!!led&&["owners","payerRules","alias","piiMoved"].every(function(f){return led[1].indexOf('"'+f+'"')>=0;}),
    "LED_CFG 里要有 owners、payerRules、alias、piiMoved");
})();

console.log("");
console.log((fail?("x "+fail+" 条不通过，"):"")+"v "+pass+" 条通过");
process.exit(fail?1:0);
