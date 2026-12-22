begin;
alter table public.notes add column if not exists audio_path text;
alter table public.notes add column if not exists audio_seconds integer;
alter table public.notes drop constraint if exists notes_body_check;
alter table public.notes add constraint notes_body_check check (
 length(trim(body)) <= 4000 and (length(trim(body)) > 0 or audio_path is not null)
);
alter table public.notes drop constraint if exists notes_audio_check;
alter table public.notes add constraint notes_audio_check check (
 (audio_path is null and audio_seconds is null) or
 (audio_path is not null and audio_seconds is not null and audio_seconds between 1 and 120)
);
drop policy if exists write_notes on public.notes;
create policy write_notes on public.notes for insert to authenticated with check (
 author=public.my_slot() and
 (audio_path is null or split_part(audio_path,'/',1)=auth.uid()::text)
);
insert into storage.buckets(id,name,public,file_size_limit,allowed_mime_types)
values('voices','voices',false,4000000,array['audio/webm','audio/mp4','audio/ogg','audio/wav','audio/x-wav'])
on conflict(id) do nothing;
drop policy if exists read_voices on storage.objects;
create policy read_voices on storage.objects for select to authenticated
 using(bucket_id='voices' and public.my_slot() is not null);
drop policy if exists upload_voices on storage.objects;
create policy upload_voices on storage.objects for insert to authenticated with check (
 bucket_id='voices' and public.my_slot() is not null and
 (storage.foldername(name))[1]=auth.uid()::text
);
commit;
