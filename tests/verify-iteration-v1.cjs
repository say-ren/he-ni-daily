// 隔离临时目录端到端验证：不触碰 .private/journal.sqlite 与线上数据。
const fs=require('node:fs'),os=require('node:os'),path=require('node:path'),cp=require('node:child_process'),assert=require('node:assert/strict');
const root=path.resolve(__dirname,'..');
const tmp=fs.mkdtempSync(path.join(os.tmpdir(),'he-ni-verify-'));
for(const f of ['server.cjs','seed.cjs','photo-samples.cjs'])fs.copyFileSync(path.join(root,f),path.join(tmp,f));
fs.mkdirSync(path.join(tmp,'site'),{recursive:true});
for(const f of fs.readdirSync(path.join(root,'site'))){
  const src=path.join(root,'site',f);
  if(fs.statSync(src).isFile())fs.copyFileSync(src,path.join(tmp,'site',f));
}
const port=4199,base='http://127.0.0.1:'+port;
const child=cp.spawn(process.execPath,[path.join(tmp,'server.cjs')],{env:{...process.env,JOURNAL_PORT:String(port),JOURNAL_HOST:'127.0.0.1'},stdio:'ignore'});
const sleep=ms=>new Promise(r=>setTimeout(r,ms));
const waitForExit=proc=>new Promise(resolve=>{
  if(proc.exitCode!==null||proc.signalCode!==null)return resolve();
  const timer=setTimeout(resolve,5000);
  proc.once('exit',()=>{clearTimeout(timer);resolve()});
});
(async()=>{
  for(let i=0;i<40;i++){try{const r=await fetch(base+'/');if(r.ok)break}catch{} await sleep(100)}
  const html=fs.readFileSync(path.join(root,'site','index.html'),'utf8');
  const src=html.match(/app\.bundle\.js\?v=[a-f0-9]+/)[0];
  const bundle=await fetch(base+'/'+src);
  assert.equal(bundle.status,200,'带版本号的 bundle 应可访问');
  assert.match(await bundle.text(),/window\.diaryVoice/,'bundle 内容应完整');
  const accounts=JSON.parse(fs.readFileSync(path.join(tmp,'.private','accounts.json'),'utf8'));
  const login=await fetch(base+'/login',{method:'POST',headers:{'Content-Type':'application/json',origin:base},body:JSON.stringify({id:'练习',password:accounts.A})});
  assert.equal(login.status,200,'登录应成功');
  const cookie=login.headers.get('set-cookie').split(';')[0];
  const body='😀'.repeat(100);
  const post=await fetch(base+'/entries',{method:'POST',headers:{'Content-Type':'application/json',cookie,origin:base},body:JSON.stringify({body})});
  assert.equal(post.status,201,'写入应成功');
  const created=await post.json();
  const dayRows=async id=>{const e=await(await fetch(base+'/entries/'+id,{headers:{cookie}})).json();const d=new Date(e.entry.stamp),s=new Date(d.getFullYear(),d.getMonth(),d.getDate()),q='?from='+encodeURIComponent(s.toISOString())+'&to='+encodeURIComponent(new Date(s.getTime()+86400000).toISOString());return (await(await fetch(base+'/date/'+id+q,{headers:{cookie}})).json()).entries};
  const row=(await dayRows(created.id)).find(e=>e.id===created.id);
  assert.equal(row.preview_truncated,false,'100 个 emoji 应判为短内容，且字段为布尔值');
  assert.equal(row.preview,body,'短内容 preview 应是完整原文');
  // 超过 100 字且换行较多：摘要去换行后不足 100 字，但原文仍是长内容。
  const longBody=Array.from({length:101},()=>'字\n').join('');
  const longPost=await fetch(base+'/entries',{method:'POST',headers:{'Content-Type':'application/json',cookie,origin:base},body:JSON.stringify({body:longBody})});
  assert.equal(longPost.status,201,'长内容写入应成功');
  const longCreated=await longPost.json();
  const longRow=(await dayRows(longCreated.id)).find(e=>e.id===longCreated.id);
  assert.equal(longRow.preview_truncated,true,'换行多的长内容必须判为截断，且字段为布尔值');
  assert.ok(Array.from(longRow.preview.replace(/[\r\n]/g,'')).length<=100,'该场景摘要去换行后确实不足 100 字');
  const appSrc=fs.readFileSync(path.join(root,'site','app.js'),'utf8');
  assert.ok(!appSrc.includes('const quick='),'100 字规则不得再决定是否可回应');
  assert.ok(appSrc.includes('expand-copy')&&appSrc.includes('entry-replies')&&appSrc.includes('dayRead:'),'长文字应有全文入口且可在原文回应');
  assert.equal(row.blocks.find(b=>b.kind==='text').truncated,false,'短内容文字块不折叠');
  assert.equal(longRow.blocks.find(b=>b.kind==='text').truncated,true,'换行多的长内容文字块应折叠');
  assert.equal(longRow.preview,Array.from(longBody).slice(0,120).join(''),'长内容摘要应截 120 个字符');
  // 短文字 + 多行换行：总字符超过 120，但去换行后不足 100；列表不得截掉末尾。
  const shortMultiLine=Array.from({length:100},()=>'字\n').join('');
  const shortPost=await fetch(base+'/entries',{method:'POST',headers:{'Content-Type':'application/json',cookie,origin:base},body:JSON.stringify({body:shortMultiLine})});
  assert.equal(shortPost.status,201,'短文字多行内容写入应成功');
  const shortCreated=await shortPost.json();
  const shortRow=(await dayRows(shortCreated.id)).find(e=>e.id===shortCreated.id);
  assert.equal(shortRow.preview_truncated,false,'短文字多行内容应判为未截断');
  assert.equal(shortRow.preview,shortMultiLine.trim(),'短文字多行内容在日期页必须显示完整正文，不能截掉末尾（本地写入会 trim）');
  assert.equal(shortRow.blocks.find(b=>b.kind==='text').truncated,false,'短文字多行内容不应折叠');
  // 同一请求标识重复提交：应返回同一条记录，不产生重复内容。
  const retryPayload={body:'retry-once',clientId:'44444444-4444-4444-8444-444444444444',stamp:'2026-12-23T09:00:00.000Z'};
  const first=await fetch(base+'/entries',{method:'POST',headers:{'Content-Type':'application/json',cookie,origin:base},body:JSON.stringify(retryPayload)});
  const second=await fetch(base+'/entries',{method:'POST',headers:{'Content-Type':'application/json',cookie,origin:base},body:JSON.stringify(retryPayload)});
  assert.equal(first.status,201);assert.equal(second.status,200);
  assert.equal((await second.json()).id,(await first.json()).id,'重复提交应命中同一条本地记录');
  const noteAudio='data:audio/webm;base64,AAAA';
  const notePost=await fetch(base+'/notes',{method:'POST',headers:{'Content-Type':'application/json',cookie,origin:base},body:JSON.stringify({entry:created.id,start:0,end:10,body:'',audio:noteAudio,audio_seconds:1})});
  assert.equal(notePost.status,201,'语音批注写入应成功');
  const createdNote=await notePost.json();
  const noteVoice=await fetch(base+'/note-voice/'+createdNote.note.id,{headers:{cookie}});
  assert.equal(noteVoice.status,200,'批注语音懒加载接口应可用');
  assert.equal((await noteVoice.json()).audio,noteAudio,'应返回对应语音');
  console.log('OK: bundle 版本路由 / 登录 / 短长内容布尔口径与日期页判断 / 批注语音懒加载均通过');
})().catch(e=>{console.error(e);process.exitCode=1}).finally(async()=>{
  child.kill();await waitForExit(child);
  for(let i=0;i<8;i++){try{fs.rmSync(tmp,{recursive:true,force:true});break}catch{await sleep(200)}}
});
