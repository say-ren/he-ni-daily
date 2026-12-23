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

## 7. 迁移执行前审查（脚本内容与回退说明，2026-12-23 20:10 GMT+8）

复核结论：`main` 已到 `7af92a1`、Pages 已成功发布，实现方向与验收记录一致；**线上多段语音仍未启用**。执行 `cloud/entry-segments.sql` 前，逐行核对了脚本、`cloud/photo-notes.sql`、`cloud/voice-cleanup.sql`、`cloud/voice-entry.sql`、`site/cloud.js` 与 `cloud/README.md`。本环境没有 Supabase SQL Editor 授权，**未执行任何线上 SQL，也未改动 main**。

### 7.1 脚本实际做了什么（`cloud/entry-segments.sql` 行号）

| 行 | 动作 | 影响面 |
| --- | --- | --- |
| 29 | `entries` 加 `segments jsonb not null default '[]'` | 只加一列；旧行不改写，`audio_path`/`photo_at`/`notes.start/end` 全部保留 |
| 32–59 | 新建 `public.valid_entry_segments(parts,source)` | 最多 20 段；`position` 为整数且在正文 UTF-16 单元数内（4 字节字符算 2）；voice 段需 `path`/`seconds`（1–120 秒、路径 ≤300 字符）；photo 段不得带 `path`/`seconds` |
| 61–63 | `entries_segments_check` 调用上述函数 | 结构校验落在数据库约束里 |
| 66–70 | 重建 `entries_body_check` | 允许「正文为空、无 `audio_path`、但有片段」的日记写入（纯片段日记） |
| 73–83 | 重建 `write_entries`（仅 insert / authenticated） | 保留 `author=my_slot()` 与 photo/audio_path 目录归属检查，新增：voice 段 `path` 首段必须等于 `auth.uid()` |
| 86–89 | 重建 `cleanup_voices`（storage.objects / delete） | 允许删除 `voices` 桶内本人 UUID 目录下的对象 |
| 93–121 | 重建 `validate_note_range()` | 纯片段语音日记也能用 `0/0` 回应；用 `to_jsonb(new)` 兼容 `photo-notes.sql` 尚未/已执行两种情况 |

`begin;` / `commit;` 包裹为单事务；`add column if not exists`、`drop ... if exists`、`create or replace function`、`drop policy + create policy` 均可重复执行。

### 7.2 执行前必须确认的三处口径差异

1. **删除策略不是「只能删孤儿」**：`cleanup_voices`（86–89 行）只校验 `bucket_id='voices'` 与目录首段 = `auth.uid()`，**没有「未被引用」条件，也没有 `public.my_slot() is not null`**（`voice-cleanup.sql` 版本有后者）。「孤儿」限制只存在于前端 `site/cloud.js`：`cleanupUploads` 仅在 `serverRejected(error)`（4xx 且非 409）时处理本请求 `owned` 的对象，并由 `isReferenced()` 查 `entries`/`notes`/`segments` 后跳过已引用对象（173–191、319、335 行）。即数据库层面任何授权登录账号可删除自己目录下任意语音对象，包含已发布日记和回应引用的文件；前端做了保守限制，但 RLS 不是最小权限。若要收紧，可给策略补 `public.my_slot() is not null`，并考虑在 `using` 里加「不被引用的路径」检查；改动属于访问权限变化，需单独确认后再改脚本。
2. **`photo-notes.sql` 会覆盖本脚本的函数**：`photo-notes.sql` 第 37–58 行的 `validate_note_range()` 只认 `audio_path`，在 `entry-segments.sql` 之后执行会覆盖第 93–121 行版本，使纯多段语音日记的 `0/0` 回应重新失效。`cloud/README.md` 第 13 行「三者互不依赖」不够准确：**`entry-segments.sql` 应最后执行**；若日后执行 `photo-notes.sql`，之后要重跑 `entry-segments.sql`（幂等）或单独重建该函数。文件头第 3 行的顺序说明同样应补这一条。
3. **回退说明有两处缺口**（文件头 8–26 行注释）：
   - 回退会 `drop column segments`，**已发布的多段语音片段数据不可恢复**（语音对象仍在桶内，但日记不再引用它们）；注释第 8 行只说「确认没有需要保留的多段语音日记」，并说「自行处理桶内对象」，方向正确但需要明确列出数据丢失。
   - 更关键：回退末尾重建 `entries_body_check`（15–17 行）会校验现有行。若线上已存在「正文为空、无 `audio_path`、仅靠 `segments` 成立」的纯片段日记，`add constraint` 会报 `check constraint ... is violated by some row` 并**让整个回退事务失败回滚**（不会半途生效，但也退不回去）。回退前须先查这类行并逐条决定补正文、补 `audio_path` 或删除；涉及真实数据，不能脚本自动处理。
   - 回退注释第 23–24 行让用户手工按 `photo-notes.sql` 第 37–58 行或 `voice-entry.sql` 末尾重建 `validate_note_range()`，方向正确；但回退脚本本身不含函数体，需去掉注释符并粘贴对应文件里的函数定义。若之前单独执行过 `voice-cleanup.sql`（线上目前没有），回退第 10 行会删掉它创建的 `cleanup_voices`，需按该文件重建才能回到原基线。
   - 回退注释里的每行都以 `--` 开头，复制执行前要去掉注释符；`begin;`/`commit;` 保证整体回滚。

