-- 在控制台创建两个用户并勾选 Auto Confirm User 后执行。
begin;
do $$
begin
 if (select count(*) from auth.users where email in ('lianxi@he-ni.example.com','xixi@he-ni.example.com')) <> 2 then
  raise exception '请先创建两个登录账户，再执行此脚本';
 end if;
end $$;
insert into public.members(slot,user_id)
select case email when 'lianxi@he-ni.example.com' then 'A' else 'B' end,id
from auth.users where email in ('lianxi@he-ni.example.com','xixi@he-ni.example.com')
on conflict(slot) do update set user_id=excluded.user_id;
commit;
