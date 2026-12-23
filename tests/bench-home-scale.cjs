// 数据增长后的首页读取量对比（隔离生成数据，不触碰真实日记）。
// 对比旧云端 /entries（全量正文+全量批注关联正文）与新契约（紧凑归档+对方最近 1 条+少量回复）。
const fs=require('node:fs'),os=require('node:os'),path=require('node:path'),cp=require('node:child_process');
const {DatabaseSync}=require('node:sqlite');
const root=path.resolve(__dirname,'..');
const tmp=fs.mkdtempSync(path.join(os.tmpdir(),'he-ni-scale-'));
for(const f of ['server.cjs','seed.cjs','photo-samples.cjs'])fs.copyFileSync(path.join(root,f),path.join(tmp,f));
// 先让 server.cjs 建表，再写入隔离样例数据。
const port=4241,base='http://127.0.0.1:'+port;
const server=cp.spawn(process.execPath,[path.join(tmp,'server.cjs')],{env:{...process.env,JOURNAL_PORT:String(port),JOURNAL_HOST:'127.0.0.1'},stdio:'ignore'});
const sleep=ms=>new Promise(r=>setTimeout(r,ms));
const waitForExit=proc=>new Promise(resolve=>{if(proc.exitCode!==null||proc.signalCode!==null)return resolve();const t=setTimeout(resolve,5000);proc.once('exit',()=>{clearTimeout(t);resolve()})});
(async()=>{
  for(let i=0;i<40;i++){try{if((await fetch(base+'/')).ok)break}catch{}await sleep(100)}
  const dbPath=path.join(tmp,'.private','journal.sqlite');
  const data=new DatabaseSync(dbPath);
  const text='今天沿着河边走了一段，路边有人遛狗，长椅上坐着两个说话的小孩。'.repeat(4);
  data.exec('BEGIN');
  const put=data.prepare('INSERT INTO entries(author,stamp,body) VALUES(?,?,?)');
  const note=data.prepare('INSERT INTO notes(entry,start,end,author,stamp,body) VALUES(?,?,?,?,?,?)');
  const start=new Date('2026-01-01T08:00:00+08:00').getTime();
  for(let d=0;d<365;d++){
    for(let k=0;k<2;k++){
      const stamp=new Date(start+d*86400000+k*36000000).toISOString();
      const id=Number(put.run(k?'B':'A',stamp,text).lastInsertRowid);
      if(d%2===0)note.run(id,0,10,k?'A':'B',stamp,'是那段河边的路吗？');
    }
  }
  data.exec('COMMIT');data.close();
  const accounts=JSON.parse(fs.readFileSync(path.join(tmp,'.private','accounts.json'),'utf8'));
  const login=await fetch(base+'/login',{method:'POST',headers:{'Content-Type':'application/json',Origin:base},body:JSON.stringify({id:'练习',password:accounts.A})});
  const cookie=login.headers.get('set-cookie').split(';')[0];
  const feed=await(await fetch(base+'/entries',{headers:{cookie}})).json();
  const localBytes=JSON.stringify(feed).length;
  const first=await(await fetch(base+'/entries/'+feed.archive[0].id,{headers:{cookie}})).json();
  const d=new Date(feed.archive[0].stamp),s=new Date(d.getFullYear(),d.getMonth(),d.getDate());
  const dateQ='?from='+encodeURIComponent(s.toISOString())+'&to='+encodeURIComponent(new Date(s.getTime()+86400000).toISOString());
  const dateBytes=(await(await fetch(base+'/date/'+feed.archive[0].id+dateQ,{headers:{cookie}})).text()).length;
  const read=new DatabaseSync(dbPath);
  const allEntries=read.prepare('SELECT * FROM entries').all();
  const allNotes=read.prepare('SELECT * FROM notes').all();
  read.close();
  const oldCloudBytes=JSON.stringify({entries:allEntries,notes:allNotes.map(n=>({...n,entries:{body:allEntries.find(e=>e.id===n.entry).body,stamp:allEntries.find(e=>e.id===n.entry).stamp}}))}).length;
  console.log(JSON.stringify({
    dataset:{entries:allEntries.length,notes:allNotes.length},
    localHomeBytes:localBytes,localDateBytes:dateBytes,localFullEntryBytes:JSON.stringify(first).length,
    oldCloudHomeBytes:oldCloudBytes,newCloudHomeEstimateBytes:JSON.stringify({who:'A',archive:allEntries.map(e=>({id:e.id,stamp:e.stamp})),latest:{id:allEntries.at(-1).id,author:allEntries.at(-1).author,stamp:allEntries.at(-1).stamp,preview:text,preview_truncated:false},recent:allNotes.slice(-3).map(n=>({...n,quote:text.slice(0,10)}))}).length
  },null,2));
})().catch(e=>{console.error(e);process.exitCode=1}).finally(async()=>{
  server.kill();await waitForExit(server);
  for(let i=0;i<10;i++){try{fs.rmSync(tmp,{recursive:true,force:true});break}catch{await sleep(250)}}
  process.exit(process.exitCode||0);
});
