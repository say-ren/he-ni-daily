begin;
-- 与 schema.sql 的 cleanup_photos 对称：允许授权成员删除自己 UUID 目录下的孤儿语音。
-- 执行顺序：schema.sql → voice.sql → voice-entry.sql → 本文件。
-- 回退办法：drop policy if exists cleanup_voices on storage.objects;
drop policy if exists cleanup_voices on storage.objects;
create policy cleanup_voices on storage.objects for delete to authenticated using(
  bucket_id='voices' and public.my_slot() is not null and
  (storage.foldername(name))[1]=auth.uid()::text
);
commit;
