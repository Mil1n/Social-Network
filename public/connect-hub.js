import polls from './connect-polls.js';
import folders from './connect-folders.js';
import search from './connect-search.js';
import notes from './connect-notes.js';
import calendar from './connect-calendar.js';
import privacy from './connect-privacy.js';

const modules = [polls,folders,search,notes,calendar,privacy];
const labels = {
  polls:['📊','Решения в группе'],folders:['📁','Личный порядок'],search:['🔎','Доступные сообщения'],
  notes:['📝','Твои записи'],calendar:['📅','События и задачи'],privacy:['🔒','Доступ и защита']
};
let root, panel, selectedModule, context, cleanup;
function unmount(){
  try { if(selectedModule?.unmount) selectedModule.unmount(panel,context); else cleanup?.(); } catch(error) { console.error('Connect module cleanup',error); }
  cleanup=null;
}
function make(tag, cls, text) {
  const node=document.createElement(tag);
  if(cls)node.className=cls;
  if(text!==undefined)node.textContent=text;
  return node;
}
export function disposeConnect() {
  unmount();
  panel?.remove();
  selectedModule=panel=root=context=null;
}
export function mountConnect(shell,ctx,id='polls') {
  disposeConnect();
  root=shell;context=ctx;
  const banner=make('div','connect-banner');
  const mark=make('img');mark.src='/connect.svg';mark.alt='';
  const headline=make('div');
  headline.append(make('small','','MIL1N / CONNECT 3.0'),make('h2','','Связь, задачи, сообщество'),make('p','','Шесть инструментов для личного пространства и совместной работы.'));
  banner.append(mark,headline);
  const tabs=make('div','connect-tabs');
  tabs.setAttribute('role','group');tabs.setAttribute('aria-label','Разделы MIL1N Connect');
  const body=make('div','connect-body');
  shell.replaceChildren(banner,tabs,body);
  for(const module of modules) {
    const button=make('button','connect-tab');button.type='button';button.dataset.connectTab=module.id;
    const symbol=make('span','connect-tab-icon',labels[module.id][0]);symbol.setAttribute('aria-hidden','true');
    const text=make('span','connect-tab-label');text.append(make('strong','',module.title),make('small','',labels[module.id][1]));
    button.append(symbol,text);button.onclick=()=>select(module.id);tabs.append(button);
  }
  function select(key){
    const module=modules.find(m=>m.id===key)||modules[0];
    unmount();
    panel?.remove();
    panel=make('section','connect-panel');panel.dataset.connectPanel=module.id;
    body.replaceChildren(panel);selectedModule=module;
    for(const button of tabs.children)button.setAttribute('aria-pressed',String(button.dataset.connectTab===module.id));
    const mounted=panel;
    try{
      const result=module.mount(mounted,ctx);
      if(typeof result==='function')cleanup=result;
      Promise.resolve(result).catch(error=>{
        if(mounted.isConnected&&panel===mounted){mounted.replaceChildren(make('p','danger','Не удалось открыть раздел: '+(error.message||'ошибка')));}
      });
    }catch(error){console.error('Connect module',module.id,error);mounted.replaceChildren(make('p','danger','Раздел недоступен. Остальные функции продолжают работать.'));}
  }
  select(id);
}
export function updateConnect(){
  if(!root?.isConnected||!panel?.isConnected)return;
  try { selectedModule?.update?.(panel,context); } catch(error) { console.error('Connect module refresh',error); }
}
