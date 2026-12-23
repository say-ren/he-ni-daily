# 云端部署说明

当前项目已部署到 GitHub Pages + Supabase。完整的交接、运行、数据结构和部署说明请阅读仓库根目录的 [README.md](../README.md)。

新建项目时按以下顺序理解数据库脚本：

1. `schema.sql`：初始表、成员与 RLS。
2. `link-accounts.sql`：将两个已有 Supabase Auth 用户对应到 A/B。执行前核对邮箱和用户身份。
3. `voice.sql`：语音回复与私有语音存储桶。
4. `voice-entry.sql`：语音日记及纯语音批注。

增量迁移 `drafts.sql`（云端草稿表、RLS 与 `draft-media` 桶权限）、`photo-notes.sql`（照片回应目标）、`voice-cleanup.sql`（语音孤儿删除权限）各自独立、可回退，不依赖彼此；执行前先看文件内说明与回退办法。未执行时网页上相应入口会自动隐藏。

现有线上项目已经执行相关脚本。不要在生产库直接重跑 `schema.sql`。修改数据库结构前，先检查现有约束、策略与数据，准备增量迁移并验证两个授权账户及未授权账户的权限。
