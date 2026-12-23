// 模拟云端签名链接失败，验证批注写入成功时不再向界面报错、也不删除已保存语音。
const fs=require('node:fs'),path=require('node:path'),vm=require('node:vm'),assert=require('node:assert/strict');
const root=path.resolve(__dirname,'..');
const url='https://example.supabase.co',uid='11111111-1111-1111-1111-111111111111';
const store=new Map([['journal-auth-'+url,JSON.stringify({
  user:{id:uid},access_token:'tok',refresh_token:'ref',expires_at:Math.floor(Date.now()/1000)+3600
})]]);
let deletes=0,signCalls=0;
const jsonResponse=(status,body)=>new Response(JSON.stringify(body),{status,headers:{'Content-Type':'application/json'}});
const fakeFetch=async(input,options={})=>{
  const target=typeof input==='string'?input:input.url;
  if(target.startsWith('data:audio/'))return new Response(Buffer.from('audio-bytes'),{status:200,headers:{'Content-Type':'audio/webm'}});
  if(target.includes('/rest/v1/members?'))return jsonResponse(200,[{slot:'A'}]);
  if(target.includes('/rest/v1/notes?')&&target.includes('id=eq.42'))return jsonResponse(200,[{audio_path:uid+'/ns.webm',audio_seconds:3}]);
  if(target.includes('/rest/v1/notes?')&&target.includes('entry=eq.'))return jsonResponse(200,[{
    id:42,entry:1,start:0,end:10,author:'A',stamp:'2026-12-23T08:00:00.000Z',
    body:'hi',audio_path:uid+'/ns.webm',audio_seconds:3
  }]);
  if(target.includes('/rest/v1/notes?'))return jsonResponse(200,[]);
  if(target.includes('/rest/v1/entries?'))return jsonResponse(200,[{
    id:1,body:'0123456789abcdef',author:'A',stamp:'2026-12-23T08:00:00.000Z',photo:null,audio_path:null
  }]);
  if(target.includes('/rest/v1/additions?'))return jsonResponse(200,[]);
  if(target.endsWith('/rest/v1/notes'))return jsonResponse(201,[{
    id:42,entry:1,start:0,end:10,author:'A',stamp:'2026-12-23T08:00:00.000Z',
    body:'hi',audio_path:uid+'/ns.webm',audio_seconds:3
  }]);
  if(target.includes('/storage/v1/object/voices/')&&options.method==='POST')return new Response(null,{status:204});
  if(target.includes('/storage/v1/object/sign/voices/')){
    signCalls++;
    if(signCalls<=2)return jsonResponse(500,{message:'签名服务暂时不可用'});
    return jsonResponse(200,{signedURL:'/object/sign/voices/'+uid+'/ns.webm?token=ok'});
  }
  if(target.includes('/storage/v1/object/voices/')&&options.method==='DELETE'){deletes++;return new Response(null,{status:204})}
  return jsonResponse(404,{message:'unexpected '+target});
};
const sandbox={
  window:{journalCloud:{url,key:'pub',accounts:{'练习':'a@example.com'}}},
  sessionStorage:{getItem:k=>store.get(k)??null,setItem:(k,v)=>store.set(k,v),removeItem:k=>store.delete(k)},
  fetch:fakeFetch,crypto,AbortSignal,URL,console
};
vm.createContext(sandbox);
vm.runInContext(fs.readFileSync(path.join(root,'site','cloud.js'),'utf8'),sandbox);
(async()=>{
  const result=await sandbox.window.cloudApi('/notes',{
    entry:1,start:0,end:10,body:'hi',audio:'data:audio/webm;base64,AAAA',audio_seconds:3,
    clientId:'11111111-1111-4111-8111-111111111111',stamp:'2026-12-23T08:00:00.000Z'
  });
  assert.equal(result.note.id,42,'批注应已写入');
  assert.equal(result.note.audio,null,'签名失败时 audio 应降级为 null');
  assert.equal(result.note.audio_path,uid+'/ns.webm','应保留 audio_path 供播放时懒加载');
  assert.equal(deletes,0,'不得删除已保存批注引用的语音');
  const reader=await sandbox.window.cloudApi('/entries/1');
  assert.equal(reader.notes[0].audio,null,'重读全文时签名失败也应降级为 null，不报错');
  assert.equal(reader.notes[0].audio_path,uid+'/ns.webm','重读全文仍保留 audio_path');
  const playback=await sandbox.window.cloudApi('/note-voice/42');
  assert.match(playback.audio,/token=ok/,'签名恢复后按需取链接应可播放');
  assert.equal(deletes,0,'整个过程中均不得删除已保存语音');
  console.log('OK: 签名失败不报错、批注保留、重读全文不报错、恢复后播放可重试、未触发删除');
})().catch(e=>{console.error(e);process.exitCode=1});
