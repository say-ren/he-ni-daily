// 验证「首次请求仍在进行、用户同时重试」时，409 复用上传路径不会被误删。
const fs=require('node:fs'),path=require('node:path'),vm=require('node:vm'),assert=require('node:assert/strict');
const root=path.resolve(__dirname,'..');
const url='https://example.supabase.co',uid='11111111-1111-1111-1111-111111111111';
const cloudSrc=fs.readFileSync(path.join(root,'site','cloud.js'),'utf8');
const jsonResponse=(status,body)=>new Response(JSON.stringify(body),{status,headers:{'Content-Type':'application/json'}});
const duplicate=()=>jsonResponse(409,{statusCode:'409',error:'Duplicate',message:'The resource already exists'});

function createApi({uploadStatus=409,insertStatus=400,referenced=false}={}){
  const deletes=[];
  const store=new Map([['journal-auth-'+url,JSON.stringify({
    user:{id:uid},access_token:'tok',refresh_token:'ref',expires_at:Math.floor(Date.now()/1000)+3600
  })]]);
  const fakeFetch=async(input,options={})=>{
    const target=typeof input==='string'?input:input.url;
    if(target.startsWith('data:'))return new Response(Buffer.from('bytes'),{status:200,headers:{'Content-Type':target.startsWith('data:image/')?'image/jpeg':'audio/webm'}});
    if(target.includes('/rest/v1/members?'))return jsonResponse(200,[{slot:'A'}]);
    if(target.includes('stamp=eq.'))return jsonResponse(200,[]); // 幂等查重未命中
    if(target.includes('/rest/v1/entries?')&&target.includes('=eq.'))return jsonResponse(200,referenced?[{id:1}]:[]);
    if(target.includes('/rest/v1/notes?')&&target.includes('audio_path=eq.'))return jsonResponse(200,referenced?[{id:2}]:[]);
    if(target.endsWith('/rest/v1/entries')&&options.method==='POST')return jsonResponse(insertStatus,{message:'写入被拒绝'});
    if(target.endsWith('/rest/v1/notes')&&options.method==='POST')return jsonResponse(insertStatus,{message:'写入被拒绝'});
    if(target.includes('/storage/v1/object/photos/')&&options.method==='POST')return uploadStatus===409?duplicate():new Response(null,{status:204});
    if(target.includes('/storage/v1/object/voices/')&&options.method==='POST')return uploadStatus===409?duplicate():new Response(null,{status:204});
    if(target.includes('/storage/v1/object/')&&options.method==='DELETE'){deletes.push(target);return new Response(null,{status:204})}
    return jsonResponse(404,{message:'unexpected '+target+' '+options.method});
  };
  const sandbox={
    window:{journalCloud:{url,key:'pub',accounts:{}}},
    sessionStorage:{getItem:k=>store.get(k)??null,setItem:(k,v)=>store.set(k,v),removeItem:k=>store.delete(k)},
    fetch:fakeFetch,crypto,AbortSignal,URL,console
  };
  vm.createContext(sandbox);
  vm.runInContext(cloudSrc,sandbox);
  return {api:sandbox.window.cloudApi,deletes};
}

const entryData={
  body:'retry test',
  photo:'data:image/jpeg;base64,AAAA',
  audio:'data:audio/webm;base64,AAAA',audio_seconds:2,
  clientId:'11111111-1111-4111-8111-111111111111',stamp:'2026-12-23T08:00:00.000Z'
};
const noteData={
  entry:1,start:0,end:5,body:'hi',
  audio:'data:audio/webm;base64,AAAA',audio_seconds:2,
  clientId:'22222222-2222-4222-8222-222222222222',stamp:'2026-12-23T08:01:00.000Z'
};
const expectReject=async promise=>{try{await promise;throw Error('预期写入失败')}catch(e){if(!/写入被拒绝/.test(e.message))throw e}};

(async()=>{
  // 1. 首请求仍在上传/入库，重试上传得 409、后续写入被拒：绝不能删首请求的文件。
  let ctx=createApi({uploadStatus:409,insertStatus:400,referenced:false});
  await expectReject(ctx.api('/entries',entryData));
  assert.equal(ctx.deletes.length,0,'409 复用的照片/语音不得清理');
  ctx=createApi({uploadStatus:409,insertStatus:400,referenced:false});
  await expectReject(ctx.api('/notes',noteData));
  assert.equal(ctx.deletes.length,0,'409 复用的批注语音不得清理');

  // 2. 首请求已写入并引用同名文件，重试写入冲突或失败：不得删。
  for(const status of [400,409]){
    ctx=createApi({uploadStatus:409,insertStatus:status,referenced:true});
    await expectReject(ctx.api('/entries',entryData));
    assert.equal(ctx.deletes.length,0,'已被日记引用的照片/语音不得清理(状态 '+status+')');
  }

  // 3. 本请求确实上传了文件(201)，但首请求抢先入库引用：引用检查应拦住删除。
  ctx=createApi({uploadStatus:201,insertStatus:400,referenced:true});
  await expectReject(ctx.api('/entries',entryData));
  assert.equal(ctx.deletes.length,0,'引用已存在时不得删除本请求上传的文件');

  // 4. 本请求上传(201)，写入返回 409 冲突：不删除。
  ctx=createApi({uploadStatus:201,insertStatus:409,referenced:false});
  await expectReject(ctx.api('/entries',entryData));
  assert.equal(ctx.deletes.length,0,'写入 409 冲突时不得删除文件');

  // 5. 本请求上传(201)、写入被 4xx 拒绝且无任何引用：孤儿清理仍生效。
  ctx=createApi({uploadStatus:201,insertStatus:400,referenced:false});
  await expectReject(ctx.api('/entries',entryData));
  assert.equal(ctx.deletes.length,2,'无引用的照片与语音孤儿应各清理一次');
  ctx=createApi({uploadStatus:201,insertStatus:400,referenced:false});
  await expectReject(ctx.api('/notes',noteData));
  assert.equal(ctx.deletes.length,1,'无引用的批注语音孤儿应清理一次');

  console.log('OK: 并发重试 409 与已引用文件均不误删，真实无引用孤儿仍会清理');
})().catch(e=>{console.error(e);process.exitCode=1});
