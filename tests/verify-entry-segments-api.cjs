// 内容片段数据层验证：本地 SQLite 隔离库 + 云端 REST/Storage 模拟 + 迁移脚本静态审查。
// 不触碰 .private/journal.sqlite，不执行线上 SQL，不上传任何真实媒体。
const fs=require('node:fs'),os=require('node:os'),path=require('node:path'),cp=require('node:child_process'),vm=require('node:vm'),assert=require('node:assert/strict');
const root=path.resolve(__dirname,'..');
const jsonResponse=(status,body)=>new Response(JSON.stringify(body),{status,headers:{'Content-Type':'application/json'}});
const uid='11111111-1111-1111-1111-111111111111';
const stamp='2026-12-23T12:00:00.000Z';
const audio='data:audio/webm;base64,'+Buffer.from('audio-one').toString('base64');
const jpeg='data:image/jpeg;base64,'+Buffer.from('jpeg-one').toString('base64');

function checkMigration(){
  const sql=fs.readFileSync(path.join(root,'cloud','entry-segments.sql'),'utf8');
  assert.match(sql,/^begin;/m);assert.match(sql,/^commit;/m);
  assert.match(sql,/alter table public\.entries add column if not exists segments jsonb not null default '\[\]'::jsonb/);
  assert.match(sql,/create or replace function public\.valid_entry_segments/);
  assert.match(sql,/entries_segments_check/);
  assert.match(sql,/jsonb_array_length\(segments\)\s*>\s*0/,'纯片段日记的 body 约束应放宽');
  assert.match(sql,/drop policy if exists write_entries/);
  assert.match(sql,/coalesce\(s\.value->>'kind','voice'\)='voice'/,'写入策略只校验语音片段路径归属');
  assert.match(sql,/drop policy if exists cleanup_voices on storage\.objects/);
  assert.match(sql,/create policy cleanup_voices on storage\.objects for delete/);
  assert.match(sql,/jsonb_array_elements\(coalesce\(parts,'\[\]'::jsonb\)\)/,'纯语音片段日记应仍能 0/0 回应');
  assert.match(sql,/to_jsonb\(new\)/,'校验函数应兼容 photo-notes.sql 尚未执行的情况');
  assert.match(sql,/public\.my_slot\(\) is not null/,'清理策略应限授权成员');
  assert.match(sql,/to_jsonb\(e\)->'segments'/,'清理策略应检查日记片段引用');
  assert.match(sql,/e\.audio_path=name/,'清理策略应检查旧单段语音引用');
  assert.match(sql,/n\.audio_path=name/,'清理策略应检查批注语音引用');
  assert.match(sql,/最后执行/);assert.match(sql,/再重跑本文件以恢复兼容函数/);
  assert.match(sql,/-- 回退/);
  assert.match(sql,/entry-segments-rollback\.sql/,'文件头应指向可直接执行的回退脚本');
  const rollback=fs.readFileSync(path.join(root,'cloud','entry-segments-rollback.sql'),'utf8');
  assert.match(rollback,/^begin;/m);assert.match(rollback,/^commit;/m);
  assert.match(rollback,/create or replace function public\.validate_note_range\(\) returns trigger/);
  assert.match(rollback,/jsonb_array_length\(segments\)>0/,'回退脚本应含阻止回退的空正文记录检查');
  assert.match(rollback,/drop column if exists segments/,'回退脚本应删除片段列');
  assert.match(rollback,/to_jsonb\(new\)/,'回退脚本应含完整的函数恢复体');
  console.log('OK: 迁移脚本结构、RLS/Storage 策略、执行顺序与完整回退脚本');
}

