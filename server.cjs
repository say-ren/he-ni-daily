'use strict';
const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { DatabaseSync } = require('node:sqlite');

const dir = path.join(__dirname, '.private');
fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
const accountFile = path.join(dir, 'accounts.json');
if (!fs.existsSync(accountFile)) {
  const accounts = Object.fromEntries(['A', 'B'].map(id => [id, crypto.randomBytes(18).toString('base64url')]));
  fs.writeFileSync(accountFile, JSON.stringify(accounts, null, 2), { flag: 'wx', mode: 0o600 });
}
const accounts = JSON.parse(fs.readFileSync(accountFile, 'utf8'));
const db = new DatabaseSync(path.join(dir, 'journal.sqlite'));
db.exec(`PRAGMA foreign_keys=ON;
CREATE TABLE IF NOT EXISTS entries(id INTEGER PRIMARY KEY, author TEXT NOT NULL, stamp TEXT NOT NULL, body TEXT NOT NULL, photo TEXT);
CREATE TABLE IF NOT EXISTS notes(id INTEGER PRIMARY KEY, entry INTEGER NOT NULL REFERENCES entries(id), start INTEGER NOT NULL, end INTEGER NOT NULL, author TEXT NOT NULL, stamp TEXT NOT NULL, body TEXT NOT NULL);
CREATE INDEX IF NOT EXISTS notes_entry ON notes(entry,start,end);
CREATE TABLE IF NOT EXISTS settings(key TEXT PRIMARY KEY, value TEXT NOT NULL);`);
if(!db.prepare('PRAGMA table_info(entries)').all().some(c=>c.name==='photo_at'))db.exec('ALTER TABLE entries ADD COLUMN photo_at INTEGER');
require('./seed.cjs')(db);
require('./photo-samples.cjs')(db);
db.exec('CREATE TABLE IF NOT EXISTS additions(id INTEGER PRIMARY KEY,entry INTEGER NOT NULL REFERENCES entries(id),stamp TEXT NOT NULL,body TEXT NOT NULL)');
for(const [column,type] of [['audio','TEXT'],['audio_seconds','INTEGER']])if(!db.prepare('PRAGMA table_info(notes)').all().some(c=>c.name===column))db.exec('ALTER TABLE notes ADD COLUMN '+column+' '+type);
for(const [column,type] of [['target',"TEXT NOT NULL DEFAULT 'text'"],['photo_at','INTEGER'],['block_key','TEXT']])if(!db.prepare('PRAGMA table_info(notes)').all().some(c=>c.name===column))db.exec('ALTER TABLE notes ADD COLUMN '+column+' '+type);
// 启用未读时将已有留言作为历史记录处理，避免首次打开出现大量旧提示。
if(!db.prepare('PRAGMA table_info(notes)').all().some(c=>c.name==='seen_at')){
  db.exec('ALTER TABLE notes ADD COLUMN seen_at TEXT');
  db.exec('UPDATE notes SET seen_at=stamp');
}
if(!db.prepare('PRAGMA table_info(entries)').all().some(c=>c.name==='seen_at')){
  db.exec('ALTER TABLE entries ADD COLUMN seen_at TEXT');
  db.exec('UPDATE entries SET seen_at=stamp');
}
for(const [column,type] of [['audio','TEXT'],['audio_seconds','INTEGER']])if(!db.prepare('PRAGMA table_info(entries)').all().some(c=>c.name===column))db.exec('ALTER TABLE entries ADD COLUMN '+column+' '+type);
// 多段语音片段：按创作顺序排列，position 仍是正文的 UTF-16 偏移（与照片、批注同口径）。
if(!db.prepare('PRAGMA table_info(entries)').all().some(c=>c.name==='segments'))db.exec("ALTER TABLE entries ADD COLUMN segments TEXT NOT NULL DEFAULT '[]'");
const sessions = new Map();
function json(res, status, value) {
  res.writeHead(status, {'Content-Type':'application/json; charset=utf-8'});
  res.end(JSON.stringify(value));
}
function fail(status, message) { throw Object.assign(new Error(message), { status }); }
async function payload(req) {
  if (req.headers['content-type'] !== 'application/json') fail(415,'请求格式有误');
  const chunks = [];
  let bytes = 0;
  for await (const chunk of req) {
    bytes += chunk.length;
    if (bytes > 12000000) fail(413,'文件太大');
    chunks.push(chunk);
  }
  try {return JSON.parse(Buffer.concat(chunks).toString()) || {};} catch {fail(400,'内容无效');}
}
function requestStamp(data){
  if(data.stamp!==undefined&&!Number.isFinite(Date.parse(data.stamp)))fail(400,'保存时间无效');
  return data.stamp||new Date().toISOString();
}
function audioFields(data){
  const audio=data.audio||null,seconds=data.audio_seconds||null;
  if(audio&&(typeof audio!=='string'||!/^data:audio\/(webm|mp4|ogg|wav|x-wav)(;codecs=[^;,]+)?;base64,[A-Za-z0-9+/]+=*$/.test(audio)||Buffer.from(audio.split(',')[1],'base64').length>4000000||!Number.isInteger(seconds)||seconds<1||seconds>120))fail(400,'语音格式或长度无效');
  return {audio,seconds:audio?seconds:null};
}
// 片段数组顺序即创作顺序。旧日记的照片与单段语音折算成兼容片段，旧行本身不改写。
function segmentsOf(row){
  const body=row.body||'';let list=[];
  try{list=JSON.parse(row.segments||'[]')}catch{}
  if(!Array.isArray(list))list=[];
  const clamp=p=>Math.max(0,Math.min(body.length,p));
  list=list.filter(s=>s&&Number.isSafeInteger(s.position)&&(s.kind==='photo'||s.kind==='voice'))
    .map(s=>s.kind==='photo'?{kind:'photo',position:clamp(s.position)}
      :{kind:'voice',position:clamp(s.position),audio:s.audio,audio_seconds:s.audio_seconds});
  if(!list.length&&(row.photo||row.audio)){
    if(row.photo)list.push({kind:'photo',position:clamp(row.photo_at??body.length)});
    if(row.audio)list.push({kind:'voice',position:body.length,audio:row.audio,audio_seconds:row.audio_seconds,legacy:true});
    list.sort((a,b)=>a.position-b.position||(a.kind==='photo'?-1:1)-(b.kind==='photo'?-1:1));
  }
  return list.map((s,i)=>({...s,index:s.kind==='voice'?list.slice(0,i).filter(v=>v.kind==='voice').length:-1}));
}
function segmentFields(data,body){
  if(data.segments===undefined)return null;
  if(!Array.isArray(data.segments)||data.segments.length>20)fail(400,'内容片段格式无效');
  return data.segments.map(s=>{
    if(!s||!Number.isSafeInteger(s.position)||s.position<0||s.position>body.length)fail(400,'内容片段位置无效');
    if(s.kind==='photo')return {kind:'photo',position:s.position};
    if(s.kind!=='voice')fail(400,'内容片段类型无效');
    const {audio,seconds}=audioFields({audio:s.audio,audio_seconds:s.audio_seconds});
    if(!audio)fail(400,'语音片段内容无效');
    return {kind:'voice',position:s.position,audio,audio_seconds:seconds};
  });
}
function clean(value,max) {
  if (typeof value !== 'string' || !value.trim() || value.length > max) fail(400,'内容为空或过长');
  return value.trim();
}
const previewOf=body=>Array.from(body.replace(/[\r\n]/g,'')).length<=100?body:Array.from(body).slice(0,120).join('');
const truncatedOf=body=>Array.from(body.replace(/[\r\n]/g,'')).length>100;
const dayBounds=stamp=>{const d=new Date(stamp),start=new Date(d.getFullYear(),d.getMonth(),d.getDate());return [start.toISOString(),new Date(start.getTime()+86400000).toISOString()]};
// 对方按日写下的日记数/回复数：只统计另一个账户，不维护查看时间戳或逐条已读状态。
const dateKey=stamp=>{const d=new Date(stamp);return Number.isNaN(d.getTime())?null:d.toLocaleDateString('sv-SE')};
function activityOf(who){
  const other=who==='A'?'B':'A',byDate=new Map();
  const bump=(rows,field)=>{for(const row of rows){
    if(!Number.isFinite(Date.parse(row.stamp)))continue;
    const key=dateKey(row.stamp);if(!key)continue;
    const value=byDate.get(key)||{date:key,entries:0,notes:0};value[field]++;byDate.set(key,value);
  }};
  bump(db.prepare('SELECT stamp FROM entries WHERE author=?').all(other),'entries');
  bump(db.prepare('SELECT entries.stamp FROM notes JOIN entries ON entries.id=notes.entry WHERE notes.author=?').all(other),'notes');
  return [...byDate.values()];
}
function activityItemsOf(who){
  const other=who==='A'?'B':'A';
  const entries=db.prepare('SELECT id,stamp FROM entries WHERE author=? ORDER BY stamp DESC,id DESC').all(other)
    .map(v=>({kind:'entry',id:v.id,entry:v.id,stamp:v.stamp}));
  const notes=db.prepare('SELECT id,entry,stamp FROM notes WHERE author=? ORDER BY stamp DESC,id DESC').all(other)
    .map(v=>({kind:'note',id:v.id,entry:v.entry,stamp:v.stamp}));
  return [...entries,...notes].sort((a,b)=>Date.parse(b.stamp)-Date.parse(a.stamp)||b.id-a.id);
}
function threadsOf(id){
  return db.prepare('SELECT start,end,target,photo_at,block_key,count(*) AS count FROM notes WHERE entry=? GROUP BY start,end,target,photo_at,block_key').all(id)
    .map(r=>({entry:id,start:r.start,end:r.end,target:r.target||'text',photo_at:r.photo_at??null,block_key:r.block_key??null,count:r.count}));
}
const server=http.createServer(async(req,res)=>{
  res.setHeader('Cache-Control','no-store');
  res.setHeader('X-Content-Type-Options','nosniff');
  res.setHeader('Referrer-Policy','no-referrer');
  res.setHeader('Content-Security-Policy',"default-src 'self'; script-src 'self' 'unsafe-inline'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; media-src 'self' data: blob:; frame-ancestors 'none'; base-uri 'none'");
  try {
    const route=new URL(req.url,'http://localhost').pathname;
    if(req.method==='GET' && ['/','/app.js','/app.bundle.js','/config.js','/cloud.js','/experience.css','/vendor/pdf-lib.min.js'].includes(route)){
      res.writeHead(200,{'Content-Type':route==='/'?'text/html; charset=utf-8':route.endsWith('.css')?'text/css; charset=utf-8':'text/javascript; charset=utf-8'});
      return res.end(fs.readFileSync(path.join(__dirname,'site',route==='/'?'index.html':route.slice(1))));
    }
    const token=(req.headers.cookie||'').match(/(?:^|; )session=([\w-]+)/)?.[1];
    const session=sessions.get(token);
    const who=session && session.expiry>Date.now()?session.id:null;
    const post=req.method==='POST';
    if(post && req.headers.origin !== 'http://'+req.headers.host) fail(403,'来源无效');
    if(post && route==='/login'){
      const {id:username,password}=await payload(req);
      const id=username==='练习'?'A':username==='茜茜'?'B':'';
      if(!Object.hasOwn(accounts,id)||accounts[id]!==password) fail(401,'账户或口令有误');
      const key=crypto.randomBytes(32).toString('base64url');
      sessions.set(key,{id,expiry:Date.now()+86400000});
      res.setHeader('Set-Cookie','session='+key+'; HttpOnly; SameSite=Strict; Path=/; Max-Age=86400');
      return json(res,200,{id});
    }
    if(!who) fail(401,'请登录');
    if(req.method==='GET' && route==='/export'){
      res.setHeader('Content-Disposition','attachment; filename="journal-backup.json"');
      const exported=db.prepare('SELECT * FROM entries ORDER BY id').all().map(row=>{const {audio,segments,...item}=row;return {...item,segments:segmentsOf(row)}});
      return json(res,200,{version:1,exported:new Date().toISOString(),entries:exported,notes:db.prepare('SELECT * FROM notes ORDER BY id').all(),additions:db.prepare('SELECT * FROM additions ORDER BY id').all()});
    }
    if(post && route==='/logout'){
      sessions.delete(token);res.setHeader('Set-Cookie','session=; Path=/; Max-Age=0; HttpOnly; SameSite=Strict');return json(res,200,{});
    }
    if(!post && req.method==='GET' && route==='/entries'){
      const unread=db.prepare('SELECT entries.stamp FROM notes JOIN entries ON entries.id=notes.entry WHERE notes.author<>? AND notes.seen_at IS NULL').all(who);
      const unreadByDate=new Map();for(const row of unread){const date=dateKey(row.stamp);unreadByDate.set(date,(unreadByDate.get(date)||0)+1)}
      for(const row of db.prepare('SELECT stamp FROM entries WHERE author<>? AND seen_at IS NULL').all(who)){
        const date=dateKey(row.stamp);unreadByDate.set(date,(unreadByDate.get(date)||0)+1);
      }
      return json(res,200,{who,voiceReady:true,entryVoiceReady:true,photoNotesReady:true,blockNotesReady:true,segmentsReady:true,
        unreadReady:true,unread:[...unreadByDate].map(([date,count])=>({date,count})),activity:activityOf(who),activityItems:activityItemsOf(who),
        first:db.prepare("SELECT value FROM settings WHERE key='first'").get()?.value,
        archive:db.prepare('SELECT id,stamp FROM entries ORDER BY stamp DESC,id DESC').all()});
    }
    if(req.method==='GET' && /^\/date\/\d+$/.test(route)){
      const id=Number(route.split('/')[2]),selected=db.prepare('SELECT stamp FROM entries WHERE id=?').get(id);
      if(!selected)fail(404,'记录不存在');
      const q=new URL(req.url,'http://localhost').searchParams;
      const [from,to]=(q.get('from')&&q.get('to'))?[q.get('from'),q.get('to')]:dayBounds(selected.stamp);
      const rows=db.prepare(`SELECT id,author,stamp,body,audio,photo,photo_at,audio_seconds,segments,seen_at,
        CASE WHEN length(replace(replace(body,char(13),''),char(10),''))<=100 THEN body ELSE substr(body,1,120) END AS preview,
        CASE WHEN length(replace(replace(body,char(13),''),char(10),''))<=100 THEN 0 ELSE 1 END AS preview_truncated,
        (SELECT count(*) FROM notes WHERE entry=entries.id) AS reply_count,
        (SELECT count(*) FROM notes WHERE entry=entries.id AND author<>? AND seen_at IS NULL) AS unread_count
        FROM entries WHERE julianday(stamp)>=julianday(?) AND julianday(stamp)<julianday(?) ORDER BY stamp ASC,id ASC`).all(who,from,to);
      return json(res,200,{stamp:selected.stamp,from,to,entries:rows.map(({preview_truncated,segments,body,audio,audio_seconds,...item})=>{
        const ordered=segmentsOf({body,segments,audio,audio_seconds,photo:item.photo,photo_at:item.photo_at});
        const voice=ordered.filter(s=>s.kind==='voice').map(s=>({index:s.index,position:s.position,audio_seconds:s.audio_seconds}));
        // 日期页有序预览块：文字按片段位置切片后各自做 100 字摘要，换行与段落不拆块。
        const blocks=[];let cursor=0;
        const pushText=(value,a,b)=>{if(value&&value.trim())blocks.push({kind:'text',preview:previewOf(value),truncated:truncatedOf(value),start:a,end:b})};
        for(const s of ordered){
          const pos=Math.max(cursor,Math.min(body.length,Number(s.position)||0));
          if(pos>cursor){pushText(body.slice(cursor,pos),cursor,pos);cursor=pos}
          if(s.kind==='photo')blocks.push({kind:'photo'});
          else if(s.kind==='voice')blocks.push({kind:'voice',index:s.index,audio_seconds:s.audio_seconds});
        }
        if(cursor<body.length)pushText(body.slice(cursor),cursor,body.length);
        return {...item,audio_seconds:audio_seconds??voice[0]?.audio_seconds??null,
          entry_unread:item.author!==who&&!item.seen_at,
          preview_truncated:Boolean(preview_truncated),voice_segments:voice,
          segments:ordered.map(({kind,position,index,audio_seconds:seconds})=>({kind,position,index,audio_seconds:seconds})),
          blocks,threads:threadsOf(item.id)};
      })});
    }
    if(req.method==='GET' && /^\/entry-voice\/\d+(?:\/\d+)?$/.test(route)){
      const [,,id,index]=route.split('/');
      const row=db.prepare('SELECT body,audio,audio_seconds,segments,photo,photo_at FROM entries WHERE id=?').get(Number(id));
      const part=row?segmentsOf(row).filter(s=>s.kind==='voice')[Number(index||0)]:null;
      if(!part)fail(404,'语音不存在');return json(res,200,{audio:part.audio,audio_seconds:part.audio_seconds});
    }
    if(req.method==='GET' && /^\/note-voice\/\d+$/.test(route)){
      const row=db.prepare('SELECT audio,audio_seconds FROM notes WHERE id=?').get(Number(route.split('/')[2]));
      if(!row?.audio)fail(404,'语音不存在');return json(res,200,row);
    }
    if(req.method==='GET' && /^\/entries\/\d+$/.test(route)){
      const id=Number(route.split('/')[2]),entry=db.prepare('SELECT * FROM entries WHERE id=?').get(id);
      if(!entry)fail(404,'记录不存在');
      const q=new URL(req.url,'http://localhost').searchParams;
      const [from,to]=(q.get('from')&&q.get('to'))?[q.get('from'),q.get('to')]:dayBounds(entry.stamp);
      const all=db.prepare('SELECT id,stamp FROM entries ORDER BY stamp DESC,id DESC').all(),pos=all.findIndex(v=>v.id===id);
      const {segments,...detail}=entry;
      return json(res,200,{entry:{...detail,segments:segmentsOf(entry)},additions:db.prepare('SELECT * FROM additions WHERE entry=? ORDER BY id').all(id),notes:db.prepare('SELECT * FROM notes WHERE entry=? ORDER BY id').all(id),
        paging:{day:all.filter(v=>Date.parse(v.stamp)>=Date.parse(from)&&Date.parse(v.stamp)<Date.parse(to)),newer:all[pos-1]||null,older:all[pos+1]||null}});
    }
    if(post && route==='/entries'){
      const data=await payload(req),photo=data.photo||null,{audio,seconds}=audioFields(data);
      if(typeof data.body!=='string'||data.body.length>50000)fail(400,'内容为空或过长');
      const body=data.body.trim(),segments=segmentFields(data,body);
      if(!body&&!audio&&!segments?.length)fail(400,'先写内容或录一段语音');
      if(photo && (typeof photo!=='string'||!/^data:image\/jpeg;base64,[A-Za-z0-9+/]+=*$/.test(photo)))fail(400,'照片格式无效');
      const stamp=requestStamp(data);
      db.exec('BEGIN IMMEDIATE');
      try{
        const existing=data.clientId?db.prepare('SELECT id FROM entries WHERE author=? AND stamp=? AND body=?').get(who,stamp,body):null;
        if(existing){db.exec('COMMIT');return json(res,200,{id:existing.id})}
        const result=db.prepare('INSERT INTO entries(author,stamp,body,photo,photo_at,audio,audio_seconds,segments) VALUES(?,?,?,?,?,?,?,?)').run(who,stamp,body,photo,Number.isSafeInteger(data.photoAt)?Math.max(0,Math.min(body.length,data.photoAt)):body.length,audio,seconds,JSON.stringify(segments||[]));
        db.prepare("INSERT OR IGNORE INTO settings VALUES('first',?)").run(JSON.stringify({stamp,author:who}));
        db.exec('COMMIT');return json(res,201,{id:Number(result.lastInsertRowid)});
      }catch(err){db.exec('ROLLBACK');throw err;}
    }
    if(post && route==='/additions'){
      const {entry,body}=await payload(req);
      if(db.prepare('SELECT author FROM entries WHERE id=?').get(entry)?.author!==who)fail(403,'仅作者可补记');
      db.prepare('INSERT INTO additions(entry,stamp,body) VALUES(?,?,?)').run(entry,new Date().toISOString(),clean(body,50000));return json(res,201,{});
    }
    if(post && route==='/entries/seen'){
      const data=await payload(req);
      if(!Number.isSafeInteger(data.id)||data.id<1)fail(400,'日记标识无效');
      const result=db.prepare('UPDATE entries SET seen_at=? WHERE id=? AND author<>? AND seen_at IS NULL')
        .run(new Date().toISOString(),data.id,who);
      return json(res,200,{seen:result.changes});
    }
    if(post && route==='/notes/seen'){
      const data=await payload(req),ids=data.ids;
      if(!Array.isArray(ids)||ids.length>100||ids.some(id=>!Number.isSafeInteger(id)||id<1))fail(400,'留言标识无效');
      if(!ids.length)return json(res,200,{seen:0});
      const placeholders=ids.map(()=>'?').join(',');
      const result=db.prepare('UPDATE notes SET seen_at=? WHERE id IN ('+placeholders+') AND author<>? AND seen_at IS NULL')
        .run(new Date().toISOString(),...ids,who);
      return json(res,200,{seen:result.changes});
    }
    if(post && route==='/notes'){
      const data=await payload(req),{entry,start,end,body}=data;
      if(data.target!==undefined&&!['photo','text','block'].includes(data.target))fail(400,'回应目标无效');
      const target=data.target||'text';
      if(![entry,start,end].every(Number.isSafeInteger))fail(400,'原文位置无效');
      const row=db.prepare('SELECT body,audio,audio_seconds,segments,photo,photo_at FROM entries WHERE id=?').get(entry);
      if(!row)fail(400,'记录不存在');
      if(target!=='block'&&data.block_key!=null||target==='block'&&data.photo_at!=null)fail(400,'内容块留言目标无效');
      const hasVoice=!!row.audio||segmentsOf(row).some(s=>s.kind==='voice');
      let photoAt=null,blockKey=null;
      if(target==='photo'){
        if(!row.photo||start!==0||end!==0||!Number.isSafeInteger(data.photo_at)||data.photo_at!==(row.photo_at??0))fail(400,'照片回应目标无效');
        photoAt=data.photo_at;
      }else if(target==='block'){
        blockKey=String(data.block_key||'');
        const text=/^text:(\d+):(\d+)$/.exec(blockKey),voice=/^voice:(\d+)$/.exec(blockKey);
        let textBlock=false,cursor=0;
        if(text){
          for(const segment of segmentsOf(row)){
            const pos=segment.position;
            if(pos>cursor){if(Number(text[1])===cursor&&Number(text[2])===pos&&row.body.slice(cursor,pos).trim())textBlock=true;cursor=pos}
          }
          if(cursor<row.body.length&&Number(text[1])===cursor&&Number(text[2])===row.body.length&&row.body.slice(cursor).trim())textBlock=true;
        }
        const valid=text?textBlock:
          voice?Number(voice[1])<segmentsOf(row).filter(s=>s.kind==='voice').length:
          blockKey==='photo:0'&&!!row.photo;
        if(start!==0||end!==0||!valid)fail(400,'内容块留言目标无效');
      }else if(start<0||end<start||end===start&&!(start===0&&hasVoice)||end>row.body.length)fail(400,'原文位置无效');
      const {audio,seconds}=audioFields(data);
      if(typeof body!=='string'||body.length>4000||!body.trim()&&!audio)fail(400,'先写内容或录一段语音');
      const text=body.trim(),stamp=requestStamp(data);
      db.exec('BEGIN IMMEDIATE');
      try{
        const existing=data.clientId?db.prepare('SELECT * FROM notes WHERE entry=? AND start=? AND end=? AND target=? AND photo_at IS ? AND block_key IS ? AND author=? AND stamp=? AND body=?').get(entry,start,end,target,photoAt,blockKey,who,stamp,text):null;
        if(existing){db.exec('COMMIT');return json(res,200,{note:existing})}
        const created=db.prepare('INSERT INTO notes(entry,start,end,target,photo_at,block_key,author,stamp,body,audio,audio_seconds) VALUES(?,?,?,?,?,?,?,?,?,?,?)').run(entry,start,end,target,photoAt,blockKey,who,stamp,text,audio,seconds);
        const note=db.prepare('SELECT * FROM notes WHERE id=?').get(created.lastInsertRowid);
        db.exec('COMMIT');return json(res,201,{note});
      }catch(error){db.exec('ROLLBACK');throw error}
    }
    fail(404,'页面不存在');
  } catch(err){if(res.headersSent){res.end();return}json(res,err.status||500,{error:err.status?err.message:'保存或读取失败'});}
});
server.listen(Number(process.env.JOURNAL_PORT||4186),process.env.JOURNAL_HOST||'127.0.0.1');




