begin;
-- 整张照片回应：notes 增加显式目标类型，避免与纯语音/整条记录的 0/0 混淆。
-- 执行顺序：schema.sql → voice.sql → voice-entry.sql → 本文件 → entry-segments.sql（最后执行）。
-- 本文件会覆盖 validate_note_range()；重跑本文件后必须再重跑 entry-segments.sql，
-- 否则纯多段语音日记的 0/0 回应会失效（两个脚本都幂等，可重复执行）。
-- voice-cleanup.sql 与本文件无依赖，但应在 entry-segments.sql 之前执行。
-- 旧数据不改写：target 默认 'text'、photo_at 默认 null，原有正文选区与纯语音 0/0 语义不变。
-- 回退（在确认没有 target='photo' 的回应后执行）：
--   begin;
--   alter table public.notes drop constraint if exists notes_photo_target_check;
--   alter table public.notes drop constraint if exists notes_target_check;
--   alter table public.notes drop column if exists photo_at;
--   alter table public.notes drop column if exists target;
--   create or replace function public.validate_note_range() returns trigger language plpgsql
--   set search_path='' as $$
--   declare source text; units integer; voice_path text;
--   begin
--    select body,audio_path into source,voice_path from public.entries where id=new.entry;
--    select coalesce(sum(case when octet_length(c)>3 then 2 else 1 end),0)
--    into units from regexp_split_to_table(source,'') as c;
--    if source is null or new."end">units or
--       (new."end"=new.start and not(new.start=0 and voice_path is not null)) then
--      raise exception '原文选区超出范围';
--    end if;
--    return new;
--   end $$;
--   commit;

alter table public.notes add column if not exists target text not null default 'text';
alter table public.notes add column if not exists photo_at integer;
alter table public.notes drop constraint if exists notes_target_check;
alter table public.notes add constraint notes_target_check check (target in ('text','photo'));
alter table public.notes drop constraint if exists notes_photo_target_check;
alter table public.notes add constraint notes_photo_target_check check (
  (target='text' and photo_at is null) or (target='photo' and photo_at is not null and photo_at>=0)
);

-- 照片回应固定使用 start=0,end=0，但由 target='photo' 与 photo_at 显式标识，
-- 且必须与该日记的照片位置一致；正文选区仍按 UTF-16 码元校验上界。
create or replace function public.validate_note_range() returns trigger language plpgsql
set search_path='' as $$
declare source text; units integer; voice_path text; photo_path text; entry_photo_at integer;
begin
 select body,audio_path,photo,photo_at into source,voice_path,photo_path,entry_photo_at
 from public.entries where id=new.entry;
 if source is null then raise exception '记录不存在'; end if;
 if new.target='photo' then
   if photo_path is null or new.photo_at is distinct from coalesce(entry_photo_at,0)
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

commit;
