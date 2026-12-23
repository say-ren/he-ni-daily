// PRODUCT_TIMELINE_SPEC.md 验收清单：内容顺序、活动提示、信息密度/对话、390px 手机与兼容。
// 隔离临时目录 + 临时 SQLite + 390x844 无头 Edge；不触碰 .private/journal.sqlite、线上数据或 Supabase。
const fs=require('node:fs'),os=require('node:os'),path=require('node:path'),cp=require('node:child_process'),vm=require('node:vm'),assert=require('node:assert/strict');
const {debugPort,killTree,waitForExit}=require('./browser-helper.cjs');
const {DatabaseSync}=require('node:sqlite');
const root=path.resolve(__dirname,'..');
const tmp=fs.mkdtempSync(path.join(os.tmpdir(),'he-ni-timeline-'));
for(const f of ['server.cjs','seed.cjs','photo-samples.cjs'])fs.copyFileSync(path.join(root,f),path.join(tmp,f));
fs.mkdirSync(path.join(tmp,'site/vendor'),{recursive:true});fs.mkdirSync(path.join(tmp,'scripts'),{recursive:true});
for(const f of fs.readdirSync(path.join(root,'site')))if(fs.statSync(path.join(root,'site',f)).isFile())fs.copyFileSync(path.join(root,'site',f),path.join(tmp,'site',f));
fs.copyFileSync(path.join(root,'site/vendor/pdf-lib.min.js'),path.join(tmp,'site/vendor/pdf-lib.min.js'));
fs.copyFileSync(path.join(root,'scripts/build.cjs'),path.join(tmp,'scripts/build.cjs'));
cp.execFileSync(process.execPath,[path.join(tmp,'scripts/build.cjs')]);
const port=4239,dbg=debugPort(),base='http://127.0.0.1:'+port;
const edge='C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe';
const server=cp.spawn(process.execPath,[path.join(tmp,'server.cjs')],{env:{...process.env,JOURNAL_PORT:String(port),JOURNAL_HOST:'127.0.0.1'},stdio:'ignore'});
const sleep=ms=>new Promise(r=>setTimeout(r,ms));
const waitFor=async(fn,label,tries=90)=>{for(let i=0;i<tries;i++){const v=await fn();if(v)return v;await sleep(120)}throw Error('超时等待: '+label)};
const audio='data:audio/webm;base64,AAAA';
const jpeg='data:image/jpeg;base64,/9j/4AAQSkZJRgABAQEASABIAAD/2wBDAP//////////////////////////////////////////////////////////////////////////////////////2wBDAf//////////////////////////////////////////////////////////////////////////////////////wAARCAABAAEDASIAAhEBAxEB/8QAFQABAQAAAAAAAAAAAAAAAAAAAAf/xAAUEAEAAAAAAAAAAAAAAAAAAAAA/8QAFQEBAQAAAAAAAAAAAAAAAAAAAAX/xAAUEQEAAAAAAAAAAAAAAAAAAAAA/9oADAMBAAIRAxEAPwCdABmX/9k=';
const dayKey=stamp=>new Date(stamp).toLocaleDateString('sv-SE');
const call=async(p,data,cookie)=>{const r=await fetch(base+p,data===undefined?{headers:{cookie}}:{method:'POST',headers:{'Content-Type':'application/json',cookie,origin:base},body:JSON.stringify(data)});return {status:r.status,body:await r.json()}};
const login=async id=>{const r=await fetch(base+'/login',{method:'POST',headers:{'Content-Type':'application/json',origin:base},body:JSON.stringify({id,password:JSON.parse(fs.readFileSync(path.join(tmp,'.private','accounts.json'),'utf8'))[id==='练习'?'A':'B']})});return r.headers.get('set-cookie').split(';')[0]};

