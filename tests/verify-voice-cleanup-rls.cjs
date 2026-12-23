// cleanup_voices 删除权限补正验证：SQL 文本静态审查 + SQLite 等价模拟 RLS 谓词的权限矩阵。
// 不连接 Supabase、不执行线上 SQL；模拟用于验证策略谓词逻辑，不能替代生产库实测。
const fs=require('node:fs'),path=require('node:path'),assert=require('node:assert/strict');
const {DatabaseSync}=require('node:sqlite');
const root=path.resolve(__dirname,'..');
const read=p=>fs.readFileSync(path.join(root,p),'utf8');
const es=read('cloud/entry-segments.sql'),vc=read('cloud/voice-cleanup.sql'),
      rb=read('cloud/entry-segments-rollback.sql'),pn=read('cloud/photo-notes.sql'),
      cr=read('cloud/README.md'),rm=read('README.md');

// 仓库内 SQL 混有 CRLF/LF，比较时统一按 LF 处理，只比较策略语义。
const norm=s=>s.replace(/\r\n/g,'\n');
function policyBody(sql){
  const m=norm(sql).match(/create policy cleanup_voices on storage\.objects for delete to authenticated using\(([\s\S]*?)\n\);/);
  assert.ok(m,'应有可解析的 cleanup_voices 策略体');
  return m[1].trim();
}

// 1. 三处策略体必须同名同义，且数据库层自己限制删除范围。
const bodies=[policyBody(es),policyBody(vc),policyBody(rb)];
assert.equal(bodies[0],bodies[1],'entry-segments.sql 与 voice-cleanup.sql 的策略必须同义');
assert.equal(bodies[0],bodies[2],'回退脚本保留的 voice-cleanup 策略必须同义');
assert.match(es,/drop policy if exists cleanup_voices on storage\.objects/);
assert.match(vc,/drop policy if exists cleanup_voices on storage\.objects/);
for(const frag of [
  "bucket_id='voices'",
  'public.my_slot() is not null',
  "(storage.foldername(name))[1]=auth.uid()::text",
  'e.audio_path=name',
  "jsonb_array_elements(coalesce(to_jsonb(e)->'segments','[]'::jsonb))",
  "coalesce(s.value->>'kind','voice')='voice'",
  "s.value->>'path'=name",
  'n.audio_path=name',
  'not exists'
]) assert.ok(bodies[0].includes(frag),'策略缺少必要谓词: '+frag);
assert.ok(!norm(es).includes("bucket_id='voices' and (storage.foldername(name))[1]=auth.uid()::text\n);"),'不得残留旧的宽松策略体');
console.log('OK: 两份迁移与回退脚本的 cleanup_voices 策略一致，数据库层含授权成员/本人目录/三类未引用检查');

// 2. 执行顺序与回退说明。
assert.match(es,/最后执行/);assert.match(es,/再重跑本文件以恢复兼容函数/);
assert.match(pn,/再重跑 entry-segments\.sql/);assert.match(cr,/必须最后执行/);assert.match(rm,/必须最后执行/);
assert.match(cr,/若之后重跑 `photo-notes\.sql`/);
assert.match(es,/entry-segments-rollback\.sql/);
assert.match(rb,/^begin;/m);assert.match(rb,/^commit;/m);
assert.match(rb,/片段引用.*永久丢失/);
assert.match(rb,/select id,stamp,author,jsonb_array_length\(segments\) as parts/);
assert.match(rb,/check constraint \.\.\. is violated by some row/);
assert.match(rb,/do \$\$/);assert.match(rb,/information_schema\.columns/);
assert.match(rb,/create or replace function public\.validate_note_range\(\) returns trigger/);
assert.match(rb,/to_jsonb\(new\)/);
assert.match(rb,/若当初从未单独执行过 voice-cleanup\.sql/);
assert.match(rb,/drop column if exists segments/);
assert.match(rb,/drop function if exists public\.valid_entry_segments/);
console.log('OK: 执行顺序（最后执行/重跑 photo-notes 后恢复兼容函数）与完整回退脚本说明齐全');

