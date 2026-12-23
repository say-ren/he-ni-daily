// 验证云端首页摘要契约：只查归档 id+stamp、对方最近 1 条和少量最近回复；日期页/全文按需取。
const fs=require('node:fs'),path=require('node:path'),vm=require('node:vm'),assert=require('node:assert/strict');
const root=path.resolve(__dirname,'..');
const url='https://example.supabase.co';
const jsonResponse=(status,body)=>new Response(JSON.stringify(body),{status,headers:{'Content-Type':'application/json'}});
const store=new Map([['journal-auth-'+url,JSON.stringify({
  user:{id:'11111111-1111-1111-1111-111111111111'},access_token:'tok',refresh_token:'ref',expires_at:Math.floor(Date.now()/1000)+3600
})]]);
const calls=[];
const entries=[
  {id:1,author:'A',stamp:'2026-12-23T10:00:00+08:00',body:'对方最近写的较长内容\n'+'字'.repeat(150),audio_seconds:null,audio_path:null,photo:null},
  {id:2,author:'B',stamp:'2026-12-23T09:00:00+08:00',body:'我的短内容',audio_seconds:null,audio_path:null,photo:null},
  {id:3,author:'A',stamp:'2026-12-20T08:00:00+08:00',body:'更早的一条',audio_seconds:null,audio_path:null,photo:null}
];
const notes=[
  {id:10,entry:3,start:0,end:3,author:'A',stamp:'2026-12-20T09:00:00+08:00',body:'很早的批注',audio_path:null,audio_seconds:null,entries:{body:'更早的一条',stamp:'2026-12-20T08:00:00+08:00'}},
  {id:11,entry:1,start:0,end:4,author:'A',stamp:'2026-12-23T11:00:00+08:00',body:'对方最近回复一',audio_path:null,audio_seconds:null,entries:{body:entries[0].body,stamp:entries[0].stamp}},
  {id:12,entry:1,start:0,end:4,author:'A',stamp:'2026-12-23T12:00:00+08:00',body:'对方最近回复二',audio_path:null,audio_seconds:null,entries:{body:entries[0].body,stamp:entries[0].stamp}}
];
const fakeFetch=async input=>{
  const target=typeof input==='string'?input:input.url;
  calls.push(target);
  if(target.includes('/rest/v1/members?'))return jsonResponse(200,[{slot:'B'}]);
  if(target.includes('select=audio_path,audio_seconds&limit=0')||target.includes('/rest/v1/drafts?select=id&limit=0'))return jsonResponse(200,[]);
  if(target.includes('/rest/v1/entries?')){
    if(target.includes('select=id,stamp'))return jsonResponse(200,entries.map(({id,stamp})=>({id,stamp})));
    if(target.includes('author=eq.A'))return jsonResponse(200,entries.filter(e=>e.author==='A'&&e.id===1));
    if(target.includes('id=eq.1'))return jsonResponse(200,[entries[0]]);
    if(target.includes('stamp=gte.'))return jsonResponse(200,entries.filter(e=>e.id===1||e.id===2).sort((a,b)=>Date.parse(b.stamp)-Date.parse(a.stamp)));
    return jsonResponse(200,entries.slice().sort((a,b)=>Date.parse(b.stamp)-Date.parse(a.stamp)));
  }
  if(target.includes('/rest/v1/additions?'))return jsonResponse(200,[]);
  if(target.includes('/rest/v1/notes?')){
    if(target.includes('select=entry'))return jsonResponse(200,notes.map(({entry})=>({entry})));
    if(target.includes('author=eq.A'))return jsonResponse(200,notes.filter(n=>n.author==='A').reverse());
    if(target.includes('entry=eq.1'))return jsonResponse(200,notes.filter(n=>n.entry===1));
    return jsonResponse(200,[]);
  }
  return jsonResponse(404,{message:'unexpected '+target});
};
const sandbox={
  window:{journalCloud:{url,key:'pub',accounts:{}}},
  sessionStorage:{getItem:k=>store.get(k)??null,setItem:(k,v)=>store.set(k,v),removeItem:k=>store.delete(k)},
  fetch:fakeFetch,crypto,AbortSignal,URL,console
};
vm.createContext(sandbox);
vm.runInContext(fs.readFileSync(path.join(root,'site','cloud.js'),'utf8'),sandbox);
(async()=>{
  const feed=await sandbox.window.cloudApi('/entries');
  assert.equal(feed.who,'B');
  assert.equal(feed.archive.length,3,'归档应包含全部日期的 id+stamp');
  assert.equal(feed.entries,undefined,'首页不应返回逐条正文');
  assert.equal(feed.archive[0].body,undefined,'归档摘要不应含正文');
  assert.equal(feed.latest.id,1,'应返回对方最近写的一条');
  assert.equal(feed.latest.preview_truncated,true,'对方长内容应标记截断');
  assert.equal(feed.recent.length,2,'最近回复按原句去重后取少量');
  assert.equal(feed.recent[0].body,'对方最近回复二','回复应按时间倒序');
  assert.ok(calls.some(u=>u.includes('entries?select=id,stamp')),'首页应查紧凑归档');
  assert.ok(calls.filter(u=>u.includes('author=eq.A')).length>=2,'对方最近内容与回复应按作者过滤');
  assert.ok(!calls.some(u=>u.includes('/rest/v1/entries?')&&u.includes('select=*')),'首页不得拉取全量正文');
  assert.ok(!calls.some(u=>u.includes('entries(body,stamp)')&&!u.includes('limit=60')),'首页批注关联正文必须限量');
  const callsBeforeDate=calls.length;
  const date=await sandbox.window.cloudApi('/date/1?from=2026-12-22T16:00:00.000Z&to=2026-12-23T16:00:00.000Z');
  assert.equal(date.entries.length,2,'日期页应只取当天内容');
  assert.equal(date.entries.find(e=>e.id===1).reply_count,2,'日期页应带回复计数');
  assert.equal(date.entries.find(e=>e.id===2).preview,'我的短内容');
  assert.ok(calls.slice(callsBeforeDate).some(u=>u.includes('notes?select=entry')),'日期页回复计数应只查 entry 列');
  const full=await sandbox.window.cloudApi('/entries/1?from=2026-12-22T16:00:00.000Z&to=2026-12-23T16:00:00.000Z');
  assert.equal(full.paging.day.length,2,'全文应返回同日相邻记录用于翻页');
  assert.equal(full.paging.newer,null,'最新一条没有更新的记录');
  assert.equal(full.paging.older.id,2,'应返回紧邻的更早记录');
  console.log('OK: 云端首页只读紧凑归档+对方最近一条+少量回复，日期与全文按需加载，回复计数与翻页完整');
})().catch(e=>{console.error(e);process.exitCode=1});
