// GitHub Pages 使用此适配层。本地服务继续使用原来的接口。
window.cloudApi = (() => {
  const config = window.journalCloud;
  if (!config) return null;
  const sessionKey = 'journal-auth-' + config.url;
  let session = JSON.parse(sessionStorage.getItem(sessionKey) || 'null');
  let refreshing,slot,voiceReady=false,entryVoiceReady=false,photoNotesReady=false,draftReady=false;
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
  const draftBucket='draft-media';
  const draftExt={'audio/webm':'webm','audio/mp4':'mp4','audio/ogg':'ogg','audio/wav':'wav','audio/x-wav':'wav'};
  async function safeSigned(bucket,path){try{return await signedUrl(bucket,path)}catch{return null}}
  async function draftView(row){return {...row,audio:await safeSigned(draftBucket,row.audio_path),photo:await safeSigned(draftBucket,row.photo_path)}}
  async function loadDraft(id,kind){
    if(!Number.isSafeInteger(id))throw Error('草稿标识无效');
    const [row]=await table('drafts','id=eq.'+id+'&select=*');
    if(row&&row.kind!==kind)throw Error('草稿类型不符');
    // 草稿已删除时返回 null，让同一 clientId 的重试命中幂等分支而不是报错或重复写入。
    return row||null;
  }
  // 发布成功后才清理草稿；失败或断网时不做任何删除。
  async function dropDraft(draft){
    try{await request('/rest/v1/drafts?id=eq.'+draft.id,{method:'DELETE'})}catch{ /* 发布已成功，不掩盖成功结果 */ }
    for(const path of [draft.audio_path,draft.photo_path])if(path)await removeUploaded(draftBucket,path);
  }
  async function uploadDraftBlob(path,value,mime){
    const blob=await(await fetch(value)).blob(),type=mime||blob.type.split(';')[0];
    try{await request('/storage/v1/object/'+draftBucket+'/'+path,{method:'POST',headers:{'Content-Type':type},body:blob});return true}
    catch(error){if(duplicateUpload(error))return false;throw error}
  }
  // 草稿媒体先传到独立的私有桶，再写 drafts 行；未发布内容不进 entries/notes。
  async function draftValues(data,progress){
    if(data.kind!=='entry'&&data.kind!=='note')throw Error('草稿类型无效');
    if(typeof data.clientId!=='string'||!/^[a-zA-Z0-9-]{16,64}$/.test(data.clientId)||!Number.isFinite(Date.parse(data.stamp)))throw Error('保存标识无效，请刷新后重试');
    const body=typeof data.body==='string'?data.body:'',clientId=data.clientId,owned=[];
    const fields={kind:data.kind,body,client_id:clientId,stamp:data.stamp,audio_path:null,audio_seconds:null,photo_path:null};
    if(data.audio){
      if(!data.audio.startsWith('data:audio/')||!Number.isInteger(data.audio_seconds)||data.audio_seconds<1||data.audio_seconds>120)throw Error('语音格式或时长无效');
      const blob=await(await fetch(data.audio)).blob(),mime=blob.type.split(';')[0],ext=draftExt[mime];
      if(!ext||blob.size>4000000)throw Error('语音格式不支持或文件过大');
      const path=session.user.id+'/'+clientId+'-voice.'+ext;
      progress('正在上传语音到草稿…');
      if(await uploadDraftBlob(path,data.audio,mime))owned.push({bucket:draftBucket,path});
      fields.audio_path=path;fields.audio_seconds=data.audio_seconds;
    }
    if(data.photo){
      const path=session.user.id+'/'+clientId+'-photo.jpg';
      progress('正在上传照片到草稿…');
      if(await uploadDraftBlob(path,data.photo,'image/jpeg'))owned.push({bucket:draftBucket,path});
      fields.photo_path=path;
    }
    if(data.kind==='entry'){
      Object.assign(fields,{entry:null,start:null,end:null,target:'text',photo_at:null,
        photo_position:Number.isSafeInteger(data.photoAt)?Math.max(0,Math.min(body.length,data.photoAt)):body.length});
    }else{
      if(![data.entry,data.start,data.end].every(Number.isSafeInteger))throw Error('回应位置无效');
      if(data.target!==undefined&&data.target!=='text'&&data.target!=='photo')throw Error('回应目标无效');
      const target=data.target==='photo'?'photo':'text';
      Object.assign(fields,{entry:data.entry,start:data.start,end:data.end,target,photo_position:null,
        photo_at:target==='photo'?(Number.isSafeInteger(data.photo_at)?data.photo_at:0):null});
      if(target==='photo'&&!Number.isSafeInteger(data.photo_at))throw Error('照片回应目标无效');
      // 目标是否真实存在由 notes 的约束与发布时的校验负责，草稿只保留显式目标信息。
      const [row]=await table('entries','id=eq.'+data.entry+'&select=photo,photo_at');
      if(!row||(target==='photo'&&(!row.photo||fields.photo_at!==(row.photo_at??0)||data.start!==0||data.end!==0)))throw Error('回应目标无效');
    }
    return {fields,owned};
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
      const [entries,notes]=await Promise.all([
        table('entries',filter),
        bucket==='voices'?table('notes','audio_path=eq.'+encodeURIComponent(path)+'&select=id'):[]
      ]);
      return entries.length>0||notes.length>0;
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
      const [archive,latestRows,replies]=await Promise.all([
        table('entries','select=id,stamp&order=stamp.desc,id.desc'),
        table('entries','select=id,author,stamp,body,audio_seconds&author=eq.'+other+'&order=stamp.desc,id.desc&limit=1'),
        table('notes','select=*,entries(body,stamp,photo_at)&author=eq.'+other+'&order=id.desc&limit=60')
      ]);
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
      if(!draftReady){
        try{await request('/rest/v1/drafts?select=id&limit=0');draftReady=true}
        catch(error){if(!['42703','PGRST204','PGRST205','42P01'].includes(error.code))throw error}
      }
      const seen=new Set();
      const recent=replies.filter(n=>{
        const key=[n.entry,n.target||'text',n.start,n.end].join(':');
        if(seen.has(key))return false;
        seen.add(key);return true;
      }).slice(0,3).map(n=>({...n,quote:n.target==='photo'?'照片':n.entries.body.slice(n.start,n.end)||'这条语音',written:n.entries.stamp}));
      const latestRow=latestRows[0];
      const latest=latestRow?{id:latestRow.id,author:latestRow.author,stamp:latestRow.stamp,audio_seconds:latestRow.audio_seconds,
        preview:previewOf(latestRow.body),preview_truncated:!shortText(latestRow.body)}:null;
      return {
        who, recent, latest, voiceReady, entryVoiceReady, photoNotesReady, draftReady, first: JSON.stringify({ stamp: '2026-11-21T00:00:00+08:00', author: 'A' }),
        archive
      };
    }
    if(/^\/date\/\d+$/.test(routeOf(path))){
      const id=Number(routeOf(path).split('/')[2]),q=paramsOf(path);
      const [from,to]=(q.get('from')&&q.get('to'))?[q.get('from'),q.get('to')]:dayBounds((await table('entries','id=eq.'+id+'&select=stamp'))[0]?.stamp);
      const rows=await table('entries','select=id,author,stamp,body,photo,photo_at,audio_seconds&stamp=gte.'+encodeURIComponent(from)+'&stamp=lt.'+encodeURIComponent(to)+'&order=stamp.asc,id.asc');
      const notes=rows.length?await table('notes','select=entry&entry=in.('+rows.map(r=>r.id).join(',')+')'):[];
      const counts=new Map();for(const n of notes)counts.set(n.entry,(counts.get(n.entry)||0)+1);
      return {from,to,entries:await Promise.all(rows.map(async({body,...item})=>({...item,
        photo:item.photo?await photoUrl(item.photo):null,reply_count:counts.get(item.id)||0,
        preview:previewOf(body),preview_truncated:!shortText(body)})))};
    }
    if(path==='/drafts'&&!data){
      const rows=await table('drafts','select=*&order=created_at.desc,id.desc');
      return {drafts:await Promise.all(rows.map(draftView))};
    }
    if(/^\/draft-voice\/\d+$/.test(path)){
      const [row]=await table('drafts','id=eq.'+Number(path.split('/')[2])+'&select=audio_path,audio_seconds');
      if(!row?.audio_path)throw Error('语音不存在');
      return {audio:await signedUrl(draftBucket,row.audio_path),audio_seconds:row.audio_seconds};
    }
    if(path==='/drafts'&&data){
      if(!slot)slot=(await table('members','select=slot'))[0]?.slot;
      const id=data.draftId;
      if(id!==undefined&&!Number.isSafeInteger(id))throw Error('草稿标识无效');
      if(id!==undefined){const [own]=await table('drafts','id=eq.'+id+'&select=id');if(!own)throw Error('草稿不存在')}
      const {fields,owned}=await draftValues(data,progress);
      try{
        const rows=id!==undefined
          ? await request('/rest/v1/drafts?id=eq.'+id,{method:'PATCH',headers:{'Content-Type':'application/json',Prefer:'return=representation'},body:JSON.stringify(fields)})
          : await insert('drafts',fields);
        return {draft:await draftView(Array.isArray(rows)?rows[0]:rows)};
      }catch(error){
        if(id===undefined&&duplicateUpload(error)){
          const [row]=await table('drafts','client_id=eq.'+data.clientId+'&select=*');
          if(row)return {draft:await draftView(row)};
        }
        if(serverRejected(error))await cleanupUploads(owned);
        throw error;
      }
    }
    if(path==='/drafts/delete'&&data){
      if(!Number.isSafeInteger(data.id))throw Error('草稿标识无效');
      const [row]=await table('drafts','id=eq.'+data.id+'&select=*');
      if(!row)throw Error('草稿不存在');
      await request('/rest/v1/drafts?id=eq.'+data.id,{method:'DELETE'});
      for(const path of [row.audio_path,row.photo_path])if(path)await removeUploaded(draftBucket,path);
      return {};
    }
    if(/^\/entry-voice\/\d+$/.test(path)){
      const [row]=await table('entries','id=eq.'+Number(path.split('/')[2])+'&select=audio_path,audio_seconds');
      if(!row?.audio_path)throw Error('语音不存在');
      return {audio:await signedUrl('voices',row.audio_path),audio_seconds:row.audio_seconds};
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
      const entry = rows[0]; entry.photo = await photoUrl(entry.photo);entry.audio=entry.audio_path?await signedUrl('voices',entry.audio_path):null;
      const q=paramsOf(path);
      const [from,to]=(q.get('from')&&q.get('to'))?[q.get('from'),q.get('to')]:dayBounds(entry.stamp);
      const pos=all.findIndex(v=>v.id===id);
      return { entry, notes:await Promise.all(notes.map(safeNoteMedia)), additions,
        paging:{day:all.filter(v=>Date.parse(v.stamp)>=Date.parse(from)&&Date.parse(v.stamp)<Date.parse(to)),newer:all[pos-1]||null,older:all[pos+1]||null} };
    }
    if(['/entries','/notes','/additions'].includes(path)&&data){
      const tableName=path.slice(1);
      // 发布草稿前先确认属于本人且类型匹配；失败/断网时草稿与草稿媒体都不动。
      const draft=data.draftId===undefined?null:await loadDraft(data.draftId,tableName==='entries'?'entry':'note');
      if(!data.body?.trim()&&!(['/notes','/entries'].includes(path)&&(data.audio||draft?.audio_path)))throw Error('先写点内容再发送');
      let entry=data.entry,start=data.start,end=data.end,target=data.target,photoAt=data.photo_at,position=data.photoAt;
      if(draft&&tableName==='notes'){
        entry=draft.entry;start=draft.start;end=draft.end;target=draft.target;
        photoAt=draft.target==='photo'?draft.photo_at:null;
      }
      if(draft&&tableName==='entries'&&!Number.isSafeInteger(position))position=draft.photo_position??undefined;
      if(data.clientId){
        if(!/^[a-zA-Z0-9-]{16,64}$/.test(data.clientId)||!Number.isFinite(Date.parse(data.stamp)))throw Error('保存标识无效，请刷新后重试');
        if(!slot)slot=(await table('members','select=slot'))[0]?.slot;
        const filter='stamp=eq.'+encodeURIComponent(data.stamp)+(tableName==='additions'?'&entry=eq.'+data.entry:'&author=eq.'+slot);
        const matches=await table(tableName,filter);
        const found=matches.find(r=>r.body===data.body&&(tableName==='entries'||r.entry===entry)
          &&(tableName!=='notes'||(r.start===start&&r.end===end&&(r.target||'text')===(target||'text')
            &&(target!=='photo'||r.photo_at===photoAt))));
        if(found){
          if(draft)await dropDraft(draft); // 上一次已发布成功但响应丢失时，重试只补删草稿
          return tableName==='entries'?{id:found.id}:tableName==='notes'?{note:await safeNoteMedia(found)}:{};
        }
      }
      if(tableName==='entries'){
        const owned=[];
        let photo=null,voice={fields:{},owned:[]};
        try{
          const image=await uploadPhoto(data,progress);
          photo=image.path;
          if(image.owned)owned.push({bucket:'photos',path:photo});
          voice=await uploadVoice(data,progress);
          for(const path of voice.owned)owned.push({bucket:'voices',path});
          progress('正在保存日记…');
          const [row]=await insert('entries',{body:data.body,photo,photo_at:position,...voice.fields,...(data.stamp?{stamp:data.stamp}:{})});
          if(draft)await dropDraft(draft);
          return {id:row.id};
        }catch(error){
          if(serverRejected(error))await cleanupUploads(owned);
          throw error;
        }
      }
      progress('正在保存…');
      const {clientId,audio,audio_seconds,draftId,...values}=data;
      if(tableName==='notes'&&draft){Object.assign(values,{entry,start,end,target});if(target==='photo')values.photo_at=photoAt}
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
      if(draft)await dropDraft(draft);
      // 批注已写入后才取播放链接；签名失败保留批注，交给播放器按需重试。
      return tableName==='notes'?{note:await safeNoteMedia(row)}:{};
    }
    if (path === '/export') {
      const [entries,notes,additions,drafts] = await Promise.all([table('entries'),table('notes'),table('additions'),table('drafts')]);
      for (const entry of entries) {
        if (entry.photo) {
          const response = await fetch(await photoUrl(entry.photo));
          if (!response.ok) throw new Error('照片导出失败');
          const blob = await response.blob();
          entry.photo = await new Promise((resolve,reject) => {
            const reader = new FileReader();reader.onload = () => resolve(reader.result);reader.onerror = reject;
            reader.readAsDataURL(blob);
          });
        }
      }
      for(const note of [...entries,...notes]){
        if(!note.audio_path)continue;
        const response=await fetch(await signedUrl('voices',note.audio_path));
        if(!response.ok)throw Error('语音备份失败，请重试');
        const blob=await response.blob();
        note.audio=await new Promise((resolve,reject)=>{const reader=new FileReader();reader.onload=()=>resolve(reader.result);reader.onerror=reject;reader.readAsDataURL(blob)});
      }
      // 完整备份也要覆盖未发布的本人草稿；PDF 只绘制已发表内容，不受影响。
      for(const draft of drafts){
        for(const [key,pathKey] of [['photo','photo_path'],['audio','audio_path']]){
          if(!draft[pathKey])continue;
          const response=await fetch(await signedUrl(draftBucket,draft[pathKey]));
          if(!response.ok)throw Error('草稿备份失败，请重试');
          const blob=await response.blob();
          draft[key]=await new Promise((resolve,reject)=>{const reader=new FileReader();reader.onload=()=>resolve(reader.result);reader.onerror=reject;reader.readAsDataURL(blob)});
        }
      }
      return { version: 1, exported: new Date().toISOString(), entries, notes, additions, drafts };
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
