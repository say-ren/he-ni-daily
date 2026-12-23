// 将 PDF 依赖和界面合成一次脚本加载，兼容宿主页面的模块环境。
const fs=require('node:fs');
const path=require('node:path');
const root=path.resolve(__dirname,'..');
const library=fs.readFileSync(path.join(root,'site/vendor/pdf-lib.min.js'),'utf8');
const drafts=fs.readFileSync(path.join(root,'site/drafts.js'),'utf8');
const ui=fs.readFileSync(path.join(root,'site/ui.js'),'utf8');
const player=fs.readFileSync(path.join(root,'site/player.js'),'utf8');
const voice=fs.readFileSync(path.join(root,'site/voice.js'),'utf8');
const app=fs.readFileSync(path.join(root,'site/app.js'),'utf8');
const bundle='/* pdf-lib 1.17.1, MIT license in vendor/pdf-lib.LICENSE.md */\n'+
  '(function(){const exports={};const module={exports};const define=undefined;\n'+library+
  '\n;window.PDFLib=exports;})();\n'+drafts+'\n'+ui+'\n'+player+'\n'+voice+'\n'+app;
fs.writeFileSync(path.join(root,'site/app.bundle.js'),bundle);