async function verifyCloud(){
  const url='https://example.supabase.co',inserted=[],uploads=[],deletes=[],calls=[];
  let conflictOn='',insertStatus=201;
  const entries=[{id:7,author:'A',stamp,body:'第一段文字\n第二段文字',photo:null,photo_at:5,audio_path:null,audio_seconds:null,
    segments:[{kind:'voice',position:5,path:uid+'/c-0.webm',seconds:2},
      {kind:'photo',position:5},{kind:'voice',position:11,path:uid+'/c-2.webm',seconds:4}]},
    {id:8,author:'A',stamp,body:'旧的语音日记',photo:null,photo_at:null,audio_path:uid+'/old.webm',audio_seconds:9,segments:[]}];
  const store=new Map([['journal-auth-'+url,JSON.stringify({user:{id:uid},access_token:'tok',refresh_token:'ref',expires_at:Math.floor(Date.now()/1000)+3600})]]);
  const fakeFetch=async(input,options={})=>{
    const target=typeof input==='string'?input:input.url;calls.push({url:target,method:options.method});
    if(target.startsWith('data:'))return fetch(target);
    if(target.includes('/rest/v1/members?'))return jsonResponse(200,[{slot:'A'}]);
    if(target.includes('&limit=0'))return jsonResponse(200,[]);
    if(target.includes('/storage/v1/object/sign/'))return jsonResponse(200,{signedURL:'/object/sign/ok?token=1'});
    if(target.includes('/storage/v1/object/voices/')&&options.method==='POST'){
      const p=target.split('/storage/v1/object/voices/')[1];
      uploads.push(p);
      if(p===conflictOn)return jsonResponse(409,{statusCode:'409',message:'Duplicate'});
      return jsonResponse(200,{});
    }
    if(target.includes('/storage/v1/object/voices/')&&options.method==='DELETE'){deletes.push(target.split('/object/voices/')[1]);return jsonResponse(200,{})} 
    if(target.includes('/storage/v1/object/photos/')&&options.method==='POST')return jsonResponse(200,{});
    if(target.endsWith('/rest/v1/entries')&&options.method==='POST'){
      const row=JSON.parse(options.body);inserted.push(row);return jsonResponse(insertStatus,[{id:90,...row}]);
    }
    if(target.includes('/rest/v1/notes?'))return jsonResponse(200,[]);
    if(target.includes('/rest/v1/additions?'))return jsonResponse(200,[]);
    if(target.includes('/rest/v1/entries?')){
      if(target.includes('stamp=eq.'))return jsonResponse(200,inserted.filter(r=>r.stamp===stamp).map((r,i)=>({id:90+i,...r})));
      if(target.includes('id=eq.7'))return jsonResponse(200,[entries[0]]);
      if(target.includes('id=eq.8'))return jsonResponse(200,[entries[1]]);
      if(target.includes('select=id,stamp&order'))return jsonResponse(200,entries.map(e=>({id:e.id,stamp:e.stamp})));
      if(target.includes('author=eq.'))return jsonResponse(200,[]);
      if(target.includes('stamp=gte.'))return jsonResponse(200,entries);
      if(target.includes('select=segments'))return jsonResponse(200,entries.map(e=>({segments:e.segments})));
      return jsonResponse(200,entries);
    }
    return jsonResponse(404,{message:'unexpected '+target});
  };
  const sandbox={window:{journalCloud:{url,key:'pub',accounts:{}}},
    sessionStorage:{getItem:k=>store.get(k)??null,setItem:(k,v)=>store.set(k,v),removeItem:k=>store.delete(k)},
    fetch:fakeFetch,crypto,AbortSignal,URL,console,
    FileReader:class{readAsDataURL(){this.result='data:audio/webm;base64,QkFC';this.onload?.()}}};
  vm.createContext(sandbox);vm.runInContext(fs.readFileSync(path.join(root,'site','cloud.js'),'utf8'),sandbox);
  // 把 vm 侧返回值转成宿主侧普通对象，避免跨 realm 的原型差异影响断言。
  const api=async(...args)=>JSON.parse(JSON.stringify(await sandbox.window.cloudApi(...args)));
  const feed=await api('/entries');
  assert.equal(feed.segmentsReady,true,'应探测到片段列');
  assert.ok(calls.some(c=>c.url.includes('select=segments&limit=0')),'应做字段探测');

  const clientId='cccccccc-cccc-cccc-cccc-cccccccccccc',meta={clientId,stamp};
  const segments=[{kind:'voice',position:5,audio,audio_seconds:2},
    {kind:'photo',position:5},{kind:'voice',position:11,audio,audio_seconds:4}];
  const result=await api('/entries',{body:'第一段文字\n第二段文字',photo:jpeg,photoAt:5,segments,...meta});
  assert.equal(result.id,90);
  assert.deepEqual(uploads,[uid+'/'+clientId+'-0.webm',uid+'/'+clientId+'-2.webm'],'每段语音独立路径，不互相覆盖');
  assert.deepEqual(inserted[0].segments,[
    {kind:'voice',position:5,path:uid+'/'+clientId+'-0.webm',seconds:2},
    {kind:'photo',position:5},
    {kind:'voice',position:11,path:uid+'/'+clientId+'-2.webm',seconds:4}],'片段按创作顺序写入');
  assert.equal(inserted[0].audio_path,undefined,'片段日记不应再写单段 audio_path');

  // 同 clientId/stamp 重试走幂等分支，不重复上传或插入。
  await api('/entries',{body:'第一段文字\n第二段文字',photo:jpeg,photoAt:5,segments,...meta});
  assert.equal(inserted.length,1,'重试不得重复发布');assert.equal(uploads.length,2,'重试不得重复上传');

  const detail=await api('/entries/7');
  assert.deepEqual(detail.entry.segments.map(s=>s.kind),['voice','photo','voice']);
  assert.deepEqual(detail.entry.segments.filter(s=>s.kind==='voice').map(s=>s.index),[0,1]);
  assert.ok(detail.entry.segments.filter(s=>s.kind==='voice').every(s=>s.audio),'两账号打开即可播放');
  const legacy=await api('/entries/8');
  assert.deepEqual(legacy.entry.segments.map(s=>({kind:s.kind,legacy:s.legacy})),[{kind:'voice',legacy:true}],'旧日记折叠为文末兼容片段');

  const date=await api('/date/7?from=2026-12-23T00:00:00.000Z&to=2026-12-24T00:00:00.000Z');
  assert.deepEqual(date.entries[0].voice_segments.map(s=>s.index),[0,1],'日期页语音顺序与全文一致');
  assert.deepEqual(date.entries[0].segments.map(s=>s.kind),['voice','photo','voice'],'日期页应带有序片段');
  assert.deepEqual(date.entries[0].blocks.map(b=>b.kind),['text','voice','photo','text','voice'],'日期页文字/照片/语音块按创作顺序');
  const v1=await api('/entry-voice/7/1');assert.equal(v1.audio_seconds,4);

  const backup=await api('/export');
  const exported=backup.entries.find(e=>e.id===7);
  assert.deepEqual(exported.segments.map(s=>s.kind),['voice','photo','voice'],'完整备份顺序一致');
  assert.ok(exported.segments.filter(s=>s.kind==='voice').every(s=>!!s.audio),'备份应含每段音频');

  // 409 复用同名对象：本请求不得清理它；随后 4xx 只清理自传且未被片段引用的孤儿。
  conflictOn=uid+'/dddddddd-dddd-dddd-dddd-dddddddddddd-0.webm';insertStatus=400;
  const retrySegments=[{kind:'voice',position:0,audio,audio_seconds:2}];
  await assert.rejects(()=>api('/entries',{body:'冲突重试',segments:retrySegments,
    clientId:'dddddddd-dddd-dddd-dddd-dddddddddddd',stamp}),/.*/);
  assert.equal(deletes.includes(conflictOn),false,'409 复用的对象不能被本请求删除');
  console.log('OK: 云端片段探测、多段上传不覆盖、幂等重试、日期/全文/导出顺序、旧日记兼容与 409 清理边界');

  // 迁移未执行：探测失败时降级，不查询可选列，也不允许发多段。
  const sandbox2={window:{journalCloud:{url,key:'pub',accounts:{}}},
    sessionStorage:{getItem:k=>k==='journal-auth-'+url?JSON.stringify({user:{id:uid},access_token:'tok',refresh_token:'ref',expires_at:Math.floor(Date.now()/1000)+3600}):null,setItem(){},removeItem(){}},
    fetch:async(input)=>{const t=typeof input==='string'?input:input.url;
      if(t.includes('/rest/v1/members?'))return jsonResponse(200,[{slot:'A'}]);
      if(t.includes('select=segments&limit=0'))return jsonResponse(400,{code:'42703',message:'column entries.segments does not exist'});
      if(t.includes('&limit=0'))return jsonResponse(200,[]);
      if(t.includes('/rest/v1/notes?'))return jsonResponse(200,[]);
      if(t.includes('/rest/v1/entries?'))return jsonResponse(200,[]);
      return jsonResponse(404,{message:'unexpected '+t})},
    crypto,AbortSignal,URL,console};
  vm.createContext(sandbox2);vm.runInContext(fs.readFileSync(path.join(root,'site','cloud.js'),'utf8'),sandbox2);
  const cold=await sandbox2.window.cloudApi('/entries');
  assert.equal(cold.segmentsReady,false,'迁移未执行应降级');
  await assert.rejects(()=>sandbox2.window.cloudApi('/entries',{body:'x',segments:retrySegments}),/云端尚未启用多段语音/);
  console.log('OK: 迁移未执行时自动降级为单段语音，不谎称启用');
}

