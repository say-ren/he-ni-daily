// GitHub Pages 使用此适配层。本地服务继续使用原来的接口。
window.cloudApi = (() => {
  const config = window.journalCloud;
  if (!config) return null;
  const sessionKey = 'journal-auth-' + config.url;
  let session = JSON.parse(sessionStorage.getItem(sessionKey) || 'null');
  let refreshing,slot,voiceReady=false,entryVoiceReady=false;
  const writes=new Map();
  function save(value) {
    if(session?.user?.id!==value?.user?.id)slot=null;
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
    const result = await request('/storage/v1/object/sign/'+bucket+'/' + path, {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ expiresIn: 86400 })
    });
    return config.url + '/storage/v1' + result.signedURL;
  }
  const photoUrl=path=>signedUrl('photos',path);
  async function noteMedia(note){return note.audio_path?{...note,audio:await signedUrl('voices',note.audio_path)}:note}
  async function uploadVoice(data,progress){
    if(!data.audio)return {};
    if(!data.audio.startsWith('data:audio/')||!Number.isInteger(data.audio_seconds)||data.audio_seconds<1||data.audio_seconds>120)throw Error('语音格式或时长无效');
    const blob=await(await fetch(data.audio)).blob(),mime=blob.type.split(';')[0];
    const ext={'audio/webm':'webm','audio/mp4':'mp4','audio/ogg':'ogg','audio/wav':'wav','audio/x-wav':'wav'}[mime];
    if(!ext||blob.size>4000000)throw Error('语音格式不支持或文件过大');
    const file=session.user.id+'/'+(data.clientId||crypto.randomUUID())+'.'+ext;
    progress('正在上传语音…');
    try{await request('/storage/v1/object/voices/'+file,{method:'POST',headers:{'Content-Type':mime},body:blob})}
    catch(error){if(!(data.clientId&&(error.status===409||String(error.code)==='409'||error.code==='Duplicate')))throw error}
    return {audio_path:file,audio_seconds:data.audio_seconds};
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
      const [entries, membership, replies] = await Promise.all([
        table('entries', 'select=*&order=stamp.desc,id.desc'),
        table('members', 'select=slot'),
        table('notes', 'select=*,entries(body,stamp)&order=id.desc')
      ]);
      if (!membership.length) throw new Error('此账户尚未授权');
      if(!voiceReady){
        try{await request('/rest/v1/notes?select=audio_path,audio_seconds&limit=0');voiceReady=true}
        catch(error){if(!['42703','PGRST204'].includes(error.code))throw error}
      }
      if(!entryVoiceReady){
        try{await request('/rest/v1/entries?select=audio_path,audio_seconds&limit=0');entryVoiceReady=true}
        catch(error){if(!['42703','PGRST204'].includes(error.code))throw error}
      }
      const counts=new Map();for(const n of replies)counts.set(n.entry,(counts.get(n.entry)||0)+1);
      const who = membership[0].slot, seen = new Set();slot=who;
      const recent = replies.filter(n => {
        const key = [n.entry,n.start,n.end].join(':');
        if (n.author === who || seen.has(key)) return false;
        seen.add(key); return true;
      }).slice(0,3).map(n => ({
        ...n, quote: n.entries.body.slice(n.start,n.end)||'这条语音', written: n.entries.stamp
      }));
      return {
        who, recent, voiceReady, entryVoiceReady, first: JSON.stringify({ stamp: '2026-11-21T00:00:00+08:00', author: 'A' }),
        entries: entries.map(({body,...entry}) => ({
          ...entry,reply_count:counts.get(entry.id)||0, preview: body.replace(/[\r\n]/g,'').length <= 100 ? body : body.slice(0,120)
        }))
      };
    }
    if(/^\/entry-voice\/\d+$/.test(path)){
      const [row]=await table('entries','id=eq.'+Number(path.split('/')[2])+'&select=audio_path,audio_seconds');
      if(!row?.audio_path)throw Error('语音不存在');
      return {audio:await signedUrl('voices',row.audio_path),audio_seconds:row.audio_seconds};
    }
    if (/^\/entries\/\d+$/.test(path)) {
      const id = Number(path.split('/')[2]);
      const [rows, notes, additions] = await Promise.all([
        table('entries', 'id=eq.' + id),
        table('notes', 'entry=eq.' + id + '&order=id.asc'),
        table('additions', 'entry=eq.' + id + '&order=id.asc')
      ]);
      if (!rows.length) throw new Error('内容不存在');
      const entry = rows[0]; entry.photo = await photoUrl(entry.photo);entry.audio=entry.audio_path?await signedUrl('voices',entry.audio_path):null;
      return { entry, notes:await Promise.all(notes.map(noteMedia)), additions };
    }
    if(['/entries','/notes','/additions'].includes(path)&&data){
      if(!data.body?.trim()&&!(['/notes','/entries'].includes(path)&&data.audio))throw Error('先写点内容再发送');
      const tableName=path.slice(1);
      if(data.clientId){
        if(!/^[a-zA-Z0-9-]{16,64}$/.test(data.clientId)||!Number.isFinite(Date.parse(data.stamp)))throw Error('保存标识无效，请刷新后重试');
        if(!slot)slot=(await table('members','select=slot'))[0]?.slot;
        const filter='stamp=eq.'+encodeURIComponent(data.stamp)+(tableName==='additions'?'&entry=eq.'+data.entry:'&author=eq.'+slot);
        const matches=await table(tableName,filter);
        const found=matches.find(r=>r.body===data.body&&(tableName==='entries'||r.entry===data.entry)&&(tableName!=='notes'||r.start===data.start&&r.end===data.end));
        if(found)return tableName==='entries'?{id:found.id}:tableName==='notes'?{note:await noteMedia(found)}:{};
      }
      if(tableName==='entries'){
        let photo=null;
        if(data.photo){
          progress('正在上传照片…');
          const blob=await(await fetch(data.photo)).blob();
          photo=session.user.id+'/'+(data.clientId||crypto.randomUUID())+'.jpg';
          try{
            await request('/storage/v1/object/photos/'+photo,{method:'POST',headers:{'Content-Type':'image/jpeg'},body:blob});
          }catch(error){
            if(!(data.clientId&&(error.status===409||String(error.code)==='409'||error.code==='Duplicate')))throw error;
          }
        }
        const voice=await uploadVoice(data,progress);
        progress('正在保存日记…');
        const [row]=await insert('entries',{body:data.body,photo,photo_at:data.photoAt,...voice,...(data.stamp?{stamp:data.stamp}:{})});
        return {id:row.id};
      }
      progress('正在保存…');
      const {clientId,audio,audio_seconds,...values}=data;
      if(tableName==='notes'&&audio){
        Object.assign(values,await uploadVoice(data,progress));progress('正在保存回应…');
      }
      const [row]=await insert(tableName,values);
      return tableName==='notes'?{note:await noteMedia(row)}:{};
    }
    if (path === '/export') {
      const [entries,notes,additions] = await Promise.all([table('entries'),table('notes'),table('additions')]);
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
