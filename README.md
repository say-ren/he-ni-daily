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
- 写作支持长短文字、单张照片（可夹在前后两段文字之间）、纯语音或语音加文字；照片按原比例展示。文字、照片、语音草稿保存在浏览器本机。
- 原文选区批注、整张照片回应、多轮文字/语音回复、全部批注列表、最近回复跳转。已发表原文不可直接编辑，作者可以补记。
- 语音最长 120 秒，录制时显示实际音量，播放时按真实音频波形和进度显示；点按播放/暂停。
- 设置页提供页面颜色、字号、字体；设置只作用于**当前账户在当前设备上的浏览器**。
- 导出 PDF 图文日记册，包含正文、照片、补记、批注文字。语音在 PDF 中仅以时长占位。另有 JSON 完整备份，包含文字、照片和语音文件数据。
- 写入带稳定请求标识和时间戳，网络回执丢失后重试可避免常见重复发表。

尚未实现：自动/每周备份、备份文件导入恢复、推送通知、离线应用。设置中的“下载完整备份”只会**下载文件**，不会自动恢复。不要把 PDF 当成可完整恢复的数据备份。

## 3. 部署和数据位置

- 线上网站：<https://say-ren.github.io/he-ni-daily/>
- GitHub 仓库：<https://github.com/say-ren/he-ni-daily>
- 默认分支：`main`
- Supabase 项目 URL：`https://sgnpzxacreavazalumdc.supabase.co`
- 网页由 GitHub Pages 托管。推送 `site/**`、`scripts/**` 或工作流文件到 `main` 后，`.github/workflows/pages.yml` 会构建并发布 `site/`。
- 线上日记、批注、补记存在 Supabase Postgres；照片放在私有 `photos` bucket，语音放在私有 `voices` bucket，云端草稿媒体放在私有 `draft-media` bucket。网页通过 Supabase Auth 登录、REST 接口读写，浏览器只使用公开的 publishable key。
- `site/config.js` 中的项目 URL、publishable key 和账户显示名到邮箱的映射属于客户端公开配置；**不要放 service_role key、数据库密码或账户密码**。
- `public.members` 将两个 Auth 用户 UUID 对应为 `A=练习`、`B=茜茜`；数据库表和存储桶用 RLS 限制为这两个成员。公开注册已关闭。改账户前要核对 Auth、members、客户端映射。
- GitHub Pages 的静态资源可公开获取；日记正文与私有媒体的访问权限依赖 Supabase Auth、RLS 和短期签名 URL。修改数据库策略或存储桶时，必须验证匿名账户、第三个未授权账户不能读取数据。
- 免费服务的可用性、额度和休眠规则可能变化；后续决策请以服务商当时说明为准。两人主要在中国大陆使用，真机网络可达性要实际测试。

## 4. 代码地图

| 路径 | 职责 |
| --- | --- |
| `site/index.html` | 静态入口 |
| `site/app.js` | 页面、主流程、批注交互、PDF 导出 |
| `site/experience.css` | 全站布局、主题和移动端样式 |
| `site/ui.js` | 共用线条图标 |
| `site/cloud.js` | 线上 Supabase Auth、表、照片、语音、云端草稿读写及完整导出 |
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
| `cloud/voice-cleanup.sql`, `cloud/photo-notes.sql`, `cloud/drafts.sql` | 语音孤儿清理权限、整张照片回应目标、云端草稿表与草稿媒体权限（增量迁移，尚未默认执行） |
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

针对改动进行真实交互验证：手机宽度下检查首页、当天、全文、批注弹层、写作和设置；若改了媒体或存储，再验证两账户读写、播放、导出和权限。`tests/verify-*.cjs` 是当前验证脚本（隔离临时目录、`node:sqlite` 和 390×844 无头 Edge），`tests/VERIFY_STAGE1.md`、`tests/PERF_STAGE2.md`、`tests/VERIFY_STAGE3.md` 是验证记录；`.private/` 里的历史脚本不保证新机器可用。

## 6. 数据与交互约定

核心表是 `entries`（原文、时间、作者、照片位置、语音路径）、`notes`（entry、原文 `start/end`、显式目标 `target`/`photo_at`、作者、回复、语音路径）、`drafts`（未发布的云端草稿）、`additions`（作者补记）、`members`（授权账户）。数据库脚本请按 `schema.sql → voice.sql → voice-entry.sql` 理解；`cloud/voice-cleanup.sql`（语音删除权限）、`cloud/photo-notes.sql`（照片回应目标）与 `cloud/drafts.sql`（云端草稿表与媒体权限）为可单独执行、可回退的增量迁移，**执行前先看文件内说明与回退办法，不要不经检查在生产库重新执行初始建表脚本**。

批注位置使用 JavaScript 字符串的 UTF-16 偏移，后端也检查上界。调整正文分段、表情处理或选区计算时，必须保证偏移仍与**原始正文**一致。已发表正文不可直接改动，否则旧批注会错位。纯语音记录正文可以为空，此时只允许针对 `0/0` 留下回应。

线上照片和语音按登录用户 UUID 建路径，桶保持私有；显示时使用签名 URL。客户端会把照片压缩为 JPEG 再上传，语音限制 4 MB / 120 秒。完整 JSON 导出会读取媒体并内嵌为 data URL，文件可能较大；PDF 在浏览器中生成，页面是图片，文本不可直接搜索或复制。

**云端草稿**：录音结束后仍是「本机草稿 → 试听 → 用户显式点发表/发送」；若点「存草稿」，音频/照片传到私有 `draft-media` 桶，内容写进独立的 `public.drafts`，**不会写进 `entries` 或 `notes`**。草稿记录 `kind`（`entry`/`note`）、正文、音频路径与时长、照片路径与插图位置、回应目标（`entry`/`start`/`end`/`target`/`photo_at`，照片回应保留 `target='photo'` 与 `photo_at`）、`client_id` 与创建时间。RLS 按 `owner=auth.uid()` 且属于授权成员限制，草稿媒体策略同样只放行自己 UUID 目录；删除只作用于本人草稿。发布走原有 `/entries`、`/notes` 接口并带 `draftId` 与同一 `clientId`/`stamp`，**写入成功后才删除草稿与草稿媒体**；失败、断网时草稿保留，重试命中幂等分支不会重复生成日记或批注。首页「草稿」入口、写作/回应页的「存草稿」和草稿列表由 `/entries` 返回的 `draftReady` 控制：云端未执行 `cloud/drafts.sql` 时探测失败，入口自动隐藏；本地 SQLite 始终可用。

## 7. 接手时优先注意

1. 先看 `git status`，不要覆盖用户未提交的文件。根目录 `手机交互原型.html` 可能一直是未跟踪的旧原型。
2. 修改 UI 时保留“日期 → 当天内容 → 原文/批注”的路径，并在真实手机宽度检验。
3. 修改数据结构时同步检查 `cloud.js`、数据库迁移、RLS、`server.cjs` 本地行为，以及完整备份/PDF。
4. 部署后确认 GitHub Actions 成功，并实际打开线上网址；不要只凭 `git push` 判断已上线。
5. 线上是真实私人数据。自动化测试优先用隔离本地库；如必须在线写测试内容，先明确测试记录的性质与后续处理。
6. 目前没有自动备份或 JSON 导入恢复。若实现定期备份，应先设计备份文件的私密保存位置、访问权限、失败提醒和恢复演练。
