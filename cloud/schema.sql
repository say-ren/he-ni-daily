begin;
-- 创建两个 Auth 用户后，用它们的 UUID 绑定 A 与 B，再关闭公开注册。
create table if not exists public.members (
  slot text primary key check(slot in ('A','B')),
  user_id uuid unique not null references auth.users(id)
);
alter table public.members enable row level security;
create or replace function public.my_slot() returns text
language sql stable security definer set search_path='' as $$
  select slot from public.members where user_id=auth.uid()
$$;
revoke all on function public.my_slot() from public,anon;
grant execute on function public.my_slot() to authenticated;
grant select on public.members to authenticated;
create policy own_membership on public.members for select to authenticated using(user_id=auth.uid());

create table public.entries (
 id bigint generated always as identity primary key,
 author text not null default public.my_slot() references public.members(slot),
 stamp timestamptz not null default now(),
 body text not null check(length(trim(body)) between 1 and 50000),
 photo text,
 photo_at integer check(photo_at>=0)
);
create table public.notes (
 id bigint generated always as identity primary key,
 entry bigint not null references public.entries(id),
 start integer not null check(start>=0),
 "end" integer not null check("end">start),
 author text not null default public.my_slot() references public.members(slot),
 stamp timestamptz not null default now(),
 body text not null check(length(trim(body)) between 1 and 4000)
);
create table public.additions (
 id bigint generated always as identity primary key,
 entry bigint not null references public.entries(id),
 stamp timestamptz not null default now(),
 body text not null check(length(trim(body)) between 1 and 50000)
);
create index notes_entry on public.notes(entry,start,"end");
create index entries_date on public.entries(stamp desc,id desc);
alter table public.entries enable row level security;
alter table public.notes enable row level security;
alter table public.additions enable row level security;
grant select,insert on public.entries,public.notes,public.additions to authenticated;
grant usage,select on all sequences in schema public to authenticated;
create policy read_entries on public.entries for select to authenticated using(public.my_slot() is not null);
create policy write_entries on public.entries for insert to authenticated with check(author=public.my_slot() and (photo is null or split_part(photo,'/',1)=auth.uid()::text));
create policy read_notes on public.notes for select to authenticated using(public.my_slot() is not null);
create policy write_notes on public.notes for insert to authenticated with check(author=public.my_slot());
create policy read_additions on public.additions for select to authenticated using(public.my_slot() is not null);
create policy write_additions on public.additions for insert to authenticated with check(
 exists(select 1 from public.entries where id=entry and author=public.my_slot())
);
-- 私有照片，路径第一段对应登录用户 UUID。
insert into storage.buckets(id,name,public,file_size_limit,allowed_mime_types)
values('photos','photos',false,4000000,array['image/jpeg']);
create policy read_photos on storage.objects for select to authenticated using(
 bucket_id='photos' and public.my_slot() is not null
);
create policy upload_photos on storage.objects for insert to authenticated with check(
 bucket_id='photos' and public.my_slot() is not null and (storage.foldername(name))[1]=auth.uid()::text
);
create policy cleanup_photos on storage.objects for delete to authenticated using(
 bucket_id='photos' and (storage.foldername(name))[1]=auth.uid()::text
);
-- 检查选区上界，沿用网页 JavaScript 的 UTF-16 位置。
create function public.validate_note_range() returns trigger language plpgsql
set search_path='' as $$
declare source text; units integer;
begin
 select body into source from public.entries where id=new.entry;
 select coalesce(sum(case when octet_length(c)>3 then 2 else 1 end),0)
 into units from regexp_split_to_table(source,'') as c;
 if source is null or new."end">units then
   raise exception '原文选区超出范围';
 end if;
 return new;
end $$;
create trigger check_note_range before insert on public.notes
for each row execute function public.validate_note_range();

commit;
