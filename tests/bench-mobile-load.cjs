// 第二阶段速度基线/对比：390x844 手机视口 + CDP 模拟移动网络限速。
// 使用隔离临时目录与本地 SQLite，不触碰 .private/journal.sqlite 与线上数据。
// 用法：node tests/bench-mobile-load.cjs [JSON输出路径]
const fs=require('node:fs'),os=require('node:os'),path=require('node:path'),cp=require('node:child_process');
const root=path.resolve(__dirname,'..');
const tmp=fs.mkdtempSync(path.join(os.tmpdir(),'he-ni-bench-'));
for(const f of ['server.cjs','seed.cjs','photo-samples.cjs'])fs.copyFileSync(path.join(root,f),path.join(tmp,f));
fs.mkdirSync(path.join(tmp,'site'),{recursive:true});
for(const f of fs.readdirSync(path.join(root,'site'))){
  const src=path.join(root,'site',f),dst=path.join(tmp,'site',f);
  if(fs.statSync(src).isDirectory()){
    fs.mkdirSync(dst,{recursive:true});
    for(const sub of fs.readdirSync(src))fs.copyFileSync(path.join(src,sub),path.join(dst,sub));
  }else fs.copyFileSync(src,dst);
}
const port=4211,debugPort=require('./browser-helper.cjs').debugPort(),base='http://127.0.0.1:'+port;
const edge='C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe';
const server=cp.spawn(process.execPath,[path.join(tmp,'server.cjs')],{env:{...process.env,JOURNAL_PORT:String(port),JOURNAL_HOST:'127.0.0.1'},stdio:'ignore'});
const sleep=ms=>new Promise(r=>setTimeout(r,ms));
const waitForExit=proc=>new Promise(resolve=>{
  if(proc.exitCode!==null||proc.signalCode!==null)return resolve();
  const timer=setTimeout(resolve,5000);
  proc.once('exit',()=>{clearTimeout(timer);resolve()});
});
const waitFor=async(fn,label,tries=100)=>{for(let i=0;i<tries;i++){const v=await fn();if(v)return v;await sleep(100)}throw Error('超时等待: '+label)};

