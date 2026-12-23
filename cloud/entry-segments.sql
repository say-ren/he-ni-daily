begin;
-- 语音作为日记编辑内容片段：只在 entries 增加一列，旧 audio_path / 旧批注偏移都不改写。
-- 执行顺序：schema.sql → voice.sql → voice-entry.sql → 本文件；与 photo-notes.sql、voice-cleanup.sql 无依赖。
-- segments 是按创作顺序排列的内容片段数组，每项 {kind, position, path?, seconds?}：
--   kind='voice' 时 path 为私有 voices 桶内路径、seconds 为时长；kind='photo' 只标记位置，照片仍在 photo 列。
--   position 为正文 UTF-16 偏移（与 photo_at、notes.start/end 同口径）；数组顺序即创作顺序，同位置的照片/语音不会错位。
-- 旧日记 segments 为默认 '[]'，照片与旧单段语音由网页读取时折算成兼容片段，旧行不改写。
-- 回退（先确认没有需要保留的多段语音日记，并自行处理桶内对象）：
--   begin;
--   drop policy if exists cleanup_voices on storage.objects;
--   drop policy if exists write_entries on public.entries;
--   alter table public.entries drop constraint if exists entries_segments_check;
--   alter table public.entries drop column if exists segments;
--   alter table public.entries drop constraint if exists entries_body_check;
--   alter table public.entries add constraint entries_body_check check (
--     length(trim(body)) <= 50000 and (length(trim(body)) > 0 or audio_path is not null)
--   );
--   create policy write_entries on public.entries for insert to authenticated with check(
--     author=public.my_slot() and
--     (photo is null or split_part(photo,'/',1)=auth.uid()::text) and
--     (audio_path is null or split_part(audio_path,'/',1)=auth.uid()::text)
--   );
--   -- 若已执行过 photo-notes.sql，按该文件第 37–58 行重建 validate_note_range()；
--   -- 否则按 voice-entry.sql 末尾的函数重建（两者都只认 audio_path）。
--   drop function if exists public.valid_entry_segments(jsonb,text);
--   commit;
-- 说明：voice-cleanup.sql 与本文件创建同名同义的 cleanup_voices 策略，之后重复执行会先 drop 再 create，结果一致。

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

-- 发布失败时清理本请求自传且未被任何日记/批注引用的孤儿语音。
drop policy if exists cleanup_voices on storage.objects;
create policy cleanup_voices on storage.objects for delete to authenticated using(
  bucket_id='voices' and (storage.foldername(name))[1]=auth.uid()::text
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
