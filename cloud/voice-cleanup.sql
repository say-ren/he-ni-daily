begin;
-- 只允许已授权成员删除本人目录中「未被任何日记、日记语音片段或批注引用」的语音。
-- 执行顺序：schema.sql → voice.sql → voice-entry.sql → 本文件（entry-segments.sql 应最后执行）。
-- 与 cloud/entry-segments.sql 创建同名同义的策略；先 drop 再 create，重复执行结果一致。
-- 用 to_jsonb(e)->'segments' 读取可选列，因此本文件在 entry-segments.sql 之前单独执行也不会报错。
-- 回退办法：drop policy if exists cleanup_voices on storage.objects;（完整迁移回退见 cloud/entry-segments-rollback.sql）
drop policy if exists cleanup_voices on storage.objects;
create policy cleanup_voices on storage.objects for delete to authenticated using(
  bucket_id='voices' and public.my_slot() is not null
  and (storage.foldername(name))[1]=auth.uid()::text
  and not exists (
    select 1 from public.entries e
    where e.audio_path=name
       or exists (
         select 1 from jsonb_array_elements(coalesce(to_jsonb(e)->'segments','[]'::jsonb)) as s(value)
         where coalesce(s.value->>'kind','voice')='voice' and s.value->>'path'=name
       )
  )
  and not exists (select 1 from public.notes n where n.audio_path=name)
);
commit;