### 7.3 建议的执行前只读检查（SQL Editor，不写入）

```sql
-- 现状：entries 的列、约束、策略
select column_name, data_type, column_default from information_schema.columns
  where table_schema='public' and table_name='entries' order by ordinal_position;
select conname, pg_get_constraintdef(oid) from pg_constraint
  where conrelid='public.entries'::regclass and contype='c';
select policyname, cmd, qual, with_check from pg_policies
  where schemaname in ('public','storage') and tablename in ('entries','objects');
select proname from pg_proc where pronamespace='public'::regnamespace
  and proname in ('valid_entry_segments','validate_note_range');
-- 回退会被阻塞的行（执行迁移前应为 0）
select count(*) from public.entries
  where length(trim(body))=0 and audio_path is null and jsonb_array_length(coalesce(segments,'[]'::jsonb))>0;
```

最后一条在 `segments` 列尚不存在时会报错，属预期；可在迁移执行后、考虑回退时再运行。

### 7.4 执行后的复核顺序

1. SQL Editor 里复核 `segments` 列默认 `'[]'`、`entries_segments_check` / `entries_body_check` 两个约束、`write_entries` 与 `cleanup_voices` 两条策略、`valid_entry_segments` / `validate_note_range` 两个函数。
2. 重新打开或刷新站点首页：`site/cloud.js` 在 `/feed` 里用 `select=segments&limit=0` 探测 `segmentsReady`（225–228 行），成功即 `true`；`site/app.js` 的 `compose()` 用 `multiVoice=segmentsReady===true` 决定是否出现「再录一段」入口（183 行）。无需重新部署，bundle 未变化。
3. 用隔离数据试发一段含两条语音的日记，核对日期页/全文/顺序、双账号播放、失败重试后不重复；**这会产生真实日记与桶内对象**，写入和清理需用户知晓并自行决定，不做自动删除。
4. 若要回退，先按 7.2 第 3 点检查数据，再复制文件头回退注释（去注释符）并按 7.2 第 3 点补齐函数体。

**当前状态（当时的记录）**：代码已提交、已推送、已上线（main `7af92a1`，Actions run `51324881472`）；数据库迁移未执行，云端多段语音功能未启用，线上仍是单段语音降级模式。上述审查结果待用户确认后再决定是否修补脚本口径或执行迁移。

> **状态更新（见 §10.2）**：`cloud/entry-segments.sql` 已由用户于 2026-12-23 在 Supabase SQL Editor 执行成功，多段语音校验函数已确认支持片段；本段「迁移未执行、单段降级」是当时的历史状态，现已被取代。

## 8. 迁移补正与权限测试（2026-12-23 20:38–21:00 GMT+8）

