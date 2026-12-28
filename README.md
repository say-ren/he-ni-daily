# 和你 · 项目交接文档

> 给接手本项目的开发者或 agent。以当前代码和实际部署为准，修改前先阅读本文。

## 1. 产品目标与不可改动的主线

这是仅供 **练习** 与 **茜茜** 两人使用的私人日记。目标是轻松分享生活和想法，而非打卡产品。

主流程：**日期归档 → 当天按时间排列的内容 → 原文与批注对话**。两人都能随时写，平时自然轮流；首页显示“今天轮到谁写”作为轻提示，不限制发表。短内容和长内容使用同一数据模型，不做“日记/随笔”分类。发表后原文保留，作者有新想法可加补记。不要擅自加入已读、积分、连续打卡等压力功能。

短内容的判断目前在 `site/app.js` 的 `openDate()`：去掉换行后 **不超过 100 个 Unicode 字符**，可在当天列表直接打开回应；较长内容进入全文后针对选中的文字批注。对话关闭后应回到原阅读位置。语音内容也能直接回应。每段对话固定绑定原文的 `start/end` 位置；纯语音条使用 `0/0`。

## 2. 已有功能

- 两个授权账户登录；手机优先，电脑可用。
- 首页展示对方最近写的、最近回复、按月和日期归档，以及从 **2026-11-21 为第 1 天**计算的相处天数。
- 当天时间轴展示文字、照片缩略图（点开进入全文可看大图）、语音和回复数。
- 写作页是文字、照片、语音的**内容块流**：录音确认后语音片段进入当前编辑页，可试听、重录、移除；继续写文字后还能再插一段语音。点一次「发表」把整篇按创作顺序一起发布，文字、照片、全部语音片段的本机草稿在离开页面后保留。照片按原比例展示。
- 原文选区批注、整张照片回应、多轮文字/语音回复。已发表原文不可直接编辑，作者可以补记。
- 原文页选中文字可直接留言；照片角落和每段语音旁用小图标进入对应对话，已有文字块留言也在文字末尾显示图标与数量。首页日期右上角只显示新日记与新留言的合计数字；进入当天后，数字显示在相应记录旁；原文中的小红点标明留言位置。打开原文才将该篇日记标为已看，打开具体对话才将其中对方留言标为已看。旧 `0/0` 语音留言保留独立的整篇入口。新块留言以 `notes.block_key` 绑定具体块；云端未读提示需执行 `cloud/note-unread.sql`，未执行时不显示未读提示。
- 语音最长 120 秒，录制时显示实际音量，播放时按真实音频波形和进度显示；点按播放/暂停。
- 设置页提供页面颜色、字号、字体；设置只作用于**当前账户在当前设备上的浏览器**。
- 导出 PDF 图文日记册，包含正文、照片、补记、批注文字；多段语音按创作顺序以时长占位。另有 JSON 完整备份，包含文字、照片和每段语音文件数据。
- 写入带稳定请求标识和时间戳，网络回执丢失后重试可避免常见重复发表。

尚未实现：自动/每周备份、备份文件导入恢复、推送通知、离线应用。设置中的“下载完整备份”只会**下载文件**，不会自动恢复。不要把 PDF 当成可完整恢复的数据备份。

## 3. 部署和数据位置

