# 语音作为日记编辑内容片段 · 验证记录

时间：2026-12-23 19:00–19:40 GMT+8
分支：`opt/entry-segments-20261223`（基于 `main` 的 `3f703d1`，即云端草稿方案合并后整体 Revert 的干净基线）

## 1. 数据模型检查与最小改动

实现前检查 `cloud/schema.sql`、`voice.sql`、`voice-entry.sql`、`server.cjs`、`site/cloud.js`：`entries` 只有 `audio_path`/`audio_seconds`（本地为 `audio`/`audio_seconds`）一列单段语音；`body` 保存完整文字，`photo_at` 与 `notes.start/end` 都是基于 `body` 的 UTF-16 偏移。继续写 `audio_path` 会覆盖前一段；把音频塞进正文会破坏旧批注定位。

因此**只给 `entries` 增加一列 `segments`**（云端 `jsonb`、本地 `TEXT` 存 JSON），按创作顺序存内容片段：

```
{kind:'voice', position, path, seconds}   // path → 私有 voices 桶内本人目录下的独立对象
{kind:'photo', position}                  // 照片数据仍在 photo 列，photo_at 与该 position 一致
```

数组顺序即创作顺序；`position` 沿用正文 UTF-16 偏移，与照片、批注同口径。旧日记 `segments` 为空，读取时把 `photo` 与 `audio_path` 折算成兼容片段（旧单段语音在文末），**不改写旧行、不改 `notes` 回应模型**。`notes` 的单段回应语音保持不变。

迁移 `cloud/entry-segments.sql`：加列 + `valid_entry_segments()` 与 check 约束（≤20 项、位置/时长/路径结构）+ 放宽纯片段日记的 `entries_body_check` + `write_entries` 校验语音路径归属 + `voices` 桶 `cleanup_voices` 删除策略 + 更新 `validate_note_range()` 让纯语音片段日记仍可 `0/0` 回应；用 `to_jsonb(new)` 兼容 `photo-notes.sql` 尚未/已经执行两种情况。文件头写执行顺序与回退，`begin/commit` 包裹，可单独执行。**本环境无 Supabase SQL Editor 授权，未执行线上 SQL。**

降级：`site/cloud.js` 用 `select=segments&limit=0` 探测 `segmentsReady`；未迁移时不查询可选列、编辑页退回单段语音字段，不报错也不谎称启用。

## 2. 分阶段提交

| 阶段 | 提交 | 内容 |
| --- | --- | --- |
| ① 数据层与 API | `a656dfa` | `cloud/entry-segments.sql` 初版、本地 SQLite 列与 `/drafts` 无关的两端 API、旧云端模拟适配 |
| ② 统一片段模型与前端 | 见 `git log` | `segments` 改为含 `kind:'photo'` 的有序内容片段数组；编辑页内容块流、一次发布、失败重试；全文/日期/回应定位/PDF/JSON 按序呈现；样式与本机草稿 |
| ③ 验证与文档 | 见 `git log` | 2 个新验证脚本、3 个旧脚本适配、README / cloud README / 本记录 |

## 3. 验证结果

全套：`for f in tests/verify-*.cjs; do node $f; done` → **15/15 通过**；隔离目录 `node scripts/build.cjs`、`node --check`（app.js / app.bundle.js / cloud.js / voice.js / drafts.js / server.cjs / 测试脚本）、`git diff --check` 均通过。所有脚本使用隔离临时目录、临时 SQLite 与 390×844 无头 Edge，不碰 `.private/journal.sqlite` 与线上数据；浏览器进程按 `browser-helper.cjs` 清理。

新增：

- `tests/verify-entry-segments-mobile.cjs`：真实浏览器 390×844，MediaRecorder 替身。录制→语音片段出现在编辑页并可试听→继续写文字→第二条语音→移除第一条→失败重试→一次发布→日期页/全文/完整备份顺序→换账号打开并按需取两段播放链接。同时检查窄屏无横向溢出、触控范围、批注 `data-offset` 仍在。
- `tests/verify-entry-segments-api.cjs`：本地隔离 SQLite（顺序、两账号播放、日期/导出、幂等、非法片段拒绝）+ 云端 REST/Storage 模拟（探测、逐段独立上传不覆盖、幂等重试、409 复用不误删、降级）+ 迁移脚本静态审查（列/约束/策略/函数/回退）。