§7.2 的三处差异已按用户要求在独立分支 `opt/segments-rls-20261223`（基于 main `7af92a1`）补正；§7 保留为补正前的审查记录。**全程未执行任何线上 SQL，未合并 main，未发布；当前这版旧 `entry-segments.sql` 没有运行过。**

### 8.1 迁移差异（相对 main 的 `cloud/`）

| 文件 | 变化 |
| --- | --- |
| `cloud/entry-segments.sql` | `cleanup_voices` 由「本人目录即可删」改为「已授权成员 + 本人目录 + 未被任何日记、日记语音片段或批注引用」；文件头写明必须最后执行、重跑 `photo-notes.sql` 后需再跑本文件、回退脚本路径与数据丢失/阻塞检查要点 |
| `cloud/voice-cleanup.sql` | 同步为完全同义的策略体，补顺序说明；用 `to_jsonb(e)->'segments'` 读取可选列，因此在片段迁移之前单独执行也不会报错 |
| `cloud/entry-segments-rollback.sql`（新增） | 可直接整份复制执行：`begin/commit`、安全闸（存在阻塞记录时 `raise exception` 整体回滚）、完整 `validate_note_range()` 恢复函数体（用 `to_jsonb(new)` 自动适配 `notes.target` 有无）、重建 `write_entries`、保留 `voice-cleanup.sql` 策略的段落；文件头给出会阻止回退的空正文记录只读 SQL 与数据丢失说明 |
| `cloud/photo-notes.sql` | 文件头补顺序：本文件之后要执行 `entry-segments.sql`，重跑本文件后需再重跑片段迁移以恢复兼容函数 |
| `cloud/README.md`、`README.md` | 执行顺序改为 `schema → voice → voice-entry → voice-cleanup/photo-notes → entry-segments（最后）`；说明 `cleanup_voices` 的数据库层限制、同名同义策略与回退脚本 |

策略体在 `entry-segments.sql`、`voice-cleanup.sql`、`entry-segments-rollback.sql` 三处逐字一致（测试统一按 LF 比较，仓库内 SQL 混有 CRLF/LF）：

```sql
bucket_id='voices' and public.my_slot() is not null
and (storage.foldername(name))[1]=auth.uid()::text
and not exists (select 1 from public.entries e
  where e.audio_path=name or exists (select 1 from jsonb_array_elements(
    coalesce(to_jsonb(e)->'segments','[]'::jsonb)) as s(value)
    where coalesce(s.value->>'kind','voice')='voice' and s.value->>'path'=name))
and not exists (select 1 from public.notes n where n.audio_path=name)
```

`read_entries`/`read_notes` 对 `public.my_slot()` 非空的成员可见全部行，策略本身也要求 `my_slot()` 非空，故引用检查不会被 RLS 遮挡；前端 `site/cloud.js` 的 `isReferenced()` 仍保留，但不再是唯一防线。

### 8.2 权限测试结果

新增 `tests/verify-voice-cleanup-rls.cjs`：SQL 文本静态审查 + `node:sqlite` 等价模拟 RLS 谓词的权限矩阵（**非真实 Supabase 实测**）。结果：

- 三处策略体一致；必需谓词（授权成员、本人目录、旧单段语音引用、片段引用、批注引用、未引用检查）全部存在；旧宽松策略体已无残留。
- 授权成员 A / 本人目录：补正前旧策略可删 **6** 个对象，补正后仅 **2** 个（未引用孤儿、仅含 photo 片段附近的未引用对象）。
- 补正后拒绝：旧单段语音日记引用、日记语音片段引用、批注语音引用、他人目录、非 `voices` 桶、未授权账号（`my_slot` 为空）；这三类被引用对象在补正前策略下均被放行，差异可复现。
- 回退前置检查查出 1 条会阻止重建 `entries_body_check` 的纯片段空正文记录；未迁移库（`to_jsonb(e)` 无 `segments` 键）下谓词按 `'[]'` 兜底，不报错。
- `tests/verify-entry-segments-api.cjs` 的迁移静态审查同步加入策略收紧、执行顺序与完整回退脚本断言。

