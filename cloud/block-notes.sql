-- 内容块留言：先执行 schema.sql、voice.sql、voice-entry.sql、photo-notes.sql、entry-segments.sql，再执行本文件。
-- 只加 notes.block_key；旧文字选区、照片和 0/0 留言不改写。
-- 上线前须先验证本地和受控云端流程。本文件不会由网页或 Pages 自动执行。
-- 回退前先确认 select count(*) from public.notes where target='block'; 为 0，
-- 然后整份执行 block-notes-rollback.sql。若已有块留言，先保留数据库结构，仅回退网页代码。
begin;

alter table public.notes add column if not exists block_key text;
alter table public.notes drop constraint if exists notes_target_check;
alter table public.notes add constraint notes_target_check check (target in ('text','photo','block'));
alter table public.notes drop constraint if exists notes_photo_target_check;
alter table public.notes add constraint notes_photo_target_check check (
  (target='text' and photo_at is null) or
  (target='photo' and photo_at is not null and photo_at>=0) or
  (target='block' and photo_at is null)
);
alter table public.notes drop constraint if exists notes_block_key_check;
alter table public.notes add constraint notes_block_key_check check (
  (target='block' and block_key is not null and length(block_key) between 1 and 80 and start=0 and "end"=0) or
  (target<>'block' and block_key is null)
);

-- 已发表日记不改写；语音序号由发表时的 segments 顺序确定，旧单段语音固定为 voice:0。
-- 新类型日后可沿用 target='block' + block_key，在此函数增加相应校验分支即可。
create or replace function public.validate_note_range() returns trigger language plpgsql
set search_path='' as $$
declare source text; units integer; voice_path text; photo_path text; entry_photo_at integer;
        parts jsonb; key text; voice_count integer; target_type text; part jsonb;
        cursor_pos integer; block_end integer; start_pos integer; end_pos integer; valid_block boolean;
begin
 select body,audio_path,photo,photo_at,segments into source,voice_path,photo_path,entry_photo_at,parts
 from public.entries where id=new.entry;
 if source is null then raise exception '记录不存在'; end if;
 target_type := coalesce(new.target,'text');
 if target_type='photo' then
   if photo_path is null or new.photo_at is distinct from coalesce(entry_photo_at,0)
      or new.start<>0 or new."end"<>0 then raise exception '照片回应目标无效'; end if;
 elsif target_type='block' then
   key := new.block_key;
   if key is null or length(key)>80 or new.start<>0 or new."end"<>0 or new.photo_at is not null then
     raise exception '内容块留言目标无效';
   end if;
   if key ~ '^text:[0-9]{1,6}:[0-9]{1,6}$' then
     select coalesce(sum(case when octet_length(c)>3 then 2 else 1 end),0)
       into units from regexp_split_to_table(source,'') as c;
     start_pos := split_part(key,':',2)::integer;
     end_pos := split_part(key,':',3)::integer;
     cursor_pos := 0;valid_block := false;
     if jsonb_array_length(coalesce(parts,'[]'::jsonb))>0 then
       for part in select value from jsonb_array_elements(parts) loop
         block_end := (part->>'position')::integer;
         if block_end>cursor_pos then
           if start_pos=cursor_pos and end_pos=block_end then valid_block:=true; end if;
           cursor_pos:=block_end;
         end if;
       end loop;
     elsif photo_path is not null then
       block_end:=coalesce(entry_photo_at,units);
       if block_end>0 then
         if start_pos=0 and end_pos=block_end then valid_block:=true; end if;
         cursor_pos:=block_end;
       end if;
     end if;
     if cursor_pos<units and start_pos=cursor_pos and end_pos=units then valid_block:=true; end if;
     if not valid_block then raise exception '文字块留言目标无效'; end if;
   elsif key ~ '^voice:[0-9]{1,2}$' then
     select count(*) into voice_count from jsonb_array_elements(coalesce(parts,'[]'::jsonb)) as s
       where coalesce(s.value->>'kind','voice')='voice';
     if voice_count=0 and voice_path is not null then voice_count:=1; end if;
     if split_part(key,':',2)::integer >= voice_count then raise exception '语音块留言目标无效'; end if;
   elsif key='photo:0' then
     if photo_path is null then raise exception '照片块留言目标无效'; end if;
   else raise exception '内容块留言目标无效'; end if;
 else
   select coalesce(sum(case when octet_length(c)>3 then 2 else 1 end),0)
     into units from regexp_split_to_table(source,'') as c;
   if new.start<0 or new."end">units or new."end"<new.start or
      (new."end"=new.start and not(new.start=0 and
        (voice_path is not null or exists (
          select 1 from jsonb_array_elements(coalesce(parts,'[]'::jsonb)) as s
          where coalesce(s.value->>'kind','voice')='voice'
        )))) then raise exception '原文选区超出范围'; end if;
 end if;
 return new;
end $$;
commit;
