// 云端草稿：本地 SQLite API、云端 Supabase REST 模拟与权限/失败/重试语义。
// 全部在隔离临时目录与内存模拟中进行，不触碰 .private/journal.sqlite 与线上数据。
const fs=require('node:fs'),os=require('node:os'),path=require('node:path'),cp=require('node:child_process'),vm=require('node:vm'),assert=require('node:assert/strict');
const root=path.resolve(__dirname,'..');
const jsonResponse=(status,body)=>new Response(JSON.stringify(body),{status,headers:{'Content-Type':'application/json'}});
const AUDIO='data:audio/webm;base64,'+Buffer.from('0123456789abcdef').toString('base64');
const PHOTO='data:image/jpeg;base64,'+Buffer.from('fake-jpeg-bytes').toString('base64');
const stamp='2026-12-23T10:00:00.000Z';
const uidA='11111111-1111-1111-1111-111111111111',uidB='22222222-2222-2222-2222-222222222222';
const clientId='aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa';

function dataResponse(input){
  const [head,payload]=input.split(','),mime=head.slice(5).split(';')[0];
  return new Response(Buffer.from(payload,'base64'),{status:200,headers:{'Content-Type':mime}});
}

async function verifyLocal(){
  const tmp=fs.mkdtempSync(path.join(os.tmpdir(),'he-ni-drafts-api-'));
  for(const f of ['server.cjs','seed.cjs','photo-samples.cjs'])fs.copyFileSync(path.join(root,f),path.join(tmp,f));
  fs.mkdirSync(path.join(tmp,'site/vendor'),{recursive:true});
  fs.copyFileSync(path.join(root,'site/vendor/pdf-lib.min.js'),path.join(tmp,'site/vendor/pdf-lib.min.js'));
  for(const f of fs.readdirSync(path.join(root,'site'))){const src=path.join(root,'site',f);if(fs.statSync(src).isFile())fs.copyFileSync(src,path.join(tmp,'site',f))}
  const port=4291,base='http://127.0.0.1:'+port;
  const server=cp.spawn(process.execPath,[path.join(tmp,'server.cjs')],{env:{...process.env,JOURNAL_PORT:String(port),JOURNAL_HOST:'127.0.0.1'},stdio:'ignore'});
  const sleep=ms=>new Promise(r=>setTimeout(r,ms));
  try{
    for(let i=0;i<80;i++){try{if((await fetch(base+'/')).ok)break}catch{}await sleep(100)}
    const accounts=JSON.parse(fs.readFileSync(path.join(tmp,'.private','accounts.json'),'utf8'));
    const login=async id=>{
      const r=await fetch(base+'/login',{method:'POST',headers:{'Content-Type':'application/json',Origin:base},
        body:JSON.stringify({id,password:id==='练习'?accounts.A:accounts.B})});
      assert.equal(r.status,200);return 'session='+r.headers.get('set-cookie').match(/session=([\w-]+)/)[1];
    };
    const cookieA=await login('练习'),cookieB=await login('茜茜');
    const call=async(cookie,p,data)=>{
      const r=await fetch(base+p,data===undefined?{headers:{cookie}}:{method:'POST',headers:{'Content-Type':'application/json',Origin:base,cookie},body:JSON.stringify(data)});
      let body={};try{body=await r.json()}catch{}
      return {status:r.status,body};
    };
    const feedA=await call(cookieA,'/entries');
    assert.equal(feedA.body.draftReady,true,'本地端应声明草稿可用');
    const entriesBefore=feedA.body.archive.length;
    const firstId=feedA.body.archive[0].id;
    const first=await call(cookieA,'/entries/'+firstId);
    const notesBefore=first.body.notes.length;

    // 1. 保存草稿：未发布内容不进 entries/notes；仅本人可见。
    const meta={clientId,stamp},payload={kind:'entry',body:'云端草稿正文',photo:PHOTO,photoAt:5,audio:AUDIO,audio_seconds:3,...meta};
    let r=await call(cookieA,'/drafts',payload);
    assert.equal(r.status,201);const draftId=r.body.draft.id;
    assert.equal(r.body.draft.photo_position,5);
    assert.equal(r.body.draft.audio_seconds,3);
    assert.equal((await call(cookieA,'/drafts')).body.drafts.length,1);
    assert.equal((await call(cookieB,'/drafts')).body.drafts.length,0,'另一账户不得看到草稿');
    const backup=(await call(cookieA,'/export')).body;
    assert.equal(backup.drafts?.length,1,'完整备份应包含本人草稿');
    assert.equal(backup.drafts[0].body,'云端草稿正文');
    assert.equal((await call(cookieA,'/entries')).body.archive.length,entriesBefore,'保存草稿不得写入 entries');
    assert.equal((await call(cookieA,'/entries/'+firstId)).body.notes.length,notesBefore,'保存草稿不得写入 notes');

    // 2. 同 clientId 重复保存不产生第二条；他人不能删除本人草稿。
    r=await call(cookieA,'/drafts',payload);
    assert.equal(r.body.draft.id,draftId);
    assert.equal((await call(cookieA,'/drafts')).body.drafts.length,1);
    r=await call(cookieB,'/drafts/delete',{id:draftId});
    assert.equal(r.status,404,'他人删除应失败');
    assert.equal((await call(cookieA,'/drafts')).body.drafts.length,1);

    // 3. 发布失败（照片格式错误）保留草稿；用相同 clientId 重试成功且只产生一条。
    r=await call(cookieA,'/entries',{body:'云端草稿正文',photo:'bad',photoAt:5,audio:AUDIO,audio_seconds:3,draftId,...meta});
    assert.equal(r.status,400);
    assert.equal((await call(cookieA,'/drafts')).body.drafts.length,1,'发布失败保留草稿');
    assert.equal((await call(cookieA,'/entries')).body.archive.length,entriesBefore);
    r=await call(cookieA,'/entries',{body:'云端草稿正文',photo:PHOTO,photoAt:5,audio:AUDIO,audio_seconds:3,draftId,...meta});
    assert.equal(r.status,201);
    assert.equal((await call(cookieA,'/drafts')).body.drafts.length,0,'发布成功后才删除草稿');
    assert.equal((await call(cookieA,'/entries')).body.archive.length,entriesBefore+1);
    const publishedId=r.body.id;
    r=await call(cookieA,'/entries',{body:'云端草稿正文',photo:PHOTO,photoAt:5,audio:AUDIO,audio_seconds:3,draftId,...meta});
    assert.equal(r.body.id,publishedId,'重试应返回同一条');
    assert.equal((await call(cookieA,'/entries')).body.archive.length,entriesBefore+1,'重试不得重复生成日记');

    // 4. 照片回应草稿保留 target='photo' 与 photo_at。
    const photoEntry=(await call(cookieA,'/entries/'+publishedId)).body.entry;
    assert.ok(photoEntry.photo,'发布应带上照片');
    const photoAt=photoEntry.photo_at??0;
    const noteMeta={clientId:'bbbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbbb',stamp};
    r=await call(cookieA,'/drafts',{kind:'note',entry:publishedId,start:0,end:0,target:'photo',photo_at:photoAt,
      body:'照片回应草稿',audio:AUDIO,audio_seconds:2,...noteMeta});
    assert.equal(r.status,201);const noteDraftId=r.body.draft.id;
    assert.equal(r.body.draft.target,'photo');assert.equal(r.body.draft.photo_at,photoAt);
    assert.equal(r.body.draft.start,0);assert.equal(r.body.draft.end,0);
    assert.equal((await call(cookieB,'/drafts')).body.drafts.length,0);
    r=await call(cookieA,'/notes',{entry:publishedId,start:0,end:0,target:'photo',photo_at:photoAt,
      body:'照片回应草稿',audio:AUDIO,audio_seconds:2,draftId:noteDraftId,...noteMeta});
    assert.equal(r.status,201);
    assert.equal(r.body.note.target,'photo');assert.equal(r.body.note.photo_at,photoAt);
    assert.equal((await call(cookieA,'/drafts')).body.drafts.length,0);
    assert.equal((await call(cookieA,'/entries/'+publishedId)).body.notes.length,1);
    await call(cookieA,'/notes',{entry:publishedId,start:0,end:0,target:'photo',photo_at:photoAt,
      body:'照片回应草稿',audio:AUDIO,audio_seconds:2,draftId:noteDraftId,...noteMeta});
    assert.equal((await call(cookieA,'/entries/'+publishedId)).body.notes.length,1,'回应重试不重复');

    // 5. 删除只删本人草稿。
    const mine=await call(cookieA,'/drafts',{kind:'entry',body:'A 的草稿',...meta,clientId:'cccccccc-cccc-cccc-cccc-cccccccccccc'});
    const theirs=await call(cookieB,'/drafts',{kind:'entry',body:'B 的草稿',...meta,clientId:'dddddddd-dddd-dddd-dddd-dddddddddddd'});
    r=await call(cookieA,'/drafts/delete',{id:theirs.body.draft.id});assert.equal(r.status,404);
    assert.equal((await call(cookieB,'/drafts')).body.drafts.length,1);
    await call(cookieA,'/drafts/delete',{id:mine.body.draft.id});
    assert.equal((await call(cookieA,'/drafts')).body.drafts.length,0);
    assert.equal((await call(cookieB,'/drafts')).body.drafts.length,1);
    console.log('OK 本地: 两账户隔离 / 旧数据不受影响 / 失败保留 / 重试不重复 / 只删本人 / 照片回应目标');
  }finally{server.kill();await new Promise(r=>setTimeout(r,150));fs.rmSync(tmp,{recursive:true,force:true})}
}

