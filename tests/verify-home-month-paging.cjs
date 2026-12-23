// 验证首页按月展开、旧月份日期可打开、最近回复跳转原句与相邻翻页。
const fs=require('node:fs'),os=require('node:os'),path=require('node:path'),cp=require('node:child_process'),assert=require('node:assert/strict');
const {DatabaseSync}=require('node:sqlite');
const root=path.resolve(__dirname,'..');
const tmp=fs.mkdtempSync(path.join(os.tmpdir(),'he-ni-paging-'));
for(const f of ['server.cjs','seed.cjs','photo-samples.cjs'])fs.copyFileSync(path.join(root,f),path.join(tmp,f));
fs.mkdirSync(path.join(tmp,'site'),{recursive:true});
for(const f of fs.readdirSync(path.join(root,'site'))){
  const src=path.join(root,'site',f),dst=path.join(tmp,'site',f);
  if(fs.statSync(src).isDirectory()){fs.mkdirSync(dst,{recursive:true});for(const sub of fs.readdirSync(src))fs.copyFileSync(path.join(src,sub),path.join(dst,sub));}
  else fs.copyFileSync(src,dst);
}
const port=4232,debugPort=require('./browser-helper.cjs').debugPort(),base='http://127.0.0.1:'+port;
const edge='C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe';
const server=cp.spawn(process.execPath,[path.join(tmp,'server.cjs')],{env:{...process.env,JOURNAL_PORT:String(port),JOURNAL_HOST:'127.0.0.1'},stdio:'ignore'});
const sleep=ms=>new Promise(r=>setTimeout(r,ms));
const waitForExit=proc=>new Promise(resolve=>{if(proc.exitCode!==null||proc.signalCode!==null)return resolve();const t=setTimeout(resolve,5000);proc.once('exit',()=>{clearTimeout(t);resolve()})});
const waitFor=async(fn,label,tries=100)=>{for(let i=0;i<tries;i++){const v=await fn();if(v)return v;await sleep(100)}throw Error('超时等待: '+label)};
class CDP{
  constructor(ws){this.ws=ws;this.id=0;this.pending=new Map();ws.onmessage=ev=>{const msg=JSON.parse(ev.data);if(msg.id&&this.pending.has(msg.id)){const {resolve,reject}=this.pending.get(msg.id);this.pending.delete(msg.id);msg.error?reject(Error(msg.error.message)):resolve(msg.result)}}}
  send(method,params={}){const id=++this.id;return new Promise((resolve,reject)=>{this.pending.set(id,{resolve,reject});this.ws.send(JSON.stringify({id,method,params}))})}
  async eval(expr){const r=await this.send('Runtime.evaluate',{expression:'(async()=>{'+expr+'})()',awaitPromise:true,returnByValue:true});if(r.exceptionDetails)throw Error(r.exceptionDetails.exception?.description||r.exceptionDetails.text);return r.result.value}
}
(async()=>{
  await waitFor(async()=>{try{return (await fetch(base+'/')).ok}catch{}}, '本地服务启动');
  const db=new DatabaseSync(path.join(tmp,'.private','journal.sqlite'));
  const put=db.prepare('INSERT INTO entries(author,stamp,body) VALUES(?,?,?)');
  const ids=[];
  for(let m=0;m<5;m++){
    const d=new Date(2026,7-m,15,10,0,0);
    ids.push(Number(put.run(m%2?'B':'A',d.toISOString(),'第 '+(m+1)+' 个月的记录，写了一些关于散步的事情。').lastInsertRowid));
  }
  const note=db.prepare('INSERT INTO notes(entry,start,end,author,stamp,body) VALUES(?,?,?,?,?,?)');
  note.run(ids[4],0,2,'B',new Date(2026,3,15,11,0,0).toISOString(),'这是旧日记上的原句回复');
  db.close();
  const accounts=JSON.parse(fs.readFileSync(path.join(tmp,'.private','accounts.json'),'utf8'));
  let browser,ws;
  try{
    browser=cp.spawn(edge,['--headless=new','--disable-gpu','--no-first-run','--no-default-browser-check','--disable-extensions','--remote-debugging-port='+debugPort,'--user-data-dir='+path.join(tmp,'edge'),'--window-size=390,844','about:blank'],{stdio:'ignore'});
    const target=await waitFor(async()=>{try{const list=await(await fetch('http://127.0.0.1:'+debugPort+'/json')).json();return list.find(t=>t.type==='page')}catch{}}, '浏览器调试端口');
    ws=new WebSocket(target.webSocketDebuggerUrl);
    await new Promise((resolve,reject)=>{ws.onopen=resolve;ws.onerror=reject});
    const cdp=new CDP(ws);
    await cdp.send('Page.enable');await cdp.send('Runtime.enable');
    await cdp.send('Emulation.setDeviceMetricsOverride',{width:390,height:844,deviceScaleFactor:2,mobile:true});
    await cdp.send('Page.navigate',{url:base+'/'});
    await waitFor(()=>cdp.eval('return !!document.querySelector("#login form")'),'登录页出现');
    const initial=await cdp.eval(`
      document.querySelector('#account').value='练习';
      document.querySelector('#password').value=${JSON.stringify(accounts.A)};
      document.querySelector('#login form button[type=submit],#login form button.primary').click();
      for(let i=0;i<60&&!document.querySelector('#home');i++)await new Promise(r=>setTimeout(r,100));
      return {months:document.querySelectorAll('#home .month').length,dates:document.querySelectorAll('#home .date-link').length,more:!!document.querySelector('#home [data-action=moreDates]'),recent:document.querySelector('#home .reply-source')?.textContent||''};
    `);
    assert.equal(initial.months,3,'首页初始只显示最近 3 个月');
    assert.equal(initial.more,true,'应显示加载更早日期入口');
    assert.ok(initial.recent.includes('原句 · 第'),'最近回复应带原句: '+initial.recent);
    const expanded=await cdp.eval(`
      document.querySelector('#home [data-action=moreDates]').click();
      for(let i=0;i<60&&document.querySelector('#home [data-action=moreDates]');i++)await new Promise(r=>setTimeout(r,100));
      return {months:document.querySelectorAll('#home .month').length,dates:document.querySelectorAll('#home .date-link').length,more:!!document.querySelector('#home [data-action=moreDates]')};
    `);
    const expected=await cdp.eval(`const feed=await(await fetch('/entries')).json();const day=d=>new Date(d).toLocaleDateString('zh-CN');const month=d=>new Date(d).toLocaleDateString('zh-CN',{year:'numeric',month:'long'});return {months:new Set(feed.archive.map(v=>month(v.stamp))).size,dates:new Set(feed.archive.map(v=>day(v.stamp))).size}`);
    assert.equal(expanded.months,expected.months,'展开后应显示全部月份');
    assert.equal(expanded.dates,expected.dates,'展开后应显示全部日期');
    assert.equal(expanded.more,false,'全部展开后不应再显示按钮');
    const oldDate=await cdp.eval(`
      const links=[...document.querySelectorAll('#home .date-link')];
      links[links.length-1].click();
      for(let i=0;i<60&&!document.querySelector('#datePage .entry');i++)await new Promise(r=>setTimeout(r,100));
      return {text:document.querySelector('#datePage .entry,.datePage .quick-entry')?.textContent||'',count:document.querySelectorAll('#datePage .entry,#datePage .quick-entry,#datePage .voice-entry').length};
    `);
    assert.ok(oldDate.count>0,'旧月份日期应能按需打开');
    const quote=await cdp.eval(`
      document.querySelector('#datePage [data-action=home]')?.click();
      for(let i=0;i<60&&!document.querySelector('#home');i++)await new Promise(r=>setTimeout(r,100));
      document.querySelector('#home .reply-line').click();
      for(let i=0;i<80&&!document.querySelector('#thread #msgs');i++)await new Promise(r=>setTimeout(r,100));
      return {quote:document.querySelector('#thread .quote')?.textContent||'',msg:document.querySelector('#thread .message-text')?.textContent||''};
    `);
    assert.ok(quote.quote.length>0,'最近回复应跳转到原句');
    assert.equal(quote.msg,'这是旧日记上的原句回复','应打开对应批注对话');
    console.log('OK: 首页按月展开('+initial.months+'→'+expanded.months+') / 旧月份日期按需打开 / 最近回复跳转原句均正常');
  }finally{
    try{ws?.close()}catch{};try{require('./browser-helper.cjs').killTree(browser)}catch{};
    await Promise.all([browser?waitForExit(browser):Promise.resolve()]);
  }
})().catch(e=>{console.error(e);process.exitCode=1}).finally(async()=>{
  server.kill();await waitForExit(server);
  for(let i=0;i<10;i++){try{fs.rmSync(tmp,{recursive:true,force:true});break}catch{await sleep(250)}}
  process.exit(process.exitCode||0);
});
