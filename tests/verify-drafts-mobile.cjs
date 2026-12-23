// 390×844 真实浏览器验证云端草稿流程：保存→列表→试听→继续编辑→发布→草稿移除，
// 以及草稿页发布失败保留、重试不重复、回应草稿与窄屏返回。
// 使用隔离临时目录、临时 SQLite 与 MediaRecorder 替身，不触碰真实日记数据。
const fs=require('node:fs'),os=require('node:os'),path=require('node:path'),cp=require('node:child_process'),assert=require('node:assert/strict');
const {debugPort,killTree,waitForExit}=require('./browser-helper.cjs');
const root=path.resolve(__dirname,'..');
const tmp=fs.mkdtempSync(path.join(os.tmpdir(),'he-ni-drafts-mobile-'));
for(const f of ['server.cjs','seed.cjs','photo-samples.cjs'])fs.copyFileSync(path.join(root,f),path.join(tmp,f));
fs.mkdirSync(path.join(tmp,'site/vendor'),{recursive:true});
fs.copyFileSync(path.join(root,'site/vendor/pdf-lib.min.js'),path.join(tmp,'site/vendor/pdf-lib.min.js'));
for(const f of fs.readdirSync(path.join(root,'site'))){const src=path.join(root,'site',f);if(fs.statSync(src).isFile())fs.copyFileSync(src,path.join(tmp,'site',f))}
// 临时目录里重新构建 bundle，避免用到工作区里过期的 app.bundle.js。
fs.mkdirSync(path.join(tmp,'scripts'),{recursive:true});
fs.copyFileSync(path.join(root,'scripts/build.cjs'),path.join(tmp,'scripts/build.cjs'));
cp.execFileSync(process.execPath,[path.join(tmp,'scripts/build.cjs')],{stdio:'ignore'});
const port=4292,debug=debugPort(),base='http://127.0.0.1:'+port;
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
  navigator.mediaDevices.getUserMedia = async () => { window.__micCalls++; return { getTracks: () => [{ stop(){} }] }; };
  window.MediaRecorder = class {
    constructor(stream, opts){ this.mimeType = opts && opts.mimeType || 'audio/webm'; this.state='inactive'; }
    static isTypeSupported(t){ return t === 'audio/webm;codecs=opus' || t === 'audio/webm'; }
    start(){ this.state='recording'; }
    stop(){ this.state='inactive'; this.ondataavailable && this.ondataavailable({data:new Blob([new Uint8Array(1024)],{type:this.mimeType})}); this.onstop && this.onstop(); }
  };
})();`;
(async()=>{
  await waitFor(async()=>{try{return (await fetch(base+'/')).ok}catch{}},'本地服务启动');
  const accounts=JSON.parse(fs.readFileSync(path.join(tmp,'.private','accounts.json'),'utf8'));
  browser=cp.spawn(edge,['--headless=new','--disable-gpu','--no-first-run','--no-default-browser-check','--disable-extensions',
    '--remote-debugging-port='+debug,'--user-data-dir='+path.join(tmp,'edge'),'--window-size=390,844','about:blank'],{stdio:'ignore'});
  const target=await waitFor(async()=>{try{return (await(await fetch('http://127.0.0.1:'+debug+'/json')).json()).find(t=>t.type==='page')}catch{}},'浏览器调试端口');
  ws=new WebSocket(target.webSocketDebuggerUrl);await new Promise((resolve,reject)=>{ws.onopen=resolve;ws.onerror=reject});
  const cdp=new CDP(ws);
  await cdp.send('Page.enable');await cdp.send('Runtime.enable');
  await cdp.send('Emulation.setDeviceMetricsOverride',{width:390,height:844,deviceScaleFactor:2,mobile:true});
  await cdp.send('Page.addScriptToEvaluateOnNewDocument',{source:stub});
  await cdp.send('Page.navigate',{url:base+'/'});
  await waitFor(()=>cdp.eval('return !!document.querySelector("#login form")'),'登录页出现');
  await cdp.eval(`
    document.querySelector('#account').value='练习';
    document.querySelector('#password').value=${JSON.stringify(accounts.A)};
    document.querySelector('#login form button.primary').click();
    for(let i=0;i<60&&!document.querySelector('#home');i++)await new Promise(r=>setTimeout(r,100));
    return !!document.querySelector('#home');
  `);

  // 1. 首页草稿入口与写作页「保存草稿」。
  const entry=await cdp.eval(`
    const link=!!document.querySelector('#home .draft-link');
    document.querySelector('#home nav [data-action=compose]').click();
    for(let i=0;i<60&&!document.querySelector('#compose');i++)await new Promise(r=>setTimeout(r,100));
    return {link,save:!!document.querySelector('#compose [data-action=saveEntryDraft]'),
      publish:!!document.querySelector('#compose [data-action=publish]'),overflow:document.documentElement.scrollWidth-window.innerWidth};
  `);
  assert.deepEqual(entry,{link:true,save:true,publish:true,overflow:0},'首页入口与写作页按钮异常: '+JSON.stringify(entry));

  // 2. 录音 + 写正文 → 保存云端草稿；未发布内容不进 entries，本地语音草稿清掉。
  const saved=await cdp.eval(`
    const before=(await(await fetch('/entries')).json()).archive.length;
    const box=document.querySelector('#entryVoiceComposer');
    box.querySelector('.voice-record').click();
    for(let i=0;i<40&&box.dataset.state!=='recording';i++)await new Promise(r=>setTimeout(r,50));
    box.querySelector('.voice-record').click();
    for(let i=0;i<60&&box.dataset.state!=='preview';i++)await new Promise(r=>setTimeout(r,50));
    const body=document.querySelector('#body');body.value='云端草稿手机实测';body.dispatchEvent(new Event('input'));
    document.querySelector('#compose [data-action=saveEntryDraft]').click();
    for(let i=0;i<80&&document.querySelector('#composeFeedback').dataset.state!=='success';i++)await new Promise(r=>setTimeout(r,100));
    const drafts=(await(await fetch('/drafts')).json()).drafts;
    return {feedback:document.querySelector('#composeFeedback').textContent,drafts:drafts.length,
      kind:drafts[0]?.kind,body:drafts[0]?.body,hasAudio:!!drafts[0]?.audio,seconds:drafts[0]?.audio_seconds,
      entries:(await(await fetch('/entries')).json()).archive.length,before,
      localVoice:!!(await window.diaryDrafts.read('voice-entry-A'))?.voice,
      overflow:document.documentElement.scrollWidth-window.innerWidth};
  `);
  assert.equal(saved.feedback,'云端草稿已保存，可在首页「草稿」继续');
  assert.equal(saved.drafts,1);assert.equal(saved.kind,'entry');assert.equal(saved.body,'云端草稿手机实测');
  assert.equal(saved.hasAudio,true);assert.equal(saved.entries,saved.before,'保存草稿不得写入 entries');
  assert.equal(saved.localVoice,false,'保存云端草稿后应清掉本机语音草稿');assert.equal(saved.overflow,0);

  // 3. 草稿页：卡片、试听播放器、按钮尺寸、无横向溢出、返回首页。
  const list=await cdp.eval(`
    document.querySelector('#compose [data-action=home]').click();
    for(let i=0;i<60&&document.querySelector('#home').hidden;i++)await new Promise(r=>setTimeout(r,100));
    document.querySelector('#home .draft-link').click();
    for(let i=0;i<60&&!document.querySelector('#drafts .draft-card');i++)await new Promise(r=>setTimeout(r,100));
    const card=document.querySelector('#drafts .draft-card'),player=card.querySelector('.voice-bubble');
    const actions=[...card.querySelectorAll('.draft-actions button')].map(b=>({label:b.textContent,min:b.getBoundingClientRect().height}));
    return {cards:document.querySelectorAll('#drafts .draft-card').length,excerpt:card.querySelector('.draft-excerpt').textContent,
      player:!!player,aria:player?.querySelector('.voice-toggle').getAttribute('aria-label'),actions,
      overflow:document.documentElement.scrollWidth-window.innerWidth,back:!!document.querySelector('#drafts [data-action=home]')};
  `);
  assert.equal(list.cards,1);assert.equal(list.excerpt,'云端草稿手机实测');
  assert.equal(list.player,true,'草稿页应能试听');assert.match(list.aria||'',/播放/);
  assert.deepEqual(list.actions.map(a=>a.label),['继续编辑','重录','发布','删除']);
  assert.ok(list.actions.every(a=>a.min>=39.9),'触控入口至少 40px: '+JSON.stringify(list.actions));
  assert.equal(list.overflow,0);assert.equal(list.back,true);

  // 4. 继续编辑 → 恢复正文与语音试听，发表成功后草稿消失且只新增一条日记。
  const publish=await cdp.eval(`
    const before=(await(await fetch('/entries')).json()).archive.length;
    document.querySelector('#drafts [data-action^="resumeDraft:"]').click();
    for(let i=0;i<80&&(document.querySelector('#compose').hidden||!activeCompose);i++)await new Promise(r=>setTimeout(r,100));
    for(let i=0;i<40&&document.querySelector('#entryVoiceComposer').dataset.state!=='preview';i++)await new Promise(r=>setTimeout(r,50));
    const restored={body:document.querySelector('#body').value,voice:document.querySelector('#entryVoiceComposer').dataset.state};
    document.querySelector('#compose [data-action=publish]').click();
    for(let i=0;i<80&&document.querySelector('#home').hidden;i++)await new Promise(r=>setTimeout(r,100));
    return {restored,drafts:(await(await fetch('/drafts')).json()).drafts.length,
      entries:(await(await fetch('/entries')).json()).archive.length,before,
      overflow:document.documentElement.scrollWidth-window.innerWidth};
  `);
  assert.deepEqual(publish.restored,{body:'云端草稿手机实测',voice:'preview'},'从草稿恢复异常: '+JSON.stringify(publish.restored));
  assert.equal(publish.drafts,0,'发表成功后应从草稿区移除');
  assert.equal(publish.entries,publish.before+1,'应只新增一条日记');
  assert.equal(publish.overflow,0);

  // 5. 草稿页直接发布：失败保留草稿并给出重试，重试只发布一次。
  const retry=await cdp.eval(`
    document.querySelector('#home nav [data-action=compose]').click();
    for(let i=0;i<60&&(document.querySelector('#compose').hidden||!activeCompose);i++)await new Promise(r=>setTimeout(r,100));
    document.querySelector('#body').value='草稿页发布重试';document.querySelector('#body').dispatchEvent(new Event('input'));
    document.querySelector('#compose [data-action=saveEntryDraft]').click();
    for(let i=0;i<80&&document.querySelector('#composeFeedback').dataset.state!=='success';i++)await new Promise(r=>setTimeout(r,100));
    document.querySelector('#compose [data-action=home]').click();
    for(let i=0;i<60&&document.querySelector('#home').hidden;i++)await new Promise(r=>setTimeout(r,100));
    document.querySelector('#home .draft-link').click();
    for(let i=0;i<60&&!document.querySelector('#drafts .draft-card');i++)await new Promise(r=>setTimeout(r,100));
    const original=window.fetch;let posts=0;
    window.fetch=(...args)=>{const url=typeof args[0]==='string'?args[0]:args[0].url;
      if(url==='/entries'&&args[1]?.method==='POST'&&++posts===1)
        return Promise.resolve(new Response(JSON.stringify({error:'模拟发布失败'}),{status:500,headers:{'Content-Type':'application/json'}}));
      return original(...args)};
    const before=(await(await fetch('/entries')).json()).archive.length;
    document.querySelector('#drafts [data-action^="publishDraft:"]').click();
    for(let i=0;i<80&&document.querySelector('#draftsFeedback').dataset.state!=='error';i++)await new Promise(r=>setTimeout(r,100));
    const failed={state:document.querySelector('#draftsFeedback').dataset.state,
      text:document.querySelector('#draftsFeedback').textContent,
      retry:document.querySelector('#draftsFeedback button')?.dataset.action,
      drafts:(await(await fetch('/drafts')).json()).drafts.length,
      entries:(await(await fetch('/entries')).json()).archive.length};
    const retryButton=document.querySelector('#draftsFeedback button');
    if(retryButton)retryButton.click();
    for(let i=0;i<80&&posts<2;i++)await new Promise(r=>setTimeout(r,100));
    for(let i=0;i<80&&(await(await original('/drafts')).json()).drafts.length;i++)await new Promise(r=>setTimeout(r,100));
    window.fetch=original;
    return {failed,posts,drafts:(await(await fetch('/drafts')).json()).drafts.length,
      entries:(await(await fetch('/entries')).json()).archive.length,before,home:!document.querySelector('#home').hidden,
      cards:document.querySelectorAll('#drafts .draft-card:not([hidden])').length};
  `);
  assert.equal(retry.failed.state,'error','草稿页发布失败状态异常: '+JSON.stringify(retry));
  assert.match(retry.failed.retry||'',/^publishDraft:/,'重试按钮应对应草稿发布: '+JSON.stringify(retry.failed));
  assert.equal(retry.failed.drafts,1,'发布失败保留草稿');assert.equal(retry.failed.entries,retry.before);
  assert.equal(retry.posts,2,'应重试一次: '+JSON.stringify(retry));assert.equal(retry.drafts,0,'重试成功后草稿移除');
  assert.equal(retry.entries,retry.before+1,'重试不得重复生成日记');assert.equal(retry.cards,0);

  // 6. 回应页「保存草稿」与草稿删除；返回后仍可正常进入日期页。
  const reply=await cdp.eval(`
    document.querySelector('#drafts [data-action=home]').click();
    for(let i=0;i<60&&document.querySelector('#home').hidden;i++)await new Promise(r=>setTimeout(r,100));
    document.querySelector('#home [data-action^="date:"]').click();
    for(let i=0;i<60&&(!document.querySelector('#datePage')||document.querySelector('#datePage').hidden);i++)await new Promise(r=>setTimeout(r,100));
    document.querySelector('#datePage [data-action^="quickReply:"]').click();
    for(let i=0;i<60&&!document.querySelector('#thread [data-action=saveReplyDraft]');i++)await new Promise(r=>setTimeout(r,100));
    document.querySelector('#reply').value='回应草稿';document.querySelector('#reply').dispatchEvent(new Event('input'));
    document.querySelector('#thread [data-action=saveReplyDraft]').click();
    for(let i=0;i<80&&document.querySelector('#replyStatus').dataset.state!=='success';i++)await new Promise(r=>setTimeout(r,100));
    const drafts=(await(await fetch('/drafts')).json()).drafts;
    document.querySelector('#thread [data-action=backThread]').click();
    for(let i=0;i<60&&document.querySelector('#datePage').hidden;i++)await new Promise(r=>setTimeout(r,100));
    document.querySelector('#datePage [data-action=home]').click();
    for(let i=0;i<60&&document.querySelector('#home').hidden;i++)await new Promise(r=>setTimeout(r,100));
    document.querySelector('#home .draft-link').click();
    for(let i=0;i<60&&!document.querySelector('#drafts .draft-card');i++)await new Promise(r=>setTimeout(r,100));
    const card=document.querySelector('#drafts .draft-card');
    const state={kind:drafts[0]?.kind,body:drafts[0]?.body,entry:drafts[0]?.entry,
      cards:document.querySelectorAll('#drafts .draft-card').length,
      overflow:document.documentElement.scrollWidth-window.innerWidth};
    card.querySelector('[data-action^="deleteDraft:"]').click();
    for(let i=0;i<60&&document.querySelector('#drafts .draft-card');i++)await new Promise(r=>setTimeout(r,100));
    return {...state,after:(await(await fetch('/drafts')).json()).drafts.length,
      back:!!document.querySelector('#drafts [data-action=home]'),overflow:document.documentElement.scrollWidth-window.innerWidth};
  `);
  assert.equal(reply.kind,'note');assert.equal(reply.body,'回应草稿');assert.ok(reply.entry>0);
  assert.equal(reply.cards,1);assert.equal(reply.after,0,'删除应移除草稿');
  assert.equal(reply.overflow,0);assert.equal(reply.back,true,'草稿页应可返回');

  console.log('OK: 手机窄屏云端草稿(保存/试听/继续编辑/发布/失败重试/回应草稿/删除/返回) 全流程通过');
})().catch(e=>{console.error('FAIL',e);process.exitCode=1}).finally(async()=>{
  try{ws?.close()}catch{};try{killTree(browser)}catch{};server.kill();
  await Promise.all([browser?waitForExit(browser):Promise.resolve(),waitForExit(server)]);
  for(let i=0;i<10;i++){try{fs.rmSync(tmp,{recursive:true,force:true});break}catch{await sleep(250)}}
  process.exit(process.exitCode||0);
});
