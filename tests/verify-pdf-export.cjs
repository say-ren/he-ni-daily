// 验证 PDF 库按需加载：首屏不请求 vendor、点导出后加载一次并生成 PDF；加载失败时提示不变。
const fs=require('node:fs'),os=require('node:os'),path=require('node:path'),cp=require('node:child_process'),assert=require('node:assert/strict');
const root=path.resolve(__dirname,'..');
const tmp=fs.mkdtempSync(path.join(os.tmpdir(),'he-ni-pdf-'));
for(const f of ['server.cjs','seed.cjs','photo-samples.cjs'])fs.copyFileSync(path.join(root,f),path.join(tmp,f));
fs.mkdirSync(path.join(tmp,'site'),{recursive:true});
for(const f of fs.readdirSync(path.join(root,'site'))){
  const src=path.join(root,'site',f),dst=path.join(tmp,'site',f);
  if(fs.statSync(src).isDirectory()){
    fs.mkdirSync(dst,{recursive:true});
    for(const sub of fs.readdirSync(src))fs.copyFileSync(path.join(src,sub),path.join(dst,sub));
  }else fs.copyFileSync(src,dst);
}
const port=4221,debugPort=require('./browser-helper.cjs').debugPort(),base='http://127.0.0.1:'+port;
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
    else if(msg.method==='Network.responseReceived')this.onResponse?.(msg.params.response.url);
    else if(msg.method==='Network.loadingFailed')this.onFail?.(msg.params);
  }}
  send(method,params={}){const id=++this.id;return new Promise((resolve,reject)=>{this.pending.set(id,{resolve,reject});this.ws.send(JSON.stringify({id,method,params}))})}
  async eval(expr){const r=await this.send('Runtime.evaluate',{expression:'(async()=>{'+expr+'})()',awaitPromise:true,returnByValue:true});if(r.exceptionDetails)throw Error(r.exceptionDetails.exception?.description||r.exceptionDetails.text);return r.result.value}
}
(async()=>{
  await waitFor(async()=>{try{return (await fetch(base+'/')).ok}catch{}}, '本地服务启动');
  const accounts=JSON.parse(fs.readFileSync(path.join(tmp,'.private','accounts.json'),'utf8'));
  let browser,ws;
  try{
    browser=cp.spawn(edge,['--headless=new','--disable-gpu','--no-first-run','--no-default-browser-check','--disable-extensions','--remote-debugging-port='+debugPort,'--user-data-dir='+path.join(tmp,'edge'),'--window-size=390,844','about:blank'],{stdio:'ignore'});
    const target=await waitFor(async()=>{try{const list=await(await fetch('http://127.0.0.1:'+debugPort+'/json')).json();return list.find(t=>t.type==='page')}catch{}}, '浏览器调试端口');
    ws=new WebSocket(target.webSocketDebuggerUrl);
    await new Promise((resolve,reject)=>{ws.onopen=resolve;ws.onerror=reject});
    const cdp=new CDP(ws);
    await cdp.send('Page.enable');await cdp.send('Runtime.enable');await cdp.send('Network.enable');
    const requests=[];cdp.onResponse=url=>requests.push(url);
    await cdp.send('Emulation.setDeviceMetricsOverride',{width:390,height:844,deviceScaleFactor:2,mobile:true});
    await cdp.send('Page.navigate',{url:base+'/'});
    await waitFor(()=>cdp.eval('return !!document.querySelector("#login form")'),'登录页出现');
    const beforeLogin=requests.length;
    await cdp.eval(`
      document.querySelector('#account').value='练习';
      document.querySelector('#password').value=${JSON.stringify(accounts.A)};
      document.querySelector('#login form button[type=submit],#login form button.primary').click();
      for(let i=0;i<60&&!document.querySelector('#home');i++)await new Promise(r=>setTimeout(r,100));
      return true;
    `);
    const firstScreen=await cdp.eval(`return {pdfLib:!!window.PDFLib,vendor:document.querySelectorAll('script[src*="pdf-lib"]').length}`);
    assert.equal(firstScreen.pdfLib,false,'首屏不应加载 PDFLib');
    assert.equal(firstScreen.vendor,0,'首屏不应插入 PDF 库脚本');
    assert.equal(requests.slice(beforeLogin).filter(u=>u.includes('pdf-lib')).length,0,'首屏不应请求 vendor/pdf-lib.min.js');

    // 捕获下载 blob，检查确实是有效 PDF 文件。
    const exportState=await cdp.eval(`
      window.__pdfBlobs=[];const create=URL.createObjectURL.bind(URL);
      URL.createObjectURL=blob=>{if(blob.type==='application/pdf')window.__pdfBlobs.push(blob);return create(blob)};
      document.querySelector('#home [data-action=settings]').click();
      for(let i=0;i<60&&!document.querySelector('#settings');i++)await new Promise(r=>setTimeout(r,100));
      document.querySelector('#settings [data-action=exportPdf]').click();
      for(let i=0;i<120&&!/PDF 已生成|导出失败/.test(document.querySelector('#exportStatus')?.textContent||'');i++)await new Promise(r=>setTimeout(r,100));
      return {status:document.querySelector('#exportStatus')?.textContent,pdfLib:!!window.PDFLib,scripts:document.querySelectorAll('script[src*="pdf-lib"]').length,blobs:window.__pdfBlobs.length};
    `);
    const exported=await cdp.eval(`
      const blob=window.__pdfBlobs[0];
      return blob?{size:blob.size,head:Array.from(new Uint8Array(await blob.slice(0,8).arrayBuffer())).map(n=>String.fromCharCode(n)).join('')}:null;
    `);
    await sleep(300);
    const vendorCalls=requests.filter(u=>u.includes('pdf-lib.min.js'));
    assert.equal(vendorCalls.length,1,'点导出后应只请求一次 PDF 库，实际 '+vendorCalls.length);
    assert.ok(exported&&exported.head.startsWith('%PDF-'),'应生成有效 PDF，实际 '+JSON.stringify(exported));
    assert.ok(exported.size>10000,'PDF 内容不应为空');
    console.log('OK: 首屏不加载 PDF 库；点导出后按需加载一次并生成 '+exported.size+' 字节 PDF');
  }finally{
    try{ws?.close()}catch{};try{require('./browser-helper.cjs').killTree(browser)}catch{};
    await Promise.all([browser?waitForExit(browser):Promise.resolve()]);
  }

  // 失败路径：阻断 PDF 库请求，确认提示文案与重试行为不变。
  let browser2,ws2;
  try{
    browser2=cp.spawn(edge,['--headless=new','--disable-gpu','--no-first-run','--no-default-browser-check','--disable-extensions','--remote-debugging-port='+(debugPort+1),'--user-data-dir='+path.join(tmp,'edge-fail'),'--window-size=390,844','about:blank'],{stdio:'ignore'});
    const target=await waitFor(async()=>{try{const list=await(await fetch('http://127.0.0.1:'+(debugPort+1)+'/json')).json();return list.find(t=>t.type==='page')}catch{}}, '浏览器调试端口');
    ws2=new WebSocket(target.webSocketDebuggerUrl);
    await new Promise((resolve,reject)=>{ws2.onopen=resolve;ws2.onerror=reject});
    const cdp=new CDP(ws2);
    await cdp.send('Page.enable');await cdp.send('Runtime.enable');await cdp.send('Network.enable');
    await cdp.send('Network.setBlockedURLs',{urls:['*vendor/pdf-lib.min.js*']});
    await cdp.send('Emulation.setDeviceMetricsOverride',{width:390,height:844,deviceScaleFactor:2,mobile:true});
    await cdp.send('Page.navigate',{url:base+'/'});
    await waitFor(()=>cdp.eval('return !!document.querySelector("#login form")'),'登录页出现');
    const failed=await cdp.eval(`
      document.querySelector('#account').value='练习';
      document.querySelector('#password').value=${JSON.stringify(accounts.A)};
      document.querySelector('#login form button[type=submit],#login form button.primary').click();
      for(let i=0;i<60&&!document.querySelector('#home');i++)await new Promise(r=>setTimeout(r,100));
      document.querySelector('#home [data-action=settings]').click();
      for(let i=0;i<60&&!document.querySelector('#settings');i++)await new Promise(r=>setTimeout(r,100));
      document.querySelector('#settings [data-action=exportPdf]').click();
      for(let i=0;i<80&&!/导出失败/.test(document.querySelector('#exportStatus')?.textContent||'');i++)await new Promise(r=>setTimeout(r,100));
      return {status:document.querySelector('#exportStatus')?.textContent,notice:document.querySelector('#notice')?.textContent,scripts:document.querySelectorAll('script[src*="pdf-lib"]').length};
    `);
    assert.equal(failed.status,'导出失败，可重试。','加载失败提示应保持不变');
    assert.equal(failed.notice,'导出组件未就绪，请刷新页面后重试','组件未就绪提示应保持不变');
    assert.equal(failed.scripts,0,'加载失败的脚本节点应移除以便重试');
    console.log('OK: PDF 库加载失败时提示不变且可重试');
  }finally{
    try{ws2?.close()}catch{};try{require('./browser-helper.cjs').killTree(browser2)}catch{};
    await Promise.all([browser2?waitForExit(browser2):Promise.resolve()]);
  }
})().catch(e=>{console.error(e);process.exitCode=1}).finally(async()=>{
  server.kill();await waitForExit(server);
  for(let i=0;i<10;i++){try{fs.rmSync(tmp,{recursive:true,force:true});break}catch{await sleep(250)}}
  process.exit(process.exitCode||0);
});
