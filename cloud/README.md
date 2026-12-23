# 云端部署说明

当前项目已部署到 GitHub Pages + Supabase。完整的交接、运行、数据结构和部署说明请阅读仓库根目录的 [README.md](../README.md)。

新建项目时按以下顺序理解数据库脚本：

1. `schema.sql`：初始表、成员与 RLS。
2. `link-accounts.sql`：将两个已有 Supabase Auth 用户对应到 A/B。执行前核对邮箱和用户身份。
3. `voice.sql`：语音回复与私有语音存储桶。
4. `voice-entry.sql`：语音日记及纯语音批注。
5. `entry-segments.sql`：日记内容片段（`entries.segments`），支持一段日记里按顺序插入多条语音与照片；含片段校验、写入策略与 `voices` 桶本人目录的删除策略，可单独执行并在文件头注明回退办法。

`voice-cleanup.sql`、`photo-notes.sql` 与 `entry-segments.sql` 互不依赖；`entry-segments.sql` 与 `voice-cleanup.sql` 创建同名同义的 `cleanup_voices` 策略，重复执行结果一致。现有线上项目已执行 1–4；**`entry-segments.sql` 尚未在 Supabase SQL Editor 执行**，执行前代码会自动降级为单段语音。不要在生产库直接重跑 `schema.sql`。修改数据库结构前，先检查现有约束、策略与数据，准备增量迁移并验证两个授权账户及未授权账户的权限。
