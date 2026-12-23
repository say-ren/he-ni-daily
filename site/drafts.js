// 图文草稿优先保存在 IndexedDB，减少照片占用同步存储造成的卡顿。
window.diaryDrafts=(()=>{
  let opening;
  const flag=key=>key+'-present';
  function database(){
    if(!opening)opening=new Promise((resolve,reject)=>{
      const request=indexedDB.open('he-ni-drafts',1);
      request.onupgradeneeded=()=>request.result.createObjectStore('drafts');
      request.onsuccess=()=>{const db=request.result;db.onversionchange=()=>{db.close();opening=null};resolve(db)};
      request.onerror=()=>reject(request.error);
      request.onblocked=()=>reject(Error('草稿存储暂不可用'));
    }).catch(error=>{opening=null;throw error});
    return opening;
  }
  async function transact(mode,run){
    const db=await database();
    return new Promise((resolve,reject)=>{
      const tx=db.transaction('drafts',mode),request=run(tx.objectStore('drafts'));
      tx.oncomplete=()=>resolve(request.result);
      tx.onerror=()=>reject(tx.error);tx.onabort=()=>reject(tx.error);
    });
  }
  function legacy(key){try{return JSON.parse(localStorage.getItem(key+'-v2')||'null')}catch{return null}}
  return {
    async read(key){
      try{return await transact('readonly',store=>store.get(key))||legacy(key)}
      catch{return legacy(key)}
    },
    async write(key,value){
      const hasBlocks=Array.isArray(value.blocks)&&value.blocks.some(b=>
        b?.type==='text'?!!b.value?.trim():b?.type==='photo'?!!b.src:b?.type==='voice'?!!b.audio:true);
      if(!value.before?.trim()&&!value.after?.trim()&&!value.photo&&!value.voice&&!hasBlocks){
        await transact('readwrite',store=>store.delete(key)).catch(()=>{});
        localStorage.removeItem(flag(key));localStorage.removeItem(key+'-v2');return;
      }
      try{
        await transact('readwrite',store=>store.put(value,key));
        try{localStorage.setItem(flag(key),'1');localStorage.removeItem(key+'-v2')}catch{}
      }catch(error){
        localStorage.setItem(key+'-v2',JSON.stringify(value));
        localStorage.setItem(flag(key),'1');
      }
    },
    async remove(key){
      await transact('readwrite',store=>store.delete(key)).catch(()=>{});
      localStorage.removeItem(key+'-v2');localStorage.removeItem(flag(key));sessionStorage.removeItem(key);
    },
    exists(key){try{return !!(localStorage.getItem(flag(key))||localStorage.getItem(key+'-v2')||sessionStorage.getItem(key))}catch{return false}}
  };
})();
