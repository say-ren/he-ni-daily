-- 回退 cloud/entry-segments.sql：整份可直接复制到 Supabase SQL Editor 执行（begin/commit 单事务）。
-- 执行前必读：
--   1. 本脚本会 drop column segments，已发布的多段语音「片段引用」永久丢失；
--      桶内音频对象不会被删除，回退后成为孤儿，需自行在 Storage 里处理，脚本不自动清理真实数据。
--   2. 会阻止回退的空正文记录检查（正文为空、audio_path 为空、仅靠 segments 成立），先单独跑这段只读 SQL：
--        select id,stamp,author,jsonb_array_length(segments) as parts
--        from public.entries
--        where length(trim(body))=0 and audio_path is null and jsonb_array_length(segments)>0;
--      这些行会让 add constraint entries_body_check 报 "check constraint ... is violated by some row"，
--      使整个回退事务失败回滚。请先逐条决定补正文、补 audio_path 或删除，再重跑本脚本；
--      涉及真实日记，脚本只做检查并中止，不会自动改写或删除。
--   3. 末尾重建 cleanup_voices，以保留单独执行过 voice-cleanup.sql 时的策略（收紧版，仍只允许删
--      本人目录中未被引用的语音）；若当初从未单独执行过 voice-cleanup.sql，删掉最后那段 create policy
--      即可完全回到初始基线（无 cleanup_voices 策略）。
--   4. 下面 validate_note_range() 的恢复函数体是完整的：用 to_jsonb(new) 自动适配 photo-notes.sql
--      已执行（notes 有 target/photo_at）与未执行两种情况，不必去别的文件拼接或挑选版本。

begin;

-- 安全闸：存在会阻止回退的记录时直接报错，整个事务回滚，不留下半途状态。
-- 嵌套判断保证在「尚未执行片段迁移」的库上误跑本脚本也不会因缺列报错。
do $$
begin
  if exists (select 1 from information_schema.columns
             where table_schema='public' and table_name='entries' and column_name='segments') then
    if exists (select 1 from public.entries
               where length(trim(body))=0 and audio_path is null
                 and jsonb_array_length(segments)>0) then
      raise exception '存在纯片段空正文日记，回退已中止：请先按文件头第 2 点逐条处理，再重跑本脚本';
    end if;
  end if;
end $$;

drop policy if exists cleanup_voices on storage.objects;
drop policy if exists write_entries on public.entries;
alter table public.entries drop constraint if exists entries_segments_check;
alter table public.entries drop column if exists segments;
alter table public.entries drop constraint if exists entries_body_check;
alter table public.entries add constraint entries_body_check check (
  length(trim(body)) <= 50000 and (length(trim(body)) > 0 or audio_path is not null)
);
create policy write_entries on public.entries for insert to authenticated with check(
  author=public.my_slot() and
  (photo is null or split_part(photo,'/',1)=auth.uid()::text) and
  (audio_path is null or split_part(audio_path,'/',1)=auth.uid()::text)
);

-- 完整函数恢复：回到只认 audio_path 的 0/0 语义，同时保留照片回应目标校验（若 notes 有 target 列）。
create or replace function public.validate_note_range() returns trigger language plpgsql
set search_path='' as $$
declare source text; units integer; voice_path text; photo_path text; entry_photo_at integer;
        raw jsonb; target text;
begin
 select body,audio_path,photo,photo_at into source,voice_path,photo_path,entry_photo_at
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
      (new."end"=new.start and not(new.start=0 and voice_path is not null)) then
     raise exception '原文选区超出范围';
   end if;
 end if;
 return new;
end $$;

-- 保留 voice-cleanup.sql 的策略；segments 列此时已删除，to_jsonb(e)->'segments' 自动按 '[]' 处理。
-- 若当初从未单独执行过 voice-cleanup.sql，删掉这一段即可完全回到初始基线。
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

drop function if exists public.valid_entry_segments(jsonb,text);
commit;
