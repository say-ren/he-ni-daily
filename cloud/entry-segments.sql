begin;
-- 语音作为日记编辑内容片段：只在 entries 增加一列，旧 audio_path / 旧批注偏移都不改写。
-- 执行顺序：schema.sql → voice.sql → voice-entry.sql → voice-cleanup.sql / photo-notes.sql → 本文件（最后执行）。
--   本文件与 photo-notes.sql 会先后覆盖同一个 validate_note_range()，所以必须最后执行；
--   之后若重跑 photo-notes.sql，需再重跑本文件以恢复兼容函数（本文件幂等，可重复执行）。
--   voice-cleanup.sql 与本文件创建同名同义的 cleanup_voices 策略，先 drop 再 create，结果一致。
-- segments 是按创作顺序排列的内容片段数组，每项 {kind, position, path?, seconds?}：
--   kind='voice' 时 path 为私有 voices 桶内路径、seconds 为时长；kind='photo' 只标记位置，照片仍在 photo 列。
--   position 为正文 UTF-16 偏移（与 photo_at、notes.start/end 同口径）；数组顺序即创作顺序，同位置的照片/语音不会错位。
-- 旧日记 segments 为默认 '[]'，照片与旧单段语音由网页读取时折算成兼容片段，旧行不改写。
-- 回退：见 cloud/entry-segments-rollback.sql，可直接复制整份到 SQL Editor 执行。要点：
--   1. 回退会 drop column segments，已发布的多段语音「片段引用」永久丢失（桶内音频对象仍在，需自行处理）。
--   2. 回退脚本先用只读检查列出会阻止回退的空正文记录（正文为空、无 audio_path、仅靠 segments 成立）；
--      add constraint entries_body_check 会校验现有行，这类记录存在时整个回退事务会失败回滚。
--   3. 脚本内含完整的 validate_note_range() 恢复函数体，不必去别的文件拼接。
--   4. 若单独执行过 voice-cleanup.sql，脚本会按该文件重建 cleanup_voices 以保留策略（见脚本内说明）。

alter table public.entries add column if not exists segments jsonb not null default '[]'::jsonb;

-- 结构校验：最多 20 个片段；position 不超过正文 UTF-16 单元数；语音时长 1–120 秒且路径是本人目录下的文本。
create or replace function public.valid_entry_segments(parts jsonb, source text)
returns boolean language plpgsql immutable set search_path='' as $$
declare item jsonb; units integer; at numeric; secs numeric; kind text;
begin
  if parts is null or jsonb_typeof(parts) <> 'array' or jsonb_array_length(parts) > 20 then return false; end if;
  select coalesce(sum(case when octet_length(c) > 3 then 2 else 1 end),0)
    into units from regexp_split_to_table(coalesce(source,''),'') as c;
  for item in select value from jsonb_array_elements(parts) loop
    if jsonb_typeof(item) <> 'object' or not (item ? 'position')
       or jsonb_typeof(item->'position') <> 'number' then return false;
    end if;
    at := (item->>'position')::numeric;
    if at <> trunc(at) or at < 0 or at > units then return false; end if;
    kind := coalesce(item->>'kind','voice');
    if kind='voice' then
      if not (item ? 'path') or not (item ? 'seconds')
         or jsonb_typeof(item->'path') <> 'string'
         or jsonb_typeof(item->'seconds') <> 'number' then return false;
      end if;
      secs := (item->>'seconds')::numeric;
      if secs <> trunc(secs) or secs < 1 or secs > 120
         or length(item->>'path') = 0 or length(item->>'path') > 300 then return false;
      end if;
    elsif kind<>'photo' or item ? 'path' or item ? 'seconds' then return false;
    end if;
  end loop;
  return true;
end $$;

alter table public.entries drop constraint if exists entries_segments_check;
alter table public.entries add constraint entries_segments_check
  check (public.valid_entry_segments(segments, body));

-- 纯多段语音且没有文字的日记也要能写入，旧 audio_path 分支保留。
alter table public.entries drop constraint if exists entries_body_check;
alter table public.entries add constraint entries_body_check check (
  length(trim(body)) <= 50000 and
  (length(trim(body)) > 0 or audio_path is not null or jsonb_array_length(segments) > 0)
);

-- 只允许写入自己 voices 目录下的片段路径；读取仍沿用 read_entries 与 read_voices。
drop policy if exists write_entries on public.entries;
create policy write_entries on public.entries for insert to authenticated with check(
  author=public.my_slot() and
  (photo is null or split_part(photo,'/',1)=auth.uid()::text) and
  (audio_path is null or split_part(audio_path,'/',1)=auth.uid()::text) and
  not exists (
    select 1 from jsonb_array_elements(segments) as s
    where coalesce(s.value->>'kind','voice')='voice'
      and split_part(s.value->>'path','/',1) <> auth.uid()::text
  )
);

-- 只允许已授权成员删除本人目录中「未被任何日记、日记语音片段或批注引用」的语音。
-- 数据库层同样限制删除范围，不依赖前端 isReferenced() 的自律。
-- to_jsonb(e)->'segments' 读取可选列：voice-cleanup.sql 或在尚未执行本迁移的库里该键不存在，按 '[]' 处理。
-- read_entries / read_notes 对 public.my_slot() 非空的成员可见全部行，故引用检查不会被 RLS 遮挡。
drop policy if exists cleanup_voices on storage.objects;
create policy cleanup_voices on storage.objects for delete to authenticated using(
  bucket_id='voices' and public.my_slot() is not null
  and (storage.foldername(name))[1]=auth.uid()::text
  and not exists (
    select 1 from public.entries e
    where e.audio_path=name
       or exists (
         select 1 from jsonb_array_elements(coalesce(to_jsonb(e)->'segments','[]'::jsonb)) as s(value)
         where coalesce(s.value->>'kind','voice')='voice' and s.value->>'path'=name
       )
  )
  and not exists (select 1 from public.notes n where n.audio_path=name)
);

-- 纯多段语音日记没有 audio_path，但仍要能像旧纯语音日记一样用 0/0 回应。
-- 用 to_jsonb(new) 读取可能存在的 target/photo_at，兼容 photo-notes.sql 尚未或已经执行两种情况。
create or replace function public.validate_note_range() returns trigger language plpgsql
set search_path='' as $$
declare source text; units integer; voice_path text; photo_path text; entry_photo_at integer;
        parts jsonb; raw jsonb; target text;
begin
 select body,audio_path,photo,photo_at,segments into source,voice_path,photo_path,entry_photo_at,parts
 from public.entries where id=new.entry;
 if source is null then raise exception '记录不存在'; end if;
 raw := to_jsonb(new);
 target := coalesce(raw->>'target','text');
 if target='photo' then
   if photo_path is null or (raw->>'photo_at')::integer is distinct from coalesce(entry_photo_at,0)
      or new.start<>0 or new."end"<>0 then
     raise exception '照片回应目标无效';
   end if;
 else
   select coalesce(sum(case when octet_length(c)>3 then 2 else 1 end),0)
   into units from regexp_split_to_table(source,'') as c;
   if new."end">units or
      (new."end"=new.start and not(new.start=0 and
        (voice_path is not null or exists (
          select 1 from jsonb_array_elements(coalesce(parts,'[]'::jsonb)) as s
          where coalesce(s.value->>'kind','voice')='voice'
        )))) then
     raise exception '原文选区超出范围';
   end if;
 end if;
 return new;
end $$;
commit;
