// End-to-end Connect 3.0 test with independent authenticated browsers and only
// synthetic, in-memory fixture data. No external URL or real media is loaded.
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { readFile } from 'node:fs/promises';
import { chromium } from 'playwright-core';
import { Store } from '../src/store.js';
import { createApp } from '../src/server.js';

const db=new Store(':memory:');db.load();
const password='synthetic-example-password';
const alice=await db.register({username:'fixture_alice',displayName:'Алиса',password});
const bob=await db.register({username:'fixture_bob',displayName:'Борис',password});
const outsider=await db.register({username:'fixture_out',displayName:'Тестовый аккаунт',password});
const chat=db.createChat(alice.id,{title:'Команда · демо',memberIds:[bob.id]});
const msg=db.sendMessage(alice.id,chat.id,{text:'Наш тестовый план: обсуждаем встречу в субботу.'});
const space=db.createSpace(alice.id,{title:'Команда Connect',color:'#6556df'});
db.addSpaceItem(alice.id,space.id,{kind:'event',title:'Встреча команды',due:new Date().toISOString().slice(0,10),detail:'Приватная тестовая заметка'});
const server=createApp(db);server.listen(0,'127.0.0.1');await once(server,'listening');
const root='http://127.0.0.1:'+server.address().port;
const browser=await chromium.launch({executablePath:process.env.CHROMIUM || '/usr/bin/chromium'});
const errors=[];
const delay=ms=>new Promise(r=>setTimeout(r,ms));
async function login(username,width=390,height=844){
  const page=await browser.newPage({viewport:{width,height},acceptDownloads:true});
  page.setDefaultTimeout(7500);
  page.on('pageerror',e=>errors.push(String(e)));
  page.on('console',m=>{if(m.type()==='error'&&m.text().includes('Connect module'))errors.push(m.text());});
  await page.route('**/*',route=>route.request().url().startsWith(root+'/')?route.continue():route.abort());
  await page.goto(root);await page.locator('#login').waitFor();
  await page.locator('[name=username]').fill(username);await page.locator('[name=password]').fill(password);await page.locator('#login .primary').click();
  await page.locator('#app').waitFor();
  return page;
}
const panel=p=>p.locator('.connect-panel');
async function openHub(p,tab){
  if(await p.locator('#modal').isVisible())await p.locator('#modal [data-a=close]').click();
  if(await p.locator('#app.open').count()&&await p.locator('#header [data-a=back]').isVisible())await p.locator('#header [data-a=back]').click();
  await p.locator('#listHeading [data-a=connect]').click();
  await p.locator('[data-connect-tab="'+tab+'"]').click();
  await p.locator('[data-connect-panel="'+tab+'"]').waitFor();
}
async function tab(p,id){await p.locator('[data-connect-tab="'+id+'"]').click();await p.locator('[data-connect-panel="'+id+'"]').waitFor();}
const button=(p,name)=>panel(p).getByRole('button',{name,exact:true});
async function waitText(locator,text){await locator.getByText(text,{exact:false}).first().waitFor();}
try{
  const a=await login(alice.username,1440,930);
  const a2=await login(alice.username,390,844);
  const b=await login(bob.username,390,844);
  const x=await login(outsider.username,320,640);
  assert.match(await a.title(),/MIL1N Connect/);
  await openHub(a,'polls');
  await a.locator('.connect-polls-toolbar select').selectOption(chat.id);
  await panel(a).getByLabel('Вопрос',{exact:true}).fill('Где встретимся?');
  await panel(a).getByLabel('Вариант 1',{exact:true}).fill('Парк');
  await panel(a).getByLabel('Вариант 2',{exact:true}).fill('Кафе');
  await button(a,'Создать опрос').click();
  await waitText(panel(a),'Где встретимся?');
  await openHub(b,'polls');
  await b.locator('.connect-polls-toolbar select').selectOption(chat.id);
  await waitText(panel(b),'Где встретимся?');
  await panel(b).locator('.connect-polls-option').filter({hasText:'Кафе'}).getByRole('button',{name:'Голосовать'}).click();
  await waitText(panel(b),'✓ Ваш голос');
  // Explicit refresh also works; only an authorized peer can see the tally.
  await button(a,'Обновить').click();
  await waitText(panel(a),'Голосов: 1');
  await openHub(x,'polls');
  await waitText(panel(x),'Создайте или выберите существующий групповой чат');
  if(process.env.CONNECT_SCREENSHOTS==='1'){
    await a.locator('#toast').waitFor({state:'hidden',timeout:6000});
    await a.locator('#modal').evaluate(d=>{d.scrollTop=0;});
    await a.screenshot({path:'docs/connect-studio.png',animations:'disabled'});
  }
  await tab(a,'folders');
  await panel(a).getByRole('textbox',{name:'Название папки'}).fill('Команда');
  await button(a,'Создать папку').click();
  await waitText(panel(a).locator('.cf-folders'),'Команда');
  const folderRoom=panel(a).locator('.cf-room').filter({hasText:'Команда · демо'});
  await folderRoom.getByRole('combobox').selectOption({label:'Команда'});
  await folderRoom.getByRole('button',{name:'Переместить'}).click();
  await folderRoom.getByRole('button',{name:'Закрепить',exact:true}).click();
  await waitText(folderRoom,'Закреплён');
  await openHub(a2,'folders');
  await waitText(panel(a2).locator('.cf-folders'),'Команда');
  await waitText(panel(a2).locator('.cf-room').filter({hasText:'Команда · демо'}),'Закреплён');
  await openHub(b,'folders');
  await waitText(panel(b),'Папок пока нет.');
  await tab(a,'notes');
  await panel(a).getByLabel('Название',{exact:true}).fill('Моя личная заметка');
  await panel(a).getByLabel('Текст заметки',{exact:true}).fill('Тестовый приватный текст.');
  await panel(a).getByLabel('Теги через запятую (до 12)',{exact:true}).fill('работа, идеи');
  await button(a,'Сохранить заметку').click();
  await waitText(panel(a),'Моя личная заметка');
  await openHub(a2,'notes');
  await waitText(panel(a2),'Моя личная заметка');
  await panel(a2).getByRole('button',{name:/Моя личная заметка/}).click();
  await panel(a2).getByLabel('Текст заметки',{exact:true}).waitFor();
  await a2.waitForFunction(()=>document.querySelector('.connect-panel textarea[aria-label="Текст заметки"]')?.value==='Тестовый приватный текст.');
  await tab(b,'notes');
  assert.equal(await panel(b).getByText('Моя личная заметка',{exact:true}).count(),0);
  await tab(b,'search');
  await panel(b).locator('input[type=search],input[type=text]').first().fill('тестовый план');
  await button(b,'Найти').click();
  await waitText(panel(b),'Наш тестовый план');
  await button(b,'Перейти к сообщению').click();
  await b.locator('#m-'+msg.id).waitFor();
  await tab(a,'calendar');
  await panel(a).getByRole('combobox',{name:'Пространство'}).selectOption(space.id);
  await waitText(panel(a),'Встреча команды');
  a.once('dialog',dialog=>dialog.accept());
  const download=await Promise.all([a.waitForEvent('download'),button(a,'Скачать месяц (.ics)').click()]).then(r=>r[0]);
  const ics=await readFile(await download.path(),'utf8');
  assert.match(ics,/BEGIN:VCALENDAR/);assert.match(ics,/Встреча команды/);assert.ok(!ics.includes('Приватная тестовая заметка'));
  await button(a,'Открыть доску').click();
  await a.locator('#modal').getByText('Доска · Команда Connect').waitFor();
  await openHub(a,'privacy');
  await waitText(panel(a),'Двухфакторный вход');
  const preset=panel(a).getByRole('button',{name:/Выбрать:.*контакт/i});
  await preset.click();
  await button(a,'Подтвердить применение').click();
  await waitText(panel(a),'Настройки приватности обновлены.');
  await button(a,'Вернуть настройки до изменения').click();
  await button(a,'Подтвердить возврат').click();
  // Check layouts on desktop, narrow mobile and ordinary mobile.
  for(const [p,width] of [[a,1440],[a2,390],[x,320]]){
    await openHub(p,'polls');
    for(const id of ['polls','folders','search','notes','calendar','privacy']){
      await tab(p,id);
      await delay(120);
      assert.ok(await p.evaluate(()=>document.body.scrollWidth)<=width+1,id+' body overflow');
      assert.ok(await p.locator('#modal').evaluate(d=>d.scrollWidth-d.clientWidth)<=2,id+' modal overflow');
    }
  }
  assert.deepEqual(errors,[]);
  console.log('Connect: polls, private folders, notes with two devices, authorized message search, calendar ICS, privacy, 320/390/1440 layouts OK.');
}finally{
  await browser.close();
  await new Promise(resolve=>server.close(resolve));
  for(let i=0;i<20&&db.online.size;i++)await delay(25);
  await delay(50);db.sql.close();
}
