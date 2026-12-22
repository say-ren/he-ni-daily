// 所有语音共用同一个轻量播放器，界面只保留播放、进度与时长。
window.voicePlayer=(()=>{
  function pauseAll(){for(const player of document.querySelectorAll('audio'))player.pause()}
  function duration(seconds){
    seconds=Math.max(1,Math.round(Number(seconds)||1));
    return seconds<60?seconds+'″':Math.floor(seconds/60)+'′'+String(seconds%60).padStart(2,'0')+'″';
  }
  function create({src,seconds,label='语音',load}){
    const box=document.createElement('div');box.className='voice-bubble';
    const button=document.createElement('button');button.type='button';button.className='voice-toggle';
    const symbol=document.createElement('span');symbol.className='voice-symbol';symbol.textContent='▶';symbol.setAttribute('aria-hidden','true');
    const track=document.createElement('span');track.className='voice-progress';track.setAttribute('aria-hidden','true');
    const progress=document.createElement('span');track.append(progress);
    const time=document.createElement('span');time.className='voice-duration';time.textContent=duration(seconds);
    time.onclick=()=>button.click();
    const audio=document.createElement('audio');audio.hidden=true;audio.preload='none';
    if(src)audio.src=src;
    function sync(){
      const playing=!audio.paused&&!audio.ended;
      symbol.textContent=playing?'Ⅱ':'▶';button.setAttribute('aria-pressed',String(playing));
      button.setAttribute('aria-label',(playing?'暂停':'播放')+label+'，'+seconds+' 秒');
      const total=Number.isFinite(audio.duration)&&audio.duration>0?audio.duration:Number(seconds);
      progress.style.transform='scaleX('+Math.min(1,(audio.currentTime||0)/Math.max(1,total))+')';
    }
    function fail(message){box.dispatchEvent(new CustomEvent('voiceerror',{bubbles:true,detail:message}))}
    button.onclick=async()=>{
      if(!audio.paused){audio.pause();return}
      button.disabled=true;button.setAttribute('aria-busy','true');
      try{
        if(!audio.getAttribute('src')){
          if(!load)throw Error('语音暂时无法加载，请重新打开重试');
          const value=await load();if(!value)throw Error('语音不存在');audio.src=value;
        }
        if(audio.ended)audio.currentTime=0;
        await audio.play();
      }catch(error){fail(error.name==='NotAllowedError'?'语音已就绪，请再点一次播放':error.message?.startsWith('语音')?error.message:'语音暂时无法播放，请重新打开后重试')}
      finally{button.disabled=false;button.removeAttribute('aria-busy');sync()}
    };
    audio.onplay=()=>{for(const other of document.querySelectorAll('audio'))if(other!==audio)other.pause();sync()};
    audio.onpause=sync;audio.ontimeupdate=sync;
    audio.onended=()=>{audio.currentTime=0;sync()};
    audio.onerror=()=>{if(load)audio.removeAttribute('src');sync()};
    button.append(symbol,track);box.append(button,time,audio);sync();return box;
  }
  document.addEventListener('visibilitychange',()=>{if(document.hidden)pauseAll()});
  return {create,pauseAll};
})();