// A. 内容顺序 + 活动提示（本地两端 API）
async function verifyApi(){
  const A=await login('练习'),B=await login('茜茜');
  // 文字 A → 语音 1(8s) → 文字 B → 照片 → 语音 2(15s)
  const body='文字A文字B',segments=[
    {kind:'voice',position:3,audio,audio_seconds:8},
    {kind:'photo',position:6},
    {kind:'voice',position:6,audio,audio_seconds:15}];
  // 已有内容用今天早些时候的时间戳，「新增」内容才用未来时间戳，避免测试自身制造时间倒置。
  const morning=new Date();morning.setHours(1,0,0,0);
  const past=h=>new Date(morning.getTime()+h*3600000).toISOString();
  const meta={clientId:'aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa',stamp:past(1)};
  const posted=await call('/entries',{body,photo:jpeg,photoAt:3,segments,...meta},A);
  assert.equal(posted.status,201,JSON.stringify(posted.body));const id=posted.body.id;
  const detail=(await call('/entries/'+id,undefined,B)).body.entry;
  assert.deepEqual(detail.segments.map(s=>s.kind),['voice','photo','voice'],'全文片段顺序');
  assert.deepEqual(detail.segments.filter(s=>s.kind==='voice').map(s=>s.audio_seconds),[8,15],'语音时长按序');
  const q='?from='+encodeURIComponent(new Date(new Date(meta.stamp).getFullYear(),new Date(meta.stamp).getMonth(),new Date(meta.stamp).getDate()).toISOString())+
    '&to='+encodeURIComponent(new Date(new Date(meta.stamp).getFullYear(),new Date(meta.stamp).getMonth(),new Date(meta.stamp).getDate()+1).toISOString());
  const date=(await call('/date/'+id+q,undefined,B)).body.entries.find(v=>v.id===id);
  assert.deepEqual(date.blocks.map(b=>b.kind),['text','voice','text','photo','voice'],'日期页按草稿顺序呈现文字/照片/多段语音');
  assert.deepEqual(date.segments.map(s=>s.kind),['voice','photo','voice'],'日期页片段顺序与全文一致');
  const backup=(await call('/export',undefined,A)).body.entries.find(v=>v.id===id);
  assert.deepEqual(backup.segments.map(s=>s.kind),['voice','photo','voice'],'JSON 导出顺序一致');
  const retry=await call('/entries',{body,photo:jpeg,photoAt:3,segments,...meta},A);
  assert.equal(retry.body.id,id,'失败重试不得重复发布');
  assert.equal((await call('/export',undefined,A)).body.entries.filter(v=>v.body===body).length,1,'重试后媒体不丢、日记不重复');
  // 旧单段语音兼容：折算为文末片段
  const legacy=await call('/entries',{body:'旧日记',audio,audio_seconds:6,clientId:'bbbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbbb',stamp:past(2)},A);
  assert.equal((await call('/entries/'+legacy.body.id,undefined,B)).body.entry.segments[0].legacy,true,'旧单段语音折算兼容片段');
  // 活动提示：B 只统计 A 的新增，且按日期分别给出日记数/回复数
  const feedB=await call('/entries',undefined,B);
  assert.equal(feedB.body.seenReady,true);assert.equal(feedB.body.seenAt,null,'首次查看前无时间戳');
  const today=dayKey(meta.stamp),act=feedB.body.activity.find(v=>v.date===today);
  assert.ok(act&&act.entries>=2,'B 应看到 A 新增日记数: '+JSON.stringify(feedB.body.activity));
  assert.equal(act.notes,0,'A 尚未回复');
  await call('/entries',{body:'B 自己写的',clientId:'cccccccc-cccc-cccc-cccc-cccccccccccc',stamp:past(3)},B);
  const afterOwn=(await call('/entries',undefined,B)).body.activity.find(v=>v.date===today);
  assert.equal(afterOwn.entries,act.entries,'B 自己新增不得算作对方新增');
  // 进入日期时间线更新按账户持久化的时间戳；另一个会话（另一台设备）读到同一个时间戳。
  assert.equal((await call('/timeline-seen',{},B)).status,200);
  const seen=(await call('/entries',undefined,B)).body.seenAt;
  assert.ok(seen,'时间戳应持久化');
  assert.equal((await call('/entries',undefined,await login('茜茜'))).body.seenAt,seen,'切换设备仍一致');
  const later=new Date(Date.now()+6000).toISOString();
  await call('/entries',{body:'A 后来写的',clientId:'dddddddd-dddd-dddd-dddd-dddddddddddd',stamp:later},A);
  await call('/notes',{entry:id,start:0,end:3,body:'A 的回复',clientId:'eeeeeeee-eeee-eeee-eeee-eeeeeeeeeeee',stamp:new Date(Date.now()+7000).toISOString()},A);
  const fresh=(await call('/entries',undefined,B)).body;
  const freshAct=fresh.activity.find(v=>v.date===dayKey(later));
  assert.ok(fresh.seenReady&&fresh.seenAt,'迁移就绪时文案可带「新」');
  assert.equal(freshAct.entries,1,'B 应看到 A 自上次查看后新增 1 条日记');
  assert.equal(freshAct.notes,1,'B 应看到 A 自上次查看后新增 1 条回复');
  assert.equal((await call('/entries',undefined,A)).body.activity.find(v=>v.date===dayKey(later))?.notes??0,0,'A 自己的回复不算对方回复');
  // 多处对话目标各自分组，气泡数与对话数一致
  await call('/notes',{entry:id,start:0,end:0,target:'photo',photo_at:3,body:'A 的照片回应',clientId:'ffffffff-ffff-ffff-ffff-ffffffffffff',stamp:new Date(Date.now()+8000).toISOString()},A);
  const threads=(await call('/date/'+id+q,undefined,B)).body.entries.find(v=>v.id===id).threads;
  assert.equal(threads.length,2,'同篇两处对话各自分组');
  assert.deepEqual(threads.map(t=>t.target).sort(),['photo','text'],'文字批注与照片回应分开定位');
  console.log('OK: 内容顺序(草稿/日期/全文/导出/重试)、旧数据兼容、活动提示(对方按日计数/跨设备/不算自己)与对话分组');
  return {id,q,A,B,threads};
}