class CDP{
  constructor(ws){this.ws=ws;this.id=0;this.pending=new Map();ws.onmessage=ev=>{
    const msg=JSON.parse(ev.data);
    if(msg.id&&this.pending.has(msg.id)){const {resolve,reject}=this.pending.get(msg.id);this.pending.delete(msg.id);msg.error?reject(Error(msg.error.message)):resolve(msg.result)}
    else if(msg.method==='Network.responseReceived')this.onResponse?.(msg.params);
    else if(msg.method==='Network.loadingFinished')this.onFinish?.(msg.params);
  }}
  send(method,params={}){const id=++this.id;return new Promise((resolve,reject)=>{this.pending.set(id,{resolve,reject});this.ws.send(JSON.stringify({id,method,params}))})}
  async eval(expr){const r=await this.send('Runtime.evaluate',{expression:'(async()=>{'+expr+'})()',awaitPromise:true,returnByValue:true});if(r.exceptionDetails)throw Error(r.exceptionDetails.exception?.description||r.exceptionDetails.text);return r.result.value}
}
const median=arr=>{const a=arr.slice().sort((x,y)=>x-y);return Math.round(a[Math.floor(a.length/2)])};
const avg=arr=>Math.round(arr.reduce((x,y)=>x+y,0)/arr.length);
(async()=>{
  await waitFor(async()=>{try{return (await fetch(base+'/')).ok}catch{}}, '本地服务启动');
  const credentials=JSON.parse(fs.readFileSync(path.join(tmp,'.private','accounts.json'),'utf8'));
  const login=await fetch(base+'/login',{method:'POST',headers:{'Content-Type':'application/json',Origin:base},body:JSON.stringify({id:'练习',password:credentials.A})});
  const cookie=login.headers.get('set-cookie').split(';')[0];
  const samples=[],SAMPLES=5;
  for(let i=0;i<SAMPLES;i++){
    let browser,ws;
    try{
      browser=cp.spawn(edge,['--headless=new','--disable-gpu','--no-first-run','--no-default-browser-check','--disable-extensions','--remote-debugging-port='+debugPort,'--user-data-dir='+path.join(tmp,'edge-'+i),'--window-size=390,844','about:blank'],{stdio:'ignore'});
      const target=await waitFor(async()=>{try{const list=await(await fetch('http://127.0.0.1:'+debugPort+'/json')).json();return list.find(t=>t.type==='page')}catch{}}, '浏览器调试端口');
      ws=new WebSocket(target.webSocketDebuggerUrl);
      await new Promise((resolve,reject)=>{ws.onopen=resolve;ws.onerror=reject});
      const cdp=new CDP(ws);
      await cdp.send('Page.enable');await cdp.send('Runtime.enable');await cdp.send('Network.enable');
      await cdp.send('Network.setCacheDisabled',{cacheDisabled:true});
      await cdp.send('Network.emulateNetworkConditions',{offline:false,latency:150,downloadThroughput:200000,uploadThroughput:75000});
      await cdp.send('Emulation.setDeviceMetricsOverride',{width:390,height:844,deviceScaleFactor:2,mobile:true});
      await cdp.send('Network.setCookie',{name:'session',value:cookie.split('=')[1],domain:'127.0.0.1',path:'/',httpOnly:true});
      await cdp.send('Page.addScriptToEvaluateOnNewDocument',{source:`
        window.__marks={};
        new MutationObserver(()=>{
          if(!window.__marks.home&&document.querySelector('#home .date-link'))window.__marks.home=performance.now();
          if(!window.__marks.date&&document.querySelector('#datePage .entry,#datePage .quick-entry,#datePage .voice-entry'))window.__marks.date=performance.now();
          if(!window.__marks.reader&&document.querySelector('#reader #text [data-offset]'))window.__marks.reader=performance.now();
          if(!window.__marks.thread&&document.querySelector('#thread #msgs'))window.__marks.thread=performance.now();
        }).observe(document,{subtree:true,childList:true,attributes:true});
      `});
      const urls=new Map(),finished=[];
      cdp.onResponse=p=>urls.set(p.requestId,{url:p.response.url,size:p.response.encodedDataLength||0});
      cdp.onFinish=p=>{const item=urls.get(p.requestId);if(item)finished.push({...item,at:Date.now(),bytes:p.encodedDataLength||item.size})};
      await cdp.send('Page.navigate',{url:base+'/'});
      await waitFor(()=>cdp.eval('return window.__marks.home||0'),'首页内容出现');
      const homeAt=Date.now();
      const initialBytes=finished.filter(f=>f.at<=homeAt).reduce((sum,f)=>sum+f.bytes,0);
      const marks=await cdp.eval('return window.__marks');
      await cdp.eval(`document.querySelector('#home [data-action^="date:"]').click();for(let i=0;i<80&&!window.__marks.date;i++)await new Promise(r=>setTimeout(r,50));return true`);
      await waitFor(()=>cdp.eval('return window.__marks.date||0'),'日期列表出现');
      await cdp.eval(`document.querySelector('#datePage [data-action^="dayRead:"]').click();for(let i=0;i<80&&!window.__marks.reader;i++)await new Promise(r=>setTimeout(r,50));return true`);
      await waitFor(()=>cdp.eval('return window.__marks.reader||0'),'全文出现');
      await cdp.eval(`const bubble=document.querySelector('#reader [data-action^="bubble:"]');if(bubble)bubble.click();else{const node=document.querySelector('#text [data-offset]').firstChild;const r=document.createRange();r.setStart(node,0);r.setEnd(node,Math.min(4,node.textContent.length));const sel=getSelection();sel.removeAllRanges();sel.addRange(r);document.dispatchEvent(new Event('selectionchange'));document.querySelector('#quoteAction').click();}for(let i=0;i<80&&!window.__marks.thread;i++)await new Promise(r=>setTimeout(r,50));return true`);
      await waitFor(()=>cdp.eval('return window.__marks.thread||0'),'批注对话出现');
      const finalMarks=await cdp.eval('return window.__marks');
      samples.push({
        home:Math.round(marks.home),date:Math.round(finalMarks.date-marks.home),
        reader:Math.round(finalMarks.reader-finalMarks.date),thread:Math.round(finalMarks.thread-finalMarks.reader),
        initialBytes,totalBytes:finished.reduce((sum,f)=>sum+f.bytes,0)
      });
      console.log('sample '+(i+1)+': '+JSON.stringify(samples.at(-1)));
    }finally{
      try{ws?.close()}catch{};try{require('./browser-helper.cjs').killTree(browser)}catch{};
      await Promise.all([browser?waitForExit(browser):Promise.resolve()]);
    }
  }
  const summary={
    environment:{device:'Windows 11 桌面 / Edge 无头浏览器，390x844 DPR2 手机视口（非实体手机）',network:'CDP 限速 1.6 Mbps 下行 / 600 kbps 上行 / 150 ms RTT',cache:'disabled',samples:SAMPLES},
    medianMs:{home:median(samples.map(s=>s.home)),date:median(samples.map(s=>s.date)),reader:median(samples.map(s=>s.reader)),thread:median(samples.map(s=>s.thread))},
    avgMs:{home:avg(samples.map(s=>s.home)),date:avg(samples.map(s=>s.date)),reader:avg(samples.map(s=>s.reader)),thread:avg(samples.map(s=>s.thread))},
    initialBytesMedian:median(samples.map(s=>s.initialBytes)),totalBytesMedian:median(samples.map(s=>s.totalBytes)),samples
  };
  console.log('SUMMARY '+JSON.stringify(summary));
  if(process.argv[2])fs.writeFileSync(process.argv[2],JSON.stringify(summary,null,2));
})().catch(e=>{console.error(e);process.exitCode=1}).finally(async()=>{
  server.kill();await waitForExit(server);
  for(let i=0;i<10;i++){try{fs.rmSync(tmp,{recursive:true,force:true});break}catch{await sleep(250)}}
  process.exit(process.exitCode||0);
});