- 线上网站：<https://say-ren.github.io/he-ni-daily/>
- GitHub 仓库：<https://github.com/say-ren/he-ni-daily>
- 默认分支：`main`
- Supabase 项目 URL：`https://sgnpzxacreavazalumdc.supabase.co`
- 网页由 GitHub Pages 托管。推送 `site/**`、`scripts/**` 或工作流文件到 `main` 后，`.github/workflows/pages.yml` 会构建并发布 `site/`。
- 线上日记、批注、补记存在 Supabase Postgres；照片放在私有 `photos` bucket，语音放在私有 `voices` bucket。网页通过 Supabase Auth 登录、REST 接口读写，浏览器只使用公开的 publishable key。
- `site/config.js` 中的项目 URL、publishable key 和账户显示名到邮箱的映射属于客户端公开配置；**不要放 service_role key、数据库密码或账户密码**。
- `public.members` 将两个 Auth 用户 UUID 对应为 `A=练习`、`B=茜茜`；数据库表和存储桶用 RLS 限制为这两个成员。公开注册已关闭。改账户前要核对 Auth、members、客户端映射。
- GitHub Pages 的静态资源可公开获取；日记正文与私有媒体的访问权限依赖 Supabase Auth、RLS 和短期签名 URL。修改数据库策略或存储桶时，必须验证匿名账户、第三个未授权账户不能读取数据。
- 免费服务的可用性、额度和休眠规则可能变化；后续决策请以服务商当时说明为准。两人主要在中国大陆使用，真机网络可达性要实际测试。

## 4. 代码地图

| 路径 | 职责 |
| --- | --- |
| `site/index.html` | 静态入口 |
| `site/app.js` | 页面、内容块编辑与按序展示、批注交互、PDF 导出 |
| `site/experience.css` | 全站布局、主题和移动端样式 |
| `site/ui.js` | 共用线条图标 |
| `site/cloud.js` | 线上 Supabase Auth、表、内容片段与照片/语音读写、迁移探测及完整导出 |
| `site/drafts.js` | IndexedDB 本机草稿，失败时回退到 localStorage |
| `site/voice.js` | 录音、试听、录音草稿 |
| `site/player.js` | 共用语音播放器及波形 |
| `site/vendor/...` | PDF 依赖及许可证 |
| `scripts/build.cjs` | 将 PDF 依赖和网页脚本打包成 `site/app.bundle.js` |
| `server.cjs` | 本地 SQLite 版 API 和静态服务；不参与线上部署 |
| `seed.cjs`, `photo-samples.cjs` | 本地样例数据 |
| `cloud/schema.sql` | 初始数据库结构、成员与 RLS |
| `cloud/link-accounts.sql` | 将已有 Auth 账户绑定 A/B |
| `cloud/voice.sql`, `cloud/voice-entry.sql` | 语音回复、语音日记迁移 |
| `cloud/voice-cleanup.sql`, `cloud/photo-notes.sql` | 语音孤儿清理权限、整张照片回应目标（增量迁移，尚未默认执行） |
| `cloud/entry-segments.sql` | 日记内容片段：`entries.segments`、片段校验、写入/删除权限（应最后执行、可回退；2026-12-23 已在 Supabase 执行，未执行前云端自动降级为单段语音） |
| `cloud/entry-segments-rollback.sql` | 片段迁移的完整回退脚本，可直接复制执行；含回退前会阻止回退的空正文记录检查与完整函数恢复 |
| `.github/workflows/pages.yml` | GitHub Pages 自动发布 |
| `.private/` | 本地数据库、测试文件、账户资料；被 Git 忽略，严禁上传 |

`site/app.bundle.js` 是构建产物，已在 `.gitignore` 中。修改源码后执行构建；不要手改 bundle。旧的 `手机交互原型.html` 是早期原型，不是线上入口。

## 5. 本地启动与修改

需要 Node.js 24 或带 `node:sqlite` 的版本。本地服务器使用 `.private/accounts.json` 的 A/B 口令；首次启动若文件不存在，会生成随机口令。不要在文档、提交或聊天中公开真实口令。

```powershell
node scripts/build.cjs
node server.cjs
```

默认地址为 <http://127.0.0.1:4186/>；可用 `JOURNAL_HOST`、`JOURNAL_PORT` 环境变量调整。仅在**本地**测试改动时使用这个服务器；线上的真实数据不会自动同步到本地 SQLite。服务器首次运行会建立表并加载样例，建议用隔离的临时副本做需要写入的测试。

`site/config.js` 仅在 `.github.io` 主机名启用云端接口，因此本地地址走 SQLite。修改前端后至少运行：

```powershell
node scripts/build.cjs
node --check site/app.bundle.js
git diff --check
```

