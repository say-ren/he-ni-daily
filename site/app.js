'use strict';
const app=document.querySelector('#app');
const $=id=>document.getElementById(id);
const esc=value=>String(value??'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
const clock=stamp=>new Date(stamp).toLocaleTimeString('zh-CN',{hour:'2-digit',minute:'2-digit',hour12:false});
const day=stamp=>new Date(stamp).toLocaleDateString('zh-CN',{year:'numeric',month:'long',day:'numeric'});
let me,record,notes,offsets,requestVersion=0,noticeTimer,voiceEnabled=false,entryVoiceEnabled=false,photoNotesReady=false,blockNotesReady=false,segmentsReady=false,unreadReady=false;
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
function page(id,html){window.voicePlayer?.pauseAll();let panel=$(id);if(!panel){panel=document.createElement('section');panel.id=id;app.append(panel)}panel.innerHTML=html+(me&&['home','activityPage','datePage','reader','compose','settings'].includes(id)?bottomNav(id):'');show(id)}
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
    '<div class="settings-group data-group"><h2>保存这本日记</h2><p class="settings-intro">随时下载一份留在自己手里</p><button class="setting-action" data-action="exportPdf"><span class="setting-action-copy"><b>导出 PDF</b><small>适合阅读和留存的图文日记册</small></span><span aria-hidden="true">›</span></button><button class="setting-action" data-action="export"><span class="setting-action-copy"><b>下载完整备份</b><small>包含文字、照片、语音和留言</small></span><span aria-hidden="true">›</span></button><p id="exportStatus" class="export-status" role="status"></p></div>'+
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
let homeSnapshot='',archive=[],dayCache=new Map(),visibleMonths=3,activityCache=[];
const dayBounds=stamp=>{const d=new Date(stamp),start=new Date(d.getFullYear(),d.getMonth(),d.getDate());return [start.toISOString(),new Date(start.getTime()+86400000).toISOString()]};
const boundsQuery=stamp=>{const [from,to]=dayBounds(stamp);return '?from='+encodeURIComponent(from)+'&to='+encodeURIComponent(to)};
const replyDrafts=new Map();
function hasDraft(){return window.diaryDrafts.exists(draftKey())||window.diaryDrafts.exists('voice-entry-'+me)}
const dateKeyOf=stamp=>{const d=new Date(stamp);return Number.isNaN(d.getTime())?null:d.toLocaleDateString('sv-SE')};
const unicodeLength=text=>Array.from(String(text??'').replace(/[\r\n]/g,'')).length;
// 唯一的内容顺序来源：segments 数组（编辑页创作顺序）。文字只按媒体位置切片，换行不拆块。
function contentBlocks(row){
  if(Array.isArray(row.blocks)&&row.blocks.length)return row.blocks.map(b=>
    b.kind==='text'?{type:'text',value:b.preview,long:!!b.truncated,start:b.start,end:b.end}:
    b.kind==='photo'?{type:'photo'}:{type:'voice',index:Number(b.index)||0,seconds:b.audio_seconds});
  const body=String(row.body??row.preview??''),clamp=p=>Math.max(0,Math.min(body.length,Number(p)||0));
  let parts=Array.isArray(row.segments)&&row.segments.length?row.segments:[];
  if(!parts.length){
    if(row.photo)parts.push({kind:'photo',position:clamp(row.photo_at??body.length)});
    if(row.audio_seconds||row.voice_segments?.length)parts.push({kind:'voice',position:body.length,index:0,audio_seconds:row.audio_seconds});
    parts.sort((a,b)=>(Number(a.position)||0)-(Number(b.position)||0));
  }
  const blocks=[];let cursor=0;
  const text=value=>{if(value&&value.trim())blocks.push({type:'text',value,start:cursor,end:cursor+value.length})};
  for(const s of parts){
    const pos=clamp(s?.position);
    if(pos>cursor){text(body.slice(cursor,pos));cursor=pos}
    if(s?.kind==='photo')blocks.push({type:'photo'});
    else if(s?.kind==='voice')blocks.push({type:'voice',index:Number(s.index)||0,seconds:s.audio_seconds});
  }
  if(cursor<body.length)text(body.slice(cursor));
  return blocks;
}
// 把一处批注目标映射到它对应的内容块，气泡紧贴该块，不与进入原文的热区重叠。
function threadBlocks(row,blocks){
  const voiceAt=blocks.findIndex(b=>b.type==='voice'),photoAt=blocks.findIndex(b=>b.type==='photo');
  const whole=row.body!==undefined?String(row.body).length:Math.max(0,...blocks.filter(b=>b.type==='text').map(b=>b.end||0));
  return (row.threads||[]).map(t=>{
    const voiceOnly=t.target==='text'&&t.start===0&&t.end===0;
    const wholeEntry=t.target==='text'&&t.start===0&&(t.end===whole||t.end===0&&voiceAt<0);
    let at=-1;
    if(t.target==='photo')at=photoAt;
    else if(voiceOnly)at=voiceAt>=0?voiceAt:-1;
    else if(t.target==='text'&&!wholeEntry)at=blocks.findIndex(b=>b.type==='text'&&t.start<b.end&&t.end>b.start);
    return {...t,at,voiceOnly,wholeEntry};
  });
}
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
  blockNotesReady=feed.blockNotesReady===true;
  segmentsReady=feed.segmentsReady===true;
  unreadReady=false; // 互动按发生时间展示，不维护已读提示。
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
  const activity=new Map((feed.activity||[]).map(v=>[v.date,v]));
  const other=nameOf(me==='A'?'B':'A');
  activityCache=feed.activityItems||[];
  const todayKey=dateKeyOf(new Date()),todayItems=activityCache.filter(v=>dateKeyOf(v.stamp)===todayKey);
  const written=todayItems.filter(v=>v.kind==='entry').length,replied=todayItems.length-written;
  const todaySummary=written||replied?other+'写下 '+written+' 篇 · 留言 '+replied+' 条':'今天还没有新记录';
  const activityPanel='<button class="activity-panel" data-action="activityOpen"><span><b>今日动态</b><small>'+esc(todaySummary)+'</small></span><span class="activity-open">去看看 ›</span></button>';
  const days=visible.map(({label,items,stamp})=>{
    const ym=monthOf(stamp);
    const title=ym===month?'':'<h3 class="month">'+ym+'</h3>';month=ym;
    const weekday=stamp.toLocaleDateString('zh-CN',{weekday:'long'});
    const act=activity.get(dateKeyOf(stamp));
    const parts=[];if(act?.entries)parts.push(other+'写下 '+act.entries+' 篇');if(act?.notes)parts.push(other+'留言 '+act.notes+' 条');
    const summary='<small class="date-activity">'+esc(parts.length?parts.join(' · '):other+'什么都没留下')+'</small>';
    return title+'<button class="date-link" data-action="date:'+items[0].id+'"><strong>'+String(stamp.getDate()).padStart(2,'0')+'</strong><span class="date-main">'+weekday+'</span>'+summary+'<i aria-hidden="true">›</i></button>'
  }).join('');
  const more=dateItems.length>visible.length?'<button class="date-more" data-action="moreDates">加载更早的日期</button>':'';
  page('home',header('','和你','<small class="account-name">'+nameOf(me)+'</small>')+'<div class="scroll home-scroll"><div class="home-title"><h2>日记</h2><span>今天轮到'+nameOf(turn)+'写</span></div>'+activityPanel+'<div class="archive-head"><b>日期归档</b></div>'+ (days||'<p class="empty">还没有写过内容</p>')+more+'</div>');
  const sc=$('home').querySelector('.scroll');
  sc.scrollTop=top;
}
function activityPage(){
  const grouped=new Map();
  const other=nameOf(me==='A'?'B':'A');
  for(const item of activityCache){const key=dateKeyOf(item.stamp);if(!grouped.has(key))grouped.set(key,[]);grouped.get(key).push(item)}
  const today=dateKeyOf(new Date());
  const days=[...grouped].map(([key,items])=>{
    const stamp=new Date(items[0].stamp);
    const title=key===today?'今天':stamp.toLocaleDateString('zh-CN',{
      ...(stamp.getFullYear()===new Date().getFullYear()?{}:{year:'numeric'}),month:'long',day:'numeric'
    });
    const entries=items.filter(v=>v.kind==='entry').length,notes=items.length-entries;
    const counts=[entries?'写下 '+entries+' 篇':'',notes?'留言 '+notes+' 条':''].filter(Boolean).join(' · ');
    return '<div class="activity-day"><div class="activity-day-head"><h2>'+esc(title)+'</h2><span>'+counts+'</span></div>'+
      items.map(v=>'<button class="activity-event" data-action="activity:'+v.kind+':'+v.id+':'+v.entry+'"><time>'+clock(v.stamp)+'</time><span>'+other+' '+(v.kind==='entry'?'写下一篇日记':'留下一条留言')+'</span><i aria-hidden="true">›</i></button>').join('')+'</div>'
  }).join('');
  page('activityPage',header(button('‹ 日记','home'),'动态')+'<div class="scroll activity-page-body">'+(days||'<p class="empty">还没有动态</p>')+'</div>');
}
let readerParent='home';
async function openDate(id){
  const version=++requestVersion;
  const selected=archive.find(v=>v.id===id);if(!selected)return;
  const data=await api('/date/'+id+boundsQuery(selected.stamp));
  if(version!==requestVersion)return;
  const label=day(selected.stamp),items=data.entries;
  dayCache.set(id,items);
  const entries=items.map(v=>{
    // 日期时间线与原文共用同一套有序内容块：文字、照片、语音不再按类型分组重排。
    const blocks=contentBlocks(v);
    const folded=blocks.length>3||blocks.some(b=>b.type==='text'&&b.long)||
      blocks.filter(b=>b.type==='text').reduce((sum,b)=>sum+unicodeLength(b.value),0)>100;
    const photoAt=blocks.findIndex(b=>b.type==='photo');
    const shown=folded?[0,1,photoAt].filter((at,i,all)=>at>=0&&at<blocks.length&&all.indexOf(at)===i)
      .sort((a,b)=>a-b):blocks.map((_,at)=>at);
    if(folded&&photoAt<0)shown.splice(0,shown.length,...blocks.slice(0,3).map((_,at)=>at));
    if(folded&&photoAt>=0&&shown.length<3){
      const next=blocks.findIndex((_,at)=>!shown.includes(at));if(next>=0)shown.push(next);
      shown.sort((a,b)=>a-b);
    }
    let previous=-1;
    const body=shown.map(at=>{
      const b=blocks[at],gap=at>previous+1?'<span class="timeline-omission">节选</span>':'';
      previous=at;
      if(b.type==='text'){
        return gap+'<div class="content-block text-block"><button class="block-copy '+(folded?'excerpt':'short')+'" data-action="dayRead:'+v.id+'">'+esc(b.value.trim())+'</button></div>';
      }
      if(b.type==='photo')return gap+'<div class="content-block photo-block-list">'+(v.photo?'<button class="entry-thumb" data-action="dayRead:'+v.id+'" aria-label="查看照片与全文"><img src="'+esc(v.photo)+'" alt="照片" loading="lazy"></button>':'')+'</div>';
      return gap+'<div class="content-block voice-block"><div class="entry-audio" data-entry="'+v.id+'" data-index="'+b.index+'"></div></div>';
    }).join('');
    const expand=folded?'<button class="expand-copy" data-action="dayRead:'+v.id+'">读完整篇 ›</button>':'';
    const badge='';
    const replies=v.reply_count?'<button class="entry-replies" data-action="dayRead:'+v.id+'" aria-label="打开原文，共 '+v.reply_count+' 条留言">'+v.reply_count+' 条留言 ›</button>':'';
    return '<article class="timeline-entry" data-entry="'+v.id+'"><button class="timeline-meta" data-action="dayRead:'+v.id+'"><span class="timeline-author">'+nameOf(v.author)+'</span><span class="timeline-meta-end"><time>'+clock(v.stamp)+'</time>'+badge+'</span></button><div class="timeline-card"><div class="timeline-blocks">'+body+'</div>'+(expand||replies?'<div class="timeline-tail">'+expand+replies+'</div>':'')+'</div></article>';
  }).join('');
  page('datePage',header(button('‹ 日期','home'),label)+'<div class="scroll day-entries">'+entries+'</div>');
  for(const box of $('datePage').querySelectorAll('.entry-audio')){
    const entry=items.find(v=>v.id===Number(box.dataset.entry));
    const index=Number(box.dataset.index||0);
    const part=entry.voice_segments?.find(s=>s.index===index)||{index,audio_seconds:entry.audio_seconds};
    box.append(window.voicePlayer.create({seconds:part.audio_seconds,label:nameOf(entry.author)+'的语音',
      load:async()=>(await api('/entry-voice/'+entry.id+'/'+index)).audio}));
  }
}
const draftKey=()=>'journal-draft-'+me;
let activeCompose=null;
function attempt(){return {clientId:crypto.randomUUID(),stamp:new Date().toISOString()}}
async function saveAction(panelId,statusId,task){
  const panel=$(panelId);if(!panel||panel.dataset.saving==='true')return;
  const controls=[...panel.querySelectorAll('button,input,textarea')].map(el=>({el,disabled:el.disabled,readOnly:el.readOnly}));
  panel.dataset.saving='true';
  for(const {el} of controls){if(el.tagName==='TEXTAREA'||el.type==='text')el.readOnly=true;else el.disabled=true}
  function status(message,state='busy'){
    const box=$(statusId);if(!box)return;box.hidden=false;box.dataset.state=state;box.replaceChildren(document.createTextNode(message));
    if(state==='error'){const retry=document.createElement('button');retry.textContent='重试';retry.dataset.action=panelId==='compose'?'publish':'send';box.append(retry)}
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
async function compose(){
  const version=++requestVersion,key=draftKey(),owner=me;
  const loaded=await window.diaryDrafts.read(key);
  if(version!==requestVersion||me!==owner)return;
  let legacy='';try{legacy=sessionStorage.getItem(key)||''}catch{}
  // 内容块按创作顺序排列：文字 / 照片 / 语音。旧的两段式草稿折算成同样的块。
  const old=loaded?.blocks?loaded.blocks:[
    ...(loaded?.before||legacy?[{type:'text',value:loaded?.before||legacy}]:[]),
    ...(loaded?.photo?[{type:'photo',src:loaded.photo}]:[]),
    ...(loaded?.after?[{type:'text',value:loaded.after}]:[])
  ];
  let blocks=old.filter(b=>b.type!=='recording').map(b=>({...b,id:b.id||crypto.randomUUID()}));
  if(!blocks.length)blocks=[{type:'text',value:'',id:crypto.randomUUID()}];
  const multiVoice=segmentsReady===true;
  // 上次录音未确认就离开页面时，语音仍在原有本机草稿槽里，先并入编辑页。
  if(entryVoiceEnabled){
    const probe=document.createElement('div');
    await window.diaryVoice.mount('entry-'+owner,probe,()=>{},()=>{});
    const pending=window.diaryVoice.payload();
    if(pending)blocks.push({type:'voice',audio:pending.audio,audio_seconds:pending.audio_seconds,id:crypto.randomUUID()});
    await window.diaryVoice.clear();
  }
  let draft={attempt:loaded?.attempt||null},timer,revision=0;
  page('compose',header(button('‹ 返回','home'),'写一页',button('发表','publish',true))+
    '<div id="composeFeedback" class="save-feedback" role="status" hidden></div><div class="scroll paper"><small>'+day(new Date())+'　·　'+nameOf(me)+'</small><div id="composeBlocks" class="compose-blocks"></div></div><footer class="tools"><button id="pickPhoto">'+icon('photo')+'<span>添加照片</span></button><button id="addVoice">'+icon('mic')+'<span>录一段语音</span></button><input id="file" hidden type="file" accept="image/*"><small id="saved" role="status"></small></footer>');
  const picker=$('file'),panel=$('compose'),saved=$('saved'),submit=panel.querySelector('[data-action=publish]');
  const resize=t=>{t.style.height='auto';t.style.height=Math.max(58,t.scrollHeight)+'px'};
  const hasContent=()=>blocks.some(b=>b.type==='text'?!!b.value.trim():b.type==='photo'?!!b.src:b.type==='voice'?!!b.audio:true);
  function adjustPublish(){submit.disabled=!hasContent()||!!window.diaryVoice?.busy()}
  function snapshot(){return {blocks:blocks.filter(b=>b.type!=='recording').map(({type,value,src,audio,audio_seconds,id})=>({type,value,src,audio,audio_seconds,id})),attempt:draft.attempt}}
  async function persist(){
    clearTimeout(timer);const current=revision,value=snapshot();
    try{await window.diaryDrafts.write(key,value);if(revision===current)saved.textContent='草稿已保存到本机'}
    catch(error){saved.textContent='本机空间不足，草稿暂未保存';throw error}
  }
  function changed(){
    revision++;draft.attempt=null;panel.querySelector('#composeFeedback').hidden=true;saved.textContent='正在保存草稿…';
    adjustPublish();clearTimeout(timer);timer=setTimeout(()=>persist().catch(()=>{}),250);
  }
  function beginRecording(index){
    if(!entryVoiceEnabled||window.diaryVoice.busy()||panel.dataset.saving==='true')return;
    if(!multiVoice&&blocks.some((b,i)=>b.type==='voice'&&i!==index))return;
    window.voicePlayer.pauseAll();
    const fresh={type:'recording',id:crypto.randomUUID()};
    if(index>=blocks.length)blocks.push(fresh);else blocks[index]=fresh;
    draw();changed();
  }
  function commitVoice(index){
    const voice=window.diaryVoice.payload();
    if(!voice||blocks[index]?.type!=='recording')return;
    blocks[index]={type:'voice',audio:voice.audio,audio_seconds:voice.audio_seconds,id:crypto.randomUUID()};
    window.diaryVoice.clear().catch(()=>{});
    if(!blocks.some((b,i)=>i>index&&b.type==='text'))blocks.push({type:'text',value:'',id:crypto.randomUUID()});
    draw();changed();persist().catch(()=>{});
  }
  function renderBlocks(){
    const holder=$('composeBlocks');if(!holder)return;
    holder.replaceChildren();
    blocks.forEach((b,index)=>{
      if(b.type==='text'){
        const t=document.createElement('textarea');t.className='block-text';t.maxLength=50000;t.rows=1;t.value=b.value;
        t.dataset.block=String(index);t.setAttribute('aria-label','正文片段 '+(index+1));t.placeholder=index?'接着写…':'今天想记点什么？';
        t.oninput=()=>{b.value=t.value;resize(t);changed()};holder.append(t);resize(t);return;
      }
      if(b.type==='photo'){
        const fig=document.createElement('figure');fig.className='block-photo';fig.dataset.block=String(index);
        const img=document.createElement('img');img.src=b.src;img.alt='待发表照片';
        const rm=document.createElement('button');rm.type='button';rm.innerHTML=icon('close');rm.setAttribute('aria-label','移除照片');
        rm.onclick=()=>{blocks.splice(index,1);draw();changed();persist().catch(()=>{})};
        fig.append(img,rm);holder.append(fig);return;
      }
      if(b.type==='voice'){
        const box=document.createElement('div');box.className='block-voice';box.dataset.block=String(index);
        const slot=document.createElement('div');slot.className='voice-slot';
        slot.append(window.voicePlayer.create({src:b.audio,seconds:b.audio_seconds,label:'编辑页语音'}));
        const actions=document.createElement('div');actions.className='block-actions';
        const again=document.createElement('button');again.type='button';again.textContent='重录';again.onclick=()=>beginRecording(index);
        const remove=document.createElement('button');remove.type='button';remove.textContent='移除';
        remove.onclick=()=>{window.voicePlayer.pauseAll();blocks.splice(index,1);draw();changed();persist().catch(()=>{})};
        actions.append(again,remove);box.append(slot,actions);holder.append(box);return;
      }
      if(b.type==='recording'){
        const box=document.createElement('div');box.className='voice-recorder';box.dataset.block=String(index);holder.append(box);
        window.diaryVoice.mount('entry-'+owner,box,()=>commitVoice(index),adjustPublish)
          .then(()=>{if(blocks[index]?.type==='recording')box.querySelector('.voice-record')?.click()}).catch(()=>{});
      }
    });
  }
  function draw(){
    renderBlocks();
    const voices=blocks.filter(b=>b.type==='voice').length;
    $('addVoice').hidden=!entryVoiceEnabled||(!multiVoice&&voices>0);
    $('addVoice').querySelector('span').textContent=voices?'再录一段':'录一段语音';
    $('pickPhoto').querySelector('span').textContent=blocks.some(b=>b.type==='photo')?'更换照片':'添加照片';
    adjustPublish();
  }
  function composePayload(){
    let body='',photo=null,photoAt=0;const segments=[],voices=[];
    for(const b of blocks){
      if(b.type==='text'){const v=b.value.trim();if(!v)continue;if(body)body+='\n';body+=v}
      else if(b.type==='photo'){photo=b.src;photoAt=body.length;segments.push({kind:'photo',position:body.length})}
      else if(b.type==='voice'){
        const part={kind:'voice',position:body.length,audio:b.audio,audio_seconds:b.audio_seconds};
        segments.push(part);voices.push(part);
      }
    }
    return {body,photo,photoAt,segments,voices};
  }
  draw();if(loaded?.blocks?.length||legacy)saved.textContent='已恢复本机草稿';
  activeCompose={key,panel,persist,async publish(progress){
    const {body,photo,photoAt,segments,voices}=composePayload();
    if(!body&&!voices.length)throw Error('先写点内容或录一段语音');
    if(body.length>50000)throw Error('内容超过 50000 字，请分成两篇');
    // 云端迁移未执行时退回旧的单段语音字段，照片仍用 photoAt，前端功能不会报错。
    const media=multiVoice&&segments.length?{segments}
      :voices.length?{audio:voices[0].audio,audio_seconds:voices[0].audio_seconds}:{};
    draft.attempt??=attempt();
    await persist().catch(()=>{});
    await api('/entries',{body,photo,photoAt,...media,...draft.attempt},progress);
    await window.diaryVoice.clear().catch(()=>{});
    clearTimeout(timer);activeCompose=null;await window.diaryDrafts.remove(key).catch(()=>{});
    // 清空已保存的编辑内容，防止离开页面时再次写回旧草稿。
    blocks=[{type:'text',value:'',id:crypto.randomUUID()}];draft={};
    try{await home();notify('已保存到日记')}catch{if($('home'))show('home');notify('日记已保存，稍后刷新列表即可')}
  }};
  $('pickPhoto').onclick=()=>picker.click();
  $('addVoice').onclick=()=>beginRecording(blocks.length);
  picker.onchange=async()=>{
    if(!picker.files.length)return;
    const buttons=[...panel.querySelectorAll('button')].map(b=>({b,disabled:b.disabled}));
    const texts=[...panel.querySelectorAll('textarea')];
    for(const {b} of buttons)b.disabled=true;for(const t of texts)t.readOnly=true;
    picker.disabled=true;saved.textContent='正在处理照片…';
    try{
      const bitmap=await createImageBitmap(picker.files[0]),scale=Math.min(1,1400/Math.max(bitmap.width,bitmap.height)),canvas=document.createElement('canvas');
      canvas.width=Math.max(1,Math.round(bitmap.width*scale));canvas.height=Math.max(1,Math.round(bitmap.height*scale));
      const g=canvas.getContext('2d');g.fillStyle='#fff';g.fillRect(0,0,canvas.width,canvas.height);g.drawImage(bitmap,0,0,canvas.width,canvas.height);bitmap.close();
      const src=canvas.toDataURL('image/jpeg',.8),at=blocks.findIndex(b=>b.type==='photo');
      if(at>=0)blocks[at].src=src;
      else{
        const active=Number(document.activeElement?.dataset?.block);
        const pos=Number.isInteger(active)&&active>=0?active+1:blocks.length;
        const at=Math.min(pos,blocks.length);
        blocks.splice(at,0,{type:'photo',src,id:crypto.randomUUID()});
        // 照片后留一个可继续写的文字块，创作顺序不会被打断。
        if(!blocks.some((b,i)=>i>at&&b.type==='text'))blocks.splice(at+1,0,{type:'text',value:'',id:crypto.randomUUID()});
      }
      draw();changed();await persist();
    }catch(error){notify(error.message||'照片读取失败，请重新选择')}
    finally{picker.disabled=false;picker.value='';for(const t of texts)t.readOnly=false;for(const {b,disabled} of buttons)b.disabled=disabled;adjustPublish()}
  };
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
const replyKey=()=>blockThreadKey?[me,record.id,'block',blockThreadKey].join(':'):photoThread?[me,record.id,'photo'].join(':'):[me,record.id,...offsets].join(':');
let photoThread=false,blockThreadKey=null;
async function read(id){
  const version=++requestVersion;
  const entryRow=archive.find(v=>v.id===id);
  const data=await api('/entries/'+id+(entryRow?boundsQuery(entryRow.stamp):''));if(version!==requestVersion)return;
  record=data.entry;notes=data.notes;
  const content='<article><div id="text"></div><div id="entryAudio"></div><button id="quoteAction" data-action="selection" hidden>给这句留言</button>'+data.additions.map(v=>'<hr><small>补记 · '+day(v.stamp)+'</small><p>'+esc(v.body)+'</p>').join('')+(me===record.author?button('＋ 补记','add'):'')+'</article>';
  const pageInfo=data.paging||{};
  const siblings=readerParent==='datePage'?(pageInfo.day||[]):[
    ...(pageInfo.newer?[pageInfo.newer]:[]),{id:record.id,stamp:record.stamp},...(pageInfo.older?[pageInfo.older]:[])
  ];
  const position=siblings.findIndex(v=>v.id===id);
  const neighbor=(v,label)=>v?button(label,'adjacent:'+v.id):'';
  const paging='<nav class="paging" aria-label="相邻记录">'+neighbor(siblings[position+1],'‹ 上一条')+neighbor(siblings[position-1],'下一条 ›')+'</nav>';
  const hasVoice=(record.segments||[]).some(s=>s.kind==='voice')||!!record.audio_seconds;
  const legacyCount=notes.filter(n=>(n.target||'text')==='text'&&n.start===0&&n.end===0).length;
  const actions=(record.body?button('给选中的话留言','selection'):hasVoice&&!blockNotesReady?button('给这段语音留言','entryReply'):'')+
    (legacyCount?button('整篇留言 · '+legacyCount,'legacyThread'):'');
  const controls=actions?'<footer>'+actions+'</footer>':'';
  page('reader',header(button(readerParent==='datePage'?'‹ 当天':readerParent==='activityPage'?'‹ 动态':'‹ 首页','readerBack'),'原文')+'<div class="scroll"><div class="intro">'+day(record.stamp)+' '+clock(record.stamp)+' · '+nameOf(record.author)+'</div>'+content+paging+'</div>'+controls);
  updateMarks();
  return true;
}
async function markEntrySeen(){
  if(!unreadReady||record.author===me||record.seen_at)return;
  const id=record.id;
  try{
    await api('/entries/seen',{id});
    if(record?.id!==id)return;
    record.seen_at=new Date().toISOString();
    refreshReplyCounts();
  }catch{ /* 写回失败时保留提示，下一次打开原文再试。 */ }
}
function noteGroups(){
  const groups=new Map();
  for(const n of notes){const target=n.target||'text',k=[target,n.start,n.end,n.photo_at??'',n.block_key??''].join(':');
    const g=groups.get(k)||{a:n.start,b:n.end,target,block_key:n.block_key??null,count:0,unread:0};
    g.count++;if(unreadReady&&n.author!==me&&!n.seen_at)g.unread++;groups.set(k,g)}
  return groups;
}
const blockKeyOf=b=>b.type==='text'?'text:'+b.start+':'+b.end:b.type==='photo'?'photo:0':'voice:'+b.index;
function blockNoteMark(key,count,unread=0){
  const mark=document.createElement('button');mark.className='block-note-mark'+(unread?' has-unread':'');mark.dataset.action='blockThread:'+key;
  mark.innerHTML=icon('chat')+'<span>'+(count||'+')+'</span>'+(unread?'<i class="unread-dot" aria-hidden="true"></i>':'');
  mark.setAttribute('aria-label',(count?'查看这块内容的 '+count+' 条留言':'给这块内容留言')+(unread?'，'+unread+' 条未读':''));
  return mark;
}
function textNoteMark(g){return '<button class="bubble'+(g.unread?' has-unread':'')+'" aria-label="查看这句的 '+g.count+' 条留言'+(g.unread?'，'+g.unread+' 条未读':'')+'" data-action="bubble:'+g.a+':'+g.b+'">'+icon('chat')+'<span>'+g.count+'</span>'+(g.unread?'<i class="unread-dot" aria-hidden="true"></i>':'')+'</button>'}
function updateMarks(){
  const groups=noteGroups();
  const root=$('text');root.replaceChildren();
  const legacy=$('reader').querySelector('[data-action=legacyThread]');
  if(legacy)legacy.classList.toggle('has-unread',notes.some(n=>unreadReady&&n.author!==me&&!n.seen_at&&(n.target||'text')==='text'&&n.start===0&&n.end===0));
  // 按发表时的顺序逐块绘制；正文选区继续使用原始 UTF-16 偏移。
  for(const b of contentBlocks(record)){
    if(b.type==='text'){
      const lines=[...record.body.slice(b.start,b.end).matchAll(/[^\n]+/g)];
      lines.forEach((m,i)=>{
        const a=b.start+m.index,end=a+m[0].length,active=[...groups.values()].filter(g=>g.target==='text'&&g.a<end&&g.b>a);
        const cuts=[...new Set([a,end,...active.flatMap(g=>[Math.max(a,g.a),Math.min(end,g.b)])])].sort((x,y)=>x-y);
        let html='';
        for(let j=1;j<cuts.length;j++){
          const x=cuts[j-1],y=cuts[j];
          html+='<span data-offset="'+x+'" class="'+(active.some(g=>g.a<y&&g.b>x)?'marked':'')+'">'+esc(record.body.slice(x,y))+'</span>';
          for(const g of active.filter(g=>g.b===y))html+=textNoteMark(g);
        }
        // 旧选区若恰好结束在换行符后，仍把入口留在上一段文字末尾。
        const nextStart=i+1<lines.length?b.start+lines[i+1].index:b.end;
        for(const g of active.filter(g=>g.b>end&&g.b<=nextStart))html+=textNoteMark(g);
        const p=document.createElement('p');p.innerHTML=html;
        if(i===lines.length-1&&blockNotesReady){
          const key=blockKeyOf(b),matching=[...groups.values()].filter(g=>g.target==='block'&&g.block_key===key);
          const count=matching.reduce((n,g)=>n+g.count,0),unread=matching.reduce((n,g)=>n+g.unread,0);
          if(count)p.append(blockNoteMark(key,count,unread));
        }
        root.append(p);
      });
      continue;
    }
    const s=b.type==='voice'?(record.segments||[]).find(part=>part.kind==='voice'&&part.index===b.index):null;
    let block;
    if(b.type==='photo'){
      if(!record.photo)continue;
      const photo=document.createElement('button');photo.className='inline-photo';photo.setAttribute('aria-label','查看大图');const img=new Image();img.src=record.photo;img.alt='记录照片';photo.append(img);
      photo.onclick=()=>{const dialog=document.createElement('dialog');dialog.className='lightbox';dialog.innerHTML='<button autofocus>关闭</button>';dialog.append(img.cloneNode());document.body.append(dialog);dialog.onclick=()=>dialog.close();dialog.onclose=()=>dialog.remove();dialog.showModal()};
      block=document.createElement('div');block.className='photo-block';
      const frame=document.createElement('div');frame.className='photo-note-frame';frame.append(photo);block.append(frame);
    }else if(b.type==='voice'){
      block=document.createElement('div');block.className='segment-audio';
      const load=s?.audio?null:async()=>(await api('/entry-voice/'+record.id+'/'+b.index)).audio;
      block.append(window.voicePlayer.create({src:s?.audio||undefined,seconds:s?.audio_seconds??b.seconds,
        label:nameOf(record.author)+'的第 '+(Number(b.index)+1)+' 段语音',...(load?{load}:{})}));
    }else continue;
    const key=blockKeyOf(b),matching=[...groups.values()].filter(g=>g.target==='block'&&g.block_key===key||b.type==='photo'&&g.target==='photo');
    const count=matching.reduce((n,g)=>n+g.count,0),unread=matching.reduce((n,g)=>n+g.unread,0);
    if(blockNotesReady||b.type==='photo'&&photoNotesReady){
      const mark=blockNoteMark(key,count,unread);
      if(!blockNotesReady)mark.dataset.action='photoReply';
      if(b.type==='photo')block.querySelector('.photo-note-frame').append(mark);
      else block.append(mark);
    }
    root.append(block);
  }
  // 历史选区可能结束在换行或媒体边界；把没有行内标识的留言贴到最近的前一段。
  const paragraphs=[...root.querySelectorAll('p')];
  for(const g of groups.values()){
    if(g.target!=='text'||g.b===0||root.querySelector('[data-action="bubble:'+g.a+':'+g.b+'"]'))continue;
    const previous=paragraphs.filter(p=>{
      const last=[...p.querySelectorAll('[data-offset]')].at(-1);
      return last&&Number(last.dataset.offset)+last.textContent.length<=g.b;
    }).at(-1)||paragraphs[0];
    if(!previous)continue;
    const mark=document.createElement('button');mark.className='bubble'+(g.unread?' has-unread':'');mark.dataset.action='bubble:'+g.a+':'+g.b;
    mark.setAttribute('aria-label','查看这句的 '+g.count+' 条留言'+(g.unread?'，'+g.unread+' 条未读':''));mark.innerHTML=icon('chat')+'<span>'+g.count+'</span>'+(g.unread?'<i class="unread-dot" aria-hidden="true"></i>':'');
    previous.append(mark);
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
  const q=selectedQuote();if(!q)return notify('长按或拖选想留言的文字');
  $('quoteAction').hidden=true;getSelection().removeAllRanges();thread(q.a,q.b,false)
}
function blockLabel(key){
  if(key==='photo:0')return '这张照片';
  if(key?.startsWith('voice:'))return '第 '+(Number(key.split(':')[1])+1)+' 段语音';
  const parts=key?.split(':');return parts?.[0]==='text'?record.body.slice(Number(parts[1]),Number(parts[2])):'这块内容';
}
function blockPreview(key){const chars=Array.from(blockLabel(key));return chars.slice(0,120).join('')+(chars.length>120?'…':'')}
function thread(a,b,photo=false,blockKey=null){
  photoThread=photo;blockThreadKey=blockKey;offsets=[a,b];
  // 对话面板只聚焦一个目标：照片显示缩略图、语音显示对应语音条与准确时长、整篇显示简短上下文。
  const voicePart=(record.segments||[]).find(s=>s.kind==='voice'&&(!blockKey||s.index===Number(blockKey.split(':')[1])));
  const voiceQuote=blockKey?.startsWith('voice:')||!blockKey&&!photo&&a===0&&b===0&&!!voicePart,
        wholeQuote=!blockKey&&!photo&&a===0&&b===record.body.length;
  const quoteLabel=photo||blockKey==='photo:0'?'这张照片':voiceQuote?'这段语音':wholeQuote?'这篇日记':'这句话';
  const quoteContent=photo||blockKey==='photo:0'?'<img src="'+esc(record.photo)+'" alt="留言所指的照片">'
    :voiceQuote?'<div id="quoteVoice"></div>'
    :'<span class="quote-copy">'+esc(blockKey?blockPreview(blockKey):wholeQuote?record.body:
      record.body.slice(a,b)||('语音 · '+(voicePart?.audio_seconds||record.audio_seconds||0)+' 秒'))+'</span>';
  const quote='<aside class="quote'+(photo||blockKey==='photo:0'?' photo-quote':voiceQuote?' voice-quote':'')+'"><span class="quote-label">写给'+quoteLabel+'</span>'+quoteContent+'</aside>';
  const composer='<div id="voiceComposer"></div><div id="replyStatus" class="save-feedback" role="status" hidden></div><footer><textarea id="reply" rows="1" placeholder="写一句话…" maxlength="4000" aria-label="留言内容"></textarea>'+button('发送','send',true)+'</footer>';
  page('thread',header(button('‹ 返回','backThread'),'留言')+'<div class="scroll thread-conversation" id="threadConversation">'+quote+'<div id="msgs"></div></div>'+composer);
  const sheet=$('thread'),underlay=$(readingPanel);underlay.hidden=false;underlay.inert=true;
  sheet.setAttribute('role','dialog');sheet.setAttribute('aria-label','留言');sheet.setAttribute('aria-modal','true');
  const shade=document.createElement('button');shade.className='sheet-shade';shade.dataset.action='backThread';shade.setAttribute('aria-label','收起留言');shade.tabIndex=-1; sheet.prepend(shade);
  sheet.tabIndex=-1;sheet.focus({preventScroll:true});
  const draftReplyKey=replyKey(),input=$('reply'),send=$('thread').querySelector('[data-action=send]');input.value=storedReply(replyKey()).body||'';
  function adjust(){send.disabled=(!input.value.trim()&&!window.diaryVoice?.payload())||window.diaryVoice?.busy();input.style.height='auto';input.style.height=Math.min(116,input.scrollHeight)+'px'}
  input.oninput=()=>{storeReply(replyKey(),{body:input.value});$('replyStatus').hidden=true;adjust()};
  input.onkeydown=e=>{if(!e.isComposing&&e.key==='Enter'&&(e.ctrlKey||e.metaKey)){e.preventDefault();if(!send.disabled)send.click()}};
  if(voiceEnabled)window.diaryVoice.mount(draftReplyKey,$('voiceComposer'),()=>{storeReply(draftReplyKey,{body:input.value});adjust()},adjust);
  else window.diaryVoice.leave();
  if(voiceQuote&&voicePart)$('quoteVoice').append(window.voicePlayer.create({src:voicePart.audio||undefined,seconds:voicePart.audio_seconds,
    label:nameOf(record.author)+'的语音',...(voicePart.audio?{}:{load:async()=>(await api('/entry-voice/'+record.id+'/'+voicePart.index)).audio})}));
  adjust();messages();markOpenConversationSeen();
}
function refreshReplyCounts(){
  const count=notes.length;
  const pending=unreadReady?notes.filter(n=>n.author!==me&&!n.seen_at).length:0;
  const entryUnread=unreadReady&&record.author!==me&&!record.seen_at;
  for(const list of dayCache.values()){const row=list.find(v=>v.id===record.id);if(row){row.reply_count=count;row.unread_count=pending;row.entry_unread=entryUnread}}
  const entry=document.querySelector('.timeline-entry[data-entry="'+record.id+'"]');
  const meta=entry?.querySelector('.timeline-meta-end');
  if(meta){
    meta.querySelector('.entry-unread-count')?.remove();
    const total=pending+(entryUnread?1:0);
    if(total){const badge=document.createElement('span');badge.className='unread-count entry-unread-count';badge.textContent=total>99?'99+':String(total);badge.setAttribute('aria-label',total+' 项未读');meta.append(badge)}
  }
  let link=entry?.querySelector('.entry-replies');
  if(entry&&!link&&count){
    let tail=entry.querySelector('.timeline-tail');
    if(!tail){tail=document.createElement('div');tail.className='timeline-tail';entry.querySelector('.timeline-card').append(tail)}
    link=document.createElement('button');link.className='entry-replies';link.dataset.action='dayRead:'+record.id;tail.append(link);
  }
  if(link){link.textContent=count+' 条留言 ›';link.setAttribute('aria-label','打开原文，共 '+count+' 条留言')}
}
function conversationNotes(){
  const [a,b]=offsets;
  return (blockThreadKey?notes.filter(n=>n.target==='block'&&n.block_key===blockThreadKey||blockThreadKey==='photo:0'&&n.target==='photo'):photoThread?notes.filter(n=>n.target==='photo'):notes.filter(n=>(n.target||'text')==='text'&&n.start===a&&n.end===b)).slice().sort((x,y)=>Date.parse(x.stamp)-Date.parse(y.stamp)||x.id-y.id);
}
async function markOpenConversationSeen(){
  if(!unreadReady)return;
  const entryId=record.id,unread=conversationNotes().filter(n=>n.author!==me&&!n.seen_at),ids=unread.map(n=>n.id);
  if(!ids.length)return;
  try{
    await api('/notes/seen',{ids});
    if(record?.id!==entryId)return;
    const now=new Date().toISOString();for(const note of notes)if(ids.includes(note.id))note.seen_at=now;
    const scroll=$('reader').querySelector('.scroll'),top=scroll.scrollTop;updateMarks();scroll.scrollTop=top;
    refreshReplyCounts();
  }catch{ /* 写回失败时保留未读提示，下一次打开再试。 */ }
}
function messages(){
  const conversation=conversationNotes();
  if($('reply'))$('reply').placeholder=conversation.length?'接着写…':'写一句话…';
  window.voicePlayer.pauseAll();
  $('msgs').innerHTML=conversation.length?conversation.map(n=>'<div class="msg '+(n.author===me?'mine':'theirs')+'"><small>'+nameOf(n.author)+' · '+shortDate(n.stamp)+' '+clock(n.stamp)+'</small>'+
    (n.body?'<div class="message-text">'+esc(n.body)+'</div>':'')+
    (n.audio||n.audio_path?'<div class="voice-slot" data-note="'+n.id+'"></div>':'')+'</div>').join(''):'<p class="empty">还没有留言</p>';
  for(const box of $('msgs').querySelectorAll('.voice-slot')){
    const note=conversation.find(n=>n.id===Number(box.dataset.note));
    box.append(window.voicePlayer.create({src:note.audio,seconds:note.audio_seconds,label:nameOf(note.author)+'的语音',
      ...(!note.audio&&note.audio_path?{load:async()=>(await api('/note-voice/'+note.id)).audio}:{})}));
  }
  refreshReplyCounts();
  requestAnimationFrame(()=>{if($('thread')&&!$('thread').hidden)$('threadConversation').scrollTop=$('threadConversation').scrollHeight});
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
    // 按片段数组的创作顺序输出，文字按 position 切片；旧日记由 photo/audio 折算兼容片段。
    const source=entry.body||'',parts=Array.isArray(entry.segments)&&entry.segments.length?entry.segments:[
      ...(entry.photo?[{kind:'photo',position:Math.max(0,Math.min(source.length,entry.photo_at??source.length))}]:[]),
      ...(entry.audio_path||entry.audio?[{kind:'voice',position:source.length,audio_seconds:entry.audio_seconds}]:[])
    ];
    let cursor=0;
    for(const s of parts){
      const pos=Math.max(cursor,Math.min(source.length,Number(s?.position)||0));
      if(pos>cursor&&source.slice(cursor,pos).trim())await text(source.slice(cursor,pos));
      if(s?.kind==='photo'&&entry.photo)await picture(entry.photo);
      else if(s?.kind==='voice'){y+=8;await text('[语音 · '+(s.audio_seconds??entry.audio_seconds)+' 秒，请在网站播放]',{size:16,color:'#49634c'})}
      cursor=pos;
    }
    if(cursor<source.length&&source.slice(cursor).trim())await text(source.slice(cursor));
    for(const add of data.additions.filter(n=>n.entry===entry.id).sort((a,b)=>Date.parse(a.stamp)-Date.parse(b.stamp)||a.id-b.id)){
      y+=12;await text('补记 · '+day(add.stamp)+' '+clock(add.stamp),{size:13,color:'#667566'});await text(add.body);
    }
    const groups=new Map();
    for(const n of data.notes.filter(n=>n.entry===entry.id)){const key=n.target==='block'?'block:'+n.block_key:n.target==='photo'?'photo:'+(n.photo_at??0):n.start+':'+n.end;if(!groups.has(key))groups.set(key,[]);groups.get(key).push(n)}
    if(groups.size){y+=18;await need(80);await text('留言',{size:15,bold:true,color:'#49634c'})}
    for(const notes of [...groups.values()].sort((a,b)=>(a[0].target==='photo')!==(b[0].target==='photo')?(a[0].target==='photo'?1:-1):a[0].start-b[0].start)){
      const target=notes[0],part=target.target==='block'?target.block_key==='photo:0'?'照片':target.block_key?.startsWith('voice:')?'第 '+(Number(target.block_key.split(':')[1])+1)+' 段语音':entry.body.slice(Number(target.block_key.split(':')[1]),Number(target.block_key.split(':')[2])):target.target==='photo'?'照片':entry.body.slice(target.start,target.end)||'整篇语音';
      y+=8;await text('写给：'+part,{size:15,color:'#526d54',indent:12});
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
async function act(action,source){
  const [key,x,y,z]=action.split(':');
  switch(key){
    case 'expandCopy':{
      // 只切换同一文字块的样式与按钮文案，不重建 DOM，滚动位置保持不变。
      const block=source?.closest('.text-block'),copy=block?.querySelector('.block-copy');if(!copy)return;
      const expanded=source.getAttribute('aria-expanded')==='true';
      copy.classList.toggle('excerpt',expanded);copy.classList.toggle('short',!expanded);
      source.setAttribute('aria-expanded',String(!expanded));source.textContent=expanded?'展开':'收起';return;
    }
    case 'moreDates':visibleMonths+=3;return home();
    case 'activityOpen':return activityPage();
    case 'activity':{
      readerParent='activityPage';await read(Number(z));
      if(x==='note'){
        const note=notes.find(v=>v.id===Number(y));
        if(note){if(note.target==='photo')thread(0,0,true);
          else if(note.target==='block')thread(0,0,false,note.block_key);
          else thread(note.start,note.end)}
      }
      return;
    }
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
    case 'date':return openDate(Number(x));
    case 'dayRead':readerParent='datePage';return read(Number(x));
    case 'readerBack':return readerParent==='datePage'?show('datePage'):readerParent==='activityPage'?show('activityPage'):home();
    case 'adjacent':return read(Number(x));
    case 'read':readerParent='home';return read(Number(x));
    case 'bubble':return thread(Number(x),Number(y));
    case 'entryReply':return thread(0,record.body.length);
    case 'legacyThread':return thread(0,0);
    case 'photoReply':return thread(0,0,true);
    case 'blockThread':return thread(0,0,false,[x,y,z].filter(v=>v!==undefined).join(':'));
    case 'reader':{
      const wasPhoto=photoThread;photoThread=false;blockThreadKey=null;show(readingPanel);
      if(wasPhoto)requestAnimationFrame(()=>document.querySelector('#reader .inline-photo')?.scrollIntoView({block:'center'}));
      return;
    }
    case 'selection':return selection();
    case 'backThread':return show(readingPanel);
    case 'send':return saveAction('thread','replyStatus',async progress=>{
      const [start,end]=offsets,key=replyKey(),body=$('reply').value.trim();
      const voice=window.diaryVoice.payload();
      if(!body&&!voice)throw Error('先写点内容或录一段语音');
      const cached=storedReply(key),meta=cached.body.trim()===body&&cached.attempt?cached.attempt:attempt();
      storeReply(key,{body:$('reply').value,attempt:meta});
      const result=await api('/notes',{entry:record.id,start,end,body,...(blockThreadKey?{target:'block',block_key:blockThreadKey}:photoThread?{target:'photo',photo_at:record.photo_at??0}:{}),...(voice||{}),...meta},progress);
      await window.diaryVoice.clear().catch(()=>{});
      replyDrafts.delete(key);try{localStorage.removeItem('reply-'+key)}catch{}
      $('reply').value='';$('reply').style.height='auto';
      if(result.note&&!notes.some(n=>n.id===result.note.id))notes.push(result.note);
      if(!result.note){try{notes=(await api('/entries/'+record.id)).notes}catch{}}
      messages();const scroll=$('reader').querySelector('.scroll'),top=scroll.scrollTop;updateMarks();scroll.scrollTop=top;
      const status=$('replyStatus');status.hidden=false;status.dataset.state='success';status.textContent='已发送';
    });
    case 'add':page('add',header(button('取消','reader'),'补记',button('保存','saveAdd',true))+'<div class="body"><textarea id="addition" maxlength="50000" placeholder="后来想补充的事…"></textarea></div>');return;
    case 'saveAdd':await api('/additions',{entry:record.id,body:$('addition').value});return read(record.id);
  }
}
document.addEventListener('keydown',ev=>{if(ev.key==='Escape'&&$('thread')&&!$('thread').hidden){ev.preventDefault();act('backThread')}});
app.addEventListener('pointerdown',ev=>{if(ev.target.closest('[data-action=selection]'))ev.preventDefault()});
app.addEventListener('click',async ev=>{const b=ev.target.closest('[data-action]');if(!b)return;b.disabled=true;try{await act(b.dataset.action,b)}catch(err){notify(err.message)}finally{b.disabled=b.dataset.action==='send'&&(!$('reply')?.value.trim()&&!window.diaryVoice?.payload())}});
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