适配的旧脚本：`verify-voice-preview.cjs`（改为片段的试听/重录/移除/草稿/失败重试，回应页语音两段式保留）、`verify-browser-retry.cjs`、`verify-date-photo.cjs`（新编辑页 DOM 与录音流程）、`verify-cloud-preview.cjs` / `verify-photo-notes.cjs`（新增 `select=segments&limit=0` 探测的模拟）。

## 4. 验收条件对照

| # | 条件 | 覆盖方式 | 结果 |
| --- | --- | --- | --- |
| 1 | 录音确认后语音出现在编辑页、可试听、再继续写文字 | `verify-entry-segments-mobile.cjs` 步骤 1–2；`verify-voice-preview.cjs` 步骤 1–2 | 通过 |
| 2 | 两条以上语音、图文语音顺序与插入顺序一致 | 手机脚本步骤 3（块序列 `text/voice/text/voice/text`），发布后 `segments` 与备份顺序一致；API 脚本含 `voice/photo/voice` 混合顺序 | 通过 |
| 3 | 只发布一篇完整日记、旧日记正常显示 | 手机脚本发布后 `archive`/`segments` 断言；API 脚本旧日记折叠为文末兼容片段、旧 `data-offset` 仍在 | 通过 |
| 4 | 移除一条不影响其他；失败重试不丢片段、不重复 | 手机脚本步骤 4–6；API 脚本 `clientId/stamp` 幂等 | 通过 |
| 5 | 两账号能打开播放；日期页、全文、PDF/JSON 导出顺序一致 | 手机脚本步骤 7–8；API 脚本 `/date`、`/entry-voice/:id/:index`、`/export`；`verify-pdf-export.cjs` 兼容旧 mock 与片段顺序 | 通过 |
| 6 | 本地与 Supabase 迁移、存储权限通过测试；未确认迁移前不声称线上启用 | 迁移脚本静态审查 + 云端 REST/Storage 模拟（含 409、清理、降级）+ 本地 SQLite 实测；**未在真实 Supabase 执行 SQL**，线上启用需用户在 SQL Editor 执行迁移并复核 | 代码与模拟通过，线上待用户执行迁移 |
| 7 | 手机实际走通录制、继续写、第二条语音、发布、阅读播放 | `verify-entry-segments-mobile.cjs` 全流程（390×844 真实 Edge + 受控麦克风替身） | 通过 |

## 5. 风险与未完成项

- 线上 SQL 迁移未执行：多段语音入口在迁移前自动隐藏，代码上线 ≠ 功能启用。执行 `cloud/entry-segments.sql` 后按文件头说明复核列、约束、策略与函数，再确认入口。
- 浏览器测试使用受控 MediaRecorder 替身与隔离临时 SQLite；**没有实体手机、真实麦克风或真实 Supabase 实测**。
- `cloud/photo-notes.sql`、`cloud/voice-cleanup.sql` 仍未执行；与本迁移无依赖，但 `cleanup_voices` 策略由本迁移一并创建（同名同义，重复执行结果一致）。
- PDF 只输出语音时长占位，PDF 本身不能嵌音频；完整备份的 JSON 含每段 base64 音频。

## 6. 发布核对（2026-12-23 19:49 GMT+8）

- 已推送分支 `opt/entry-segments-20261223`（`8f1e73e`），并以 `--no-ff` 合并到 `main`：合并提交 `cfeb035`，`3f703d1..cfeb035` 推送到 `origin/main`。
- GitHub Actions run `51324881472`（push / main / `cfeb035`）**completed success**；deployment `8789833624` 状态 `success`（`25630173205`）。
- 线上 <https://say-ren.github.io/he-ni-daily/> 入口资源：`app.bundle.js?v=5b6758c64f`、`data-pdf-lib="vendor/pdf-lib.min.js?v=0f9a5cad07"`；已确认线上 bundle 含内容块编辑/按序渲染代码，线上 `cloud.js` 含 `segmentsReady` 探测与多段上传逻辑。
- **只读探测**：以授权账户登录后请求 `/rest/v1/entries?select=segments&limit=0` 返回 `400 / 42703 column entries.segments does not exist`，确认 `cloud/entry-segments.sql` 尚未在 Supabase 执行。因此**代码已上线，但云端多段语音功能仍未启用**：`segmentsReady=false`，编辑页退回单段语音，「再录一段」入口隐藏，不会报错。执行迁移并复核后功能才会出现。
