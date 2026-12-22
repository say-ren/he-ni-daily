const paras=['下班时天还亮着，我提前一站下车，把手机放回包里，打算沿河走一段。','河边的桂花开了。','走到桥下才发现，平时坐车三分钟的路，慢慢走居然要经过三个路口。有人把车停在树下，蹲着给小狗系鞋带。','球场的灯还亮着。','旁边有两个刚放学的小孩，一人抱着一个篮球，坐在台阶上争论刚才那一球到底算不算进。','我在长椅上坐了一会儿。前阵子总觉得下班和到家中间什么都没发生，今天仔细看看，路上其实挺热闹。','绕到桥另一头，正好看见上次我们坐过的那张椅子。下回带点吃的过来，慢慢坐。','回家前，我又去了趟便利店。','原本只想买牛奶，最后还拿了两袋面包。收银员问我要不要袋子，我才发现牛奶还在货架上。','下次还是列个清单吧。'];

module.exports = db => {
  if(db.prepare('SELECT 1 FROM entries LIMIT 1').get())return;
  db.exec('BEGIN');
  try{
    const put=db.prepare('INSERT INTO entries(author,stamp,body) VALUES(?,?,?)');
    const time=(days,h,m)=>{const d=new Date();d.setDate(d.getDate()-days);d.setHours(h,m,0,0);return d.toISOString()};
    put.run('A',time(3,8,12),'刚出门，想起来牛奶还在冰箱里。');
    put.run('B',time(2,22,10),'周末想去旧书店。上次看见一本封面画着橘子的书，一直记着。');
    const body=paras.join('\n\n'),stamp=time(1,18,20);
    const id=put.run('A',stamp,body).lastInsertRowid;
    const add=db.prepare('INSERT INTO notes(entry,start,end,author,stamp,body) VALUES(?,?,?,?,?,?)');
    for(const [k,who,t,v] of [[1,'B',32,'是上次散步的地方吗？'],[1,'A',36,'对，桥边那条路。'],[3,'B',40,'这么晚还有人打球？'],[9,'B',45,'记得写上牛奶。']]){
      const start=body.indexOf(paras[k]);add.run(id,start,start+paras[k].length,who,time(1,18,t),v);
    }
    put.run('B',time(1,21,46),'到家了。今天最大的成就是没忘带钥匙。');
    db.prepare("INSERT OR IGNORE INTO settings VALUES('first',?)").run(JSON.stringify({stamp,author:'A'}));db.exec('COMMIT');
  }catch(e){db.exec('ROLLBACK');throw e}
};