async function verifyLocal(){
  const tmp=fs.mkdtempSync(path.join(os.tmpdir(),'he-ni-segments-api-'));
  for(const f of ['server.cjs','seed.cjs','photo-samples.cjs'])fs.copyFileSync(path.join(root,f),path.join(tmp,f));
  fs.mkdirSync(path.join(tmp,'site'),{recursive:true});
  for(const f of ['app.js','app.bundle.js','cloud.js','config.js','drafts.js','experience.css','index.html','player.js','ui.js','voice.js'])
    fs.copyFileSync(path.join(root,'site',f),path.join(tmp,'site',f));
  const port=4231,base='http://127.0.0.1:'+port;
  const server=cp.spawn(process.execPath,[path.join(tmp,'server.cjs')],{env:{...process.env,JOURNAL_PORT:String(port),JOURNAL_HOST:'127.0.0.1'},stdio:'ignore'});
  const sleep=ms=>new Promise(r=>setTimeout(r,ms));
  try{
    for(let i=0;i<60;i++){try{if((await fetch(base+'/')).ok)break}catch{}await sleep(100)}
    const accounts=JSON.parse(fs.readFileSync(path.join(tmp,'.private','accounts.json'),'utf8'));
    const login=async id=>{const r=await fetch(base+'/login',{method:'POST',headers:{'Content-Type':'application/json',origin:base},body:JSON.stringify({id,password:accounts[id==='练习'?'A':'B']})});return 'session='+r.headers.get('set-cookie').match(/session=([\w-]+)/)[1]};
    const cookie=await login('练习'),other=await login('茜茜');
    const call=async(p,data,who=cookie)=>{const r=await fetch(base+p,data===undefined?{headers:{cookie:who}}:{method:'POST',headers:{'Content-Type':'application/json',cookie:who,origin:base},body:JSON.stringify(data)});return {status:r.status,body:await r.json()}};
    const feedBefore=await call('/entries');
    assert.equal(feedBefore.body.segmentsReady,true);
    const before=feedBefore.body.archive.length;
    const meta={clientId:'aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa',stamp:'2026-12-23T12:30:00.000Z'};
    const segments=[{kind:'voice',position:5,audio,audio_seconds:3},{kind:'photo',position:5},
      {kind:'voice',position:11,audio,audio_seconds:4}];
    let r=await call('/entries',{body:'第一段文字\n第二段文字',photo:jpeg,photoAt:5,segments,...meta});
    assert.equal(r.status,201,JSON.stringify(r.body));const id=r.body.id;
    const detail=(await call('/entries/'+id)).body.entry;
    assert.deepEqual(detail.segments.map(s=>s.kind),['voice','photo','voice']);
    assert.deepEqual(detail.segments.filter(s=>s.kind==='voice').map(s=>s.index),[0,1]);
    assert.equal((await call('/entries/'+id,undefined,other)).body.entry.segments.length,3,'另一账号应能读取片段');
    assert.equal((await call('/entry-voice/'+id+'/1',undefined,other)).body.audio_seconds,4,'另一账号应能取第二段语音');
    const date=(await call('/date/'+id)).body.entries.find(v=>v.id===id);
    assert.deepEqual(date.voice_segments.map(s=>s.index),[0,1]);
    assert.deepEqual(date.segments.map(s=>s.kind),['voice','photo','voice'],'日期页应带有序片段');
    assert.deepEqual(date.blocks.map(b=>b.kind),['text','voice','photo','text','voice'],'日期页文字/照片/语音块按创作顺序');
    assert.deepEqual((await call('/export')).body.entries.find(v=>v.id===id).segments.map(s=>s.kind),['voice','photo','voice']);
    assert.equal((await call('/entries',{body:'第一段文字\n第二段文字',photo:jpeg,photoAt:5,segments,...meta})).body.id,id,'重试不得重复发布');
    // 非法片段不得写入，也不影响既有日记。
    for(const bad of [{kind:'voice',position:9999,audio,audio_seconds:3},{kind:'other',position:0}]){
      const q=await call('/entries',{body:'第一段文字\n第二段文字',segments:[bad],clientId:'bbbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbbb',stamp:'2026-12-23T12:40:00.000Z'});
      assert.equal(q.status,400,'非法片段应被拒绝: '+JSON.stringify(q.body));
    }
    assert.equal((await call('/entries')).body.archive.length,before+1,'旧日记仍在，且非法片段未生成新日记');
    console.log('OK: 本地片段顺序、两账号播放、日期/导出、幂等与非法片段拒绝');
  }finally{server.kill();await new Promise(r=>setTimeout(r,200));try{fs.rmSync(tmp,{recursive:true,force:true})}catch{}}
}

(async()=>{await verifyLocal();checkMigration();await verifyCloud()})().catch(e=>{console.error('FAIL',e);process.exitCode=1});
