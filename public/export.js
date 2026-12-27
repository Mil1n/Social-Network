// Generate a portable, human-readable snapshot. Never include session tokens,
 // internal identifiers, or attachment bytes.
export function conversationText(title, thread, authorName) {
  const clean = value => String(value ?? '').replace(/[\r\n]+/g, ' ').trim();
  const lines = [clean(title), 'Экспорт переписки • вложения не включены', ''];
  for (const row of thread) {
    if (row.deletedAt) continue;
    const time = typeof row.createdAt === 'string' || typeof row.createdAt === 'number' ? new Date(row.createdAt) : null;
    const stamp = time && Number.isFinite(time.getTime()) ? time.toISOString() : '';
    lines.push('[' + stamp + '] ' + clean(authorName(row.authorId)), String(row.text ?? ''));
    if (row.file?.name) lines.push('[Файл: ' + clean(row.file.name) + ']');
    if (row.sticker) lines.push('[Стикер: ' + clean(row.sticker) + ']');
    if (row.attachmentUrl && /^https?:\/\//i.test(row.attachmentUrl)) lines.push(clean(row.attachmentUrl));
    lines.push('');
  }
  return lines.join('\n');
}
