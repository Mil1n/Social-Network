const el = (tag, cls, text) => {
  const node=document.createElement(tag);
  if(cls)node.className=cls;
  if(text!==undefined)node.textContent=text;
  return node;
};
const button=(text,action,cls='')=>{
  const b=el('button','connect-polls-button '+cls,text);b.type='button';b.onclick=action;return b;
};
const label=(title,control)=>{
  const l=el('label','connect-polls-label',title);l.append(control);return l;
};
const field=(placeholder,max)=>{
  const input=el('input');input.type='text';input.placeholder=placeholder;input.maxLength=max;return input;
};

const mounted=new WeakMap();
function mount(panel,ctx) {
  const root=el('section','connect-polls');
  const currentUser=ctx.userId;
  let generation=0, roomId='', page=1, busy=false, lastFetch=0;
  const active=()=>root.isConnected&&ctx.userId===currentUser&&(!ctx.state.me?.id||ctx.state.me.id===currentUser);
  const intro=el('div','connect-polls-intro');
  intro.append(el('small','','CONNECT / ГРУППЫ'),el('h3','','Решайте вместе'),el('p','','Один голос на участника. Его можно изменить или отозвать до закрытия. Другие участники видят только итоги, но оператор сервера имеет доступ к базе.'));
  const toolbar=el('div','connect-polls-toolbar');
  const rooms=el('select');toolbar.append(label('Группа',rooms));
  const refresh=button('Обновить',()=>load(1));toolbar.append(refresh);
  const permitted=(ctx.state.chats||[]).filter(c=>c.type==='group'&&(!c.spaceId||(ctx.state.spaces||[]).some(s=>s.id===c.spaceId)));
  for(const chat of permitted){const o=el('option','',chat.title);o.value=chat.id;rooms.append(o);}
  const selected=ctx.current?.();roomId=permitted.find(c=>c.id===selected?.id)?.id||permitted[0]?.id||'';
  rooms.value=roomId;
  const status=el('p','connect-polls-status');status.setAttribute('role','status');
  const create=el('section','connect-polls-card');
  create.append(el('h3','','Новый опрос'),el('p','connect-polls-muted','Вопрос и 2–6 разных вариантов. Опрос появится в разделе выбранной группы; сообщение в чат не отправляется.'));
  const question=field('О чём голосуем?',180);
  create.append(label('Вопрос',question));
  const optionFields=el('div','connect-polls-fields');
  const inputs=[];
  function renderFields(){
    optionFields.replaceChildren(...inputs.map((input,i)=>label('Вариант '+(i+1),input)));
    add.disabled=inputs.length>=6||busy;remove.disabled=inputs.length<=2||busy;
  }
  const add=button('+ Вариант',()=>{inputs.push(field('Ответ',80));renderFields();inputs.at(-1).focus();});
  const remove=button('− Последний',()=>{if(inputs.length>2){inputs.pop();renderFields();}});
  const publish=button('Создать опрос',async()=>{
    const q=question.value.trim(),options=inputs.map(i=>i.value.trim());
    if(!q||options.some(x=>!x)||new Set(options.map(x=>x.normalize('NFKC').toLowerCase())).size!==options.length){status.textContent='Заполните вопрос и разные варианты.';return;}
    await mutate('connect/polls',{chatId:roomId,question:q,options},'POST',()=>{
      question.value='';inputs.splice(0,inputs.length,field('Ответ',80),field('Ответ',80));renderFields();
    },1);
  },'connect-polls-primary');
  inputs.push(field('Ответ',80),field('Ответ',80));renderFields();
  const actions=el('div','connect-polls-actions');actions.append(add,remove,publish);
  create.append(optionFields,actions);
  const list=el('div','connect-polls-list');
  const controls=el('div','connect-polls-actions');
  const prev=button('← Назад',()=>load(page-1)), next=button('Далее →',()=>load(page+1)), pageLabel=el('span');
  controls.append(prev,pageLabel,next);controls.hidden=true;
  const hint=el('p','connect-polls-muted','Итоги учитывают голоса действующих участников группы и пространства. При исключении участника итог изменяется даже у закрытого опроса; при восстановлении членства его голос снова учитывается.');
  root.append(intro,toolbar,status,create,hint,list,controls);
  panel.replaceChildren(root);
  function setBusy(value){
    busy=value;
    refresh.disabled=value||!roomId;rooms.disabled=value||!roomId;publish.disabled=value||!roomId;
    question.disabled=value;inputs.forEach(i=>i.disabled=value);
    add.disabled=value||inputs.length>=6;remove.disabled=value||inputs.length<=2;
    list.querySelectorAll('button').forEach(b=>b.disabled=value||b.dataset.disabled==='true');
    prev.disabled=value||page<=1;next.disabled=value||next.dataset.hasMore!=='true';
  }
  function draw(data){
    page=data.page;
    const cards=data.polls.map(p=>{
      const card=el('article','connect-polls-card');
      const badge=el('span','connect-polls-pill',p.closedAt?'Завершён':'Открыт');
      const title=el('h3','',p.question);
      card.append(badge,title,el('small','connect-polls-muted','Голосов: '+p.totalVotes+' · '+new Date(p.createdAt).toLocaleDateString('ru')));
      for(const o of p.options){
        const row=el('div','connect-polls-option');
        const pct=p.totalVotes?Math.round(o.count*100/p.totalVotes):0;
        const text=el('div','connect-polls-option-text');
        text.append(el('strong','',o.text),el('span','',o.count+' · '+pct+'%'));
        const progress=el('progress');progress.max=100;progress.value=pct;progress.setAttribute('aria-label',o.text+': '+pct+'%');
        const selected=p.ownChoice===o.id;
        const vote=button(selected?'✓ Ваш голос':'Голосовать',()=>mutate('connect/polls/'+encodeURIComponent(p.id)+'/vote',{optionId:o.id},'PATCH',null,page));
        vote.setAttribute('aria-pressed',String(selected));vote.dataset.disabled=String(!!p.closedAt||selected);
        vote.disabled=!!p.closedAt||selected;
        row.append(text,progress,vote);card.append(row);
      }
      const foot=el('div','connect-polls-actions');
      if(!p.closedAt&&p.ownChoice!==null)foot.append(button('Отозвать голос',()=>mutate('connect/polls/'+encodeURIComponent(p.id)+'/vote',{optionId:null},'PATCH',null,page)));
      if(p.canClose)foot.append(button('Закрыть опрос',()=>{
        if(window.confirm('Закрыть опрос? После закрытия изменить голос нельзя.'))mutate('connect/polls/'+encodeURIComponent(p.id)+'/close',{},'PATCH',null,page);
      }));
      if(foot.childElementCount)card.append(foot);
      return card;
    });
    list.replaceChildren(...(cards.length?cards:[el('p','connect-polls-empty','В этой группе пока нет опросов.')]));
    controls.hidden=page===1&&!data.hasMore;
    pageLabel.textContent='Страница '+page;next.dataset.hasMore=String(!!data.hasMore);
    setBusy(false);
  }
  async function load(targetPage=1,background=false) {
    if(!roomId||!active()||background&&busy)return;
    const ticket=++generation,chat=roomId;
    lastFetch=Date.now();
    if(!background){setBusy(true);status.textContent='Загрузка…';list.replaceChildren();controls.hidden=true;}
    try{
      const data=await ctx.api('connect/polls?chatId='+encodeURIComponent(chat)+'&page='+targetPage);
      if(!active()||ticket!==generation||chat!==roomId)return;
      draw(data);status.textContent='Опросы группы загружены.';
    }catch(error){
      if(!active()||ticket!==generation||chat!==roomId)return;
      list.replaceChildren();controls.hidden=true;status.textContent=error.message||'Не удалось загрузить опросы.';
      setBusy(false);
    }
  }
  async function mutate(path,body,method,onSuccess,targetPage){
    if(busy||!roomId||!active())return;
    const ticket=++generation,chat=roomId;
    setBusy(true);status.textContent='Сохранение…';
    try{
      await ctx.api(path,body,method);
      if(!active()||ticket!==generation||chat!==roomId)return;
      onSuccess?.();ctx.toast?.('Опрос обновлён');await load(targetPage);
    }catch(error){
      if(!active()||ticket!==generation||chat!==roomId)return;
      // Do not continue showing a group whose membership was revoked.
      if([401,403,404].includes(error.status)){list.replaceChildren();controls.hidden=true;}
      status.textContent=error.message||'Не удалось сохранить.';setBusy(false);
    }
  }
  rooms.onchange=()=>{
    roomId=rooms.value;
    // Preserve an unfinished draft only while viewing the same group.
    question.value='';inputs.splice(0,inputs.length,field('Ответ',80),field('Ответ',80));renderFields();
    load(1);
  };
  if(!roomId){
    status.textContent='Создайте или выберите существующий групповой чат, чтобы начать опрос.';
    create.hidden=true;hint.hidden=true;toolbar.hidden=true;return;
  }
  const dispose=()=>{generation++;mounted.delete(panel);root.remove();};
  mounted.set(panel,{
    dispose,
    update(){
      if(!active()||!roomId)return;
      const chat=(ctx.state.chats||[]).find(c=>c.id===roomId&&c.type==='group');
      if(!chat||(chat.spaceId&&!(ctx.state.spaces||[]).some(s=>s.id===chat.spaceId))){
        generation++;roomId='';list.replaceChildren();controls.hidden=true;create.hidden=true;status.textContent='Группа недоступна.';setBusy(false);return;
      }
      // A scoped WebSocket invalidation refreshes the tally, but never resets
      // the question draft or steals focus from a vote control.
      if(!busy&&Date.now()-lastFetch>250&&!list.contains(document.activeElement))void load(page,true);
    }
  });
  load(1);
  return dispose;
}
export default {id:'polls',title:'Опросы',mount,update(panel){mounted.get(panel)?.update();},unmount(panel){mounted.get(panel)?.dispose();}};
