// 日期归档窄屏回归：检查完整文案、换行、箭头位置和统一文字颜色。
const fs=require('node:fs'),os=require('node:os'),path=require('node:path'),cp=require('node:child_process'),assert=require('node:assert/strict');
const {pathToFileURL}=require('node:url');
const {debugPort,killTree,waitForExit}=require('./browser-helper.cjs');
const root=path.resolve(__dirname,'..');
const tmp=fs.mkdtempSync(path.join(os.tmpdir(),'he-ni-date-row-'));
const css=fs.readFileSync(path.join(root,'site','experience.css'),'utf8');
const labels=['练习写下 3 篇 · 留言 12 条','练习留言 4 条','练习什么都没留下'];
const rows=labels.map((text,i)=>{
  const parts=text.includes(' · ')?text.split(' · ').map((p,j)=>'<span class="activity-part">'+(j?'· ':'')+p+'</span>').join(''):'<span class="activity-part">'+text+'</span>';
  return '<button class="date-link"><strong>'+(23-i)+'</strong><span class="date-main">星期三</span><span class="date-summary"><small class="date-activity">'+parts+'</small></span><i aria-hidden="true">›</i></button>';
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
      document.querySelectorAll('.date-main,.date-activity').forEach(e=>e.style.fontSize='${font}px');
      const rows=[...document.querySelectorAll('.date-link')].map(row=>{
        const box=row.getBoundingClientRect(),summary=row.querySelector('.date-summary'),arrow=row.querySelector('i');
        const text=summary.querySelector('.date-activity'),parts=[...summary.querySelectorAll('.activity-part')];
        return {text:text.textContent,available:summary.clientWidth,clipped:text.scrollWidth>text.clientWidth+1,
          arrowInside:arrow.getBoundingClientRect().right<=box.right+1,
          sameColor:parts.every(p=>getComputedStyle(p).color===getComputedStyle(row.querySelector('.date-main')).color)};
      });return {overflow:document.documentElement.scrollWidth-innerWidth,rows};
    })()`);
    assert.ok(result.overflow<=0,`${width}px/${font}px 出现横向溢出: ${JSON.stringify(result)}`);
    result.rows.forEach((row,i)=>{
      assert.equal(row.text.replace(/\s*·\s*/,'·'),labels[i].replace(/\s*·\s*/,'·'),`${width}px/${font}px 文案不完整`);
      assert.ok(row.available>0&&!row.clipped&&row.arrowInside,`${width}px/${font}px 日期行被挤压: ${JSON.stringify(row)}`);
      assert.ok(row.sameColor,`${width}px/${font}px 字体颜色不一致`);
    });
  }
  console.log('OK: 320–768px、12–20px 字体下日期信息完整、无横向溢出、颜色一致');
})().catch(e=>{console.error('FAIL',e);process.exitCode=1}).finally(async()=>{try{ws?.close()}catch{}killTree(browser);await waitForExit(browser);fs.rmSync(tmp,{recursive:true,force:true})});
