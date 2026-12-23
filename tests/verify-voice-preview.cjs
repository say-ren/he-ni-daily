// 真实浏览器(390x844)实测语音「录音 → 本机草稿 → 试听 → 显式发送」两段式。
// 用受控的 MediaRecorder 替身避免依赖实体麦克风；使用隔离临时目录与本地 SQLite。
const fs=require('node:fs'),os=require('node:os'),path=require('node:path'),cp=require('node:child_process'),assert=require('node:assert/strict');
const root=path.resolve(__dirname,'..');
const tmp=fs.mkdtempSync(path.join(os.tmpdir(),'he-ni-voice-'));
for(const f of ['server.cjs','seed.cjs','photo-samples.cjs'])fs.copyFileSync(path.join(root,f),path.join(tmp,f));
fs.mkdirSync(path.join(tmp,'site'),{recursive:true});
for(const f of fs.readdirSync(path.join(root,'site'))){
  const src=path.join(root,'site',f);
  if(fs.statSync(src).isFile())fs.copyFileSync(src,path.join(tmp,'site',f));
}
const port=4206,debugPort=require('./browser-helper.cjs').debugPort(),base='http://127.0.0.1:'+port;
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
    start(){ this.state = 'recording'; }
    stop(){
      this.state = 'inactive';
      this.ondataavailable && this.ondataavailable({ data: new Blob([new Uint8Array(1024)], { type: this.mimeType }) });
      this.onstop && this.onstop();
    }
  };
})();
`;
(async()=>{
  await waitFor(async()=>{try{return (await fetch(base+'/')).ok}catch{}},'本地服务启动');
  browser=cp.spawn(edge,['--headless=new','--disable-gpu','--no-first-run','--no-default-browser-check','--disable-extensions','--remote-debugging-port='+debugPort,'--user-data-dir='+path.join(tmp,'edge'),'--window-size=390,844','about:blank'],{stdio:'ignore'});
  const target=await waitFor(async()=>{try{const list=await(await fetch('http://127.0.0.1:'+debugPort+'/json')).json();return list.find(t=>t.type==='page')}catch{}},'浏览器调试端口');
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

  // 1. 打开写日记页：未点录音前不申请权限，发送按钮禁用。
  const idle=await cdp.eval(`
    document.querySelector('#home nav [data-action=compose]').click();
    for(let i=0;i<60&&!document.querySelector('#compose #entryVoiceComposer .voice-record');i++)await new Promise(r=>setTimeout(r,100));
    const box=document.querySelector('#entryVoiceComposer');
    return {micCalls:window.__micCalls,state:box.dataset.state,hint:box.querySelector('.voice-hint').textContent,
      title:box.querySelector('.voice-record span').textContent,publishDisabled:document.querySelector('#compose [data-action=publish]').disabled,
      preview:!!box.querySelector('.voice-preview'),overflow:document.documentElement.scrollWidth-window.innerWidth};
  `);
  assert.deepEqual(idle,{micCalls:0,state:'idle',hint:'最长 2 分钟 · 录完可试听',title:'录一段语音',publishDisabled:true,preview:false,overflow:0},'初始语音状态异常: '+JSON.stringify(idle));

  // 2. 点录音 → 录音中；再点结束 → 本机草稿 + 试听播放器 + 重录/移除，未上传。
  const preview=await cdp.eval(`
    let uploads=0;const orig=window.fetch;
    window.fetch=(...args)=>{const url=typeof args[0]==='string'?args[0]:args[0].url;if(args[1]?.method==='POST'&&(url==='/entries'||url==='/notes'))uploads++;return orig(...args)};
    const box=document.querySelector('#entryVoiceComposer');
    box.querySelector('.voice-record').click();
    for(let i=0;i<40&&box.dataset.state!=='recording';i++)await new Promise(r=>setTimeout(r,50));
    const recording={micCalls:window.__micCalls,state:box.dataset.state,hint:box.querySelector('.voice-hint').textContent,
      title:box.querySelector('.voice-record span').textContent,publishDisabled:document.querySelector('#compose [data-action=publish]').disabled};
    box.querySelector('.voice-record').click();
    for(let i=0;i<60&&box.dataset.state!=='preview';i++)await new Promise(r=>setTimeout(r,50));
    const draft=await window.diaryDrafts.read('voice-entry-A');
    return {recording,previewState:box.dataset.state,hint:box.querySelector('.voice-hint').textContent,
      title:box.querySelector('.voice-record span').textContent,player:!!box.querySelector('.voice-preview .voice-bubble'),
      duration:box.querySelector('.voice-preview .voice-duration')?.textContent,
      remove:!!box.querySelector('.voice-preview button[aria-label="移除语音"]'),
      draftSaved:!!draft?.voice?.audio,uploads,publishDisabled:document.querySelector('#compose [data-action=publish]').disabled,
      overflow:document.documentElement.scrollWidth-window.innerWidth};
  `);
  assert.deepEqual(preview.recording,{micCalls:1,state:'recording',hint:'正在录音',title:'结束录音',publishDisabled:true},'录音中状态异常: '+JSON.stringify(preview.recording));
  assert.deepEqual({previewState:preview.previewState,hint:preview.hint,title:preview.title,player:preview.player,duration:preview.duration,remove:preview.remove,draftSaved:preview.draftSaved,uploads:preview.uploads,publishDisabled:preview.publishDisabled,overflow:preview.overflow},
    {previewState:'preview',hint:'录好了，试听后再发送',title:'重新录音',player:true,duration:'0:01',remove:true,draftSaved:true,uploads:0,publishDisabled:false,overflow:0},'试听态异常: '+JSON.stringify(preview));

  // 3. 手机窄屏 + 键盘弹起：操作入口可用、无横向溢出。
  await cdp.send('Emulation.setDeviceMetricsOverride',{width:390,height:520,deviceScaleFactor:2,mobile:true});
  const keyboard=await cdp.eval(`
    document.querySelector('#app').classList.add('keyboard-open');
    const box=document.querySelector('#entryVoiceComposer');
    const rec=box.querySelector('.voice-record').getBoundingClientRect();
    const rm=box.querySelector('.voice-preview button[aria-label="移除语音"]').getBoundingClientRect();
    return {overflow:document.documentElement.scrollWidth-window.innerWidth,recordWidth:rec.width,removeWidth:rm.width,
      navHidden:getComputedStyle(document.querySelector('.bottom-nav')).display==='none',
      scrollable:document.querySelector('#compose .scroll').scrollHeight>document.querySelector('#compose .scroll').clientHeight};
  `);
  assert.equal(keyboard.overflow,0,'键盘弹起时不得横向溢出: '+JSON.stringify(keyboard));
  assert.ok(keyboard.recordWidth>=44&&keyboard.removeWidth>=36,'触控入口尺寸应足够: '+JSON.stringify(keyboard));
  assert.equal(keyboard.navHidden,true,'键盘弹起时底部导航应隐藏');
  await cdp.send('Emulation.setDeviceMetricsOverride',{width:390,height:844,deviceScaleFactor:2,mobile:true});
  await cdp.eval(`document.querySelector('#app').classList.remove('keyboard-open')`);

  // 4. 移除语音 → 草稿清除，回到 idle；重新录音 → 再次进入试听态。
  const removeAndRerecord=await cdp.eval(`
    const box=document.querySelector('#entryVoiceComposer');
    box.querySelector('.voice-preview button[aria-label="移除语音"]').click();
    for(let i=0;i<40&&box.dataset.state!=='idle';i++)await new Promise(r=>setTimeout(r,50));
    const afterRemove={state:box.dataset.state,draft:!!(await window.diaryDrafts.read('voice-entry-A'))?.voice,preview:!!box.querySelector('.voice-preview')};
    box.querySelector('.voice-record').click();
    for(let i=0;i<40&&box.dataset.state!=='recording';i++)await new Promise(r=>setTimeout(r,50));
    box.querySelector('.voice-record').click();
    for(let i=0;i<60&&box.dataset.state!=='preview';i++)await new Promise(r=>setTimeout(r,50));
    return {afterRemove,micCalls:window.__micCalls,state:box.dataset.state,draft:!!(await window.diaryDrafts.read('voice-entry-A'))?.voice};
  `);
  assert.deepEqual(removeAndRerecord.afterRemove,{state:'idle',draft:false,preview:false},'移除语音应清掉草稿');
  assert.deepEqual({micCalls:removeAndRerecord.micCalls,state:removeAndRerecord.state,draft:removeAndRerecord.draft},{micCalls:2,state:'preview',draft:true},'重新录音状态异常');

  // 5. 发表失败 → 正文与语音草稿都保留；重试成功 → 仅一条记录且语音草稿清除。
  const retry=await cdp.eval(`
    const body=document.querySelector('#body');body.value='语音试听后发送实测';body.dispatchEvent(new Event('input'));
    const original=window.fetch;let posts=0;
    window.fetch=(...args)=>{
      const url=typeof args[0]==='string'?args[0]:args[0].url;
      if(url==='/entries'&&args[1]?.method==='POST'&&++posts===1)
        return Promise.resolve(new Response(JSON.stringify({error:'模拟写入失败'}),{status:500,headers:{'Content-Type':'application/json'}}));
      return original(...args);
    };
    document.querySelector('#compose [data-action=publish]').click();
    for(let i=0;i<60&&document.querySelector('#composeFeedback').dataset.state!=='error';i++)await new Promise(r=>setTimeout(r,100));
    const failed={state:document.querySelector('#composeFeedback').dataset.state,body:body.value,
      voiceDraft:!!(await window.diaryDrafts.read('voice-entry-A'))?.voice,
      preview:!!document.querySelector('#entryVoiceComposer .voice-preview'),retryButton:!!document.querySelector('#composeFeedback button')};
    document.querySelector('#composeFeedback button').click();
    for(let i=0;i<80&&document.querySelector('#home').hidden;i++)await new Promise(r=>setTimeout(r,100));
    window.fetch=original;
    const feed=await(await fetch('/entries')).json();
    const d=new Date(feed.archive[0].stamp),s=new Date(d.getFullYear(),d.getMonth(),d.getDate());
    const q='?from='+encodeURIComponent(s.toISOString())+'&to='+encodeURIComponent(new Date(s.getTime()+86400000).toISOString());
    const day=await(await fetch('/date/'+feed.archive[0].id+q)).json();
    const matches=day.entries.filter(e=>e.preview==='语音试听后发送实测');
    const detail=matches.length?await(await fetch('/entries/'+matches[0].id)).json():null;
    return {failed,posts,count:matches.length,hasAudio:!!detail?.entry?.audio,voiceDraftCleared:!(await window.diaryDrafts.read('voice-entry-A'))?.voice};
  `);
  assert.deepEqual(retry.failed,{state:'error',body:'语音试听后发送实测',voiceDraft:true,preview:true,retryButton:true},'失败时草稿未保留: '+JSON.stringify(retry.failed));
  assert.deepEqual({count:retry.count,hasAudio:retry.hasAudio,voiceDraftCleared:retry.voiceDraftCleared},{count:1,hasAudio:true,voiceDraftCleared:true},'重试结果异常: '+JSON.stringify(retry));

  // 6. 回应语音同样显示试听态、时长、重录与移除；麦克风只在点录音后申请。
  const replyVoice=await cdp.eval(`
    const before=window.__micCalls;
    document.querySelector('#home [data-action^="date:"]').click();
    for(let i=0;i<60&&!document.querySelector('#datePage');i++)await new Promise(r=>setTimeout(r,100));
    document.querySelector('#datePage [data-action^="quickReply:"]').click();
    for(let i=0;i<60&&!document.querySelector('#thread #voiceComposer .voice-record');i++)await new Promise(r=>setTimeout(r,100));
    const box=document.querySelector('#thread #voiceComposer');
    const idle={micCalls:window.__micCalls-before,state:box.dataset.state,title:box.querySelector('.voice-record span').textContent};
    box.querySelector('.voice-record').click();
    for(let i=0;i<40&&box.dataset.state!=='recording';i++)await new Promise(r=>setTimeout(r,50));
    box.querySelector('.voice-record').click();
    for(let i=0;i<60&&box.dataset.state!=='preview';i++)await new Promise(r=>setTimeout(r,50));
    return {idle,state:box.dataset.state,hint:box.querySelector('.voice-hint').textContent,player:!!box.querySelector('.voice-preview .voice-bubble'),
      duration:box.querySelector('.voice-preview .voice-duration')?.textContent,
      remove:!!box.querySelector('.voice-preview button[aria-label="移除语音"]'),micCalls:window.__micCalls-before,
      overflow:document.documentElement.scrollWidth-window.innerWidth};
  `);
  assert.deepEqual(replyVoice.idle,{micCalls:0,state:'idle',title:'录一段语音'},'回应页权限或初始状态异常');
  assert.deepEqual({state:replyVoice.state,hint:replyVoice.hint,player:replyVoice.player,duration:replyVoice.duration,remove:replyVoice.remove,micCalls:replyVoice.micCalls,overflow:replyVoice.overflow},
    {state:'preview',hint:'录好了，试听后再发送',player:true,duration:'0:01',remove:true,micCalls:1,overflow:0},'回应试听态异常: '+JSON.stringify(replyVoice));

  console.log('OK: 语音两段式(权限按需/本机草稿/试听/重录/移除/窄屏键盘/失败保留/重试不重复) 日记与回应均通过');
})().catch(e=>{console.error(e);process.exitCode=1}).finally(async()=>{
  try{ws?.close()}catch{};try{require('./browser-helper.cjs').killTree(browser)}catch{};server.kill();
  await Promise.all([browser?waitForExit(browser):Promise.resolve(),waitForExit(server)]);
  for(let i=0;i<10;i++){try{fs.rmSync(tmp,{recursive:true,force:true});break}catch{await sleep(250)}}
  process.exit(process.exitCode||0);
});