针对改动进行真实交互验证：手机宽度下检查首页、当天、全文、批注弹层、写作和设置；若改了媒体或存储，再验证两账户读写、播放、导出和权限。可复跑的验证脚本在 `tests/verify-*.cjs`（隔离临时目录与临时 SQLite，不碰 `.private/journal.sqlite` 和线上数据），逐条结果见 `tests/VERIFY_STAGE4.md`。

## 6. 数据与交互约定

核心表是 `entries`（原文、时间、作者、照片位置、旧单段语音路径、`segments` 内容片段）、`notes`（entry、原文 `start/end`、显式目标 `target`/`photo_at`、作者、回复、语音路径）、`additions`（作者补记）、`members`（授权账户）。

`entries.segments` 是按创作顺序排列的 JSON 数组，每项 `{kind:'voice'|'photo', position, path?, seconds?}`；`position` 仍是正文的 UTF-16 偏移，与 `photo_at`、`notes.start/end` 同口径。语音的 `path` 指向私有 `voices` 桶内本人目录下的独立对象；照片数据仍在 `photo` 列，`photo_at` 与 photo 片段的 `position` 保持一致。数组顺序即创作顺序，同位置的照片/语音不会错位。旧日记 `segments` 为空，读取时把 `photo`/`audio_path` 折算成兼容片段（旧单段语音在文末），旧行不改写、批注偏移不变。

数据库脚本请按 `schema.sql → voice.sql → voice-entry.sql → voice-cleanup.sql / photo-notes.sql → entry-segments.sql` 理解：**`entry-segments.sql` 必须最后执行**，因为它与 `photo-notes.sql` 会先后覆盖同一个 `validate_note_range()`；之后若重跑 `photo-notes.sql`，需再重跑片段迁移以恢复兼容函数（两者幂等）。三份增量迁移都可单独执行、可回退，**执行前先看文件内说明与回退办法，不要不经检查在生产库重新执行初始建表脚本**。`cleanup_voices` 删除策略在数据库层就限制为「已授权成员 + 本人目录 + 未被任何日记、日记语音片段或批注引用的语音」，不只依赖前端自律；`voice-cleanup.sql` 与 `entry-segments.sql` 创建同名同义策略，重复执行结果一致。迁移未执行时，`site/cloud.js` 用 `select=segments&limit=0` 探测并降级为单段语音，不会报错或谎称多段功能已启用。

批注位置使用 JavaScript 字符串的 UTF-16 偏移，后端也检查上界。调整正文分段、表情处理或选区计算时，必须保证偏移仍与**原始正文**一致。已发表正文不可直接改动，否则旧批注会错位。纯语音记录正文可以为空，此时只允许针对 `0/0` 留下回应。

线上照片和语音按登录用户 UUID 建路径，桶保持私有；每段语音用 `<uid>/<clientId>-<片段序号>.<ext>` 独立路径，不会覆盖前一段；显示时使用签名 URL。客户端会把照片压缩为 JPEG 再上传，语音限制 4 MB / 120 秒。完整 JSON 导出会读取媒体并内嵌为 data URL，文件可能较大；PDF 在浏览器中生成，页面是图片，文本不可直接搜索或复制。

## 7. 接手时优先注意

1. 先看 `git status`，不要覆盖用户未提交的文件。根目录 `手机交互原型.html` 可能一直是未跟踪的旧原型。
2. 修改 UI 时保留“日期 → 当天内容 → 原文/批注”的路径，并在真实手机宽度检验。
3. 修改数据结构时同步检查 `cloud.js`、数据库迁移、RLS、`server.cjs` 本地行为，以及完整备份/PDF。
4. 部署后确认 GitHub Actions 成功，并实际打开线上网址；不要只凭 `git push` 判断已上线。
5. 线上是真实私人数据。自动化测试优先用隔离本地库；如必须在线写测试内容，先明确测试记录的性质与后续处理。
6. 目前没有自动备份或 JSON 导入恢复。若实现定期备份，应先设计备份文件的私密保存位置、访问权限、失败提醒和恢复演练。
