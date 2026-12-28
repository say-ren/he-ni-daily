// GitHub Pages 使用此适配层。本地服务继续使用原来的接口。
window.cloudApi = (() => {
  const config = window.journalCloud;
  if (!config) return null;
  const sessionKey = 'journal-auth-' + config.url;
  let session = JSON.parse(sessionStorage.getItem(sessionKey) || 'null');
  let refreshing,slot,voiceReady=false,entryVoiceReady=false,photoNotesReady=false,blockNotesReady=false,segmentsReady=false,unreadReady=false;
  const writes=new Map(),signedCache=new Map();
  function save(value) {
    if(session?.user?.id!==value?.user?.id){slot=null;signedCache.clear()}
    session = value;
    if (value) sessionStorage.setItem(sessionKey, JSON.stringify(value));
    else sessionStorage.removeItem(sessionKey);
  }
  async function request(path, options = {}, token = session?.access_token) {
    let response;
    try{response = await fetch(config.url + path, {
      signal:AbortSignal.timeout(25000),
      ...options,
      headers: { apikey: config.key, ...(token ? { Authorization: 'Bearer ' + token } : {}), ...options.headers }
    })}catch{throw Error('网络连接不稳定，请重试')}
    let result;
    try{result=response.status===204?{}:await response.json()}catch{throw Error('没有收到完整的保存结果，请重试')}
    if (!response.ok) {
      const code=result.error_code||result.code;
      const invalid=['session_not_found','session_expired','refresh_token_not_found','refresh_token_already_used','bad_jwt'].includes(code)||response.status===401;
      if(invalid)save(null);
      const message=invalid?'登录状态已失效，请重新登录':code==='invalid_credentials'?'账户或密码不正确':(result.msg||result.message||result.error_description||'云端请求失败');
      const error=new Error(message);
      error.status=invalid?401:response.status;error.code=result.error||result.code||result.statusCode;
      throw error;
    }
    return result;
  }
  async function authorize() {
    if (!session) throw Object.assign(new Error('请登录'), { status: 401 });
    if (Date.now() < session.expires_at * 1000 - 60000) return;
    refreshing ??= request('/auth/v1/token?grant_type=refresh_token', {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ refresh_token: session.refresh_token })
    }, null).then(save).finally(() => refreshing = null);
    await refreshing;
  }
  async function table(name, query = '') {
    const rows=[];
    for(let offset=0;;offset+=1000){
      const batch=await request('/rest/v1/'+name+'?'+query+'&limit=1000&offset='+offset);
      rows.push(...batch);if(batch.length<1000)return rows;
    }
  }
  async function insert(name, values) {
    return request('/rest/v1/' + name, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Prefer: 'return=representation' },
      body: JSON.stringify(values)
    });
  }
  async function signedUrl(bucket,path) {
    if (!path) return null;
    const key=bucket+'/'+path,cached=signedCache.get(key);
    if(cached&&cached.expiry>Date.now())return cached.url;
    const result = await request('/storage/v1/object/sign/'+bucket+'/' + path, {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ expiresIn: 86400 })
    });
    const url=config.url + '/storage/v1' + result.signedURL;
    // 保守缓存 23 小时，避免临近 24 小时过期时继续返回失效链接。
    signedCache.set(key,{url,expiry:Date.now()+23*3600*1000});
    if(signedCache.size>200)signedCache.delete(signedCache.keys().next().value);
    return url;
  }
  const photoUrl=path=>signedUrl('photos',path);
  const shortText=body=>Array.from(body.replace(/[\r\n]/g,'')).length<=100;
  const previewOf=body=>shortText(body)?body:Array.from(body).slice(0,120).join('');
  const dayBounds=stamp=>{const d=new Date(stamp),start=new Date(d.getFullYear(),d.getMonth(),d.getDate());return [start.toISOString(),new Date(start.getTime()+86400000).toISOString()]};
  const routeOf=path=>new URL(path,'http://localhost').pathname,paramsOf=path=>new URL(path,'http://localhost').searchParams;
  async function noteMedia(note){return note.audio_path?{...note,audio:await signedUrl('voices',note.audio_path)}:note}
  async function safeNoteMedia(note){
    try{return await noteMedia(note)}
    catch{return {...note,audio:null}} // 签名失败不影响已保存的批注，播放时再取链接
  }
  const duplicateUpload=error=>error?.status===409||String(error?.code)==='409'||error?.code==='Duplicate';
  // 片段数组顺序即创作顺序（kind='photo' 只标记位置，kind='voice' 带私有桶路径）。
  // 旧日记由 photo/audio_path 折算成兼容片段：照片按 photo_at，旧单段语音放文末。
  function segmentOrder(row){
    const body=row.body||'',clamp=p=>Math.max(0,Math.min(body.length,Number(p)||0)),list=[];
    if(Array.isArray(row.segments))row.segments.forEach(s=>{
      if(!s||!Number.isFinite(Number(s.position)))return;
      const kind=s.kind||'voice';
      if(kind==='photo')list.push({kind:'photo',position:clamp(s.position),legacy:false});
      else if(kind==='voice'&&typeof s.path==='string')
        list.push({kind:'voice',position:clamp(s.position),path:s.path,audio_seconds:s.seconds,legacy:false});
    });
    if(!list.length&&(row.photo||row.audio_path)){
      if(row.photo)list.push({kind:'photo',position:clamp(row.photo_at??body.length),legacy:true});
      if(row.audio_path)list.push({kind:'voice',position:body.length,path:row.audio_path,
        audio_seconds:row.audio_seconds,legacy:true});
      list.sort((a,b)=>a.position-b.position||(a.kind==='photo'?-1:1)-(b.kind==='photo'?-1:1));
    }
    let voiceIndex=0;
    return list.map((s,order)=>({...s,order,index:s.kind==='voice'?voiceIndex++:-1}));
  }
  const voiceSegments=row=>segmentOrder(row).filter(s=>s.kind==='voice')
    .map(({index,position,audio_seconds})=>({index,position,audio_seconds}));
  // 日期/原文/对话/导出共用同一套有序内容块：数组顺序即创作顺序，不按 position 重排。
  const orderedSegments=row=>segmentOrder(row)
    .map(({kind,position,index,audio_seconds})=>({kind,position,index,audio_seconds}));
  // 日期键按设备本地日历日生成，与前端 day() 使用同一时区口径。
  const dateKey=stamp=>{const d=new Date(stamp);return Number.isNaN(Date.parse(stamp))?null:d.toLocaleDateString('sv-SE')};
  function activityOf(entries,notes,archive){
    const byDate=new Map();
    const bump=(rows,field)=>{for(const row of rows){const key=dateKey(row.stamp);if(!key)continue;const value=byDate.get(key)||{date:key,entries:0,notes:0};value[field]++;byDate.set(key,value)}};
    bump(entries,'entries');
    const entryDates=new Map(archive.map(row=>[row.id,row.stamp]));
    bump(notes.map(row=>({stamp:entryDates.get(row.entry)})).filter(row=>row.stamp),'notes');
    return [...byDate.values()];
  }
  // 日期时间线的有序预览块：文字按片段位置切片后各自做 100 字摘要，换行不拆块。
  function previewBlocks(row){
    const body=row.body||'',parts=orderedSegments(row),blocks=[];let cursor=0;
    const pushText=(value,a,b)=>{if(value&&value.trim())blocks.push({kind:'text',preview:previewOf(value),truncated:!shortText(value),start:a,end:b})};
    for(const s of parts){
      const pos=Math.max(cursor,Math.min(body.length,Number(s.position)||0));
      if(pos>cursor){pushText(body.slice(cursor,pos),cursor,pos);cursor=pos}
      if(s.kind==='photo')blocks.push({kind:'photo'});
      else if(s.kind==='voice')blocks.push({kind:'voice',index:s.index,audio_seconds:s.audio_seconds});
    }
    if(cursor<body.length)pushText(body.slice(cursor),cursor,body.length);
    return blocks;
  }
  function threadsOf(rows){
    const byTarget=new Map();
    for(const row of rows){
      const target=row.target||'text',key=[row.entry,target,row.start,row.end,row.photo_at??'',row.block_key??''].join(':');
      const value=byTarget.get(key)||{entry:row.entry,start:row.start,end:row.end,target,photo_at:row.photo_at??null,block_key:row.block_key??null,count:0};
      value.count++;byTarget.set(key,value);
    }
    return [...byTarget.values()];
  }
  async function safeSigned(path){try{return await signedUrl('voices',path)}catch{return null}}
  async function entrySegments(row){
    const parts=[];
    for(const s of segmentOrder(row))parts.push({kind:s.kind,position:s.position,index:s.index,
      audio:s.kind==='voice'?await safeSigned(s.path):null,
      audio_seconds:s.audio_seconds??null,audio_path:s.path??null,legacy:s.legacy});
    return parts;
  }
  async function uploadPhoto(data,progress){
    if(!data.photo)return {path:null,owned:false};
    progress('正在上传照片…');
    const blob=await(await fetch(data.photo)).blob();
    const path=session.user.id+'/'+(data.clientId||crypto.randomUUID())+'.jpg';
    try{
      await request('/storage/v1/object/photos/'+path,{method:'POST',headers:{'Content-Type':'image/jpeg'},body:blob});
      return {path,owned:true};
    }catch(error){
      // 409 表示同名文件已由另一个进行中的请求上传，本请求无权清理它。
      if(data.clientId&&duplicateUpload(error))return {path,owned:false};
      throw error;
    }
  }
  async function uploadVoice(data,progress){
    if(!data.audio)return {fields:{},owned:[]};
    if(!data.audio.startsWith('data:audio/')||!Number.isInteger(data.audio_seconds)||data.audio_seconds<1||data.audio_seconds>120)throw Error('语音格式或时长无效');
    const blob=await(await fetch(data.audio)).blob(),mime=blob.type.split(';')[0];
    const ext={'audio/webm':'webm','audio/mp4':'mp4','audio/ogg':'ogg','audio/wav':'wav','audio/x-wav':'wav'}[mime];
    if(!ext||blob.size>4000000)throw Error('语音格式不支持或文件过大');
    const file=session.user.id+'/'+(data.clientId||crypto.randomUUID())+'.'+ext;
    progress('正在上传语音…');
    const fields={audio_path:file,audio_seconds:data.audio_seconds};
    try{await request('/storage/v1/object/voices/'+file,{method:'POST',headers:{'Content-Type':mime},body:blob});return {fields,owned:[file]}}
    catch(error){
      if(data.clientId&&duplicateUpload(error))return {fields,owned:[]};
      throw error;
    }
  }
  // 一次发布里的多段语音：每段独立路径，409 表示同名对象已由重试请求上传，本请求不清理。
  async function uploadSegments(data,progress){
    if(data.segments===undefined)return {fields:{},owned:[]};
    if(!segmentsReady)throw Error('云端尚未启用多段语音');
    if(!Array.isArray(data.segments)||data.segments.length>20)throw Error('语音片段格式无效');
    const owned=[],parts=[];
    for(let i=0;i<data.segments.length;i++){
      const s=data.segments[i],body=data.body||'';
      if(!s||!Number.isSafeInteger(s.position)||s.position<0||s.position>body.length)throw Error('内容片段位置无效');
      const kind=s.kind||'voice';
      if(kind==='photo'){parts.push({kind:'photo',position:s.position});continue}
      if(kind!=='voice')throw Error('内容片段类型无效');
      if(!s.audio?.startsWith('data:audio/')||!Number.isInteger(s.audio_seconds)||s.audio_seconds<1||s.audio_seconds>120)throw Error('语音格式或时长无效');
      const blob=await(await fetch(s.audio)).blob(),mime=blob.type.split(';')[0];
      const ext={'audio/webm':'webm','audio/mp4':'mp4','audio/ogg':'ogg','audio/wav':'wav','audio/x-wav':'wav'}[mime];
      if(!ext||blob.size>4000000)throw Error('语音格式不支持或文件过大');
      const file=session.user.id+'/'+(data.clientId||crypto.randomUUID())+'-'+i+'.'+ext;
      progress('正在上传第 '+(i+1)+' / '+data.segments.length+' 段语音…');
      try{
        await request('/storage/v1/object/voices/'+file,{method:'POST',headers:{'Content-Type':mime},body:blob});
        owned.push({bucket:'voices',path:file});
      }catch(error){if(!(data.clientId&&duplicateUpload(error)))throw error}
      parts.push({kind:'voice',position:s.position,path:file,seconds:s.audio_seconds});
    }
    return {fields:{segments:parts},owned};
  }
  async function removeUploaded(bucket,path){
    if(!path)return;
    try{await request('/storage/v1/object/'+bucket+'/'+path,{method:'DELETE'})}catch{ /* 清理失败不掩盖原始错误。 */ }
  }
  // 409 冲突说明已有同名写入，不能当作失败去删文件；其余 4xx 才考虑清理本请求自传的孤儿。
  const serverRejected=error=>Number.isInteger(error?.status)&&error.status>=400&&error.status<500&&error.status!==409;
  async function isReferenced(bucket,path){
    // 删除前再确认没有日记/批注引用该路径；查询失败时保守视为已引用。
    try{
      const col=bucket==='photos'?'photo':'audio_path';
      const filter=col+'=eq.'+encodeURIComponent(path)+'&select=id';
      const [entries,notes,segmentRows]=await Promise.all([
        table('entries',filter),
        bucket==='voices'?table('notes','audio_path=eq.'+encodeURIComponent(path)+'&select=id'):[],
        bucket==='voices'&&segmentsReady?table('entries','select=segments'):[]
      ]);
      return entries.length>0||notes.length>0
        ||segmentRows.some(r=>Array.isArray(r.segments)&&r.segments.some(s=>s?.path===path));
    }catch{return true}
  }
  async function cleanupUploads(items){
    await Promise.all(items.map(async ({bucket,path})=>{
      if(!path||await isReferenced(bucket,path))return;
      await removeUploaded(bucket,path);
    }));
  }
  async function performApi(path, data,progress=()=>{}) {
    if (path === '/login') {
      const email = config.accounts[data.id];
      if (!email) throw new Error('账户不存在');
      save(await request('/auth/v1/token?grant_type=password', {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ email, password: data.password })
      }, null));
      return {};
    }
    if(path==='/logout'){
      try{if(session)await request('/auth/v1/logout?scope=local',{method:'POST'})}catch{}
      save(null);return {};
    }
    await authorize();
    if (path === '/entries' && !data) {
      const membership=await table('members','select=slot');
      if (!membership.length) throw new Error('此账户尚未授权');
      const who=membership[0].slot,other=who==='A'?'B':'A';slot=who;
      // 字段探测必须早于任何带可选列的查询：迁移未执行时降级为单段语音，不让线上报错。
      if(!voiceReady){
        try{await request('/rest/v1/notes?select=audio_path,audio_seconds&limit=0');voiceReady=true}
        catch(error){if(!['42703','PGRST204'].includes(error.code))throw error}
      }
      if(!entryVoiceReady){
        try{await request('/rest/v1/entries?select=audio_path,audio_seconds&limit=0');entryVoiceReady=true}
        catch(error){if(!['42703','PGRST204'].includes(error.code))throw error}
      }
      if(!photoNotesReady){
        try{await request('/rest/v1/notes?select=target,photo_at&limit=0');photoNotesReady=true}
        catch(error){if(!['42703','PGRST204'].includes(error.code))throw error}
      }
      if(!blockNotesReady){
        try{await request('/rest/v1/notes?select=block_key&limit=0');blockNotesReady=true}
        catch(error){if(!['42703','PGRST204'].includes(error.code))throw error}
      }
      if(!segmentsReady){
        try{await request('/rest/v1/entries?select=segments&limit=0');segmentsReady=true}
        catch(error){if(!['42703','PGRST204'].includes(error.code))throw error}
      }
      if(!unreadReady){
        try{
          await request('/rest/v1/notes?select=seen_at&limit=0');
          await request('/rest/v1/entries?select=seen_at&limit=0');
          unreadReady=true;
        }
        catch(error){if(!['42703','PGRST204'].includes(error.code))throw error}
      }
      // 首页只取紧凑归档与对方按日写作/回复数；日期、全文、对话按需加载。
      // 常驻按日对方数：只统计另一个账户，不维护任何查看时间戳或逐条已读状态。
      const [archive,otherEntries,otherNotes,unreadNotes,unreadEntries]=await Promise.all([
        table('entries','select=id,stamp&order=stamp.desc,id.desc'),
        table('entries','select=id,stamp&author=eq.'+other),
        table('notes','select=id,entry,stamp&author=eq.'+other),
        unreadReady?table('notes','select=entry&author=eq.'+other+'&seen_at=is.null'):Promise.resolve([]),
        unreadReady?table('entries','select=stamp&author=eq.'+other+'&seen_at=is.null'):Promise.resolve([])
      ]);
      const entryDates=new Map(archive.map(row=>[row.id,dateKey(row.stamp)])),unreadByDate=new Map();
      for(const note of unreadNotes){const date=entryDates.get(note.entry);if(date)unreadByDate.set(date,(unreadByDate.get(date)||0)+1)}
      for(const entry of unreadEntries){const date=dateKey(entry.stamp);if(date)unreadByDate.set(date,(unreadByDate.get(date)||0)+1)}
      return {
        who, voiceReady, entryVoiceReady, photoNotesReady, blockNotesReady, segmentsReady, unreadReady,
        unread:[...unreadByDate].map(([date,count])=>({date,count})),activity:activityOf(otherEntries,otherNotes,archive),
        activityItems:[...otherEntries.map(v=>({kind:'entry',id:v.id,entry:v.id,stamp:v.stamp})),
          ...otherNotes.map(v=>({kind:'note',id:v.id,entry:v.entry,stamp:v.stamp}))]
          .sort((a,b)=>Date.parse(b.stamp)-Date.parse(a.stamp)||b.id-a.id),
        first: JSON.stringify({ stamp: '2026-11-21T00:00:00+08:00', author: 'A' }),
        archive
      };
    }
    if(/^\/date\/\d+$/.test(routeOf(path))){
      const id=Number(routeOf(path).split('/')[2]),q=paramsOf(path);
      const [from,to]=(q.get('from')&&q.get('to'))?[q.get('from'),q.get('to')]:dayBounds((await table('entries','id=eq.'+id+'&select=stamp'))[0]?.stamp);
      const rows=await table('entries','select=id,author,stamp,body,photo,photo_at,audio_seconds,audio_path'+(segmentsReady?',segments':'')+(unreadReady?',seen_at':'')+'&stamp=gte.'+encodeURIComponent(from)+'&stamp=lt.'+encodeURIComponent(to)+'&order=stamp.asc,id.asc');
      const notes=rows.length?await table('notes','select=entry,start,end,target,photo_at'+(blockNotesReady?',block_key':'')+(unreadReady?',author,seen_at':'')+'&entry=in.('+rows.map(r=>r.id).join(',')+')'):[];
      const threads=threadsOf(notes);
      const counts=new Map();for(const n of notes)counts.set(n.entry,(counts.get(n.entry)||0)+1);
      return {from,to,entries:await Promise.all(rows.map(async({body,audio_path,segments,...item})=>({...item,
        audio_seconds:item.audio_seconds??segmentOrder({body,audio_path,segments}).filter(s=>s.kind==='voice')[0]?.audio_seconds??null,
        voice_segments:voiceSegments({body,audio_path,segments}),
        segments:orderedSegments({body,audio_path,segments,photo:item.photo,photo_at:item.photo_at}),
        blocks:previewBlocks({body,audio_path,segments,photo:item.photo,photo_at:item.photo_at}),
        threads:threads.filter(t=>t.entry===item.id),
        photo:item.photo?await photoUrl(item.photo):null,reply_count:(counts.get(item.id)||0),
        unread_count:unreadReady?notes.filter(n=>n.entry===item.id&&n.author!==slot&&!n.seen_at).length:0,
        entry_unread:unreadReady&&item.author!==slot&&!item.seen_at,
        preview:previewOf(body),preview_truncated:!shortText(body)})))};
    }
    if(/^\/entry-voice\/\d+(?:\/\d+)?$/.test(routeOf(path))){
      const [,,id,index]=routeOf(path).split('/');
      const [row]=await table('entries','id=eq.'+Number(id)+'&select=body,audio_path,audio_seconds'+(segmentsReady?',segments':''));
      const part=row?segmentOrder(row).filter(s=>s.kind==='voice')[Number(index||0)]:null;
      if(!part)throw Error('语音不存在');
      return {audio:await signedUrl('voices',part.path),audio_seconds:part.audio_seconds};
    }
    if(/^\/note-voice\/\d+$/.test(path)){
      const [row]=await table('notes','id=eq.'+Number(path.split('/')[2])+'&select=audio_path,audio_seconds');
      if(!row?.audio_path)throw Error('语音不存在');
      return {audio:await signedUrl('voices',row.audio_path),audio_seconds:row.audio_seconds};
    }
    if (/^\/entries\/\d+$/.test(routeOf(path))) {
      const id = Number(routeOf(path).split('/')[2]);
      const [rows, notes, additions, all] = await Promise.all([
        table('entries', 'id=eq.' + id),
        table('notes', 'entry=eq.' + id + '&order=id.asc'),
        table('additions', 'entry=eq.' + id + '&order=id.asc'),
        table('entries','select=id,stamp&order=stamp.desc,id.desc')
      ]);
      if (!rows.length) throw new Error('内容不存在');
      const entry = rows[0]; entry.photo = await photoUrl(entry.photo);
      entry.segments=await entrySegments(entry);
      entry.audio=entry.audio_path?await safeSigned(entry.audio_path):null;
      const q=paramsOf(path);
      const [from,to]=(q.get('from')&&q.get('to'))?[q.get('from'),q.get('to')]:dayBounds(entry.stamp);
      const pos=all.findIndex(v=>v.id===id);
      return { entry, notes:await Promise.all(notes.map(safeNoteMedia)), additions,
        paging:{day:all.filter(v=>Date.parse(v.stamp)>=Date.parse(from)&&Date.parse(v.stamp)<Date.parse(to)),newer:all[pos-1]||null,older:all[pos+1]||null} };
    }
    if(path==='/entries/seen'&&data){
      if(!unreadReady)return {seen:0};
      if(!Number.isSafeInteger(data.id)||data.id<1)throw Error('日记标识无效');
      await request('/rest/v1/entries?id=eq.'+data.id+'&author=neq.'+slot+'&seen_at=is.null',{
        method:'PATCH',headers:{'Content-Type':'application/json'},body:JSON.stringify({seen_at:new Date().toISOString()})
      });
      return {seen:1};
    }
    if(path==='/notes/seen'&&data){
      if(!unreadReady)return {seen:0};
      const ids=data.ids;
      if(!Array.isArray(ids)||ids.length>100||ids.some(id=>!Number.isSafeInteger(id)||id<1))throw Error('留言标识无效');
      if(!ids.length)return {seen:0};
      await request('/rest/v1/notes?id=in.('+ids.join(',')+')&author=neq.'+slot+'&seen_at=is.null',{
        method:'PATCH',headers:{'Content-Type':'application/json'},body:JSON.stringify({seen_at:new Date().toISOString()})
      });
      return {seen:ids.length};
    }
    if(['/entries','/notes','/additions'].includes(path)&&data){
      if(!data.body?.trim()&&!(['/notes','/entries'].includes(path)&&data.audio)&&!(path==='/entries'&&data.segments?.length))throw Error('先写点内容再发送');
      const tableName=path.slice(1);
      if(data.clientId){
        if(!/^[a-zA-Z0-9-]{16,64}$/.test(data.clientId)||!Number.isFinite(Date.parse(data.stamp)))throw Error('保存标识无效，请刷新后重试');
        if(!slot)slot=(await table('members','select=slot'))[0]?.slot;
        const filter='stamp=eq.'+encodeURIComponent(data.stamp)+(tableName==='additions'?'&entry=eq.'+data.entry:'&author=eq.'+slot);
        const matches=await table(tableName,filter);
        const found=matches.find(r=>r.body===data.body&&(tableName==='entries'||r.entry===data.entry)
          &&(tableName!=='notes'||(r.start===data.start&&r.end===data.end&&(r.target||'text')===(data.target||'text')
            &&(data.target!=='photo'||r.photo_at===data.photo_at)
            &&(data.target!=='block'||r.block_key===data.block_key))));
        if(found)return tableName==='entries'?{id:found.id}:tableName==='notes'?{note:await safeNoteMedia(found)}:{};
      }
      if(tableName==='entries'){
        const owned=[];
        let photo=null,voice={fields:{},owned:[]},segments={fields:{},owned:[]};
        try{
          const image=await uploadPhoto(data,progress);
          photo=image.path;
          if(image.owned)owned.push({bucket:'photos',path:photo});
          voice=await uploadVoice(data,progress);
          for(const path of voice.owned)owned.push({bucket:'voices',path});
          segments=await uploadSegments(data,progress);
          for(const item of segments.owned)owned.push(item);
          progress('正在保存日记…');
          const [row]=await insert('entries',{body:data.body,photo,photo_at:data.photoAt,...voice.fields,...segments.fields,...(data.stamp?{stamp:data.stamp}:{})});
          return {id:row.id};
        }catch(error){
          if(serverRejected(error))await cleanupUploads(owned);
          throw error;
        }
      }
      progress('正在保存…');
      const {clientId,audio,audio_seconds,...values}=data;
      let owned=[],row;
      try{
        if(tableName==='notes'&&audio){
          const voice=await uploadVoice(data,progress);
          Object.assign(values,voice.fields);
          owned=voice.owned.map(path=>({bucket:'voices',path}));
          progress('正在保存回应…');
        }
        row=(await insert(tableName,values))[0];
      }catch(error){
        if(serverRejected(error))await cleanupUploads(owned);
        throw error;
      }
      // 批注已写入后才取播放链接；签名失败保留批注，交给播放器按需重试。
      return tableName==='notes'?{note:await safeNoteMedia(row)}:{};
    }
    if (path === '/export') {
      const [entries,notes,additions] = await Promise.all([table('entries'),table('notes'),table('additions')]);
      const asDataUrl=async blob=>new Promise((resolve,reject)=>{const reader=new FileReader();reader.onload=()=>resolve(reader.result);reader.onerror=reject;reader.readAsDataURL(blob)});
      for (const entry of entries) {
        if (entry.photo) {
          const response = await fetch(await photoUrl(entry.photo));
          if (!response.ok) throw new Error('照片导出失败');
          entry.photo = await asDataUrl(await response.blob());
        }
        // 片段按 position 顺序导出，旧单段语音作为文末兼容片段一起带出。
        const parts=[];
        for(const part of segmentOrder(entry)){
          if(part.kind==='photo'){parts.push({kind:'photo',position:part.position});continue}
          const response=await fetch(await signedUrl('voices',part.path));
          if(!response.ok)throw Error('语音备份失败，请重试');
          parts.push({kind:'voice',position:part.position,audio:await asDataUrl(await response.blob()),
            audio_seconds:part.audio_seconds,audio_path:part.path,legacy:part.legacy,index:part.index});
        }
        entry.segments=parts;delete entry.audio;
      }
      for(const note of notes){
        if(!note.audio_path)continue;
        const response=await fetch(await signedUrl('voices',note.audio_path));
        if(!response.ok)throw Error('语音备份失败，请重试');
        note.audio=await asDataUrl(await response.blob());
      }
      return { version: 1, exported: new Date().toISOString(), entries, notes, additions };
    }
    throw new Error('接口不存在');
  }
  async function api(path,data,progress){
    if(!data?.clientId)return performApi(path,data,progress);
    const id=data.clientId;
    if(writes.has(id))return writes.get(id);
    const task=(globalThis.navigator?.locks
      ? navigator.locks.request('diary-save-'+id,()=>performApi(path,data,progress))
      : performApi(path,data,progress)).finally(()=>writes.delete(id));
    writes.set(id,task);return task;
  }
  return api;
})();
