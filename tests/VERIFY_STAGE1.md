# 第一阶段验证记录（可靠性改动）

- 时间：2026-12-23 16:44 GMT+8
- 环境：Windows / Node.js v22.23.4 / Microsoft Edge 无头浏览器（手机视口 390×844，deviceScaleFactor 2，mobile=true）
- 数据隔离：所有测试在 `os.tmpdir()` 临时目录复制 `server.cjs`、`seed.cjs`、`photo-samples.cjs`、`site/` 后运行，使用独立端口与临时 SQLite；**未触碰 `.private/journal.sqlite`、未写入线上 Supabase**。
- 复核命令（在仓库根目录执行）：

```bash
node scripts/build.cjs
node --check site/app.bundle.js
node --check site/cloud.js
node --check server.cjs
node --check scripts/build.cjs
git diff --check
for f in tests/verify-*.cjs; do echo "=== $f ==="; node "$f" || exit 1; done
```

## 静态检查与构建

- `node scripts/build.cjs` 通过，`site/index.html` 引入 `app.bundle.js?v=fa01600773`。
- 4 个文件 `node --check` 通过，`git diff --check` 通过（仅 CRLF 提示，无空白错误）。

## 实际验证结果（逐条输出）

| 脚本 | 覆盖场景 | 实际输出 |
| --- | --- | --- |
| `tests/verify-cloud-preview.cjs` | 云端 `/entries` 100 字符规则与 `app.js` 日期页判断 | `OK: 云端短文字多行显示全文、长文字多行仅显示摘要、100 emoji 判为短文` |
| `tests/verify-iteration-v1.cjs` | 本地隔离端到端：版本化 bundle 路由、登录、短/长内容布尔口径与日期页判断、100 emoji、短文字多行不截尾、同 `clientId` 重复提交、批注语音懒加载 | `OK: bundle 版本路由 / 登录 / 短长内容布尔口径与日期页判断 / 批注语音懒加载均通过` |
| `tests/verify-mobile-flow.cjs` | 真实浏览器 390×844：首页 → 日期 → 全文 → 拖选原句 → ＋批注 → 收起 → 返回当天，检查横向溢出与 `inert` | `OK: 390x844 手机宽度 首页→日期→全文→批注→收起回原位→返回当天，均无横向溢出` |
| `tests/verify-browser-retry.cjs` | 真实浏览器 390×844：长文滚动 120px 打开/收起对话后返回阅读原位；批注首次 POST `/notes` 500 后报错、保留草稿、重试成功且不重复；照片+语音写作首次 POST `/entries` 500 后保留正文与照片、重试成功入库且照片/语音均存在 | `OK: 返回阅读原位(120px) / 批注失败重试保留草稿且不重复 / 照片+语音写作失败重试保留草稿并成功入库` |
| `tests/verify-note-media.cjs` | 云端签名链接 500：写批注与重读全文均不报错、保留 `audio_path`、签名恢复后 `/note-voice/:id` 可播放、全程零 DELETE | `OK: 签名失败不报错、批注保留、重读全文不报错、恢复后播放可重试、未触发删除` |
| `tests/verify-save-retry.cjs` | 云端：上传成功但写库 4xx 拒绝→清理自传孤儿；写库超时→不删任何文件；同 `clientId` 重复点击→合并为一次；失败后同标识重试成功且不重复 | `OK: 写库拒绝清理孤儿 / 超时不误删 / 重复点击合并为一次 / 同标识重试成功` |
| `tests/verify-upload-retry.cjs` | 云端「首次请求仍在进行、用户同时重试」：409 复用上传路径、已被日记引用的照片/语音、写入 409 冲突均零 DELETE；本请求 201 且无引用时孤儿清理仍生效 | `OK: 并发重试 409 与已引用文件均不误删，真实无引用孤儿仍会清理` |

## 100 字符规则样例说明

- 短文字多行：`'字\n' × 100`（200 字符、去换行 100 有效字；本地写入会 trim 末尾换行）→ `preview_truncated=false`，`preview` 为完整正文，日期页显示快速回应入口。
- 长文字多行：`'字\n' × 101`（202 字符、去换行 101 有效字）→ `preview_truncated=true`，`preview` 截前 120 字符，日期页不显示快速回应入口，需进全文。
- 100 个 emoji：有效字符 100、UTF-16 长度 200 → `preview_truncated=false`，`preview` 为完整正文。

## 清理时序修复与复跑（2026-12-23 16:47 GMT+8）

- 审查者独立复跑时发现：`tests/verify-iteration-v1.cjs` 在 `child.kill()` 后立即删除临时目录，Windows 下本地服务仍未完全释放 SQLite 文件句柄，导致断言全过但进程以临时文件占用错误码退出。
- 修复：`verify-iteration-v1.cjs`、`verify-mobile-flow.cjs`、`verify-browser-retry.cjs` 统一增加 `waitForExit()`，先等待本地服务与浏览器子进程退出，再对临时目录做带重试的 `fs.rmSync`。
- 复跑：构建、语法检查、`git diff --check` 后，连续 **3 轮**执行全部 7 个脚本，共 21 次运行全部 `OK`、退出码 0，无临时文件占用报错。

## 未完成 / 风险

1. **`cloud/voice-cleanup.sql` 尚未在 Supabase 线上执行**：目前只有本地迁移文件，线上 `voices` 桶仍无 `DELETE` 策略，语音孤儿清理尚未生效，不能声称线上清理已验证。需在 Supabase SQL Editor 执行后查 `pg_policies` 确认 `cleanup_voices | DELETE`，再验证匿名与第三账户不可删、两授权账户仅可删自己 UUID 目录；回退为 `drop policy if exists cleanup_voices on storage.objects;`。
2. 云端失败重试的媒体清理结果为隔离模拟（受控 Supabase REST/Storage 响应）验证，未在线上真实账户写入测试数据；线上权限与存储行为仍需第 1 条执行后人工确认。
3. 同 `clientId` 并发在单标签靠 `writes` Map、跨标签靠 Web Locks 串行化；强制刷新绕过锁且数据库无 `stamp` 唯一约束时理论上有重复行风险，但不会再误删已引用媒体。
4. 本阶段不包含速度基线数据；第二阶段（PDF 依赖懒加载、首页按需读取）待审查通过后再做并单独测量前后对比。
