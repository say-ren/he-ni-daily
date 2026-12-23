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
for(const [column,type] of [['target',"TEXT NOT NULL DEFAULT 'text'"],['photo_at','INTEGER']])if(!db.prepare('PRAGMA table_info(notes)').all().some(c=>c.name===column))db.exec('ALTER TABLE notes ADD COLUMN '+column+' '+type);
for(const [column,type] of [['audio','TEXT'],['audio_seconds','INTEGER']])if(!db.prepare('PRAGMA table_info(entries)').all().some(c=>c.name===column))db.exec('ALTER TABLE entries ADD COLUMN '+column+' '+type);
// 云端草稿的本地对照：独立表，未发布内容不写入 entries/notes；仅作者本人可见。
db.exec(`CREATE TABLE IF NOT EXISTS drafts(
  id INTEGER PRIMARY KEY, author TEXT NOT NULL, kind TEXT NOT NULL CHECK(kind IN ('entry','note')),
  body TEXT NOT NULL DEFAULT '', audio TEXT, audio_seconds INTEGER, photo TEXT, photo_position INTEGER,
  entry INTEGER, start INTEGER, "end" INTEGER, target TEXT NOT NULL DEFAULT 'text', photo_at INTEGER,
  client_id TEXT NOT NULL, stamp TEXT NOT NULL, created TEXT NOT NULL,
  UNIQUE(author,client_id));
CREATE INDEX IF NOT EXISTS drafts_author_created ON drafts(author,created DESC,id DESC)`);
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
const draftSelect='SELECT * FROM drafts';
function ownDraft(id,who,kind){
  if(!Number.isSafeInteger(id))fail(400,'草稿标识无效');
  const row=db.prepare(draftSelect+' WHERE id=? AND author=?').get(id,who);
  if(!row)fail(404,'草稿不存在');
  if(kind&&row.kind!==kind)fail(400,'草稿类型不符');
  return row;
}
function draftFields(data){
  if(data.kind!=='entry'&&data.kind!=='note')fail(400,'草稿类型无效');
  const body=typeof data.body==='string'?data.body:'';
  if(body.length>50000)fail(400,'草稿内容过长');
  const {audio,seconds}=audioFields(data);
  const photo=data.photo||null;
  if(photo&&(typeof photo!=='string'||!/^data:image\/jpeg;base64,[A-Za-z0-9+/]+=*$/.test(photo)))fail(400,'照片格式无效');
  const stamp=requestStamp(data);
  let entry=null,start=null,end=null,target='text',photoAt=null,position=null;
  if(data.kind==='note'){
    if(![data.entry,data.start,data.end].every(Number.isSafeInteger))fail(400,'回应位置无效');
    if(data.target!==undefined&&data.target!=='photo'&&data.target!=='text')fail(400,'回应目标无效');
    target=data.target==='photo'?'photo':'text';
    entry=data.entry;start=data.start;end=data.end;
    const row=db.prepare('SELECT body,audio,photo,photo_at FROM entries WHERE id=?').get(entry);
    if(!row)fail(400,'记录不存在');
    if(target==='photo'){
      if(!row.photo||start!==0||end!==0||!Number.isSafeInteger(data.photo_at)||data.photo_at!==(row.photo_at??0))fail(400,'照片回应目标无效');
      photoAt=data.photo_at;
    }else if(start<0||end<start||end===start&&!(start===0&&row.audio)||end>row.body.length)fail(400,'原文位置无效');
  }else{
    if(photo&&Number.isSafeInteger(data.photoAt))position=Math.max(0,Math.min(body.length,data.photoAt));
    if(photo&&position===null)position=body.length;
  }
  return {kind:data.kind,body,audio,audio_seconds:seconds,photo,photo_position:position,
    entry,start,end,target,photo_at:photoAt,stamp};
}
function clean(value,max) {
  if (typeof value !== 'string' || !value.trim() || value.length > max) fail(400,'内容为空或过长');
  return value.trim();
}
const previewOf=body=>Array.from(body.replace(/[\r\n]/g,'')).length<=100?body:Array.from(body).slice(0,120).join('');
const truncatedOf=body=>Array.from(body.replace(/[\r\n]/g,'')).length>100;
const dayBounds=stamp=>{const d=new Date(stamp),start=new Date(d.getFullYear(),d.getMonth(),d.getDate());return [start.toISOString(),new Date(start.getTime()+86400000).toISOString()]};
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
      return json(res,200,{version:1,exported:new Date().toISOString(),entries:db.prepare('SELECT * FROM entries ORDER BY id').all(),notes:db.prepare('SELECT * FROM notes ORDER BY id').all(),additions:db.prepare('SELECT * FROM additions ORDER BY id').all(),drafts:db.prepare('SELECT * FROM drafts WHERE author=? ORDER BY id').all(who)});
    }
    if(post && route==='/logout'){
      sessions.delete(token);res.setHeader('Set-Cookie','session=; Path=/; Max-Age=0; HttpOnly; SameSite=Strict');return json(res,200,{});
    }
    if(!post && req.method==='GET' && route==='/entries'){
      const other=who==='A'?'B':'A';
      const recent=db.prepare(`
        SELECT n.entry,n.start,n.end,n.target,n.photo_at,n.body,n.stamp,n.audio_seconds,e.body AS original,e.stamp AS written
        FROM notes n JOIN entries e ON e.id=n.entry
        WHERE n.author=? AND n.id IN (SELECT max(id) FROM notes WHERE author=? GROUP BY entry,start,end,target)
        ORDER BY n.id DESC LIMIT 3`).all(other,other).map(({original,...item})=>({...item,
          quote:item.target==='photo'?'照片':original.slice(item.start,item.end)||'这条语音'}));
      const latestRow=db.prepare('SELECT id,author,stamp,body,audio_seconds FROM entries WHERE author=? ORDER BY stamp DESC,id DESC LIMIT 1').get(other);
      const latest=latestRow?{id:latestRow.id,author:latestRow.author,stamp:latestRow.stamp,preview:previewOf(latestRow.body),preview_truncated:truncatedOf(latestRow.body),audio_seconds:latestRow.audio_seconds}:null;
      return json(res,200,{who,recent,latest,voiceReady:true,entryVoiceReady:true,photoNotesReady:true,draftReady:true,first:db.prepare("SELECT value FROM settings WHERE key='first'").get()?.value,
        archive:db.prepare('SELECT id,stamp FROM entries ORDER BY stamp DESC,id DESC').all()});
    }
    if(req.method==='GET' && /^\/date\/\d+$/.test(route)){
      const id=Number(route.split('/')[2]),selected=db.prepare('SELECT stamp FROM entries WHERE id=?').get(id);
      if(!selected)fail(404,'记录不存在');
      const q=new URL(req.url,'http://localhost').searchParams;
      const [from,to]=(q.get('from')&&q.get('to'))?[q.get('from'),q.get('to')]:dayBounds(selected.stamp);
      const rows=db.prepare(`SELECT id,author,stamp,photo,photo_at,audio_seconds,
        CASE WHEN length(replace(replace(body,char(13),''),char(10),''))<=100 THEN body ELSE substr(body,1,120) END AS preview,
        CASE WHEN length(replace(replace(body,char(13),''),char(10),''))<=100 THEN 0 ELSE 1 END AS preview_truncated,
        (SELECT count(*) FROM notes WHERE entry=entries.id) AS reply_count
        FROM entries WHERE julianday(stamp)>=julianday(?) AND julianday(stamp)<julianday(?) ORDER BY stamp ASC,id ASC`).all(from,to);
      return json(res,200,{stamp:selected.stamp,from,to,entries:rows.map(({preview_truncated,...item})=>({...item,preview_truncated:Boolean(preview_truncated)}))});
    }
    if(req.method==='GET' && route==='/drafts'){
      return json(res,200,{drafts:db.prepare(draftSelect+' WHERE author=? ORDER BY created DESC,id DESC').all(who)});
    }
    if(req.method==='GET' && /^\/draft-voice\/\d+$/.test(route)){
      const row=db.prepare('SELECT audio,audio_seconds FROM drafts WHERE id=? AND author=?').get(Number(route.split('/')[2]),who);
      if(!row?.audio)fail(404,'语音不存在');return json(res,200,row);
    }
    // 保存/更新云端草稿的本地对照：clientId 幂等，draftId 只更新本人草稿。
    if(post && route==='/drafts'){
      const data=await payload(req),f=draftFields(data);
      if(data.draftId!==undefined){
        const own=ownDraft(data.draftId,who);
        db.prepare(`UPDATE drafts SET kind=?,body=?,audio=?,audio_seconds=?,photo=?,photo_position=?,entry=?,start=?,
          "end"=?,target=?,photo_at=?,stamp=? WHERE id=? AND author=?`)
          .run(f.kind,f.body,f.audio,f.audio_seconds,f.photo,f.photo_position,f.entry,f.start,f.end,f.target,f.photo_at,f.stamp,own.id,who);
        return json(res,200,{draft:ownDraft(own.id,who)});
      }
      if(typeof data.clientId!=='string'||!/^[a-zA-Z0-9-]{16,64}$/.test(data.clientId))fail(400,'保存标识无效，请刷新后重试');
      db.exec('BEGIN IMMEDIATE');
      try{
        const existing=db.prepare(draftSelect+' WHERE author=? AND client_id=?').get(who,data.clientId);
        if(existing){db.exec('COMMIT');return json(res,200,{draft:existing})}
        const created=new Date().toISOString();
        const result=db.prepare(`INSERT INTO drafts(author,kind,body,audio,audio_seconds,photo,photo_position,entry,start,"end",target,photo_at,client_id,stamp,created)
          VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`).run(who,f.kind,f.body,f.audio,f.audio_seconds,f.photo,f.photo_position,f.entry,f.start,f.end,f.target,f.photo_at,data.clientId,f.stamp,created);
        const draft=db.prepare(draftSelect+' WHERE id=?').get(Number(result.lastInsertRowid));
        db.exec('COMMIT');return json(res,201,{draft});
      }catch(error){db.exec('ROLLBACK');throw error}
    }
    if(post && route==='/drafts/delete'){
      const {id}=await payload(req),own=ownDraft(id,who);
      db.prepare('DELETE FROM drafts WHERE id=? AND author=?').run(own.id,who);
      return json(res,200,{});
    }
    if(req.method==='GET' && /^\/entry-voice\/\d+$/.test(route)){
      const row=db.prepare('SELECT audio,audio_seconds FROM entries WHERE id=?').get(Number(route.split('/')[2]));
      if(!row?.audio)fail(404,'语音不存在');return json(res,200,row);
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
      return json(res,200,{entry,additions:db.prepare('SELECT * FROM additions WHERE entry=? ORDER BY id').all(id),notes:db.prepare('SELECT * FROM notes WHERE entry=? ORDER BY id').all(id),
        paging:{day:all.filter(v=>Date.parse(v.stamp)>=Date.parse(from)&&Date.parse(v.stamp)<Date.parse(to)),newer:all[pos-1]||null,older:all[pos+1]||null}});
    }
    if(post && route==='/entries'){
      const data=await payload(req),photo=data.photo||null,{audio,seconds}=audioFields(data);
      if(typeof data.body!=='string'||data.body.length>50000||!data.body.trim()&&!audio)fail(400,'先写内容或录一段语音');
      const body=data.body.trim();
      if(photo && (typeof photo!=='string'||!/^data:image\/jpeg;base64,[A-Za-z0-9+/]+=*$/.test(photo)))fail(400,'照片格式无效');
      const stamp=requestStamp(data);
      // 发布草稿：校验本人草稿，成功后才在同一事务里删除；失败/断网时草稿保留。
      // 草稿已删除时仍允许带同一 clientId 的重试走幂等分支，避免响应丢失导致重复发表。
      const draft=data.draftId===undefined?null:db.prepare(draftSelect+' WHERE id=? AND author=?').get(data.draftId,who);
      if(data.draftId!==undefined&&draft&&draft.kind!=='entry')fail(400,'草稿类型不符');
      const position=Number.isSafeInteger(data.photoAt)?data.photoAt:(draft?.photo_position??body.length);
      const drop=()=>{if(draft)db.prepare('DELETE FROM drafts WHERE id=? AND author=?').run(draft.id,who)};
      db.exec('BEGIN IMMEDIATE');
      try{
        const existing=data.clientId?db.prepare('SELECT id FROM entries WHERE author=? AND stamp=? AND body=?').get(who,stamp,body):null;
        if(existing){drop();db.exec('COMMIT');return json(res,200,{id:existing.id})}
        const result=db.prepare('INSERT INTO entries(author,stamp,body,photo,photo_at,audio,audio_seconds) VALUES(?,?,?,?,?,?,?)').run(who,stamp,body,photo,Math.max(0,Math.min(body.length,position)),audio,seconds);
        db.prepare("INSERT OR IGNORE INTO settings VALUES('first',?)").run(JSON.stringify({stamp,author:who}));
        drop();db.exec('COMMIT');return json(res,201,{id:Number(result.lastInsertRowid)});
      }catch(err){db.exec('ROLLBACK');throw err;}
    }
    if(post && route==='/additions'){
      const {entry,body}=await payload(req);
      if(db.prepare('SELECT author FROM entries WHERE id=?').get(entry)?.author!==who)fail(403,'仅作者可补记');
      db.prepare('INSERT INTO additions(entry,stamp,body) VALUES(?,?,?)').run(entry,new Date().toISOString(),clean(body,50000));return json(res,201,{});
    }
    if(post && route==='/notes'){
      const data=await payload(req);
      // 从草稿发布时，回应目标以草稿记录为准（含照片回应的 target='photo' 与 photo_at）。
      // 草稿已删除时允许同一 clientId 的重试命中幂等分支，不重复写入。
      const draft=data.draftId===undefined?null:db.prepare(draftSelect+' WHERE id=? AND author=?').get(data.draftId,who);
      if(data.draftId!==undefined&&draft&&draft.kind!=='note')fail(400,'草稿类型不符');
      if(draft){data.target=draft.target;if(draft.target==='photo')data.photo_at=draft.photo_at}
      const {entry,start,end,body}=draft?{...data,entry:draft.entry,start:draft.start,end:draft.end}:data;
      if(data.target!==undefined&&data.target!=='photo'&&data.target!=='text')fail(400,'回应目标无效');
      const target=data.target==='photo'?'photo':'text';
      if(![entry,start,end].every(Number.isSafeInteger))fail(400,'原文位置无效');
      const row=db.prepare('SELECT body,audio,photo,photo_at FROM entries WHERE id=?').get(entry);
      if(!row)fail(400,'记录不存在');
      let photoAt=null;
      if(target==='photo'){
        if(!row.photo||start!==0||end!==0||!Number.isSafeInteger(data.photo_at)||data.photo_at!==(row.photo_at??0))fail(400,'照片回应目标无效');
        photoAt=data.photo_at;
      }else if(start<0||end<start||end===start&&!(start===0&&row.audio)||end>row.body.length)fail(400,'原文位置无效');
      const {audio,seconds}=audioFields(data);
      if(typeof body!=='string'||body.length>4000||!body.trim()&&!audio)fail(400,'先写内容或录一段语音');
      const text=body.trim(),stamp=requestStamp(data);
      const drop=()=>{if(draft)db.prepare('DELETE FROM drafts WHERE id=? AND author=?').run(draft.id,who)};
      db.exec('BEGIN IMMEDIATE');
      try{
        const existing=data.clientId?db.prepare('SELECT * FROM notes WHERE entry=? AND start=? AND end=? AND target=? AND photo_at IS ? AND author=? AND stamp=? AND body=?').get(entry,start,end,target,photoAt,who,stamp,text):null;
        if(existing){drop();db.exec('COMMIT');return json(res,200,{note:existing})}
        const created=db.prepare('INSERT INTO notes(entry,start,end,target,photo_at,author,stamp,body,audio,audio_seconds) VALUES(?,?,?,?,?,?,?,?,?,?)').run(entry,start,end,target,photoAt,who,stamp,text,audio,seconds);
        const note=db.prepare('SELECT * FROM notes WHERE id=?').get(created.lastInsertRowid);
        drop();db.exec('COMMIT');return json(res,201,{note});
      }catch(error){db.exec('ROLLBACK');throw error}
    }
    fail(404,'页面不存在');
  } catch(err){if(res.headersSent){res.end();return}json(res,err.status||500,{error:err.status?err.message:'保存或读取失败'});}
});
server.listen(Number(process.env.JOURNAL_PORT||4186),process.env.JOURNAL_HOST||'127.0.0.1');




