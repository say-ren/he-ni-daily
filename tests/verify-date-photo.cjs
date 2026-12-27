// 验证日期列表照片缩略图：云端按需签名、本地 SQLite 返回 photo/photo_at、390px 手机布局与点击进全文。
const fs=require('node:fs'),os=require('node:os'),path=require('node:path'),cp=require('node:child_process'),vm=require('node:vm'),assert=require('node:assert/strict');
const {debugPort,killTree,waitForExit}=require('./browser-helper.cjs');
const root=path.resolve(__dirname,'..');
const micStub=`
(() => {
  navigator.mediaDevices.getUserMedia = async () => ({ getTracks: () => [{ stop(){} }] });
  window.MediaRecorder = class {
    constructor(stream, opts){ this.mimeType = opts && opts.mimeType || 'audio/webm'; this.state = 'inactive'; }
    static isTypeSupported(t){ return t === 'audio/webm;codecs=opus' || t === 'audio/webm'; }
    start(){ this.state = 'recording'; }
    stop(){ this.state='inactive'; this.ondataavailable && this.ondataavailable({data:new Blob([new Uint8Array(1024)],{type:this.mimeType})}); this.onstop && this.onstop(); }
  };
})();
`;
const jsonResponse=(status,body)=>new Response(JSON.stringify(body),{status,headers:{'Content-Type':'application/json'}});

// A. 云端：/date/:id 只给有照片的记录签名，且 select 包含 photo,photo_at。
async function verifyCloud(){
  const url='https://example.supabase.co',calls=[],signs=[];
  const store=new Map([['journal-auth-'+url,JSON.stringify({
    user:{id:'11111111-1111-1111-1111-111111111111'},access_token:'tok',refresh_token:'ref',expires_at:Math.floor(Date.now()/1000)+3600
  })]]);
  const rows=[
    {id:1,author:'A',stamp:'2026-12-23T08:00:00.000Z',body:'照片在最前面',photo:'11111111-1111-1111-1111-111111111111/a.jpg',photo_at:0,audio_seconds:null},
    {id:2,author:'B',stamp:'2026-12-23T09:00:00.000Z',body:'没有照片',photo:null,photo_at:null,audio_seconds:null},
    {id:3,author:'A',stamp:'2026-12-23T10:00:00.000Z',body:'照片在后面',photo:'11111111-1111-1111-1111-111111111111/b.jpg',photo_at:5,audio_seconds:9}
  ];
  const fakeFetch=async input=>{
    const target=typeof input==='string'?input:input.url;calls.push(target);
    if(target.includes('/rest/v1/entries?')&&target.includes('select=id,author,stamp,body,photo,photo_at,audio_seconds'))
      return jsonResponse(200,rows.map(({body,...row})=>({...row,body})));
    if(target.includes('/rest/v1/notes?')&&target.includes('select=entry'))return jsonResponse(200,[]);
    if(target.includes('/storage/v1/object/sign/photos/')){
      signs.push(target);return jsonResponse(200,{signedURL:'/object/sign/photos/ok?token=1'});
    }
    return jsonResponse(404,{message:'unexpected '+target});
  };
  const sandbox={window:{journalCloud:{url,key:'pub',accounts:{}}},
    sessionStorage:{getItem:k=>store.get(k)??null,setItem:(k,v)=>store.set(k,v),removeItem:k=>store.delete(k)},
    fetch:fakeFetch,crypto,AbortSignal,URL,console};
  vm.createContext(sandbox);
  vm.runInContext(fs.readFileSync(path.join(root,'site','cloud.js'),'utf8'),sandbox);
  const day=await sandbox.window.cloudApi('/date/1?from=2026-12-22T16:00:00.000Z&to=2026-12-23T16:00:00.000Z');
  assert.equal(day.entries.length,3);
  assert.equal(signs.length,2,'无照片记录不得触发签名请求');
  assert.ok(day.entries[0].photo?.startsWith(url+'/storage/v1/object/sign/photos/'),'有照片记录应返回签名 URL');
  assert.equal(day.entries[1].photo,null,'无照片记录 photo 应为 null');
  assert.equal(day.entries[0].photo_at,0,'应返回 photo_at');
  assert.equal(day.entries[2].photo_at,5,'应返回 photo_at');
  console.log('OK: 云端 /date/:id 返回 photo/photo_at，且只为有照片记录签名');
}

