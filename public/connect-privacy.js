/** Personal Privacy Center. No storage, external requests or automatic account changes. */
const BASE = 'connect/privacy';
const FIELDS = ['visibility', 'activity', 'messages'];
const LABELS = {
  visibility: 'Профиль и истории',
  activity: 'Видимость активности',
  messages: 'Кто может писать лично',
};
const MODES = { all: 'Все', contacts: 'Мои контакты', none: 'Никто' };
const PRESETS = {
  contacts: { title: 'Только контакты', text: 'Профиль, активность и личные сообщения — только принятые контакты.',
    settings: { visibility: 'contacts', activity: 'contacts', messages: 'contacts' } },
  strict: { title: 'Строгий режим', text: 'Скрыть профиль и активность, запретить личные сообщения. В общих группах сообщения остаются видимыми участникам.',
    settings: { visibility: 'none', activity: 'none', messages: 'none' } },
};
const mounted = new WeakMap();
const copySettings = settings => Object.fromEntries(FIELDS.map(key => [key, settings?.[key]]));
const validSettings = settings => !!settings && FIELDS.every(key => Object.hasOwn(MODES, settings[key]));
const same = (a, b) => validSettings(a) && validSettings(b) && FIELDS.every(key => a[key] === b[key]);
const date = value => {
  const d = new Date(value);
  return value == null || !Number.isFinite(d.getTime()) ? '—' :
    d.toLocaleString('ru-RU', { dateStyle: 'medium', timeStyle: 'short' });
};

