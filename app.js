'use strict';
const KEY = 'personal-workbench.v1';
// 舊版的應付款／進度款資料如果存在，會原樣保留在儲存和備份裡
const EMPTY = () => ({ tasks: [], notes: [], lists: [], dates: [], habits: [], draft: '', lastBackup: '' });
const LISTS = ['tasks', 'notes', 'lists', 'dates', 'habits'];

function load() {
  let raw = null;
  try { raw = localStorage.getItem(KEY); } catch { return EMPTY(); }
  if (!raw) return EMPTY();
  try { return { ...EMPTY(), ...JSON.parse(raw) }; }
  catch {
    // 資料損壞時先另存原始內容，避免被下一次儲存覆蓋
    try { localStorage.setItem(KEY + '.broken', raw); } catch {}
    return EMPTY();
  }
}
let db = load();
let tab = 'today';
function save() {
  try { localStorage.setItem(KEY, JSON.stringify(db)); }
  catch { alert('儲存失敗：瀏覽器空間不足或禁止儲存。請先匯出備份。'); }
}

/* ---------- 工具 ---------- */
const $ = s => document.querySelector(s);
const esc = v => String(v ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const uid = () => Date.now().toString(36) + Math.random().toString(36).slice(2, 7);
const pad = n => String(n).padStart(2, '0');
const iso = d => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
const today = () => iso(new Date());
const parse = s => { const [y, m, d] = s.split('-').map(Number); return new Date(y, m - 1, d); };
const diffDays = s => Math.round((parse(s) - parse(today())) / 864e5);
const byDue = (a, b) => `${a.due || '9999'} ${a.time || ''}`.localeCompare(`${b.due || '9999'} ${b.time || ''}`);
const byDate = k => (a, b) => (a[k] || '9999').localeCompare(b[k] || '9999');

function dueText(s) {
  if (!s) return '<span class="mut">無期限</span>';
  const n = diffDays(s);
  if (n < 0) return `<span class="bad">逾期 ${-n} 天（${s}）</span>`;
  if (n === 0) return '<span class="warn">今天到期</span>';
  if (n <= 7) return `<span class="warn">${n} 天後（${s}）</span>`;
  return `<span class="mut">${s}</span>`;
}

// 下一次例行日期：跳到今天之後，漏做只保留一筆；每月 29–31 日遇小月改月底
function nextDue(t) {
  let d = parse(t.due || today());
  const anchor = t.anchorDay || d.getDate();
  do {
    if (t.repeat === 'daily') d.setDate(d.getDate() + 1);
    else if (t.repeat === 'weekly') d.setDate(d.getDate() + 7);
    else {
      const y = d.getFullYear(), m = d.getMonth() + 1;
      d = new Date(y, m, Math.min(anchor, new Date(y, m + 1, 0).getDate()));
    }
  } while (iso(d) <= today());
  return iso(d);
}

const WEEK = '日一二三四五六';
// 從今天起（含今天）第一個符合的星期幾／每月日期
function firstWeekly(wd) {
  const d = parse(today());
  d.setDate(d.getDate() + (wd - d.getDay() + 7) % 7);
  return iso(d);
}
function firstMonthly(day) {
  const now = parse(today()), y = now.getFullYear(), m = now.getMonth();
  const at = k => iso(new Date(y, m + k, Math.min(day, new Date(y, m + k + 1, 0).getDate())));
  return at(0) >= today() ? at(0) : at(1);
}
const anchorOf = t => t.anchorDay || parse(t.due).getDate();
const repeatText = t => t.repeat === 'daily' ? '每天'
  : t.repeat === 'weekly' ? `每週${WEEK[parse(t.due).getDay()]}`
  : t.repeat === 'monthly' ? `每月 ${anchorOf(t)} 日` : '';

/* ---------- 重要日期與習慣 ---------- */
// 下一次的日期（含今天）；不重複的就是原日期。該月沒有這天則取月底
function nextDate(x) {
  if (!x.repeat || x.date >= today()) return x.date;
  const [, m, d] = x.date.split('-').map(Number), now = parse(today());
  const clamp = (y, mon) => iso(new Date(y, mon, Math.min(d, new Date(y, mon + 1, 0).getDate())));
  const at = k => x.repeat === 'yearly' ? clamp(now.getFullYear() + k, m - 1) : clamp(now.getFullYear(), now.getMonth() + k);
  return at(0) >= today() ? at(0) : at(1);
}
const isNear = x => diffDays(nextDate(x)) <= Number(x.remind || 0);
const daysAgo = n => { const d = parse(today()); d.setDate(d.getDate() - n); return iso(d); };
// 連續天數：今天還沒打卡時，從昨天起算
function streak(h) {
  const done = new Set(h.log);
  let i = done.has(today()) ? 0 : 1, n = 0;
  while (done.has(daysAgo(i++))) n++;
  return n;
}
function toggleDay(h, day) {
  h.log = h.log.includes(day) ? h.log.filter(d => d !== day) : [...h.log, day];
}

/* ---------- 手機行事曆 ---------- */
function calendarData(t) {
  const d = parse(t.due || today());
  const day = x => `${x.getFullYear()}${pad(x.getMonth() + 1)}${pad(x.getDate())}`;
  const stamp = x => `${day(x)}T${pad(x.getHours())}${pad(x.getMinutes())}00`;
  let start, end;
  if (t.time) {
    const [h, m] = t.time.split(':').map(Number);
    d.setHours(h, m);
    start = stamp(d); end = stamp(new Date(d.getTime() + 30 * 60000));
  } else {
    start = day(d);
    const next = new Date(d); next.setDate(next.getDate() + 1);
    end = day(next);
  }
  let rule = '';
  if (t.repeat === 'daily') rule = 'FREQ=DAILY';
  if (t.repeat === 'weekly') rule = 'FREQ=WEEKLY;BYDAY=' + ['SU', 'MO', 'TU', 'WE', 'TH', 'FR', 'SA'][d.getDay()];
  if (t.repeat === 'monthly') {
    const n = anchorOf(t);
    // 29–31 日：該月沒有這天就排在月底，和 app 的算法一致
    rule = 'FREQ=MONTHLY;BYMONTHDAY=' + (n <= 28 ? n : Array.from({ length: n - 27 }, (_, i) => 28 + i).join(',') + ';BYSETPOS=-1');
  }
  return { start, end, rule };
}
function googleLink(t) {
  const { start, end, rule } = calendarData(t);
  const q = new URLSearchParams({ action: 'TEMPLATE', text: t.title, dates: `${start}/${end}`, ctz: Intl.DateTimeFormat().resolvedOptions().timeZone });
  if (rule) q.set('recur', 'RRULE:' + rule);
  return 'https://calendar.google.com/calendar/render?' + q;
}
function icsText(t) {
  const { start, end, rule } = calendarData(t);
  const text = String(t.title).replace(/\\/g, '\\\\').replace(/\r?\n/g, '\\n').replace(/([,;])/g, '\\$1');
  const type = t.time ? '' : ';VALUE=DATE';
  return ['BEGIN:VCALENDAR', 'VERSION:2.0', 'PRODID:-//personal-workbench//zh', 'BEGIN:VEVENT',
    `UID:${t.id}@personal-workbench`, `DTSTAMP:${new Date().toISOString().replace(/[-:]|\.\d{3}/g, '')}`,
    `DTSTART${type}:${start}`, `DTEND${type}:${end}`, ...(rule ? ['RRULE:' + rule] : []), `SUMMARY:${text}`,
    'BEGIN:VALARM', 'ACTION:DISPLAY', `DESCRIPTION:${text}`, `TRIGGER:${t.time ? 'PT0M' : 'PT9H'}`, 'END:VALARM',
    'END:VEVENT', 'END:VCALENDAR', ''].join('\r\n');
}
function calendarDialog(id) {
  const t = db.tasks.find(x => x.id === id);
  const past = !t.repeat && t.due && (t.due < today() || (t.due === today() && t.time && t.time < new Date().toTimeString().slice(0, 5)));
  $('#form').innerHTML = `<h2>加到行事曆</h2><p>${esc(t.title)}<br><span class="mut">${esc([t.due, t.time || '整天', repeatText(t)].filter(Boolean).join(' · '))}</span></p>
    ${past ? '<p class="bad">這個時間已經過了，行事曆不會再提醒。請先修改日期或時間。</p>' : ''}
    <p class="mut">重複加入會出現兩筆。之後在這裡修改或完成，行事曆不會跟著變。</p>
    <a class="button primary" href="${esc(googleLink(t))}" target="_blank" rel="noopener">用 Google 日曆加入</a>
    <button type="button" class="ics">下載行事曆檔案 (.ics)</button>
    <div class="actions"><button type="button" class="cancel">關閉</button></div>`;
  $('#form').onsubmit = null;
  $('#form .ics').onclick = () => download('task.ics', icsText(t), 'text/calendar');
  $('#form .cancel').onclick = () => $('#dlg').close();
  $('#dlg').showModal();
}

/* ---------- 表單定義 ---------- */
const FORMS = {
  tasks: { name: '待辦', fields: [
    ['title', '事項', 'text', { required: true }],
    ['due', '日期', 'date'],
    ['time', '提醒時間（不填就是整天）', 'time'],
    ['repeat', '重複', 'select', { options: [['', '不重複'], ['daily', '每天'], ['weekly', '每週'], ['monthly', '每月']] }],
    ['weekday', '星期幾', 'select', { options: [1, 2, 3, 4, 5, 6, 0].map(d => [String(d), '星期' + '日一二三四五六'[d]]) }],
    ['monthDay', '每月幾號（該月沒有這天就排在月底）', 'select', { options: Array.from({ length: 31 }, (_, i) => [String(i + 1), `${i + 1} 日`]) }]] },
  dates: { name: '重要日期', fields: [
    ['title', '名稱（例如：生日、路稅、車險）', 'text', { required: true }],
    ['date', '日期', 'date', { required: true }],
    ['repeat', '重複', 'select', { options: [['', '不重複'], ['yearly', '每年'], ['monthly', '每月']] }],
    ['remind', '幾天前顯示在「今日」', 'select', { options: [['30', '30 天'], ['14', '14 天'], ['7', '7 天'], ['3', '3 天'], ['0', '當天']] }]] },
  habits: { name: '習慣', fields: [['name', '習慣名稱', 'text', { required: true }]] },
  lists: { name: '清單', fields: [['name', '清單名稱（例如：購物、旅行行李）', 'text', { required: true }]] },
  notes: { name: '筆記', fields: [['text', '內容', 'textarea', { required: true }]] }
};

function edit(list, id) {
  const def = FORMS[list], item = db[list].find(x => x.id === id);
  const v = { ...(item || (list === 'tasks' ? { due: today() } : {})) };
  if (list === 'tasks') {
    const d = parse(v.due || today());
    v.weekday = String(d.getDay());
    v.monthDay = String(v.repeat === 'monthly' && v.anchorDay || d.getDate());
  }
  const field = ([k, label, type, o = {}]) => {
    const req = o.required ? 'required' : '', val = esc(v[k]);
    let input;
    if (type === 'select') input = `<select name="${k}">${o.options.map(([a, b]) => `<option value="${a}" ${v[k] === a ? 'selected' : ''}>${b}</option>`).join('')}</select>`;
    else if (type === 'textarea') input = `<textarea name="${k}" rows="6" ${req}>${val}</textarea>`;
    else input = `<input name="${k}" type="${type}" value="${val}" ${req} ${type === 'number' ? 'step="0.01" min="0" inputmode="decimal"' : ''}>`;
    return `<label>${label}${input}</label>`;
  };
  $('#form').innerHTML = `<h2>${item ? '編輯' : '新增'}${def.name}</h2>${def.fields.map(field).join('')}
    <div class="actions">${item ? '<button type="button" class="del">刪除</button>' : ''}<button type="button" class="cancel">取消</button><button class="primary">儲存</button></div>`;
  $('#form').onsubmit = () => {
    const data = Object.fromEntries(new FormData($('#form')));
    if (list === 'tasks') {
      const wd = Number(data.weekday), day = Number(data.monthDay);
      delete data.weekday; delete data.monthDay;
      // 重複設定沒改就保留原本的到期日，逾期紀錄不會消失
      const same = item && item.due && item.repeat === data.repeat;
      if (data.repeat === 'daily') data.due = data.due || today();
      if (data.repeat === 'weekly') data.due = same && parse(item.due).getDay() === wd ? item.due : firstWeekly(wd);
      if (data.repeat === 'monthly') {
        data.due = same && anchorOf(item) === day ? item.due : firstMonthly(day);
        data.anchorDay = day;
      }
    }
    if (item) Object.assign(item, data); else db[list].push({ id: uid(), done: false, ...(list === 'habits' ? { log: [] } : {}), ...(list === 'lists' ? { items: [] } : {}), ...data });
    save(); render();
  };
  if (list === 'tasks') {
    const f = $('#form'), el = f.elements;
    const toggle = () => {
      const r = el.repeat.value;
      el.due.parentElement.hidden = r === 'weekly' || r === 'monthly';
      el.weekday.parentElement.hidden = r !== 'weekly';
      el.monthDay.parentElement.hidden = r !== 'monthly';
    };
    el.repeat.onchange = toggle;
    toggle();
  }
  $('#form .cancel').onclick = () => $('#dlg').close();
  if (item) $('#form .del').onclick = () => {
    if (!confirm('確定刪除？')) return;
    db[list] = db[list].filter(x => x.id !== id);
    save(); $('#dlg').close(); render();
  };
  $('#dlg').showModal();
}

/* ---------- 筆記 ---------- */
let query = '';
const when = ms => ms ? new Date(ms).toLocaleString('zh-TW', { month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit', hour12: false }) : '';
const noteCard = n => `<article class="note ${n.pinned ? 'pinned' : ''}">
  <div class="body" data-edit="notes" data-id="${esc(n.id)}">${esc(n.text).replace(/\n/g, '<br>')}</div>
  <footer><span class="mut">${when(n.created)}</span>
  <button data-note="pin" data-id="${esc(n.id)}">${n.pinned ? '取消置頂' : '置頂'}</button>
  <button data-note="task" data-id="${esc(n.id)}">轉待辦</button>
  <button data-note="del" data-id="${esc(n.id)}">刪除</button></footer></article>`;
function noteList() {
  const q = query.trim().toLowerCase();
  const list = db.notes.slice().reverse()
    .filter(n => !q || String(n.text).toLowerCase().includes(q))
    .sort((a, b) => !!b.pinned - !!a.pinned);
  return list.map(noteCard).join('') || `<p class="empty">${q ? '找不到符合的筆記' : '還沒有筆記，想到什麼先記下來'}</p>`;
}
const capture = (rows = 3) => `<div class="capture"><textarea id="draft" rows="${rows}" placeholder="臨時記一下…" aria-label="新筆記">${esc(db.draft)}</textarea>
  <button class="primary" data-act="addNote">儲存</button></div>`;

let toastTimer;
function toast(text, undo) {
  const t = $('#toast');
  t.innerHTML = `<span>${esc(text)}</span>${undo ? '<button>復原</button>' : ''}`;
  t.classList.add('show');
  if (undo) t.querySelector('button').onclick = () => { undo(); save(); render(); t.classList.remove('show'); };
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => t.classList.remove('show'), 5000);
}
function noteAction(action, id) {
  const i = db.notes.findIndex(n => n.id === id), n = db.notes[i];
  if (!n) return;
  if (action === 'pin') n.pinned = !n.pinned;
  else if (action === 'task') {
    const task = { id: uid(), done: false, title: String(n.text).split('\n')[0].slice(0, 80), due: today(), repeat: '' };
    db.tasks.push(task);
    toast('已加入今天的待辦', () => { db.tasks = db.tasks.filter(t => t.id !== task.id); });
  } else {
    db.notes.splice(i, 1);
    toast('已刪除筆記', () => db.notes.splice(i, 0, n));
  }
  save(); render();
}

/* ---------- 畫面 ---------- */
const card = (list, x, main, side = '', check = false) => `<div class="card ${x.done ? 'done' : ''}">
  ${check ? `<button class="check" data-check="${esc(x.id)}" aria-label="完成">${x.done ? '✓' : ''}</button>` : ''}
  <div class="body" data-edit="${list}" data-id="${esc(x.id)}">${main}</div>${side}</div>`;
const section = (title, html, empty, add = '') => `<h2>${title}${add ? `<button data-add="${add}">＋ 新增</button>` : ''}</h2>${html || `<p class="mut">${empty}</p>`}`;

const taskCard = t => card('tasks', t, `${esc(t.title)}<br>${dueText(t.due)}${t.time ? `<span class="mut"> · ${esc(t.time)}</span>` : ''}${t.repeat ? `<span class="mut"> · ${repeatText(t)}</span>` : ''}`,
  t.done ? '' : `<button class="iconbtn" data-cal="${esc(t.id)}" aria-label="加到行事曆"><svg viewBox="0 0 24 24" aria-hidden="true"><path d="M4 6h16v14H4zM4 10h16M8 3v4m8-4v4M12 13v4m-2-2h4"/></svg></button>`, true);
const repeatName = { yearly: '每年', monthly: '每月' };
function dateCard(x) {
  const next = nextDate(x), n = diffDays(next);
  const left = n < 0 ? `<span class="amt bad">過了 ${-n} 天</span>` : n === 0 ? '<span class="amt warn">今天</span>' : `<span class="amt ${isNear(x) ? 'warn' : ''}">${n} 天</span>`;
  return card('dates', x, `${esc(x.title)}<br><span class="mut">${next}${x.repeat ? ' · ' + repeatName[x.repeat] : ''}</span>`, left);
}
function habitCard(h) {
  const days = [6, 5, 4, 3, 2, 1, 0].map(i => {
    const day = daysAgo(i), on = h.log.includes(day);
    return `<button class="day ${on ? 'on' : ''}" data-habit="${esc(h.id)}" data-day="${day}" aria-label="${day}" aria-pressed="${on}"><small>${i ? '週' + WEEK[parse(day).getDay()] : '今天'}</small>${on ? '✓' : parse(day).getDate()}</button>`;
  }).join('');
  return `<article class="note"><div class="body" data-edit="habits" data-id="${esc(h.id)}">${esc(h.name)} <span class="mut">· 連續 ${streak(h)} 天</span></div><div class="week">${days}</div></article>`;
}
function listCard(l) {
  const items = [...l.items].sort((a, b) => !!a.done - !!b.done);
  const left = items.filter(x => !x.done).length;
  return `<article class="note"><div class="body title" data-edit="lists" data-id="${esc(l.id)}">${esc(l.name)} <span class="mut">${items.length ? `· 剩 ${left} 項` : ''}</span></div>
    ${items.map(x => `<div class="item ${x.done ? 'done' : ''}"><button class="check" data-item="toggle" data-list="${esc(l.id)}" data-id="${esc(x.id)}" aria-label="打勾" aria-pressed="${!!x.done}">${x.done ? '✓' : ''}</button>
      <span>${esc(x.text)}</span><button class="x" data-item="remove" data-list="${esc(l.id)}" data-id="${esc(x.id)}" aria-label="刪除">×</button></div>`).join('')}
    <form class="additem" data-list="${esc(l.id)}"><input name="text" placeholder="新增項目" aria-label="新增項目" autocomplete="off" required><button>加入</button></form>
    ${items.length > left ? `<footer><button data-item="reset" data-list="${esc(l.id)}">全部取消打勾</button><button data-item="clear" data-list="${esc(l.id)}">刪除已打勾</button></footer>` : ''}</article>`;
}

const VIEWS = {
  today() {
    const tasks = db.tasks.filter(t => !t.done && (!t.due || diffDays(t.due) <= 0)).sort(byDue);
    const near = db.dates.filter(isNear).sort((a, b) => nextDate(a).localeCompare(nextDate(b)));
    const hasData = LISTS.some(k => db[k].length);
    const stale = hasData && (!db.lastBackup || diffDays(db.lastBackup) <= -7);
    return (stale ? `<div class="card"><div class="body warn" data-go="more">${db.lastBackup ? '超過 7 天未備份' : '尚未備份過資料'}，點這裡匯出</div></div>` : '')
      + capture(1)
      + section('今天要做', tasks.map(taskCard).join(''), '沒有到期事項')
      + section('習慣打卡', db.habits.map(habitCard).join(''), '到「生活」頁新增習慣')
      + section('快到的日期', near.map(dateCard).join(''), '沒有');
  },
  tasks() {
    const open = db.tasks.filter(t => !t.done).sort(byDue);
    const done = db.tasks.filter(t => t.done);
    return section('未完成', open.map(taskCard).join(''), '按右下角 ＋ 新增')
      + (done.length ? section('已完成', done.map(taskCard).join('')) : '');
  },
  lists() {
    return db.lists.map(listCard).join('') || '<p class="empty">按右下角 ＋ 建立第一個清單</p>';
  },
  life() {
    const dates = [...db.dates].sort((a, b) => nextDate(a).localeCompare(nextDate(b)));
    return section('重要日期', dates.map(dateCard).join(''), '生日、路稅、保險到期都可以記在這裡', 'dates')
      + section('習慣打卡', db.habits.map(habitCard).join(''), '例如運動、閱讀', 'habits');
  },
  notes() {
    return capture() + `<input id="search" type="search" placeholder="搜尋筆記" aria-label="搜尋筆記" value="${esc(query)}"><div id="notes">${noteList()}</div>`;
  },
  more() {
    return section('備份與匯出', `<p class="mut">資料只存在這部手機的瀏覽器。清除瀏覽資料會一併刪掉，請定期備份。上次備份：${esc(db.lastBackup) || '從未'}</p>
      <div class="row"><button class="primary" data-act="backup">匯出備份</button><button data-act="restore">匯入備份</button></div>`);
  }
};

const TITLES = { today: '今日', tasks: '待辦', notes: '筆記', lists: '清單', life: '生活', more: '備份' };
const ADD = { today: 'tasks', tasks: 'tasks', notes: 'notes', lists: 'lists' };
function render() {
  $('#title').textContent = TITLES[tab];
  $('#date').textContent = new Date().toLocaleDateString('zh-TW', { month: 'long', day: 'numeric', weekday: 'short' });
  $('#main').innerHTML = VIEWS[tab]();
  $('#fab').hidden = !ADD[tab];
  document.querySelectorAll('[data-tab]').forEach(b => b.classList.toggle('on', b.dataset.tab === tab));
}

/* ---------- 匯出匯入 ---------- */
function download(name, text, type) {
  const a = document.createElement('a');
  a.href = URL.createObjectURL(new Blob([text], { type }));
  a.download = name; a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 1000);
}
const ACTIONS = {
  addNote() {
    const text = $('#draft').value.trim();
    if (!text) return $('#draft').focus();
    db.notes.push({ id: uid(), done: false, text, created: Date.now() });
    db.draft = ''; save(); render(); toast('已儲存到筆記');
  },
  backup() {
    db.lastBackup = today(); save();
    download(`workbench-backup-${today()}.json`, JSON.stringify(db, null, 2), 'application/json');
    render();
  },
  restore() {
    const input = document.createElement('input');
    input.type = 'file'; input.accept = '.json,application/json';
    input.onchange = async () => {
      try {
        const data = JSON.parse(await input.files[0].text());
        const okList = a => Array.isArray(a) && a.every(x => x && typeof x.id === 'string');
        // 舊版備份沒有清單、日期、習慣，仍可匯入
        if (!okList(data.tasks) || !okList(data.notes) || !LISTS.every(k => data[k] === undefined || okList(data[k]))) throw 0;
        if (!(data.lists || []).every(l => okList(l.items)) || !(data.habits || []).every(h => Array.isArray(h.log))
          || !(data.dates || []).every(d => /^\d{4}-\d{2}-\d{2}$/.test(d.date))) throw 0;
        if (!confirm('匯入會取代目前手機上的全部資料，確定？')) return;
        db = { ...EMPTY(), ...data }; save(); render();
      } catch { alert('這不是有效的備份檔，資料沒有變更。'); }
    };
    input.click();
  },

};

/* ---------- 事件 ---------- */
const go = e => { const b = e.target.closest('[data-tab]'); if (b) { tab = b.dataset.tab; render(); scrollTo(0, 0); } };
$('#nav').onclick = go;
$('header').onclick = go;
$('#fab').onclick = () => {
  if (tab === 'notes') { scrollTo(0, 0); $('#draft').focus(); }
  else edit(ADD[tab]);
};
function itemAction(action, listId, id) {
  const l = db.lists.find(x => x.id === listId);
  const before = l.items.map(x => ({ ...x }));
  const undo = () => { l.items = before; };
  if (action === 'toggle') { const x = l.items.find(x => x.id === id); x.done = !x.done; }
  if (action === 'reset') { l.items.forEach(x => { x.done = false; }); toast('已全部取消打勾', undo); }
  if (action === 'remove') { l.items = l.items.filter(x => x.id !== id); toast('已刪除項目', undo); }
  if (action === 'clear') { l.items = l.items.filter(x => !x.done); toast('已刪除打勾的項目', undo); }
  save(); render();
}
$('#main').onsubmit = e => {
  e.preventDefault();
  const id = e.target.dataset.list, text = e.target.elements.text.value.trim();
  if (!text) return;
  db.lists.find(l => l.id === id).items.push({ id: uid(), text, done: false });
  save(); render();
  $(`.additem[data-list="${id}"] input`).focus();
};
$('#main').oninput = e => {
  if (e.target.id === 'draft') { db.draft = e.target.value; save(); }
  if (e.target.id === 'search') { query = e.target.value; $('#notes').innerHTML = noteList(); }
};
$('#main').onclick = e => {
  const el = e.target.closest('[data-check],[data-edit],[data-act],[data-go],[data-note],[data-add],[data-habit],[data-item],[data-cal]');
  if (!el) return;
  const d = el.dataset;
  if (d.cal) calendarDialog(d.cal);
  else if (d.add) edit(d.add);
  else if (d.habit) { toggleDay(db.habits.find(h => h.id === d.habit), d.day); save(); render(); }
  else if (d.item) itemAction(d.item, d.list, d.id);
  else if (d.note) noteAction(d.note, d.id);
  else if (d.go) { tab = d.go; render(); }
  else if (d.act) ACTIONS[d.act]();
  else if (d.edit) edit(d.edit, d.id);
  else {
    const t = db.tasks.find(x => x.id === d.check);
    if (t.repeat) {
      const next = nextDue(t);
      if (!confirm(`完成本次？下一次：${next}`)) return;
      t.due = next;
    } else t.done = !t.done;
    save(); render();
  }
};
// 回到 app 時更新日期；正在打字時不重畫，避免中斷輸入
document.addEventListener('visibilitychange', () => { if (!document.hidden && !document.activeElement?.matches('#main input, #main textarea')) render(); });
render();
navigator.storage?.persist?.();
if ('serviceWorker' in navigator) navigator.serviceWorker.register('sw.js');
