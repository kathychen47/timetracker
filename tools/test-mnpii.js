// 记账里「个人规则搬进用户自己的数据」的离线测试。
// 从 index.html 里现抽 mnPiiMerge / mnPiiMigrate / mnPayerRules / mnPayerRule / mnAlias / mnAcctLabel / mnPayer / mnGuess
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

var code,saved=[];
try{
  code=[
    grab("function mnHit(hay,list){"),
    grab("var MN_IRD="),grab("var MN_PAYER_DEF="),
    grab("function mnBigPay(){"),grab("function mnOwnerOf(id){"),
    grab("function mnPayerRules(){"),grab("function mnPayerRule(t,hay){"),
    grab("function mnAlias(s){"),grab("function mnAcctLabel(a){"),grab("function mnPayer(t){"),
    grab("function mnPiiMerge("),grab("function mnPiiMigrate(){"),
    grab("function mnPiiReady(){"),grab("function mnLegacy(){"),grab("function load(k,d){"),grab("function hasCloudSession(){"),
    // 分类猜测（还没迁的设备要照旧认迁移块里的住房 / 转账词）
    grab("var MN_CATS=["),grab("var MN_CAT={};"),grab("function mnCatsRaw(){"),grab("function mnCats(){"),grab("function mnCatIdx(){"),
    grab("var MN_IN_OK="),grab("function mnDirOk(k,inc){"),grab("var MN_KW={"),grab("var MN_KW_ZH={"),
    grab("var MN_NZ_GROUP={"),grab("var MN_NZ_CAT={"),grab("var MN_NZ_WORD=["),
    grab("function mnMerchKey(t){"),grab("function mnTaxKind(t){"),grab("function mnKw(k){"),grab("function mnGuess(t){"),
    // 拉取那两条路：云同步第一次拉完、共享账本第一次写进本机
    grab("function pullCloud(){"),grab("function ledOn(){"),grab("function ledPull(full){")
  ].join("\n");
}catch(e){console.log("  x "+e.message);console.log("");console.log("x 抽不出要测的代码");process.exit(1);}

// env：页面里那几个同步状态。默认 = 没登录、云同步已表过态、这台从没同步过、没开共享账本（这时可以直接迁）。
// env.ls：这台的 localStorage 里有什么（{键: 字符串}）。
function mk(cfg,rules,txns,env){
  saved=[];
  var store=(env&&env.ls)||{};
  var ctx={console:console,JSON:JSON,Object:Object,Array:Array,String:String,Math:Math,RegExp:RegExp,isFinite:isFinite,
    Promise:Promise,Date:Date,lang:"zh",trv:function(x){return x;},
    LS:{getItem:function(k){return (k in store)?store[k]:null;},key:function(i){return Object.keys(store)[i]||null;},
      get length(){return Object.keys(store).length;}},
    mnCfg:cfg||{},mnRules:rules||{},mnTxns:txns||[],
    pulledOnce:false,sbUser:null,sbSettled:true,SB:null,pulling:false,applyingCloud:false,
    LED:null,ledReady:false,ledPulling:false,ledPulledOnce:false,
    state:{tab:"calendar"},mnRender:function(){},
    sbStatus:function(){},applyCloud:function(){},reloadAllFromStorage:function(){},gcalArchive:function(){},
    schedulePush:function(){},reconcileNotes:function(){},pad:function(n){return String(n);},extReady:function(){},
    ledCheck:function(){},pushCloud:function(){saved.push(["<pushCloud>"]);},
    ledApply:function(){return 0;},ledSaveMeta:function(){},ledNote:function(){}};
  ctx.save=function(k,v){saved.push([k,JSON.stringify(v),ctx.applyingCloud]);return true;};
  Object.keys(env||{}).forEach(function(k){ctx[k]=env[k];});
  vm.createContext(ctx);vm.runInContext(code,ctx);ctx.mnCatIdx();
  return ctx;}
// 假的 Supabase：from(...).select().eq()…… 一路返回自己，最后那一下给出 result（传函数就每次现算）
function fakeSB(result){
  function out(){return (typeof result==="function")?result():Promise.resolve(result);}
  var q={select:function(){return q;},eq:function(){return q;},gt:function(){return q;},order:function(){return q;},
    range:out,maybeSingle:out};
  return {from:function(){return q;}};}
