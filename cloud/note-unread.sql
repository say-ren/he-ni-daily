-- 新日记与留言由另一位成员分别标记为已看。先执行 schema.sql；如已用内容块留言，先执行 block-notes.sql。
-- 初次启用时把旧日记和旧留言视为历史已看；之后新增内容默认未读。
-- 回退（只丢未读状态，不影响正文和留言）：
-- begin;
-- drop policy if exists mark_other_entries_seen on public.entries;
-- drop policy if exists mark_other_notes_seen on public.notes;
-- revoke update(seen_at) on public.entries from authenticated;
-- revoke update(seen_at) on public.notes from authenticated;
-- alter table public.entries drop column if exists seen_at;
-- alter table public.notes drop column if exists seen_at;
-- commit;
begin;
-- 只在首次加列时回填旧行：重跑脚本不能把新留言误标为已读。
do $$
begin
  if not exists(select 1 from information_schema.columns
    where table_schema='public' and table_name='notes' and column_name='seen_at') then
    alter table public.notes add column seen_at timestamptz;
    update public.notes set seen_at=stamp where seen_at is null;
  end if;
end $$;
do $$
begin
  if not exists(select 1 from information_schema.columns
    where table_schema='public' and table_name='entries' and column_name='seen_at') then
    alter table public.entries add column seen_at timestamptz;
    update public.entries set seen_at=stamp where seen_at is null;
  end if;
end $$;
grant update(seen_at) on public.notes to authenticated;
grant update(seen_at) on public.entries to authenticated;
drop policy if exists mark_other_notes_seen on public.notes;
create policy mark_other_notes_seen on public.notes for update to authenticated
  using(public.my_slot() is not null and author<>public.my_slot())
  with check(public.my_slot() is not null and author<>public.my_slot());
drop policy if exists mark_other_entries_seen on public.entries;
create policy mark_other_entries_seen on public.entries for update to authenticated
  using(public.my_slot() is not null and author<>public.my_slot())
  with check(public.my_slot() is not null and author<>public.my_slot());
commit;
