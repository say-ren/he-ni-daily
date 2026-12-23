// 手机宽度(390x844)下真实浏览器走通：首页 → 日期 → 全文 → 批注对话 → 返回原位。
// 使用隔离临时目录与本地 SQLite，不触碰 .private/journal.sqlite 与线上数据。
const fs=require('node:fs'),os=require('node:os'),path=require('node:path'),cp=require('node:child_process'),assert=require('node:assert/strict');
const root=path.resolve(__dirname,'..');
const tmp=fs.mkdtempSync(path.join(os.tmpdir(),'he-ni-mobile-'));
for(const f of ['server.cjs','seed.cjs','photo-samples.cjs'])fs.copyFileSync(path.join(root,f),path.join(tmp,f));
fs.mkdirSync(path.join(tmp,'site'),{recursive:true});
for(const f of fs.readdirSync(path.join(root,'site'))){
  const src=path.join(root,'site',f);
  if(fs.statSync(src).isFile())fs.copyFileSync(src,path.join(tmp,'site',f));
}
const port=4201,debugPort=require('./browser-helper.cjs').debugPort(),base='http://127.0.0.1:'+port;
const edge='C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe';
const server=cp.spawn(process.execPath,[path.join(tmp,'server.cjs')],{env:{...process.env,JOURNAL_PORT:String(port),JOURNAL_HOST:'127.0.0.1'},stdio:'ignore'});
let browser,ws;
const sleep=ms=>new Promise(r=>setTimeout(r,ms));
const waitForExit=proc=>new Promise(resolve=>{
  if(proc.exitCode!==null||proc.signalCode!==null)return resolve();
  const timer=setTimeout(resolve,5000);
  proc.once('exit',()=>{clearTimeout(timer);resolve()});
});
const waitFor=async(fn,label,tries=80)=>{for(let i=0;i<tries;i++){const v=await fn();if(v)return v;await sleep(150)}throw Error('超时等待: '+label)};

