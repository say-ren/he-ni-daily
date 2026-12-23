// 只把界面代码合成一次脚本加载；PDF 库留在 vendor 目录，点“导出 PDF”时才按需加载。
const fs=require('node:fs');
const path=require('node:path');
const crypto=require('node:crypto');
const root=path.resolve(__dirname,'..');
const library=fs.readFileSync(path.join(root,'site/vendor/pdf-lib.min.js'));
const stylesheet=fs.readFileSync(path.join(root,'site/experience.css'));
const drafts=fs.readFileSync(path.join(root,'site/drafts.js'),'utf8');
const ui=fs.readFileSync(path.join(root,'site/ui.js'),'utf8');
const player=fs.readFileSync(path.join(root,'site/player.js'),'utf8');
const voice=fs.readFileSync(path.join(root,'site/voice.js'),'utf8');
const app=fs.readFileSync(path.join(root,'site/app.js'),'utf8');
const bundle=drafts+'\n'+ui+'\n'+player+'\n'+voice+'\n'+app;
fs.writeFileSync(path.join(root,'site/app.bundle.js'),bundle);
// 内容哈希写入入口的查询参数，避免浏览器继续使用旧脚本、样式或 PDF 库。
const hash=value=>crypto.createHash('sha256').update(value).digest('hex').slice(0,10);
const index=path.join(root,'site/index.html'),html=fs.readFileSync(index,'utf8');
const next=html.replace(/app\.bundle\.js(?:\?v=[a-f0-9]+)?/,'app.bundle.js?v='+hash(bundle))
  .replace(/experience\.css(?:\?v=[a-f0-9]+)?/,'experience.css?v='+hash(stylesheet))
  .replace(/data-pdf-lib="[^"]*"/,'data-pdf-lib="vendor/pdf-lib.min.js?v='+hash(library)+'"');
if(next!==html)fs.writeFileSync(index,next);
