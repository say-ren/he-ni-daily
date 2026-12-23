begin;
-- 云端草稿：独立表 + 独立私有媒体桶。未发布内容不进 entries/notes，只有自己的授权账号能读写。
-- 执行顺序：schema.sql → voice.sql → voice-entry.sql → 本文件（与 voice-cleanup.sql、photo-notes.sql 无依赖）。
-- 旧数据不改写；published 数据与权限不受影响。
-- 回退（先确认 public.drafts 已无需要保留的草稿，并自行处理 draft-media 桶内对象）：
--   begin;
--   drop policy if exists remove_draft_media on storage.objects;
--   drop policy if exists upload_draft_media on storage.objects;
--   drop policy if exists read_draft_media on storage.objects;
--   drop policy if exists remove_drafts on public.drafts;
--   drop policy if exists edit_drafts on public.drafts;
--   drop policy if exists write_drafts on public.drafts;
--   drop policy if exists read_drafts on public.drafts;
--   drop table if exists public.drafts;
--   -- 删除 storage.buckets 中的 'draft-media' 会连同桶内对象一起消失，确认无需保留后再执行。
--   commit;

create table if not exists public.drafts (
  id bigint generated always as identity primary key,
  owner uuid not null default auth.uid(),
  author text not null default public.my_slot() references public.members(slot),
  kind text not null check (kind in ('entry','note')),
  body text not null default '' check (length(body)<=50000),
  audio_path text,
  audio_seconds integer,
  photo_path text,
  photo_position integer,
  entry bigint,
  start integer,
  "end" integer,
  target text not null default 'text' check (target in ('text','photo')),
  photo_at integer,
  client_id uuid not null,
  stamp timestamptz not null default now(),
  created_at timestamptz not null default now(),
  constraint drafts_media_check check (
    (audio_path is null and audio_seconds is null) or
    (audio_path is not null and audio_seconds between 1 and 120)
  ),
  constraint drafts_kind_shape_check check (
    (kind='entry' and entry is null and start is null and "end" is null
      and target='text' and photo_at is null) or
    (kind='note' and entry is not null and start is not null and "end" is not null
      and photo_position is null and
      ((target='text' and photo_at is null) or (target='photo' and photo_at is not null and photo_at>=0))))
  ),
  constraint drafts_client_unique unique (owner,client_id)
);
create index if not exists drafts_owner_created on public.drafts(owner,created_at desc,id desc);
grant usage,select on all sequences in schema public to authenticated;
grant select,insert,update,delete on public.drafts to authenticated;
alter table public.drafts enable row level security;

drop policy if exists read_drafts on public.drafts;
create policy read_drafts on public.drafts for select to authenticated
  using (owner=auth.uid() and public.my_slot() is not null);
drop policy if exists write_drafts on public.drafts;
create policy write_drafts on public.drafts for insert to authenticated
  with check (owner=auth.uid() and author=public.my_slot() and public.my_slot() is not null);
drop policy if exists edit_drafts on public.drafts;
create policy edit_drafts on public.drafts for update to authenticated
  using (owner=auth.uid() and public.my_slot() is not null)
  with check (owner=auth.uid() and author=public.my_slot());
drop policy if exists remove_drafts on public.drafts;
create policy remove_drafts on public.drafts for delete to authenticated
  using (owner=auth.uid() and public.my_slot() is not null);

-- 草稿媒体与已发布的 photos/voices 分桶：同一授权账号可读已发布媒体，但只能访问自己的草稿媒体。
insert into storage.buckets(id,name,public,file_size_limit,allowed_mime_types)
values('draft-media','draft-media',false,4000000,
  array['image/jpeg','audio/webm','audio/mp4','audio/ogg','audio/wav','audio/x-wav'])
on conflict(id) do nothing;
drop policy if exists read_draft_media on storage.objects;
create policy read_draft_media on storage.objects for select to authenticated
  using (bucket_id='draft-media' and public.my_slot() is not null
    and (storage.foldername(name))[1]=auth.uid()::text);
drop policy if exists upload_draft_media on storage.objects;
create policy upload_draft_media on storage.objects for insert to authenticated
  with check (bucket_id='draft-media' and public.my_slot() is not null
    and (storage.foldername(name))[1]=auth.uid()::text);
drop policy if exists remove_draft_media on storage.objects;
create policy remove_draft_media on storage.objects for delete to authenticated
  using (bucket_id='draft-media' and public.my_slot() is not null
    and (storage.foldername(name))[1]=auth.uid()::text);
commit;