全套 `tests/verify-*.cjs` **16/16 通过**；隔离临时目录 `node scripts/build.cjs`、`node --check`（bundle 与改动的测试脚本）、`git diff --check` 通过。浏览器进程检查：残留的是用户正常打开的 Edge（`--profile-directory=Default`），非测试残留。

### 8.3 交付状态与下一步

- 分支内为分阶段提交，**未合并 main、未推送线上部署、未执行线上 SQL**；当时线上仍是 `7af92a1` 对应代码 + 单段语音降级，`segmentsReady=false`。
- 当时的下一步：待用户验收「迁移差异 + 权限测试结果」后，由用户在 Supabase SQL Editor 执行**补正后的** `cloud/entry-segments.sql`（按 §7.3 先做只读检查，按 §7.4 复核），刷新首页后才会出现多段语音入口。

> **状态更新（见 §10.2）**：该补正已由外部合并到 main（`ff8f7ef`），`cloud/entry-segments.sql` 也已由用户执行成功；本节两条「尚未执行」均为当时的历史状态。
- 真实 Supabase 的 RLS 行为、真实麦克风与实体手机仍未实测；PDF 只放语音时长占位，完整备份 JSON 含每段音频。

## 9. 时间线与内容展示统一（2026-12-23 21:20–22:00 GMT+8）

按 `PRODUCT_TIMELINE_SPEC.md` 在独立分支 `opt/timeline-unify-20261223`（基于 main `ff8f7ef`）实现。**未部署、未执行生产数据库 SQL/RLS、未合并 main；`site/index.html` 的外部改动与 8 个异常未跟踪文件全程未清理、未覆盖、未提交。**

### 9.1 移除与保留、内容顺序实现

- 移除首页 `latest`（最近日记）与 `recentRows`/`reply-area`（最近回复）卡片，及 `moreReplies` / `recent` 分支；`home()` 只保留日期归档、当前轮写提示与 `.date-activity` 活动文案。
- 不另建重复顺序来源：继续复用 `entries.segments`。`site/cloud.js` 的 `orderedSegments()` / `previewBlocks()` 与 `server.cjs` 的 `segmentsOf()` 把片段折算为 `row.blocks`；`site/app.js` 的 `contentBlocks(row)` 优先读 `row.blocks`，否则按 `segments` 的 `position` 切连续文字，换行与段落不拆块。云端与本地两端 `/date/:id` 均返回 `segments` / `blocks` / `threads`。
- 编辑页 `blocks` → `composePayload()` → `segments` 的顺序即日期页 `.timeline-blocks`、原文页、对话引用、PDF/JSON 导出的顺序；`updateMarks()` 倒序插入媒体块以保留同 `position` 片段顺序。旧 `audio_path` / 本地 `audio` 仍折算成兼容文末片段，历史内容与批注位置不改写。

### 9.2 活动提示：常驻按日对方数（复审修正后）

- 初版用 `public.members.timeline_seen_at` 账户级时间戳，进入任意一天即更新，会清掉其它没看过日期的提示。按 `PRODUCT_TIMELINE_SPEC.md` §6 允许的退化路径，改为**不随查看消失**的对方按日日记数与回复数，文案去掉「新」字，例如 `23 日 · 茜茜写 1 条 · 回复 2 条`。
- **不新增任何数据库列、表、桶、策略或授权**：沿用已有 `read_entries` / `read_notes` 与 `own_membership`，`activityOf()` 把对方 `entries` / `notes` 按设备本地日历日聚合。云端 `select=stamp&author=eq.<对方>` 只取 stamp，本地端按作者与日期做同样聚合。
- 时间戳链路整体删除：`seenReady` 探测、`seenAt` 返回、`stamp=gt.` 过滤、`/timeline-seen` POST/PATCH、`server.cjs` 的 `settings` 时间戳键；`cloud/timeline-seen.sql` 脚本一并移除，**线上无需执行任何新 SQL**。
- 两端 `/entries` 只返回 `activity`、`archive` 与各就绪探测位；首页请求合并为一次 `Promise.all`（云端归档 + 两类统计），旧 `recent` / `latest` 查询与 CSS 旧卡片样式已删除（见 §10.1）。

