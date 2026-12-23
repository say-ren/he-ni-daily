'use strict';
const app=document.querySelector('#app');
const $=id=>document.getElementById(id);
const esc=value=>String(value??'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
const clock=stamp=>new Date(stamp).toLocaleTimeString('zh-CN',{hour:'2-digit',minute:'2-digit',hour12:false});
const day=stamp=>new Date(stamp).toLocaleDateString('zh-CN',{year:'numeric',month:'long',day:'numeric'});
let me,record,notes,offsets,fromList,requestVersion=0,noticeTimer,voiceEnabled=false,entryVoiceEnabled=false,photoNotesReady=false,draftReady=false;
let activeReplyDraft=null;
const draftAttempts=new Map();
// 云端草稿媒体是签名链接，恢复/发布时取回为 data URL，才能沿用现有录音与照片上传路径。
async function mediaToData(url){
  if(!url||url.startsWith('data:'))return url;
  const response=await fetch(url);if(!response.ok)throw Error('草稿媒体暂时无法加载');
  const blob=await response.blob();if(blob.size>4000000)throw Error('草稿媒体过大，请重新录制');
  return await new Promise((resolve,reject)=>{const reader=new FileReader();reader.onload=()=>resolve(reader.result);reader.onerror=reject;reader.readAsDataURL(blob)});
}
const nameOf=id=>id==='A'?'练习':'茜茜';
function notify(text){$('notice').textContent=text;$('notice').hidden=false;clearTimeout(noticeTimer);noticeTimer=setTimeout(()=>$('notice').hidden=true,3500)}
async function api(path,data,progress){
  if(window.cloudApi){try{return await window.cloudApi(path,data,progress)}catch(error){if(error.status===401&&path!=='/login')login(error.message);throw error}}
  let response;try{response=await fetch(path,data===undefined?{signal:AbortSignal.timeout(25000)}:{method:'POST',signal:AbortSignal.timeout(25000),headers:{'Content-Type':'application/json'},body:JSON.stringify(data)})}catch{throw Error('网络连接不稳定，请重试')}
  const result=await response.json();
  if(!response.ok){if(response.status===401&&path!=='/login')login();throw new Error(result.error)}
  return result;
}
function show(id){window.voicePlayer?.pauseAll();if(id!=='thread')window.diaryVoice?.leave();if(id!=='compose'&&$('compose')&&!$('compose').hidden&&activeCompose)activeCompose.persist().catch(()=>{});applyAppearance();for(const id of ['reader','datePage'])if($(id))$(id).inert=false;for(const panel of app.children)panel.hidden=panel.id!==id;$(id).classList.remove('enter');void $(id).offsetWidth;$(id).classList.add('enter')}
function page(id,html){window.voicePlayer?.pauseAll();let panel=$(id);if(!panel){panel=document.createElement('section');panel.id=id;app.append(panel)}panel.innerHTML=html+(me&&['home','datePage','reader','compose','settings'].includes(id)?bottomNav(id):'');show(id)}
const icon=name=>window.diaryUI.icon(name);
const button=(label,action,primary=false)=>'<button data-action="'+action+'" class="'+(primary?'primary':'')+'">'+(label.startsWith('‹ ')?icon('back')+label.slice(2):label)+'</button>';
const header=(left,title,right='')=>'<header>'+left+'<b>'+title+'</b>'+right+'</header>';
function bottomNav(id){
  const selected=id==='settings'?'settings':id==='compose'?'compose':'home';
  return '<nav class="bottom-nav" aria-label="主要导航">'+
    [['home','book','日记'],['compose','write','写'],['settings','settings','设置']].map(([action,glyph,label])=>
      '<button data-action="'+action+'" '+(selected===action?'aria-current="page"':'')+'>'+icon(glyph)+'<span>'+label+'</span></button>').join('')+'</nav>';
}
function appearance(){
  try{return JSON.parse(localStorage.getItem('appearance-'+me))||{}}catch{return {}}
}
function applyAppearance(){
  const pref=me?appearance():{};
  app.dataset.theme=['green','sand','blue','rose','violet','gray'].includes(pref.theme)?pref.theme:'green';
  app.dataset.typeface=['system','serif','mono'].includes(pref.typeface)?pref.typeface:'system';
  app.style.setProperty('--size',([14,15,16,17,18,20].includes(pref.size)?pref.size:15)+'px');
}
function settings(){
  requestVersion++;
  const pref=appearance();
  page('settings',header('','设置')+
    '<div class="scroll settings-body"><div class="settings-profile"><span class="settings-avatar" aria-hidden="true">'+nameOf(me).slice(0,1)+'</span><div><b>'+nameOf(me)+'</b><small>这台设备上的个人设置</small></div></div>'+
    '<div class="settings-group appearance-group"><h2>阅读外观</h2><p class="settings-intro">调整自己看日记时的样子</p><h3>页面颜色</h3><div class="theme-options" id="theme" role="group" aria-label="页面颜色">'+
    [['green','浅绿'],['sand','米色'],['blue','浅蓝'],['rose','浅粉'],['violet','淡紫'],['gray','雾灰']].map(([v,label])=>'<button data-theme="'+v+'" aria-pressed="'+((pref.theme||'green')===v)+'">'+label+'</button>').join('')+
    '</div><div class="appearance-fields"><label for="textSize">字号<select id="textSize">'+[[14,'较小'],[15,'适中'],[16,'标准'],[17,'较大'],[18,'大号'],[20,'特大']].map(([v,label])=>'<option value="'+v+'" '+((pref.size||15)===v?'selected':'')+'>'+label+'</option>').join('')+
    '</select></label><label for="typeface">字体<select id="typeface">'+[['system','系统字体'],['serif','宋体风格'],['mono','等宽风格']].map(([v,label])=>'<option value="'+v+'" '+((pref.typeface||'system')===v?'selected':'')+'>'+label+'</option>').join('')+'</select></label></div></div>'+
    '<div class="settings-group data-group"><h2>保存这本日记</h2><p class="settings-intro">随时下载一份留在自己手里</p><button class="setting-action" data-action="exportPdf"><span class="setting-action-copy"><b>导出 PDF</b><small>适合阅读和留存的图文日记册</small></span><span aria-hidden="true">›</span></button><button class="setting-action" data-action="export"><span class="setting-action-copy"><b>下载完整备份</b><small>包含文字、照片、语音和批注</small></span><span aria-hidden="true">›</span></button><p id="exportStatus" class="export-status" role="status"></p></div>'+
    '<div class="settings-group account-group"><h2>账户</h2><button class="setting-action" data-action="logout"><span class="setting-action-copy"><b>退出登录</b><small>下次打开时需要重新登录</small></span><span aria-hidden="true">›</span></button></div></div>');
  function savePref(){
    try{localStorage.setItem('appearance-'+me,JSON.stringify(pref));applyAppearance()}catch{notify('外观设置保存失败')}
  }
  for(const b of $('settings').querySelectorAll('[data-theme]'))b.onclick=()=>{
    pref.theme=b.dataset.theme;savePref();for(const option of $('settings').querySelectorAll('[data-theme]'))option.setAttribute('aria-pressed',String(option===b))
  };
  $('typeface').onchange=()=>{pref.typeface=$('typeface').value;savePref()};
  $('textSize').onchange=()=>{pref.size=Number($('textSize').value);savePref()};
}

function login(message=''){
  requestVersion++;me=null;record=null;notes=[];visibleMonths=3;dayCache.clear();app.replaceChildren();
  page('login','<form class="login"><div class="login-mark">'+icon('book')+'</div><h1>和你</h1><p>两个人的日记</p>'+(message?'<p role="status">'+esc(message)+'</p>':'')+'<label>账户<select id="account"><option>练习</option><option>茜茜</option></select></label><label>密码<input id="password" type="password" required autocomplete="current-password"></label><button class="primary">登录</button></form>');
  app.querySelector('form').onsubmit=async ev=>{ev.preventDefault();try{await api('/login',{id:$('account').value,password:$('password').value});app.replaceChildren();await home()}catch(err){notify(err.message)}};
}
let homeSnapshot='',archive=[],dayCache=new Map(),visibleMonths=3;
const dayBounds=stamp=>{const d=new Date(stamp),start=new Date(d.getFullYear(),d.getMonth(),d.getDate());return [start.toISOString(),new Date(start.getTime()+86400000).toISOString()]};
const boundsQuery=stamp=>{const [from,to]=dayBounds(stamp);return '?from='+encodeURIComponent(from)+'&to='+encodeURIComponent(to)};
const replyDrafts=new Map();
function hasDraft(){return window.diaryDrafts.exists(draftKey())||window.diaryDrafts.exists('voice-entry-'+me)}
function shortDate(stamp){
  const today=new Date(),yesterday=new Date();yesterday.setDate(today.getDate()-1);
  const label=day(stamp);if(label===day(today))return '今天';if(label===day(yesterday))return '昨天';
  return new Date(stamp).toLocaleDateString('zh-CN',{month:'short',day:'numeric',...(today.getFullYear()===new Date(stamp).getFullYear()?{}:{year:'numeric'})})
}
// 以开始交往当天为第 1 天，按日历日期计数。
const relationshipStart=Date.UTC(2026,10,21);
function relationshipDay(stamp){
  const date=Date.UTC(stamp.getFullYear(),stamp.getMonth(),stamp.getDate());
  return 1+Math.round((date-relationshipStart)/86400000);
}
async function home(background=false){
  if(!background&&activeCompose&&!activeCompose.panel.hidden)await activeCompose.persist().catch(()=>{});
  const version=background?requestVersion:++requestVersion,feed=await api('/entries');if(version!==requestVersion)return;
  const snapshot=JSON.stringify(feed);
  if(background && (!$('home') || $('home').hidden || snapshot===homeSnapshot))return;
  homeSnapshot=snapshot;
  me=feed.who;
  voiceEnabled=feed.voiceReady===true;
  entryVoiceEnabled=feed.entryVoiceReady===true;
  photoNotesReady=feed.photoNotesReady===true;
  draftReady=feed.draftReady===true;
  let turn=me;
  if(feed.first){const f=JSON.parse(feed.first);const serial=d=>Date.UTC(d.getFullYear(),d.getMonth(),d.getDate());turn=(serial(new Date())-serial(new Date(f.stamp)))/86400000%2===0?f.author:(f.author==='A'?'B':'A')}
  const old=$('home'),top=old?.querySelector('.scroll')?.scrollTop||0;
  const groups=new Map();
  archive=feed.archive||[];
  for(const entry of archive){const d=day(entry.stamp);if(!groups.has(d))groups.set(d,[]);groups.get(d).push(entry)}
  const monthOf=d=>d.toLocaleDateString('zh-CN',{year:'numeric',month:'long'});
  const dateItems=[...groups].map(([label,items])=>({label,items,stamp:new Date(items[0].stamp)}));
  const months=new Set(dateItems.map(v=>monthOf(v.stamp)));
  const visibleMonthsList=[...months].slice(0,visibleMonths);
  const visible=dateItems.filter(v=>visibleMonthsList.includes(monthOf(v.stamp)));
  let month='';
  const days=visible.map(({label,items,stamp})=>{
    const ym=monthOf(stamp);
    const title=ym===month?'':'<h3 class="month">'+ym+'</h3>';month=ym;
    const weekday=stamp.toLocaleDateString('zh-CN',{weekday:'long'});
    return title+'<button class="date-link" data-action="date:'+items[0].id+'"><strong>'+String(stamp.getDate()).padStart(2,'0')+'</strong><span>'+weekday+'</span><span>'+ (relationshipDay(stamp)>0?'第 '+relationshipDay(stamp)+' 天':'')+'</span><small>'+items.length+' 条</small><i aria-hidden="true">›</i></button>'
  }).join('');
  const more=dateItems.length>visible.length?'<button class="date-more" data-action="moreDates">加载更早的日期</button>':'';
  const partner=feed.latest;
  const latest=partner?'<button class="latest-entry" data-action="read:'+partner.id+'"><span class="latest-head"><b>'+nameOf(partner.author)+'最近写的'+'</b><small>'+shortDate(partner.stamp)+' · '+clock(partner.stamp)+'</small></span><span class="excerpt">'+esc(partner.preview||('语音 · '+partner.audio_seconds+'秒'))+'</span></button>':'';
  const recentRows=feed.recent.map(r=>'<button class="reply-line" data-action="recent:'+r.entry+':'+(r.target==='photo'?'photo':r.start+':'+r.end)+'"><span class="reply-body">'+nameOf(me==='A'?'B':'A')+'：'+esc(r.body||('语音 · '+r.audio_seconds+'秒'))+'</span><span class="reply-source">'+(r.target==='photo'?'照片 · 回应':'原句 · '+esc(r.quote))+'</span></button>');
  const recent=recentRows.length?'<div class="reply-area"><div class="reply-head"><b>最近回复</b>'+(recentRows.length>1?'<button data-action="moreReplies" aria-expanded="false">更多 ›</button>':'')+'</div>'+recentRows[0]+'<div id="moreReplies" hidden>'+recentRows.slice(1).join('')+'</div></div>':'';
  page('home',header('','和你','<small class="account-name">'+nameOf(me)+'</small>'+(draftReady?'<button class="draft-link" data-action="drafts" aria-label="查看云端草稿">草稿</button>':''))+'<div class="scroll home-scroll"><div class="home-title"><h2>日记</h2><span>今天轮到'+nameOf(turn)+'写</span></div>'+latest+recent+'<div class="archive-head"><b>日期归档</b></div>'+ (days||'<p class="empty">还没有写过内容</p>')+more+'</div>');
  const sc=$('home').querySelector('.scroll');
  sc.scrollTop=top;
}
// 云端草稿列表：只列本人草稿，可试听、继续编辑/重录、直接发布或删除。
async function drafts(){
  const version=++requestVersion,data=await api('/drafts');
  if(version!==requestVersion)return;
  const rows=data.drafts.map(d=>{
    const kind=d.kind==='entry'?'写一篇':'回应';
    const source=d.kind==='note'?(d.target==='photo'?'照片 · 回应':'原句 · 回应'):'';
    const excerpt=d.body?esc(Array.from(d.body.replace(/[\r\n]/g,'')).slice(0,60).join('')):'语音草稿';
    const created=d.created_at||d.created||d.stamp;
    return '<article class="draft-card" data-draft="'+d.id+'"><div class="draft-meta"><b>'+kind+'</b><small>'+shortDate(created)+' '+clock(created)+'</small></div>'+
      (source?'<small class="draft-source">'+esc(source)+'</small>':'')+
      (d.photo?'<img class="draft-photo" src="'+esc(d.photo)+'" alt="草稿照片">':'')+
      '<p class="draft-excerpt">'+excerpt+'</p>'+
      (d.audio||d.audio_path?'<div class="draft-audio" data-draft-voice="'+d.id+'"></div>':'')+
      '<div class="draft-actions"><button data-action="resumeDraft:'+d.id+'">继续编辑</button>'+
      (d.audio||d.audio_path?'<button data-action="rerecordDraft:'+d.id+'">重录</button>':'')+
      '<button data-action="publishDraft:'+d.id+'" class="primary">发布</button>'+
      '<button data-action="deleteDraft:'+d.id+'">删除</button></div></article>';
  }).join('');
  page('drafts',header(button('‹ 返回','home'),'云端草稿')+'<div id="draftsFeedback" class="save-feedback" role="status" hidden></div><div class="scroll draft-list">'+(rows||'<p class="empty">还没有云端草稿</p>')+'</div>');
  for(const box of $('drafts').querySelectorAll('.draft-audio')){
    const d=data.drafts.find(v=>v.id===Number(box.dataset.draftVoice));
    box.append(window.voicePlayer.create({src:d.audio,seconds:d.audio_seconds,label:'草稿语音',
      load:async()=>(await api('/draft-voice/'+d.id)).audio}));
  }
}
let readerParent='home';
async function openDate(id){
  const version=++requestVersion;
  const selected=archive.find(v=>v.id===id);if(!selected)return;
  const data=await api('/date/'+id+boundsQuery(selected.stamp));
  if(version!==requestVersion)return;
  const label=day(selected.stamp);
  const items=data.entries;
  dayCache.set(id,items);
  const count=text=>Array.from(text.replace(/[\r\n]/g,'')).length;
  if(version!==requestVersion)return;
  const entries=items.map(v=>{
    // 当天列表只用摘要；进入全文或快速回应时再取完整正文。照片只显示小型裁切缩略图。
    const quick=!(v.preview_truncated===true||v.preview_truncated===1)&&count(v.preview)<=100;
    const first=v.photo_at===0;
    const thumb=image=>v.photo?(image?'<button class="entry-thumb" data-action="dayRead:'+v.id+'" aria-label="查看照片与全文"><img src="'+esc(v.photo)+'" alt="照片" loading="lazy"></button>':'<img class="entry-thumb" src="'+esc(v.photo)+'" alt="照片" loading="lazy">'):'';
    const response='<button class="quick-reply" data-action="quickReply:'+v.id+'" aria-label="回应这条内容，'+(v.reply_count||0)+' 条回复">'+(v.reply_count?'<span>'+v.reply_count+'</span>':'')+'</button>';
    if(v.audio_seconds)return '<div class="voice-entry '+(quick?'':'long')+'"><button class="voice-entry-author" data-action="dayRead:'+v.id+'" aria-label="查看'+nameOf(v.author)+' '+clock(v.stamp)+'的内容"><span class="time">'+clock(v.stamp)+'</span><small>'+nameOf(v.author)+'</small></button><div class="voice-entry-content">'+(first?thumb(true):'')+(v.preview?'<button class="voice-entry-text" data-action="dayRead:'+v.id+'"><span class="'+(quick?'short':'excerpt')+'">'+esc(v.preview)+'</span></button>':'')+(first?'':thumb(true))+'<div class="entry-audio" data-entry="'+v.id+'"></div></div>'+(quick?response:'')+'</div>';
    const copy=(first?thumb(false):'')+'<span class="'+(quick?'short':'excerpt')+'">'+esc(v.preview)+'</span>'+(first?'':thumb(false));
    const row='<button class="entry" data-action="dayRead:'+v.id+'"><span><span class="time">'+clock(v.stamp)+'</span><small>'+nameOf(v.author)+'</small></span><span class="feed-copy">'+copy+'</span></button>';
    return quick?'<div class="quick-entry">'+row+'<button class="quick-reply" data-action="quickReply:'+v.id+'" aria-label="回应这条内容，'+(v.reply_count||0)+' 条回复" title="回应这条内容">'+(v.reply_count?'<span>'+v.reply_count+'</span>':'')+'</button></div>':row
  }).join('');
  page('datePage',header(button('‹ 日期','home'),label)+'<div class="scroll day-entries">'+entries+'</div>');
  for(const box of $('datePage').querySelectorAll('.entry-audio')){
    const entry=items.find(v=>v.id===Number(box.dataset.entry));
    box.append(window.voicePlayer.create({seconds:entry.audio_seconds,label:nameOf(entry.author)+'的语音',load:async()=>(await api('/entry-voice/'+entry.id)).audio}));
  }
}
const draftKey=()=>'journal-draft-'+me;
let activeCompose=null;
function attempt(){return {clientId:crypto.randomUUID(),stamp:new Date().toISOString()}}
async function saveAction(panelId,statusId,task,retryAction){
  const panel=$(panelId);if(!panel||panel.dataset.saving==='true')return;
  const controls=[...panel.querySelectorAll('button,input,textarea')].map(el=>({el,disabled:el.disabled,readOnly:el.readOnly}));
  panel.dataset.saving='true';
  for(const {el} of controls){if(el.tagName==='TEXTAREA'||el.type==='text')el.readOnly=true;else el.disabled=true}
  function status(message,state='busy'){
    const box=$(statusId);if(!box)return;box.hidden=false;box.dataset.state=state;box.replaceChildren(document.createTextNode(message));
    if(state==='error'){const retry=document.createElement('button');retry.textContent='重试';retry.dataset.action=retryAction||(panelId==='compose'?'publish':'send');box.append(retry)}
  }
  status('正在保存…');
  try{await task(status)}
  catch(error){status(error.message+'，内容已保留。','error');throw error}
  finally{
    panel.dataset.saving='false';
    for(const item of controls){item.el.disabled=item.disabled;if(item.readOnly!==undefined)item.el.readOnly=item.readOnly}
    if(panelId==='thread'&&$('reply'))for(const b of panel.querySelectorAll('[data-action=send]'))b.disabled=(!$('reply').value.trim()&&!window.diaryVoice?.payload())||window.diaryVoice?.busy();
  }
}
async function compose(restore){
  const version=++requestVersion,key=draftKey(),owner=me;
  let initial=null;
  if(restore){
    const body=restore.body||'',position=Math.max(0,Math.min(body.length,restore.photo_position??body.length));
    initial={before:body.slice(0,position),after:body.slice(position),photo:'',attempt:null};
    if(restore.photo)initial.photo=await mediaToData(restore.photo);
    if(restore.audio)await window.diaryDrafts.write('voice-entry-'+owner,{voice:{audio:await mediaToData(restore.audio),audio_seconds:restore.audio_seconds}});
    else await window.diaryDrafts.remove('voice-entry-'+owner).catch(()=>{});
  }
  if(version!==requestVersion||me!==owner)return;
  const loaded=restore?null:await window.diaryDrafts.read(key);
  if(version!==requestVersion||me!==owner)return;
  let legacy='';try{legacy=sessionStorage.getItem(key)||''}catch{}
  let draft=initial||{before:legacy,after:'',photo:'',...loaded},imageData=draft.photo||'',timer,revision=0;
  let restoreId=restore?.id||null;
  page('compose',header(button('‹ 返回','home'),'写一页',(draftReady?'<button data-action="saveEntryDraft">存草稿</button>':'')+button('发表','publish',true))+
    '<div id="composeFeedback" class="save-feedback" role="status" hidden></div><div class="scroll paper"><small>'+day(new Date())+'　·　'+nameOf(me)+'</small><textarea id="body" maxlength="50000" aria-label="记录正文" placeholder="今天想记点什么？"></textarea><figure id="draftFig"><img id="preview" alt="待发表照片"><button id="removePhoto" aria-label="移除照片">'+icon('close')+'</button></figure><textarea id="afterPhoto" maxlength="50000" aria-label="照片后的文字" placeholder="接着写…"></textarea><div id="entryVoiceComposer"></div></div><footer class="tools"><button id="pickPhoto">'+icon('photo')+'<span>添加照片</span></button><input id="file" hidden type="file" accept="image/*"><small id="saved" role="status"></small></footer>');
  const before=$('body'),after=$('afterPhoto'),picker=$('file'),panel=$('compose'),saved=$('saved'),submit=panel.querySelector('[data-action=publish]');
  const resize=t=>{t.style.height='auto';t.style.height=Math.max(58,t.scrollHeight)+'px'};
  function adjustPublish(){submit.disabled=(!before.value.trim()&&!after.value.trim()&&!window.diaryVoice?.payload())||window.diaryVoice?.busy()}
  function snapshot(){return {before:before.value,after:after.value,photo:imageData,attempt:draft.attempt}}
  async function persist(){
    clearTimeout(timer);const current=revision,value=snapshot();
    try{await window.diaryDrafts.write(key,value);if(revision===current)saved.textContent='草稿已保存到本机'}
    catch(error){saved.textContent='本机空间不足，草稿暂未保存';throw error}
  }
  function changed(){
    revision++;draft.attempt=null;panel.querySelector('#composeFeedback').hidden=true;saved.textContent='正在保存草稿…';
    adjustPublish();clearTimeout(timer);
    timer=setTimeout(()=>persist().catch(()=>{}),250);
  }
  function draw(){before.value=draft.before;after.value=draft.after;$('draftFig').hidden=after.hidden=!imageData;if(imageData)$('preview').src=imageData;$('pickPhoto').innerHTML=icon('photo')+'<span>'+(imageData?'更换照片':'添加照片')+'</span>';resize(before);resize(after)}
  draw();adjustPublish();if(draft.before||imageData)saved.textContent='已恢复本机草稿';
  activeCompose={key,panel,persist,async saveCloud(progress){
    const first=before.value.trim(),last=after.value.trim(),body=[first,last].filter(Boolean).join('\n');
    const voice=entryVoiceEnabled?window.diaryVoice.payload():null;
    if(!body&&!voice&&!imageData)throw Error('先写点内容、加照片或录一段语音');
    if(body.length>50000)throw Error('内容超过 50000 字，请分成两篇');
    const meta=attempt();
    const result=await api('/drafts',{kind:'entry',body,photo:imageData,photoAt:first.length,...(voice||{}),
      clientId:meta.clientId,stamp:meta.stamp,...(restoreId?{draftId:restoreId}:{})},progress);
    restoreId=result.draft.id;
    await window.diaryVoice.clear().catch(()=>{});
    clearTimeout(timer);await window.diaryDrafts.remove(key).catch(()=>{});
    const status=$('composeFeedback');status.hidden=false;status.dataset.state='success';status.textContent='云端草稿已保存，可在首页「草稿」继续';
  },async publish(progress){
    const first=before.value.trim(),last=after.value.trim(),body=[first,last].filter(Boolean).join('\n');
    const voice=entryVoiceEnabled?window.diaryVoice.payload():null;
    if(!body&&!voice)throw Error('先写点内容或录一段语音');
    if(body.length>50000)throw Error('内容超过 50000 字，请分成两篇');
    draft.attempt??=attempt();
    await persist().catch(()=>{});
    await api('/entries',{body,photo:imageData,photoAt:first.length,...(voice||{}),...(restoreId?{draftId:restoreId}:{}),...draft.attempt},progress);
    restoreId=null;
    await window.diaryVoice.clear().catch(()=>{});
    clearTimeout(timer);activeCompose=null;await window.diaryDrafts.remove(key).catch(()=>{});
    // 清空已保存的编辑内容，防止离开页面时再次写回旧草稿。
    before.value='';after.value='';imageData='';draft={};
    try{await home();notify('已保存到日记')}catch{if($('home'))show('home');notify('日记已保存，稍后刷新列表即可')}
  }};
  for(const t of [before,after])t.oninput=()=>{resize(t);changed()};
  $('pickPhoto').onclick=()=>picker.click();
  $('removePhoto').onclick=()=>{draft.before=[before.value,after.value].filter(Boolean).join('\n');draft.after='';imageData='';draw();changed();persist().catch(()=>{});before.focus()};
  picker.onchange=async()=>{
    if(!picker.files.length)return;
    const cursor=before.selectionEnd,buttons=[...panel.querySelectorAll('button')].map(b=>({b,disabled:b.disabled}));
    for(const {b} of buttons)b.disabled=true;before.readOnly=after.readOnly=true;picker.disabled=true;saved.textContent='正在处理照片…';
    try{
      const bitmap=await createImageBitmap(picker.files[0]),scale=Math.min(1,1400/Math.max(bitmap.width,bitmap.height)),canvas=document.createElement('canvas');
      canvas.width=Math.max(1,Math.round(bitmap.width*scale));canvas.height=Math.max(1,Math.round(bitmap.height*scale));
      const g=canvas.getContext('2d');g.fillStyle='#fff';g.fillRect(0,0,canvas.width,canvas.height);g.drawImage(bitmap,0,0,canvas.width,canvas.height);bitmap.close();
      draft=imageData?{before:before.value,after:after.value}:{before:before.value.slice(0,cursor),after:before.value.slice(cursor)};
      imageData=canvas.toDataURL('image/jpeg',.8);draw();changed();await persist();
      if(!panel.hidden){after.focus();after.setSelectionRange(0,0)}
    }catch(error){notify(error.message||'照片读取失败，请重新选择')}
    finally{picker.disabled=false;picker.value='';before.readOnly=after.readOnly=false;for(const {b,disabled} of buttons)b.disabled=disabled;adjustPublish()}
  };
  if(entryVoiceEnabled)window.diaryVoice.mount('entry-'+owner,$('entryVoiceComposer'),()=>{changed();persist().catch(()=>{})},adjustPublish);
}
document.addEventListener('visibilitychange',()=>{if(document.hidden&&activeCompose&&!activeCompose.panel.hidden)activeCompose.persist().catch(()=>{})});
window.addEventListener('pagehide',()=>{if(activeCompose&&!activeCompose.panel.hidden)activeCompose.persist().catch(()=>{})});
function storedReply(key){
  try{return JSON.parse(localStorage.getItem('reply-'+key))||{body:replyDrafts.get(key)||''}}catch{return {body:replyDrafts.get(key)||''}}
}
function storeReply(key,value){
  replyDrafts.set(key,value.body);
  try{localStorage.setItem('reply-'+key,JSON.stringify(value))}catch{}
}
const readingPanel='reader';
const replyKey=()=>photoThread?[me,record.id,'photo'].join(':'):[me,record.id,...offsets].join(':');
let recentOrigin=false,dayThread=false,photoThread=false;
async function read(id){
  const version=++requestVersion;
  const entryRow=archive.find(v=>v.id===id);
  const data=await api('/entries/'+id+(entryRow?boundsQuery(entryRow.stamp):''));if(version!==requestVersion)return;
  record=data.entry;notes=data.notes;
  recentOrigin=false;
  const content='<article><div id="text"></div><div id="entryAudio"></div><button id="quoteAction" data-action="selection" hidden>＋ 批注</button>'+data.additions.map(v=>'<hr><small>补记 · '+day(v.stamp)+'</small><p>'+esc(v.body)+'</p>').join('')+(me===record.author?button('＋ 补记','add'):'')+'</article>';
  const pageInfo=data.paging||{};
  const siblings=readerParent==='datePage'?(pageInfo.day||[]):[
    ...(pageInfo.newer?[pageInfo.newer]:[]),{id:record.id,stamp:record.stamp},...(pageInfo.older?[pageInfo.older]:[])
  ];
  const position=siblings.findIndex(v=>v.id===id);
  const neighbor=(v,label)=>v?button(label,'adjacent:'+v.id):'';
  const paging='<nav class="paging" aria-label="相邻记录">'+neighbor(siblings[position+1],'‹ 上一条')+neighbor(siblings[position-1],'下一条 ›')+'</nav>';
  const controls='<footer>'+(record.body?button('批注选中文字','selection'):record.audio_seconds?button('回应这条语音','entryReply'):'')+button('全部批注','list')+'</footer>';
  page('reader',header(button(readerParent==='datePage'?'‹ 当天':'‹ 首页','readerBack'),'原文与批注')+'<div class="scroll"><div class="intro">'+day(record.stamp)+' '+clock(record.stamp)+' · '+nameOf(record.author)+'</div>'+content+paging+'</div>'+controls);
  updateMarks();
  if(record.audio)$('entryAudio').append(window.voicePlayer.create({src:record.audio,seconds:record.audio_seconds,label:nameOf(record.author)+'的语音'}));
  return true;
}
function updateMarks(){
  const groups=new Map();
  for(const n of notes){const k=n.start+':'+n.end;const g=groups.get(k)||{a:n.start,b:n.end,count:0};g.count++;groups.set(k,g)}
  $(readingPanel).querySelector('[data-action=list]').textContent='全部批注 · '+groups.size;
  $('text').innerHTML=[...record.body.matchAll(/[^\n]+/g)].map(m=>{
    const a=m.index,b=a+m[0].length,active=[...groups.values()].filter(g=>g.a<b&&g.b>a);
    const cuts=[...new Set([a,b,...active.flatMap(g=>[Math.max(a,g.a),Math.min(b,g.b)])])].sort((x,y)=>x-y);
    let html='';
    for(let i=1;i<cuts.length;i++){
      const x=cuts[i-1],y=cuts[i];
      html+='<span data-offset="'+x+'" class="'+(active.some(g=>g.a<y&&g.b>x)?'marked':'')+'">'+esc(record.body.slice(x,y))+'</span>';
      for(const g of active.filter(g=>g.b===y))html+='<button class="bubble" aria-label="查看这处的 '+g.count+' 条消息" data-action="bubble:'+g.a+':'+g.b+'">'+g.count+'</button>';
    }
    return '<p>'+html+'</p>'
  }).join('');
  if(record.photo){
    const photo=document.createElement('button');photo.className='inline-photo';photo.setAttribute('aria-label','查看大图');const img=new Image();img.src=record.photo;img.alt='记录照片';photo.append(img);
    photo.onclick=()=>{const dialog=document.createElement('dialog');dialog.className='lightbox';dialog.innerHTML='<button autofocus>关闭</button>';dialog.append(img.cloneNode());document.body.append(dialog);dialog.onclick=()=>dialog.close();dialog.onclose=()=>dialog.remove();dialog.showModal()};
    const block=document.createElement('div');block.className='photo-block';block.append(photo);
    if(photoNotesReady){const reply=document.createElement('button');reply.className='photo-reply';reply.dataset.action='photoReply';reply.textContent='回应这张照片';block.append(reply)}
    const next=[...$('text').children].find(p=>Number(p.firstElementChild.dataset.offset)>=(record.photo_at??Infinity));$('text').insertBefore(block,next||null)
  }
}
function selectedQuote(){
  const sel=getSelection();if(!sel.rangeCount||sel.isCollapsed)return null;
  const range=sel.getRangeAt(0);
  function offset(node,index){
    const el=node.nodeType===Node.ELEMENT_NODE?node:node.parentElement;
    const span=el?.closest('#text [data-offset]');if(!span)return null;
    const part=document.createRange();part.selectNodeContents(span);part.setEnd(node,index);
    return Number(span.dataset.offset)+part.toString().length;
  }
  const a=offset(range.startContainer,range.startOffset),b=offset(range.endContainer,range.endOffset);
  return a!==null&&b!==null&&b>a?{a,b,range}:null;
}
function placeQuoteAction(){
  const action=$('quoteAction'),reader=$('reader');if(!action||reader.hidden||reader.inert)return;
  const q=selectedQuote();action.hidden=!q;if(!q)return;
  const r=q.range.getBoundingClientRect(),box=reader.getBoundingClientRect();
  action.style.left=Math.max(8,Math.min(box.width-action.offsetWidth-8,(r.left+r.right)/2-box.left-action.offsetWidth/2))+'px';
  action.style.top=Math.max(6,Math.min(box.height-action.offsetHeight-6,r.bottom-box.top+5))+'px';
}
document.addEventListener('selectionchange',placeQuoteAction);
app.addEventListener('scroll',placeQuoteAction,true);
function selection(){
  const q=selectedQuote();if(!q)return notify('长按或拖选要回应的文字');
  $('quoteAction').hidden=true;getSelection().removeAllRanges();thread(q.a,q.b,false)
}
function list(){const groups=new Map();for(const n of notes){const key=n.target==='photo'?'photo:'+(n.photo_at??0):n.start+':'+n.end;if(!groups.has(key))groups.set(key,[]);groups.get(key).push(n)}
  const rows=[...groups.values()].sort((a,b)=>(a[0].target==='photo')!==(b[0].target==='photo')?(a[0].target==='photo'?1:-1):a[0].start-b[0].start).map(g=>{const n=g.at(-1),photo=n.target==='photo';return '<button class="row" data-action="'+(photo?'photoThread':'thread:'+n.start+':'+n.end)+'"><strong>'+esc(photo?'照片':record.body.slice(n.start,n.end)||'这条语音')+'</strong><small>'+g.length+' 条消息 · '+nameOf(n.author)+'：'+esc(n.body||('语音 · '+n.audio_seconds+'秒'))+'</small></button>'}).join('');
  page('list',header(button('‹ 阅读','reader'),'全部批注')+'<div class="scroll">'+(rows||'<p class="empty">还没有批注</p>')+'</div>');
}
async function thread(a,b,listOrigin,inDay=false,photo=false,restore=null){
  dayThread=inDay;photoThread=photo;offsets=[a,b];fromList=listOrigin;activeReplyDraft=restore?.id||null;
  const quote=photo?'<div class="quote photo-quote"><img src="'+esc(record.photo)+'" alt="照片"><span>'+day(record.stamp)+' '+clock(record.stamp)+' · '+nameOf(record.author)+'</span></div>'
    :'<div class="quote">'+esc(record.body.slice(a,b)||('语音 · '+record.audio_seconds+'秒'))+'</div>';
  page('thread',header(button('收起','backThread'),photo?'这张照片的对话':inDay?'这条的回应':'这句的对话',(inDay?button('看全文','quickRead'):button(recentOrigin?'查看原句':'回到阅读','reader')))+quote+'<div class="scroll" id="msgs"></div><div id="voiceComposer"></div><div id="replyStatus" class="save-feedback" role="status" hidden></div><footer><textarea id="reply" rows="1" placeholder="写回复…" maxlength="4000" aria-label="回复"></textarea>'+(draftReady?'<button data-action="saveReplyDraft">存草稿</button>':'')+button('发送','send',true)+'</footer>');
  const sheet=$('thread'),underlay=$(inDay?'datePage':'reader');underlay.hidden=false;underlay.inert=true;
  sheet.setAttribute('role','dialog');sheet.setAttribute('aria-label','这句的对话');sheet.setAttribute('aria-modal','true');
  const shade=document.createElement('button');shade.className='sheet-shade';shade.dataset.action='backThread';shade.setAttribute('aria-label','收起对话');shade.tabIndex=-1; sheet.prepend(shade);
  sheet.querySelector('header button').focus({preventScroll:true});
  const draftReplyKey=replyKey(),input=$('reply'),send=$('thread').querySelector('[data-action=send]');
  if(restore){
    input.value=restore.body||'';
    if(restore.audio)await window.diaryDrafts.write('voice-'+draftReplyKey,{voice:{audio:restore.audio,audio_seconds:restore.audio_seconds}});
    else await window.diaryDrafts.remove('voice-'+draftReplyKey).catch(()=>{});
  }else input.value=storedReply(replyKey()).body||'';
  function adjust(){send.disabled=(!input.value.trim()&&!window.diaryVoice?.payload())||window.diaryVoice?.busy();input.style.height='auto';input.style.height=Math.min(116,input.scrollHeight)+'px'}
  input.oninput=()=>{storeReply(replyKey(),{body:input.value});$('replyStatus').hidden=true;adjust()};
  input.onkeydown=e=>{if(!e.isComposing&&e.key==='Enter'&&(e.ctrlKey||e.metaKey)){e.preventDefault();if(!send.disabled)send.click()}};
  if(voiceEnabled)window.diaryVoice.mount(draftReplyKey,$('voiceComposer'),()=>{storeReply(draftReplyKey,{body:input.value});adjust()},adjust);
  else window.diaryVoice.leave();
  adjust();messages()
}
function refreshReplyCounts(){
  const count=notes.length;
  for(const list of dayCache.values()){const row=list.find(v=>v.id===record.id);if(row)row.reply_count=count}
  const bubble=document.querySelector('[data-action="quickReply:'+record.id+'"]');
  if(bubble){bubble.innerHTML=count?'<span>'+count+'</span>':'';bubble.setAttribute('aria-label','回应这条内容，'+count+' 条回复')}
}
function messages(){
  const [a,b]=offsets,conversation=(dayThread?notes:photoThread?notes.filter(n=>n.target==='photo'):notes.filter(n=>(n.target||'text')==='text'&&n.start===a&&n.end===b)).slice().sort((x,y)=>Date.parse(x.stamp)-Date.parse(y.stamp)||x.id-y.id);
  $('reply').placeholder=conversation.length?'接着回复…':'写下第一句回应…';
  window.voicePlayer.pauseAll();
  $('msgs').innerHTML=conversation.map(n=>'<div class="msg '+(n.author===me?'mine':'theirs')+'"><small>'+nameOf(n.author)+' · '+shortDate(n.stamp)+' '+clock(n.stamp)+'</small>'+
    (dayThread&&(n.target==='photo'||n.start!==0||n.end!==record.body.length)?'<blockquote class="message-quote">'+esc(n.target==='photo'?'照片':record.body.slice(n.start,n.end))+'</blockquote>':'')+
    (n.body?'<div class="message-text">'+esc(n.body)+'</div>':'')+
    (n.audio||n.audio_path?'<div class="voice-slot" data-note="'+n.id+'"></div>':'')+'</div>').join('');
  for(const box of $('msgs').querySelectorAll('.voice-slot')){
    const note=conversation.find(n=>n.id===Number(box.dataset.note));
    box.append(window.voicePlayer.create({src:note.audio,seconds:note.audio_seconds,label:nameOf(note.author)+'的语音',
      ...(!note.audio&&note.audio_path?{load:async()=>(await api('/note-voice/'+note.id)).audio}:{})}));
  }
  refreshReplyCounts();$('msgs').scrollTop=$('msgs').scrollHeight;
  requestAnimationFrame(()=>{if($('thread')&&!$('thread').hidden)$('msgs').scrollTop=$('msgs').scrollHeight});
}

// 在当前浏览器直接构造 PDF，图文绘入高清页面后打包下载。
let exportingPdf=false,pdfLibPromise;
async function loadPdfLibrary(){
  if(window.PDFLib)return window.PDFLib;
  const src=document.body.dataset.pdfLib||'vendor/pdf-lib.min.js';
  pdfLibPromise??=new Promise((resolve,reject)=>{
    const script=document.createElement('script'),failed=()=>Error('导出组件未就绪，请刷新页面后重试');
    script.src=src;script.async=true;
    script.onload=()=>window.PDFLib?resolve(window.PDFLib):reject(failed());
    script.onerror=()=>{pdfLibPromise=null;script.remove();reject(failed())};
    document.head.append(script);
  });
  return pdfLibPromise;
}
function downloadFile(blob,filename){
  const url=URL.createObjectURL(blob),link=document.createElement('a');
  link.href=url;link.download=filename;document.body.append(link);link.click();link.remove();
  setTimeout(()=>URL.revokeObjectURL(url),60000);
}
async function makeDiaryPdf(data,progress=()=>{}){
  const {PDFDocument}=await loadPdfLibrary(),pdf=await PDFDocument.create();
  pdf.setTitle('和你 · 日记册');pdf.setAuthor('练习与茜茜');
  const W=794,H=1123,M=60,bottom=H-64,width=W-2*M;
  const canvas=document.createElement('canvas');canvas.width=W*2;canvas.height=H*2;
  const g=canvas.getContext('2d');g.scale(2,2);
  let y=0,pageNumber=1;
  function font(size,bold=false){g.font=(bold?'600 ':'')+size+'px system-ui,"Microsoft YaHei",sans-serif'}
  function begin(){
    g.fillStyle='#fff';g.fillRect(0,0,W,H);g.fillStyle='#5b705c';font(12);
    g.fillText('和你 · 练习与茜茜',M,35);y=78;
  }
  async function flush(){
    font(12);g.fillStyle='#788577';g.fillText(String(pageNumber),W/2,H-30);
    const blob=await new Promise(resolve=>canvas.toBlob(resolve,'image/jpeg',.94));
    if(!blob)throw Error('PDF页面生成失败');
    const image=await pdf.embedJpg(await blob.arrayBuffer());
    const page=pdf.addPage([595.28,841.89]);page.drawImage(image,{x:0,y:0,width:595.28,height:841.89});
    pageNumber++;await new Promise(r=>setTimeout(r,0));
  }
  async function need(height){if(y+height>bottom){await flush();begin()}}
  function wrap(text,size,indent=0){
    font(size);const lines=[];for(const paragraph of String(text).split('\n')){
      let line='';for(const char of Array.from(paragraph)){
        if(line&&g.measureText(line+char).width>width-indent){lines.push(line);line=char}else line+=char;
      }lines.push(line)
    }return lines;
  }
  async function text(value,{size=18,bold=false,color='#27392e',indent=0}={}){
    const lines=wrap(value,size,indent),height=size*1.8;
    for(const line of lines){await need(height);font(size,bold);g.fillStyle=color;g.fillText(line,M+indent,y+size);y+=height}
  }
  async function picture(src){
    if(!/^data:image\/(?:jpeg|png|webp|gif|svg\+xml);base64,/.test(src))throw Error('照片格式无法导出');
    const image=new Image();image.src=src;await image.decode();
    const scale=Math.min(width/image.naturalWidth,400/image.naturalHeight);
    const w=image.naturalWidth*scale,h=image.naturalHeight*scale;
    await need(h+24);g.drawImage(image,M+(width-w)/2,y+10,w,h);y+=h+24;
  }
  const author=id=>id==='A'?'练习':'茜茜';
  const ordered=data.entries.slice().sort((a,b)=>Date.parse(a.stamp)-Date.parse(b.stamp)||a.id-b.id);
  begin();await text('和你',{size:34,bold:true});await text('练习与茜茜的日记',{size:16,color:'#667566'});y+=14;
  if(ordered.length)await text(day(ordered[0].stamp)+' — '+day(ordered.at(-1).stamp),{size:14,color:'#667566'});
  let previousDay='';
  for(let i=0;i<ordered.length;i++){
    const entry=ordered[i];progress('正在整理 '+(i+1)+' / '+ordered.length+' 篇…');
    const date=day(entry.stamp);await need(entry.photo&&entry.photo_at===0?550:160);
    if(date!==previousDay){y+=22;await text(date,{size:22,bold:true});previousDay=date}
    y+=8;await text(clock(entry.stamp)+' · '+author(entry.author),{size:14,color:'#667566'});y+=6;
    if(entry.photo){
      const position=Math.max(0,Math.min(entry.body.length,entry.photo_at??entry.body.length));
      const before=entry.body.slice(0,position),after=entry.body.slice(position);
      if(before.trim())await text(before);await picture(entry.photo);if(after.trim())await text(after);
    }else if(entry.body)await text(entry.body);
    if(entry.audio_path||entry.audio){y+=8;await text('[语音 · '+entry.audio_seconds+' 秒，请在网站播放]',{size:16,color:'#49634c'})}
    for(const add of data.additions.filter(n=>n.entry===entry.id).sort((a,b)=>Date.parse(a.stamp)-Date.parse(b.stamp)||a.id-b.id)){
      y+=12;await text('补记 · '+day(add.stamp)+' '+clock(add.stamp),{size:13,color:'#667566'});await text(add.body);
    }
    const groups=new Map();
    for(const n of data.notes.filter(n=>n.entry===entry.id)){const key=n.target==='photo'?'photo:'+(n.photo_at??0):n.start+':'+n.end;if(!groups.has(key))groups.set(key,[]);groups.get(key).push(n)}
    if(groups.size){y+=18;await need(80);await text('批注与对话',{size:15,bold:true,color:'#49634c'})}
    for(const notes of [...groups.values()].sort((a,b)=>(a[0].target==='photo')!==(b[0].target==='photo')?(a[0].target==='photo'?1:-1):a[0].start-b[0].start)){
      y+=8;await text('回应：'+(notes[0].target==='photo'?'照片':entry.body.slice(notes[0].start,notes[0].end)||'这条语音'),{size:15,color:'#526d54',indent:12});
      for(const n of notes.sort((a,b)=>Date.parse(a.stamp)-Date.parse(b.stamp)||a.id-b.id)){
        await need(70);await text(author(n.author)+' · '+day(n.stamp)+' '+clock(n.stamp),{size:12,color:'#758071',indent:12});
        if(n.body)await text(n.body,{size:15,indent:12});if(n.audio_path||n.audio)await text('[语音 · '+n.audio_seconds+' 秒，请在网站播放]',{size:14,indent:12,color:'#667566'});y+=7;
      }
    }
    y+=18;await need(12);g.strokeStyle='#d9e1d5';g.beginPath();g.moveTo(M,y);g.lineTo(W-M,y);g.stroke();y+=15;
  }
  await flush();return new Blob([await pdf.save()],{type:'application/pdf'});
}
async function exportPdf(){
  if(exportingPdf)return;
  exportingPdf=true;
  const progress=value=>{if($('exportStatus'))$('exportStatus').textContent=value};
  progress('正在读取日记与照片…');
  try{
    const data=await api('/export'),blob=await makeDiaryPdf(data,progress);
    downloadFile(blob,'和你-日记册-'+new Date().toLocaleDateString('sv-SE')+'.pdf');
    progress('PDF 已生成，请在浏览器下载中查看。');notify('PDF 已生成');
  }catch(error){progress('导出失败，可重试。');throw error}
  finally{exportingPdf=false}
}
async function act(action){
  const [key,x,y,z]=action.split(':');
  switch(key){
    case 'moreReplies':{const box=$('moreReplies'),toggle=$('home').querySelector('[data-action=moreReplies]');box.hidden=!box.hidden;toggle.textContent=box.hidden?'更多 ›':'收起';toggle.setAttribute('aria-expanded',String(!box.hidden));return}
    case 'moreDates':visibleMonths+=3;return home();
    case 'settings':return settings();
    case 'home':return home();
    case 'exportPdf':return exportPdf();
    case 'export':{
      if(!window.cloudApi){location.assign('/export');return}
      const result=await api('/export'),url=URL.createObjectURL(new Blob([JSON.stringify(result)],{type:'application/json'}));
      const link=document.createElement('a');link.href=url;link.download='journal-backup.json';link.click();setTimeout(()=>URL.revokeObjectURL(url),30000);return
    }
    case 'logout':await api('/logout',{});replyDrafts.clear();return login();
    case 'compose':if($('compose')&&!$('compose').hidden)return;return compose();
    case 'publish':return saveAction('compose','composeFeedback',progress=>activeCompose.publish(progress));
    case 'drafts':return drafts();
    case 'saveEntryDraft':return saveAction('compose','composeFeedback',progress=>activeCompose.saveCloud(progress),'saveEntryDraft');
    case 'saveReplyDraft':return saveAction('thread','replyStatus',async progress=>{
      const [start,end]=offsets,key=replyKey(),body=$('reply').value.trim(),voice=window.diaryVoice.payload();
      if(!body&&!voice)throw Error('先写点内容或录一段语音');
      const meta=attempt();
      const result=await api('/drafts',{kind:'note',entry:record.id,start,end,body,
        ...(photoThread?{target:'photo',photo_at:record.photo_at??0}:{}),...(voice||{}),
        clientId:meta.clientId,stamp:meta.stamp,...(activeReplyDraft?{draftId:activeReplyDraft}:{})},progress);
      activeReplyDraft=result.draft.id;
      await window.diaryVoice.clear().catch(()=>{});
      replyDrafts.delete(key);try{localStorage.removeItem('reply-'+key)}catch{}
      $('reply').value='';$('reply').style.height='auto';
      const status=$('replyStatus');status.hidden=false;status.dataset.state='success';status.textContent='云端草稿已保存';
    },'saveReplyDraft');
    case 'resumeDraft':case 'rerecordDraft':{
      const d=(await api('/drafts')).drafts.find(v=>v.id===Number(x));
      if(!d)throw Error('草稿不存在');
      const restore={...d,audio:await mediaToData(d.audio),photo:await mediaToData(d.photo)};
      if(d.kind==='entry'){
        await compose(restore);
        if(key==='rerecordDraft')$('compose')?.querySelector('.voice-record')?.click();
        return;
      }
      const data=await api('/entries/'+d.entry);
      record=data.entry;notes=data.notes;recentOrigin=false;readerParent='home';
      const opened=d.target==='photo'?await thread(0,0,false,false,true,restore):await thread(d.start,d.end,false,false,false,restore);
      if(key==='rerecordDraft')$('thread')?.querySelector('.voice-record')?.click();
      return opened;
    }
    case 'publishDraft':{
      const d=(await api('/drafts')).drafts.find(v=>v.id===Number(x));
      if(!d)throw Error('草稿不存在');
      return saveAction('drafts','draftsFeedback',async progress=>{
        const meta=draftAttempts.get(d.id)||attempt();draftAttempts.set(d.id,meta);
        const audio=await mediaToData(d.audio),photo=await mediaToData(d.photo);
        const body=d.body||'';
        if(d.kind==='entry'){
          await api('/entries',{body,photo,photoAt:d.photo_position??body.length,...(audio?{audio,audio_seconds:d.audio_seconds}:{}),
            clientId:meta.clientId,stamp:meta.stamp,draftId:d.id},progress);
        }else{
          await api('/notes',{entry:d.entry,start:d.start,end:d.end,body,...(d.target==='photo'?{target:'photo',photo_at:d.photo_at}:{}),
            ...(audio?{audio,audio_seconds:d.audio_seconds}:{}),clientId:meta.clientId,stamp:meta.stamp,draftId:d.id},progress);
        }
        draftAttempts.delete(d.id);
        notify('草稿已发布');return drafts();
      },'publishDraft:'+d.id);
    }
    case 'deleteDraft':await api('/drafts/delete',{id:Number(x)});return drafts();
    case 'date':return openDate(Number(x));
    case 'quickReply':{
      const version=++requestVersion,data=await api('/entries/'+Number(x));
      if(version!==requestVersion||$('datePage').hidden)return;
      record=data.entry;notes=data.notes;recentOrigin=false;readerParent='datePage';
      return thread(0,record.body.length,false,true)
    }
    case 'quickRead':return read(record.id);
    case 'dayRead':readerParent='datePage';return read(Number(x));
    case 'readerBack':return readerParent==='datePage'?show('datePage'):home();
    case 'adjacent':return read(Number(x));
    case 'read':readerParent='home';return read(Number(x));
    case 'recent':readerParent='home';if(await read(Number(x))){recentOrigin=true;if(y==='photo')thread(0,0,false,false,true);else thread(Number(y),Number(z),false)}return;
    case 'bubble':return thread(Number(x),Number(y),false);
    case 'entryReply':return thread(0,record.body.length,false);
    case 'photoReply':return thread(0,0,false,false,true);
    case 'reader':{
      const wasPhoto=photoThread;photoThread=false;show(readingPanel);
      if(wasPhoto)requestAnimationFrame(()=>document.querySelector('#reader .inline-photo')?.scrollIntoView({block:'center'}));
      else if(recentOrigin){recentOrigin=false;document.querySelector('[data-action="bubble:'+offsets.join(':')+'"]').scrollIntoView({block:'center'})}
      return;
    }
    case 'selection':return selection();
    case 'list':return list();
    case 'thread':return thread(Number(x),Number(y),true);
    case 'backThread':{
      const wasPhoto=photoThread;if(wasPhoto)photoThread=false;
      const result=dayThread?show('datePage'):recentOrigin?home():fromList?list():show(readingPanel);
      if(wasPhoto)requestAnimationFrame(()=>document.querySelector('#reader .inline-photo')?.scrollIntoView({block:'center'}));
      return result;
    }
    case 'send':return saveAction('thread','replyStatus',async progress=>{
      const [start,end]=offsets,key=replyKey(),body=$('reply').value.trim();
      const voice=window.diaryVoice.payload();
      if(!body&&!voice)throw Error('先写点内容或录一段语音');
      const cached=storedReply(key),meta=cached.body.trim()===body&&cached.attempt?cached.attempt:attempt();
      storeReply(key,{body:$('reply').value,attempt:meta});
      const result=await api('/notes',{entry:record.id,start,end,body,...(photoThread?{target:'photo',photo_at:record.photo_at??0}:{}),...(voice||{}),...(activeReplyDraft?{draftId:activeReplyDraft}:{}),...meta},progress);
      activeReplyDraft=null;
      await window.diaryVoice.clear().catch(()=>{});
      replyDrafts.delete(key);try{localStorage.removeItem('reply-'+key)}catch{}
      $('reply').value='';$('reply').style.height='auto';
      if(result.note&&!notes.some(n=>n.id===result.note.id))notes.push(result.note);
      if(!result.note){try{notes=(await api('/entries/'+record.id)).notes}catch{}}
      messages();if(!dayThread){const scroll=$('reader').querySelector('.scroll'),top=scroll.scrollTop;updateMarks();scroll.scrollTop=top}
      const status=$('replyStatus');status.hidden=false;status.dataset.state='success';status.textContent='已发送';
    });
    case 'add':page('add',header(button('取消','reader'),'补记',button('保存','saveAdd',true))+'<div class="body"><textarea id="addition" maxlength="50000" placeholder="后来想补充的事…"></textarea></div>');return;
    case 'saveAdd':await api('/additions',{entry:record.id,body:$('addition').value});return read(record.id);
  }
}
document.addEventListener('keydown',ev=>{if(ev.key==='Escape'&&$('thread')&&!$('thread').hidden){ev.preventDefault();act('backThread')}});
app.addEventListener('pointerdown',ev=>{if(ev.target.closest('[data-action=selection]'))ev.preventDefault()});
app.addEventListener('click',async ev=>{const b=ev.target.closest('[data-action]');if(!b)return;b.disabled=true;try{await act(b.dataset.action)}catch(err){notify(err.message)}finally{b.disabled=b.dataset.action==='send'&&(!$('reply')?.value.trim()&&!window.diaryVoice?.payload())}});
home().catch(err=>{if(!$('login'))notify(err.message)});


function refreshVisibleHome(){if(me && !document.hidden && $('home') && !$('home').hidden)home(true).catch(()=>{})}
document.addEventListener('visibilitychange',refreshVisibleHome);
window.addEventListener('focus',refreshVisibleHome);
setInterval(refreshVisibleHome,30000);

let fullViewport=0;
function updateViewport(){
  const viewport=window.visualViewport;
  if(!viewport||viewport.scale!==1)return;
  const typing=['INPUT','TEXTAREA'].includes(document.activeElement?.tagName);
  if(!typing)fullViewport=viewport.height;else fullViewport=Math.max(fullViewport,window.innerHeight);
  document.documentElement.style.setProperty('--viewport-height',viewport.height+'px');
  document.documentElement.style.setProperty('--viewport-top',viewport.offsetTop+'px');
  app.classList.toggle('keyboard-open',typing&&fullViewport-viewport.height>120);
}
window.visualViewport?.addEventListener('resize',updateViewport);
window.visualViewport?.addEventListener('scroll',updateViewport);
document.addEventListener('focusin',updateViewport);
document.addEventListener('focusout',()=>setTimeout(updateViewport,0));
window.addEventListener('orientationchange',()=>{fullViewport=0;setTimeout(updateViewport,150)});
updateViewport();


app.addEventListener('voiceerror',event=>notify(event.detail));
