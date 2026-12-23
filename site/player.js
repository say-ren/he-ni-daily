// 所有语音使用相同的真实波形与播放进度，暂停后停留在原位置。
window.voicePlayer=(()=>{
  const envelopes=new Map(),COUNT=28;
  function pauseAll(){for(const player of document.querySelectorAll('audio'))player.pause()}
  function duration(seconds){const value=Math.max(0,Math.ceil(Number(seconds)||0));return Math.floor(value/60)+':'+String(value%60).padStart(2,'0')}
  async function envelope(src){
    if(envelopes.has(src))return envelopes.get(src);
    const task=(async()=>{
      const bytes=src.startsWith('data:')?Uint8Array.from(atob(src.split(',')[1]),c=>c.charCodeAt(0)).buffer:await (await fetch(src)).arrayBuffer(),Decoder=window.OfflineAudioContext||window.webkitOfflineAudioContext;
      if(!Decoder)return null;
      const buffer=await new Decoder(1,1,8000).decodeAudioData(bytes),channel=buffer.getChannelData(0),step=Math.max(1,Math.floor(channel.length/COUNT));
      const peaks=Array.from({length:COUNT},(_,index)=>{
        let sum=0,n=0;for(let sample=index*step;sample<Math.min(channel.length,(index+1)*step);sample+=32){sum+=channel[sample]**2;n++}
        return Math.sqrt(sum/Math.max(1,n));
      });
      const max=Math.max(...peaks,.015);return peaks.map(value=>Math.max(.12,Math.min(1,value/max)));
    })().catch(()=>null);
    envelopes.set(src,task);if(envelopes.size>16)envelopes.delete(envelopes.keys().next().value);return task;
  }
  function create({src,seconds,label='语音',load}){
    const box=document.createElement('div');box.className='voice-bubble';box.dataset.state='idle';
    // 时长连续线性映射到宽度（含播放按钮与时长文字）；上限由 CSS 按内容区 78% 约束。
    box.style.setProperty('--voice-seconds',String(Math.max(1,Math.ceil(Number(seconds)||1))));
    const button=document.createElement('button');button.type='button';button.className='voice-toggle';
    const symbol=document.createElement('span');symbol.className='voice-symbol';symbol.setAttribute('aria-hidden','true');
    const wave=document.createElement('span');wave.className='voice-wave';wave.setAttribute('aria-hidden','true');
    const bars=Array.from({length:COUNT},()=>{const bar=document.createElement('i');bar.style.setProperty('--level','.22');wave.append(bar);return bar});
    const time=document.createElement('span');time.className='voice-duration';time.textContent=duration(seconds);
    const audio=document.createElement('audio');audio.hidden=true;audio.preload='none';if(src)audio.src=src;
    let frame,drawnSource='',lastIcon='';
    function sync(){
      const playing=!audio.paused&&!audio.ended,icon=playing?'pause':'play';
      if(icon!==lastIcon){symbol.innerHTML=window.diaryUI.icon(icon);lastIcon=icon}
      if(button.getAttribute('aria-pressed')!==String(playing)){button.setAttribute('aria-pressed',String(playing));button.setAttribute('aria-label',(playing?'暂停':'播放')+label+'，'+seconds+' 秒')}
      if(!button.disabled)box.dataset.state=playing?'playing':audio.currentTime>0?'paused':'idle';
      const total=Number.isFinite(audio.duration)&&audio.duration>0?audio.duration:Number(seconds),progress=Math.min(1,(audio.currentTime||0)/Math.max(1,total));
      for(let i=0;i<bars.length;i++)bars[i].classList.toggle('elapsed',progress>i/COUNT);
      const remaining=audio.currentTime>0?duration(Math.max(0,total-audio.currentTime)):duration(seconds);if(time.textContent!==remaining)time.textContent=remaining;
      clearTimeout(frame);
      if(playing&&box.isConnected)frame=setTimeout(sync,80);else if(playing&&!box.isConnected)audio.pause();
    }
    function fail(message){box.dispatchEvent(new CustomEvent('voiceerror',{bubbles:true,detail:message}))}
    button.onclick=async()=>{
      if(!audio.paused){audio.pause();return}
      button.disabled=true;button.setAttribute('aria-busy','true');box.dataset.state='loading';
      try{
        if(!audio.getAttribute('src')){if(!load)throw Error('语音暂时无法加载，请重新打开重试');const value=await load();if(!value)throw Error('语音不存在');audio.src=value}
        if(audio.src!==drawnSource){drawnSource=audio.src;envelope(audio.src).then(values=>{if(values)values.forEach((v,i)=>bars[i].style.setProperty('--level',String(v)))})}
        if(audio.ended)audio.currentTime=0;await audio.play();
      }catch(error){fail(error.name==='NotAllowedError'?'语音已就绪，请再点一次播放':error.message?.startsWith('语音')?error.message:'语音暂时无法播放，请重新打开后重试')}
      finally{button.disabled=false;button.removeAttribute('aria-busy');sync()}
    };
    audio.onplay=()=>{for(const other of document.querySelectorAll('audio'))if(other!==audio)other.pause();sync()};
    audio.onpause=sync;audio.ontimeupdate=sync;audio.onended=()=>{audio.currentTime=0;sync()};audio.onerror=()=>{if(load)audio.removeAttribute('src');sync()};
    if(src?.startsWith('data:')){drawnSource=src;envelope(src).then(values=>{if(values)values.forEach((v,i)=>bars[i].style.setProperty('--level',String(v)))})}
    button.append(symbol,wave,time);box.append(button,audio);sync();return box;
  }
  document.addEventListener('visibilitychange',()=>{if(document.hidden)pauseAll()});return {create,pauseAll,duration};
})();