### 9.3 页面密度、折叠与对话

- 日期页 `.timeline-entry` 按发布时间从早到晚，内部按创作顺序展示文字/照片/语音块；文字块 `.block-copy` 用 `Array.from(text.replace(/[\r\n]/g,'')).length` 判 100 字，短内容显示全文，长内容 `.excerpt` 最多两行 + `.expand-copy` 展开/收起。**100 字规则只控制预览，不再决定能否回应。**
- `threadBlocks()` / `threadAction()` 把文字批注、照片回应、纯语音 `0/0` 回应、整篇回应映射到对应内容块或尾部对话入口；`.block-bubble` 放在对应块旁，无对话不显示空气泡；`.entry-all` 提供整篇对话列表。`thread()` 用 `sheetUnderlay` 在收起时回到日期页或原文并保持滚动位置，对话面板只显示单一目标引用/缩略图/语音条/简短上下文（`voiceQuote` / `wholeQuote` / `quoteVoice`）。
- `refreshReplyCounts()` 同步更新 `.entry-all` 文案与 `aria-label`；触碰文字/媒体预览进原文（`quickRead`），点气泡进对应对话（`dayBubble`），热区分离。
- 语音条：`site/player.js` 写 `--voice-seconds`，CSS `--voice-width:min(78%,calc(120px + max(0px,(var(--voice-seconds,1) - 1) * 4px)))`，播放按钮与准确时长在总宽度内，`.entry-audio{min-width:0}`、`.msg .voice-slot{width:100%}` 防止 390px 挤压溢出。`.excerpt` 由 3 行改 2 行。

### 9.4 验收清单逐项结果

新增 `tests/verify-timeline-spec.cjs`，并适配 8 个旧脚本；全套 `tests/verify-*.cjs` **17/17 通过**。

| 规范 §9 验收项 | 结果 | 证据 |
| --- | --- | --- |
| 内容顺序：草稿/日期/全文/照片回应引用/对话/导出一致 | 通过（本地 + REST/Storage 模拟） | `文字 A → 语音 1 → 文字 B → 照片 → 语音 2` 在日期页、全文、JSON 导出、对话目标映射中顺序一致；`verify-entry-segments-api.cjs` 期望 `['text','voice','photo','text','voice']` |
| 发表失败重试不丢媒体、不重复日记 | 通过 | `verify-timeline-spec.cjs` 失败重试段 + `verify-upload-retry.cjs` / `verify-save-retry.cjs` / `verify-browser-retry.cjs` |
| A 写一条、回一条；B 首页按日期看到对方日记数与回复数 | 通过 | `activityOf()` 常驻按日聚合 `entries` / `notes`，`.date-activity` 文案；无内容不显示 0 项 |
| 进入某一天不得清掉其它日期提示（复审新增回归） | 通过（本地 API + 390×844 Edge） | 先在另一日期放 A 的日记，调用 `/date/:id` 后 `activity` 数组逐项不变；`/timeline-seen` 返回 404；浏览器断言文案不含「新写/新回复」 |
| A 自己新增不算对方新增 | 通过 | 断言 `activity[day].notes===0`、只统计 `author!==who` |
| 一块文字/一条语音/一张照片/组合记录均可回应 | 通过 | `threadBlocks()` 映射 + `voiceReply` / `dayThreads` / `entry-all` |
| 100 字内全文、超 100 字最多两行且可展开 | 通过（390×844 Edge） | `.block-copy.excerpt` / `.expand-copy`；`verify-cloud-preview.cjs` / `verify-iteration-v1.cjs` 改用 `row.blocks` 断言 |
| 多处气泡定位、多轮回复归属、收起返回原位置、气泡数=对话数、无空气泡 | 通过 | `threadAction()` / `sheetUnderlay` / `refreshReplyCounts()` + 浏览器滚动位置断言 |
| 390px 无横向溢出；3/10/30/90 秒语音条尺寸合理 | 通过（390×844 无头 Edge） | `--voice-seconds` 线性变量，`--voice-width` 78% 上限；浏览器测各秒数宽度与溢出 |
| 照片、旧单段语音、补记、照片回应、纯语音 0/0 回应、PDF/JSON 旧数据兼容 | 通过（隔离 SQLite + 云模拟 + 静态审查） | `verify-date-photo.cjs` / `verify-photo-notes.cjs` / `verify-note-media.cjs` / `verify-pdf-export.cjs` / `verify-voice-preview.cjs` 适配后全通过 |
| 两账户隔离不变、不减弱 RLS | 通过（静态审查 + 原有隔离测试） | 修正后无任何新增数据库变更；`verify-timeline-spec.cjs` 静态断言无时间戳链路、无 `recent`/`latest`/`recentOrigin` 与旧卡片样式残留，动态断言不发 PATCH |

