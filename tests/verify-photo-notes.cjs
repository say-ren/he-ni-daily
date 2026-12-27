// 验证整张照片回应：本地 SQLite、云端 REST 模拟与 390px 真实浏览器流程。
// 使用隔离临时目录与临时 SQLite，不触碰 .private/journal.sqlite 与线上数据。
const fs=require('node:fs'),os=require('node:os'),path=require('node:path'),cp=require('node:child_process'),vm=require('node:vm'),assert=require('node:assert/strict');
const {debugPort,killTree,waitForExit}=require('./browser-helper.cjs');
const root=path.resolve(__dirname,'..');
const jsonResponse=(status,body)=>new Response(JSON.stringify(body),{status,headers:{'Content-Type':'application/json'}});

async function verifyCloud(){
  const url='https://example.supabase.co',calls=[],inserted=[];
  const store=new Map([['journal-auth-'+url,JSON.stringify({
    user:{id:'11111111-1111-1111-1111-111111111111'},access_token:'tok',refresh_token:'ref',expires_at:Math.floor(Date.now()/1000)+3600
  })]]);
  const stamp='2026-12-23T10:00:00.000Z';
  const fakeFetch=async(input,options={})=>{
    const target=typeof input==='string'?input:input.url;calls.push({url:target,method:options.method});
    if(target.includes('/rest/v1/members?'))return jsonResponse(200,[{slot:'A'}]);
    if(target.includes('select=audio_path,audio_seconds&limit=0')||target.includes('select=target,photo_at&limit=0'))return jsonResponse(200,[]);
    if(target.includes('select=block_key&limit=0'))return jsonResponse(400,{code:'42703',message:'column notes.block_key does not exist'});
    if(target.includes('select=segments&limit=0'))return jsonResponse(400,{code:'42703',message:'column entries.segments does not exist'});
    if(target.includes('/rest/v1/entries?')&&target.includes('select=id,stamp'))return jsonResponse(200,[{id:1,stamp}]);
    if(target.includes('/rest/v1/entries?')&&target.includes('author=eq.B'))return jsonResponse(200,[]);
    if(target.includes('/rest/v1/notes?')&&target.includes('entries(body,stamp,photo_at)'))return jsonResponse(200,[
      {id:10,entry:1,author:'B',start:0,end:0,target:'photo',photo_at:3,body:'这张照片拍得真好',stamp,audio_path:null,entries:{body:'正文',stamp,photo_at:3}},
      {id:11,entry:1,author:'B',start:0,end:0,target:'photo',photo_at:3,body:'重复回应',stamp,audio_path:null,entries:{body:'正文',stamp,photo_at:3}}
    ]);
    if(target.includes('/rest/v1/notes?')&&target.includes('select=stamp&author='))return jsonResponse(200,[]);
    if(target.includes('/rest/v1/notes?')&&target.includes('stamp=eq.'))return jsonResponse(200,inserted);
    if(target.endsWith('/rest/v1/notes')&&options.method==='POST'){
      const row=JSON.parse(options.body);inserted.push({id:20,...row});return jsonResponse(201,[{id:20,...row}]);
    }
    return jsonResponse(404,{message:'unexpected '+target});
  };
  const sandbox={window:{journalCloud:{url,key:'pub',accounts:{}}},
    sessionStorage:{getItem:k=>store.get(k)??null,setItem:(k,v)=>store.set(k,v),removeItem:k=>store.delete(k)},
    fetch:fakeFetch,crypto,AbortSignal,URL,console};
  vm.createContext(sandbox);
  vm.runInContext(fs.readFileSync(path.join(root,'site','cloud.js'),'utf8'),sandbox);
  const feed=await sandbox.window.cloudApi('/entries');
  assert.equal(feed.photoNotesReady,true,'应探测到照片回应迁移已生效');
  assert.equal(feed.recent,undefined,'首页不应再生成旧最近回复卡片数据');
  assert.equal(feed.latest,undefined,'首页不应再生成旧最近日记卡片数据');
  assert.ok(!calls.some(c=>c.url.includes('entries(body,stamp,photo_at)')),'首页不再查询最近回复的关联正文');
  assert.ok(calls.some(c=>c.url.includes('select=stamp&author=eq.B')),'按日回复数仍按对方作者统计');
  const clientId='11111111-1111-1111-1111-111111111111',meta={clientId,stamp};
  await sandbox.window.cloudApi('/notes',{entry:1,start:0,end:0,target:'photo',photo_at:3,body:'云端照片回应',...meta});
  assert.equal(inserted.length,1,'云端照片回应应写入显式目标字段');
  assert.equal(inserted[0].target,'photo');
  assert.equal(inserted[0].photo_at,3);
  await sandbox.window.cloudApi('/notes',{entry:1,start:0,end:0,target:'photo',photo_at:3,body:'云端照片回应',...meta});
  assert.equal(inserted.length,1,'同 clientId 重试不得重复写入');
  console.log('OK: 云端照片回应迁移探测、去重原句、显式目标写入与幂等重试');
}

