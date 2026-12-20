// End-to-end smoke test against an isolated, in-memory app.
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { chromium } from 'playwright-core';
import { server } from '../src/server.js';

const browser = await chromium.launch({
  executablePath: process.env.CHROMIUM || '/usr/bin/chromium',
  args: ['--use-fake-device-for-media-stream', '--use-fake-ui-for-media-stream']
});
server.listen(0, '127.0.0.1');
await once(server, 'listening');
const root = 'http://127.0.0.1:' + server.address().port;
const errors = [];
const click = (p,a) => p.locator('[data-a="' + a + '"]:visible').first().click();
const fill = (p, name, value) => p.locator('[name="' + name + '"]:visible').first().fill(value);
const submit = p => p.locator('dialog form > button.primary').click();

async function register(name,width) {
  const page = await browser.newPage({ viewport: { width, height: 812 }, permissions: ['microphone'] });
  page.setDefaultTimeout(5000);
  page.on('pageerror', e => { errors.push(e); console.error(e); });
  page.on('console', m => { if (m.type() === 'warning') console.log(m.text().slice(0,120)); });
  page.on('response', r => { if (r.status() >= 400 && !r.url().endsWith('state')) console.log(r.url(),r.status()); });
  await page.goto(root);
  await click(page,'register');
  await fill(page,'username',name);
  await fill(page,'password','sample_password');
  await page.locator('#register .primary').click();
  await page.locator('#app').waitFor();
  return page;
}

try {
  const a = await register('sasha',1280);
  const b = await register('masha',390);
  await a.locator('[data-id="contacts"]').first().click();
  await a.locator('#directory .row').filter({hasText:'masha'}).click();
  await click(a,'add');
  await b.locator('[data-id="contacts"]').first().click();
  await click(b,'accept');
  await a.locator('#directory [data-a="direct"]').click();
  await a.locator('#header').getByText('masha').waitFor();
  await a.locator('#draft').fill('Увидимся вечером?');
  await a.locator('#draft').press('Enter');
  await b.locator('[data-id="chats"]').click();
  await b.locator('#directory .row .count').waitFor();
  await b.locator('#directory .row').first().click();
  await b.locator('#feed').getByText('Увидимся вечером?').waitFor();
  await a.locator('.seen').waitFor();
  await click(b,'message');
  await click(b,'reply');
  await b.locator('#draft').fill('Да!');
  await a.locator('#status').filter({ hasText:'печатает' }).waitFor();
  await b.locator('#send .primary').click();
  await a.locator('#feed .quote').waitFor();
  await a.locator('.bubble').last().click({button:'right'});
  await click(a,'pin');
  await b.locator('#tools .pinned').waitFor();
  await a.locator('#file').setInputFiles({ name:'plan.txt',mimeType:'text/plain',buffer:Buffer.from('test') });
  await a.locator('#send .primary').click();
  await b.locator('a[download="plan.txt"]').waitFor();
  await click(a,'voice');
  await a.locator('#mic.recording').waitFor();
  await a.waitForTimeout(600);
  await click(a,'voice');
  await a.locator('#context').getByText(/Голосовое/).waitFor();
  await a.locator('#send .primary').click();
  await b.locator('#feed audio').waitFor();
  await b.waitForFunction(() => document.querySelector('#feed audio')?.readyState >= 1);
  assert.equal(await b.evaluate(() => document.body.scrollWidth),390);
  await click(b,'back');
  await click(b,'settings');
  await click(b,'appearance');
  await b.selectOption('[name=theme]','dark');
  await submit(b);
  await b.locator('body.dark').waitFor();
  await click(b,'new');
  await click(b,'new-group');
  await fill(b,'title','Поход');
  await b.check('[name=member]');
  await submit(b);
  await a.locator('#directory').getByText('Поход').waitFor();
  await click(b,'back');
  await click(b,'settings');
  await click(b,'edit-profile');
  await fill(b,'mood','Отдых');
  const picture = {name:'avatar.gif', mimeType:'image/gif',
    buffer:Buffer.from('R0lGODlhAQABAIAAAAAAAP///ywAAAAAAQABAAACAUwAOw==','base64')};
  await b.locator('input[name=avatar]').setInputFiles(picture);
  await submit(b);
  await b.locator('.my-avatar img').waitFor();
  await click(b,'new-story');
  await b.locator('input[name=file]').setInputFiles(picture);
  await fill(b,'text','Снова в городе');
  await submit(b);
  await click(a,'story');
  await a.locator('.story').getByText('Снова в городе').waitFor();
  await click(a,'close');

  await click(a,'new');
  await click(a,'new-space');
  await fill(a,'title','Север');
  await submit(a);
  await click(a,'invite-space');
  await submit(a);
  const invite = await a.locator('[name=key]').inputValue();
  await click(a,'close');
  await click(b,'new');
  await click(b,'join');
  await fill(b,'invite',invite);
  await submit(b);
  await b.locator('.space').getByText('Север').waitFor();
  await click(a,'new');
  await click(a,'new-channel');
  await fill(a,'title','Афиша');
  await submit(a);
  await a.locator('#header').getByText('Афиша').waitFor();
  await b.locator('#directory .row').filter({hasText:'Афиша'}).click();
  await b.locator('#header').getByText('Афиша').waitFor();
  await a.locator('#draft').fill('Смотрим кино в пятницу');
  await a.locator('#send .primary').click();
  await a.locator('#feed').getByText('Смотрим кино в пятницу').waitFor();
  await b.locator('#feed').getByText('Смотрим кино в пятницу').waitFor();
  await click(b,'subscribe');
  await click(b,'back');
  await click(b,'settings');
  await click(b,'privacy');
  await b.selectOption('[name=messages]','contacts');
  await submit(b);
  await b.locator('#modal').waitFor({state:'hidden'});
  await b.reload();
  await b.locator('body.dark #app').waitFor();
  await click(b,'settings');
  await click(b,'logout');
  await b.locator('#login').waitFor();
  assert.deepEqual(errors,[]);
  console.log('Desktop + mobile: contacts, chat, receipts, typing, replies, pin, file, voice, theme, group, avatar, story, invite, space, channel, privacy, logout OK');
} catch (error) {
  for (const context of browser.contexts()) for (const page of context.pages()) {
    console.error((await page.locator('body').innerText()).slice(-500));
  }
  throw error;
} finally {
  await browser.close();
  server.close();
}
