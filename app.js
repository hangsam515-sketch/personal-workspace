'use strict';
const KEY = 'personal-workbench.v1';
const EMPTY = () => ({ tasks: [], payables: [], claims: [], notes: [], draft: '', lastBackup: '' });
const LISTS = ['tasks', 'payables', 'claims', 'notes'];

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
const num = v => Number(v) || 0;
const cents = v => Math.round(num(v) * 100);
const money = c => 'RM ' + (c / 100).toLocaleString('en-MY', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const sum = (a, f) => a.reduce((t, x) => t + f(x), 0);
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

/* ---------- 進度款計算（單位：分） ---------- */
const base = c => cents(c.certified !== '' && c.certified != null ? c.certified : c.claimed);
const retention = c => c.status === '已提交' ? 0 : Math.round(base(c) * num(c.rate) / 100);
const retHeld = c => Math.max(0, retention(c) - cents(c.released));
const unpaid = c => Math.max(0, base(c) - retention(c) - cents(c.paid));
const payOut = p => Math.max(0, cents(p.amount) - cents(p.paid));

/* ---------- 表單定義 ---------- */
const FORMS = {
  tasks: { name: '待辦', fields: [
    ['title', '事項', 'text', { required: true }],
    ['due', '日期', 'date'],
    ['repeat', '重複', 'select', { options: [['', '不重複'], ['daily', '每天'], ['weekly', '每週'], ['monthly', '每月']] }],
    ['weekday', '星期幾', 'select', { options: [1, 2, 3, 4, 5, 6, 0].map(d => [String(d), '星期' + '日一二三四五六'[d]]) }],
    ['monthDay', '每月幾號（該月沒有這天就排在月底）', 'select', { options: Array.from({ length: 31 }, (_, i) => [String(i + 1), `${i + 1} 日`]) }]] },
  payables: { name: '應付款', fields: [
    ['vendor', '供應商／分包商', 'text', { required: true }],
    ['ref', '發票號碼', 'text'],
    ['project', '工地／項目', 'text'],
    ['amount', '發票金額 (RM)', 'number', { required: true }],
    ['paid', '已付金額 (RM)', 'number'],
    ['due', '到期日', 'date']] },
  claims: { name: '進度款', fields: [
    ['side', '類型', 'select', { options: [['收', '向業主／總包申請（應收）'], ['付', '分包商向我們申請（應付）']] }],
    ['project', '工程項目', 'text', { required: true }],
    ['party', '對方名稱', 'text'],
    ['ref', '申請期數／編號', 'text'],
    ['status', '狀態', 'select', { options: [['已提交', '已提交'], ['已核證', '已核證']] }],
    ['claimed', '申請金額 (RM)', 'number', { required: true }],
    ['certified', '核證金額 (RM)', 'number'],
    ['rate', '保留金 %（依合約）', 'number'],
    ['paid', '已收／已付 (RM)', 'number'],
    ['due', '付款到期日', 'date'],
    ['retDue', '保留金預計發還日', 'date'],
    ['released', '已發還保留金 (RM)', 'number']] },
  notes: { name: '速記', fields: [['text', '內容', 'textarea', { required: true }]] }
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
    if (item) Object.assign(item, data); else db[list].push({ id: uid(), done: false, ...data });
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
const stat = (label, v) => `<div class="stat"><span class="mut">${label}</span><b>${v}</b></div>`;
const section = (title, html, empty) => `<h2>${title}</h2>${html || `<p class="mut">${empty}</p>`}`;

const taskCard = t => card('tasks', t, `${esc(t.title)}<br>${dueText(t.due)}${t.repeat ? `<span class="mut"> · ${repeatText(t)}</span>` : ''}`, '', true);
const payCard = p => card('payables', { ...p, done: !payOut(p) },
  `${esc(p.vendor)}<br><span class="mut">${esc([p.ref, p.project].filter(Boolean).join(' · '))}</span><br>${payOut(p) ? dueText(p.due) : '<span class="mut">已付清</span>'}`,
  `<span class="amt">${money(payOut(p))}</span>`);
const claimCard = c => card('claims', c,
  `[${esc(c.side || '收')}] ${esc(c.project)} <span class="mut">${esc([c.ref, c.party, c.status].filter(Boolean).join(' · '))}</span><br>
  ${unpaid(c) ? dueText(c.due) : '<span class="mut">本期已結清</span>'}
  ${retHeld(c) ? `<br><span class="mut">保留金 ${money(retHeld(c))} · 發還：</span>${dueText(c.retDue)}` : ''}`,
  `<span class="amt">${money(unpaid(c))}</span>`);

const VIEWS = {
  today() {
    const soon = s => s && diffDays(s) <= 7;
    const tasks = db.tasks.filter(t => !t.done && (!t.due || diffDays(t.due) <= 0)).sort(byDate('due'));
    const pays = db.payables.filter(p => payOut(p) && soon(p.due)).sort(byDate('due'));
    const claims = db.claims.filter(c => (unpaid(c) && soon(c.due)) || (retHeld(c) && soon(c.retDue))).sort(byDate('due'));
    const hasData = LISTS.some(k => db[k].length);
    const stale = hasData && (!db.lastBackup || diffDays(db.lastBackup) <= -7);
    return (stale ? `<div class="card"><div class="body warn" data-go="more">${db.lastBackup ? '超過 7 天未備份' : '尚未備份過資料'}，點這裡匯出</div></div>` : '')
      + capture(1)
      + '<div class="stats">'
      + stat('應付款未付', money(sum(db.payables, payOut)))
      + stat('分包進度款未付', money(sum(db.claims.filter(c => c.side === '付'), unpaid)))
      + stat('進度款未收', money(sum(db.claims.filter(c => c.side !== '付'), unpaid)))
      + stat('被扣保留金（應收）', money(sum(db.claims.filter(c => c.side !== '付'), retHeld)))
      + '</div>'
      + section('今天要做', tasks.map(taskCard).join(''), '沒有到期事項')
      + section('7 天內應付（含逾期）', pays.map(payCard).join(''), '沒有')
      + section('7 天內進度款／保留金', claims.map(claimCard).join(''), '沒有');
  },
  tasks() {
    const open = db.tasks.filter(t => !t.done).sort(byDate('due'));
    const done = db.tasks.filter(t => t.done);
    return section('未完成', open.map(taskCard).join(''), '按右下角 ＋ 新增')
      + (done.length ? section('已完成', done.map(taskCard).join('')) : '');
  },
  payables() {
    const list = [...db.payables].sort((a, b) => !payOut(a) - !payOut(b) || byDate('due')(a, b));
    return `<div class="stats">${stat('未付總額', money(sum(list, payOut)))}${stat('其中逾期', money(sum(list.filter(p => p.due && diffDays(p.due) < 0), payOut)))}</div>`
      + section('發票', list.map(payCard).join(''), '按右下角 ＋ 新增');
  },
  claims() {
    const list = [...db.claims].sort(byDate('due'));
    return ['收', '付'].map(s => {
      const l = list.filter(c => (c.side || '收') === s);
      return section(s === '收' ? '應收（向業主／總包）' : '應付（分包商）',
        l.length ? `<div class="stats">${stat(s === '收' ? '未收' : '未付', money(sum(l, unpaid)))}${stat('保留金未發還', money(sum(l, retHeld)))}</div><br>` + l.map(claimCard).join('') : '',
        '按右下角 ＋ 新增');
    }).join('');
  },
  notes() {
    return capture() + `<input id="search" type="search" placeholder="搜尋筆記" aria-label="搜尋筆記" value="${esc(query)}"><div id="notes">${noteList()}</div>`;
  },
  more() {
    return section('備份與匯出', `<p class="mut">資料只存在這部手機的瀏覽器。清除瀏覽資料會一併刪掉，請定期備份。上次備份：${esc(db.lastBackup) || '從未'}</p>
      <div class="row"><button class="primary" data-act="backup">匯出備份</button><button data-act="restore">匯入備份</button>
      <button data-act="csvPay">應付款 CSV</button><button data-act="csvClaim">進度款 CSV</button></div>`);
  }
};

const TITLES = { today: '今日', tasks: '待辦', payables: '應付款', claims: '進度款', more: '備份與匯出', notes: '筆記' };
const ADD = { today: 'tasks', tasks: 'tasks', payables: 'payables', claims: 'claims', more: 'notes', notes: 'notes' };
function render() {
  $('#title').textContent = TITLES[tab];
  $('#date').textContent = new Date().toLocaleDateString('zh-TW', { month: 'long', day: 'numeric', weekday: 'short' });
  $('#main').innerHTML = VIEWS[tab]();
  $('#fab').hidden = tab === 'more';
  document.querySelectorAll('[data-tab]').forEach(b => b.classList.toggle('on', b.dataset.tab === tab));
}

/* ---------- 匯出匯入 ---------- */
function download(name, text, type) {
  const a = document.createElement('a');
  a.href = URL.createObjectURL(new Blob([text], { type }));
  a.download = name; a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 1000);
}
// 開頭是 = + - @ 的文字加上 '，避免被 Excel 當公式執行
const cell = v => { let s = String(v ?? ''); if (typeof v === 'string' && /^[=+\-@\t\r]/.test(s)) s = "'" + s; return `"${s.replace(/"/g, '""')}"`; };
const csv = (name, rows) => download(`${name}-${today()}.csv`, '\ufeff' + rows.map(r => r.map(cell).join(',')).join('\r\n'), 'text/csv');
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
        if (!LISTS.every(k => Array.isArray(data[k]) && data[k].every(x => x && typeof x.id === 'string'))) throw 0;
        if (!confirm('匯入會取代目前手機上的全部資料，確定？')) return;
        db = { ...EMPTY(), ...data }; save(); render();
      } catch { alert('這不是有效的備份檔，資料沒有變更。'); }
    };
    input.click();
  },
  csvPay() {
    csv('payables', [['供應商', '發票號碼', '項目', '金額', '已付', '未付', '到期日'],
      ...db.payables.map(p => [p.vendor, p.ref, p.project, num(p.amount), num(p.paid), payOut(p) / 100, p.due])]);
  },
  csvClaim() {
    csv('claims', [['類型', '項目', '對方', '期數', '狀態', '申請', '核證', '保留金%', '已收付', '未收付', '保留金未發還', '到期日', '保留金發還日'],
      ...db.claims.map(c => [c.side === '付' ? '應付' : '應收', c.project, c.party, c.ref, c.status, num(c.claimed), c.certified, num(c.rate), num(c.paid), unpaid(c) / 100, retHeld(c) / 100, c.due, c.retDue])]);
  }
};

/* ---------- 事件 ---------- */
const go = e => { const b = e.target.closest('[data-tab]'); if (b) { tab = b.dataset.tab; render(); scrollTo(0, 0); } };
$('#nav').onclick = go;
$('header').onclick = go;
$('#fab').onclick = () => {
  if (tab === 'notes') { scrollTo(0, 0); $('#draft').focus(); }
  else edit(ADD[tab]);
};
$('#main').oninput = e => {
  if (e.target.id === 'draft') { db.draft = e.target.value; save(); }
  if (e.target.id === 'search') { query = e.target.value; $('#notes').innerHTML = noteList(); }
};
$('#main').onclick = e => {
  const el = e.target.closest('[data-check],[data-edit],[data-act],[data-go],[data-note]');
  if (!el) return;
  const d = el.dataset;
  if (d.note) noteAction(d.note, d.id);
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
document.addEventListener('visibilitychange', () => { if (!document.hidden && !['draft', 'search'].includes(document.activeElement?.id)) render(); });
render();
navigator.storage?.persist?.();
if ('serviceWorker' in navigator) navigator.serviceWorker.register('sw.js');
