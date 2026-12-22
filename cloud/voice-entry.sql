begin;
alter table public.entries add column if not exists audio_path text;
alter table public.entries add column if not exists audio_seconds integer;
alter table public.entries drop constraint if exists entries_body_check;
alter table public.entries add constraint entries_body_check check (
 length(trim(body)) <= 50000 and (length(trim(body)) > 0 or audio_path is not null)
);
alter table public.entries drop constraint if exists entries_audio_check;
alter table public.entries add constraint entries_audio_check check (
 (audio_path is null and audio_seconds is null) or
 (audio_path is not null and audio_seconds is not null and audio_seconds between 1 and 120)
);
drop policy if exists write_entries on public.entries;
create policy write_entries on public.entries for insert to authenticated with check(
 author=public.my_slot() and
 (photo is null or split_part(photo,'/',1)=auth.uid()::text) and
 (audio_path is null or split_part(audio_path,'/',1)=auth.uid()::text)
);
alter table public.notes drop constraint if exists notes_end_check;
alter table public.notes drop constraint if exists notes_check;
alter table public.notes add constraint notes_end_check check("end">=start);
create or replace function public.validate_note_range() returns trigger language plpgsql
set search_path='' as $$
declare source text; units integer; voice_path text;
begin
 select body,audio_path into source,voice_path from public.entries where id=new.entry;
 select coalesce(sum(case when octet_length(c)>3 then 2 else 1 end),0)
 into units from regexp_split_to_table(source,'') as c;
 if source is null or new."end">units or
    (new."end"=new.start and not(new.start=0 and voice_path is not null)) then
   raise exception '原文选区超出范围';
 end if;
 return new;
end $$;
commit;
