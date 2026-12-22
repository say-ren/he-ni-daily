// GitHub Pages 使用此适配层。本地服务继续使用原来的接口。
window.cloudApi = (() => {
  const config = window.journalCloud;
  if (!config) return null;
  const sessionKey = 'journal-auth-' + config.url;
  let session = JSON.parse(sessionStorage.getItem(sessionKey) || 'null');
  let refreshing;
  function save(value) {
    session = value;
    if (value) sessionStorage.setItem(sessionKey, JSON.stringify(value));
    else sessionStorage.removeItem(sessionKey);
  }
  async function request(path, options = {}, token = session?.access_token) {
    const response = await fetch(config.url + path, {
      ...options,
      headers: { apikey: config.key, ...(token ? { Authorization: 'Bearer ' + token } : {}), ...options.headers }
    });
    const result = await response.json().catch(() => ({}));
    if (!response.ok) {
      const code=result.error_code||result.code;
      const invalid=['session_not_found','session_expired','refresh_token_not_found','refresh_token_already_used','bad_jwt'].includes(code)||response.status===401;
      if(invalid)save(null);
      const message=invalid?'登录状态已失效，请重新登录':code==='invalid_credentials'?'账户或密码不正确':(result.msg||result.message||result.error_description||'云端请求失败');
      const error=new Error(message);
      error.status=invalid?401:response.status;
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
  async function photoUrl(path) {
    if (!path) return null;
    const result = await request('/storage/v1/object/sign/photos/' + path, {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ expiresIn: 86400 })
    });
    return config.url + '/storage/v1' + result.signedURL;
  }
  async function api(path, data) {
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
        table('entries', 'select=id,author,stamp,body&order=stamp.desc,id.desc'),
        table('members', 'select=slot'),
        table('notes', 'select=*,entries(body,stamp)&order=id.desc')
      ]);
      if (!membership.length) throw new Error('此账户尚未授权');
      const who = membership[0].slot, seen = new Set();
      const recent = replies.filter(n => {
        const key = [n.entry,n.start,n.end].join(':');
        if (n.author === who || seen.has(key)) return false;
        seen.add(key); return true;
      }).slice(0,3).map(n => ({
        ...n, quote: n.entries.body.slice(n.start,n.end), written: n.entries.stamp
      }));
      return {
        who, recent, first: JSON.stringify({ stamp: '2026-11-21T00:00:00+08:00', author: 'A' }),
        entries: entries.map(({body,...entry}) => ({
          ...entry, preview: body.replace(/[\r\n]/g,'').length <= 100 ? body : body.slice(0,120)
        }))
      };
    }
    if (/^\/entries\/\d+$/.test(path)) {
      const id = Number(path.split('/')[2]);
      const [rows, notes, additions] = await Promise.all([
        table('entries', 'id=eq.' + id),
        table('notes', 'entry=eq.' + id + '&order=id.asc'),
        table('additions', 'entry=eq.' + id + '&order=id.asc')
      ]);
      if (!rows.length) throw new Error('内容不存在');
      const entry = rows[0]; entry.photo = await photoUrl(entry.photo);
      return { entry, notes, additions };
    }
    if (path === '/entries' && data) {
      let photo = null;
      if (data.photo) {
        const blob = await (await fetch(data.photo)).blob();
        photo = session.user.id + '/' + crypto.randomUUID() + '.jpg';
        await request('/storage/v1/object/photos/' + photo, {
          method: 'POST', headers: { 'Content-Type': 'image/jpeg' }, body: blob
        });
      }
      try {
        const [row] = await insert('entries', { body: data.body, photo, photo_at: data.photoAt });
        return { id: row.id };
      } catch (error) {
        if (photo) await request('/storage/v1/object/photos', {
          method: 'DELETE', headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ prefixes: [photo] })
        }).catch(() => {});
        throw error;
      }
    }
    if (path === '/notes' || path === '/additions') {
      await insert(path.slice(1), data); return {};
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
      return { version: 1, exported: new Date().toISOString(), entries, notes, additions };
    }
    throw new Error('接口不存在');
  }
  return api;
})();