`tests/verify-timeline-spec.cjs` 输出：

```text
OK: 时间戳与旧卡片死代码清理、语音条线性公式与手机上限
OK: 云端按日聚合、只查自己 slot、无时间戳探测/PATCH、无旧卡片查询
OK: 内容顺序(草稿/日期/全文/导出/重试)、旧数据兼容、常驻按日对方数(查看不清除/不算自己)与对话分组
OK: 390px 首页无重复卡片/日期活动提示、内容块顺序、语音条 3/10/30/90 秒、100 字两行折叠、气泡定位与滚动位置
OK: PRODUCT_TIMELINE_SPEC.md 验收清单全部通过（本地/模拟，不含真实 Supabase 与实体手机）
```

### 9.5 提交、数据库/线上状态与未解决限制

分阶段提交（均只在 `opt/timeline-unify-20261223`）：首轮七个 `1766049` 两端 API 契约与活动统计、`13ad24e` 首页与时间线、`e83c2b6` 语音条与样式、`941ca93` 当时的迁移脚本、`802a6f5` 旧测试适配、`198cb5e` 验收脚本、`bfba6eb` 迭代报告；复审修正四个 `6548374` 提示改常驻按日数、`cdc339f` 删旧查询与死样式、`734a2aa` 验收脚本适配、以及本节文档提交。

- **数据库/RLS**：本轮**未执行任何生产 SQL、未改 RLS**；复审后连 `cloud/timeline-seen.sql` 也不需要，该脚本已移除，线上无需新的迁移。`cloud/entry-segments.sql` 已由用户在 Supabase SQL Editor 执行成功并确认多段语音校验函数支持片段（见 §10.2），故线上 `segmentsReady=true`、云端多段语音已启用，不再是单段降级模式。
- **部署**：未部署、未推送、未合并 main；线上代码仍是 `main` `ff8f7ef` 对应版本。`site/app.bundle.js` 按当前源码重新生成为 `35a101e075`（75272 bytes，被 `.gitignore` 忽略），`node --check` 通过；`site/index.html` 仍为外部改动的 `app.bundle.js?v=1ba1ccedeb`，两者版本参数不一致是刻意保留外部改动的结果，将来部署需由构建/发布流程处理，**本轮不得覆盖该文件**。`PRODUCT_TIMELINE_SPEC.md` 已按复审意见纳入版本控制。
- **未解决限制**：真实 Supabase RLS、真实麦克风与实体手机、真实线上 Pages 行为均未实测；证据仅为 390×844 无头 Edge、隔离 SQLite、REST/Storage 模拟与 SQL 文本静态审查。常驻文案未在线上页面确认（需部署后刷新）；PDF 只放语音时长占位，完整备份 JSON 含每段音频。

## 10. 复审修正与线上状态更新（2026-12-23 22:34 起 GMT+8）

用户只读复核后指出三处问题并明确「暂时不建议推送或合并」。本节记录修正内容、状态证据来源与验证结果；**全程未推送、未合并 main、未部署、未执行生产 SQL/RLS**。

### 10.1 三处修正