// B. 云端 activity 探测、降级与按账户 PATCH
async function verifyCloud(){
  const url='https://example.supabase.co',uid='11111111-1111-1111-1111-111111111111',calls=[];
  const store=new Map([['journal-auth-'+url,JSON.stringify({user:{id:uid},access_token:'tok',refresh_token:'ref',expires_at:Math.floor(Date.now()/1000)+3600})]]);
  const seen='2026-12-23T02:00:00.000Z';
  let missing=false;
  const jsonResponse=(status,body)=>new Response(JSON.stringify(body),{status,headers:{'Content-Type':'application/json'}});
  const fakeFetch=async(input,options={})=>{
    const target=typeof input==='string'?input:input.url;calls.push({url:target,method:options.method,body:options.body});
    if(target.includes('/rest/v1/members?')){
      if(target.includes('select=timeline_seen_at'))return missing?jsonResponse(400,{code:'42703',message:'column members.timeline_seen_at does not exist'}):jsonResponse(200,[{timeline_seen_at:seen}]);
      return jsonResponse(200,[{slot:'A'}]);
    }
    if(target.includes('&limit=0'))return jsonResponse(200,[]);
    if(target.includes('/rest/v1/notes?')&&target.includes('entries(body,stamp,photo_at)'))return jsonResponse(200,[]);
    if(target.includes('/rest/v1/notes?'))return jsonResponse(200,[{stamp:'2026-12-23T03:00:00+08:00'}]);
    if(target.includes('/rest/v1/entries?')){
      if(target.includes('select=id,stamp'))return jsonResponse(200,[{id:1,stamp:seen}]);
      if(target.includes('select=stamp'))return jsonResponse(200,[{stamp:'2026-12-22T18:00:00.000Z'},{stamp:'2026-12-23T01:00:00.000Z'}]);
      return jsonResponse(200,[]);
    }
    return jsonResponse(200,[]);
  };
  const sandbox={window:{journalCloud:{url,key:'pub',accounts:{}}},
    sessionStorage:{getItem:k=>store.get(k)??null,setItem:(k,v)=>store.set(k,v),removeItem:k=>store.delete(k)},
    fetch:fakeFetch,crypto,AbortSignal,URL,console};
  vm.createContext(sandbox);vm.runInContext(fs.readFileSync(path.join(root,'site','cloud.js'),'utf8'),sandbox);
  const feed=await sandbox.window.cloudApi('/entries');
  assert.equal(feed.seenReady,true);assert.equal(feed.seenAt,seen);
  assert.ok(calls.some(c=>c.url.includes('select=stamp&author=eq.B')&&c.url.includes('stamp=gt.')),'应按对方作者与时间戳过滤');
  assert.ok(calls.some(c=>c.url.includes('/rest/v1/notes?')&&c.url.includes('select=stamp&author=eq.B')),'回复数应单独查对方');
  assert.equal(feed.activity.reduce((n,v)=>n+v.notes,0),1,'回复按日聚合');
  await sandbox.window.cloudApi('/timeline-seen',{});
  const patch=calls.find(c=>c.method==='PATCH');
  assert.ok(patch&&patch.url.includes('user_id=eq.'+uid),'只 PATCH 自己那一行');
  assert.ok(JSON.parse(patch.body).timeline_seen_at,'应写时间戳');
  // 未迁移：探测失败后降级数据仍在，且不发 PATCH
  const sandbox2={window:{journalCloud:{url,key:'pub',accounts:{}}},
    sessionStorage:{getItem:k=>store.get(k)??null,setItem:(k,v)=>store.set(k,v),removeItem:k=>store.delete(k)},
    fetch:fakeFetch,crypto,AbortSignal,URL,console};
  vm.createContext(sandbox2);vm.runInContext(fs.readFileSync(path.join(root,'site','cloud.js'),'utf8'),sandbox2);
  missing=true;const before=calls.length,cold=await sandbox2.window.cloudApi('/entries');
  assert.equal(cold.seenReady,false);assert.equal(cold.seenAt,null,'未迁移不得谎称时间戳可用');
  assert.ok(cold.activity.length>0,'降级仍返回按日对方写作/回复数');
  await sandbox2.window.cloudApi('/timeline-seen',{});
  assert.ok(!calls.slice(before).some(c=>c.method==='PATCH'),'未迁移时不得发 PATCH');
  console.log('OK: 云端按账户时间戳探测/按日聚合/只改自己一行/未迁移降级不发 PATCH');
}

