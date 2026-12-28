// 隔离验证三类内容块留言、本地幂等与手机阅读位置；不写生产库。
const fs=require('node:fs'),os=require('node:os'),path=require('node:path'),cp=require('node:child_process'),vm=require('node:vm'),assert=require('node:assert/strict');
const {debugPort,killTree,waitForExit}=require('./browser-helper.cjs');
const root=path.resolve(__dirname,'..'),tmp=fs.mkdtempSync(path.join(os.tmpdir(),'he-ni-block-notes-'));
const port=debugPort(),base='http://127.0.0.1:'+port,edge='C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe';
const sleep=ms=>new Promise(r=>setTimeout(r,ms));
const wait=async(fn,label)=>{for(let i=0;i<90;i++){const result=await fn();if(result)return result;await sleep(100)}throw Error('等待超时：'+label)};
let server,browser,ws;
async function verifyCloud(){
  const url='https://example.supabase.co',session={user:{id:'11111111-1111-1111-1111-111111111111'},access_token:'token',refresh_token:'refresh',expires_at:Math.floor(Date.now()/1000)+3600};
  for(const migrated of [false,true]){
    const inserted=[],calls=[];
    const fetchMock=async(input,options={})=>{
      const target=typeof input==='string'?input:input.url;calls.push(target);
      const response=(status,data)=>new Response(JSON.stringify(data),{status,headers:{'Content-Type':'application/json'}});
      if(target.includes('select=block_key&limit=0'))return migrated?response(200,[]):response(400,{code:'42703',message:'column does not exist'});
      if(target.includes('select=seen_at&limit=0'))return migrated?response(200,[]):response(400,{code:'42703',message:'column does not exist'});
      if(target.includes('&limit=0'))return response(200,[]);
      if(target.includes('/rest/v1/members?'))return response(200,[{slot:'A'}]);
      if(target.includes('/rest/v1/notes?')&&options.method==='PATCH')return response(200,{});
      if(target.includes('/rest/v1/entries?')&&target.includes('select=id,stamp'))return response(200,[{id:1,stamp:'2026-12-24T10:00:00.000Z'}]);
      if(target.includes('/rest/v1/notes?')&&target.includes('stamp=eq.'))return response(200,inserted);
      if(target.endsWith('/rest/v1/notes')&&options.method==='POST'){
        const row={id:21,...JSON.parse(options.body)};inserted.push(row);return response(201,[row]);
      }
      if(target.includes('/rest/v1/entries?')||target.includes('/rest/v1/notes?'))return response(200,[]);
      return response(404,{message:'unexpected '+target});
    };
    const sandbox={window:{journalCloud:{url,key:'public',accounts:{}}},sessionStorage:{getItem:key=>key==='journal-auth-'+url?JSON.stringify(session):null,setItem(){},removeItem(){}},fetch:fetchMock,crypto,AbortSignal,URL,console};
    vm.createContext(sandbox);vm.runInContext(fs.readFileSync(path.join(root,'site/cloud.js'),'utf8'),sandbox);
    const feed=await sandbox.window.cloudApi('/entries');assert.equal(feed.blockNotesReady,migrated);
    assert.equal(feed.unreadReady,migrated);
    if(migrated){
      const note={entry:1,start:0,end:0,target:'block',block_key:'voice:1',body:'第二段',clientId:'aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa',stamp:'2026-12-24T10:01:00.000Z'};
      await sandbox.window.cloudApi('/notes',note);await sandbox.window.cloudApi('/notes',note);
      assert.equal(inserted.length,1);assert.equal(inserted[0].block_key,'voice:1');
      await sandbox.window.cloudApi('/notes/seen',{ids:[21]});
      assert.ok(calls.some(c=>c.includes('id=in.(21)')&&c.includes('author=neq.A')&&c.includes('seen_at=is.null')),'云端只标记对方未读留言');
      await sandbox.window.cloudApi('/entries/seen',{id:1});
      assert.ok(calls.some(c=>c.includes('/rest/v1/entries?id=eq.1')&&c.includes('author=neq.A')&&c.includes('seen_at=is.null')),'云端只标记对方未读日记');
    }else assert.ok(!calls.some(c=>c.includes('select=entry,start,end,target,photo_at,block_key')),'未迁移时不查询新列');
  }
}
async function main(){
  await verifyCloud();
  for(const f of ['server.cjs','seed.cjs','photo-samples.cjs'])fs.copyFileSync(path.join(root,f),path.join(tmp,f));
  fs.cpSync(path.join(root,'site'),path.join(tmp,'site'),{recursive:true});
  fs.mkdirSync(path.join(tmp,'scripts'));fs.copyFileSync(path.join(root,'scripts/build.cjs'),path.join(tmp,'scripts/build.cjs'));
  cp.execFileSync(process.execPath,[path.join(tmp,'scripts/build.cjs')]);
  const sql=fs.readFileSync(path.join(root,'cloud/block-notes.sql'),'utf8');
  assert.match(sql,/^begin;/m);assert.match(sql,/^commit;/m);
  assert.match(sql,/target in \('text','photo','block'\)/);
  assert.match(sql,/key ~ '\^voice:/);
  const rollback=fs.readFileSync(path.join(root,'cloud/block-notes-rollback.sql'),'utf8');
  assert.match(rollback,/if exists\(select 1 from public\.notes where target='block'\)/);
  assert.match(rollback,/^commit;/m);
  const unreadSql=fs.readFileSync(path.join(root,'cloud/note-unread.sql'),'utf8');
  assert.match(unreadSql,/grant update\(seen_at\) on public\.notes to authenticated/);
  assert.match(unreadSql,/grant update\(seen_at\) on public\.entries to authenticated/);
  assert.match(unreadSql,/create policy mark_other_entries_seen on public\.entries/);
  assert.match(unreadSql,/author<>public\.my_slot\(\)/);
  assert.match(unreadSql,/^commit;/m);
  server=cp.spawn(process.execPath,[path.join(tmp,'server.cjs')],{env:{...process.env,JOURNAL_PORT:String(port),JOURNAL_HOST:'127.0.0.1'},stdio:'ignore'});
  await wait(async()=>{try{return (await fetch(base+'/')).ok}catch{return false}},'本地服务');
  const accounts=JSON.parse(fs.readFileSync(path.join(tmp,'.private/accounts.json'),'utf8'));
  const login=async id=>{const r=await fetch(base+'/login',{method:'POST',headers:{'Content-Type':'application/json',origin:base},body:JSON.stringify({id,password:accounts[id==='练习'?'A':'B']})});assert.equal(r.status,200);return r.headers.get('set-cookie').split(';')[0]};
  const a=await login('练习'),b=await login('茜茜');
  const call=async(url,data,cookie=a)=>{const r=await fetch(base+url,{method:data?'POST':'GET',headers:{cookie,origin:base,...(data?{'Content-Type':'application/json'}:{})},...(data?{body:JSON.stringify(data)}:{})});return {status:r.status,body:await r.json()}};
  const audio='data:audio/webm;base64,'+Buffer.from('clip').toString('base64');
  const photo='data:image/jpeg;base64,'+Buffer.from('picture').toString('base64');
  const body='第一句写给你。\n第二句接着写。';
  const segments=[{kind:'voice',position:7,audio,audio_seconds:3},{kind:'photo',position:7},{kind:'voice',position:body.length,audio,audio_seconds:5}];
  const entry=await call('/entries',{body,photo,photoAt:7,segments,clientId:'aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa',stamp:'2026-12-24T10:00:00.000Z'});
  assert.equal(entry.status,201,JSON.stringify(entry.body));const id=entry.body.id;
  const detail=(await call('/entries/'+id)).body.entry;
  assert.deepEqual(detail.segments.map(s=>s.kind),['voice','photo','voice']);
  const keys=['text:0:7','voice:0','photo:0','text:7:'+body.length,'voice:1'];
  for(let i=0;i<keys.length;i++){
    const key=keys[i],meta={clientId:'bbbbbbbb-bbbb-bbbb-bbbb-'+String(i).padStart(12,'0'),stamp:'2026-12-24T10:01:0'+i+'.000Z'};
    const data={entry:id,start:0,end:0,target:'block',block_key:key,body:'第 '+i+' 处',...meta};
    const made=await call('/notes',data,b);assert.equal(made.status,201,key+' '+JSON.stringify(made.body));
    const retry=await call('/notes',data,b);assert.equal(retry.body.note.id,made.body.note.id,'同一目标重试不得重复');
  }
  for(const key of ['voice:2','photo:1','text:0:8','text:0:999','unknown:0']){
    const r=await call('/notes',{entry:id,start:0,end:0,target:'block',block_key:key,body:'非法'},b);
    assert.equal(r.status,400,key+' 应拒绝');
  }
  const old=await call('/notes',{entry:id,start:0,end:2,body:'旧选区'});assert.equal(old.status,201);
  const legacy=await call('/notes',{entry:id,start:0,end:0,body:'旧语音留言'});assert.equal(legacy.status,201);
  const whole=await call('/notes',{entry:id,start:0,end:8,body:'跨到换行末尾的留言'});assert.equal(whole.status,201);
  const incoming=await call('/notes',{entry:id,start:0,end:0,target:'block',block_key:'photo:0',body:'对方最新照片留言',stamp:new Date(Date.now()+60000).toISOString()},a);
  assert.equal(incoming.status,201);
  const data=(await call('/entries/'+id)).body;
  assert.equal(data.notes.length,9);assert.equal(data.notes.filter(n=>n.block_key==='voice:0').length,1);assert.equal(data.notes.filter(n=>n.block_key==='voice:1').length,1);
  assert.equal(data.notes.filter(n=>n.author==='A'&&!n.seen_at).length,4,'对方新留言应逐条未读');
  assert.equal((await call('/notes/seen',{ids:[old.body.note.id]},a)).body.seen,0,'作者不能标记自己的留言');
  const dateRow=(await call('/date/'+id,undefined,b)).body.entries.find(v=>v.id===id);
  assert.equal(dateRow.unread_count,4);assert.equal(dateRow.entry_unread,true,'新日记与留言应分别计未读');
  assert.equal((await call('/entries',undefined,b)).body.unread.find(v=>v.date==='2026-12-24')?.count,5,'日期层只合并显示新日记与新留言总数');
  assert.equal((await call('/entries/seen',{id},a)).body.seen,0,'作者不能把自己日记标记为已读');
  assert.equal(data.notes.find(n=>n.body==='旧选区').target,'text');
  assert.ok((await call('/export')).body.notes.some(n=>n.block_key==='voice:1'),'备份应保留块标识');
  browser=cp.spawn(edge,['--headless=new','--disable-gpu','--no-first-run','--no-default-browser-check','--disable-extensions','--remote-debugging-port='+debugPort(),'--user-data-dir='+path.join(tmp,'edge'),'about:blank'],{stdio:'ignore'});
  const match=browser.spawnargs.find(v=>v.startsWith('--remote-debugging-port=')),debug=Number(match.split('=')[1]);
  const target=await wait(async()=>{try{return (await(await fetch('http://127.0.0.1:'+debug+'/json')).json()).find(v=>v.type==='page')}catch{return null}},'浏览器');
  ws=new WebSocket(target.webSocketDebuggerUrl);await new Promise((resolve,reject)=>{ws.onopen=resolve;ws.onerror=reject});
  let seq=0;const pending=new Map();ws.onmessage=event=>{const m=JSON.parse(event.data),p=pending.get(m.id);if(!p)return;pending.delete(m.id);m.error?p.reject(Error(m.error.message)):p.resolve(m.result)};
  const send=(method,params={})=>new Promise((resolve,reject)=>{const id=++seq;pending.set(id,{resolve,reject});ws.send(JSON.stringify({id,method,params}))});
  const evaluate=async source=>{const r=await send('Runtime.evaluate',{expression:'(async()=>{'+source+'})()',awaitPromise:true,returnByValue:true});if(r.exceptionDetails)throw Error(r.exceptionDetails.exception?.description||r.exceptionDetails.text);return r.result.value};
  await send('Page.enable');await send('Runtime.enable');await send('Emulation.setDeviceMetricsOverride',{width:390,height:844,deviceScaleFactor:2,mobile:true});await send('Page.navigate',{url:base+'/'});
  await wait(()=>evaluate("return !!document.querySelector('#login form')"),'登录页');
  const ui=await evaluate(`document.querySelector('#account').value='茜茜';document.querySelector('#password').value=${JSON.stringify(accounts.B)};document.querySelector('#login form button.primary').click();
    for(let i=0;i<80&&!document.querySelector('#home');i++)await new Promise(r=>setTimeout(r,100));
    await act('read:${id}');
    for(let i=0;i<80&&(!document.querySelector('#reader')||document.querySelector('#reader').hidden);i++)await new Promise(r=>setTimeout(r,100));
    const reader=document.querySelector('#reader'),scroll=reader.querySelector('.scroll');scroll.scrollTop=120;
    const order=[...reader.querySelectorAll('#text>p,#text>.segment-audio,#text>.photo-block')].map(el=>el.classList.contains('segment-audio')?'voice':el.classList.contains('photo-block')?'photo':'text');
    const marks=[...reader.querySelectorAll('.block-note-mark')].map(el=>el.dataset.action);
    const photoUnread=reader.querySelector('[data-action="blockThread:photo:0"]').classList.contains('has-unread');
    const ownVoiceUnread=reader.querySelector('[data-action="blockThread:voice:1"]').classList.contains('has-unread');
    const before=scroll.scrollTop;reader.querySelector('[data-action="blockThread:voice:1"]').click();
    for(let i=0;i<40&&document.querySelector('#thread').hidden;i++)await new Promise(r=>setTimeout(r,100));
    const shown=document.querySelector('#msgs').textContent;
    document.querySelector('#thread [data-action=backThread]').click();
    const after=scroll.scrollTop;
    reader.querySelector('[data-action=legacyThread]').click();
    for(let i=0;i<40&&document.querySelector('#thread').hidden;i++)await new Promise(r=>setTimeout(r,100));
    const legacy={text:document.querySelector('#msgs').textContent,composer:!!document.querySelector('#thread #reply')};
    for(let i=0;i<40&&reader.querySelector('[data-action=legacyThread]').classList.contains('has-unread');i++)await new Promise(r=>setTimeout(r,100));
    document.querySelector('#thread [data-action=backThread]').click();
    return {order,marks,photoUnread,ownVoiceUnread,shown,before,after,legacy,whole:!!reader.querySelector('[data-action="bubble:0:8"]'),hasOverview:!!reader.querySelector('[data-action=list]'),overflow:document.documentElement.scrollWidth-innerWidth,
      markHeight:reader.querySelector('.block-note-mark').getBoundingClientRect().height};`);
  assert.deepEqual(ui.order,['text','voice','photo','text','voice']);
  assert.deepEqual(ui.marks,keys.map(k=>'blockThread:'+k));
  assert.equal(ui.photoUnread,true);assert.equal(ui.ownVoiceUnread,false,'自己写的留言不应标未读');
  assert.match(ui.shown,/第 4 处/);assert.doesNotMatch(ui.shown,/第 1 处|旧语音留言/);
  assert.match(ui.legacy.text,/旧语音留言/);assert.equal(ui.legacy.composer,true,'旧留言仍可接着写');
  assert.equal(ui.whole,true,'结束在换行处的旧留言仍可从原文进入');
  assert.equal(ui.hasOverview,false,'不再保留重复的全部留言入口');
  assert.equal(ui.after,ui.before,'收起后应回到原文位置');assert.ok(ui.overflow<=0,'手机不应横向溢出');assert.ok(ui.markHeight<=32,'留言标识应紧凑');
  assert.equal((await call('/date/'+id,undefined,b)).body.entries.find(v=>v.id===id).entry_unread,false,'打开原文后才清新日记提示');
  const dateJump=await evaluate(`await act('date:${id}');
    const day=document.querySelector('#datePage'),scroll=day.querySelector('.scroll');scroll.scrollTop=80;const before=scroll.scrollTop;
    const beforeUnread=day.querySelector('.entry-unread-count')?.textContent;
    day.querySelector('.entry-replies').click();
    for(let i=0;i<40&&document.querySelector('#reader').hidden;i++)await new Promise(r=>setTimeout(r,100));
    const readerOpen=!document.querySelector('#reader').hidden,threadClosed=document.querySelector('#thread').hidden;
    const stillUnread=document.querySelector('#reader [data-action="blockThread:photo:0"]').classList.contains('has-unread');
    document.querySelector('#reader [data-action="blockThread:photo:0"]').click();
    for(let i=0;i<40&&document.querySelector('#thread').hidden;i++)await new Promise(r=>setTimeout(r,100));
    const reply=document.querySelector('#msgs').textContent,photo=!!document.querySelector('#thread .photo-quote img');
    for(let i=0;i<40&&document.querySelector('#reader [data-action="blockThread:photo:0"]').classList.contains('has-unread');i++)await new Promise(r=>setTimeout(r,100));
    document.querySelector('#thread [data-action=backThread]').click();
    const afterUnread=day.querySelector('.entry-unread-count')?.textContent;
    await act('readerBack');
    return {beforeUnread,readerOpen,threadClosed,stillUnread,reply,photo,afterUnread,backToDate:!day.hidden,kept:scroll.scrollTop===before};`);
  assert.match(dateJump.reply,/对方最新照片留言/);
  assert.deepEqual({beforeUnread:dateJump.beforeUnread,readerOpen:dateJump.readerOpen,threadClosed:dateJump.threadClosed,stillUnread:dateJump.stillUnread,photo:dateJump.photo,afterUnread:dateJump.afterUnread,backToDate:dateJump.backToDate,kept:dateJump.kept},
    {beforeUnread:'3',readerOpen:true,threadClosed:true,stillUnread:true,photo:true,afterUnread:'2',backToDate:true,kept:true},'当天列表在每篇旁提示未读；打开具体对话才清除这一处');
  const bSecondDevice=await login('茜茜');
  const secondFeed=(await call('/entries',undefined,bSecondDevice)).body;
  assert.equal(secondFeed.unread.find(v=>v.date==='2026-12-24')?.count,2,'另一设备应读到同一账户的未读状态');
  assert.equal((await call('/date/'+id,undefined,bSecondDevice)).body.entries.find(v=>v.id===id).entry_unread,false,'打开原文后另一设备也应看到日记已读');
  assert.equal((await call('/notes/seen',{ids:[incoming.body.note.id]},bSecondDevice)).body.seen,0,'重复标记应保持幂等');
  await send('Emulation.setDeviceMetricsOverride',{width:320,height:700,deviceScaleFactor:2,mobile:true});
  const narrow=await evaluate(`await home();return {badge:document.querySelector('#home .date-link .unread-count')?.textContent,
    overflow:document.documentElement.scrollWidth-innerWidth};`);
  assert.equal(narrow.badge,'2');assert.ok(narrow.overflow<=0,'320px 未读提示不应造成横向溢出');
  await send('Emulation.setDeviceMetricsOverride',{width:390,height:844,deviceScaleFactor:2,mobile:true});
  if(process.env.BLOCK_NOTES_CAPTURE){
    const folder=process.env.BLOCK_NOTES_CAPTURE;fs.mkdirSync(folder,{recursive:true});
    await evaluate(`await act('read:${id}');return true`);
    fs.writeFileSync(path.join(folder,'reader.png'),Buffer.from((await send('Page.captureScreenshot',{format:'png'})).data,'base64'));
    await evaluate(`await act('date:${id}');await act('dayRead:${id}');document.querySelector('#reader [data-action="blockThread:photo:0"]').click();return true`);
    await sleep(350);
    fs.writeFileSync(path.join(folder,'direct-reply.png'),Buffer.from((await send('Page.captureScreenshot',{format:'png'})).data,'base64'));
  }
  console.log('OK: 三类内容定位、旧选区、重试、备份、390px 未读提示与按对话已读');
}
main().catch(e=>{console.error('FAIL',e);process.exitCode=1}).finally(async()=>{try{ws?.close()}catch{}killTree(browser);server?.kill();await waitForExit(browser);await waitForExit(server);try{fs.rmSync(tmp,{recursive:true,force:true})}catch{}});
