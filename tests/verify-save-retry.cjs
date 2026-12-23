// 验证保存与失败重试：上传成功但写库拒绝、写库超时、重复点击、失败后用同一标识重试。
const fs=require('node:fs'),path=require('node:path'),vm=require('node:vm'),assert=require('node:assert/strict');
const root=path.resolve(__dirname,'..');
const url='https://example.supabase.co',uid='11111111-1111-1111-1111-111111111111';
const cloudSrc=fs.readFileSync(path.join(root,'site','cloud.js'),'utf8');
const jsonResponse=(status,body)=>new Response(JSON.stringify(body),{status,headers:{'Content-Type':'application/json'}});

function createApi({mode='ok'}={}){
  let currentMode=mode;
  const counts={uploads:0,inserts:0,deletes:0};
  const store=new Map([['journal-auth-'+url,JSON.stringify({
    user:{id:uid},access_token:'tok',refresh_token:'ref',expires_at:Math.floor(Date.now()/1000)+3600
  })]]);
  const fakeFetch=async(input,options={})=>{
    const target=typeof input==='string'?input:input.url;
    if(target.startsWith('data:'))return new Response(Buffer.from('bytes'),{status:200,headers:{'Content-Type':target.startsWith('data:image/')?'image/jpeg':'audio/webm'}});
    if(target.includes('/rest/v1/members?'))return jsonResponse(200,[{slot:'A'}]);
    if(target.includes('stamp=eq.'))return jsonResponse(200,[]); // 幂等查重未命中
    if(target.includes('/rest/v1/entries?')||target.includes('/rest/v1/notes?'))return jsonResponse(200,[]); // 引用检查无结果
    if(target.includes('/storage/v1/object/photos/')&&options.method==='POST'){counts.uploads++;return new Response(null,{status:204})}
    if(target.includes('/storage/v1/object/voices/')&&options.method==='POST'){counts.uploads++;return new Response(null,{status:204})}
    if(target.includes('/storage/v1/object/')&&options.method==='DELETE'){counts.deletes++;return new Response(null,{status:204})}
    if(target.endsWith('/rest/v1/entries')&&options.method==='POST'){
      counts.inserts++;
      if(currentMode==='reject')return jsonResponse(400,{message:'写入被拒绝'});
      if(currentMode==='timeout')throw new Error('network down');
      return jsonResponse(201,[{id:99}]);
    }
    return jsonResponse(404,{message:'unexpected '+target+' '+options.method});
  };
  const sandbox={
    window:{journalCloud:{url,key:'pub',accounts:{}}},
    sessionStorage:{getItem:k=>store.get(k)??null,setItem:(k,v)=>store.set(k,v),removeItem:k=>store.delete(k)},
    fetch:fakeFetch,crypto,AbortSignal,URL,console
  };
  vm.createContext(sandbox);
  vm.runInContext(cloudSrc,sandbox);
  return {api:sandbox.window.cloudApi,counts,setMode:m=>{currentMode=m}};
}
const data={
  body:'保存重试测试',
  photo:'data:image/jpeg;base64,AAAA',
  audio:'data:audio/webm;base64,AAAA',audio_seconds:2,
  clientId:'33333333-3333-4333-8333-333333333333',stamp:'2026-12-23T08:00:00.000Z'
};
const expectReject=async promise=>{try{await promise;throw Error('预期失败')}catch(e){return e.message}};

(async()=>{
  // 1. 上传成功后数据库明确拒绝：清理本请求自传孤儿，不产生重复内容。
  let ctx=createApi({mode:'reject'});
  assert.match(await expectReject(ctx.api('/entries',data)),/写入被拒绝/);
  assert.deepEqual(ctx.counts,{uploads:2,inserts:1,deletes:2},'照片与语音孤儿应各清理一次');

  // 2. 上传成功后写库请求超时：不能清理，避免误删另一路仍在写入的媒体。
  ctx=createApi({mode:'timeout'});
  assert.match(await expectReject(ctx.api('/entries',data)),/网络连接不稳定/);
  assert.deepEqual(ctx.counts,{uploads:2,inserts:1,deletes:0},'超时不得触发删除');

  // 3. 同一标识重复点击：写入合并为一次，结果一致。
  ctx=createApi({mode:'ok'});
  const [a,b]=await Promise.all([ctx.api('/entries',data),ctx.api('/entries',data)]);
  assert.equal(a.id,99);assert.equal(b.id,99);
  assert.deepEqual(ctx.counts,{uploads:2,inserts:1,deletes:0},'重复点击不得产生重复内容');

  // 4. 失败后用同一 clientId 重试：最终只成功写入一条。
  ctx=createApi({mode:'reject'});
  await expectReject(ctx.api('/entries',data));
  ctx.setMode('ok');
  const retry=await ctx.api('/entries',data);
  assert.equal(retry.id,99,'重试应成功');
  assert.equal(ctx.counts.inserts,2,'两次写入中仅一次成功，未产生重复内容');
  console.log('OK: 写库拒绝清理孤儿 / 超时不误删 / 重复点击合并为一次 / 同标识重试成功');
})().catch(e=>{console.error(e);process.exitCode=1});