function tick(){return new Promise(function(r){setTimeout(r,0);});}
function savedKeys(){return saved.map(function(s){return s[0];});}

// 一份虚构的「旧代码里写死的个人规则」
function legacy(){return {kw:{housing:["acme property"],transfer:["zed quill"]},
  payerRules:[{n:"Alex 工资",kw:["acme corp"]},{n:"Alex 工资",own:"Alex",min:"big"}],
  alias:[["小名","Alex"]],owners:[["joint","Alex"]]};}
function accts(){return [{id:"a1",name:"Joint Account"},{id:"a2",name:"Everyday"}];}

console.log("");
console.log("== 合并 mnPiiMerge（一次性迁移）==");
var A=null;
(function(){
  cur="a. 空配置 + 有数据：全部搬进来";
  var C=mk(),L=legacy();
  var r=C.mnPiiMerge({},{},accts(),10,L);A=r;
  ok(r.changed===true,"changed 应为 true，得 "+r.changed);
  ok(r.rules.housing&&r.rules.housing.indexOf("acme property")>=0,"rules.housing 得 "+JSON.stringify(r.rules.housing));
  ok(r.rules.transfer&&r.rules.transfer.indexOf("zed quill")>=0,"rules.transfer 得 "+JSON.stringify(r.rules.transfer));
  ok(same(r.cfg.payerRules,L.payerRules),"payerRules 得 "+JSON.stringify(r.cfg.payerRules));
  ok(r.cfg.payerRules!==L.payerRules&&r.cfg.payerRules[0]!==L.payerRules[0],"payerRules 要深拷贝，不能是同一个对象");
  ok(r.cfg.payerRules[1].min==="big","min:\"big\" 要原样留着");
  ok(same(r.cfg.owners,{a1:"Alex"}),"owners 得 "+JSON.stringify(r.cfg.owners));
  ok(same(r.cfg.alias,L.alias)&&r.cfg.alias!==L.alias,"alias 得 "+JSON.stringify(r.cfg.alias));
  ok(r.cfg.piiMoved===1,"piiMoved 得 "+r.cfg.piiMoved);
})();
(function(){
  cur="b. 再跑一次没有变化";
  var C=mk(),r=C.mnPiiMerge(A.cfg,A.rules,accts(),10,legacy());
  ok(r.changed===false,"changed 应为 false");
  ok(same(r.cfg,A.cfg)&&same(r.rules,A.rules),"cfg / rules 应与第一次的结果相同");
})();
(function(){
  cur="c. 她已经改过的不能被覆盖，她的在前";
  var C=mk();
  var r=C.mnPiiMerge({owners:{a1:"Mum"},payerRules:[{n:"X",kw:["y"]}]},{housing:["my rent"]},accts(),3,legacy());
  ok(same(r.rules.housing,["my rent","acme property"]),"housing 得 "+JSON.stringify(r.rules.housing));
  ok(r.cfg.owners.a1==="Mum","owners.a1 得 "+r.cfg.owners.a1);
  ok(same(r.cfg.payerRules,[{n:"X",kw:["y"]}]),"payerRules 得 "+JSON.stringify(r.cfg.payerRules));
  var r2=C.mnPiiMerge({},{housing:["ACME Property","my rent"]},accts(),3,legacy());
  ok(same(r2.rules.housing,["ACME Property","my rent"]),"大小写不同也算重复，得 "+JSON.stringify(r2.rules.housing));
})();
(function(){
  cur="d. 不改入参";
  var C=mk(),cfg={owners:{a2:"Sam"},payers:{"房租":["rent"]}},rules={housing:["my rent"]},ac=accts(),L=legacy();
  var before=[JSON.stringify(cfg),JSON.stringify(rules),JSON.stringify(ac),JSON.stringify(L)];
  var r=C.mnPiiMerge(cfg,rules,ac,5,L);
  ok(same([JSON.stringify(cfg),JSON.stringify(rules),JSON.stringify(ac),JSON.stringify(L)],before),"入参被改了");
  ok(r.cfg!==cfg&&r.rules!==rules,"要返回新对象");
  ok(same(r.cfg.owners,{a2:"Sam",a1:"Alex"}),"owners 得 "+JSON.stringify(r.cfg.owners));
})();
(function(){
  cur="e. 新用户（没有流水也没有账户）不收别人的规则";
  var C=mk(),r=C.mnPiiMerge({},{},[],0,legacy());
  ok(r.changed===false,"changed 应为 false");
  ok(!("piiMoved" in r.cfg),"cfg 里不该有 piiMoved");
  ok(!r.rules.housing,"rules 不该被写");
})();
(function(){
  cur="迁移入口 mnPiiMigrate：变了才存，先存规则、最后存带标记的 tt_mncfg";
  var C=mk({accts:accts()},{}, [{id:"t1",amt:-5}]);
  // mnPiiMigrate 读的是页面里的 MN_LEGACY_PERSONAL；这里换成虚构的那份
  C.MN_LEGACY_PERSONAL=legacy();
  C.mnPiiMigrate();
  var keys=saved.map(function(s){return s[0];});
  ok(same(keys,["tt_mnrules","tt_mncfg"]),"应先存 tt_mnrules 再存 tt_mncfg，得 "+JSON.stringify(keys));
  ok(C.mnCfg.piiMoved===1&&C.mnCfg.owners&&C.mnCfg.owners.a1==="Alex","全局 mnCfg 应换成迁移后的");
  ok(C.mnRules.housing&&C.mnRules.housing[0]==="acme property","全局 mnRules 应换成迁移后的");
  saved=[];C.mnPiiMigrate();
  ok(saved.length===0,"第二次不该再存，得 "+saved.length+" 次");
})();
(function(){
  cur="存不进去（本机存满了）：内存退回原样，不留迁移标记";
  var cfg0={accts:accts()},rules0={housing:["my rent"]};
  var C=mk(cfg0,rules0,[{id:"t1",amt:-5}]);C.MN_LEGACY_PERSONAL=legacy();
  C.save=function(k){saved.push([k]);return k!=="tt_mnrules";};
  ok(C.mnPiiMigrate()===false,"tt_mnrules 存失败应返回 false");
  ok(same(savedKeys(),["tt_mnrules"]),"规则没存进去就不该再存 tt_mncfg，得 "+JSON.stringify(savedKeys()));
  ok(C.mnCfg===cfg0&&C.mnRules===rules0,"内存里的 mnCfg / mnRules 应退回原来那两个对象");
  ok(!("piiMoved" in C.mnCfg),"内存里不该有 piiMoved");
  saved=[];C.save=function(k){saved.push([k]);return k!=="tt_mncfg";};
  ok(C.mnPiiMigrate()===false,"tt_mncfg 存失败也应返回 false");
  ok(C.mnCfg===cfg0&&!("piiMoved" in C.mnCfg)&&C.mnRules===rules0,"内存同样退回原样");
  saved=[];C.save=function(k,v){saved.push([k,JSON.stringify(v)]);return true;};
  ok(C.mnPiiMigrate()===true&&C.mnCfg.piiMoved===1,"存得进去之后照常迁");
  ok(!!saved[0]&&same(JSON.parse(saved[0][1]).housing,["my rent","acme property"]),"重试时从原来的规则合并，不会重复加词");
})();
(function(){
  cur="接线：三个新字段跟共享账本同步、两处入口都调了迁移";
  var whole=src.join("\n");
  var led=whole.match(/var LED_CFG=\[([^\]]*)\]/);
  ok(!!led&&["payerRules","alias","piiMoved"].every(function(f){return led[1].indexOf('"'+f+'"')>=0;}),
    "LED_CFG 里要有 payerRules、alias、piiMoved");
  ok(whole.indexOf("try{mnTaxpayMigrate();}catch(e){}                 // 老流水里的 IRD / ACC 补认成「缴税」\n    try{mnPiiMigrate();}catch(e){}")>=0,
    "openMoney 里 mnTaxpayMigrate() 旁边要调 mnPiiMigrate()");
  var i=whole.indexOf("var mnCfg=load(\"tt_mncfg\",null)||{};");
  var j=whole.indexOf("mnCatIdx();",i),k=whole.indexOf("try{mnPiiMigrate();}catch(e){}",i);
  ok(i>0&&j>i&&k>j&&k-j<200,"页面加载时 mnCatIdx() 之后要调一次 mnPiiMigrate()");
})();

