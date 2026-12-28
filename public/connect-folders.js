const route='connect/folders';
const mounted=new WeakMap();
export default {id:'folders',title:'Папки чатов',update(panel){mounted.get(panel)?.();},unmount(panel){mounted.delete(panel);},mount(panel,ctx){
  const {el,api}=ctx;
  let data=ctx.state.connectFolders||{folders:[],prefs:[]},busy=false,mutationEpoch=0;
  const root=el('section','cf-panel');
  const title=el('h3','','Личные папки');
  const intro=el('p','cf-note','Эти настройки видны только вам и синхронизируются между устройствами. Архив скрывает чат из обычного списка, но не удаляет его и не отключает уведомления. Архивирование снимает закрепление; закрепление возвращает чат из архива. Папка сохраняется в обоих случаях.');
  const status=el('p','cf-status');status.setAttribute('role','status');
  const add=el('form','cf-create');
  const name=el('input');name.required=true;name.maxLength=80;name.placeholder='Например, Работа';name.setAttribute('aria-label','Название папки');
  const create=el('button','primary','Создать папку');create.type='submit';add.append(name,create);
  const folders=el('div','cf-folders');
  const search=el('input');search.type='search';search.placeholder='Найти чат';search.setAttribute('aria-label','Найти чат');
  const filter=el('select');filter.setAttribute('aria-label','Фильтр чатов');
  const choices=[['all','Все чаты'],['pinned','Закреплённые'],['archived','Архив'],['unfiled','Без папки']];
  const filters=el('div','cf-filters');filters.append(search,filter);
  const rooms=el('div','cf-rooms'),nav=el('div','cf-actions');
  const pendingFolders=new Map();
  let offset=0;
  const prev=button('Назад',()=>{offset=Math.max(0,offset-20);renderRooms();});
  const next=button('Далее',()=>{offset+=20;renderRooms();});nav.append(prev,next);
  root.append(title,intro,add,folders,filters,status,rooms,nav);panel.append(root);
  function button(text,fn,cls='soft'){const b=el('button',cls,text);b.type='button';b.onclick=fn;return b;}
  function pref(id){return data.prefs.find(p=>p.chatId===id)||{folderId:null,pinned:false,archived:false};}
  function controls(){for(const b of root.querySelectorAll('button[data-write],button[type=submit]'))b.disabled=busy;}
  async function mutate(path,method,body,after){
    if(busy||!root.isConnected)return;
    busy=true;mutationEpoch++;controls();status.textContent='Сохранение…';
    try{
      const updated=await api(route+path,body,method);
      if(!root.isConnected)return;
      data=updated;ctx.state.connectFolders=updated;after?.();
      renderAll();status.textContent='Сохранено.';ctx.refresh();
    }catch(error){if(root.isConnected)status.textContent=error.message||'Не удалось сохранить.';}
    finally{busy=false;if(root.isConnected)controls();}
  }
  function write(text,fn,cls='soft'){const b=button(text,fn,cls);b.dataset.write='1';return b;}
  function option(value,text){const o=el('option','',text);o.value=value;return o;}
  function renderFolders(){
    const keep=filter.value;filter.replaceChildren(...choices.map(([id,text])=>option(id,text)));
    for(const folder of data.folders)filter.append(option('folder:'+folder.id,folder.name));
    filter.value=keep||'all';if(filter.selectedIndex<0)filter.value='all';
    folders.replaceChildren();
    if(!data.folders.length)folders.append(el('small','','Папок пока нет.'));
    for(const f of data.folders){
      const row=el('article','cf-folder'),cnt=data.prefs.filter(p=>p.folderId===f.id).length;
      const label=el('strong','',f.name+' · '+cnt);
      const actions=el('div','cf-actions');
      actions.append(write('Переименовать',()=>{
        const value=prompt('Новое имя папки',f.name);
        if(value!==null&&value.trim()&&value.length<=80)mutate('/folder/'+encodeURIComponent(f.id),'PATCH',{name:value});
      }),write('Удалить',()=>{
        if(cnt)return status.textContent='Сначала перенесите чаты из этой папки.';
        if(confirm('Удалить пустую папку? Чаты и сообщения останутся.'))mutate('/folder/'+encodeURIComponent(f.id),'DELETE',{},()=>{
          if(filter.value==='folder:'+f.id){filter.value='all';offset=0;}
        });
      }));
      row.append(label,actions);folders.append(row);
    }
  }
  function renderRooms(){
    const q=search.value.trim().toLowerCase();
    const available=(ctx.state.chats||[]).filter(c=>!c.spaceId||(ctx.state.spaces||[]).some(s=>s.id===c.spaceId));
    const list=available.filter(c=>{
      const p=pref(c.id),f=filter.value;
      return String(c.title||'').toLowerCase().includes(q) &&
        (f==='all'||f==='pinned'&&p.pinned||f==='archived'&&p.archived||f==='unfiled'&&!p.folderId||f==='folder:'+p.folderId);
    });
    offset=Math.min(offset,Math.max(0,Math.floor((list.length-1)/20)*20));
    rooms.replaceChildren();
    if(!list.length)rooms.append(el('p','cf-note','Подходящих чатов нет.'));
    for(const chat of list.slice(offset,offset+20)){
      const p=pref(chat.id),row=el('article','cf-room'),detail=el('div','cf-detail');
      const open=button(chat.title||'Чат',()=>{ctx.close();ctx.openRoom(chat.id);},'cf-open');
      detail.append(open,el('small','',p.archived?'В архиве':p.pinned?'Закреплён':'Обычный чат'));
      const picker=el('select');picker.setAttribute('aria-label','Папка для '+(chat.title||'чата'));
      picker.append(option('','Без папки'));for(const f of data.folders)picker.append(option(f.id,f.name));
      picker.value=pendingFolders.get(chat.id)??p.folderId??'';
      if(picker.selectedIndex<0)picker.value=p.folderId||'';
      picker.onchange=()=>pendingFolders.set(chat.id,picker.value);
      const assign=write('Переместить',()=>mutate('/chat/'+encodeURIComponent(chat.id),'PATCH',{folderId:picker.value||null},()=>pendingFolders.delete(chat.id)));
      const actions=el('div','cf-actions');actions.append(picker,assign,
        write(p.pinned?'Открепить':'Закрепить',()=>mutate('/chat/'+encodeURIComponent(chat.id),'PATCH',{pinned:!p.pinned})),
        write(p.archived?'Вернуть из архива':'В архив',()=>mutate('/chat/'+encodeURIComponent(chat.id),'PATCH',{archived:!p.archived})));
      row.append(detail,actions);rooms.append(row);
    }
    prev.disabled=offset===0||busy;next.disabled=offset+20>=list.length||busy;
    controls();
  }
  function renderAll(){renderFolders();renderRooms();}
  add.onsubmit=e=>{e.preventDefault();e.stopPropagation();if(name.value.trim())mutate('/folder','POST',{name:name.value},()=>{name.value='';});};
  search.oninput=filter.onchange=()=>{offset=0;renderRooms();};
  search.onkeydown=e=>{if(e.key==='Enter'){e.preventDefault();e.stopPropagation();}};
  renderAll();
  let lastRooms=JSON.stringify((ctx.state.chats||[]).map(c=>[c.id,c.title,c.spaceId])),lastSpaces=JSON.stringify((ctx.state.spaces||[]).map(s=>s.id));
  mounted.set(panel,()=>{
    if(busy||!root.isConnected)return;
    const next=ctx.state.connectFolders||data,roomKey=JSON.stringify((ctx.state.chats||[]).map(c=>[c.id,c.title,c.spaceId])),spaceKey=JSON.stringify((ctx.state.spaces||[]).map(s=>s.id));
    if(JSON.stringify(next)!==JSON.stringify(data)||roomKey!==lastRooms||spaceKey!==lastSpaces){data=next;lastRooms=roomKey;lastSpaces=spaceKey;renderAll();}
  });
  // Refresh current private snapshot on tab entry. Ignore detached mounts.
  const initialEpoch=mutationEpoch;
  api(route).then(updated=>{if(root.isConnected&&!busy&&mutationEpoch===initialEpoch){data=updated;ctx.state.connectFolders=updated;renderAll();}}).catch(error=>{if(root.isConnected)status.textContent=error.message||'Не удалось загрузить папки.';});
}};