// C. 迁移脚本与语音条公式的静态审查
function verifyStatic(){
  const sql=fs.readFileSync(path.join(root,'cloud','timeline-seen.sql'),'utf8');
  assert.match(sql,/^begin;/m);assert.match(sql,/^commit;/m);
  assert.match(sql,/add column if not exists timeline_seen_at timestamptz/);
  assert.match(sql,/grant update\(timeline_seen_at\) on public\.members to authenticated/,'应只做列级授权');
  assert.match(sql,/using\(user_id=auth\.uid\(\)\) with check\(user_id=auth\.uid\(\)\)/,'update 策略只能改自己');
  assert.match(sql,/-- drop policy if exists update_own_timeline_seen/,'应含回退');
  assert.ok(!/grant\s+(select|all)/i.test(sql.replace(/^--.*$/gm,'')),'不得扩大 select 或其他授权');
  assert.ok(!/alter policy|drop policy if exists (?!update_own_timeline_seen)/i.test(sql.replace(/^--.*$/gm,'')),'不得改动现有策略');
  const player=fs.readFileSync(path.join(root,'site','player.js'),'utf8'),css=fs.readFileSync(path.join(root,'site','experience.css'),'utf8');
  assert.match(player,/--voice-seconds/);assert.match(css,/120px \+ max\(0px,\(var\(--voice-seconds,1\) - 1\) \* 4px\)/,'线性 4px/秒');
  assert.match(css,/--voice-width:min\(78%,/,'上限按内容区 78% 约束');
  assert.match(css,/\.voice-duration\{flex-shrink:0/,'时长文字不得被挤掉');
  assert.match(css,/\.voice-symbol\{[^}]*flex-shrink:0/,'播放按钮不得被挤掉');
  const width=s=>Math.min(0.78*350,120+Math.max(0,s-1)*4);
  assert.deepEqual([width(3),width(10),width(30),width(120)],[128,156,236,273],'3/10/30 秒与超长语音宽度符合规范示例与 78% 上限');
  console.log('OK: 迁移脚本最小权限与可回退、语音条线性公式与手机上限');
}

// D. 390px 浏览器：首页/日期页/折叠/气泡/语音条/滚动位置
let browser,ws;
async function verifyBrowser(ctx){
  const {id,q}=ctx;
  const stub=`(()=>{navigator.mediaDevices.getUserMedia=async()=>({getTracks:()=>[{stop(){}}]});})();`;
  browser=cp.spawn(edge,['--headless=new','--disable-gpu','--no-first-run','--no-default-browser-check','--disable-extensions','--remote-debugging-port='+dbg,'--user-data-dir='+path.join(tmp,'edge'),'--window-size=390,844','about:blank'],{stdio:'ignore'});
  const target=await waitFor(async()=>{try{return (await(await fetch('http://127.0.0.1:'+dbg+'/json')).json()).find(t=>t.type==='page')}catch{}},'浏览器调试端口');
  ws=new WebSocket(target.webSocketDebuggerUrl);await new Promise((resolve,reject)=>{ws.onopen=resolve;ws.onerror=reject});
  const pending=new Map();let seq=0;
  ws.onmessage=ev=>{const msg=JSON.parse(ev.data);if(msg.id&&pending.has(msg.id)){const p=pending.get(msg.id);pending.delete(msg.id);msg.error?p.reject(Error(msg.error.message)):p.resolve(msg.result)}};
  const send=(method,params={})=>new Promise((resolve,reject)=>{const n=++seq;pending.set(n,{resolve,reject});ws.send(JSON.stringify({id:n,method,params}))});
  const cdp={send,async eval(expr){const r=await send('Runtime.evaluate',{expression:'(async()=>{'+expr+'})()',awaitPromise:true,returnByValue:true});if(r.exceptionDetails)throw Error(r.exceptionDetails.exception?.description||r.exceptionDetails.text);return r.result.value}};
  await send('Page.enable');await send('Runtime.enable');
  await send('Emulation.setDeviceMetricsOverride',{width:390,height:844,deviceScaleFactor:2,mobile:true});
  await send('Page.addScriptToEvaluateOnNewDocument',{source:stub});
  await send('Page.navigate',{url:base+'/'});
  await waitFor(()=>cdp.eval('return !!document.querySelector("#login form")'),'登录页');
  const accounts=JSON.parse(fs.readFileSync(path.join(tmp,'.private','accounts.json'),'utf8'));
  await cdp.eval(`
    document.querySelector('#account').value='茜茜';
    document.querySelector('#password').value=${JSON.stringify(accounts.B)};
    document.querySelector('#login form button.primary').click();
    for(let i=0;i<60&&!document.querySelector('#home');i++)await new Promise(r=>setTimeout(r,100));
    return !!document.querySelector('#home');`);
  const home=await cdp.eval(`return {
    latest:!!document.querySelector('#home .latest-entry'),replies:!!document.querySelector('#home .reply-area'),
    dates:document.querySelectorAll('#home .date-link').length,
    activity:[...document.querySelectorAll('#home .date-activity')].map(e=>e.textContent),
    overflow:document.documentElement.scrollWidth-window.innerWidth}`);
  assert.equal(home.latest,false,'首页不得有最近日记卡片');
  assert.equal(home.replies,false,'首页不得有最近回复卡片');
  assert.ok(home.dates>0,'日期归档为唯一主入口');
  assert.ok(home.activity.some(t=>/新写|写 \d+ 条/.test(t)),'日期行应显示对方新增日记数: '+JSON.stringify(home.activity));
  assert.ok(!home.activity.some(t=>/ 0 条/.test(t)),'无新增不显示 0 项');
  assert.equal(home.overflow,0,'首页 390px 无横向溢出');

  const date=await cdp.eval(`
    document.querySelector('#home [data-action^="date:"]').click();
    for(let i=0;i<60&&!document.querySelector('#datePage .timeline-entry');i++)await new Promise(r=>setTimeout(r,100));
    const entry=[...document.querySelectorAll('#datePage .timeline-entry')].find(e=>e.textContent.includes('文字A'));
    const blocks=[...entry.querySelectorAll('.timeline-blocks>.content-block')].map(b=>b.querySelector('.entry-thumb')?'photo':b.querySelector('.entry-audio')?'voice':'text');
    const widths=[...entry.querySelectorAll('.entry-audio .voice-bubble')].map(b=>({w:Math.round(b.getBoundingClientRect().width),time:!!b.querySelector('.voice-duration'),play:!!b.querySelector('.voice-toggle')}));
    return {blocks,widths,bubbles:entry.querySelectorAll('.block-bubble').length,
      all:!!entry.querySelector('.entry-all'),overflow:document.documentElement.scrollWidth-window.innerWidth};`);
  assert.deepEqual(date.blocks,['text','voice','text','photo','voice'],'日期页内容块严格按创作顺序');
  assert.deepEqual(date.widths.map(v=>v.w),[148,176],'8 秒与 15 秒语音条按 120+4*(秒-1) 线性变化');
  assert.ok(date.widths.every(v=>v.time&&v.play),'宽度变化不得挤掉时长与播放按钮');
  assert.equal(date.overflow,0,'日期页 390px 无横向溢出');
  assert.ok(date.all,'组合记录仍可回应');

  // 语音条 3/10/30/90 秒：按内容区实际宽度适配，均不溢出。
  const voices=await cdp.eval(`
    const host=document.querySelector('#datePage .timeline-blocks');
    const out=[];
    for(const s of [3,10,30,90]){
      const box=window.voicePlayer.create({seconds:s,label:'量尺'});host.append(box);
      out.push({s,w:Math.round(box.getBoundingClientRect().width),time:box.querySelector('.voice-duration').textContent,play:!!box.querySelector('.voice-toggle')});
      box.remove();
    }
    return {out,overflow:document.documentElement.scrollWidth-window.innerWidth};`);
  assert.deepEqual(voices.out.map(v=>v.w),[128,156,236,Math.round(0.78*350)],'3/10/30/90 秒语音条尺寸合理且受 78% 上限');
  assert.ok(voices.out.every(v=>v.play&&v.time),'播放按钮与准确时长始终保留');
  assert.equal(voices.overflow,0,'长语音条不造成横向溢出');

  // 100 字折叠：超过 100 字最多两行并可展开/收起，滚动位置不变。
  const fold=await cdp.eval(`
    const feed=await(await fetch('/entries')).json();
    const long=await(await fetch('/date/'+feed.archive[0].id)).json();
    return !!long;`);
  assert.equal(fold,true,'日期接口可用');
  // 用一条真实的长文字记录验证折叠 UI。
  const longPost=await call('/entries',{body:'长'.repeat(160),clientId:'12121212-1212-1212-1212-121212121212',stamp:new Date(Date.now()+9000).toISOString()},ctx.A);
  assert.equal(longPost.status,201);
  const foldUi=await cdp.eval(`
    await home();
    const feed=await(await fetch('/entries')).json();
    await openDate(feed.archive[0].id);
    for(let i=0;i<80&&![...document.querySelectorAll('#datePage .block-copy')].some(e=>e.textContent.startsWith('长'));i++)await new Promise(r=>setTimeout(r,100));
    const copy=[...document.querySelectorAll('#datePage .block-copy.excerpt')][0];
    const btn=copy?.closest('.text-block')?.querySelector('.expand-copy');
    const sc=document.querySelector('#datePage .scroll');sc.scrollTop=120;
    const before=sc.scrollTop,clamp=copy?getComputedStyle(copy).webkitLineClamp:null;
    btn?.click();
    return {clamp,expanded:btn?.getAttribute('aria-expanded'),label:btn?.textContent,collapsed:copy?.classList.contains('excerpt'),
      scroll:[before,sc.scrollTop],overflow:document.documentElement.scrollWidth-window.innerWidth};`);
  assert.equal(foldUi.clamp,'2','长文字最多两行');
  assert.equal(foldUi.expanded,'true','应有展开入口');
  assert.equal(foldUi.label,'收起');assert.equal(foldUi.collapsed,false,'展开后不应再折叠');
  assert.deepEqual(foldUi.scroll,[foldUi.scroll[0],foldUi.scroll[0]],'展开/折叠不改变滚动位置');
  assert.equal(foldUi.overflow,0,'长文字不造成横向溢出');

  // 气泡各自定位、多轮回复归属、收起回复返回原位置。
  const dialog=await cdp.eval(`
    const entry=[...document.querySelectorAll('#datePage .timeline-entry')].find(e=>e.textContent.includes('文字A'));
    const bubbles=[...entry.querySelectorAll('.block-bubble')];
    const sc=document.querySelector('#datePage .scroll');sc.scrollTop=90;const before=sc.scrollTop;
    const own=[...document.querySelectorAll('#datePage .timeline-entry')].find(e=>e.textContent.includes('B 自己写的'));
    const empty=own?own.querySelectorAll('.block-bubble').length:null;
    bubbles[0]?.click();
    for(let i=0;i<80&&!document.querySelector('#thread #msgs');i++)await new Promise(r=>setTimeout(r,100));
    const opening={quote:document.querySelector('#thread .quote')?.textContent||'',msg:document.querySelector('#thread .message-text')?.textContent||''};
    document.querySelector('#thread [data-action=backThread]').click();
    for(let i=0;i<60&&document.querySelector('#datePage').inert;i++)await new Promise(r=>setTimeout(r,100));
    return {count:bubbles.length,opening,empty,scroll:[before,sc.scrollTop],
      overflow:document.documentElement.scrollWidth-window.innerWidth};`);
  assert.equal(dialog.count,2,'同篇多处气泡各自对应自己的目标');
  assert.ok(dialog.opening.quote.length>0,'气泡打开对应原文引用');
  assert.ok(dialog.opening.msg.length>0,'多轮回复归属同一对话');
  assert.equal(dialog.empty,0,'无对话不显示空气泡');
  assert.equal(dialog.scroll[0],dialog.scroll[1],'收起回复回到原阅读位置');
  assert.equal(dialog.overflow,0,'对话面板不造成横向溢出');
  console.log('OK: 390px 首页无重复卡片/日期活动提示、内容块顺序、语音条 3/10/30/90 秒、100 字两行折叠、气泡定位与滚动位置');
}

(async()=>{
  try{
    await waitFor(async()=>{try{return (await fetch(base+'/')).ok}catch{}},'本地服务启动');
    verifyStatic();await verifyCloud();const ctx=await verifyApi();await verifyBrowser(ctx);
    console.log('OK: PRODUCT_TIMELINE_SPEC.md 验收清单全部通过（本地/模拟，不含真实 Supabase 与实体手机）');
  }finally{
    try{ws?.close()}catch{};try{if(browser)killTree(browser)}catch{};server.kill();
    await Promise.all([browser?waitForExit(browser):Promise.resolve(),waitForExit(server)]);
    for(let i=0;i<10;i++){try{fs.rmSync(tmp,{recursive:true,force:true});break}catch{await sleep(250)}}
  }
})().catch(e=>{console.error('FAIL',e);process.exitCode=1});