function mount(panel, ctx) {
  const d = panel.ownerDocument || document;
  const make = (tag, cls, value) => {
    const node = d.createElement(tag);
    if (cls) node.className = cls;
    if (value !== undefined) node.textContent = String(value);
    return node;
  };
  const button = (label, action, cls = '') => {
    const btn = make('button', 'cp-button ' + cls, label);
    btn.type = 'button';
    btn.addEventListener('click', action);
    return btn;
  };
  const note = value => make('p', 'cp-note', value);
  const ownId = typeof ctx.userId === 'function' ? ctx.userId() : ctx.userId || ctx.state?.me?.id;
  let alive = true, generation = 0, data = null, busy = false, pending = null, undo = null;
  const root = make('section', 'cp-privacy');
  const top = make('div', 'cp-top');
  const title = make('div');
  title.append(make('h2', '', 'Центр приватности'), note('Только настройки и активные сеансы вашего аккаунта.'));
  const reload = button('Обновить', () => load());
  top.append(title, reload);
  const status = note('Загрузка…');
  status.setAttribute('role', 'status');
  status.setAttribute('aria-live', 'polite');
  const content = make('div', 'cp-grid');
  root.append(top, status, content);
  panel.replaceChildren(root);

  function still(ticket) {
    const currentId = typeof ctx.userId === 'function' ? ctx.userId() : ctx.userId || ctx.state?.me?.id;
    return alive && root.isConnected && ticket === generation &&
      (!ownId || (currentId === ownId && (!ctx.state?.me?.id || ctx.state.me.id === ownId)));
  }
  function report(message, error = false) {
    status.textContent = message;
    status.dataset.error = String(error);
  }
  function card(name, description) {
    const section = make('section', 'cp-card');
    section.append(make('h3', '', name));
    if (description) section.append(note(description));
    return section;
  }
  function showSettings(section, settings, target) {
    const list = make('dl', 'cp-settings');
    for (const key of FIELDS) {
      list.append(make('dt', '', LABELS[key]),
        make('dd', '', (MODES[settings[key]] || '—') + (target ? ' → ' + MODES[target[key]] : '')));
    }
    section.append(list);
  }
  function confirmActions(section, titleText) {
    const actions = make('div', 'cp-actions');
    const confirm = button(titleText, perform, 'cp-danger');
    confirm.disabled = busy;
    const cancel = button('Отмена', () => { if (!busy) { pending = null; render(); } });
    cancel.disabled = busy;
    actions.append(confirm, cancel);
    section.append(actions);
    return cancel;
  }
  function selectPending(action) {
    if (busy || !data || !still(generation)) return;
    pending = action;
    render();
    content.querySelector('.cp-confirm button:last-child')?.focus();
  }

  function settingsCard() {
    const section = card('Кто видит ваши данные', 'Действующие правила личного аккаунта. Имя и логин остаются видимыми. В общих группах сообщения видны участникам; блокировки и правила личных сообщений не скрывают историю общих групп.');
    showSettings(section, data.settings);
    const presets = make('div', 'cp-list');
    for (const [id, preset] of Object.entries(PRESETS)) {
      const row = make('article', 'cp-row');
      row.append(make('strong', '', preset.title), note(preset.text));
      const apply = button('Выбрать: ' + preset.title, () => {
        selectPending({ kind: 'preset', preset: id, before: copySettings(data.settings), target: copySettings(preset.settings) });
      });
      apply.disabled = busy || same(data.settings, preset.settings);
      row.append(apply);
      presets.append(row);
    }
    section.append(presets);
    if (undo && same(data.settings, undo.expected)) {
      const restore = button('Вернуть настройки до изменения', () => {
        selectPending({ kind: 'restore', before: copySettings(data.settings), target: copySettings(undo.settings) });
      });
      restore.disabled = busy;
      section.append(restore, note('Возврат доступен до закрытия раздела или изменения настроек в другой сессии.'));
    }
    if (pending && ['preset', 'restore'].includes(pending.kind)) {
      const box = make('div', 'cp-confirm');
      box.append(make('strong', '', 'Проверьте изменения перед сохранением'));
      showSettings(box, pending.before, pending.target);
      box.append(note('Нажмите подтверждение, чтобы изменить только эти три поля вашего профиля. Это не удаляет уже отправленные сообщения.'));
      confirmActions(box, pending.kind === 'restore' ? 'Подтвердить возврат' : 'Подтвердить применение');
      section.append(box);
    }
    section.append(note('Отдельные значения можно также изменить в обычных настройках «Приватность и блокировки».'));
    return section;
  }

  function securityCard() {
    const section = card('Защита аккаунта', 'Проверочный список, а не диагностика пароля или устройства.');
    const two = make('div', 'cp-check');
    two.dataset.state = data.twoFactor ? 'good' : 'attention';
    two.append(make('strong', '', 'Двухфакторный вход'), make('span', 'cp-badge', data.twoFactor ? 'Включён' : 'Не включён'));
    section.append(two, note('Для настройки или изменения 2FA откройте обычные настройки аккаунта → «Двухфакторный вход». Этот раздел не запрашивает пароль или коды.'));
    const list = make('ul', 'cp-checklist');
    for (const item of [
      'Используйте уникальный пароль, не повторяющийся на других сайтах.',
      'Храните резервный код 2FA отдельно от пароля и не отправляйте его в чатах.',
      'Проверяйте список активных сеансов и завершайте только те, которые узнаёте как ненужные.',
      'Проверяйте адрес сервера и HTTPS перед входом; этот раздел не проверяет соединение.',
    ]) list.append(make('li', '', item));
    section.append(list);
    const caveat = make('div', 'cp-caveat');
    caveat.append(make('strong', '', 'Самостоятельное размещение ≠ сквозное шифрование'),
      note('MIL1N Connect не реализует сквозное шифрование сообщений (E2EE). Сервер и резервные копии SQLite могут содержать сохранённые сообщения и вложения. Доступ к ним контролирует владелец сервера; удаление или смена приватности не гарантируют исчезновение ранее сохранённых копий.'));
    section.append(caveat);
    return section;
  }

  function sessionsCard() {
    const section = card('Активные сеансы · ' + data.sessionCount, 'Показываются только ваши действующие сеансы. Время отображается в часовом поясе устройства. Секреты и необработанные данные браузера не показываются.');
    const rows = make('div', 'cp-list');
    const sessions = Array.isArray(data.sessions) ? data.sessions : [];
    for (const [i, session] of sessions.entries()) {
      const row = make('article', 'cp-row');
      row.append(make('strong', '', session.current ? 'Это устройство' : 'Другой сеанс · ' + (i + 1)),
        note('Создан: ' + date(session.createdAt)), note('Действует до: ' + date(session.expiresAt)));
      if (session.current) row.append(note('Текущий сеанс защищён от завершения в этом разделе.'));
      else {
        const revoke = button('Завершить этот сеанс', () => selectPending({
          kind: 'revoke', sessionId: session.id, createdAt: session.createdAt,
        }), 'cp-danger-outline');
        revoke.disabled = busy;
        row.append(revoke);
      }
      if (pending?.kind === 'revoke' && pending.sessionId === session.id && !session.current) {
        const box = make('div', 'cp-confirm');
        box.append(make('strong', '', 'Завершить только этот сеанс?'),
          note('Дата создания: ' + date(pending.createdAt) + '. На этом другом устройстве потребуется снова войти. Текущий сеанс и другие устройства не затрагиваются.'));
        confirmActions(box, 'Подтвердить завершение');
        row.append(box);
      }
      rows.append(row);
    }
    if (!rows.children.length) rows.append(note('Активные сеансы не найдены.'));
    section.append(rows);
    if (data.sessionsMore) section.append(note('Показаны текущий и последние 49 других сеансов.'));
    return section;
  }

  function blocksCard() {
    const section = card('Заблокированы вами · ' + data.blockedCount, 'Только ваш исходящий список блокировок. Чужие блокировки и действия администраторов здесь не отображаются.');
    const list = make('ul', 'cp-blocks');
    for (const item of Array.isArray(data.blocked) ? data.blocked : []) {
      list.append(make('li', '', item.displayName || 'Пользователь'));
    }
    if (!list.children.length) section.append(note('Вы никого не заблокировали.'));
    else section.append(list);
    if (data.blockedMore) section.append(note('Показаны первые 100 имён.'));
    section.append(note('Менять блокировки можно в обычных настройках приватности. Здесь список только для просмотра.'));
    return section;
  }

  function render() {
    reload.disabled = busy;
    content.replaceChildren();
    if (!data) return;
    content.append(settingsCard(), securityCard(), sessionsCard(), blocksCard());
  }

  function validateResult(result) {
    if (!result || !validSettings(result.settings) || typeof result.twoFactor !== 'boolean' ||
        !Number.isInteger(result.sessionCount) || !Array.isArray(result.sessions) ||
        !Number.isInteger(result.blockedCount) || !Array.isArray(result.blocked)) {
      throw new Error('Некорректный ответ');
    }
    return result;
  }

  async function load() {
    const ticket = ++generation;
    busy = true;
    pending = null;
    data = null;
    render();
    report('Загрузка…');
    try {
      const result = await ctx.api(BASE);
      if (!still(ticket)) return;
      data = validateResult(result);
      if (undo && !same(data.settings, undo.expected)) undo = null;
      report('Данные вашего аккаунта обновлены.');
    } catch (error) {
      if (still(ticket)) report(error?.message || 'Не удалось открыть настройки приватности.', true);
    } finally {
      if (still(ticket)) { busy = false; render(); }
    }
  }

  async function perform() {
    if (busy || !pending || !data || !still(generation)) return;
    const action = pending;
    const ticket = ++generation;
    busy = true;
    render();
    report('Выполняется подтверждённое действие…');
    try {
      let result;
      if (action.kind === 'preset') {
        result = await ctx.api(BASE + '/presets', { preset: action.preset, expected: action.before, confirm: true }, 'POST');
      } else if (action.kind === 'restore') {
        result = await ctx.api(BASE + '/restore', { settings: action.target, expected: action.before, confirm: true }, 'POST');
      } else {
        result = await ctx.api(BASE + '/sessions/' + encodeURIComponent(action.sessionId) + '/revoke',
          { sessionId: action.sessionId, confirm: true }, 'POST');
      }
      if (!still(ticket)) return;
      data = validateResult(result);
      if (action.kind === 'preset' && data.changed) undo = { settings: action.before, expected: copySettings(data.settings) };
      if (action.kind === 'restore') undo = null;
      pending = null;
      report(action.kind === 'revoke' ? 'Выбранный другой сеанс завершён.' : 'Настройки приватности обновлены.');
      try { ctx.toast?.(status.textContent); } catch { /* Optional notification. */ }
      try {
        Promise.resolve(ctx.refresh?.()).catch(() => {
          if (still(ticket)) report('Изменение выполнено. Основной экран не обновился; повторите обновление.', true);
        });
      } catch {
        if (still(ticket)) report('Изменение выполнено. Основной экран не обновился; повторите обновление.', true);
      }
    } catch (error) {
      if (!still(ticket)) return;
      pending = null;
      data = null;
      report((error?.message || 'Действие не выполнено.') + ' Обновите список перед повтором.', true);
    } finally {
      if (still(ticket)) { busy = false; render(); }
    }
  }

  mounted.set(panel, {
    dispose: () => { alive = false; generation++; pending = undo = data = null; },
    update: () => {
      if (!still(generation) || busy || pending || !data) return;
      const me = ctx.state?.me;
      // Existing state refreshes may reflect another device's changes.
      if (me && ((validSettings(me) && !same(data.settings, me)) ||
          (typeof me.twoFactor === 'boolean' && me.twoFactor !== data.twoFactor))) load();
    },
  });
  load();
}

export default {
  id: 'privacy', title: 'Приватность', mount,
  unmount(panel) { mounted.get(panel)?.dispose(); mounted.delete(panel); },
  update(panel) { mounted.get(panel)?.update(); },
};
