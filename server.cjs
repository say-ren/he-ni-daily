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
for(const [column,type] of [['audio','TEXT'],['audio_seconds','INTEGER']])if(!db.prepare('PRAGMA table_info(entries)').all().some(c=>c.name===column))db.exec('ALTER TABLE entries ADD COLUMN '+column+' '+type);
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
function clean(value,max) {
  if (typeof value !== 'string' || !value.trim() || value.length > max) fail(400,'内容为空或过长');
  return value.trim();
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
      return json(res,200,{version:1,exported:new Date().toISOString(),entries:db.prepare('SELECT * FROM entries ORDER BY id').all(),notes:db.prepare('SELECT * FROM notes ORDER BY id').all(),additions:db.prepare('SELECT * FROM additions ORDER BY id').all()});
    }
    if(post && route==='/logout'){
      sessions.delete(token);res.setHeader('Set-Cookie','session=; Path=/; Max-Age=0; HttpOnly; SameSite=Strict');return json(res,200,{});
    }
    if(!post && req.method==='GET' && route==='/entries'){
      const recent=db.prepare(`
        SELECT n.entry,n.start,n.end,n.body,n.stamp,e.body AS original,e.stamp AS written
        FROM notes n JOIN entries e ON e.id=n.entry
        WHERE n.id IN (SELECT max(id) FROM notes WHERE author<>? GROUP BY entry,start,end)
        ORDER BY n.id DESC LIMIT 3`).all(who).map(({original,...item})=>({...item,quote:original.slice(item.start,item.end)||'这条语音'}));
      return json(res,200,{who,recent,voiceReady:true,entryVoiceReady:true,first:db.prepare("SELECT value FROM settings WHERE key='first'").get()?.value,
        entries:db.prepare(`SELECT id,author,stamp,audio_seconds,
          CASE WHEN length(replace(replace(body,char(13),''),char(10),''))<=100 THEN body ELSE substr(body,1,120) END AS preview,
          CASE WHEN length(replace(replace(body,char(13),''),char(10),''))<=100 THEN 0 ELSE 1 END AS preview_truncated,
          (SELECT count(*) FROM notes WHERE entry=entries.id) AS reply_count
          FROM entries ORDER BY stamp DESC,id DESC`).all().map(({preview_truncated,...item})=>({...item,preview_truncated:Boolean(preview_truncated)}))});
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
      return json(res,200,{entry,additions:db.prepare('SELECT * FROM additions WHERE entry=? ORDER BY id').all(id),notes:db.prepare('SELECT * FROM notes WHERE entry=? ORDER BY id').all(id)});
    }
    if(post && route==='/entries'){
      const data=await payload(req),photo=data.photo||null,{audio,seconds}=audioFields(data);
      if(typeof data.body!=='string'||data.body.length>50000||!data.body.trim()&&!audio)fail(400,'先写内容或录一段语音');
      const body=data.body.trim();
      if(photo && (typeof photo!=='string'||!/^data:image\/jpeg;base64,[A-Za-z0-9+/]+=*$/.test(photo)))fail(400,'照片格式无效');
      const stamp=requestStamp(data);
      db.exec('BEGIN IMMEDIATE');
      try{
        const existing=data.clientId?db.prepare('SELECT id FROM entries WHERE author=? AND stamp=? AND body=?').get(who,stamp,body):null;
        if(existing){db.exec('COMMIT');return json(res,200,{id:existing.id})}
        const result=db.prepare('INSERT INTO entries(author,stamp,body,photo,photo_at,audio,audio_seconds) VALUES(?,?,?,?,?,?,?)').run(who,stamp,body,photo,Number.isSafeInteger(data.photoAt)?Math.max(0,Math.min(body.length,data.photoAt)):body.length,audio,seconds);
        db.prepare("INSERT OR IGNORE INTO settings VALUES('first',?)").run(JSON.stringify({stamp,author:who}));
        db.exec('COMMIT');return json(res,201,{id:Number(result.lastInsertRowid)});
      }catch(err){db.exec('ROLLBACK');throw err;}
    }
    if(post && route==='/additions'){
      const {entry,body}=await payload(req);
      if(db.prepare('SELECT author FROM entries WHERE id=?').get(entry)?.author!==who)fail(403,'仅作者可补记');
      db.prepare('INSERT INTO additions(entry,stamp,body) VALUES(?,?,?)').run(entry,new Date().toISOString(),clean(body,50000));return json(res,201,{});
    }
    if(post && route==='/notes'){
      const data=await payload(req),{entry,start,end,body}=data;
      if(![entry,start,end].every(Number.isSafeInteger))fail(400,'原文位置无效');
      const row=db.prepare('SELECT body,audio FROM entries WHERE id=?').get(entry);
      if(!row || start<0 || end<start || end===start&&!(start===0&&row.audio) || end>row.body.length)fail(400,'原文位置无效');
      const {audio,seconds}=audioFields(data);
      if(typeof body!=='string'||body.length>4000||!body.trim()&&!audio)fail(400,'先写内容或录一段语音');
      const text=body.trim(),stamp=requestStamp(data);
      db.exec('BEGIN IMMEDIATE');
      try{
        const existing=data.clientId?db.prepare('SELECT * FROM notes WHERE entry=? AND start=? AND end=? AND author=? AND stamp=? AND body=?').get(entry,start,end,who,stamp,text):null;
        if(existing){db.exec('COMMIT');return json(res,200,{note:existing})}
        const created=db.prepare('INSERT INTO notes(entry,start,end,author,stamp,body,audio,audio_seconds) VALUES(?,?,?,?,?,?,?,?)').run(entry,start,end,who,stamp,text,audio,seconds);
        const note=db.prepare('SELECT * FROM notes WHERE id=?').get(created.lastInsertRowid);
        db.exec('COMMIT');return json(res,201,{note});
      }catch(error){db.exec('ROLLBACK');throw error}
    }
    fail(404,'页面不存在');
  } catch(err){json(res,err.status||500,{error:err.status?err.message:'保存或读取失败'});}
});
server.listen(Number(process.env.JOURNAL_PORT||4186),process.env.JOURNAL_HOST||'127.0.0.1');