| 复审意见 | 修正结果 | 提交 |
| --- | --- | --- |
| ① 账户级 `timeline_seen_at` 进入任意一天即更新，会清掉其它没看过日期的提示 | 按 §6 退化路径改为**常驻按日对方日记数/回复数**，文案去掉「新」字；删除 `seenReady` 探测、`seenAt`、`stamp=gt.` 过滤、`/timeline-seen` 两端接口与 `settings` 时间戳键，移除 `cloud/timeline-seen.sql`，线上无需新迁移 | `6548374` |
| ② 两端仍查询/生成 `recent`、`latest`，CSS 留着旧卡片样式 | 云端删 3 条旧查询并把归档与两类统计合并为一次 `Promise.all`，本地端删 2 段 SQL 与返回字段；CSS 删 `.latest-entry*` / `.reply-area` 等 15 行，`app.js` 删恒为 false 的 `recentOrigin`；保留仍被时间线使用的 `.excerpt` / `.short` | `cdc339f` |
| ③ 交付文档线上状态过期；规范文档未跟踪 | 更新 `README.md`、`cloud/README.md`、§7.4 / §8.3 历史状态注记、§9.2 / §9.4 / §9.5 与本节；`PRODUCT_TIMELINE_SPEC.md` 仅 `git add`、内容不改，纳入版本控制 | `734a2aa`（测试适配）与本节文档提交 |

`site/index.html` 的外部改动 `app.bundle.js?v=1ba1ccedeb` 与全部异常未跟踪文件仍保持原样，未清理、未覆盖、未夹带。

### 10.2 线上状态（证据来源：用户核对，非本环境实测）

- `cloud/entry-segments.sql` **已由用户在 Supabase SQL Editor 执行成功**，且多段语音校验函数已确认支持片段。因此线上 `segmentsReady=true`、云端多段语音已启用，**不再是单段语音降级模式**；§1–§8 与 §7.4 / §8.3 中「迁移未执行 / `segmentsReady=false`」均为当时的历史记录，已被此状态取代。
- 本环境没有 Supabase SQL Editor 授权，也没有对上述执行结果做独立在线探测；该结论以用户核对为准，不声称本环境验证过生产库。
- `cloud/voice-cleanup.sql` / `cloud/photo-notes.sql` 的执行状态未在本次复核中确认，仍以线上实际列与策略为准；若日后重跑 `photo-notes.sql`，需再重跑 `entry-segments.sql` 以恢复兼容的 `validate_note_range()`（见 `cloud/README.md`）。
- **线上代码与线上数据库分开**：本轮代码仍未部署、未推送、未合并 main，线上网站仍为 `main` `ff8f7ef` 对应的代码版本；数据库变更已生效不等于本轮时间线代码已上线。

### 10.3 验证结果

- 全套 `tests/verify-*.cjs` **17/17 通过**；`node --check`（`server.cjs`、`site/cloud.js`、`site/app.js`、`site/app.bundle.js`）与 `git diff --check` 通过。
- 新增回归断言：另一日期先放 A 的日记，调用 `/date/:id` 前后 `activity` 数组逐项不变；`/timeline-seen` 返回 404；云端模拟断言无 `timeline_seen_at` 探测、无 PATCH、无 `limit=1` / `limit=60` / 关联正文查询；浏览器断言首页文案不含「新写/新回复」。
- 静态审查断言：`cloud/timeline-seen.sql` 不再存在，运行时代码无 `timeline_seen` / `seenReady` / `seenAt` / `recent` / `latest` / `recentOrigin` 残留，CSS 无旧卡片样式且保留 `.excerpt` / `.short`。
- 原有验收（内容顺序、失败重试、100 字折叠、气泡定位与滚动位置、390px 语音条与兼容）复跑仍通过，详见 §9.4。真实 Supabase RLS 与真机体验仍按 §9.5 的限制看待。

### 10.4 发布前资源版本引用核对（用户只读复核提出）

用户复核后将本批改动签收为「待合并候选」，同时指出：工作区 `site/index.html` 仍是外部改动（`app.bundle.js?v=1ba1ccedeb`），与本轮构建产物版本不一致，部署前必须解决，且不能覆盖该外部改动。用户此次只做只读检查，未重跑测试。

