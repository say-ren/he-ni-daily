// 回应语音只在点击录音按钮后申请麦克风，离开或切后台时结束录音。
window.diaryVoice=(()=>{
  let current;
  const storageKey=key=>'voice-'+key;
  const read=blob=>new Promise((resolve,reject)=>{const r=new FileReader();r.onload=()=>resolve(r.result);r.onerror=reject;r.readAsDataURL(blob)});
  function visible(state){return state===current&&!state.closed&&state.container.isConnected}
  function changed(state){if(visible(state)){render(state);state.onChange()}}
  function stop(state){
    if(!state)return;
    clearInterval(state.timer);
    cancelAnimationFrame(state.meterFrame);state.meterContext?.close().catch(()=>{});state.meterContext=null;
    if(state.recorder?.state==='recording'){state.ended=Date.now();state.recorder.stop()}
    state.stream?.getTracks().forEach(track=>track.stop());
  }
  function render(state){
    if(!visible(state))return;
    const box=state.container;for(const audio of box.querySelectorAll('audio'))audio.pause();box.replaceChildren();
    const row=document.createElement('div');row.className='voice-tools';box.dataset.state=state.recording?'recording':state.voice?'preview':'idle';
    const record=document.createElement('button');record.type='button';record.className='voice-record';
    const title=state.recording?'结束录音':state.voice?'重新录音':'录一段语音';
    record.innerHTML=window.diaryUI.icon(state.recording?'stop':state.voice?'retry':'mic')+'<span>'+title+'</span>';
    record.setAttribute('aria-label',title);
    record.disabled=state.loading||state.processing;
    record.onclick=()=>state.recording?stop(state):start(state);row.append(record);
    const label=document.createElement('small');label.role='status';label.className='voice-hint';
    label.textContent=state.recording?'正在录音':state.processing?'正在保存…':state.loading?'正在准备…':state.voice?'录好了，试听后再发送':'最长 2 分钟 · 录完可试听';
    if(state.recording){
      const live=document.createElement('div');live.className='record-live';
      const clock=document.createElement('span');clock.className='record-time';clock.textContent=window.voicePlayer.duration(Math.floor((Date.now()-state.started)/1000));
      const wave=document.createElement('span');wave.className='record-wave';wave.setAttribute('aria-hidden','true');
      for(let i=0;i<24;i++){const bar=document.createElement('i');bar.style.setProperty('--level','.12');wave.append(bar)}
      live.append(clock,wave,label);box.append(live);
    }else row.append(label);
    box.append(row);
    if(state.error){const error=document.createElement('p');error.className='voice-error';error.role='alert';error.textContent=state.error;box.append(error)}
    if(state.voice&&!state.recording){
      const preview=document.createElement('div');preview.className='voice-preview';
      const player=window.voicePlayer.create({src:state.voice.audio,seconds:state.voice.audio_seconds,label:'待发送语音'});
      const remove=document.createElement('button');remove.innerHTML=window.diaryUI.icon('close');remove.setAttribute('aria-label','移除语音');remove.title='移除语音';remove.disabled=state.processing;
      remove.onclick=async()=>{window.voicePlayer.pauseAll();state.voice=null;await window.diaryDrafts.remove(storageKey(state.key));changed(state)};
      preview.append(player,remove);box.append(preview);
    }
  }
  // 只显示麦克风实际音量，不以循环动画模拟声音；计时更新不重建按钮，保留焦点。
  function meter(state){
    try{
      const Context=window.AudioContext||window.webkitAudioContext;if(!Context)return;
      const context=state.meterContext=new Context(),analyser=context.createAnalyser();analyser.fftSize=256;
      context.createMediaStreamSource(state.stream).connect(analyser);context.resume().catch(()=>{});
      const samples=new Uint8Array(analyser.fftSize),history=Array(24).fill(.12);let last=0;
      function draw(now){
        if(!state.recording||!visible(state))return;
        if(now-last>=80){
          last=now;analyser.getByteTimeDomainData(samples);let sum=0;for(const value of samples)sum+=((value-128)/128)**2;
          history.shift();history.push(Math.max(.12,Math.min(1,Math.sqrt(sum/samples.length)*5)));
          state.container.querySelectorAll('.record-wave i').forEach((bar,i)=>bar.style.setProperty('--level',String(history[i])));
        }
        state.meterFrame=requestAnimationFrame(draw);
      }
      state.meterFrame=requestAnimationFrame(draw);
    }catch{ /* 不支持音量检测时保留计时和录音功能。 */ }
  }
  async function start(state){
    if(state.loading||state.processing||state.recording)return;
    if(!window.isSecureContext||!navigator.mediaDevices?.getUserMedia||!window.MediaRecorder){state.error='请使用支持录音的浏览器打开在线网址';render(state);return}
    state.loading=true;state.error='';render(state);state.onBusy();
    try{
      const stream=await navigator.mediaDevices.getUserMedia({audio:true});
      if(!visible(state)){stream.getTracks().forEach(t=>t.stop());return}
      state.stream=stream;
      const mime=['audio/webm;codecs=opus','audio/mp4','audio/ogg;codecs=opus'].find(t=>MediaRecorder.isTypeSupported(t));
      const recorder=new MediaRecorder(stream,{...(mime?{mimeType:mime}:{}),audioBitsPerSecond:64000});
      state.recorder=recorder;state.ended=null;state.chunks=[];state.started=Date.now();state.recording=true;
      state.saving=new Promise(resolve=>{
        state.finish=resolve;
        recorder.ondataavailable=e=>{if(e.data.size)state.chunks.push(e.data)};
        recorder.onstop=async()=>{
          clearInterval(state.timer);stream.getTracks().forEach(t=>t.stop());state.recording=false;state.processing=true;
          if(visible(state)){render(state);state.onBusy()}
          try{
            const blob=new Blob(state.chunks,{type:recorder.mimeType});
            if(!blob.size||blob.size>4000000)throw Error('语音过短或文件过大，请重新录制');
            state.voice={audio:await read(blob),audio_seconds:Math.max(1,Math.min(120,Math.ceil(((state.ended||Date.now())-state.started)/1000)))};
            await window.diaryDrafts.write(storageKey(state.key),{voice:state.voice});
            state.onChange();
          }catch(error){state.error=error.message}
          // 片段提交后容器会被编辑页替换；忙状态通知不能依赖容器仍在页面上。
          finally{state.processing=false;if(visible(state))render(state);state.onBusy();resolve()}
        };
        recorder.onerror=()=>{state.error='录音中断，请试听后决定是否发送';stop(state)};
      });
      recorder.start(500);
      state.timer=setInterval(()=>{if(Date.now()-state.started>=120000)stop(state);else{const clock=state.container.querySelector('.record-time');if(clock)clock.textContent=window.voicePlayer.duration(Math.floor((Date.now()-state.started)/1000))}},1000);
    }catch(error){
      state.recording=false;state.finish?.();
      state.stream?.getTracks().forEach(t=>t.stop());
      state.error=error.name==='NotAllowedError'?'请在浏览器中允许使用麦克风':error.name==='NotFoundError'?'没有找到可用的麦克风':'录音未能开始，请重试';
    }finally{state.loading=false;if(visible(state)){render(state);if(state.recording)meter(state);state.onBusy()}}
  }
  function leave(){
    if(!current)return;
    current.closed=true;stop(current);
    for(const player of document.querySelectorAll('audio'))player.pause();
  }
  document.addEventListener('visibilitychange',()=>{if(document.hidden&&current)stop(current)});
  return {
    async mount(key,container,onChange,onBusy){
      const previous=current;leave();
      const state=current={key,container,onChange,onBusy,voice:null,closed:false,loading:true};
      render(state);
      await previous?.saving;
      const saved=await window.diaryDrafts.read(storageKey(key));
      if(visible(state)){state.voice=saved?.voice||null;state.loading=false;render(state);onBusy()}
    },
    payload(){return current&&!current.closed?current.voice:null},
    busy(){return !!(current&&!current.closed&&(current.loading||current.recording||current.processing))},
    async clear(){
      const state=current;if(!state)return;
      state.voice=null;
      try{await window.diaryDrafts.remove(storageKey(state.key))}
      finally{if(visible(state)){render(state);state.onBusy()}}
    },
    leave
  };
})();