// B. 真实浏览器 390x844：日期页缩略图裁切、顺序、无横向溢出、点击进全文。
async function verifyBrowser(){
  const tmp=fs.mkdtempSync(path.join(os.tmpdir(),'he-ni-date-photo-'));
  for(const f of ['server.cjs','seed.cjs','photo-samples.cjs'])fs.copyFileSync(path.join(root,f),path.join(tmp,f));
  fs.cpSync(path.join(root,'site'),path.join(tmp,'site'),{recursive:true});
  fs.mkdirSync(path.join(tmp,'scripts'));fs.copyFileSync(path.join(root,'scripts/build.cjs'),path.join(tmp,'scripts/build.cjs'));
  cp.execFileSync(process.execPath,[path.join(tmp,'scripts/build.cjs')]);
  const port=4217,dbg=debugPort(),base='http://127.0.0.1:'+port;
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
  try{
    await waitFor(async()=>{try{return (await fetch(base+'/')).ok}catch{}},'本地服务启动');
    browser=cp.spawn(edge,['--headless=new','--disable-gpu','--no-first-run','--no-default-browser-check','--disable-extensions','--remote-debugging-port='+dbg,'--user-data-dir='+path.join(tmp,'edge'),'--window-size=390,844','about:blank'],{stdio:'ignore'});
    const target=await waitFor(async()=>{try{const list=await(await fetch('http://127.0.0.1:'+dbg+'/json')).json();return list.find(t=>t.type==='page')}catch{}},'浏览器调试端口');
    ws=new WebSocket(target.webSocketDebuggerUrl);
    await new Promise((resolve,reject)=>{ws.onopen=resolve;ws.onerror=reject});
    const cdp=new CDP(ws);
    await cdp.send('Page.enable');await cdp.send('Runtime.enable');
    await cdp.send('Emulation.setDeviceMetricsOverride',{width:390,height:844,deviceScaleFactor:2,mobile:true});
    await cdp.send('Page.addScriptToEvaluateOnNewDocument',{source:micStub});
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
    const dayId=await cdp.eval('return (await(await fetch("/entries")).json()).archive[0].id');
    const dayResult=await cdp.eval(`
      document.querySelector('#home [data-action="date:${dayId}"]').click();
      for(let i=0;i<60&&!document.querySelector('#datePage');i++)await new Promise(r=>setTimeout(r,100));
      const thumbs=[...document.querySelectorAll('#datePage .entry-thumb')];
      const first=thumbs[0]?.getBoundingClientRect();
      const style=thumbs[0]?getComputedStyle(thumbs[0].tagName==='IMG'?thumbs[0]:thumbs[0].querySelector('img')):null;
      const withPhoto=[...document.querySelectorAll('#datePage .timeline-entry')].filter(el=>el.querySelector('.entry-thumb'));
      const order=withPhoto.map(el=>{
        const blocks=[...el.querySelectorAll('.timeline-blocks>.content-block')];
        const atThumb=blocks.findIndex(b=>b.querySelector('.entry-thumb')),atText=blocks.findIndex(b=>b.querySelector('.block-copy'));
        return atThumb>=0&&atText>=0&&atThumb<atText?'thumb-first':'text-first';
      });
      return {dateTitle:document.querySelector('#datePage header')?.textContent,count:thumbs.length,
        width:first?.width,height:first?.height,objectFit:style?.objectFit,order,
        replyLinks:[...document.querySelectorAll('#datePage .entry-replies')].every(el=>el.dataset.action.startsWith('dayLatestReply:')),
        audioPlayers:document.querySelectorAll('#datePage .entry-audio .voice-bubble').length,
        overflow:document.documentElement.scrollWidth-window.innerWidth};
    `);
    assert.ok(dayResult.count>=2,'样例日期应含多张照片: '+JSON.stringify(dayResult));
    assert.ok(Math.abs(dayResult.width-72)<0.1&&Math.abs(dayResult.height-72)<0.1,'缩略图应为 72x72px: '+JSON.stringify(dayResult));
    assert.equal(dayResult.objectFit,'cover','缩略图应按容器裁切');
    assert.equal(dayResult.overflow,0,'日期页不得横向溢出');
    assert.equal(dayResult.replyLinks,true,'有留言的日期行应直接跳到最近一处对话');
    assert.ok(dayResult.order.includes('thumb-first')&&dayResult.order.includes('text-first'),'应按 photo_at 保留照片前后位置: '+JSON.stringify(dayResult.order));

    // 点缩略图打开该条全文并展示大图。
    const opened=await cdp.eval(`
      const thumb=document.querySelector('#datePage .entry-thumb');
      if(thumb.tagName==='BUTTON')thumb.click();else thumb.closest('[data-action^="dayRead:"]').click();
      for(let i=0;i<60&&!document.querySelector('#reader .inline-photo');i++)await new Promise(r=>setTimeout(r,100));
      return {photo:!!document.querySelector('#reader .inline-photo'),overflow:document.documentElement.scrollWidth-window.innerWidth};
    `);
    assert.deepEqual(opened,{photo:true,overflow:0},'点击缩略图应打开全文并显示大图: '+JSON.stringify(opened));

    // 语音 + 照片记录：缩略图按钮可点，语音播放器与快捷回应不互相挤压。
    const jpegB64='/9j/4AAQSkZJRgABAQEASABIAAD/2wBDAP//////////////////////////////////////////////////////////////////////////////////////2wBDAf//////////////////////////////////////////////////////////////////////////////////////wAARCAABAAEDASIAAhEBAxEB/8QAFQABAQAAAAAAAAAAAAAAAAAAAAf/xAAUEAEAAAAAAAAAAAAAAAAAAAAA/8QAFQEBAQAAAAAAAAAAAAAAAAAAAAX/xAAUEQEAAAAAAAAAAAAAAAAAAAAA/9oADAMBAAIRAxEAPwCdABmX/9k=';
    const voicePhoto=await cdp.eval(`
      document.querySelector('#reader [data-action=readerBack]').click();
      for(let i=0;i<60&&!document.querySelector('#datePage');i++)await new Promise(r=>setTimeout(r,100));
      document.querySelector('#datePage [data-action="home"],#datePage nav [data-action=home]')?.click();
      for(let i=0;i<60&&!document.querySelector('#home');i++)await new Promise(r=>setTimeout(r,100));
      document.querySelector('#home nav [data-action=compose]').click();
      for(let i=0;i<60&&!document.querySelector('#composeBlocks .block-text');i++)await new Promise(r=>setTimeout(r,100));
      const bin=atob(${JSON.stringify(jpegB64)}),bytes=new Uint8Array(bin.length);
      for(let i=0;i<bin.length;i++)bytes[i]=bin.charCodeAt(i);
      const dt=new DataTransfer();dt.items.add(new File([bytes],'test.jpg',{type:'image/jpeg'}));
      const picker=document.querySelector('#file');picker.files=dt.files;picker.dispatchEvent(new Event('change'));
      for(let i=0;i<60&&(!document.querySelector('#composeBlocks .block-photo img')?.src.startsWith('data:image/jpeg')||document.querySelector('#file').disabled);i++)await new Promise(r=>setTimeout(r,100));
      const after=[...document.querySelectorAll('#composeBlocks .block-text')].at(-1);
      after.value='照片在前，语音在后';after.dispatchEvent(new Event('input'));
      document.querySelector('#addVoice').click();
      for(let i=0;i<60&&document.querySelector('.voice-recorder')?.dataset.state!=='recording';i++)await new Promise(r=>setTimeout(r,50));
      document.querySelector('.voice-recorder .voice-record').click();
      for(let i=0;i<60&&!document.querySelector('#composeBlocks .block-voice');i++)await new Promise(r=>setTimeout(r,50));
      document.querySelector('#compose [data-action=publish]').click();
      for(let i=0;i<80&&document.querySelector('#home').hidden;i++)await new Promise(r=>setTimeout(r,100));
      const feed=await(await fetch('/entries')).json();
      const id=feed.archive[0].id,d=new Date(feed.archive[0].stamp),s=new Date(d.getFullYear(),d.getMonth(),d.getDate());
      const q='?from='+encodeURIComponent(s.toISOString())+'&to='+encodeURIComponent(new Date(s.getTime()+86400000).toISOString());
      const day=await(await fetch('/date/'+id+q)).json();
      const row=day.entries.find(e=>e.preview==='照片在前，语音在后');
      const published=await(await fetch('/entries/'+id)).json();
      return {photoAt:row.photo_at,hasPhoto:!!row.photo,audioSeconds:row.audio_seconds,
        diag:{body:published.entry.body,segments:published.entry.segments.map(s=>({kind:s.kind,position:s.position,seconds:s.audio_seconds})),
          voiceSegments:day.entries.find(e=>e.id===id).voice_segments}};
    `);
    assert.equal(voicePhoto.photoAt,0,'photo_at 应为 0');
    assert.equal(voicePhoto.hasPhoto,true);
    assert.equal(voicePhoto.audioSeconds,1,'语音片段未写入: '+JSON.stringify(voicePhoto));
    const voiceRow=await cdp.eval(`
      document.querySelector('#home [data-action^="date:"]').click();
      for(let i=0;i<60&&document.querySelector('#datePage').hidden;i++)await new Promise(r=>setTimeout(r,100));
      const entry=[...document.querySelectorAll('#datePage .timeline-entry')].find(el=>el.textContent.includes('照片在前，语音在后'));
      const thumb=entry?.querySelector('.entry-thumb'),txt=entry?.querySelector('.block-copy'),player=entry?.querySelector('.entry-audio');
      return {found:!!entry,thumbFirst:!!(thumb&&txt&&(thumb.compareDocumentPosition(txt)&Node.DOCUMENT_POSITION_FOLLOWING)),
        thumbButton:thumb?.tagName==='BUTTON',playerBelowThumb:!!(thumb&&player&&(thumb.compareDocumentPosition(player)&Node.DOCUMENT_POSITION_FOLLOWING)),
        overflow:document.documentElement.scrollWidth-window.innerWidth};
    `);
    assert.deepEqual(voiceRow,{found:true,thumbFirst:true,thumbButton:true,playerBelowThumb:true,overflow:0},'语音+照片条目布局异常: '+JSON.stringify(voiceRow));
    console.log('OK: 390px 日期列表缩略图(72px/cover/photo_at 顺序)/点击进全文/语音+照片布局，均无横向溢出');
  }finally{
    try{ws?.close()}catch{};killTree(browser);server.kill();
    await Promise.all([browser?waitForExit(browser):Promise.resolve(),waitForExit(server)]);
    for(let i=0;i<10;i++){try{fs.rmSync(tmp,{recursive:true,force:true});break}catch{await sleep(250)}}
  }
}
(async()=>{await verifyCloud();await verifyBrowser()})().catch(e=>{console.error(e);process.exitCode=1});
