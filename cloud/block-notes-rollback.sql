-- 仅在确认不再需要内容块留言时执行。已有 target='block' 数据会触发安全闸，整事务回滚。
-- 回退只删除 block_key 列与块留言校验，旧文字/照片/语音留言不变。
begin;
do $$ begin
  if exists(select 1 from public.notes where target='block') then
    raise exception '已有内容块留言；先保留数据库结构，仅回退网页代码';
  end if;
end $$;

alter table public.notes drop constraint if exists notes_block_key_check;
alter table public.notes drop constraint if exists notes_photo_target_check;
alter table public.notes add constraint notes_photo_target_check check (
  (target='text' and photo_at is null) or (target='photo' and photo_at is not null and photo_at>=0)
);
alter table public.notes drop constraint if exists notes_target_check;
alter table public.notes add constraint notes_target_check check (target in ('text','photo'));
alter table public.notes drop column if exists block_key;

-- 恢复 entry-segments.sql 最后定义的照片与多段语音兼容校验函数。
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