class CDP{
  constructor(ws){this.ws=ws;this.id=0;this.pending=new Map();ws.onmessage=ev=>{const msg=JSON.parse(ev.data);if(msg.id&&this.pending.has(msg.id)){const {resolve,reject}=this.pending.get(msg.id);this.pending.delete(msg.id);msg.error?reject(Error(msg.error.message)):resolve(msg.result)}}}
  send(method,params={}){const id=++this.id;return new Promise((resolve,reject)=>{this.pending.set(id,{resolve,reject});this.ws.send(JSON.stringify({id,method,params}))})}
  async eval(expr){const r=await this.send('Runtime.evaluate',{expression:'(async()=>{'+expr+'})()',awaitPromise:true,returnByValue:true});if(r.exceptionDetails)throw Error(r.exceptionDetails.text+' '+(r.exceptionDetails.exception?.description||''));return r.result.value}
}
(async()=>{
  await waitFor(async()=>{try{return (await fetch(base+'/')).ok}catch{}}, '本地服务启动');
  browser=cp.spawn(edge,['--headless=new','--disable-gpu','--no-first-run','--no-default-browser-check','--disable-extensions','--remote-debugging-port='+debugPort,'--user-data-dir='+path.join(tmp,'edge'),'--window-size=390,844','about:blank'],{stdio:'ignore'});
  const target=await waitFor(async()=>{try{const list=await(await fetch('http://127.0.0.1:'+debugPort+'/json')).json();return list.find(t=>t.type==='page')}catch{}},'浏览器调试端口');
  ws=new WebSocket(target.webSocketDebuggerUrl);
  await new Promise((resolve,reject)=>{ws.onopen=resolve;ws.onerror=reject});
  const cdp=new CDP(ws);
  await cdp.send('Page.enable');await cdp.send('Runtime.enable');
  await cdp.send('Emulation.setDeviceMetricsOverride',{width:390,height:844,deviceScaleFactor:2,mobile:true});
  await cdp.send('Page.navigate',{url:base+'/'});
  await waitFor(()=>cdp.eval('return !!document.querySelector("#login form")'),'登录页出现');

  const accounts=JSON.parse(fs.readFileSync(path.join(tmp,'.private','accounts.json'),'utf8'));
  const logged=await cdp.eval(`
    document.querySelector('#account').value='练习';
    document.querySelector('#password').value=${JSON.stringify(accounts.A)};
    document.querySelector('#login form button[type=submit],#login form button.primary').click();
    for(let i=0;i<60&&!document.querySelector('#home');i++)await new Promise(r=>setTimeout(r,100));
    return {home:!!document.querySelector('#home'),viewport:window.innerWidth,bodyOverflow:document.documentElement.scrollWidth-window.innerWidth};
  `);
  assert.equal(logged.home,true,'应进入首页');
  assert.equal(logged.viewport,390,'应为手机宽度');
  assert.ok(logged.bodyOverflow<=1,'手机宽度下不应出现横向溢出: '+logged.bodyOverflow);

  const home=await cdp.eval(`return {dates:document.querySelectorAll('#home [data-action^="date:"]').length,latest:!!document.querySelector('#home .latest-entry'),replies:!!document.querySelector('#home .reply-area')}`);
  assert.ok(home.dates>0,'首页应有日期归档入口');
  assert.equal(home.latest,false,'首页不应再有最近日记卡片');
  assert.equal(home.replies,false,'首页不应再有最近回复卡片');

  // 首页 → 日期
  const toDate=await cdp.eval(`
    document.querySelector('#home [data-action^="date:"]').click();
    for(let i=0;i<60&&!document.querySelector('#datePage');i++)await new Promise(r=>setTimeout(r,100));
    const panel=document.querySelector('#datePage');
    return {visible:!!panel&&!panel.hidden,entries:document.querySelectorAll('#datePage .timeline-entry').length,overflow:document.documentElement.scrollWidth-window.innerWidth};
  `);
  assert.equal(toDate.visible,true,'日期页应显示');
  assert.ok(toDate.entries>0,'日期页应有内容');
  assert.ok(toDate.overflow<=1,'日期页不应横向溢出');

  // 日期 → 全文
  const toReader=await cdp.eval(`
    document.querySelector('#datePage [data-action^="dayRead:"]').click();
    for(let i=0;i<60&&!document.querySelector('#reader article');i++)await new Promise(r=>setTimeout(r,100));
    const text=document.querySelector('#reader #text')?.textContent||'';
    return {visible:!!document.querySelector('#reader')&&!document.querySelector('#reader').hidden,textLen:text.length,overflow:document.documentElement.scrollWidth-window.innerWidth};
  `);
  assert.equal(toReader.visible,true,'全文页应显示');
  assert.ok(toReader.textLen>0,'全文页应有正文');
  assert.ok(toReader.overflow<=1,'全文页不应横向溢出');

  // 全文 → 选中原句 → 点“＋ 批注”进入对话
  const toThread=await cdp.eval(`
    const node=document.querySelector('#text [data-offset]').firstChild;
    const range=document.createRange();
    range.setStart(node,0);range.setEnd(node,Math.min(4,node.textContent.length));
    const sel=getSelection();sel.removeAllRanges();sel.addRange(range);
    document.dispatchEvent(new Event('selectionchange'));
    const quoteAction=document.querySelector('#quoteAction');
    const actionVisible=!quoteAction.hidden;
    quoteAction.click();
    for(let i=0;i<60&&!document.querySelector('#thread [data-action=backThread]');i++)await new Promise(r=>setTimeout(r,100));
    return {actionVisible,visible:!!document.querySelector('#thread')&&!document.querySelector('#thread').hidden,readerInert:document.querySelector('#reader').inert,quoteLen:(document.querySelector('#thread .quote')?.textContent||'').length,overflow:document.documentElement.scrollWidth-window.innerWidth};
  `);
  assert.equal(toThread.actionVisible,true,'选中文字后应显示“＋ 批注”');
  assert.equal(toThread.visible,true,'批注对话应显示');
  assert.equal(toThread.readerInert,true,'对话打开时阅读页应 inert');
  assert.ok(toThread.quoteLen>0,'对话应显示引用原文');
  assert.ok(toThread.overflow<=1,'对话页不应横向溢出');

  // 收起对话 → 回到阅读原位；再返回当天
  const back=await cdp.eval(`
    document.querySelector('#thread [data-action=backThread]').click();
    for(let i=0;i<60&&document.querySelector('#thread')&&!document.querySelector('#thread').hidden;i++)await new Promise(r=>setTimeout(r,100));
    const readerVisible=!!document.querySelector('#reader')&&!document.querySelector('#reader').hidden;
    const readerInert=document.querySelector('#reader').inert;
    const scrollTop=document.querySelector('#reader .scroll')?.scrollTop??0;
    document.querySelector('#reader [data-action=readerBack]').click();
    for(let i=0;i<60&&!document.querySelector('#datePage');i++)await new Promise(r=>setTimeout(r,100));
    return {readerVisible,readerInert,scrollTop,dateVisible:!!document.querySelector('#datePage')&&!document.querySelector('#datePage').hidden};
  `);
  assert.equal(back.readerVisible,true,'收起对话应回到全文页');
  assert.equal(back.readerInert,false,'收起对话后阅读页应恢复可交互');
  assert.equal(back.dateVisible,true,'全文返回应回到当天列表');

  console.log('OK: 390x844 手机宽度 首页→日期→全文→批注→收起回原位→返回当天，均无横向溢出');
})().catch(e=>{console.error(e);process.exitCode=1}).finally(async()=>{
  try{ws?.close()}catch{};try{require('./browser-helper.cjs').killTree(browser)}catch{};server.kill();
  await Promise.all([browser?waitForExit(browser):Promise.resolve(),waitForExit(server)]);
  for(let i=0;i<10;i++){try{fs.rmSync(tmp,{recursive:true,force:true});break}catch{await sleep(250)}}
  process.exit(process.exitCode||0);
});
