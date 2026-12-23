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

**当前状态**：代码已提交、已推送、已上线（main `7af92a1`，Actions run `51324881472`）；数据库迁移未执行，云端多段语音功能未启用，线上仍是单段语音降级模式。上述审查结果待用户确认后再决定是否修补脚本口径或执行迁移。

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

- 分支内为分阶段提交，**未合并 main、未推送线上部署、未执行线上 SQL**；线上仍是 `7af92a1` 对应代码 + 单段语音降级，`segmentsReady=false`。
- 待用户验收「迁移差异 + 权限测试结果」后，再由用户在 Supabase SQL Editor 执行**补正后的** `cloud/entry-segments.sql`（按 §7.3 先做只读检查，按 §7.4 复核），刷新首页后才会出现多段语音入口。
- 真实 Supabase 的 RLS 行为、真实麦克风与实体手机仍未实测；PDF 只放语音时长占位，完整备份 JSON 含每段音频。
