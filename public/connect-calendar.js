const node=(tag,text='',cls='')=>{const el=document.createElement(tag);el.className=cls;el.textContent=text;return el;};
const button=(text,fn,cls='')=>{const el=node('button',text,cls);el.type='button';el.addEventListener('click',fn);return el;};
const utcDay=()=>new Date().toISOString().slice(0,10);
const dayValid=d=>typeof d==='string'&&/^\d{4}-\d{2}-\d{2}$/.test(d)&&Number.isFinite(Date.parse(d))&&new Date(d).toISOString().slice(0,10)===d;
export function shiftMonth(month, step) {
  const d=new Date(`${month}-01T00:00:00Z`);d.setUTCMonth(d.getUTCMonth()+step);
  const result=d.toISOString().slice(0,7);return /^(?:[1-9]\d{3})-(?:0[1-9]|1[0-2])$/.test(result)&&result!=='9999-12'?result:month;
}
export function monthGrid(month) {
  const first=new Date(`${month}-01T00:00:00Z`), offset=(first.getUTCDay()+6)%7;
  const last=new Date(first);last.setUTCMonth(last.getUTCMonth()+1,0);
  return [...Array(offset).fill(null),...Array.from({length:last.getUTCDate()},(_,i)=>`${month}-${String(i+1).padStart(2,'0')}`)];
}
const escaped=value=>String(value).replace(/[\x00-\x08\x0b\x0c\x0e-\x1f\x7f]/g,'').replace(/\\/g,'\\\\').replace(/\r\n|\r|\n/g,'\\n').replace(/;/g,'\\;').replace(/,/g,'\\,');
function fold(line) { const encoder=new TextEncoder();let part='',len=0,out=[];for(const c of line){const bytes=encoder.encode(c).length;if(len+bytes>75){out.push(part);part=' ';len=1;}part+=c;len+=bytes;}out.push(part);return out.join('\r\n'); }
export function makeICS(items,{now=new Date(),uid=()=>Array.from(globalThis.crypto.getRandomValues(new Uint8Array(16)),b=>b.toString(16).padStart(2,'0')).join('')}={}) {
  if(!Array.isArray(items)||items.length<1||items.length>300)throw Error('Выберите записи для экспорта');
  const stamp=now.toISOString().replace(/[-:]|\.\d{3}/g,'');
  const lines=['BEGIN:VCALENDAR','VERSION:2.0','PRODID:-//MIL1N Connect//Calendar//RU','CALSCALE:GREGORIAN'];
  for(const item of items){
    if(!dayValid(item.due)||!['event','task'].includes(item.kind)||typeof item.title!=='string'||!item.title.trim()||item.title.length>100)throw Error('Некорректная запись');
    const next=new Date(`${item.due}T00:00:00Z`);next.setUTCDate(next.getUTCDate()+1);const exclusive=next.toISOString().slice(0,10);
    if(!dayValid(exclusive))throw Error('Дата вне диапазона');
    const random=uid();if(!/^[a-zA-Z0-9-]{1,80}$/.test(random))throw Error('Некорректный идентификатор');
    lines.push('BEGIN:VEVENT',`UID:${random}@mil1n-connect.local`,`DTSTAMP:${stamp}`,`DTSTART;VALUE=DATE:${item.due.replaceAll('-','')}`,`DTEND;VALUE=DATE:${exclusive.replaceAll('-','')}`,`SUMMARY:${escaped(item.title)}`,'END:VEVENT');
  }
  return lines.map(fold).join('\r\n')+'\r\nEND:VCALENDAR\r\n';
}
const cleanups=new WeakMap();
export default {id:'calendar',title:'Календарь',unmount(panel){cleanups.get(panel)?.();cleanups.delete(panel);},mount(panel,ctx){
  let month=utcDay().slice(0,7), selected='', data=null, generation=0, busy=false, destroyed=false, kind='all', done='all';
  const spaces=()=>Array.isArray(ctx.state.spaces)?ctx.state.spaces:[];
  const preferred=ctx.state.space||ctx.current()?.spaceId;
  const root=node('section','','cc-calendar');panel.append(root);
  const status=node('p','Выберите пространство.','cc-cal-status');status.setAttribute('role','status');
  const choose=node('select');choose.setAttribute('aria-label','Пространство');
  const monthLabel=node('strong');monthLabel.setAttribute('aria-live','polite');
  const grid=node('div','','cc-cal-grid');grid.setAttribute('aria-label','Дни месяца');
  const agenda=node('div','','cc-cal-agenda');
  const filter=node('select');filter.setAttribute('aria-label','Тип записей');
  const completion=node('select');completion.setAttribute('aria-label','Состояние задач');
  for(const [v,t] of [['all','Все записи'],['event','События'],['task','Задачи'],['attending','Моё участие']]){const o=node('option',t);o.value=v;filter.append(o);}
  for(const [v,t] of [['all','Все задачи'],['open','В работе'],['done','Готовые']]){const o=node('option',t);o.value=v;completion.append(o);}
  const board=button('Открыть доску',()=>{if(!selected)return;});board.dataset.a='space-board';
  const exportMonth=button('Скачать месяц (.ics)',()=>exportItems(null));
  const tools=node('div','','cc-cal-tools');tools.append(choose,board,button('Обновить',()=>load()),filter,completion,exportMonth);
  const nav=node('div','','cc-cal-nav');const previous=button('←',()=>changeMonth(-1)), next=button('→',()=>changeMonth(1));previous.setAttribute('aria-label','Предыдущий месяц');next.setAttribute('aria-label','Следующий месяц');nav.append(previous,monthLabel,next,button('Сегодня',()=>{month=utcDay().slice(0,7);load();}));
  root.append(node('p','Календарь выбранного пространства. Сроки и события показываются по датам без часового пояса; текущий день — UTC. Изменения выполняются на доске.'),tools,nav,status,grid,node('h3','Повестка'),agenda);
  const placeholder=node('option','Выберите пространство');placeholder.value='';choose.append(placeholder);
  for(const space of spaces()){const o=node('option',space.title);o.value=space.id;choose.append(o);}if(spaces().some(s=>s.id===preferred)){choose.value=preferred;selected=preferred;}
  const still=token=>!destroyed&&root.isConnected&&token===generation;
  const visible=item=>(kind==='all'||kind===item.kind||(kind==='attending'&&item.attending))&&(item.kind!=='task'||done==='all'||(done==='done'&&item.completed)||(done==='open'&&!item.completed));
  let activeDay='';
  function render(){
    monthLabel.textContent=new Intl.DateTimeFormat('ru',{month:'long',year:'numeric',timeZone:'UTC'}).format(new Date(`${month}-01T00:00:00Z`));
    board.dataset.id=selected;board.disabled=!selected;exportMonth.disabled=busy||!data?.items.length;
    grid.replaceChildren();agenda.replaceChildren();
    const rows=data?.items.filter(visible)||[];
    for(const day of ['Пн','Вт','Ср','Чт','Пт','Сб','Вс'])grid.append(node('span',day,'cc-cal-weekday'));
    for(const date of monthGrid(month)){
      if(!date){grid.append(node('span','','cc-cal-gap'));continue;}
      const entries=rows.filter(i=>i.due===date), el=button(date.slice(8),()=>{activeDay=activeDay===date?'':date;renderAgenda();for(const d of grid.querySelectorAll('button'))d.setAttribute('aria-pressed',String(d.dataset.day===activeDay));},'cc-cal-day');
      el.dataset.day=date;el.setAttribute('aria-pressed',String(date===activeDay));el.setAttribute('aria-label',`${date}: записей ${entries.length}`);if(date===utcDay())el.setAttribute('aria-current','date');
      if(entries.length)el.append(node('small',String(entries.length),'cc-cal-count'));grid.append(el);
    }
    renderAgenda();
  }
  function renderAgenda(){agenda.replaceChildren();if(activeDay){agenda.append(button(`Все даты (выбрано ${activeDay})`,()=>{activeDay='';render();}));}
    if(!data)return;const rows=data.items.filter(visible).filter(i=>!activeDay||activeDay===i.due);
    if(!rows.length)agenda.append(node('p','Нет записей по выбранным фильтрам.'));
    for(const item of rows){const article=node('article','','cc-cal-item');article.append(node('small',`${item.due} · ${item.kind==='task'?(item.completed?'Готово':'Задача'):(item.attending?'Событие · участвую':'Событие')}`),node('strong',item.title),button('Скачать запись (.ics)',()=>exportItems(item.id)));agenda.append(article);}
    if(data.undatedCount)agenda.append(node('p',`Задач без срока на доске: ${data.undatedCount}. В календарь они не входят.`));
  }
  async function load(){const token=++generation;busy=true;data=null;activeDay='';render();if(!selected){busy=false;status.textContent='Выберите пространство.';render();return;}const id=selected,m=month;status.textContent='Загрузка…';try{const result=await ctx.api(`connect/calendar?spaceId=${encodeURIComponent(id)}&month=${encodeURIComponent(m)}`);if(!still(token))return;if(result.spaceId!==id||result.month!==m||!Array.isArray(result.items))throw Error('Ответ календаря не совпадает с запросом');data=result;status.textContent=`Записей в месяце: ${data.items.length}`;}catch{if(still(token))status.textContent='Календарь недоступен. Проверьте доступ и обновите.';}finally{if(still(token)){busy=false;render();}}}
  async function exportItems(id){if(busy||!data||!selected)return;const ticket=++generation,spaceId=selected,m=month;busy=true;render();try{const fresh=await ctx.api(`connect/calendar?spaceId=${encodeURIComponent(spaceId)}&month=${encodeURIComponent(m)}`);if(!still(ticket))return;if(fresh.spaceId!==spaceId||fresh.month!==m||!Array.isArray(fresh.items))throw Error('Некорректный ответ');const items=fresh.items.filter(x=>!id||x.id===id);if(!items.length){ctx.toast('Нет записей для экспорта');return;}if(!window.confirm(`Сохранить ${items.length} записей ${id?'выбранной даты':'всего выбранного месяца'} в незашифрованный файл .ics? Только названия и даты, Без отдельных полей описания, участников, ссылок и исходных идентификаторов. Содержимое названий сохраняется, даже если в нём есть конфиденциальная информация. Никому не отправляется.`))return;if(!still(ticket))return;const blob=new Blob([makeICS(items)],{type:'text/calendar;charset=utf-8'}),url=URL.createObjectURL(blob),a=node('a');a.href=url;a.download=`mil1n-calendar-${m}.ics`;root.append(a);a.click();a.remove();setTimeout(()=>URL.revokeObjectURL(url),1000);ctx.toast('Файл календаря подготовлен');}catch{if(still(ticket))ctx.toast('Экспорт недоступен. Проверьте доступ и обновите.');}finally{if(still(ticket)){busy=false;render();}}}
  function changeMonth(step){month=shiftMonth(month,step);load();}
  choose.addEventListener('change',()=>{selected=choose.value;load();});filter.addEventListener('change',()=>{kind=filter.value;render();});completion.addEventListener('change',()=>{done=completion.value;render();});
  const cleanup=()=>{destroyed=true;generation++;};cleanups.set(panel,cleanup);load();return cleanup;
}};