// 3. 权限矩阵：把策略谓词等价翻译为 SQLite 查询，逐项对比补正前后。
const db=new DatabaseSync(':memory:');
db.exec(`create table objects(bucket_id text,name text);
create table entries(audio_path text,row_json text);
create table notes(audio_path text);`);
const uid='uA',other='uB';
const names={
  free:uid+'/free-0.webm',
  entry:uid+'/entry-0.webm',
  segment:uid+'/seg-0.webm',
  note:uid+'/note-0.webm',
  legacyFree:uid+'/legacy-free-0.webm',
  photoOnly:uid+'/photo-only-0.webm',
  otherDir:other+'/other-0.webm',
  photosBucket:uid+'/in-photos-0.webm'
};
const ins=db.prepare('insert into objects values(?,?)');
ins.run('voices',names.free);ins.run('voices',names.entry);ins.run('voices',names.segment);
ins.run('voices',names.note);ins.run('voices',names.legacyFree);ins.run('voices',names.photoOnly);
ins.run('voices',names.otherDir);ins.run('photos',names.photosBucket);
const addEntry=db.prepare('insert into entries values(?,?)');
addEntry.run(names.entry,JSON.stringify({body:'旧单段语音日记',segments:[]}));
addEntry.run(null,JSON.stringify({body:'片段日记',segments:[
  {kind:'voice',position:0,path:names.segment,seconds:3},{kind:'photo',position:2}
]}));
addEntry.run(null,JSON.stringify({body:'未迁移库的行'})); // 无 segments 键，等价 to_jsonb(e) 不含该列
addEntry.run(null,JSON.stringify({body:'',segments:[{kind:'voice',position:0,path:names.legacyFree,seconds:2}]}));
db.prepare('insert into notes values(?)').run(names.note);

const folder="substr(o.name,1,instr(o.name,'/')-1)=?";
const unref=`not exists (select 1 from entries e where e.audio_path=o.name or exists (
  select 1 from json_each(coalesce(json_extract(e.row_json,'$.segments'),'[]')) s
  where coalesce(json_extract(s.value,'$.kind'),'voice')='voice'
    and json_extract(s.value,'$.path')=o.name))
  and not exists (select 1 from notes n where n.audio_path=o.name)`;
// 补正后：entry-segments.sql / voice-cleanup.sql / 回退脚本里的同一条策略
const tight=`select o.name from objects o where o.bucket_id='voices' and ? is not null and ${folder} and ${unref}`;
// 补正前：entry-segments.sql 旧策略（只校验桶与目录）
const loose=`select o.name from objects o where o.bucket_id='voices' and ${folder}`;
// 补正前：voice-cleanup.sql 旧策略（多一个授权成员判断，仍不查引用）
const looseMember=`select o.name from objects o where o.bucket_id='voices' and ? is not null and ${folder}`;
const namesOf=(sql,...params)=>db.prepare(sql).all(...params).map(r=>r.name).sort();

const allowed=namesOf(tight,'A',uid),before=namesOf(loose,uid),beforeMember=namesOf(looseMember,'A',uid);
assert.deepEqual(allowed,[names.free,names.photoOnly].sort(),
  '授权成员只能删本人目录中未被任何日记/片段/批注引用的语音');
for(const key of ['entry','segment','note']){
  assert.ok(!allowed.includes(names[key]),'被 '+key+' 引用的语音不得删除');
  assert.ok(before.includes(names[key])&&beforeMember.includes(names[key]),
    '补正前策略确实会放行 '+key+' 引用，作为差异对照');
}
assert.ok(!allowed.includes(names.otherDir),'他人目录不得删除');
assert.ok(!allowed.includes(names.photosBucket),'非 voices 桶不得删除');
assert.deepEqual(namesOf(tight,null,uid),[],'未授权账号（my_slot 为空）不得删除');
assert.ok(before.includes(names.otherDir)===false,'目录判断在补正前后都生效');
// legacyFree 被「纯空正文片段日记」引用，用于验证回退前置检查能查出这类记录。
assert.ok(!allowed.includes(names.legacyFree),'纯片段日记引用的语音同样不得删除');
const blocking=db.prepare(`select count(*) n from entries where length(trim(json_extract(row_json,'$.body')))=0
  and audio_path is null and json_array_length(coalesce(json_extract(row_json,'$.segments'),'[]'))>0`).get();
assert.equal(blocking.n,1,'回退前置检查应能列出会阻止回退的空正文记录');

console.log('OK: 权限矩阵（补正前 -> 补正后）');
console.log('  授权成员 A / 本人目录：旧策略可删 '+before.length+' 个对象，新策略仅 '+allowed.length+' 个');
console.log('  被拒绝：旧单段语音日记引用、日记语音片段引用、批注语音引用、他人目录、非 voices 桶、未授权账号');
console.log('  仍允许：未引用孤儿、仅含 photo 片段附近的未引用对象');
console.log('  回退前置检查：查出 '+blocking.n+' 条会阻止重建 entries_body_check 的空正文记录');
console.log('OK: voice cleanup RLS 静态审查与等价谓词模拟全部通过（非真实 Supabase 实测）');
