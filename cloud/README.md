# 云端部署说明

当前项目已部署到 GitHub Pages + Supabase。完整的交接、运行、数据结构和部署说明请阅读仓库根目录的 [README.md](../README.md)。

新建项目时按以下顺序理解数据库脚本：

1. `schema.sql`：初始表、成员与 RLS。
2. `link-accounts.sql`：将两个已有 Supabase Auth 用户对应到 A/B。执行前核对邮箱和用户身份。
3. `voice.sql`：语音回复与私有语音存储桶。
4. `voice-entry.sql`：语音日记及纯语音批注。
5. `voice-cleanup.sql`、`photo-notes.sql`：语音孤儿清理权限、整张照片回应目标（增量迁移，二者互不依赖，均应在第 6 步之前执行）。
6. `entry-segments.sql`：在前述迁移之后执行。日记内容片段（`entries.segments`），支持一段日记里按顺序插入多条语音与照片；含片段校验、写入策略与「仅授权成员可删本人目录中未被任何日记、日记语音片段或批注引用语音」的删除策略。回退用 `entry-segments-rollback.sql`，可直接整份复制执行，文件头给出会阻止回退的空正文记录检查与数据丢失说明。
7. `block-notes.sql`：最后执行。给文字、照片、每段语音统一增加可选 `notes.block_key`；旧留言不改写。迁移未执行时网页隐藏新的块留言入口。回退用 `block-notes-rollback.sql`，有块留言时安全闸会拒绝删除数据。

执行顺序要点：`entry-segments.sql`、`photo-notes.sql` 与 `block-notes.sql` 会覆盖同一个 `validate_note_range()`；若之后重跑前两者，须再重跑 `block-notes.sql` 恢复块留言校验。`entry-segments.sql` 与 `voice-cleanup.sql` 创建同名同义的 `cleanup_voices` 策略，先 drop 再 create，重复执行结果一致。

现有线上项目已执行 1–4，以及第 6 步 `entry-segments.sql`（2026-12-23 由用户在 Supabase SQL Editor 执行成功，并确认多段语音校验函数已支持片段）。`site/cloud.js` 的 `select=segments&limit=0` 探测因此为 `segmentsReady=true`，云端多段语音不再降级为单段模式。第 5 步两份增量迁移是否已在生产库执行，以线上实际列与策略为准；若日后重跑 `photo-notes.sql`，需再重跑 `entry-segments.sql` 恢复兼容函数。不要在生产库直接重跑 `schema.sql`。修改数据库结构前，先检查现有约束、策略与数据，准备增量迁移并验证两个授权账户及未授权账户的权限。