async function verifyBrowser(){
  const tmp=fs.mkdtempSync(path.join(os.tmpdir(),'he-ni-photo-notes-'));
  for(const f of ['server.cjs','seed.cjs','photo-samples.cjs'])fs.copyFileSync(path.join(root,f),path.join(tmp,f));
  fs.mkdirSync(path.join(tmp,'site/vendor'),{recursive:true});
  fs.copyFileSync(path.join(root,'site/vendor/pdf-lib.min.js'),path.join(tmp,'site/vendor/pdf-lib.min.js'));
  for(const f of fs.readdirSync(path.join(root,'site'))){
    const src=path.join(root,'site',f);
    if(fs.statSync(src).isFile())fs.copyFileSync(src,path.join(tmp,'site',f));
  }
  const port=4218,dbg=debugPort(),base='http://127.0.0.1:'+port;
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
    const accounts=JSON.parse(fs.readFileSync(path.join(tmp,'.private','accounts.json'),'utf8'));
    const login=async id=>{
      const r=await fetch(base+'/login',{method:'POST',headers:{'Content-Type':'application/json',Origin:base},
        body:JSON.stringify({id,password:id==='练习'?accounts.A:accounts.B})});
      assert.equal(r.status,200,'登录应成功');
      return r.headers.get('set-cookie').split(';')[0];
    };
    const cookieA=await login('练习'),cookieB=await login('茜茜');

    // 后端：旧数据默认 target='text'、photo_at=null；照片回应校验、失败重试、两账户隔离与导出。
    const api=async(p,data,cookie=cookieA)=>{
      const r=await fetch(base+p,{method:data?'POST':'GET',headers:{'Content-Type':'application/json',Origin:base,...(cookie?{cookie}:{})},
        ...(data?{body:JSON.stringify(data)}:{})});
      return {status:r.status,body:await r.json()};
    };
    const oldEntries=await api('/entries');
    const photoEntryId=(await api('/date/'+oldEntries.body.archive[0].id)).body.entries.find(e=>e.photo&&e.photo_at===0).id;
    const textEntryId=oldEntries.body.archive[0].id;
    const before=await api('/entries/'+photoEntryId);
    assert.ok(before.body.notes.every(n=>(n.target||'text')==='text'&&n.photo_at===null),'旧批注语义不得改变');
    const oldVoice=before.body.notes.find(n=>n.start===0&&n.end===0&&n.audio);
    if(oldVoice)assert.equal(oldVoice.target||'text','text','纯语音 0/0 仍应属于 text 目标');

    const meta={clientId:'11111111-2222-3333-4444-555555555555',stamp:'2026-12-23T10:00:00.000Z'};
    const feedBeforeA=await api('/entries',null,cookieA),feedBeforeB=await api('/entries',null,cookieB);
    const badTarget=await api('/notes',{entry:photoEntryId,start:0,end:0,target:'region',photo_at:0,body:'无效目标',...meta},cookieB);
    assert.equal(badTarget.status,400,'未知目标类型应拒绝');
    const wrongPhotoAt=await api('/notes',{entry:photoEntryId,start:0,end:0,target:'photo',photo_at:99,body:'位置不符',...meta},cookieB);
    assert.equal(wrongPhotoAt.status,400,'照片位置不符应拒绝');
    const noPhoto=await api('/notes',{entry:textEntryId,start:0,end:0,target:'photo',photo_at:0,body:'没有照片',...meta},cookieB);
    assert.equal(noPhoto.status,400,'无照片记录不得建立照片回应');
    const created=await api('/notes',{entry:photoEntryId,start:0,end:0,target:'photo',photo_at:0,body:'照片里的橘子真好看',...meta},cookieB);
    assert.equal(created.status,201,'照片回应应成功写入: '+JSON.stringify(created));
    assert.equal(created.body.note.target,'photo');
    assert.equal(created.body.note.photo_at,0);
    const retry=await api('/notes',{entry:photoEntryId,start:0,end:0,target:'photo',photo_at:0,body:'照片里的橘子真好看',...meta},cookieB);
    assert.equal(retry.status,200);
    assert.equal(retry.body.note.id,created.body.note.id,'重试不得重复写入');
    const textNote=await api('/notes',{entry:textEntryId,start:0,end:5,target:'text',body:'正文选区照常',...{clientId:'11111111-2222-3333-4444-555555555556',stamp:'2026-12-23T10:01:00.000Z'}},cookieB);
    assert.equal(textNote.status,201,'正文选区批注仍应正常');
    assert.equal(textNote.body.note.photo_at,null);
    const feedA=await api('/entries',null,cookieA),feedB=await api('/entries',null,cookieB);
    const day=new Date(meta.stamp).toLocaleDateString('sv-SE');
    const noteCount=(feed,d)=>feed.body.activity.find(v=>v.date===d)?.notes??0;
    assert.equal(noteCount(feedA,day),noteCount(feedBeforeA,day)+2,'B 的照片回应与文字批注计入 A 的对方按日回复数');
    assert.equal(noteCount(feedB,day),noteCount(feedBeforeB,day),'B 自己的回应不计入 B 的对方按日回复数');
    const exportData=await api('/export',null,cookieA);
    assert.ok(exportData.body.notes.some(n=>n.target==='photo'&&n.body==='照片里的橘子真好看'),'JSON 完整备份应包含照片回应目标');

    // 真实浏览器：390px 打开照片全文 → 点「回应这张照片」→ 发送文字+语音 → 返回照片位置 → 全部批注与 PDF 兼容。
    browser=cp.spawn(edge,['--headless=new','--disable-gpu','--no-first-run','--no-default-browser-check','--disable-extensions','--remote-debugging-port='+dbg,'--user-data-dir='+path.join(tmp,'edge'),'--window-size=390,844','about:blank'],{stdio:'ignore'});
    const target=await waitFor(async()=>{try{const list=await(await fetch('http://127.0.0.1:'+dbg+'/json')).json();return list.find(t=>t.type==='page')}catch{}},'浏览器调试端口');
    ws=new WebSocket(target.webSocketDebuggerUrl);
    await new Promise((resolve,reject)=>{ws.onopen=resolve;ws.onerror=reject});
    const cdp=new CDP(ws);
    await cdp.send('Page.enable');await cdp.send('Runtime.enable');
    await cdp.send('Emulation.setDeviceMetricsOverride',{width:390,height:844,deviceScaleFactor:2,mobile:true});
    await cdp.send('Page.navigate',{url:base+'/'});
    await waitFor(()=>cdp.eval('return !!document.querySelector("#login form")'),'登录页出现');
    await cdp.eval(`
      document.querySelector('#account').value='练习';
      document.querySelector('#password').value=${JSON.stringify(accounts.A)};
      document.querySelector('#login form button.primary').click();
      for(let i=0;i<60&&!document.querySelector('#home');i++)await new Promise(r=>setTimeout(r,100));
      return !!document.querySelector('#home');
    `);
    const ui=await cdp.eval(`
      document.querySelector('#home [data-action^="date:"]').click();
      for(let i=0;i<60&&!document.querySelector('#datePage')||document.querySelector('#datePage').hidden;i++)await new Promise(r=>setTimeout(r,100));
      const thumb=[...document.querySelectorAll('#datePage .entry-thumb')].find(el=>el.closest('[data-action^="dayRead:"]')?.dataset.action==='dayRead:${photoEntryId}');
      if(thumb.tagName==='BUTTON')thumb.click();else thumb.closest('[data-action^="dayRead:"]').click();
      for(let i=0;i<60&&!document.querySelector('#reader .photo-reply');i++)await new Promise(r=>setTimeout(r,100));
      const scroll=document.querySelector('#reader .scroll');scroll.scrollTop=Math.max(0,scroll.scrollHeight-scroll.clientHeight);
      const beforeScroll=scroll.scrollTop;
      document.querySelector('#reader .photo-reply').click();
      for(let i=0;i<60&&!document.querySelector('#thread .photo-quote');i++)await new Promise(r=>setTimeout(r,100));
      const quote={img:!!document.querySelector('#thread .photo-quote img'),source:document.querySelector('#thread .photo-quote span').textContent,
        messages:[...document.querySelectorAll('#msgs .message-text')].map(el=>el.textContent)};
      window.diaryVoice.payload=()=>({audio:'data:audio/wav;base64,UklGRAAAAAAAAABQVXQIA',audio_seconds:1});
      window.diaryVoice.busy=()=>false;
      const input=document.querySelector('#reply');input.value='浏览器里回应这张照片';input.dispatchEvent(new Event('input'));
      document.querySelector('#thread [data-action=send]').click();
      for(let i=0;i<60&&![...document.querySelectorAll('#msgs .message-text')].some(el=>el.textContent==='浏览器里回应这张照片');i++)await new Promise(r=>setTimeout(r,100));
      const sent=[...document.querySelectorAll('#msgs .message-text')].filter(el=>el.textContent==='浏览器里回应这张照片').length;
      document.querySelector('#thread [data-action=backThread]').click();
      for(let i=0;i<60&&document.querySelector('#thread')&&!document.querySelector('#thread').hidden;i++)await new Promise(r=>setTimeout(r,100));
      await new Promise(r=>setTimeout(r,150));
      const photoBox=document.querySelector('#reader .inline-photo').getBoundingClientRect();
      const back={readerVisible:!document.querySelector('#reader').hidden,photoInView:photoBox.top>=0&&photoBox.bottom<=window.innerHeight,
        overflow:document.documentElement.scrollWidth-window.innerWidth,beforeScroll};
      document.querySelector('#reader [data-action=list]').click();
      for(let i=0;i<60&&!document.querySelector('.row[data-action=photoThread]');i++)await new Promise(r=>setTimeout(r,100));
      const listPhoto=document.querySelector('.row[data-action=photoThread] strong').textContent;
      return {quote,sent,back,listPhoto};
    `);
    assert.equal(ui.quote.img,true,'照片对话应持续展示缩略图');
    assert.ok(ui.quote.source.includes('练习'),'照片对话应展示时间与来源');
    assert.ok(ui.quote.messages.includes('照片里的橘子真好看'),'照片对话应读到已有照片回应');
    assert.equal(ui.sent,1,'照片回应只应保存一条');
    assert.equal(ui.back.readerVisible,true);
    assert.equal(ui.back.photoInView,true,'收起对话后应回到照片位置');
    assert.equal(ui.back.overflow,0);
    assert.equal(ui.listPhoto,'照片','全部批注应单列照片回应');

    // PDF 导出兼容：包含照片回应分组标注，不把照片回应与纯语音 0/0 混在一起。
    const pdf=await cdp.eval(`
      const origFetch=window.fetch,captured=[];
      window.fetch=(...args)=>{const u=typeof args[0]==='string'?args[0]:args[0].url;if(u==='/export')return origFetch(...args).then(async r=>{const data=await r.json();captured.push(data);return new Response(JSON.stringify(data),{status:200,headers:{'Content-Type':'application/json'}})});return origFetch(...args)};
      const origBlob=URL.createObjectURL;let pdfSize=0;
      URL.createObjectURL=blob=>{pdfSize=blob.size;return origBlob.call(URL,blob)};
      document.querySelector('#list header button').click();
      for(let i=0;i<60&&document.querySelector('#reader').hidden;i++)await new Promise(r=>setTimeout(r,100));
      document.querySelector('#reader [data-action=readerBack]').click();
      for(let i=0;i<60&&document.querySelector('#home').hidden;i++)await new Promise(r=>setTimeout(r,100));
      document.querySelector('#home [data-action=settings]').click();
      for(let i=0;i<60&&!document.querySelector('#settings [data-action=exportPdf]');i++)await new Promise(r=>setTimeout(r,100));
      document.querySelector('#settings [data-action=exportPdf]').click();
      for(let i=0;i<160&&!pdfSize;i++)await new Promise(r=>setTimeout(r,150));
      window.fetch=origFetch;URL.createObjectURL=origBlob;
      return {pdfSize,photoNotes:captured[0]?.notes.filter(n=>n.target==='photo').length||0};
    `);
    assert.ok(pdf.pdfSize>1000,'PDF 应正常生成: '+JSON.stringify(pdf));
    assert.ok(pdf.photoNotes>=2,'PDF 数据源应包含照片回应');
    console.log('OK: 照片回应(旧数据/校验/重试/账户隔离/按日回复数/导出/浏览器发送与返回原位/PDF)全部通过');
  }finally{
    try{ws?.close()}catch{};killTree(browser);server.kill();
    await Promise.all([browser?waitForExit(browser):Promise.resolve(),waitForExit(server)]);
    for(let i=0;i<10;i++){try{fs.rmSync(tmp,{recursive:true,force:true});break}catch{await sleep(250)}}
  }
}
(async()=>{await verifyCloud();await verifyBrowser()})().catch(e=>{console.error(e);process.exitCode=1});
