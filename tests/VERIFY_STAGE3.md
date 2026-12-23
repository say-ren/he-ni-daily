# 第三阶段验证记录：语音云端草稿页

时间：2026-12-23 18:20–18:40 GMT+8
分支：`opt/cloud-drafts-20261223`（基于 `3167cd8`，即已合并到 `main` 的上一阶段版本）
状态：**本地提交**，未推送、未合并 `main`、未发布；`cloud/drafts.sql` 未在生产 Supabase 执行。

## 提交

| 阶段 | 提交 | 内容 |
| --- | --- | --- |
| ① 数据库与 API | `a7fea8a` | `cloud/drafts.sql`（`public.drafts` + 4 条 RLS 策略 + `draft-media` 私有桶与 3 条 Storage 策略，可单独执行/回退）；`server.cjs` 本地 SQLite `drafts` 表与 `/drafts`、`/draft-voice/:id`、`/drafts/delete`、`/entries`、`/notes` 的草稿发布逻辑；`site/cloud.js` 云端对称实现与 `draftReady` 探测 |
| ② 界面 | `fe1c58e` | `site/app.js`：写作/回应页「存草稿」、首页草稿入口与草稿列表、试听/继续编辑/重录/删除/发布、发布成功删草稿、原直接发表不变；`site/experience.css` 草稿页样式 |
| ③ 验证与文档 | 见 `git log` 最新提交 | `tests/verify-drafts-api.cjs`、`tests/verify-drafts-mobile.cjs`、本文、README/cloud README；并补齐 JSON 完整备份对草稿的覆盖（PDF 仍只绘制已发表内容） |

## 数据与权限

- 独立 `drafts` 表：`kind`（`entry`/`note`）、`body`、`audio_path`/`audio_seconds`、`photo_path`/`photo_position`、`entry`/`start`/`end`/`target`/`photo_at`、`client_id`、`stamp`、`created_at`。照片回应草稿保留 `target='photo'` 与 `photo_at`。
- 未发布内容不写 `entries`/`notes`；音频与照片先传到私有 `draft-media` 桶（路径首段为登录 UUID）。
- 云端 RLS：`owner=auth.uid()` 且 `public.my_slot() is not null`；写策略要求 `author=my_slot()`。Storage 只读/上传/删除策略都限定自己 UUID 目录。
- 发布带 `draftId` 与同一 `clientId`/`stamp`：写入成功后才删除草稿行与草稿媒体；失败或断网不删除；响应丢失后的重试命中幂等分支返回同一条记录。
- `/entries` 返回的 `draftReady` 由 `select=id&limit=0` 探测得出，迁移未执行时入口隐藏；本地 SQLite 恒为 true。

## 验证结果（15 个脚本全部通过）

| 脚本 | 结论 |
| --- | --- |
| `verify-drafts-api.cjs`（新） | 本地 SQLite + 云端 REST 模拟：两账户隔离、旧 entries/notes 不受影响、上传/发布失败保留、重试不重复、只删本人草稿、照片回应目标保留、草稿媒体清理、完整备份含本人草稿 |
| `verify-drafts-mobile.cjs`（新） | 390×844 真实 Edge：保存草稿 → 列表试听 → 继续编辑 → 发表 → 草稿移除；草稿页发布失败保留 + 重试只发布一次；回应页存草稿、删除、返回；无横向溢出、按钮 ≥40px |
| `verify-voice-preview.cjs` | 两段式试听/发送、失败保留、重试不重复、窄屏键盘，未回归 |
| `verify-photo-notes.cjs`、`verify-date-photo.cjs` | 照片回应目标、日期缩略图、导出与浏览器返回，未回归 |
| `verify-cloud-preview.cjs`、`verify-home-summary.cjs` | 更新模拟以接受 `draftReady` 探测；摘要与首页精简查询未回归 |
| 其余 8 个 `verify-*.cjs` | 保存重试、上传冲突、批注语音、PDF 懒加载、首页按月、手机主流程、返回原位置、迭代 v1 均通过 |

其他检查：`node --check`（`server.cjs`、`site/cloud.js`、`site/app.js`、新增测试脚本）、隔离临时目录内 `node scripts/build.cjs` 生成 bundle 后 `node --check site/app.bundle.js`、`git diff --check` 全部通过。构建在临时目录执行，没有覆盖工作区里被其他操作改动的 `site/index.html` 与 `site/app.bundle.js`。

## 覆盖对照

| 要求 | 验证位置 |
| --- | --- |
| 两账户隔离 | api 脚本本地 + 云端模拟；RLS 与 Storage 策略只读/写本人 |
| 旧日记不受影响 | api 脚本比对 `entries`/`notes` 数量；全套 15 脚本回归 |
| 上传/发布失败保留 | 云端模拟 `failUpload`/`failPublish`；手机脚本注入 500 |
| 重试不重复 | 两端幂等分支 + 手机脚本 `posts=2`、条目只增 1 |
| 删除只删本人草稿 | api 脚本 B 删 A 草稿返回 404 |
| 手机窄屏试听与返回 | 手机脚本 390×844：试听元素、卡宽、返回首页/日期页、无横向溢出 |

## 已知风险与未做事项

- `cloud/drafts.sql` **未执行线上 SQL**，线上没有 `drafts` 表与 `draft-media` 桶；云端脚本由 REST 模拟验证，未连真实 Supabase。
- 没有实体手机 + 真实麦克风实测；浏览器测试使用 MediaRecorder 替身与隔离临时 SQLite。
- `cloud/photo-notes.sql`、`cloud/voice-cleanup.sql` 仍未执行；与本次迁移无依赖。
- 工作区存在他人留下的 8 个 0 字节异常未跟踪文件与被修改的 `site/index.html`；已只读留档到 `.workbuddy/backup-untracked-20261223-1818/`，未清理、未覆盖、未提交。
