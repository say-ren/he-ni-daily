// 日期归档窄屏回归：红色未读数字固定在右上角，箭头和日期保持对齐。
const fs=require('node:fs'),os=require('node:os'),path=require('node:path'),cp=require('node:child_process'),assert=require('node:assert/strict');
const {pathToFileURL}=require('node:url');
const {debugPort,killTree,waitForExit}=require('./browser-helper.cjs');
const root=path.resolve(__dirname,'..');
const tmp=fs.mkdtempSync(path.join(os.tmpdir(),'he-ni-date-row-'));
const css=fs.readFileSync(path.join(root,'site','experience.css'),'utf8');
const counts=[2,12,0];
const rows=counts.map((count,i)=>{
  return '<button class="date-link"><strong>'+(23-i)+'</strong><span class="date-main">星期三</span>'+
    (count?'<span class="unread-count">'+count+'</span>':'')+'<i aria-hidden="true">›</i></button>';
}).join('');
const html='<!doctype html><html lang="zh-CN"><meta name="viewport" content="width=device-width,initial-scale=1"><style>'+css+'</style><main id="app"><section id="home"><div class="scroll home-scroll">'+rows+'</div></section></main></html>';
const file=path.join(tmp,'fixture.html');fs.writeFileSync(file,html);
const edge='C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe';
const port=debugPort();let browser,ws;
const sleep=ms=>new Promise(r=>setTimeout(r,ms));
const waitFor=async fn=>{for(let i=0;i<80;i++){const v=await fn();if(v)return v;await sleep(100)}throw Error('Edge 未启动')};
(async()=>{
  browser=cp.spawn(edge,['--headless=new','--disable-gpu','--no-first-run','--no-default-browser-check','--disable-extensions','--remote-debugging-port='+port,'--user-data-dir='+path.join(tmp,'edge'),'about:blank'],{stdio:'ignore'});
  const target=await waitFor(async()=>{try{return (await(await fetch('http://127.0.0.1:'+port+'/json')).json()).find(t=>t.type==='page')}catch{return null}});
  ws=new WebSocket(target.webSocketDebuggerUrl);await new Promise((resolve,reject)=>{ws.onopen=resolve;ws.onerror=reject});
  let seq=0;const pending=new Map();ws.onmessage=e=>{const m=JSON.parse(e.data);if(!pending.has(m.id))return;const p=pending.get(m.id);pending.delete(m.id);m.error?p.reject(Error(m.error.message)):p.resolve(m.result)};
  const send=(method,params={})=>new Promise((resolve,reject)=>{const id=++seq;pending.set(id,{resolve,reject});ws.send(JSON.stringify({id,method,params}))});
  const evaluate=async expression=>{const r=await send('Runtime.evaluate',{expression,returnByValue:true});if(r.exceptionDetails)throw Error(r.exceptionDetails.text);return r.result.value};
  await send('Page.enable');await send('Runtime.enable');await send('Page.navigate',{url:pathToFileURL(file).href});
  await waitFor(()=>evaluate('document.querySelectorAll(".date-link").length===3'));
  for(const width of [320,360,390,430,768])for(const font of [12,16,20]){
    await send('Emulation.setDeviceMetricsOverride',{width,height:800,deviceScaleFactor:1,mobile:width<600});
    const result=await evaluate(`(()=>{
      document.querySelectorAll('.date-main').forEach(e=>e.style.fontSize='${font}px');
      const rows=[...document.querySelectorAll('.date-link')].map(row=>{
        const box=row.getBoundingClientRect(),arrow=row.querySelector('i'),badge=row.querySelector('.unread-count');
        const dot=badge?.getBoundingClientRect(),tip=arrow.getBoundingClientRect();
        return {badge:badge?.textContent||'',arrowInside:tip.right<=box.right+1,
          topRight:!dot||dot.top>=box.top&&dot.top<box.top+22&&dot.right<=box.right+1,
          separate:!dot||dot.bottom<tip.top+3,
          white:!badge||getComputedStyle(badge).color==='rgb(255, 255, 255)'};
      });return {overflow:document.documentElement.scrollWidth-innerWidth,rows};
    })()`);
    assert.ok(result.overflow<=0,`${width}px/${font}px 出现横向溢出: ${JSON.stringify(result)}`);
    result.rows.forEach((row,i)=>{
      assert.equal(row.badge,counts[i]?String(counts[i]):'',`${width}px/${font}px 未读数字不正确`);
      assert.ok(row.arrowInside&&row.topRight&&row.separate,`${width}px/${font}px 红点与箭头碰撞: ${JSON.stringify(row)}`);
      assert.ok(row.white,`${width}px/${font}px 红点文字颜色不一致`);
    });
  }
  console.log('OK: 320–768px、12–20px 字体下未读数字位于日期右上角，无横向溢出');
})().catch(e=>{console.error('FAIL',e);process.exitCode=1}).finally(async()=>{try{ws?.close()}catch{}killTree(browser);await waitForExit(browser);fs.rmSync(tmp,{recursive:true,force:true})});
