const scenes={
 river:'<rect width="800" height="400" fill="#eadfbf"/><circle cx="590" cy="83" r="38" fill="#dfaa75"/><path d="M0 220Q180 102 370 192T800 160V400H0" fill="#9cab8e"/><path d="M0 250Q200 142 350 212T800 196V400H0" fill="#778d77"/><path d="M0 248H800V400H0" fill="#acbfb4"/>'+Array.from({length:30},(_,i)=>'<path d="M'+i*89%745+' '+(260+i*39%136)+'h40" stroke="#d5decd" stroke-width="3"/>').join(''),
 books:'<rect width="800" height="400" fill="#e6d9c3"/><rect x="65" y="40" width="670" height="306" fill="#697b6a"/>'+[0,1].map(r=>Array.from({length:20},(_,i)=>{let h=70+i*27%46,x=80+i*32,y=182+r*145;return '<rect x="'+x+'" y="'+(y-h)+'" width="29" height="'+h+'" fill="'+['#c39475','#bea57c','#99aaa3','#acb199','#d7bc93'][(i+r)%5]+'"/><path d="M'+(x+4)+' '+(y-10)+'h21" stroke="#eadbc0" stroke-width="2"/>'}).join('')+'<rect x="65" y="'+(183+r*145)+'" width="670" height="10" fill="#79644e"/>').join(''),
 oranges:'<rect width="800" height="400" fill="#ddc9ae"/><ellipse cx="408" cy="218" rx="276" ry="146" fill="#bca68c"/><ellipse cx="400" cy="201" rx="278" ry="146" fill="#edf0dc"/><ellipse cx="400" cy="201" rx="247" ry="118" fill="#d6deca"/>'+[[307,168],[467,164],[395,241]].map(([x,y])=>'<ellipse cx="'+x+'" cy="'+y+'" rx="68" ry="52" fill="#d98b45"/><ellipse cx="'+(x+8)+'" cy="'+(y-46)+'" rx="22" ry="7" fill="#778762"/>').join('')
};
module.exports=function seedPhotos(db){
 const seeded=db.prepare("SELECT 1 FROM settings WHERE key='photoSamplesV1'").get();
 if(db.prepare("SELECT 1 FROM settings WHERE key='photoFramesV2'").get())return;
 const samples=[
 ['river','A',18,20,'快到桥下的时候，太阳从云里露出来了。','本来想拍那只蹲在石头上的鸟，等我掏出手机，它已经飞到对岸去了。'],
 ['books','B',15,8,'旧书店换了一排书架。站在门口看了半天，才发现我找的那本就在最上面。',''],
 ['oranges','A',9,16,'','今天买的橘子很甜，给你留了两个。']
 ];
 db.exec('BEGIN');
 try{for(const [key,who,h,m,before,after] of samples){const d=new Date();d.setDate(d.getDate()-1);d.setHours(h,m,0,0);
 const svg='<svg xmlns="http://www.w3.org/2000/svg" width="800" height="400">'+scenes[key]+'</svg>';
 const frame={river:'width="800" height="400" viewBox="0 0 800 400"',books:'width="300" height="400" viewBox="250 0 300 400"',oranges:'width="520" height="520" viewBox="140 -60 520 520"'}[key];
 const art=svg.replace('width="800" height="400"',frame).replace('<rect',key==='oranges'?'<rect x="140" y="-60" width="520" height="520" fill="#ddc9ae"/><rect':'<rect');
 const encoded='data:image/svg+xml;base64,'+Buffer.from(art).toString('base64');
 if(seeded){db.prepare('UPDATE entries SET photo=? WHERE photo=? AND author=? AND body=?').run(encoded,'data:image/svg+xml;base64,'+Buffer.from(svg).toString('base64'),who,[before,after].filter(Boolean).join('\n'));continue}
 db.prepare('INSERT INTO entries(author,stamp,body,photo,photo_at) VALUES(?,?,?,?,?)').run(who,d.toISOString(),[before,after].filter(Boolean).join('\n'),encoded,before.length);
 }db.prepare("INSERT OR IGNORE INTO settings VALUES('photoSamplesV1','1'),('photoFramesV2','1')").run();db.exec('COMMIT')}catch(e){db.exec('ROLLBACK');throw e}
};
