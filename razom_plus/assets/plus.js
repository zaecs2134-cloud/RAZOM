/* RAZOM 4.0. Loaded after the classic scripts that implement the existing dashboard. */
(() => {
  'use strict';
  const el = id => document.getElementById(id);
  const esc = safe;
  const status = (node,text,bad=false) => { node.textContent=text;node.classList.toggle('rz-error',bad); };
  const languages = {uk:'Українська',en:'English',pl:'Polski'};
  const opts = lang => Object.keys(languages).map(k=>`<option value="${k}" ${k===lang?'selected':''}>${languages[k]}</option>`).join('');
  const staff = () => me?.is_verified && ['volunteer','admin'].includes(me.role);
  const admin = () => me?.is_verified && me.role==='admin';
  const announce = (id,t,b) => status(el(id),t,b);
  const btn = (id,txt,variant='') => `<button type="button" class="rz-btn ${variant}" id="${id}">${txt}</button>`;
  // Latin text without diacritics is common in short Polish messages.
  function langGuess(text){
    const s=text.normalize('NFC').toLowerCase();
    if (/[а-яїєіґ]/.test(s))return 'uk';
    if (/[ąęłśźżóńć]/.test(s))return 'pl';
    return /\b(?:pomoc\w*|pomoz\w*|potrzeb\w*|prosze|prosimy|szukam\w*|brakuje|wod[aye]|jedzeni\w*|zywnosc\w*|zywnosci\w*|lek[iu]|lekow|dziec\w*|ewakuac\w*|dziekuje|dziekujemy|witam|dobry|jest\w*|dla|mamy|mam|jutro|dzisiaj|gdzie|kiedy|czy|osob\w*|dostaw\w*|mog[eal]|prosba|piln\w*|adres)\b/.test(s)?'pl':'en';
  }
  const changed = n => {n.dispatchEvent(new Event('input',{bubbles:true}));n.dispatchEvent(new Event('change',{bubbles:true}));};
  let worker,workerKey='',idleTimer,terminateCall;
  const stopError=()=>new DOMException('Переклад зупинено.','AbortError');
  function unload(){
    terminateCall?.();
    worker?.terminate();worker=null;workerKey='';clearTimeout(idleTimer);
  }
  // Keep at most one model resident. Close the old pair before loading a new one.
  function machine(job,report,signal){
    if(signal?.aborted)return Promise.reject(stopError());
    if(terminateCall)return Promise.reject(Error('Зачекайте, поки завершиться попереднє завдання.'));
    const small=job.kind==='local';
    const speech=job.kind==='speech';
    const key=small?job.from+job.to:'transformers';
    if(key!==workerKey)unload();
    clearTimeout(idleTimer);
    return new Promise((resolve,reject)=>{
      const task=worker||=small?new Worker('/plus/static/translation.js?v=402'):
        new Worker('/plus/static/worker.js',{type:'module'});
      workerKey=key;
      let timer,finished=false;
      const finish=(out,error)=>{
        if(finished)return;
        finished=true;
        clearTimeout(timer);
        task.onmessage=task.onerror=task.onmessageerror=null;
        signal?.removeEventListener('abort',cancel);
        terminateCall=null;
        if(error){unload();reject(error);}
        else{idleTimer=setTimeout(unload,120000);resolve(out);}
      };
      const cancel=()=>finish('',stopError());
      const fail=(reason='')=>{
        const msg=speech?'Не вдалося завантажити голосову модель. Перевірте інтернет або введіть текст вручну.':
          reason==='network'?'Не вдалося завантажити мовний пакет. Перевірте інтернет і повторіть спробу.':
          reason==='integrity'?'Мовний пакет завантажився з помилкою. Завантажте його ще раз.':
          reason==='empty'?'Перекладач не повернув тексту. Перевірте мову оригіналу.':
          'Не вдалося запустити перекладач. Оновіть браузер або спробуйте ще раз.';
        const error=Error(msg);error.canRetry=!speech;
        finish('',error);
      };
      const arm=()=>{clearTimeout(timer);timer=setTimeout(()=>fail('network'),120000);};
      terminateCall=cancel;
      signal?.addEventListener('abort',cancel,{once:true});
      arm();
      task.onmessage=({data})=>{
        if(data.failed)return fail(data.reason);
        if('result' in data)return finish(data.result);
        arm();
        if(data.phase==='run')report(speech?'Опрацьовую на пристрої…':'Перекладаю на пристрої…');
        if(data.phase==='model')report('Підготовка моделі · '+data.done+' МБ'+(data.total?' із '+data.total+' МБ':''));
      };
      task.onerror=task.onmessageerror=()=>fail();
      try{task.postMessage(job,job.samples?[job.samples.buffer]:[]);}catch{fail();}
    });
  }

  function packSize(from,to){
    if(from==='uk'&&to==='en')return 21;
    if(from==='uk'&&to==='pl')return 46;
    if(from==='pl'&&to==='uk')return 56;
    return 31;
  }
  async function nativeTranslation(text,from,to,signal){
    if(!window.Translator)return '';
    const options={sourceLanguage:from,targetLanguage:to};
    // Only use a ready browser pack. An uninstalled pack can require another large download.
    let translator,timer;
    const guard=(fn,ms=12000)=>new Promise((resolve,reject)=>{
      timer=setTimeout(()=>reject(Error('timeout')),ms);
      Promise.resolve().then(fn).then(resolve,reject);
    }).finally(()=>clearTimeout(timer));
    try{
      if(await guard(()=>Translator.availability(options),1200)!=='available'||signal.aborted)return '';
      const pending=Translator.create({...options,signal});
      try{translator=await guard(()=>pending,4000);}
      catch{Promise.resolve(pending).then(t=>t?.destroy()).catch(()=>{});return '';}
      if(!signal.aborted)return (await guard(()=>translator.translate(text,{signal}))).trim();
    }catch{}finally{try{translator?.destroy();}catch{}}
    return '';
  }
  const unchanged=(source,result)=>source.trim().toLowerCase()===result.trim().toLowerCase();
  function stopTranslations(root){
    root?.querySelectorAll('.rz-translate').forEach(n=>n.dispatchEvent(new Event('rz-stop')));
  }
  function translation(parent,text,defaultTo,auto=false){
    if(!text?.trim())return;
    const from=langGuess(text);
    const target=defaultTo&&defaultTo!==from?defaultTo:(from==='uk'?'en':'uk');
    const block=document.createElement('details');block.className='rz-translate';
    block.innerHTML=`<summary>Перекласти · Translate · Przetłumacz</summary>
      <div class="rz-output" role="status" aria-live="polite"></div>
      <div class="rz-langs">
        <label>Мова оригіналу<select aria-label="Мова оригіналу">${opts(from)}</select></label>
        <label>Мова перекладу<select aria-label="Мова перекладу">${opts(target)}</select></label>
      </div>
      <div class="rz-caption" data-size></div>
      <div class="rz-row"><button type="button" class="rz-btn rz-primary">Перекласти</button>
        <button type="button" class="rz-link" data-backup hidden>Резервний переклад</button>
      </div>`;
    parent.appendChild(block);
    const [action,backup]=block.querySelectorAll('button');
    const [src,dst]=block.querySelectorAll('select');
    const output=block.querySelector('.rz-output'),note=block.querySelector('[data-size]');
    let controller=null;
    const report=(t,bad=false)=>{output.lang='uk';status(output,t,bad);};
    function reset(){
      controller?.abort();controller=null;
      backup.hidden=true;
      action.textContent='Перекласти';
      action.disabled=src.value===dst.value;
      report(action.disabled?'Виберіть дві різні мови.':'',action.disabled);
      note.textContent=action.disabled?'':`Переклад на пристрої. Перше завантаження до ${packSize(src.value,dst.value)} МБ.`;
    }
    async function start(legacy=false){
      if(controller){reset();report('Переклад зупинено.');return;}
      if(src.value===dst.value){reset();return;}
      const from=src.value,to=dst.value;
      if(legacy){
        const size=[from,to].includes('pl')?'понад 500 МБ':'понад 100 МБ';
        if(!confirm('Резервний переклад також працює на пристрої. Потрібно завантажити '+size+'. Продовжити?')){
          report('Завантаження скасовано.');return;
        }
      }
      controller=new AbortController();
      const {signal}=controller;
      const progress=t=>{if(!signal.aborted)report(t);};
      action.textContent='Зупинити';backup.hidden=true;
      progress('Готую перекладач…');
      try{
        let result=legacy?'':await nativeTranslation(text,from,to,signal);
        if(signal.aborted)return;
        if(!result||unchanged(text,result)){
          result=(await machine({kind:legacy?'translate':'local',text,from,to},progress,signal)).trim();
        }
        if(signal.aborted)return;
        if(!result||unchanged(text,result)){
          report('Текст не змінився. Перевірте мову оригіналу або спробуйте іншу мову перекладу.',true);
          backup.hidden=legacy;return;
        }
        output.lang=to;status(output,result);
        const log=block.closest('.rz-log');
        if(log&&block.open){
          const top=output.getBoundingClientRect().top-log.getBoundingClientRect().top;
          if(top<0||top+output.offsetHeight>log.clientHeight)log.scrollTop+=top-12;
        }
        note.textContent='Машинний переклад. Важливі деталі звірте з оригіналом.';
      }catch(e){
        if(!signal.aborted){
          report(e.name==='Error'||e.name==='AbortError'?e.message:'Перекладач недоступний. Спробуйте інший браузер.',true);
          backup.hidden=legacy||e.name==='AbortError'||(!e.canRetry&&e.name==='Error');
        }
      }finally{
        if(!signal.aborted){controller=null;action.textContent='Перекласти';}
      }
    }
    src.onchange=dst.onchange=reset;
    action.onclick=()=>start();
    backup.onclick=()=>start(true);
    block.ontoggle=()=>{if(!block.open&&controller)reset();};
    block.addEventListener('rz-stop',()=>{if(controller)reset();});
    reset();
    if(auto){
      const apply=to=>{
        reset();
        if(!to){block.open=false;return;}
        if(to===src.value){
          if(block.open)report('Мова оригіналу збігається з вибраною мовою. За потреби змініть мову оригіналу.');
          return;
        }
        dst.value=to;reset();block.open=true;start();
      };
      block.addEventListener('rz-auto',e=>apply(e.detail));
      if(defaultTo)apply(defaultTo);
    }
  }

  // Voice intake. The microphone never submits the form automatically.
  el('step1').insertAdjacentHTML('afterbegin',`<details id="rzVoice" class="rz-box">
    <summary>Голосова заявка</summary>
    <p>Назвіть місто, потребу та кількість людей. Наприклад, «Бровари. Потрібні продукти для трьох людей». Контакти не диктуйте.</p>
    <div class="rz-row"><select id="rzSpoken" aria-label="Мова запису">${opts('uk')}</select>
      ${btn('rzRec','Записати до 30 с','rz-primary')}${btn('rzFile','Вибрати аудіо')}
      <input hidden type="file" id="rzAudio" accept="audio/*"></div>
    <audio id="rzPlayer" controls hidden></audio><div class="rz-row">${btn('rzRead','Розпізнати на пристрої','rz-primary')}${btn('rzDiscard','Очистити')}</div>
    <p class="rz-caption">Для першого запуску потрібне завантаження голосової моделі. Аудіо з мікрофона обробляється на вашому пристрої.</p>
    <div id="rzAudioState" class="rz-info" role="status"></div>
    <label for="rzText">Чернетка для перевірки</label><textarea id="rzText" maxlength="2000" rows="3" placeholder="Можна також вписати текст самостійно"></textarea>
    ${btn('rzApply','Заповнити форму','rz-primary')}</details>`);
  el('step2').querySelector('h3').insertAdjacentHTML('afterend',`<label class="rz-check"><input type="checkbox" id="rzOnlyChat" name="chat_only">Зв’язок лише в чаті, без телефону</label>
    <p class="rz-caption">Для доставки вкажіть адресу в окремому полі. Не додавайте контакти до опису.</p>`);
  el('hphone').closest('.form-field').insertAdjacentHTML('beforebegin',`<p id="rzChatNotice" class="rz-info" hidden>Відкрийте «Мої заявки». Коли волонтер візьме заявку, ви зможете написати йому в чат.</p>`);
  function syncOnlyChat(){
    const only=el('rzOnlyChat').checked;
    const phone=el('hphone'), address=el('haddress');
    phone.disabled=only;
    phone.required=!only;
    phone.closest('.form-field').hidden=only;
    if(only)phone.value='';
    address.required=only;
    address.setCustomValidity('');
    address.labels[0].textContent=only?'Адреса доставки (обов’язково)':'Адреса доставки (необов’язково)';
    el('step3').querySelector('h3').textContent=only?'Зв’язок у чаті':'Як із вами зв’язатися?';
    el('rzChatNotice').hidden=!only;
  }
  el('rzOnlyChat').onchange=syncOnlyChat;
  let recorder=null,playerURL='',clip=null,ticket='',timeLimit,recordingStream,voiceRun=0;
  const voc=(s,bad)=>announce('rzAudioState',s,bad);
  const lockAudio=busy=>{
    ['rzFile','rzRead','rzRec','rzApply','rzSpoken'].forEach(id=>el(id).disabled=busy);
    el('rzRead').hidden=!(ticket||clip);
  };
  function releaseAudio(){
    if(playerURL)URL.revokeObjectURL(playerURL);playerURL='';clip=null;
    el('rzPlayer').pause();el('rzPlayer').removeAttribute('src');el('rzPlayer').hidden=true;
  }
  function clearVoice(){
    voiceRun++;clearTimeout(timeLimit);
    if(recorder?.state==='recording')recorder.stop();
    recordingStream?.getTracks().forEach(t=>t.stop());recordingStream=null;recorder=null;
    releaseAudio();ticket=''; el('rzAudio').value='';el('rzText').value='';
    el('rzRec').textContent='Записати до 30 с';lockAudio(false);voc('');
  }
  function setClip(file){
    if(file.size>5*1024*1024 || !file.size)return voc('Потрібен запис до 5 МБ.',true);
    releaseAudio();clip=file;ticket='';
    playerURL=URL.createObjectURL(file);el('rzPlayer').src=playerURL;el('rzPlayer').hidden=false;
    lockAudio(false);voc('Запис готовий. Перевірте мову й натисніть «Розпізнати на пристрої».');
  }
  el('rzDiscard').onclick=clearVoice;
  el('rzFile').onclick=()=>el('rzAudio').click();
  el('rzAudio').onchange=e=>{if(e.target.files[0])setClip(e.target.files[0]);};
  el('rzRec').onclick=async()=>{
    if(recorder?.state==='recording'){recorder.stop();return;}
    if(!navigator.mediaDevices?.getUserMedia||!window.MediaRecorder)return voc('Відкрийте сайт через HTTPS або виберіть аудіофайл.',true);
    const run=++voiceRun;
    lockAudio(true);
    try{
      const stream=await navigator.mediaDevices.getUserMedia({audio:true});
      if(run!==voiceRun){stream.getTracks().forEach(t=>t.stop());return;}
      recordingStream=stream;
      const chunks=[],r=new MediaRecorder(stream);
      recorder=r;
      r.ondataavailable=e=>{if(e.data.size)chunks.push(e.data);};
      r.onstop=()=>{
        stream.getTracks().forEach(t=>t.stop());if(run!==voiceRun)return;
        clearTimeout(timeLimit);recorder=null;el('rzRec').textContent='Записати до 30 с';
        lockAudio(false);setClip(new Blob(chunks,{type:r.mimeType}));
      };
      r.start();el('rzRec').disabled=false;el('rzRec').textContent='Зупинити запис';
      voc('Записую…');timeLimit=setTimeout(()=>{if(r.state==='recording')r.stop();},29500);
    }catch{recordingStream?.getTracks().forEach(t=>t.stop());lockAudio(false);voc('Мікрофон недоступний. Перевірте дозвіл або виберіть аудіофайл.',true);}
  };
  async function samples(blob){
    const Audio=window.AudioContext||window.webkitAudioContext;
    const ctx=new Audio();
    let source;
    try{source=await ctx.decodeAudioData(await blob.arrayBuffer());}
    catch{throw Error('Браузер не розпізнав формат. Спробуйте відкрити в Chrome або запишіть на сайті.');}
    finally{await ctx.close();}
    if(source.duration>30.5||source.duration<0.3)throw Error('Виберіть аудіо тривалістю до 30 секунд.');
    const off=new OfflineAudioContext(1,Math.ceil(source.duration*16000),16000);
    const n=off.createBufferSource();n.buffer=source;n.connect(off.destination);n.start();
    return (await off.startRendering()).getChannelData(0);
  }
  el('rzRead').onclick=async()=>{
    const run=++voiceRun;
    const report=t=>{if(run===voiceRun)voc(t);};
    try{
      lockAudio(true);
      if(ticket){
        report('Отримую запис із Telegram…');
        const response=await fetch('/plus/voice/redeem',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({ticket})});
        if(run!==voiceRun)return;
        if(!response.ok)throw Error('Спробуйте надіслати голосове ще раз або записати на сайті.');
        const blob=await response.blob();if(run!==voiceRun)return;
        setClip(blob);lockAudio(true);
      }
      if(!clip)return;
      report('Готую голосову модель…');
      const audio=await samples(clip);if(run!==voiceRun)return;
      const text=await machine({kind:'speech',lang:el('rzSpoken').value,samples:audio},report);
      if(run!==voiceRun)return;
      if(!text)throw Error('Не вдалося розпізнати. Спробуйте ще раз.');
      el('rzText').value=text.slice(0,2000);voc('Прочитайте текст і виправте можливі помилки.');
    }catch(e){if(run===voiceRun)voc(e.message,true);}
    finally{if(run===voiceRun)lockAudio(false);}
  };
  el('rzApply').onclick=async()=>{
    const text=el('rzText').value.trim();if(text.length<10)return voc('Опишіть, що потрібно, мінімум 10 символів.',true);
    if(el('hdescription').value.trim() && !confirm('Замінити попередній опис цією чернеткою?'))return;
    const run=++voiceRun;lockAudio(true);
    try{
      const s=await api('/plus/draft','POST',{text});
      if(run!==voiceRun)return;
      el('hdescription').value=text;
      if(s.category)document.querySelector('#helpForm input[name="category"][value="'+s.category+'"]').checked=true;
      if(s.city)el('hcity').value=s.city;
      if(s.people_count)el('hpeople').value=s.people_count;
      changed(el('hdescription'));
      voc('Чернетка готова. Перевірте категорію, місто й кількість людей. Заявку ще не надіслано.');
      if(!s.category)voc('Виберіть категорію внизу та перевірте деталі.');
      else el('rzVoice').open=false;
      notify('Перевірте категорію і натисніть «Продовжити».');
    }catch(e){voc(e.message,true);}finally{if(run===voiceRun)lockAudio(false);}
  };
  lockAudio(false);syncOnlyChat();
  el('helpForm').addEventListener('reset',()=>{clearVoice();setTimeout(syncOnlyChat,0);});
  el('rzVoice').addEventListener('toggle',()=>{if(!el('rzVoice').open&&recorder?.state==='recording')recorder.stop();});
  window.addEventListener('pagehide',()=>{clearVoice();unload();});
  function openTelegramDraft(){
    const voiceMatch=location.hash.match(/^#voice-([A-Za-z0-9_-]{43})$/);
    if(!voiceMatch)return;
    history.replaceState(null,'',location.pathname);
    clearVoice();
    ticket=voiceMatch[1];
    el('startHelp').click();el('rzVoice').open=true;lockAudio(false);
    voc('Голосове з Telegram. Для обробки натисніть «Розпізнати на пристрої».');
  }
  openTelegramDraft();
  window.addEventListener('hashchange',openTelegramDraft);


  // A thread belongs to one application and one assignment cycle.
  const results={full:'Отримано повністю',partial:'Отримано частково',none:'Не отримано'};
  const sessions = new Map();
  function stopRooms(key){
    for(const [name,entry] of sessions){
      if(key&&key!==name)continue;
      entry.stop();sessions.delete(name);
    }
  }
  function mountRoom(root,id,code){
    const guest=root===el('trackResult');
    const key=guest?'guest':'member';
    stopRooms(key);
    const section=document.createElement('section');section.className='rz-box rz-room';
    root.append(section);
    const path='/plus/'+(guest?(code?'guest':'device'):'requests')+'/'+id+'/room';
    section.innerHTML=`<div class="rz-between"><h3>Приватний чат</h3><button type="button" class="rz-link" data-refresh>Оновити</button></div>
      <p class="rz-caption">У чаті видно лише ролі. Не надсилайте коди, телефони чи домашні адреси. Повідомлення зберігаються в базі RAZOM.</p>
      <div data-out></div><p data-info role="status">Завантаження…</p>
      <button type="button" class="rz-link" data-older hidden>Раніші повідомлення</button>
      <div data-log role="log" aria-label="Листування" class="rz-log"></div>
      <form data-compose hidden><textarea aria-label="Повідомлення" placeholder="Напишіть повідомлення" rows="2" maxlength="1000" required></textarea>
        <button type="submit" class="rz-btn rz-primary">Надіслати</button></form>`;
    const find=x=>section.querySelector('['+'data-'+x+']');
    const log=find('log'),reply=find('compose'),field=reply.querySelector('textarea'),info=find('info');
    let dead=false,busy=false,cycle=null,pageFirst,lastMessage=0,prev='',timer;
    const stop=()=>{dead=true;clearInterval(timer);stopTranslations(section);section.remove();};
    sessions.set(key,{stop});
    function draw(s,older){
      const reset=cycle!==s.cycle;
      if(reset){cycle=s.cycle;log.replaceChildren();field.value='';pageFirst=null;lastMessage=0;prev='';older=false;}
      const outKey=JSON.stringify([s.status,s.outcome,s.can_answer,s.can_chat]);
      if(prev!==outKey){
        const out=find('out');out.replaceChildren();
        const heading=guest&&root.querySelector('.result h3');
        if(heading){
          if(s.can_answer)heading.textContent='Очікуємо вашого підтвердження';
          else if(s.outcome)heading.textContent=results[s.outcome];
          else if(s.status!=='new'||!heading.textContent.toLowerCase().includes('очікує перевірки'))heading.textContent=states[s.status]||s.status;
        }
        if(s.outcome){
          const note=document.createElement('p');note.className='rz-info';
          note.textContent=results[s.outcome]+(s.outcome==='full'?'. Заявку завершено.':'. Потрібна повторна перевірка адміністратора.');
          out.append(note);
        } else if(s.can_answer){
          out.innerHTML=`<div class="rz-info"><b>Волонтер позначив заявку виконаною. Ви отримали допомогу?</b>
            <div class="rz-row">${Object.entries(results).map(([k,name])=>`<button type="button" class="rz-btn" data-answer="${k}">${name}</button>`).join('')}</div></div>`;
          out.querySelectorAll('[data-answer]').forEach(b=>b.onclick=()=>{
            if(confirm('Підтвердити відповідь «'+b.textContent+'»? Змінити її самостійно не можна.'))refresh({action:'answer',outcome:b.dataset.answer});
          });
        } else if(s.status==='completed')out.textContent='Чекаємо на відповідь заявника.';
        reply.hidden=!s.can_chat;prev=outKey;
      }
      const messageFrag=document.createDocumentFragment();
      for(const m of s.messages){
        if(!older && m.id<=lastMessage)continue;
        const box=document.createElement('div');box.className='rz-bubble'+(m.role===s.role?' rz-own':'');
        const meta=document.createElement('small'),line=document.createElement('div');
        meta.textContent=(m.role===s.role?'Ви':m.role==='volunteer'?'Волонтер':'Заявник')+' · '+fmtTime(m.at);
        line.textContent=m.text;box.append(meta,line);
        if(m.role!==s.role)translation(box,m.text);
        messageFrag.appendChild(box);lastMessage=Math.max(lastMessage,m.id);
      }
      if(older||!pageFirst){find('older').hidden=!s.has_older;pageFirst=s.messages[0]?.id;}
      if(older){
        const oldH=log.scrollHeight;log.prepend(messageFrag);log.scrollTop+=log.scrollHeight-oldH;
      }else if(messageFrag.childNodes.length){log.append(messageFrag);log.scrollTop=log.scrollHeight;}
      status(info,s.status==='new'?'Чат відкриється після призначення волонтера.':s.status==='cancelled'?'Заявку скасовано.':s.can_chat&&!log.children.length?'Напишіть перше повідомлення.':'');
    }
    async function refresh(payload={}){
      if(dead||busy)return;
      if(!section.isConnected){stop();return;}
      busy=true;
      reply.querySelector('button').disabled=true;
      try{
        const data=await api(path,'POST',{...(code?{tracking_code:code}:{}),...(cycle?{cycle}:{}),...payload});
        if(dead||!section.isConnected)return;
        if(payload.action==='send')field.value='';
        draw(data,!!payload.before);
      }catch(e){if(!dead)status(info,e.message,true);}
      finally{busy=false;reply.querySelector('button').disabled=false;}
    }
    reply.onsubmit=e=>{e.preventDefault();if(field.value.trim())refresh({action:'send',message:field.value.trim()});};
    find('older').onclick=()=>refresh({before:pageFirst});
    find('refresh').onclick=()=>refresh();
    timer=setInterval(()=>{
      if(!section.isConnected)return stop();
      if(!document.hidden&&section.getClientRects().length)refresh();
    },12000);
    refresh();
  }
  function detail(r){
    const root=el('requestDetail').querySelector('.panel');
    if(!root||!me)return;
    const first=root.querySelector('p');
    if(first){
      const area=document.createElement('div');first.after(area);
      translation(area,r.description,staff()?el('rzAuto').value:'',true);
    }
    if(['volunteer','applicant'].includes(me.role)&&['assigned','completed'].includes(r.status))mountRoom(root,r.id);
  }
  function tracking(id,code){mountRoom(el('trackResult'),id,code);}
  el('trackForm').addEventListener('submit',()=>{stopRooms('guest');el('trackResult').replaceChildren();},true);
  el('trackForm').addEventListener('input',()=>{stopRooms('guest');el('trackResult').replaceChildren();});
  el('analyticsTab').querySelector('h2').insertAdjacentHTML('afterend',`<div class="rz-box" id="rzChecks">
    <div class="rz-between"><h3>Відповіді заявників</h3>${btn('rzRefreshChecks','Оновити')}</div>
    <div id="rzAnswers" aria-live="polite"></div></div>`);
  async function reviews(){
    if(!admin())return;
    let box=el('rzAnswers'),actor=me;
    try{
      const list=await api('/plus/admin/answers');
      if(me!==actor)return;
      const pending=list.filter(a=>a.outcome!=='full');
      box.innerHTML=`<p>Потребують уваги · <strong>${pending.length}</strong></p>`;
      const add=(a,p)=>{
        const node=document.createElement('div');node.className='rz-item';
        node.innerHTML=`<b>№${a.request_id} · ${esc(a.city)} · ${esc(categories[a.category])}</b>
        <div class="rz-caption">${results[a.outcome]} · ${fmtTime(a.at)}</div>
        <div class="rz-row"><button type="button" class="rz-btn" data-view>Деталі</button>
        ${a.outcome==='full'?'':'<button type="button" class="rz-btn rz-primary" data-reopen>Повернути в чергу</button>'}</div>`;
        p.append(node);
        node.querySelector('[data-view]').onclick=()=>{tab('requestsTab');showDetail(a.request_id);};
        const again=node.querySelector('[data-reopen]');
        if(again)again.onclick=async()=>{
          if(!confirm('Перевірте залишок потреби. Вже виділені ресурси не повертаються на склад. Відкрити заявку знову?'))return;
          again.disabled=true;
          try{await api('/plus/admin/answers/'+a.id+'/reopen','POST');await Promise.all([reviews(),loadRequests()]);notify('Заявку знову видно волонтерам.');}
          catch(e){notify(e.message,true);}finally{again.disabled=false;}
        };
      };
      pending.forEach(a=>add(a,box));
      const full=list.filter(a=>a.outcome==='full');
      if(full.length){
        const completed=document.createElement('details');completed.innerHTML='<summary>Отримано повністю · '+full.length+'</summary>';
        full.forEach(a=>add(a,completed));box.append(completed);
      }
    }catch(e){status(box,e.message,true);}
  }
  el('rzRefreshChecks').onclick=reviews;
  el('analyticsTabButton').addEventListener('click',reviews);

  // One read-only assistant in the existing request dashboard.
  el('requestsTab').insertAdjacentHTML('afterbegin',`<details class="rz-box rz-guide" id="rzPlanner" hidden>
    <summary>Помічник волонтера</summary>
    <p class="rz-caption">Місцевий пошук за змістом запитання. Помічник нічого не призначає та не списує.</p>
    <form id="rzAsk"><div class="rz-row"><input name="text" required minlength="2" maxlength="450" placeholder="Кому допомогти в Броварах?" aria-label="Запит до помічника">
    <button class="rz-btn rz-primary" type="submit">Підібрати</button></div>
    <div class="rz-row"><input name="city" placeholder="Місто за потреби" maxlength="100" aria-label="Уточнити місто">
    <select name="category" aria-label="Уточнити категорію"><option value="">Визначити з тексту</option><option value="all">Усі категорії</option>
    ${['food','medicine','evacuation','other'].map(c=>`<option value="${c}">${esc(categories[c])}</option>`).join('')}</select></div></form>
    <div class="rz-row" id="rzSuggestions"><button type="button" class="rz-link">Маю 15 продуктових наборів у Броварах</button>
    <button type="button" class="rz-link">Термінові заявки</button><button type="button" class="rz-link">Кому підходять мої ресурси?</button></div>
    <div id="rzPlan" aria-live="polite"></div></details>
    <div id="rzLangChoice" hidden><label for="rzAuto">Автопереклад описів заявок</label>
      <select id="rzAuto"><option value="" selected>Вимкнено</option>${opts(null)}</select>
      <small class="rz-caption">Мовний пакет завантажується на пристрій. До 56 МБ для однієї пари мов.</small></div>`);
  el('rzSuggestions').querySelectorAll('button').forEach(b=>b.onclick=()=>{
    const f=el('rzAsk');f.reset();f.elements.text.value=b.textContent;f.requestSubmit();
  });
  el('rzAsk').onsubmit=async e=>{
    e.preventDefault();if(!staff())return;
    const box=el('rzPlan'),actor=me,submit=e.target.querySelector('button');
    submit.disabled=true;status(box,'Перевіряю доступні заявки…');
    try{
      const plan=await api('/plus/assistant','POST',formData(e.target));if(actor!==me)return;
      if(plan.clarify)return status(box,plan.clarify);
      box.innerHTML=`<div class="rz-info">${esc([plan.city,categories[plan.category],plan.stock_only?'Мої ресурси':'',plan.urgent?'Високий та критичний пріоритет':''].filter(Boolean).join(' · ')||'Усі доступні категорії')}<br>
        Знайдено ${plan.total}. ${plan.total>8?'Показано перші 8. ':''}${plan.truncated?'Оглянуто 1000 найстаріших заявок. ':''}
        ${plan.capacity==null?'':'Орієнтовно по одній одиниці на людину. Залишок після запропонованого розподілу · '+plan.left+'.'}
        <small> Порядок за локальними правилами. Перевірте потреби перед виїздом.</small></div>`;
      for (const x of plan.items){
        const node=document.createElement('div');node.className='rz-item';
        node.innerHTML=`<b>№${x.id} · ${esc(x.city)} · ${esc(categories[x.category])}</b><p>${esc(tierLabels[x.tier])} · ${x.people_count} люд. ${x.matching_stock?'· Є ресурс цієї категорії у місті':''}</p>
        ${!x.fits?'<p class="rz-warn">Для цієї заявки може знадобитися додаткова допомога.</p>':''}
        <button type="button" class="rz-btn">До заявки</button>`;
        node.querySelector('button').onclick=async()=>{
          if(admin()){await showDetail(x.id);return;}
          el('filterCategory').value='';el('filterCity').value='';
          const search=el('proSearch');if(search){search.value='';changed(search);}
          await loadRequests();
          const card=document.querySelector('#queue [data-card="'+x.id+'"]');
          if(!card||!card.getClientRects().length)return notify('Заявки немає у видимій черзі. Перевірте фільтри або оновіть список.',true);
          card.scrollIntoView({behavior:'smooth',block:'center'});card.classList.add('flash');
        };
        box.append(node);
      }
    }catch(e){status(box,e.message,true);}finally{submit.disabled=false;}
  };

  el('rzAuto').onchange=()=>{
    if(!staff())return;
    el('requestDetail').querySelector('.rz-translate')?.dispatchEvent(
      new CustomEvent('rz-auto',{detail:el('rzAuto').value}));
  };
  const originalView=showView;
  showView=function(id){
    if(id!=='dashboard')stopTranslations(el('requestDetail'));
    if(id!=='track'){stopRooms('guest');el('trackResult').replaceChildren();el('trackForm').reset();}
    if(id!=='help' && (recorder||recordingStream||clip||ticket||el('rzRec').disabled))clearVoice();
    originalView(id);
    if(id==='dashboard'){el('rzLangChoice').hidden=el('rzPlanner').hidden=!staff();el('rzChecks').hidden=!admin();}
  };
  const originalClear=clearSensitive;
  clearSensitive=function(){
    stopTranslations(el('requestDetail'));stopRooms();unload();
    for(const id of ['rzPlan','rzAnswers','geoSummary','trackResult','receiptId','receiptCode'])el(id).replaceChildren();
    el('rzAsk').reset();el('trackForm').reset();el('rzLangChoice').hidden=el('rzPlanner').hidden=true;el('rzAuto').value='';
    receipt=null;
    originalClear();
  };
  const detailOriginal=showDetail;
  showDetail=async function(id){stopTranslations(el('requestDetail'));const owner=me;await detailOriginal(id);if(!owner||me!==owner){el('requestDetail').replaceChildren();stopRooms('member');}};
  el('navLogout').addEventListener('click',()=>{clearVoice();el('helpForm').reset();});
  if(me){el('rzLangChoice').hidden=el('rzPlanner').hidden=!staff();el('rzChecks').hidden=!admin();}
  window.RazomPlus={tracking,detail,reviews,translation,clearGuest:()=>stopRooms('guest')};
})();