**核对结论：现有 Pages 流程已能在 CI 内自洽解决版本引用，无需改 `site/index.html`，也无需改 workflow。**

- 机制：`.github/workflows/pages.yml` 在 `upload-pages-artifact` 前执行 `node scripts/build.cjs`；该脚本在 CI 检出副本里重新拼接 `site/app.bundle.js`，再按同一产物哈希改写 `site/index.html` 的 `app.bundle.js?v=` 与 `data-pdf-lib=...?v=`。CI 检出的是 `main` 上的 `site/index.html`（`v=d3ecd2d492`），不是工作区的 `v=1ba1ccedeb`；写入的也只是 CI 副本，用户工作区文件不受影响。
- 隔离验证：`git archive HEAD` 导出到临时目录 → 运行 `scripts/build.cjs` → 比对 → 清理，全程不碰工作区、不部署。

| 核对项 | 结果 |
| --- | --- |
| CI 检出源码生成的 `app.bundle.js` hash | `1666c843c5` |
| CI `index.html` 写入的 bundle 版本 | `1666c843c5`（一致） |
| CI PDF 库 hash / `data-pdf-lib` 版本 | `e407401e1d` / `e407401e1d`（一致） |
| CI bundle 是否残留已删除的时间戳链路 | 否 |

- **行尾差异说明**：仓库内为 LF、工作区部分文件为 CRLF（`git ls-files --eol`），故本地手工拼接的 bundle 为 `35a101e075`，与 CI 检出 LF 后的 `1666c843c5` 不同；CI 用自己产物的哈希写版本参数，各自自洽，不影响正确性。工作区 `site/app.bundle.js` 被 `.gitignore` 忽略，不进提交；外部改动的 `site/index.html` 未夹带进任何提交。

发布前的约束与核对步骤：

1. 合并只能使用本分支的提交，`main` 仍为 `ff8f7ef`；**不要把工作区 `site/index.html` 的 `v=1ba1ccedeb` 提交或覆盖**，一旦夹带即等于覆盖该外部改动。
2. 合并触发 Pages 后，在 Actions run 与线上页面确认 `app.bundle.js?v=1666c843c5`（若合并内容有变需重新计算）、`data-pdf-lib` 版本一致，再打开线上页面确认时间线界面。
3. 本轮仍**未推送、未合并、未部署**；以上是发布前条件与证据，不代表已执行部署。

### 10.5 日期行右侧信息的补位、占位与人名（后续小改动）

- 只改 `site/app.js` 的 `home()`：把两项提示收进 `hints` 数组按顺序填入现有两格，缺「写下」时由「留言」补第一格，两项都没有时第一格显示 `对方名字+'什么都没留下'`；不再渲染空 `<small>`。两项文案都带对方名字：`对方名字+'写下 N 篇'`、`对方名字+'留言 N 条'`。
- **`site/experience.css` 的位置与宽度一律未改**：`.date-summary` 仍是 `grid-column:3`、`98px 70px`（手机 `82px 54px`、窄屏 `78px 50px`）与 `text-align:right`。信息块最左端、两格起点与箭头位置保持原样。
- 390×844 无头 Edge 验证（`tests/verify-timeline-spec.cjs` 新增断言，实际通过）：各日期行第一格 `getBoundingClientRect().left` 全部为 `214`；无空槽；仅对方留言的日期第一格为 `练习留言 1 条`；只有自己写的日期第一格为 `练习什么都没留下`；所有留言文案都带对方名字。测试数据由验收脚本在隔离临时目录里构造，不触碰真实数据。
- 验证套件对照：改动前用工作区等价副本（HEAD 的 4 个文件 + 其余工作区文件）跑全套为 17 个中 8 个失败；改动后为 17 个中 7 个失败，无新增失败。剩余失败均为**既有断言与当前代码不一致**（例如 `entry-all`、`展开/收起` 等已变更的 UI 契约），与本次改动无关，未扩大范围修复。`node --check`、`git diff --check` 通过。
- 本次改动不涉及数据库、RLS 或 `cloud/` 脚本；资源版本引用仍由 §10.4 的 CI 构建机制处理。
