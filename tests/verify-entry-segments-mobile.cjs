// 390x844 真实浏览器实测「语音作为日记编辑内容片段」：
// 录音→出现在编辑页并试听→继续写文字→第二条语音→移除其一→失败重试→一次发布→按顺序阅读/日期/两账号播放。
// 使用隔离临时目录、临时 SQLite 与受控 MediaRecorder 替身；不触碰 .private/journal.sqlite 与线上数据。
const fs=require('node:fs'),os=require('node:os'),path=require('node:path'),cp=require('node:child_process'),assert=require('node:assert/strict');
const {debugPort,killTree,waitForExit}=require('./browser-helper.cjs');
const root=path.resolve(__dirname,'..');
const tmp=fs.mkdtempSync(path.join(os.tmpdir(),'he-ni-segments-'));
for(const f of ['server.cjs','seed.cjs','photo-samples.cjs'])fs.copyFileSync(path.join(root,f),path.join(tmp,f));
fs.mkdirSync(path.join(tmp,'site/vendor'),{recursive:true});
fs.mkdirSync(path.join(tmp,'scripts'),{recursive:true});
for(const f of fs.readdirSync(path.join(root,'site'))){
  const src=path.join(root,'site',f);
  if(fs.statSync(src).isFile())fs.copyFileSync(src,path.join(tmp,'site',f));
}
fs.copyFileSync(path.join(root,'site/vendor/pdf-lib.min.js'),path.join(tmp,'site/vendor/pdf-lib.min.js'));
fs.copyFileSync(path.join(root,'scripts/build.cjs'),path.join(tmp,'scripts/build.cjs'));
// 浏览器加载的是 bundle，必须先在隔离目录构建，保证测的是当前源码。
cp.execFileSync(process.execPath,[path.join(tmp,'scripts/build.cjs')]);
const port=4230,dbg=debugPort(),base='http://127.0.0.1:'+port;
const edge='C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe';
const server=cp.spawn(process.execPath,[path.join(tmp,'server.cjs')],{env:{...process.env,JOURNAL_PORT:String(port),JOURNAL_HOST:'127.0.0.1'},stdio:'ignore'});
let browser,ws;
const sleep=ms=>new Promise(r=>setTimeout(r,ms));
const waitFor=async(fn,label,tries=80)=>{for(let i=0;i<tries;i++){const v=await fn();if(v)return v;await sleep(150)}throw Error('超时等待: '+label)};
class CDP{
  constructor(socket){this.ws=socket;this.id=0;this.pending=new Map();socket.onmessage=ev=>{const msg=JSON.parse(ev.data);if(msg.id&&this.pending.has(msg.id)){const {resolve,reject}=this.pending.get(msg.id);this.pending.delete(msg.id);msg.error?reject(Error(msg.error.message)):resolve(msg.result)}}}
  send(method,params={}){const id=++this.id;return new Promise((resolve,reject)=>{this.pending.set(id,{resolve,reject});this.ws.send(JSON.stringify({id,method,params}))})}
  async eval(expr){const r=await this.send('Runtime.evaluate',{expression:'(async()=>{'+expr+'})()',awaitPromise:true,returnByValue:true});if(r.exceptionDetails)throw Error(r.exceptionDetails.text+' '+(r.exceptionDetails.exception?.description||''));return r.result.value}
}
const stub=`
(() => {
  window.__micCalls = 0;
  navigator.mediaDevices.getUserMedia = async () => {
    window.__micCalls++;
    return { getTracks: () => [{ stop(){} }] };
  };
  window.MediaRecorder = class {
    constructor(stream, opts){ this.mimeType = opts && opts.mimeType || 'audio/webm'; this.state = 'inactive'; }
    static isTypeSupported(t){ return t === 'audio/webm;codecs=opus' || t === 'audio/webm'; }
    start(t){ this.state = 'recording'; }
    stop(){
      this.state = 'inactive';
      this.ondataavailable && this.ondataavailable({ data: new Blob([new Uint8Array(1024)], { type: this.mimeType }) });
      this.onstop && this.onstop();
    }
  };
})();
`;
(async()=>{
  try{
    await waitFor(async()=>{try{return (await fetch(base+'/')).ok}catch{}},'本地服务启动');
    browser=cp.spawn(edge,['--headless=new','--disable-gpu','--no-first-run','--no-default-browser-check','--disable-extensions','--remote-debugging-port='+dbg,'--user-data-dir='+path.join(tmp,'edge'),'--window-size=390,844','about:blank'],{stdio:'ignore'});
    const target=await waitFor(async()=>{try{const list=await(await fetch('http://127.0.0.1:'+dbg+'/json')).json();return list.find(t=>t.type==='page')}catch{}},'浏览器调试端口');
    ws=new WebSocket(target.webSocketDebuggerUrl);
    await new Promise((resolve,reject)=>{ws.onopen=resolve;ws.onerror=reject});
    const cdp=new CDP(ws);
    await cdp.send('Page.enable');await cdp.send('Runtime.enable');
    await cdp.send('Emulation.setDeviceMetricsOverride',{width:390,height:844,deviceScaleFactor:2,mobile:true});
    await cdp.send('Page.addScriptToEvaluateOnNewDocument',{source:stub});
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
    // 1. 编辑页初始：文字块、录音入口、未录音不申请麦克风、发表禁用。
    const idle=await cdp.eval(`
      document.querySelector('#home nav [data-action=compose]').click();
      for(let i=0;i<60&&!document.querySelector('#composeBlocks .block-text');i++)await new Promise(r=>setTimeout(r,100));
      return {micCalls:window.__micCalls,blocks:[...document.querySelectorAll('#composeBlocks>*')].map(e=>e.className),
        addVoice:!document.querySelector('#addVoice').hidden,
        publishDisabled:document.querySelector('#compose [data-action=publish]').disabled,
        overflow:document.documentElement.scrollWidth-window.innerWidth,
        minTouch:Math.min(...[...document.querySelectorAll('#compose footer button')].map(b=>b.getBoundingClientRect().height))};
    `);
    assert.equal(idle.micCalls,0,'未点录音不得申请麦克风');
    assert.deepEqual(idle.blocks,['block-text'],'初始只有一个文字块');
    assert.equal(idle.addVoice,true);assert.equal(idle.publishDisabled,true);
    assert.equal(idle.overflow,0,'编辑页不得横向溢出');assert.ok(idle.minTouch>=32,'工具按钮触控范围');

    // 2. 写文字 → 录第一段 → 语音出现在编辑页并可试听；继续写文字。
    const first=await cdp.eval(`
      const text=document.querySelector('#composeBlocks .block-text');text.value='第一段文字';text.dispatchEvent(new Event('input'));
      document.querySelector('#addVoice').click();
      for(let i=0;i<60&&document.querySelector('.voice-recorder')?.dataset.state!=='recording';i++)await new Promise(r=>setTimeout(r,50));
      const diag={state:document.querySelector('.voice-recorder').dataset.state,
        hint:document.querySelector('.voice-hint')?.textContent,
        secure:window.isSecureContext,media:!!navigator.mediaDevices?.getUserMedia,recorder:!!window.MediaRecorder};
      const recording=window.__micCalls;
      document.querySelector('.voice-recorder .voice-record').click();
      for(let i=0;i<60&&!document.querySelector('#composeBlocks .block-voice');i++)await new Promise(r=>setTimeout(r,50));
      const blocks=[...document.querySelectorAll('#composeBlocks>*')].map(e=>e.className);
      const bubble=document.querySelector('#composeBlocks .block-voice .voice-bubble');
      return {recording,diag,blocks,player:!!bubble,playLabel:bubble?.querySelector('.voice-toggle')?.getAttribute('aria-label'),
        seconds:bubble?.querySelector('.voice-duration')?.textContent,
        publishDisabled:document.querySelector('#compose [data-action=publish]').disabled,
        overflow:document.documentElement.scrollWidth-window.innerWidth};
    `);
    assert.equal(first.recording,1,'点录音后应申请一次麦克风: '+JSON.stringify(first));
    assert.deepEqual(first.blocks,['block-text','block-voice','block-text'],'录音确认后自动补一个可继续写的文字块');
    assert.ok(first.player&&/播放/.test(first.playLabel||''),'编辑页应出现可试听的语音播放器');
    assert.equal(first.publishDisabled,false);assert.equal(first.overflow,0);

    // 3. 继续写文字 → 录第二段（不同时长，便于校验顺序）。
    const second=await cdp.eval(`
      const texts=[...document.querySelectorAll('#composeBlocks .block-text')];
      texts[1].value='第二段文字';texts[1].dispatchEvent(new Event('input'));
      document.querySelector('#addVoice').click();
      for(let i=0;i<60&&document.querySelector('.voice-recorder')?.dataset.state!=='recording';i++)await new Promise(r=>setTimeout(r,50));
      await new Promise(r=>setTimeout(r,1150));
      document.querySelector('.voice-recorder .voice-record').click();
      for(let i=0;i<60&&document.querySelectorAll('#composeBlocks .block-voice').length<2;i++)await new Promise(r=>setTimeout(r,50));
      return {micCalls:window.__micCalls,blocks:[...document.querySelectorAll('#composeBlocks>*')].map(e=>e.className),
        texts:[...document.querySelectorAll('#composeBlocks .block-text')].map(t=>t.value),
        seconds:[...document.querySelectorAll('#composeBlocks .block-voice .voice-duration')].map(t=>t.textContent),
        overflow:document.documentElement.scrollWidth-window.innerWidth};
    `);
    assert.equal(second.micCalls,2);
    assert.deepEqual(second.blocks,['block-text','block-voice','block-text','block-voice','block-text'],'图文语音顺序应与插入顺序一致');
    assert.deepEqual(second.texts,['第一段文字','第二段文字','']);
    assert.equal(second.overflow,0);

    // 4. 移除第一条语音，不影响其他片段。
    const removed=await cdp.eval(`
      document.querySelector('#composeBlocks .block-voice .block-actions button:last-child').click();
      for(let i=0;i<40&&document.querySelectorAll('#composeBlocks .block-voice').length!==1;i++)await new Promise(r=>setTimeout(r,50));
      return {blocks:[...document.querySelectorAll('#composeBlocks>*')].map(e=>e.className),
        texts:[...document.querySelectorAll('#composeBlocks .block-text')].map(t=>t.value),
        seconds:[...document.querySelectorAll('#composeBlocks .block-voice .voice-duration')].map(t=>t.textContent)};
    `);
    assert.deepEqual(removed.blocks,['block-text','block-text','block-voice','block-text'],'移除一条不影响其他块');
    assert.deepEqual(removed.texts,['第一段文字','第二段文字','']);

    // 5. 再录一条，凑够两条语音后模拟发布失败，检查片段与草稿保留。
    const failed=await cdp.eval(`
      document.querySelector('#addVoice').click();
      for(let i=0;i<60&&document.querySelector('.voice-recorder')?.dataset.state!=='recording';i++)await new Promise(r=>setTimeout(r,50));
      document.querySelector('.voice-recorder .voice-record').click();
      for(let i=0;i<60&&document.querySelectorAll('#composeBlocks .block-voice').length<2;i++)await new Promise(r=>setTimeout(r,50));
      const original=window.fetch;let posts=0;
      window.fetch=(...args)=>{const u=typeof args[0]==='string'?args[0]:args[0].url;
        if(u==='/entries'&&args[1]?.method==='POST'&&posts++===0)return Promise.resolve(new Response(JSON.stringify({error:'模拟断网'}),{status:500,headers:{'Content-Type':'application/json'}}));
        return original(...args)};
      window.__restoreFetch=()=>{window.fetch=(...args)=>{const u=typeof args[0]==='string'?args[0]:args[0].url;
        if(u==='/entries'&&args[1]?.method==='POST')posts++;return original(...args)}};window.__posts=()=>posts;
      document.querySelector('#compose [data-action=publish]').click();
      for(let i=0;i<60&&document.querySelector('#composeFeedback').dataset.state!=='error';i++)await new Promise(r=>setTimeout(r,100));
      return {state:document.querySelector('#composeFeedback').dataset.state,
        retry:document.querySelector('#composeFeedback button')?.dataset.action,
        voices:document.querySelectorAll('#composeBlocks .block-voice').length,
        texts:[...document.querySelectorAll('#composeBlocks .block-text')].map(t=>t.value),
        posts:posts,draft:(await window.diaryDrafts.read('journal-draft-A'))?.blocks?.length||0};
    `);
    assert.equal(failed.state,'error');assert.equal(failed.retry,'publish');
    assert.equal(failed.voices,2,'发布失败应保留全部语音片段');
    assert.deepEqual(failed.texts,['第一段文字','第二段文字','','']);
    assert.ok(failed.draft>=1,'失败后本机草稿仍在');

    // 6. 重试成功：只生成一篇日记，片段顺序与编辑页一致。
    const published=await cdp.eval(`
      window.__restoreFetch();
      document.querySelector('#composeFeedback button').click();
      for(let i=0;i<80&&document.querySelector('#home').hidden;i++)await new Promise(r=>setTimeout(r,100));
      const feed=await(await fetch('/entries')).json();const id=feed.archive[0].id;
      const detail=await(await fetch('/entries/'+id)).json();
      const day=await(await fetch('/date/'+id)).json();
      const backup=await(await fetch('/export')).json();
      return {id,posts:window.__posts(),body:detail.entry.body,
        segments:detail.entry.segments.map(s=>({kind:s.kind,position:s.position,index:s.index,seconds:s.audio_seconds})),
        voiceSegments:day.entries.find(e=>e.id===id).voice_segments,
        backupSegments:backup.entries.find(e=>e.id===id).segments.map(s=>({kind:s.kind,position:s.position,seconds:s.audio_seconds})),
        backupAudio:backup.entries.find(e=>e.id===id).segments.filter(s=>s.kind==='voice').every(s=>!!s.audio),
        count:feed.archive.length};
    `);
    assert.equal(published.posts,2,'应只重试一次');
    assert.equal(published.body,'第一段文字\n第二段文字');
    assert.equal(published.segments.filter(s=>s.kind==='voice').length,2,'一篇日记应含两段语音');
    assert.deepEqual(published.segments.map(s=>s.kind),['voice','voice'],'片段数组顺序即创作顺序');
    assert.deepEqual(published.segments.filter(s=>s.kind==='voice').map(s=>s.index),[0,1]);
    assert.deepEqual(published.voiceSegments.map(s=>s.index),[0,1],'日期页语音顺序一致');
    assert.deepEqual(published.backupSegments,published.segments.map(s=>({kind:s.kind,position:s.position,seconds:s.seconds})),'完整备份顺序一致');
    assert.equal(published.backupAudio,true,'完整备份应包含两段音频');

    // 7. 日期页与全文阅读：按顺序出现多个播放器，且批注偏移仍在。
    const reading=await cdp.eval(`
      document.querySelector('#home [data-action^="date:"]').click();
      for(let i=0;i<60&&(document.querySelector('#datePage')?.hidden??true);i++)await new Promise(r=>setTimeout(r,100));
      const slots=[...document.querySelectorAll('#datePage .entry-audio')].filter(b=>b.closest('[data-entry]')||true);
      const dayBubbles=document.querySelectorAll('#datePage .entry-audio .voice-bubble').length;
      document.querySelector('#datePage [data-action="dayRead:${published.id}"]').click();
      for(let i=0;i<60&&!document.querySelector('#reader #text .segment-audio');i++)await new Promise(r=>setTimeout(r,50));
      const kids=[...document.querySelectorAll('#reader #text>*')].map(e=>({tag:e.tagName,cls:e.className,pos:e.dataset.position??e.firstElementChild?.dataset?.offset}));
      return {dayBubbles,kids,offsets:document.querySelectorAll('#reader #text [data-offset]').length,
        players:document.querySelectorAll('#reader #text .segment-audio .voice-bubble').length,
        overflow:document.documentElement.scrollWidth-window.innerWidth};
    `);
    assert.ok(reading.dayBubbles>=2,'日期页应能按顺序播放多条语音');
    assert.equal(reading.players,2,'全文应呈现两段语音: '+JSON.stringify(reading));
    assert.ok(reading.offsets>0,'正文选区偏移仍在，回应定位不受影响');
    assert.equal(reading.overflow,0,'阅读页不得横向溢出');

    // 8. 换账号打开同一篇，能读到并按需取得两段播放链接。
    const other=await cdp.eval(`
      await act('logout');
      for(let i=0;i<60&&!document.querySelector('#login form');i++)await new Promise(r=>setTimeout(r,100));
      document.querySelector('#account').value='茜茜';
      document.querySelector('#password').value=${JSON.stringify(accounts.B)};
      document.querySelector('#login form button.primary').click();
      for(let i=0;i<60&&!document.querySelector('#home');i++)await new Promise(r=>setTimeout(r,100));
      const detail=await(await fetch('/entries/${published.id}')).json();
      const va=await(await fetch('/entry-voice/${published.id}/0')).json();
      const vb=await(await fetch('/entry-voice/${published.id}/1')).json();
      return {author:detail.entry.author,voices:detail.entry.segments.filter(s=>s.kind==='voice').length,
        audioA:va.audio_seconds,audioB:vb.audio_seconds,signed:!!va.audio&&!!vb.audio};
    `);
    assert.equal(other.voices,2,'另一账号应能读到两段语音');
    assert.ok(other.audioA>=1&&other.audioB>=1,'两账号都能取到播放链接');
    assert.equal(other.signed,true);
    console.log('OK: 390px 手机实测 录制→继续写→第二条语音→移除/失败重试→一次发布→日期/全文/双账号按顺序播放');
  }catch(error){console.error('FAIL',error);process.exitCode=1}
  finally{
    try{ws?.close()}catch{}
    if(browser)killTree(browser);await waitForExit(browser);
    server.kill();await waitForExit(server);
    try{fs.rmSync(tmp,{recursive:true,force:true})}catch{}
  }
})();