console.log("");
console.log("== 迁移之后从用户自己的数据里读 ==");
// f–i 跑的时候页面里没有迁移块（相当于删掉迁移块之后的样子），或者已经迁过。
(function(){
  cur="f. 没有 payerRules：用通用默认";
  var C=mk({accts:accts()});
  ok(C.mnPayer({amt:800,desc:"INLAND REVENUE DEPT TAX REFUND 123",acct:""})==="IRD 退税",
    "得 "+C.mnPayer({amt:800,desc:"INLAND REVENUE DEPT TAX REFUND 123",acct:""}));
  ok(C.mnPayerRules()===C.MN_PAYER_DEF,"mnPayerRules() 应退回 MN_PAYER_DEF");
  ok(same(C.MN_PAYER_DEF.map(function(r){return r.n;}),["IRD 退税","代付回款","定期利息","定期利息","退款"]),
    "通用默认只剩这几条，得 "+JSON.stringify(C.MN_PAYER_DEF.map(function(r){return r.n;})));
  ok(C.mnPayer({amt:5000,desc:"ZZQ 4471",acct:"a1"})==="其他收入","通用默认不认人：大额进账归「其他收入」");
  ok(C.mnPayer({amt:40,desc:"T/D INT 0001",acct:"a2"})==="定期利息","定期利息照旧认得");
})();
(function(){
  cur="g. 用户自己的 payerRules + 归属名";
  var L=legacy();
  var C=mk({accts:accts(),payerRules:L.payerRules,owners:{a1:"Alex"}});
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
(function(){
  cur="h. 户名只给默认，不再按名字认人";
  var C=mk({});
  ok(C.mnAcctLabel({id:"a1",name:"Joint Account"})==="Joint Account","得 "+C.mnAcctLabel({id:"a1",name:"Joint Account"}));
  ok(C.mnAcctLabel({id:"x",name:"My Term Deposit"})==="定期","得 "+C.mnAcctLabel({id:"x",name:"My Term Deposit"}));
  ok(C.mnAcctLabel({id:"y",bank:"Some Bank"})==="Some Bank","没有户名时用银行名");
  C.mnCfg.owners={a1:"Alex"};
  ok(C.mnAcctLabel({id:"a1",name:"Joint Account"})==="Alex","设置里的归属名优先");
})();
(function(){
  cur="i. 显示名替换读 mnCfg.alias（字面量、全部替换）";
  var C=mk({alias:[["小名","Alex"]]});
  ok(C.mnAlias("小名工资")==="Alex工资","得 "+C.mnAlias("小名工资"));
  ok(C.mnAlias("小名和小名")==="Alex和Alex","要全部替换，得 "+C.mnAlias("小名和小名"));
  C.mnCfg.alias=[["a.b","X"]];
  ok(C.mnAlias("axb a.b")==="axb X","按字面量，不当正则，得 "+C.mnAlias("axb a.b"));
  C.mnCfg.alias=undefined;
  ok(C.mnAlias("小名工资")==="小名工资","没设就原样");
  ok(C.mnAlias(null)==="","null 变空串");
})();

console.log("");
console.log("== 还没迁的设备照旧读迁移块（迁移可能要等，等的时候不能变成新用户）==");
// 一份虚构的旧规则，住房词换成不跟通用词重叠的，好看出它是从哪儿来的
function legacyG(){var L=legacy();L.kw.housing=["zorbco"];return L;}
// 迁移前后都要问的那几件事
function probe(C){return {
  payKw:C.mnPayer({amt:300,desc:"ACME CORP PAYROLL",acct:"a2"}),
  payBig:C.mnPayer({amt:2000,desc:"ZZQ 4471",acct:"a1"}),
  paySmall:C.mnPayer({amt:500,desc:"ZZQ 4471",acct:"a1"}),
  payNoAcct:C.mnPayer({amt:80,desc:"小名工资 红包",acct:""}),
  label1:C.mnAcctLabel(accts()[0]),label2:C.mnAcctLabel(accts()[1]),
  alias:C.mnAlias("小名工资"),
  tfOut:C.mnGuess({amt:-50,desc:"ZED QUILL 1"}),tfIn:C.mnGuess({amt:1500,desc:"ZED QUILL 1"}),
  hoOut:C.mnGuess({amt:-50,desc:"ZORBCO 1"}),hoIn:C.mnGuess({amt:1500,desc:"ZORBCO 1"})};}
(function(){
  cur="l. 没有 piiMoved：跟以前写死在代码里时一样";
  var L=legacyG(),C=mk({accts:accts()},{},[{id:"t1",amt:-5}],{MN_LEGACY_PERSONAL:L});
  var p=probe(C);
  ok(p.payKw==="Alex 工资","关键词认出工资，得 "+p.payKw);
  ok(p.payBig==="Alex 工资","进 TA 账户的大额认成工资（own + min:big），得 "+p.payBig);
  ok(p.paySmall==="其他收入","不到门槛的照旧算其他收入，得 "+p.paySmall);
  ok(p.payNoAcct==="Alex工资","没账户的按摘要第一个词分、显示名照旧替换，得 "+p.payNoAcct);
  ok(p.label1==="Alex"&&p.label2==="Everyday","户名照旧认人，得 "+p.label1+" / "+p.label2);
  ok(C.mnAcctLabel({id:"a9",name:"Second Joint Saver"})==="Alex","后来新加的账户也照旧按户名认");
  ok(C.mnAcctLabel({id:"a8",name:"Joint Term Deposit"})==="Alex","户名规则排在「定期」前面（跟以前一样）");
  C.mnCfg.owners={a1:"Mum"};
  ok(C.mnAcctLabel(accts()[0])==="Mum","设置里填过的归属名仍然最优先");
  delete C.mnCfg.owners;
  ok(p.alias==="Alex工资","显示名照旧替换，得 "+p.alias);
  ok(p.tfOut==="transfer"&&p.tfIn==="transfer","转账词两个方向都认成转账，得 "+p.tfOut+" / "+p.tfIn);
  ok(p.hoOut==="housing","住房词出账认成住房，得 "+p.hoOut);
  ok(p.hoIn==="income","住房词的进账照旧不归住房（内置表管方向），得 "+p.hoIn);
  ok(C.mnPayerRules()===L.payerRules,"mnPayerRules() 应读迁移块那份");
  C.mnCfg.payerRules=[{n:"X",kw:["y"]}];
  ok(C.mnPayerRules()===C.mnCfg.payerRules,"她自己有一份的话（比如删过一条），先读她的");
})();
(function(){
  cur="m. 迁移前后结果一致（只有住房词的进账那一类按已确认的改成住房）";
  var L=legacyG(),C=mk({accts:accts()},{},[{id:"t1",amt:-5}],{MN_LEGACY_PERSONAL:L});
  var before=probe(C);
  var r=C.mnPiiMerge(C.mnCfg,C.mnRules,C.mnCfg.accts,1,L);C.mnCfg=r.cfg;C.mnRules=r.rules;
  ok(C.mnLegacy()===null,"迁过之后不再读迁移块");
  var after=probe(C),diff=Object.keys(before).filter(function(k){return before[k]!==after[k];});
  ok(same(diff,["hoIn"]),"只应有 hoIn 不同，得 "+JSON.stringify(diff));
  ok(before.hoIn==="income"&&after.hoIn==="housing","hoIn：income → housing，得 "+before.hoIn+" → "+after.hoIn);
  ok(C.mnAcctLabel({id:"a9",name:"Second Joint Saver"})==="Second Joint Saver","迁过之后新账户不再按户名认（以她的设置为准）");
})();

// 这台设备上的那份可能是旧的：没跟云端（和共享账本）对过账就存盘，会被记成「本机刚改的」，
// 拉取时整块留本机的，别的设备上新改的设置就被盖回去了。所以先等第一次拉取，拉完再迁。
// 下面这些用的是页面里真的 pullCloud / ledPull，只把 Supabase 换成假的。
function legacyEnv(env){var e={MN_LEGACY_PERSONAL:legacy()};Object.keys(env||{}).forEach(function(k){e[k]=env[k];});return e;}
function stale(){return {cfg:{accts:accts()},rules:{housing:["old rent"]},txns:[{id:"t1",amt:-5}]};}
async function syncTests(){
  console.log("");
  console.log("== 等这台设备拿到云端最新的那份再迁 ==");

  cur="j1. 已登录、云同步还没拉过：不迁、不存";
  var s=stale(),C=mk(s.cfg,s.rules,s.txns,legacyEnv({sbUser:{id:"u"},sbSettled:true,pulledOnce:false}));
  ok(C.mnPiiMigrate()===false,"应返回 false");
  ok(saved.length===0,"不该存，得 "+JSON.stringify(savedKeys()));
  ok(!("piiMoved" in C.mnCfg),"mnCfg 不该有 piiMoved");

  cur="j2. 登录状态还在恢复（还没表态）：不迁";
  s=stale();C=mk(s.cfg,s.rules,s.txns,legacyEnv({sbUser:null,sbSettled:false,pulledOnce:false}));
  ok(C.mnPiiMigrate()===false&&saved.length===0,"不该迁，得 "+JSON.stringify(savedKeys()));

  cur="j3. 没登录、已表态、这台从没同步过、没开共享账本：马上迁";
  s=stale();C=mk(s.cfg,s.rules,s.txns,legacyEnv({sbUser:null,sbSettled:true,pulledOnce:false,LED:null,ls:{}}));
  ok(C.mnPiiMigrate()===true,"应返回 true");
  ok(same(savedKeys().sort(),["tt_mncfg","tt_mnrules"]),"应存两个键，得 "+JSON.stringify(savedKeys()));
  ok(C.mnCfg.piiMoved===1,"应有 piiMoved");

  cur="j3b. 没登录、已表态，但这台以前同步过（tt_pullat）、这次还没拉：不迁";
  s=stale();C=mk(s.cfg,s.rules,s.txns,legacyEnv({sbUser:null,sbSettled:true,pulledOnce:false,LED:null,
    ls:{tt_pullat:"1764000000000"}}));
  ok(C.mnPiiMigrate()===false&&saved.length===0,"不该存，得 "+JSON.stringify(savedKeys()));
  ok(!("piiMoved" in C.mnCfg),"mnCfg 不该有 piiMoved");

  cur="j3c. 没登录（会话过期、离线），本机还留着登录令牌：不迁";
  s=stale();C=mk(s.cfg,s.rules,s.txns,legacyEnv({sbUser:null,sbSettled:true,pulledOnce:false,LED:null,
    ls:{"sb-abcdefgh-auth-token":"{}"}}));
  ok(C.mnPiiMigrate()===false&&saved.length===0,"不该存，得 "+JSON.stringify(savedKeys()));
  C=mk(s.cfg,s.rules,s.txns,legacyEnv({sbUser:null,sbSettled:true,pulledOnce:false,LED:null,
    ls:{"sb-abcdefgh-auth-token.0":"{}"}}));
  ok(C.mnPiiMigrate()===false&&saved.length===0,"令牌被切块存（…-auth-token.0）也要认得");

  cur="j4. 云同步第一次拉完：拿云端那份迁、存";
  s=stale();
  var cloudCfg={accts:accts(),fx:{CNY:4.2}},cloudRules={housing:["cloud rent"]},cloudTxns=[{id:"t1",amt:-5},{id:"t2",amt:9}];
  C=mk(s.cfg,s.rules,s.txns,legacyEnv({sbUser:{id:"u"},sbSettled:true,pulledOnce:false,
    SB:fakeSB({data:{data:{tt_mncfg:cloudCfg},updated_at:"2026-12-01T00:00:00Z"}})}));
  C.reloadAllFromStorage=function(){C.mnCfg=cloudCfg;C.mnRules=cloudRules;C.mnTxns=cloudTxns;};
  ok(C.mnPiiMigrate()===false&&saved.length===0,"拉取之前不该迁");
  C.pullCloud();await tick();
  ok(C.pulledOnce===true,"pulledOnce 应为 true");
  ok(same(savedKeys().filter(function(k){return k[0]!=="<";}).sort(),["tt_mncfg","tt_mnrules"]),
    "拉完应存两个键，得 "+JSON.stringify(savedKeys()));
  ok(C.mnCfg.piiMoved===1&&C.mnCfg.fx&&C.mnCfg.fx.CNY===4.2,"应在云端那份上迁（别的设置不能丢）");
  ok(same(C.mnRules.housing,["cloud rent","acme property"]),"分类规则应以云端那份为底，得 "+JSON.stringify(C.mnRules.housing));
  ok(saved.every(function(x){return x[2]!==true;}),"存盘时 applyingCloud 应已放下（不然记不成本机改动、推不上去）");
  ok(cloudCfg.piiMoved===undefined,"不能改云端拉下来的那个对象本身");

  cur="j5. 云端那份别的设备已经迁过：拉完不再迁";
  s=stale();
  var doneCfg={accts:accts(),piiMoved:1,payerRules:[],owners:{a1:"Sam"}};
  C=mk(s.cfg,s.rules,s.txns,legacyEnv({sbUser:{id:"u"},sbSettled:true,pulledOnce:false,
    SB:fakeSB({data:{data:{tt_mncfg:doneCfg},updated_at:"2026-12-01T00:00:00Z"}})}));
  C.reloadAllFromStorage=function(){C.mnCfg=doneCfg;C.mnRules={};C.mnTxns=[{id:"t1",amt:-5}];};
  C.pullCloud();await tick();
  ok(saved.length===0,"不该存，得 "+JSON.stringify(savedKeys()));
  ok(same(C.mnCfg.payerRules,[])&&C.mnCfg.owners.a1==="Sam","她在别的设备上的结果原样留着");

  cur="j6. 云端还没有这一行（第一台）：先迁再推";
  s=stale();C=mk(s.cfg,s.rules,s.txns,legacyEnv({sbUser:{id:"u"},sbSettled:true,pulledOnce:false,SB:fakeSB({data:null})}));
  C.pullCloud();await tick();
  var ks=savedKeys(),ip=ks.indexOf("<pushCloud>");
  ok(C.mnCfg.piiMoved===1,"应迁");
  ok(ip>0&&ks.indexOf("tt_mncfg")>=0&&ks.indexOf("tt_mncfg")<ip,"迁移要在第一次推之前，得 "+JSON.stringify(ks));

  cur="j7. 云同步拉取出错：不迁";
  s=stale();C=mk(s.cfg,s.rules,s.txns,legacyEnv({sbUser:{id:"u"},sbSettled:true,pulledOnce:false,
    SB:fakeSB({error:{message:"boom"}})}));
  C.pullCloud();await tick();
  ok(C.pulledOnce===false,"pulledOnce 应仍为 false");
  ok(saved.length===0&&!("piiMoved" in C.mnCfg),"不该迁，得 "+JSON.stringify(savedKeys()));

  cur="j8. 开着共享账本时云同步第一次拉完：还要等账本";
  s=stale();
  C=mk(s.cfg,s.rules,s.txns,legacyEnv({sbUser:{id:"u"},sbSettled:true,pulledOnce:false,
    LED:{id:"L1",role:"owner",at:null},ledReady:true,ledPulledOnce:false,
    SB:fakeSB({data:{data:{tt_mncfg:{accts:accts()}},updated_at:"2026-12-01T00:00:00Z"}})}));
  C.pullCloud();await tick();
  ok(C.pulledOnce===true,"pulledOnce 应为 true");
  ok(saved.length===0&&!("piiMoved" in C.mnCfg),"账本还没拉，不该迁，得 "+JSON.stringify(savedKeys()));
  C.SB=fakeSB({data:[]});
  await C.ledPull(false);
  ok(C.ledPulledOnce===true&&C.mnCfg.piiMoved===1,"账本拉完才迁");
  ok(same(savedKeys(),["tt_mnrules","tt_mncfg"]),"得 "+JSON.stringify(savedKeys()));

  console.log("");
  console.log("== 开着共享账本：还要等账本第一次写进本机 ==");

  cur="k1. 云同步拉过了、账本还没拉：不迁、不存";
  s=stale();C=mk(s.cfg,s.rules,s.txns,legacyEnv({sbUser:{id:"u"},sbSettled:true,pulledOnce:true,
    LED:{id:"L1",role:"owner",at:null},ledReady:true,ledPulledOnce:false}));
  ok(C.mnPiiMigrate()===false&&saved.length===0,"不该迁，得 "+JSON.stringify(savedKeys()));
  ok(!("piiMoved" in C.mnCfg),"mnCfg 不该有 piiMoved");

  cur="k2. 账本第一次拉完：迁、存";
  s=stale();
  var ledCfg={accts:accts(),recur:[{id:"r1"}]},ledRules={housing:["ledger rent"]};
  C=mk(s.cfg,s.rules,s.txns,legacyEnv({sbUser:{id:"u"},sbSettled:true,pulledOnce:true,
    LED:{id:"L1",role:"owner",at:null},ledReady:true,ledPulledOnce:false,SB:fakeSB({data:[]})}));
  C.ledApply=function(){C.mnCfg=ledCfg;C.mnRules=ledRules;C.mnTxns=[{id:"t9",amt:-3}];return 1;};
  await C.ledPull(false);
  ok(C.ledPulledOnce===true,"ledPulledOnce 应为 true");
  ok(same(savedKeys().sort(),["tt_mncfg","tt_mnrules"]),"拉完应存两个键，得 "+JSON.stringify(savedKeys()));
  ok(C.mnCfg.piiMoved===1&&C.mnCfg.recur&&C.mnCfg.recur.length===1,"应在账本那份上迁");
  ok(same(C.mnRules.housing,["ledger rent","acme property"]),"得 "+JSON.stringify(C.mnRules.housing));
  saved=[];await C.ledPull(false);
  ok(saved.length===0,"之后的拉取不再迁，得 "+JSON.stringify(savedKeys()));

  cur="k3. 账本里别的设备已经迁过：拉完不再迁";
  s=stale();
  C=mk(s.cfg,s.rules,s.txns,legacyEnv({sbUser:{id:"u"},sbSettled:true,pulledOnce:true,
    LED:{id:"L1",role:"member",at:"2026-12-01T00:00:00Z"},ledReady:true,ledPulledOnce:false,SB:fakeSB({data:[]})}));
  C.ledApply=function(){C.mnCfg.piiMoved=1;C.mnCfg.payerRules=[{n:"X",kw:["y"]}];return 2;};
  await C.ledPull(false);
  ok(C.ledPulledOnce===true&&saved.length===0,"不该存，得 "+JSON.stringify(savedKeys()));
  ok(same(C.mnCfg.payerRules,[{n:"X",kw:["y"]}]),"账本里她的规则原样留着");

  cur="k5. 账本拉取失败：不算拉过、不迁";
  s=stale();var applied=0;
  C=mk(s.cfg,s.rules,s.txns,legacyEnv({sbUser:{id:"u"},sbSettled:true,pulledOnce:true,
    LED:{id:"L1",role:"owner",at:null},ledReady:true,ledPulledOnce:false,
    SB:fakeSB(function(){return Promise.reject(new Error("network"));})}));
  C.ledApply=function(){applied++;return 0;};
  await C.ledPull(false);
  ok(C.ledPulledOnce===false&&applied===0,"ledPulledOnce 应仍为 false");
  ok(saved.length===0&&!("piiMoved" in C.mnCfg),"不该迁，得 "+JSON.stringify(savedKeys()));
  C.SB=fakeSB({error:{message:"denied"}});
  await C.ledPull(false);
  ok(C.ledPulledOnce===false&&saved.length===0,"服务端报错也一样");

  cur="k6. 拉的过程中换了账本（ledApply 之前就退出）：不算拉过、不迁";
  s=stale();applied=0;
  C=mk(s.cfg,s.rules,s.txns,legacyEnv({sbUser:{id:"u"},sbSettled:true,pulledOnce:true,
    LED:{id:"L1",role:"owner",at:null},ledReady:true,ledPulledOnce:false}));
  C.SB=fakeSB(function(){C.LED={id:"L2",role:"owner",at:null};return Promise.resolve({data:[]});});
  C.ledApply=function(){applied++;return 0;};
  await C.ledPull(false);
  ok(applied===0&&C.ledPulledOnce===false,"ledPulledOnce 应仍为 false");
  ok(saved.length===0,"不该迁，得 "+JSON.stringify(savedKeys()));

  cur="k4. 退出账本、重新加入时，「账本拉过了」要清掉";
  var whole=src.join("\n");
  var lv=grab("function ledLeave(why){"),jn=grab("function ledJoin(L,role){");
  ok(lv.indexOf("ledPulledOnce=false")>=0,"ledLeave 里要把 ledPulledOnce 清掉");
  ok(jn.indexOf("ledPulledOnce=false")>=0,"ledJoin 里要把 ledPulledOnce 清掉");
  ok(/var ledReady=false,[^;]*ledPulledOnce=false/.test(whole),"ledPulledOnce 要跟 ledReady 一起声明，初值 false");
}

syncTests().catch(function(e){fail++;console.log("  x ["+cur+"] 抛错："+(e&&e.stack||e));}).then(function(){
  console.log("");
  console.log((fail?("x "+fail+" 条不通过，"):"")+"v "+pass+" 条通过");
  process.exit(fail?1:0);});
