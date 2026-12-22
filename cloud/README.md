# 上线准备

## 当前状态

本地版使用 SQLite，线上版使用 GitHub Pages 和 Supabase。推送 main 分支后会自动构建和发布网页。
GitHub Actions 只上传 site 文件夹，账户密码、数据库和本机范例均在上传范围外。

## 连接两个服务

1. 创建 Supabase Free 项目。
2. 在 SQL Editor 执行 schema.sql 一次。
3. 在 Authentication 创建两个邮箱密码用户，将各自 UUID 分别绑定 A、B：
   insert into public.members(slot,user_id) values ('A','第一个UUID'),('B','第二个UUID');
4. 在 Auth 设置关闭 Allow new users to sign up。
5. 在 site/config.js 填入公开配置：

   window.journalCloud = {
     url: 'https://项目编号.supabase.co',
     key: '公开 publishable key',
     accounts: { '练习': '第一个邮箱', '茜茜': '第二个邮箱' }
   };

   用户密码在 Supabase Auth 中设置。服务端 secret/service_role key 不得写入仓库。
6. 创建 GitHub 仓库，上传项目代码。保留 .gitignore，勿上传 .private。
7. 仓库 Settings → Pages → Source 选择 GitHub Actions。
8. 将代码推送至 main，工作流发布 site 文件夹。

## 上线前验证

分别用两个账户发表带图内容、给原句批注、互相回复。退出后应无法通过接口读取日记或私有照片。
第三个未授权 Auth 用户应无法读取任何正文。
验证导出包含正文、补记、批注以及可离线使用的图片。
以上云端验证需要真实项目，当前尚未执行。
本机真实记录尚未迁移，待线上账号与权限验证通过再导入。

## 语音回应

已有项目在 SQL Editor 执行 voice.sql，再回到首页或刷新网页。
语音配置完成前，录音入口自动隐藏。语音文件存入私有 voices 存储桶，限两个已授权账户读取。
录音每条最长 120 秒。恢复备份包含音频文件，PDF 则显示语音时长。

写作页语音需要在 voice.sql 之后执行 voice-entry.sql。该迁移增加语音日记字段，并允许对纯语音内容留下回应。
语音回应、写作试听、当天列表与阅读页共用 player.js，提供播放、暂停、进度和时长。
