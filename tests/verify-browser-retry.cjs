// 真实浏览器(390x844)实测：返回阅读位置 + 照片/语音/批注的失败重试与草稿保留。
// 使用隔离临时目录与本地 SQLite，不触碰 .private/journal.sqlite 与线上数据。
const fs=require('node:fs'),os=require('node:os'),path=require('node:path'),cp=require('node:child_process'),assert=require('node:assert/strict');
const root=path.resolve(__dirname,'..');
const tmp=fs.mkdtempSync(path.join(os.tmpdir(),'he-ni-retry-'));
for(const f of ['server.cjs','seed.cjs','photo-samples.cjs'])fs.copyFileSync(path.join(root,f),path.join(tmp,f));
fs.mkdirSync(path.join(tmp,'site'),{recursive:true});
for(const f of fs.readdirSync(path.join(root,'site'))){
  const src=path.join(root,'site',f);
  if(fs.statSync(src).isFile())fs.copyFileSync(src,path.join(tmp,'site',f));
}
const port=4202,debugPort=require('./browser-helper.cjs').debugPort(),base='http://127.0.0.1:'+port;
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
  constructor(socket){this.ws=socket;this.id=0;this.pending=new Map();socket.onmessage=ev=>{const msg=JSON.parse(ev.data);if(msg.id&&this.pending.has(msg.id)){const {resolve,reject}=this.pending.get(msg.id);this.pending.delete(msg.id);msg.error?reject(Error(msg.error.message)):resolve(msg.result)}}}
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
  await cdp.eval(`
    document.querySelector('#account').value='练习';
    document.querySelector('#password').value=${JSON.stringify(accounts.A)};
    document.querySelector('#login form button.primary').click();
    for(let i=0;i<60&&!document.querySelector('#home');i++)await new Promise(r=>setTimeout(r,100));
    return !!document.querySelector('#home');
  `);

  // 1. 返回阅读位置：记录滚动位置，打开批注对话再收起，核对位置不变。
  const position=await cdp.eval(`
    document.querySelector('#home [data-action^="date:"]').click();
    for(let i=0;i<60&&!document.querySelector('#datePage');i++)await new Promise(r=>setTimeout(r,100));
    const longBtn=[...document.querySelectorAll('#datePage [data-action^="dayRead:"]')].find(b=>b.textContent.includes('下班时天还亮着'));
    (longBtn||document.querySelector('#datePage [data-action^="dayRead:"]')).click();
    for(let i=0;i<60&&!document.querySelector('#reader article');i++)await new Promise(r=>setTimeout(r,100));
    const scroller=document.querySelector('#reader .scroll');
    const target=Math.min(120,Math.max(0,scroller.scrollHeight-scroller.clientHeight));
    scroller.scrollTop=target;
    const node=document.querySelector('#text [data-offset]').firstChild;
    const range=document.createRange();range.setStart(node,0);range.setEnd(node,Math.min(4,node.textContent.length));
    const sel=getSelection();sel.removeAllRanges();sel.addRange(range);
    document.dispatchEvent(new Event('selectionchange'));
    document.querySelector('#quoteAction').click();
    for(let i=0;i<60&&!document.querySelector('#thread [data-action=backThread]');i++)await new Promise(r=>setTimeout(r,100));
    const inThread=!document.querySelector('#thread').hidden && document.querySelector('#reader').inert;
    document.querySelector('#thread [data-action=backThread]').click();
    for(let i=0;i<60&&document.querySelector('#thread')&&!document.querySelector('#thread').hidden;i++)await new Promise(r=>setTimeout(r,100));
    return {target,after:scroller.scrollTop,maxScroll:scroller.scrollHeight-scroller.clientHeight,inThread,readerVisible:!document.querySelector('#reader').hidden,readerInert:document.querySelector('#reader').inert};
  `);
  assert.equal(position.inThread,true,'对话打开时应遮罩阅读页');
  assert.equal(position.readerVisible,true,'收起对话应回到全文页');
  assert.equal(position.readerInert,false,'收起对话后阅读页应恢复可交互');
  assert.ok(position.target>0,'测试样本应产生可滚动的阅读位置: '+JSON.stringify(position));
  assert.ok(Math.abs(position.after-position.target)<=2,'返回原位应保留滚动位置: '+JSON.stringify(position));

  // 2. 批注失败重试：第一次 POST /notes 返回 500，界面报错且保留草稿，点重试后成功且不重复。
  const noteRetry=await cdp.eval(`
    const node=document.querySelector('#text [data-offset]').firstChild;
    const range=document.createRange();range.setStart(node,0);range.setEnd(node,Math.min(4,node.textContent.length));
    const sel=getSelection();sel.removeAllRanges();sel.addRange(range);
    document.dispatchEvent(new Event('selectionchange'));
    document.querySelector('#quoteAction').click();
    for(let i=0;i<60&&!document.querySelector('#thread');i++)await new Promise(r=>setTimeout(r,100));
    const original=window.fetch;let notesCalls=0;
    window.fetch=(...args)=>{
      const url=typeof args[0]==='string'?args[0]:args[0].url;
      if(url==='/notes'&&args[1]?.method==='POST'&&++notesCalls===1)
        return Promise.resolve(new Response(JSON.stringify({error:'模拟批注写入失败'}),{status:500,headers:{'Content-Type':'application/json'}}));
      return original(...args);
    };
    const input=document.querySelector('#reply');
    input.value='实测重试批注';input.dispatchEvent(new Event('input'));
    for(let i=0;i<40&&document.querySelector('#thread [data-action=send]').disabled;i++)await new Promise(r=>setTimeout(r,100));
    window.__clicks=[];document.querySelector('#app').addEventListener('click',e=>window.__clicks.push(e.target.closest('[data-action]')?.dataset.action),true);
    const sendBtn=document.querySelector('#thread [data-action=send]');
    const sendHtml=sendBtn.outerHTML;
    sendBtn.click();
    for(let i=0;i<60&&document.querySelector('#replyStatus').dataset.state!=='error';i++)await new Promise(r=>setTimeout(r,100));
    const failed=document.querySelector('#replyStatus').dataset.state==='error';
    const draftKept=input.value==='实测重试批注';
    const hasRetry=!!document.querySelector('#replyStatus button');
    if(!hasRetry)return {debug:'无重试按钮',failed,draftKept,notesCalls,clicks:window.__clicks,sendHtml,statusText:document.querySelector('#replyStatus').textContent,state:document.querySelector('#replyStatus').dataset.state,saving:document.querySelector('#thread').dataset.saving,notice:document.querySelector('#notice')?.textContent,threadHidden:document.querySelector('#thread').hidden,sendDisabled:document.querySelector('#thread [data-action=send]').disabled,replyValue:input.value,payload:window.diaryVoice.payload()};
    document.querySelector('#replyStatus button').click();
    for(let i=0;i<60&&![...document.querySelectorAll('#msgs .message-text')].some(el=>el.textContent==='实测重试批注');i++)await new Promise(r=>setTimeout(r,100));
    window.fetch=original;
    const saved=[...document.querySelectorAll('#msgs .message-text')].filter(el=>el.textContent==='实测重试批注').length;
    return {failed,draftKept,hasRetry,notesCalls,saved};
  `);
  assert.deepEqual({failed:noteRetry.failed,draftKept:noteRetry.draftKept,hasRetry:noteRetry.hasRetry,saved:noteRetry.saved},{failed:true,draftKept:true,hasRetry:true,saved:1},'批注失败重试结果异常: '+JSON.stringify(noteRetry));

  // 3. 照片 + 语音写作失败重试：第一次 POST /entries 返回 500，草稿/照片保留，重试后写入成功并展示。
  const jpegB64='/9j/4AAQSkZJRgABAQEASABIAAD/2wBDAP//////////////////////////////////////////////////////////////////////////////////////2wBDAf//////////////////////////////////////////////////////////////////////////////////////wAARCAABAAEDASIAAhEBAxEB/8QAFQABAQAAAAAAAAAAAAAAAAAAAAf/xAAUEAEAAAAAAAAAAAAAAAAAAAAA/8QAFQEBAQAAAAAAAAAAAAAAAAAAAAX/xAAUEQEAAAAAAAAAAAAAAAAAAAAA/9oADAMBAAIRAxEAPwCdABmX/9k=';
  const entryRetry=await cdp.eval(`
    document.querySelector('#thread [data-action=backThread]').click();
    for(let i=0;i<60&&document.querySelector('#thread')&&!document.querySelector('#thread').hidden;i++)await new Promise(r=>setTimeout(r,100));
    document.querySelector('#reader [data-action=readerBack]').click();
    for(let i=0;i<60&&!document.querySelector('#datePage');i++)await new Promise(r=>setTimeout(r,100));
    document.querySelector('#home').length;
    document.querySelector('#datePage [data-action="home"],#datePage nav [data-action=home]')?.click();
    for(let i=0;i<60&&!document.querySelector('#home');i++)await new Promise(r=>setTimeout(r,100));
    document.querySelector('#home nav [data-action=compose]').click();
    for(let i=0;i<60&&!document.querySelector('#compose #body');i++)await new Promise(r=>setTimeout(r,100));
    const body=document.querySelector('#body');body.value='实测照片语音重试';body.dispatchEvent(new Event('input'));
    const bin=atob(${JSON.stringify(jpegB64)}),bytes=new Uint8Array(bin.length);
    for(let i=0;i<bin.length;i++)bytes[i]=bin.charCodeAt(i);
    const dt=new DataTransfer();dt.items.add(new File([bytes],'test.jpg',{type:'image/jpeg'}));
    const picker=document.querySelector('#file');picker.files=dt.files;picker.dispatchEvent(new Event('change'));
    for(let i=0;i<60&&(!document.querySelector('#preview').src.startsWith('data:image/jpeg')||document.querySelector('#file').disabled);i++)await new Promise(r=>setTimeout(r,100));
    const photoReady=document.querySelector('#preview').src.startsWith('data:image/jpeg');
    window.diaryVoice.payload=()=>({audio:'data:audio/wav;base64,UklGRAAAAAAAAABQVXQIA',audio_seconds:1});
    window.diaryVoice.busy=()=>false;
    const original=window.fetch;let entriesCalls=0;
    window.fetch=(...args)=>{
      const url=typeof args[0]==='string'?args[0]:args[0].url;
      if(url==='/entries'&&args[1]?.method==='POST'&&++entriesCalls===1)
        return Promise.resolve(new Response(JSON.stringify({error:'模拟日记写入失败'}),{status:500,headers:{'Content-Type':'application/json'}}));
      if(url==='/entries'&&args[1]?.method==='POST')return original(...args).then(r=>{window.__lastStatus=r.status;return r});
      return original(...args);
    };
    document.querySelector('#compose [data-action=publish]').click();
    for(let i=0;i<60&&document.querySelector('#composeFeedback').dataset.state!=='error';i++)await new Promise(r=>setTimeout(r,100));
    const failed=document.querySelector('#composeFeedback').dataset.state==='error';
    const draftKept=body.value==='实测照片语音重试'&&document.querySelector('#preview').src.startsWith('data:image/jpeg');
    document.querySelector('#composeFeedback button').click();
    for(let i=0;i<80&&document.querySelector('#home').hidden;i++)await new Promise(r=>setTimeout(r,100));
    window.fetch=original;
    const feed=await(await fetch('/entries')).json();
    const d=new Date(feed.archive[0].stamp),s=new Date(d.getFullYear(),d.getMonth(),d.getDate());
    const q='?from='+encodeURIComponent(s.toISOString())+'&to='+encodeURIComponent(new Date(s.getTime()+86400000).toISOString());
    const day=await(await fetch('/date/'+feed.archive[0].id+q)).json();
    const matches=day.entries.filter(e=>e.preview==='实测照片语音重试');
    const detail=matches.length?await(await fetch('/entries/'+matches[0].id)).json():null;
    return {photoReady,failed,draftKept,entriesCalls,lastStatus:window.__lastStatus,count:matches.length,hasPhoto:!!detail?.entry?.photo,hasAudio:!!detail?.entry?.audio,audioSeconds:detail?.entry?.audio_seconds};
  `);
  assert.deepEqual({photoReady:entryRetry.photoReady,failed:entryRetry.failed,draftKept:entryRetry.draftKept,count:entryRetry.count,hasPhoto:entryRetry.hasPhoto,hasAudio:entryRetry.hasAudio},
    {photoReady:true,failed:true,draftKept:true,count:1,hasPhoto:true,hasAudio:true},'照片+语音失败重试结果异常: '+JSON.stringify(entryRetry));

  console.log('OK: 返回阅读原位('+position.target+'px) / 批注失败重试保留草稿且不重复 / 照片+语音写作失败重试保留草稿并成功入库');
})().catch(e=>{console.error(e);process.exitCode=1}).finally(async()=>{
  try{ws?.close()}catch{};try{require('./browser-helper.cjs').killTree(browser)}catch{};server.kill();
  await Promise.all([browser?waitForExit(browser):Promise.resolve(),waitForExit(server)]);
  for(let i=0;i<10;i++){try{fs.rmSync(tmp,{recursive:true,force:true});break}catch{await sleep(250)}}
  process.exit(process.exitCode||0);
});
