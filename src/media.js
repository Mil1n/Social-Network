import { randomUUID } from 'node:crypto';
import { check, day } from './auth.js';

export const maxUpload = 12 * 1024 * 1024;

// Unknown formats are download-only, even if the client calls them an image.
function mediaType(data, declared) {
  const starts = hex => data.subarray(0, hex.length / 2).equals(Buffer.from(hex, 'hex'));
  const ascii = data.subarray(0,16).toString('latin1');
  if (starts('89504e470d0a1a0a')) return 'image/png';
  if (starts('ffd8ff')) return 'image/jpeg';
  if (/^GIF8[79]a/.test(ascii)) return 'image/gif';
  if (ascii.startsWith('RIFF') && ascii.slice(8,12) === 'WEBP') return 'image/webp';
  if (ascii.startsWith('RIFF') && ascii.slice(8,12) === 'WAVE') return 'audio/wav';
  if (ascii.startsWith('OggS')) return 'audio/ogg';
  if (ascii.startsWith('ID3') || (data[0] === 255 && (data[1] & 224) === 224)) return 'audio/mpeg';
  const type = declared.startsWith('audio/') ? 'audio' : 'video';
  if (starts('1a45dfa3')) return type + '/webm';
  if (ascii.slice(4,8) === 'ftyp') return type + '/mp4';
  return 'application/octet-stream';
}

export const media = {
  upload(id, data, name, declared) {
    check(data.length && data.length <= maxUpload, 'Файл пустой или больше 12 МБ');
    const file = { id: randomUUID(), name: name.replace(/[\x00-\x1f/\\]/g,'_').slice(0,160) || 'Файл',
      mime: mediaType(data, declared) };
    this.run('INSERT INTO files VALUES(?,?,?,?,?,?)', file.id,id,file.name,file.mime,Date.now(),data);
    return file;
  },

  ownFile(id, fileId, pattern = /.*/) {
    const file = this.get('SELECT id,name,mime FROM files WHERE id=? AND ownerId=?',fileId,id);
    check(file && pattern.test(file.mime), 'Недоступный файл или неподдерживаемый формат');
    return file;
  },

  withFile(item) {
    if (item.fileId) item.file = this.get('SELECT id,name,mime FROM files WHERE id=?', item.fileId);
    return item;
  },

  download(id, fileId) {
    const file = this.get('SELECT ownerId FROM files WHERE id=?',fileId);
    check(file, 'Нет файла', 404);
    const owner = file.ownerId;
    let ok = owner === id || this.get(`SELECT 1 FROM messages m JOIN members b ON b.chatId=m.chatId
      WHERE m.fileId=? AND b.userId=?`, fileId,id)
      || this.get(`SELECT 1 FROM posts p JOIN channels c ON c.id=p.channelId WHERE p.fileId=?
        AND (c.spaceId IS NULL OR c.spaceId IN (SELECT spaceId FROM spaceMembers WHERE userId=?))`, fileId,id);
    if (!ok) {
      const profile = this.person(id,owner);
      ok = profile.visible && ([profile.avatar,profile.cover,profile.music].includes(fileId)
        || this.get('SELECT 1 FROM stories WHERE fileId=? AND expiresAt>?', fileId,Date.now()));
    }
    check(ok, 'Нет доступа к файлу', 403);
    return this.get('SELECT name,mime,data FROM files WHERE id=?',fileId);
  },

  addStory(id, { fileId, text }) {
    this.ownFile(id,fileId,/^(image|video)\//);
    const storyId = randomUUID();
    this.run('INSERT INTO stories VALUES(?,?,?,?,?)',storyId,id,fileId,String(text || '').slice(0,160),Date.now()+day);
    return { id: storyId };
  },

  stories(id) {
    return this.all('SELECT * FROM stories WHERE expiresAt>? ORDER BY rowid DESC',Date.now())
      .filter(s => this.person(id,s.authorId).visible).map(s => this.withFile(s));
  }
};
