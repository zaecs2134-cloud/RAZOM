/* RAZOM 4.0. Loaded after the classic scripts that implement the existing dashboard. */
(() => {
  'use strict';
  const el = id => document.getElementById(id);
  const esc = safe;
  const status = (node,text,bad=false) => { node.textContent=text;node.classList.toggle('rz-error',bad); };
  const languages = {uk:'Українська',en:'English',pl:'Polski'};
  const opts = lang => Object.keys(languages).map(k=>`<option value="${k}" ${k===lang?'selected':''}>${languages[k]}</option>`).join('');
  const date = time => new Date(time).toLocaleDateString('uk-UA');
  const staff = () => me?.is_verified && ['volunteer','admin'].includes(me.role);
  const admin = () => me?.is_verified && me.role==='admin';
  const announce = (id,t,b) => status(el(id),t,b);
  const btn = (id,txt,variant='') => `<button type="button" class="rz-btn ${variant}" id="${id}">${txt}</button>`;
  const langGuess = s => /[а-яїєіґ]/i.test(s)?'uk':/[ąęłśźżóńć]|\b(proszę|jest|potrzebujemy|dla|woda|pomocy|leki|dzieci)\b/i.test(s)?'pl':'en';
  const changed = n => {n.dispatchEvent(new Event('input',{bubbles:true}));n.dispatchEvent(new Event('change',{bubbles:true}));};
  let worker, running=false, idleTimer, terminateCall;
  function unload(){
    terminateCall?.();
    worker?.terminate();worker=null;clearTimeout(idleTimer);
  }
  function machine(job,report){
    if (running) return Promise.reject(Error('Інше завдання ще виконується. Зачекайте.'));
    clearTimeout(idleTimer);
    return new Promise((resolve,reject)=>{
      worker ||= new Worker('/plus/static/worker.js',{type:'module'});
      running=true;
      const fail=()=>finish('',true);
      const finish=(out,bad=false)=>{
        if(!running)return;
        clearTimeout(timer); running=false;terminateCall=null;
        if(bad){worker.terminate();worker=null;reject(Error('Модель не завантажилась або пристрою бракує пам’яті. Перевірте інтернет чи введіть текст самостійно.'));}
        else{idleTimer=setTimeout(unload,120000);resolve(out);}
      };
      terminateCall=fail;
      let timer=setTimeout(fail,240000);
      worker.onmessage=({data})=>{
        if(data.failed)return fail();
        if('result' in data)return finish(data.result);
        if(data.phase==='run')report('Опрацьовую на пристрої…');
        if(data.phase==='model')report('Завантаження моделі · '+data.done+' МБ'+(data.total?' із '+data.total+' МБ':''));
      };
      worker.onerror=fail;
      worker.postMessage(job,job.samples?[job.samples.buffer]:[]);
    });
  }
  const modelOK = new Set();
  async function translate(text,from,to,report){
    if(from===to)return text;
    if('Translator' in window){
      const o={sourceLanguage:from,targetLanguage:to};
      try{
        const availability=await Translator.availability(o);
        if(availability==='available'||(['downloadable','downloading'].includes(availability)&&
           confirm('Завантажити мовний пакет браузера для перекладу на цьому пристрої?'))){
          report('Готую мовний пакет браузера…');
          const t=await Translator.create(o);
          try{return await t.translate(text);}finally{t.destroy();}
        }
      }catch{}
    }
    const key=[from,to].includes('pl')?'multi':from+to;
    if(!modelOK.has(key)){
      const size=key==='multi'?'понад 500 МБ':'понад 70 МБ';
      if(!confirm('Модель перекладу працює на пристрої. Перше завантаження може зайняти '+size+'. Рекомендуємо Wi-Fi. Продовжити?'))return '';
      modelOK.add(key);
    }
    report('Готую перекладач…');
    return await machine({kind:'translate',text,from,to},report);
  }
  function translation(parent, text, defaultTo, auto=false){
    if(!text)return;
    const from=langGuess(text);
    const block=document.createElement('details');block.className='rz-translate';
    const target=defaultTo|| (from==='uk'?'en':'uk');
    block.innerHTML=`<summary>Перекласти · Translate · Przetłumacz</summary>
      <div class="rz-row"><select aria-label="Мова оригіналу">${opts(from)}</select><span>→</span>
      <select aria-label="Мова перекладу">${opts(target)}</select>
      <button type="button" class="rz-btn">Перекласти</button></div>
      <div class="rz-output" aria-live="polite"></div>`;
    parent.appendChild(block);
    const action=block.querySelector('button'),output=block.querySelector('.rz-output');
    const [src,dst]=block.querySelectorAll('select');
    src.onchange=dst.onchange=()=>output.textContent='';
    action.onclick=async()=>{
      action.disabled=src.disabled=dst.disabled=true;
      try{
        const result=await translate(text,src.value,dst.value,t=>status(output,t));
        output.lang=dst.value;
        status(output,result||'');
      }catch(e){status(output,e.message,true);}
      finally{action.disabled=src.disabled=dst.disabled=false;}
    };
    if(auto&&defaultTo&&defaultTo!==from){block.open=true;action.click();}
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
  el('step2').querySelector('h3').insertAdjacentHTML('afterend',`<label class="rz-check"><input type="checkbox" id="rzOnlyChat" name="chat_only">Зв’язок лише в чаті, без телефону й адреси</label>
    <p class="rz-caption">Для входу в чат збережіть номер і секретний код. Не залишайте контакти в описі.</p>`);
  el('hphone').closest('.form-field').insertAdjacentHTML('beforebegin',`<p id="rzChatNotice" class="rz-info" hidden>Для зв’язку відкривайте «Перевірити стан заявки». Чат з’явиться, коли волонтер візьме заявку.</p>`);
  function syncOnlyChat(){
    const only=el('rzOnlyChat').checked;
    for (const field of [el('hphone'),el('haddress')]){
      field.disabled=only;
      field.closest('.form-field').hidden=only;
      if(only)field.value='';
    }
    el('hphone').required=!only;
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
    const key=code?'guest':'member';
    stopRooms(key);
    const section=document.createElement('section');section.className='rz-box rz-room';
    root.append(section);
    const path=code?'/plus/guest/'+id+'/room':'/plus/requests/'+id+'/room';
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
    const stop=()=>{dead=true;clearInterval(timer);section.remove();};
    sessions.set(key,{stop});
    function draw(s,older){
      const reset=cycle!==s.cycle;
      if(reset){cycle=s.cycle;log.replaceChildren();field.value='';pageFirst=null;lastMessage=0;prev='';older=false;}
      const outKey=JSON.stringify([s.status,s.outcome,s.can_answer,s.can_chat]);
      if(prev!==outKey){
        const out=find('out');out.replaceChildren();
        const heading=code&&root.querySelector('.result h3');
        if(heading){
          if(s.can_answer)heading.textContent='Очікуємо вашого підтвердження';
          else if(s.outcome)heading.textContent=results[s.outcome];
          else if(s.status!=='new'||!heading.textContent.includes('очікує перевірки'))heading.textContent=states[s.status]||s.status;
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
  el('receiptTrack').addEventListener('click',()=>el('trackForm').requestSubmit());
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
      <select id="rzAuto"><option value="" selected>Вимкнено</option>${opts(null)}</select></div>`);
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


  // The same Leaflet container is used for the public directory and the staff overlay.
  const map=el('geoMap'),anchor=el('geoSummary');
  const home=el('home');
  const strip=document.createElement('section');strip.className='rz-box rz-directory';
  strip.innerHTML=`<div><div class="rz-tag">ПОРУЧ ІЗ ВАМИ</div><h3>Пункти допомоги</h3>
    <p>Що можна отримати, куди прийти та коли працює пункт.</p></div>${btn('rzOpen','Відкрити мапу','rz-primary')}`;
  const choices=home.querySelector('.choices');
  if(choices)choices.after(strip);else home.append(strip);
  document.body.insertAdjacentHTML('beforeend',`<dialog id="rzPublic" aria-labelledby="rzPublicTitle">
    <div class="rz-between"><h2 id="rzPublicTitle">Пункти допомоги</h2>${btn('rzClose','Закрити')}</div>
    <p class="rz-caption">Тільки опубліковані громадські пункти. Уточніть графік перед візитом.</p>
    <div id="rzPublicBody"></div></dialog>`);
  const toolbar=document.createElement('div');toolbar.className='rz-box rz-points';
  toolbar.innerHTML=`<div class="rz-between"><label class="rz-check" id="rzLayerLabel"><input type="checkbox" checked id="rzLayer">Пункти допомоги</label>
    <input type="search" class="rz-search" id="rzFind" placeholder="Місто, назва чи послуга" aria-label="Знайти пункт допомоги"></div>
    <div id="rzPointState" class="rz-caption" role="status"></div></div>`;
  const listing=document.createElement('div');listing.className='rz-list';
  const manage=document.createElement('details');manage.className='rz-box rz-editor';manage.hidden=true;
  const input=(key,label,max)=>`<label>${label}<input name="${key}" required minlength="2" maxlength="${max}"></label>`;
  manage.innerHTML=`<summary>Керувати пунктами допомоги</summary>
    <p>Вкажіть точку на мапі або впишіть координати. Публікуйте тільки відкриті для відвідувачів пункти з дозволом на розміщення. Житло заявників сюди не додавайте.</p>
    <form id="rzEdit"><div class="rz-fields">${input('title','Назва пункту',120)}${input('city','Населений пункт',90)}
    ${input('address','Публічна адреса',200)}${input('hours','Дні та години роботи',150)}
    <label>Широта<input type="number" name="lat" min="-90" max="90" step="any" required></label>
    <label>Довгота<input type="number" name="lng" min="-180" max="180" step="any" required></label></div>
    <label>Що надають<textarea required name="services" minlength="2" maxlength="500" rows="2"></textarea></label>
    <label class="rz-check"><input type="checkbox" name="publish">Інформацію перевірено. Опублікувати на 30 днів</label>
    <p class="rz-caption">Без позначки запис зберігається як чернетка й не відображається публічно.</p>
    <div class="rz-row"><button class="rz-btn rz-primary" type="submit">Зберегти пункт</button>${btn('rzNew','Очистити форму')}</div></form>
    <div id="rzEditState" role="status"></div><div id="rzAllPoints"></div>`;
  const dialog=el('rzPublic');
  anchor.after(toolbar);map.after(listing);listing.after(manage);
  const edit=el('rzEdit');
  const find=el('rzFind'),layer=el('rzLayer');
  let facilities=[],pins=new Map(),group=null,mapRef=null,seq=0,editing=null,tempMarker=null;
  function pointBody(p){
    return `<b>${esc(p.title)}</b><p>${esc(p.city)} · ${esc(p.address)}</p><p>${esc(p.hours)}</p>
      <p>${esc(p.services)}</p><small>Перевірено ${date(p.confirmed_at)}</small>`;
  }
  function redraw(fit=false){
    if(group)group.clearLayers();pins.clear();listing.replaceChildren();
    find.disabled=!layer.checked;
    if(!layer.checked){announce('rzPointState','Шар пунктів вимкнено.');return;}
    const q=find.value.trim().toLowerCase();
    const data=facilities.filter(p=>[p.city,p.title,p.address,p.services].join(' ').toLowerCase().includes(q));
    announce('rzPointState',data.length?'Показано пунктів · '+data.length:facilities.length?'Змініть пошук.':'Підтверджених пунктів поки немає.');
    for(const p of data){
      const row=document.createElement('article');row.className='rz-item';
      row.innerHTML=pointBody(p);
      if(group && mapRef && mapRef===razomMap){
        const coord=[p.lat,p.lng];
        const icon=L.divIcon({className:'rz-pin',html:'<span aria-hidden="true">+</span>',iconSize:[30,30],iconAnchor:[15,15]});
        const pin=L.marker(coord,{icon,title:p.title,alt:'Пункт допомоги',riseOnHover:true}).addTo(group);
        pin.bindPopup(pointBody(p),{maxWidth:255});pins.set(p.id,pin);
        const go=document.createElement('button');go.type='button';go.className='rz-link';go.textContent='Показати на мапі';
        go.onclick=()=>{mapRef.setView(coord,16);pin.openPopup();map.scrollIntoView({block:'center',behavior:'smooth'});};
        row.append(go);
      }
      translation(row,p.services);
      listing.append(row);
    }
    if(fit&&data.length&&group&&mapRef===razomMap){
      const locs=data.map(p=>[p.lat,p.lng]);
      if(!dialog.open&&!q&&razomMapBounds)locs.push(...razomMapBounds);
      mapRef.fitBounds(locs,{padding:[28,28],maxZoom:14});
    }
  }
  function clearEdit(){
    editing=null;edit.reset();if(tempMarker)tempMarker.remove();tempMarker=null;
    edit.querySelector('[type=submit]').textContent='Зберегти пункт';announce('rzEditState','');
  }
  async function management(){
    const box=el('rzAllPoints');
    if(!admin()||dialog.open)return;
    const actor=me;
    try{
      const items=await api('/plus/admin/points');
      if(actor!==me||dialog.open)return;
      box.replaceChildren();
      for(const p of items){
        const row=document.createElement('div');row.className='rz-item';
        row.innerHTML=`<b>${esc(p.title)} · ${esc(p.city)}</b>
        <p>${p.visible?'На мапі до '+date(p.expires_at):'Приховано або строк минув'}</p>
        <div class="rz-row"><button type="button" class="rz-btn" data-edit>Редагувати</button>
        ${p.visible?'<button type="button" class="rz-btn" data-hide>Приховати</button>':''}</div>`;
        row.querySelector('[data-edit]').onclick=()=>{
          clearEdit();editing=p;
          for(const name of ['title','city','address','hours','services','lat','lng'])edit.elements[name].value=p[name];
          edit.querySelector('[type=submit]').textContent='Оновити пункт';
          announce('rzEditState','Для публікації повторно підтвердьте перевірку.');
          edit.elements.title.focus();edit.scrollIntoView({block:'center'});
        };
        const hide=row.querySelector('[data-hide]');
        if(hide)hide.onclick=async()=>{
          if(!confirm('Приховати цей пункт з мапи?'))return;
          try{await api('/plus/admin/points/'+p.id+'?revision='+p.revision,'DELETE');if(editing?.id===p.id)clearEdit();await reloadPoints();}
          catch(e){notify(e.message,true);}
        };
        box.append(row);
      }
    }catch(e){status(box,e.message,true);}
  }
  async function reloadPoints(fit=false){
    const n=++seq;announce('rzPointState','Завантаження пунктів…');
    if(!dialog.open&&admin()&&manage.open)management();
    try{
      const pts=await api('/plus/points');if(seq!==n)return;
      facilities=pts;redraw(fit);
    }catch(e){if(n===seq){facilities=[];redraw();announce('rzPointState',e.message,true);}}
  }
  function attachMap(instance){
    if(group)group.clearLayers();group=null;
    mapRef=instance;
    manage.hidden=dialog.open||!admin();
    if(instance){
      group=L.layerGroup().addTo(instance);
      if(!dialog.open&&admin())instance.on('click',ev=>{
        if(!manage.open||dialog.open||!admin())return;
        edit.elements.lat.value=ev.latlng.lat.toFixed(6); edit.elements.lng.value=ev.latlng.lng.toFixed(6);
        if(tempMarker)tempMarker.remove();
        tempMarker=L.circleMarker(ev.latlng,{radius:9,color:'#855b1b',weight:3}).addTo(instance);
        announce('rzEditState','Координати вибрано.');
      });
    }
    reloadPoints(true);
  }
  edit.onsubmit=async e=>{
    e.preventDefault();if(!admin())return;
    const values=formData(edit);
    const body={...values,lat:Number(values.lat),lng:Number(values.lng),publish:!!values.publish,revision:editing?.revision||0};
    const submit=edit.querySelector('button');submit.disabled=true;
    try{
      await api('/plus/admin/points'+(editing?'/'+editing.id:''),editing?'PATCH':'POST',body);
      clearEdit();layer.checked=true;find.value='';await reloadPoints(true);
      announce('rzEditState',body.publish?'Пункт опубліковано.':'Чернетку збережено. Для публікації відкрийте редагування та поставте позначку.');
    }catch(e){announce('rzEditState',e.message,true);}finally{submit.disabled=false;}
  };
  el('rzNew').onclick=clearEdit;
  manage.ontoggle=()=>{if(manage.open)management();else if(tempMarker){tempMarker.remove();tempMarker=null;}};
  layer.onchange=()=>redraw(true);
  find.oninput=()=>redraw(true);
  el('rzOpen').onclick=async()=>{
    const turn=++razomGeoRun;
    razomClearMap();group=null;mapRef=null;seq++;facilities=[];listing.replaceChildren();
    el('rzPublicBody').append(toolbar,map,listing);
    el('rzLayerLabel').hidden=true;
    layer.checked=true;find.value='';find.disabled=false;
    map.setAttribute('aria-label','Публічні пункти допомоги');
    dialog.showModal();
    try{
      const leaflet=await razomLoadLeaflet();
      if(turn!==razomGeoRun||!dialog.open)return;
      razomMap=leaflet.map('geoMap',{scrollWheelZoom:false}).setView([49,31],6);
      leaflet.tileLayer('https://tile.openstreetmap.org/{z}/{x}/{y}.png',{maxZoom:18,attribution:'© <a href="https://www.openstreetmap.org/copyright" rel="noopener" target="_blank">OpenStreetMap</a>'}).addTo(razomMap);
      attachMap(razomMap);
      setTimeout(()=>razomMap?.invalidateSize(),140);
    }catch{
      if(!dialog.open)return;
      map.textContent='Мапа недоступна. Перегляньте список пунктів.';attachMap(null);
    }
  };
  el('rzClose').onclick=()=>dialog.close();
  dialog.onclose=()=>{
    seq++;razomGeoRun++;razomClearMap();group=null;mapRef=null;
    el('rzLayerLabel').hidden=false;
    map.setAttribute('aria-label','Карта звернень і публічних пунктів');
    listing.replaceChildren();anchor.after(toolbar,map,listing);find.value='';
    if(staff()&&!el('mapTab').classList.contains('hidden'))razomLoadGeography();
  };
  const originalView=showView;
  showView=function(id){
    if(id!=='track'){stopRooms('guest');el('trackResult').replaceChildren();el('trackForm').reset();}
    if(id!=='help' && (recorder||recordingStream||clip||ticket||el('rzRec').disabled))clearVoice();
    originalView(id);
    if(id==='dashboard'){el('rzLangChoice').hidden=el('rzPlanner').hidden=!staff();el('rzChecks').hidden=!admin();manage.hidden=!admin();}
  };
  const originalClear=clearSensitive;
  clearSensitive=function(){
    stopRooms();unload();seq++;mapRef=null;group=null;facilities=[];pins.clear();
    for(const id of ['rzPlan','rzAnswers','rzAllPoints','geoSummary','trackResult','receiptId','receiptCode'])el(id).replaceChildren();
    el('rzAsk').reset();el('trackForm').reset();el('rzLangChoice').hidden=el('rzPlanner').hidden=true;el('rzAuto').value='';
    receipt=null;listing.replaceChildren();clearEdit();manage.open=false;manage.hidden=true;
    originalClear();
  };
  const detailOriginal=showDetail;
  showDetail=async function(id){const owner=me;await detailOriginal(id);if(!owner||me!==owner){el('requestDetail').replaceChildren();stopRooms('member');}};
  el('navLogout').addEventListener('click',()=>{clearVoice();el('helpForm').reset();});
  if(me){el('rzLangChoice').hidden=el('rzPlanner').hidden=!staff();el('rzChecks').hidden=!admin();}
  window.RazomPlus={attachMap,fit:()=>{if(!dialog.open&&group&&mapRef===razomMap&&facilities.length)redraw(true);},tracking,detail,reviews,translation};
})();
