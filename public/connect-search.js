export default {
  id:'search',title:'Общий поиск',
  mount(panel,ctx){
    const e=ctx.el;
    const make=(tag,cls='',text='')=>{const node=document.createElement(tag);if(cls)node.className=cls;if(text)node.textContent=text;return node;};
    const root=make('section','cn-search'),form=make('form','cn-search-form'),field=make('label','cn-search-field'),scopeField=make('label','cn-search-field');
    const input=make('input');input.type='search';input.maxLength=120;input.minLength=2;input.required=true;input.placeholder='Например, название файла';input.autocomplete='off';
    const scope=make('select');
    for(const [value,title] of [['all','Чаты и каналы'],['chats','Только чаты'],['channels','Только мои каналы и подписки']]){
      const option=make('option','',title);option.value=value;scope.append(option);
    }
    field.append(make('span','','Поисковый запрос'),input);scopeField.append(make('span','','Где искать'),scope);
    const submit=make('button','primary','Найти');submit.type='submit';form.append(field,scopeField,submit);
    const status=make('p','cn-search-note','Введите минимум два символа.');status.setAttribute('role','status');
    const list=make('div','cn-search-list'),more=make('button','soft','Искать дальше');more.type='button';more.hidden=true;
    root.append(make('h2','','Общий поиск'),make('p','cn-search-note','Текст сообщений, публикаций и названия вложений в доступных чатах, своих каналах и подписках. Удалённые сообщения не показываются. Поиск не открывает комнаты и не отмечает сообщения прочитанными.'),form,status,list,more);
    panel.replaceChildren(root);
    let epoch=0,cursor=null,query='',selectedScope='all',count=0,busy=false;
    const active=()=>root.isConnected;
    const date=value=>{const d=new Date(value);return Number.isFinite(d.getTime())?d.toLocaleString('ru-RU'):'Без даты';};
    function result(item){
      const row=make('article','cn-search-row'),title=make('strong','',item.roomTitle||'Без названия');
      const badge=make('small','cn-search-kind',item.kind==='channel'?'Канал':'Чат');
      const head=make('div','cn-search-head');head.append(title,badge);row.append(head);
      row.append(make('small','cn-search-note',[item.authorName,date(item.createdAt)].filter(Boolean).join(' · ')));
      row.append(make('p','cn-search-snippet',item.snippet||'Совпадение'));
      if(item.attachmentName)row.append(make('small','cn-search-file','Вложение: '+item.attachmentName));
      const open=make('button','soft','Перейти к сообщению');open.type='button';
      open.onclick=async()=>{if(!active()||open.disabled)return;open.disabled=true;try{await ctx.openRoom(item.roomId,item.messageId);}catch(err){ctx.toast(err.message||'Сообщение недоступно');if(active())open.disabled=false;}};
      row.append(open);return row;
    }
    async function request(append=false){
      const token=++epoch;
      busy=true;more.disabled=true;submit.disabled=true;
      status.textContent='Поиск…';
      const params=new URLSearchParams({q:query,scope:selectedScope,limit:'20'});
      if(append&&cursor)params.set('cursor',cursor);
      try{
        const data=await ctx.api('connect/search?'+params.toString());
        if(!active()||token!==epoch)return;
        if(!append){count=0;list.replaceChildren();}
        for(const item of data.items)list.append(result(item));
        count+=data.items.length;cursor=data.nextCursor;more.hidden=!cursor;
        status.textContent=(count?'Найдено: '+count:'Совпадений пока нет.')+(cursor?' Можно продолжить поиск в более ранних сообщениях.':' Доступная история просмотрена.');
      }catch(err){
        if(!active()||token!==epoch)return;
        status.textContent='Не удалось выполнить поиск: '+err.message;
      }finally{if(active()&&token===epoch){busy=false;more.disabled=false;submit.disabled=false;}}
    }
    form.onsubmit=event=>{
      event.preventDefault();query=input.value.trim();if(query.length<2)return;
      selectedScope=scope.value;cursor=null;count=0;list.replaceChildren();more.hidden=true;request();
    };
    more.onclick=()=>{if(!busy&&cursor)request(true);};
  }
};