async function verifyCloud(){
  const url='https://example.supabase.co',calls=[];
  const state={drafts:[],entries:[{id:1,author:'B',stamp,body:'旧日记',photo:uidB+'/1.jpg',photo_at:3,audio_path:null}],
    notes:[],objects:new Map(),nextDraft:100,nextEntry:50,nextNote:60,failUpload:false,failPublish:false};
  const ownerOf=token=>token==='tokA'?uidA:uidB,slotOf=token=>token==='tokA'?'A':'B';
  const fakeFetch=async(input,options={})=>{
    const target=typeof input==='string'?input:input.url,method=options.method||'GET';
    if(target.startsWith('data:'))return dataResponse(target);
    calls.push({target,method});
    const token=(options.headers?.Authorization||'').replace('Bearer ','')||'tokA';
    const owner=ownerOf(token),slot=slotOf(token);
    if(target.includes('/rest/v1/members?'))return jsonResponse(200,[{slot}]);
    if(target.includes('/rest/v1/entries?')&&target.includes('select=id,stamp'))return jsonResponse(200,[{id:1,stamp}]);
    if(target.includes('/rest/v1/entries?')&&target.includes('stamp=eq.'))return jsonResponse(200,state.entries.filter(e=>e.stamp===stamp));
    if(target.includes('/rest/v1/entries?')&&target.includes('author=eq.'))return jsonResponse(200,[]);
    if(target.includes('/rest/v1/notes?')&&target.includes('entries(body,stamp,photo_at)'))return jsonResponse(200,[]);
    if(target.includes('/rest/v1/entries?')&&target.includes('id=eq.')&&target.includes('select=photo,photo_at'))return jsonResponse(200,[{photo:uidB+'/1.jpg',photo_at:3}]);
    if(target.includes('&limit=0'))return jsonResponse(200,[]); // 字段探测
    if(target.includes('/storage/v1/object/sign/'))return jsonResponse(200,{signedURL:target.replace(url,'')});
    if(target.includes('/storage/v1/object/draft-media/')){
      const p=target.split('/storage/v1/object/draft-media/')[1];
      if(method==='POST'){
        if(state.failUpload)return jsonResponse(400,{message:'上传失败'});
        if(state.objects.has(p))return jsonResponse(409,{statusCode:'409',code:'Duplicate',message:'duplicate'});
        state.objects.set(p,options.body);return jsonResponse(200,{Key:p});
      }
      if(method==='DELETE'){state.objects.delete(p);return jsonResponse(204,{})}
    }
    if(target.includes('/storage/v1/object/')){state.objects.set(target.split('/storage/v1/object/')[1],options.body);return jsonResponse(200,{})}
    if(target.includes('/rest/v1/drafts?')&&target.includes('id=eq.')&&method==='DELETE'){
      const id=Number(target.match(/id=eq\.(\d+)/)[1]);
      const before=state.drafts.length;state.drafts=state.drafts.filter(d=>!(d.id===id&&d.owner===owner));
      assert.ok(before>=state.drafts.length);return jsonResponse(204,{});
    }
    if(target.includes('/rest/v1/drafts?')&&method==='PATCH'){
      const id=Number(target.match(/id=eq\.(\d+)/)[1]),values=JSON.parse(options.body);
      const row=state.drafts.find(d=>d.id===id&&d.owner===owner);
      if(!row)return jsonResponse(200,[]);
      Object.assign(row,values);return jsonResponse(200,[row]);
    }
    if(target.includes('/rest/v1/drafts?')){
      const rows=state.drafts.filter(d=>d.owner===owner);
      if(target.includes('stamp=eq.'))return jsonResponse(200,[]);
      return jsonResponse(200,rows);
    }
    if(target.endsWith('/rest/v1/drafts')&&method==='POST'){
      const values=JSON.parse(options.body);
      if(state.drafts.some(d=>d.owner===owner&&d.client_id===values.client_id))return jsonResponse(409,{code:'23505',message:'duplicate key'});
      const row={id:++state.nextDraft,owner,author:slot,created_at:stamp,...values};
      state.drafts.push(row);return jsonResponse(201,[row]);
    }
    if(target.endsWith('/rest/v1/entries')&&method==='POST'){
      if(state.failPublish)return jsonResponse(500,{message:'发布失败'});
      const row={id:++state.nextEntry,author:slot,...JSON.parse(options.body)};state.entries.push(row);return jsonResponse(201,[row]);
    }
    if(target.includes('/rest/v1/notes?')&&target.includes('stamp=eq.'))return jsonResponse(200,state.notes.filter(n=>n.stamp===stamp));
    if(target.endsWith('/rest/v1/notes')&&method==='POST'){
      const row={id:++state.nextNote,author:slot,...JSON.parse(options.body)};state.notes.push(row);return jsonResponse(201,[row]);
    }
    if(target.includes('/rest/v1/entries?')||target.includes('/rest/v1/notes?'))return jsonResponse(200,[]);
    return jsonResponse(404,{message:'unexpected '+target});
  };
  const makeClient=(uid,token)=>{
    const sandbox={window:{journalCloud:{url,key:'pub',accounts:{}}},
      sessionStorage:{getItem:k=>k==='journal-auth-'+url?JSON.stringify({user:{id:uid},access_token:token,refresh_token:'ref',expires_at:Math.floor(Date.now()/1000)+3600}):null,
        setItem:()=>{},removeItem:()=>{}},
      fetch:fakeFetch,crypto,AbortSignal,URL,console,Map,Error,Date,JSON,navigator:undefined};
    vm.createContext(sandbox);vm.runInContext(fs.readFileSync(path.join(root,'site','cloud.js'),'utf8'),sandbox);
    return sandbox.window.cloudApi;
  };
  const a=makeClient(uidA,'tokA'),b=makeClient(uidB,'tokB');
  const feed=await a('/entries');
  assert.equal(feed.draftReady,true,'云端应探测到草稿迁移已执行');
  const entriesBefore=state.entries.length;

  // 上传失败不得留下草稿行或孤儿媒体。
  state.failUpload=true;
  await assert.rejects(()=>a('/drafts',{kind:'entry',body:'上传会失败',audio:AUDIO,audio_seconds:3,clientId,stamp}));
  assert.equal(state.drafts.length,0,'上传失败不写入草稿');
  assert.equal([...state.objects.keys()].filter(k=>k.startsWith('draft-media/')).length,0,'上传失败不留孤儿');
  state.failUpload=false;

  const meta={clientId,stamp};
  const saved=await a('/drafts',{kind:'entry',body:'云端草稿',photo:PHOTO,photoAt:4,audio:AUDIO,audio_seconds:3,...meta});
  const id=saved.draft.id;
  assert.ok(saved.draft.audio_path?.includes('-voice.webm'));
  assert.ok(saved.draft.photo_path?.includes('-photo.jpg'));
  assert.equal((await a('/drafts')).drafts.length,1);
  assert.equal((await b('/drafts')).drafts.length,0,'RLS 隔离：另一账户看不到草稿');
  assert.equal(state.entries.length,entriesBefore,'未发布内容不进 entries');
  assert.equal(state.notes.length,0,'未发布内容不进 notes');
  await assert.rejects(()=>b('/drafts/delete',{id}),/草稿不存在/,'他人不能删除本人草稿');
  assert.equal(state.drafts.length,1);

  // 发布失败保留草稿；相同 clientId/stamp 重试只发布一条并删除草稿。
  state.failPublish=true;
  await assert.rejects(()=>a('/entries',{body:'云端草稿',photo:PHOTO,photoAt:4,audio:AUDIO,audio_seconds:3,draftId:id,...meta}));
  assert.equal(state.drafts.length,1,'发布失败保留草稿');
  assert.equal(state.entries.length,entriesBefore);
  state.failPublish=false;
  const published=await a('/entries',{body:'云端草稿',photo:PHOTO,photoAt:4,audio:AUDIO,audio_seconds:3,draftId:id,...meta});
  assert.equal(state.drafts.length,0,'发布成功后才从草稿区移除');
  assert.equal(state.entries.length,entriesBefore+1);
  assert.equal([...state.objects.keys()].filter(k=>k.startsWith('draft-media/')).length,0,'草稿媒体应被清理');
  await a('/entries',{body:'云端草稿',photo:PHOTO,photoAt:4,audio:AUDIO,audio_seconds:3,draftId:id,...meta});
  assert.equal(state.entries.length,entriesBefore+1,'重试不重复生成日记');

  // 照片回应草稿保留显式目标。
  const noteMeta={clientId:'eeeeeeee-eeee-eeee-eeee-eeeeeeeeeeee',stamp};
  const nd=await a('/drafts',{kind:'note',entry:1,start:0,end:0,target:'photo',photo_at:3,body:'照片回应草稿',audio:AUDIO,audio_seconds:2,...noteMeta});
  assert.equal(nd.draft.target,'photo');assert.equal(nd.draft.photo_at,3);
  const result=await a('/notes',{entry:1,start:0,end:0,target:'photo',photo_at:3,body:'照片回应草稿',audio:AUDIO,audio_seconds:2,draftId:nd.draft.id,...noteMeta});
  assert.equal(result.note.target,'photo');assert.equal(result.note.photo_at,3);
  assert.equal(state.notes.length,1);assert.equal(state.drafts.length,0);
  await a('/notes',{entry:1,start:0,end:0,target:'photo',photo_at:3,body:'照片回应草稿',audio:AUDIO,audio_seconds:2,draftId:nd.draft.id,...noteMeta});
  assert.equal(state.notes.length,1,'回应重试不重复');
  console.log('OK 云端: RLS 隔离 / 上传与发布失败保留 / 幂等重试 / 草稿媒体清理 / 照片回应目标');
}

(async()=>{await verifyLocal();await verifyCloud();console.log('PASS verify-drafts-api')})().catch(e=>{console.error('FAIL',e);process.exitCode=1});
