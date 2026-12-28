// 验证云端首页只读摘要、按需日期页的 100 字符规则与 app.js 日期页 quick 判断一致。
const fs=require('node:fs'),path=require('node:path'),vm=require('node:vm'),assert=require('node:assert/strict');
const root=path.resolve(__dirname,'..');
const url='https://example.supabase.co';
const shortManyNewlines=Array.from({length:100},()=>'字\n').join('');
const longManyNewlines=Array.from({length:101},()=>'字\n').join('');
const emoji100='😀'.repeat(100);
const samples=[
  {id:1,body:shortManyNewlines,name:'少于100有效字符+大量换行(总长200)'},
  {id:2,body:longManyNewlines,name:'超过100有效字符+大量换行(总长202)'},
  {id:3,body:emoji100,name:'100个emoji'}
];
const jsonResponse=(status,body)=>new Response(JSON.stringify(body),{status,headers:{'Content-Type':'application/json'}});
const store=new Map([['journal-auth-'+url,JSON.stringify({
  user:{id:'11111111-1111-1111-1111-111111111111'},access_token:'tok',refresh_token:'ref',expires_at:Math.floor(Date.now()/1000)+3600
})]]);
const calls=[];
const fakeFetch=async input=>{
  const target=typeof input==='string'?input:input.url;
  calls.push(target);
  if(target.includes('/rest/v1/members?'))return jsonResponse(200,[{slot:'A'}]);
  if(target.includes('select=audio_path,audio_seconds&limit=0'))return jsonResponse(200,[]);
  if(target.includes('select=segments&limit=0'))return jsonResponse(400,{code:'42703',message:'column entries.segments does not exist'});
  if(target.includes('select=seen_at&limit=0'))return jsonResponse(400,{code:'42703',message:'column seen_at does not exist'});
  if(target.includes('/rest/v1/entries?')&&target.includes('select=id,stamp'))return jsonResponse(200,samples.map(({id})=>({id,stamp:'2026-12-23T08:00:00.000Z'})));
  if(target.includes('/rest/v1/entries?')&&target.includes('author=eq.B'))return jsonResponse(200,[]);
  if(target.includes('/rest/v1/entries?')&&target.includes('select=id,author,stamp,body,')&&target.includes('audio_seconds'))return jsonResponse(200,samples.map(({id,body})=>({id,body,author:'A',stamp:'2026-12-23T08:00:00.000Z',photo:null,photo_at:null})));
  if(target.includes('/rest/v1/notes?')&&target.includes('select=entry'))return jsonResponse(200,[]);
  if(target.includes('/rest/v1/notes?'))return jsonResponse(200,[]);
  return jsonResponse(404,{message:'unexpected '+target});
};
const sandbox={
  window:{journalCloud:{url,key:'pub',accounts:{}}},
  sessionStorage:{getItem:k=>store.get(k)??null,setItem:(k,v)=>store.set(k,v),removeItem:k=>store.delete(k)},
  fetch:fakeFetch,crypto,AbortSignal,URL,console
};
vm.createContext(sandbox);
vm.runInContext(fs.readFileSync(path.join(root,'site','cloud.js'),'utf8'),sandbox);
const appSrc=fs.readFileSync(path.join(root,'site','app.js'),'utf8');
assert.ok(!appSrc.includes('const quick='),'100 字规则不得再决定是否可回应');
assert.ok(appSrc.includes('expand-copy')&&appSrc.includes('entry-replies')&&appSrc.includes('dayRead:'),'长文字应有展开入口并能进入原文留言');
(async()=>{
  const feed=await sandbox.window.cloudApi('/entries');
  assert.ok(!calls.some(u=>u.includes('/rest/v1/entries?')&&u.includes('select=*')),'首页不得拉取全量正文');
  assert.ok(!calls.some(u=>u.includes('entries(body,stamp)')&&!u.includes('limit=60')),'首页批注关联正文必须限量');
  assert.equal(feed.archive.length,samples.length,'首页应返回 id+stamp 归档摘要');
  assert.equal(feed.archive[0].body,undefined,'归档摘要不应包含正文');
  const day=await sandbox.window.cloudApi('/date/1?from=2026-12-22T16:00:00.000Z&to=2026-12-23T16:00:00.000Z');
  for(const sample of samples){
    const row=day.entries.find(e=>e.id===sample.id);
    const effective=Array.from(sample.body.replace(/[\r\n]/g,'')).length;
    const expectedShort=effective<=100;
    assert.equal(row.preview_truncated,!expectedShort,sample.name+' 的 preview_truncated 应正确');
    assert.equal(row.preview,expectedShort?sample.body:Array.from(sample.body).slice(0,120).join(''),sample.name+' 的预览截取应正确');
    const textBlock=row.blocks.find(b=>b.kind==='text');
    assert.equal(textBlock.truncated,!expectedShort,sample.name+' 的日期页文字块折叠标记应正确');
    assert.equal(textBlock.preview,row.preview,sample.name+' 的有序文字块与预览一致');
  }
  console.log('OK: 云端首页摘要查询精简、短文字多行显示全文、长文字多行仅显示摘要、100 emoji 判为短文');
})().catch(e=>{console.error(e);process.exitCode=1});
