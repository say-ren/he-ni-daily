begin;
-- 首页日期行的「对方新增活动」提示：每个授权账户保存一个上次查看时间线的时间戳。
-- 只在 public.members 增加一列，不加新表、不加新桶，不修改或放宽任何现有策略。
-- 执行顺序：schema.sql 之后即可；与 voice*.sql / photo-notes.sql / entry-segments.sql 无依赖，执行先后不限。
--
-- 字段：public.members.timeline_seen_at timestamptz（可空；首次查看前为 null）。
-- 权限（最小增量，不扩大 RLS）：
--   1. grant update(timeline_seen_at) on public.members to authenticated —— 列级授权，
--      不给整表 update，slot / user_id 仍不可由客户端修改。
--   2. 新增精确 update 策略 update_own_timeline_seen：
--      using(user_id=auth.uid()) with check(user_id=auth.uid())，只能改自己那一行。
--   3. 读取沿用已有 own_membership（仅本人行）；统计另一账户新增日记/回复沿用已有
--      read_entries / read_notes（授权成员可见），不新增任何 select 策略，不读对方时间戳。
-- 云端探测：GET /rest/v1/members?select=timeline_seen_at&limit=0。
--   未执行本脚本时 seenReady=false，/entries 仍返回 activity，但按对方全部按日写作数/回复数
--   展示且文案去掉「新」字；/timeline-seen 直接跳过，不影响阅读。
-- 更新：进入日期时间线时 PATCH /rest/v1/members?user_id=eq.<自己的 uid>
--   {"timeline_seen_at":"<ISO 时间>"}；只写自己一行，不维护逐条已读状态。
--
-- 回退（整段去掉注释符后可直接执行；列删除即丢失时间戳，前端自动降级，不影响日记/回应数据）：
-- begin;
-- drop policy if exists update_own_timeline_seen on public.members;
-- revoke update(timeline_seen_at) on public.members from authenticated;
-- alter table public.members drop column if exists timeline_seen_at;
-- commit;

alter table public.members add column if not exists timeline_seen_at timestamptz;
grant update(timeline_seen_at) on public.members to authenticated;
drop policy if exists update_own_timeline_seen on public.members;
create policy update_own_timeline_seen on public.members for update to authenticated
  using(user_id=auth.uid()) with check(user_id=auth.uid());
commit;
