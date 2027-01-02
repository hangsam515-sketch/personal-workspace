'use strict';
const KEY = 'personal-workbench.v1';
// 舊版的應付款／進度款資料如果存在，會原樣保留在儲存和備份裡
const EMPTY = () => ({ tasks: [], notes: [], lists: [], dates: [], habits: [], events: [], healthRecords: [], documents: [], financeTransactions: [], recurringFinanceRules: [], reminderStates: {}, dashboard: ['backup','todayOverview','capture','tasks','events','financeOverview','healthSummary','documentAlerts','recentNotes'], dashboardV2Migrated: true, draft: '', lastBackup: '' });
const LISTS = ['tasks', 'notes', 'lists', 'dates', 'habits', 'events', 'healthRecords', 'documents', 'financeTransactions'];
const activeRecords = key => (db[key] || []).filter(x => !x.archivedAt && !x.deletedAt);
const managedRecordLabel = (key, x) => ({tasks:x.title,notes:x.text,lists:x.name,dates:x.title,habits:x.name,events:x.title,healthRecords:({weight:'體重紀錄',workout:'運動紀錄',sleep:'睡眠紀錄',water:'飲水紀錄'}[x.type]||'健康紀錄'),documents:x.name,financeTransactions:`${x.category || '記賬'}${x.note ? ' · '+x.note : ''}`,listItems:x.text}[key] || '資料');
function managedFind(key,id){ if(key==='listItems'){ for(const list of db.lists||[]){const item=(list.items||[]).find(v=>v.id===id); if(item)return item;} return null;} return (db[key]||[]).find(v=>v.id===id); }
function moveToArchive(key,id){ const x=managedFind(key,id); if(!x)return; delete x.deletedAt; x.archivedAt=new Date().toISOString(); save(); render(); toast('已封存資料'); }
function moveToRecycle(key,id){ const x=managedFind(key,id); if(!x)return; delete x.archivedAt; x.deletedAt=new Date().toISOString(); save(); render(); toast('已移至回收桶'); }
function restoreManaged(key,id){ const x=managedFind(key,id); if(!x)return; delete x.archivedAt; delete x.deletedAt; save(); render(); toast('資料已還原'); }
function permanentDelete(key,id){ const x=managedFind(key,id); if(!x||!confirm('永久刪除後無法復原，確定繼續？'))return; if(key==='listItems'){ for(const list of db.lists||[]) list.items=(list.items||[]).filter(v=>v.id!==id); } else db[key]=db[key].filter(v=>v.id!==id); save(); render(); toast('資料已永久刪除'); }


// Secure local vault: IndexedDB stores only encrypted application data.
// Master Password, Recovery Key, and optional local PIN wrap a randomly generated AES-256-GCM data key.
const VAULT_DB = 'personal-workspace-vault';
const VAULT_VERSION = 1;
const PBKDF2_ITERATIONS = 600000;
// Session Unlock policy: refresh-safe within the current browser tab/session.
const SESSION_KEY = 'pw_session_data_key';
const SESSION_META_KEY = 'pw_session_meta';
const SESSION_ACTIVITY_KEY = 'pw_session_last_activity';
const SESSION_BACKGROUND_KEY = 'pw_session_background_at';
const BACKGROUND_LOCK_MS = 5 * 60 * 1000;
const IDLE_LOCK_MS = 15 * 60 * 1000;
let sessionTimer = null;
let sessionListenersInstalled = false;
let db = EMPTY();
let tab = 'today';
let planSection = 'calendar';
let dataKey = null;
let vaultMeta = null;
let saveQueue = Promise.resolve();
let lastSnapshotDay = '';

function openVaultDB() {
  return new Promise((resolve, reject) => {
    const req = indexedDB.open(VAULT_DB, VAULT_VERSION);
    req.onupgradeneeded = () => {
      const d = req.result;
      if (!d.objectStoreNames.contains('records')) d.createObjectStore('records');
      if (!d.objectStoreNames.contains('backups')) d.createObjectStore('backups', { keyPath: 'id' });
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error || new Error('IndexedDB 開啟失敗'));
  });
}
let vaultDB;
function idbGet(store, key) {
  return new Promise((resolve, reject) => {
    const tx = vaultDB.transaction(store, 'readonly');
    const req = tx.objectStore(store).get(key);
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}
function idbPut(store, value, key) {
  return new Promise((resolve, reject) => {
    const tx = vaultDB.transaction(store, 'readwrite');
    const req = key === undefined ? tx.objectStore(store).put(value) : tx.objectStore(store).put(value, key);
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}
function idbPutVault(meta, payload) {
  return new Promise((resolve, reject) => {
    const tx = vaultDB.transaction('records', 'readwrite');
    const store = tx.objectStore('records');
    store.put(meta, 'meta'); store.put(payload, 'data');
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
    tx.onabort = () => reject(tx.error || new Error('Vault transaction aborted'));
  });
}
function idbDelete(store, key) {
  return new Promise((resolve, reject) => {
    const tx = vaultDB.transaction(store, 'readwrite');
    const req = tx.objectStore(store).delete(key);
    req.onsuccess = () => resolve();
    req.onerror = () => reject(req.error);
  });
}
function idbAll(store) {
  return new Promise((resolve, reject) => {
    const tx = vaultDB.transaction(store, 'readonly');
    const req = tx.objectStore(store).getAll();
    req.onsuccess = () => resolve(req.result || []);
    req.onerror = () => reject(req.error);
  });
}
const bytesToB64 = b => btoa(String.fromCharCode(...new Uint8Array(b)));
const b64ToBytes = s => Uint8Array.from(atob(s), c => c.charCodeAt(0));
const randomBytes = n => crypto.getRandomValues(new Uint8Array(n));
const randomKeyString = () => {
  const b = randomBytes(32);
  return btoa(String.fromCharCode(...b)).replace(/\+/g,'-').replace(/\//g,'_').replace(/=+$/,'');
};
async function deriveWrappingKey(secret, salt) {
  const material = await crypto.subtle.importKey('raw', new TextEncoder().encode(secret), 'PBKDF2', false, ['deriveKey']);
  return crypto.subtle.deriveKey({ name:'PBKDF2', hash:'SHA-256', salt, iterations:PBKDF2_ITERATIONS }, material,
    { name:'AES-GCM', length:256 }, false, ['encrypt','decrypt']);
}
async function wrapDataKey(rawKey, secret, salt) {
  const wrappingKey = await deriveWrappingKey(secret, salt);
  const iv = randomBytes(12);
  const wrapped = await crypto.subtle.encrypt({ name:'AES-GCM', iv }, wrappingKey, rawKey);
  return { salt:bytesToB64(salt), iv:bytesToB64(iv), wrapped:bytesToB64(wrapped) };
}
async function unwrapDataKey(wrap, secret) {
  const wrappingKey = await deriveWrappingKey(secret, b64ToBytes(wrap.salt));
  const raw = await crypto.subtle.decrypt({ name:'AES-GCM', iv:b64ToBytes(wrap.iv) }, wrappingKey, b64ToBytes(wrap.wrapped));
  return crypto.subtle.importKey('raw', raw, { name:'AES-GCM' }, true, ['encrypt','decrypt']);
}
async function encryptPayload(value, key = dataKey) {
  const iv = randomBytes(12);
  const ciphertext = await crypto.subtle.encrypt({ name:'AES-GCM', iv }, key, new TextEncoder().encode(JSON.stringify(value)));
  return { iv:bytesToB64(iv), ciphertext:bytesToB64(ciphertext), algorithm:'AES-GCM-256' };
}
async function decryptPayload(payload, key) {
  const clear = await crypto.subtle.decrypt({ name:'AES-GCM', iv:b64ToBytes(payload.iv) }, key, b64ToBytes(payload.ciphertext));
  return JSON.parse(new TextDecoder().decode(clear));
}
function readLegacyData() {
  try {
    const raw = localStorage.getItem(KEY);
    if (!raw) return EMPTY();
    return { ...EMPTY(), ...JSON.parse(raw) };
  } catch {
    throw new Error('舊版資料無法讀取。為避免覆蓋或遺失，已停止遷移。請先檢查原始備份。');
  }
}
async function createVault(password) {
  const rawKey = randomBytes(32);
  dataKey = await crypto.subtle.importKey('raw', rawKey, { name:'AES-GCM' }, true, ['encrypt','decrypt']);
  const recoveryKey = randomKeyString();
  const pwWrap = await wrapDataKey(rawKey, password, randomBytes(16));
  const recoveryWrap = await wrapDataKey(rawKey, recoveryKey, randomBytes(16));
  vaultMeta = { version:1, kdf:'PBKDF2-SHA-256', iterations:PBKDF2_ITERATIONS, cipher:'AES-GCM-256',
    passwordWrap:pwWrap, recoveryWrap, createdAt:new Date().toISOString() };
  return recoveryKey;
}

async function createPinWrap(pin) {
  if (!/^\d{6}$/.test(pin)) throw new Error('PIN 必須是 6 位數字。');
  const rawKey = await crypto.subtle.exportKey('raw', dataKey);
  const nextMeta = { ...vaultMeta, pinWrap:await wrapDataKey(rawKey, pin, randomBytes(16)),
    pinKdf:'PBKDF2-SHA-256', pinIterations:PBKDF2_ITERATIONS };
  await idbPut('records', nextMeta, 'meta');
  vaultMeta = nextMeta;
}
async function unlockWithPin(pin) {
  if (!/^\d{6}$/.test(pin) || !vaultMeta?.pinWrap) throw new Error('PIN 不正確。');
  dataKey = await unwrapDataKey(vaultMeta.pinWrap, pin);
  db = { ...EMPTY(), ...(await decryptPayload(await idbGet('records','data'), dataKey)) };
}
function pinDots(value) {
  return Array.from({length:6}, (_,i)=>`<span class="pin-dot ${i < value.length ? 'filled' : ''}"></span>`).join('');
}
function showPinSetupScreen(gate, message = '設定 6 位數 PIN，方便日常快速解鎖。') {
  let first = '';
  let stage = 'first';
  const paint = (error='') => {
    gate.innerHTML = `<div class="vault-card pin-card"><div class="vault-mark">PW</div>
      <h1>${stage==='first'?'設定快速解鎖 PIN':'確認 PIN'}</h1>
      <p>${stage==='first'?esc(message):'請再次輸入相同的 6 位數 PIN。'}</p>
      ${error?`<p class="vault-error">${esc(error)}</p>`:''}
      <div class="pin-dots" aria-label="已輸入 ${pinInput.length} 位數">${pinDots(pinInput)}</div>
      <div class="pin-pad" aria-label="數字鍵盤">${['1','2','3','4','5','6','7','8','9','clear','0','back'].map(k=>`<button type="button" data-pin-key="${k}">${k==='clear'?'清除':k==='back'?'⌫':k}</button>`).join('')}</div>
      <button id="pin-setup-cancel" class="text-button" type="button">稍後使用 Owner 密碼</button>
    </div>`;
    gate.querySelectorAll('[data-pin-key]').forEach(b=>b.onclick=()=>{
      const k=b.dataset.pinKey;
      if(k==='clear') pinInput=''; else if(k==='back') pinInput=pinInput.slice(0,-1); else if(pinInput.length<6) pinInput+=k;
      if(pinInput.length===6){
        if(stage==='first'){ first=pinInput; pinInput=''; stage='confirm'; paint(); }
        else if(pinInput!==first){ pinInput=''; paint('兩次 PIN 不一致，請重新設定。'); }
        else { createPinWrap(pinInput).then(()=>{ pinInput=''; gate.remove(); revealApp(); startSessionMonitor(); }).catch(err=>paint(err.message)); }
      } else paint();
    });
    $('#pin-setup-cancel').onclick=async()=>{ pinInput=''; await persistSessionUnlock(); gate.remove(); revealApp(); startSessionMonitor(); };
  };
  let pinInput=''; paint(); gate.hidden=false;
}
let pinInput='';

function showRecoveryScreen(gate, recovery) {
  gate.innerHTML = `<div class="vault-card"><div class="vault-mark">PW</div><h1>請保存 Recovery Key</h1>
    <p>這是復原資料的唯一備援密鑰。請保存在安全位置；不會儲存在未加密的本機資料中。</p>
    <code class="recovery-code">${esc(recovery)}</code>
    <button id="copy-recovery" type="button">複製 Recovery Key</button>
    <label class="vault-check"><input id="recovery-saved" type="checkbox"> 我已安全保存 Recovery Key</label>
    <button id="finish-vault" class="primary" disabled>完成並進入工作臺</button></div>`;
  $('#copy-recovery').onclick = async () => { try { await navigator.clipboard.writeText(recovery); toast('已複製'); } catch { alert('無法自動複製，請手動選取 Recovery Key。'); } };
  $('#recovery-saved').onchange = e => $('#finish-vault').disabled = !e.target.checked;
  $('#finish-vault').onclick = async () => {
    sessionStorage.removeItem('pw_pending_recovery');
    if (!vaultMeta.pinWrap) { showPinSetupScreen(gate); return; }
    try { await persistSessionUnlock(); } catch (err) { console.warn('Session restore unavailable:', err); }
    gate.remove(); revealApp(); startSessionMonitor();
  };
}
function showGate(mode, message = '') {
  document.querySelectorAll('body > header, body > main, body > nav, body > #fab, body > #toast').forEach(x => x.hidden = true);
  let gate = document.getElementById('vault-gate');
  if (!gate) { gate = document.createElement('section'); gate.id='vault-gate'; document.body.appendChild(gate); }
  const setup = mode === 'setup';
  const recover = mode === 'recover';
  const master = mode === 'master';
  const pinMode = mode === 'unlock' && !!vaultMeta?.pinWrap;
  if (pinMode) {
    pinInput='';
    gate.innerHTML = `<div class="vault-card pin-card"><div class="vault-mark">PW</div><h1>個人工作臺已鎖定</h1>
      <p>輸入 6 位數 PIN 以快速解鎖。</p>${message?`<p class="vault-error">${esc(message)}</p>`:''}
      <div class="pin-dots" aria-label="已輸入 ${pinInput.length} 位數">${pinDots(pinInput)}</div>
      <div class="pin-pad" aria-label="數字鍵盤">${['1','2','3','4','5','6','7','8','9','clear','0','back'].map(k=>`<button type="button" data-pin-key="${k}">${k==='clear'?'清除':k==='back'?'⌫':k}</button>`).join('')}</div>
      <button id="master-mode" class="text-button" type="button">使用 Owner Master Password</button>
      <button id="recover-mode" class="text-button" type="button">使用 Recovery Key</button>
    </div>`;
    const updateDots=()=>{const d=gate.querySelector('.pin-dots'); if(d)d.innerHTML=pinDots(pinInput);};
    gate.querySelectorAll('[data-pin-key]').forEach(b=>b.onclick=async()=>{
      const k=b.dataset.pinKey;
      if(k==='clear') pinInput=''; else if(k==='back') pinInput=pinInput.slice(0,-1); else if(pinInput.length<6) pinInput+=k;
      updateDots();
      if(pinInput.length===6){
        const candidate=pinInput; pinInput=''; updateDots();
        gate.querySelectorAll('[data-pin-key]').forEach(x=>x.disabled=true);
        try { await unlockWithPin(candidate); await persistSessionUnlock(); gate.remove(); revealApp(); startSessionMonitor(); }
        catch { showGate('unlock','PIN 不正確，請再試一次。'); }
      }
    });
    $('#master-mode').onclick=()=>showGate('master');
    $('#recover-mode').onclick=()=>showGate('recover');
    gate.hidden=false; return;
  }
  gate.innerHTML = `<div class="vault-card">
    <div class="vault-mark">PW</div>
    <h1>${setup ? '建立個人工作臺保險庫' : recover ? '使用 Recovery Key 復原' : master ? 'Owner Master Password' : '個人工作臺已鎖定'}</h1>
    <p>${setup ? '建立 Owner 密碼。你的資料會以 AES-256-GCM 加密後儲存在本機。' : recover ? '輸入 Recovery Key，並設定新的 Owner 密碼。' : '輸入 Owner Master Password 以解鎖本機資料。'}</p>
    ${message ? `<p class="vault-error">${esc(message)}</p>` : ''}
    <form id="vault-form">
      ${recover ? '<label>Recovery Key<input name="recovery" autocomplete="off" autocapitalize="none" required></label>' : ''}
      ${!recover ? '<label>Owner Master Password<input name="password" type="password" autocomplete="current-password" minlength="12" required></label>' : ''}
      ${setup ? '<label>確認 Owner Master Password<input name="confirm" type="password" autocomplete="new-password" minlength="12" required></label>' : recover ? '<label>新的 Owner Master Password<input name="confirm" type="password" autocomplete="new-password" minlength="12" required></label><label>確認新 Owner Master Password<input name="confirmAgain" type="password" autocomplete="new-password" minlength="12" required></label>' : ''}
      <button class="primary" type="submit">${setup ? '建立保險庫' : recover ? '復原並設定新密碼' : '解鎖'}</button>
    </form>
    ${mode === 'unlock' || master ? '<button id="recover-mode" class="text-button" type="button">使用 Recovery Key</button>' : ''}
    ${master && vaultMeta?.pinWrap ? '<button id="pin-mode" class="text-button" type="button">返回 PIN 解鎖</button>' : ''}
    <p class="vault-foot">資料只儲存在此裝置的瀏覽器。清除網站資料前，請先建立加密備份。</p>
  </div>`;
  gate.hidden = false;
  if (mode === 'blocked') { $('#vault-form').hidden = true; return; }
  $('#vault-form').onsubmit = async e => {
    e.preventDefault();
    const f = new FormData(e.currentTarget);
    const button = e.currentTarget.querySelector('button');
    button.disabled = true; button.textContent = '處理中…';
    try {
      if (setup) {
        const pw=f.get('password'), confirmPw=f.get('confirm');
        if (pw.length < 12 || pw !== confirmPw) throw new Error('密碼至少需要 12 個字元，且兩次輸入必須相同。');
        const legacy = readLegacyData();
        const recovery = await createVault(pw);
        db = legacy;
        const payload = await encryptPayload(db);
        await idbPutVault(vaultMeta, payload);
        localStorage.removeItem(KEY);
        sessionStorage.setItem('pw_pending_recovery', recovery);
        showRecoveryScreen(gate, recovery);
        return;
      }
      if (recover) {
        const pw=f.get('confirm'), recovery=f.get('recovery');
        if (pw.length < 12 || pw !== f.get('confirmAgain')) throw new Error('新密碼至少需要 12 個字元，且兩次輸入必須相同。');
        const raw = await unwrapDataKey(vaultMeta.recoveryWrap, recovery.trim());
        dataKey = raw;
        db = await decryptPayload(await idbGet('records','data'), dataKey);
        const rawExport = await crypto.subtle.exportKey('raw', dataKey);
        vaultMeta.passwordWrap = await wrapDataKey(rawExport, pw, randomBytes(16));
        await idbPut('records', vaultMeta, 'meta');
      } else {
        dataKey = await unwrapDataKey(vaultMeta.passwordWrap, f.get('password'));
        db = { ...EMPTY(), ...(await decryptPayload(await idbGet('records','data'), dataKey)) };
      }
      const pendingRecovery = sessionStorage.getItem('pw_pending_recovery');
      if (pendingRecovery) { showRecoveryScreen(gate, pendingRecovery); return; }
      if (!vaultMeta.pinWrap) { showPinSetupScreen(gate); return; }
      await persistSessionUnlock();
      gate.remove(); revealApp(); startSessionMonitor();
    } catch (err) {
      dataKey=null;
      showGate(mode, err instanceof DOMException ? 'Owner Master Password 或 Recovery Key 不正確，或資料驗證失敗。' : err.message);
    }
  };
  const recoveryButton = $('#recover-mode');
  if (recoveryButton) recoveryButton.onclick = () => showGate('recover');
  const pinButton = $('#pin-mode');
  if (pinButton) pinButton.onclick = () => showGate('unlock');
}
function revealApp() {
  generateDueFinanceTransactions();
  document.querySelectorAll('body > header, body > main, body > nav, body > #fab, body > #toast').forEach(x => x.hidden = false);
  render();
}
async function save() {
  if (!dataKey || !vaultMeta) return;
  saveQueue = saveQueue.then(async () => {
    const payload = await encryptPayload(db);
    const day = today();
    if (lastSnapshotDay !== day) {
      const previous = await idbGet('records','data');
      if (previous) {
        const existing = await idbAll('backups');
        if (!existing.some(x => String(x.createdAt || '').slice(0,10) === day)) {
          await idbPut('backups', { id:Date.now(), createdAt:new Date().toISOString(), payload:previous });
        }
        const backups = (await idbAll('backups')).sort((a,b)=>b.id-a.id);
        for (const old of backups.slice(14)) await idbDelete('backups', old.id);
      }
      lastSnapshotDay = day;
    }
    await idbPut('records', payload, 'data');
  }).catch(err => { console.error(err); alert('加密儲存失敗。請勿關閉或清除網站資料，並立即匯出可用備份。'); });
  return saveQueue;
}
function clearSessionUnlock() {
  for (const key of [SESSION_KEY, SESSION_META_KEY, SESSION_ACTIVITY_KEY, SESSION_BACKGROUND_KEY]) {
    try { sessionStorage.removeItem(key); } catch {}
  }
}
async function persistSessionUnlock() {
  if (!dataKey || !vaultMeta) return;
  const raw = await crypto.subtle.exportKey('raw', dataKey);
  sessionStorage.setItem(SESSION_KEY, bytesToB64(raw));
  sessionStorage.setItem(SESSION_META_KEY, String(vaultMeta.createdAt || ''));
  sessionStorage.setItem(SESSION_ACTIVITY_KEY, String(Date.now()));
  sessionStorage.removeItem(SESSION_BACKGROUND_KEY);
}
function sessionExpired() {
  const now = Date.now();
  const lastActivity = Number(sessionStorage.getItem(SESSION_ACTIVITY_KEY) || 0);
  const backgroundAt = Number(sessionStorage.getItem(SESSION_BACKGROUND_KEY) || 0);
  if (!lastActivity || now - lastActivity >= IDLE_LOCK_MS) return true;
  if (backgroundAt && now - backgroundAt >= BACKGROUND_LOCK_MS) return true;
  return false;
}
function stopSessionMonitor() {
  if (sessionTimer) clearInterval(sessionTimer);
  sessionTimer = null;
}
function lockVault(message = '') {
  stopSessionMonitor();
  clearSessionUnlock();
  try { document.getElementById('dlg')?.close(); } catch {}
  dataKey = null;
  db = EMPTY();
  showGate('unlock', message || (vaultMeta?.pinWrap ? '工作階段已鎖定，請輸入 6 位數 PIN。' : '工作階段已鎖定，請輸入 Owner Master Password。'));
}
function startSessionMonitor() {
  stopSessionMonitor();
  if (!sessionListenersInstalled) {
    const markActivity = () => {
      if (!dataKey) return;
      try { sessionStorage.setItem(SESSION_ACTIVITY_KEY, String(Date.now())); } catch {}
    };
    ['pointerdown','keydown','touchstart','wheel','scroll'].forEach(type => {
      document.addEventListener(type, markActivity, { passive:true });
    });
    document.addEventListener('visibilitychange', () => {
      if (!dataKey) return;
      if (document.hidden) {
        try { sessionStorage.setItem(SESSION_BACKGROUND_KEY, String(Date.now())); } catch {}
      } else {
        if (sessionExpired()) lockVault('App 在背景超過 5 分鐘或閒置超過 15 分鐘，已自動鎖定。');
        else {
          try { sessionStorage.removeItem(SESSION_BACKGROUND_KEY); } catch {}
          render();
        }
      }
    });
    window.addEventListener('pagehide', () => {
      if (dataKey) {
        try { sessionStorage.setItem(SESSION_BACKGROUND_KEY, String(Date.now())); } catch {}
      }
    });
    sessionListenersInstalled = true;
  }
  sessionTimer = setInterval(() => {
    if (!dataKey) return;
    if (sessionExpired()) lockVault('已閒置超過 15 分鐘，工作臺已自動鎖定。');
  }, 10000);
}
async function restoreSessionUnlock() {
  const encoded = sessionStorage.getItem(SESSION_KEY);
  const metaStamp = sessionStorage.getItem(SESSION_META_KEY);
  if (!encoded || metaStamp !== String(vaultMeta?.createdAt || '') || sessionExpired()) {
    clearSessionUnlock();
    return false;
  }
  try {
    const raw = b64ToBytes(encoded);
    dataKey = await crypto.subtle.importKey('raw', raw, { name:'AES-GCM' }, true, ['encrypt','decrypt']);
    db = { ...EMPTY(), ...(await decryptPayload(await idbGet('records','data'), dataKey)) };
    // A refresh is not a new background session; clear the pagehide marker after validating.
    sessionStorage.removeItem(SESSION_BACKGROUND_KEY);
    document.getElementById('vault-gate')?.remove();
    revealApp();
    startSessionMonitor();
    return true;
  } catch (err) {
    dataKey = null;
    db = EMPTY();
    clearSessionUnlock();
    return false;
  }
}
async function bootVault() {
  try {
    if (!crypto?.subtle || !indexedDB) throw new Error('此瀏覽器不支援必要的安全儲存功能。請使用 HTTPS 的最新版瀏覽器。');
    vaultDB = await openVaultDB();
    vaultMeta = await idbGet('records','meta');
    if (!vaultMeta) showGate('setup');
    else {
      showGate('unlock', '正在檢查目前的解鎖工作階段…');
      if (!(await restoreSessionUnlock())) showGate('unlock');
    }
  } catch (err) {
    showGate('blocked', err.message + ' 資料未被修改。');
  }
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
  events: { name: '行程', fields: [
    ['title', '行程名稱', 'text', { required: true }],
    ['startDate', '開始日期', 'date', { required: true }],
    ['endDate', '結束日期（同一天可留空）', 'date'],
    ['startTime', '開始時間（全天活動可留空）', 'time'],
    ['endTime', '結束時間', 'time'],
    ['category', '分類', 'select', { options: [['personal','個人'],['appointment','預約'],['exercise','運動'],['travel','旅行'],['other','其他']] }],
    ['repeat', '重複', 'select', { options: [['','不重複'],['daily','每天'],['weekly','每週'],['monthly','每月'],['yearly','每年']] }],
    ['repeatUntil', '重複結束日期（可留空，代表持續重複）', 'date'],
    ['notes', '備註', 'textarea']
  ] },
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
  const v = { ...(item || (list === 'tasks' ? { due: today() } : list === 'events' ? { startDate: calendarSelected, category: 'personal' } : {})) };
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
    <div class="actions">${item ? `<button type="button" class="archive">封存</button><button type="button" class="del">移至回收桶</button>` : ''}<button type="button" class="cancel">取消</button><button class="primary">儲存</button></div>`;
  $('#form').onsubmit = (e) => {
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
    if (list === 'events') {
      data.endDate = data.endDate || data.startDate;
      if (data.endDate < data.startDate) { e.preventDefault(); alert('結束日期不能早於開始日期。'); return; }
      if (data.repeatUntil && data.repeatUntil < data.startDate) { e.preventDefault(); alert('重複結束日期不能早於開始日期。'); return; }
      if (!data.repeat) data.repeatUntil = '';
      if (!data.startTime) data.endTime = '';
      if (data.startTime && data.endTime && data.endTime <= data.startTime && data.endDate === data.startDate) { alert('同一天的結束時間必須晚於開始時間。'); return; }
    }
    if (item) Object.assign(item, data); else db[list].push({ id: uid(), done: false, ...(list === 'habits' ? { log: [] } : {}), ...(list === 'lists' ? { items: [] } : {}), ...(list === 'notes' ? { created: Date.now() } : {}), ...data });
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
  if (item) {
    $('#form .archive').onclick = () => { $('#dlg').close(); moveToArchive(list,id); };
    $('#form .del').onclick = () => { if (!confirm('將資料移至回收桶？')) return; $('#dlg').close(); moveToRecycle(list,id); };
  }
  $('#dlg').showModal();
}

/* ---------- Calendar & Schedule ---------- */
let calendarMode = 'month';
let calendarCursor = parse(today());
let calendarSelected = today();
const addDays = (s, n) => { const d = parse(s); d.setDate(d.getDate() + n); return iso(d); };
const monthStart = d => new Date(d.getFullYear(), d.getMonth(), 1);
const monthEnd = d => new Date(d.getFullYear(), d.getMonth() + 1, 0);
const monthLabel = d => d.toLocaleDateString('zh-TW', { year: 'numeric', month: 'long' });
const eventRepeatLabel = { daily: '每天', weekly: '每週', monthly: '每月', yearly: '每年' };
function eventOccursOn(ev, day) {
  const duration = Math.max(0, Math.round((parse(ev.endDate || ev.startDate) - parse(ev.startDate)) / 864e5));
  if (day < ev.startDate || (ev.repeatUntil && day > ev.repeatUntil)) return false;
  const matches = candidate => {
    if (candidate < ev.startDate) return false;
    if (!ev.repeat) return candidate === ev.startDate;
    const start = parse(ev.startDate), current = parse(candidate);
    if (ev.repeat === 'daily') return true;
    if (ev.repeat === 'weekly') return current.getDay() === start.getDay();
    if (ev.repeat === 'monthly') return current.getDate() === Math.min(start.getDate(), new Date(current.getFullYear(), current.getMonth()+1, 0).getDate());
    if (ev.repeat === 'yearly') return current.getMonth() === start.getMonth() && current.getDate() === Math.min(start.getDate(), new Date(current.getFullYear(), current.getMonth()+1, 0).getDate());
    return false;
  };
  for (let offset = 0; offset <= duration; offset++) if (matches(addDays(day, -offset))) return true;
  return false;
}
function dateOccursOn(x, day) {
  if (day < x.date) return false;
  if (!x.repeat) return day === x.date;
  const start = parse(x.date), current = parse(day);
  if (x.repeat === 'monthly') return current.getDate() === Math.min(start.getDate(), new Date(current.getFullYear(), current.getMonth()+1, 0).getDate());
  if (x.repeat === 'yearly') return current.getMonth() === start.getMonth() && current.getDate() === Math.min(start.getDate(), new Date(current.getFullYear(), current.getMonth()+1, 0).getDate());
  return false;
}
function eventEntries(day) {
  const events = activeRecords('events').filter(e => eventOccursOn(e, day)).map(e => ({ kind: 'event', id: e.id, title: e.title, time: e.startTime || '', category: e.category || 'personal', repeat: e.repeat }));
  const tasks = activeRecords('tasks').filter(t => !t.done && t.due === day).map(t => ({ kind: 'task', id: t.id, title: t.title, time: t.time || '', repeat: t.repeat }));
  const dates = activeRecords('dates').filter(x => dateOccursOn(x, day)).map(x => ({ kind: 'date', id: x.id, title: x.title, time: '', repeat: x.repeat }));
  const documents = activeRecords('documents').filter(x => x.expiryDate === day).map(x => ({ kind: 'document', id: x.id, title: `文件到期：${x.name}`, time: '', repeat: '' }));
  return [...events, ...tasks, ...dates, ...documents].sort((a,b) => (a.time || '99:99').localeCompare(b.time || '99:99'));
}
function calendarEntryCard(x) {
  const label = x.time ? x.time + ' · ' : '全天 · ';
  const cat = x.kind === 'task' ? '待辦' : x.kind === 'date' ? '重要日期' : x.kind === 'document' ? '文件到期' : ({personal:'個人',appointment:'預約',exercise:'運動',travel:'旅行',other:'其他'}[x.category] || '行程');
  return `<article class="calendar-entry ${x.kind}"><button class="entry-main" data-open-entry="${x.kind}" data-id="${esc(x.id)}"><span class="entry-time">${esc(label)}</span><span class="entry-title">${esc(x.title)}</span><span class="entry-type">${cat}${x.repeat ? ' · 重複' : ''}</span></button></article>`;
}
function calendarView() {
  const cursor = calendarCursor, selected = calendarSelected;
  const start = calendarMode === 'month' ? (() => { const d=monthStart(cursor); d.setDate(d.getDate()-d.getDay()); return iso(d); })() : calendarMode === 'week' ? (() => { const d=parse(selected); d.setDate(d.getDate()-d.getDay()); return iso(d); })() : selected;
  const count = calendarMode === 'month' ? 42 : calendarMode === 'week' ? 7 : 1;
  const days = Array.from({length:count}, (_,i)=>addDays(start,i));
  const head = `<div class="calendar-toolbar"><button data-cal-shift="-1" aria-label="上一個">‹</button><strong>${calendarMode === 'month' ? monthLabel(cursor) : calendarMode === 'week' ? `${start} – ${addDays(start,6)}` : parse(selected).toLocaleDateString('zh-TW',{year:'numeric',month:'long',day:'numeric'})}</strong><button data-cal-shift="1" aria-label="下一個">›</button></div>
    <div class="calendar-modes">${[['month','月'],['week','週'],['day','日'],['agenda','列表']].map(([m,l])=>`<button class="${calendarMode===m?'selected':''}" data-cal-mode="${m}">${l}</button>`).join('')}</div>`;
  let grid = '';
  if (calendarMode === 'month' || calendarMode === 'week') {
    grid = `<div class="calendar-grid"><div class="weekday">日</div><div class="weekday">一</div><div class="weekday">二</div><div class="weekday">三</div><div class="weekday">四</div><div class="weekday">五</div><div class="weekday">六</div>${days.map(day=>{
      const d=parse(day), inMonth=calendarMode !== 'month' || d.getMonth()===cursor.getMonth(), entries=eventEntries(day);
      return `<button class="calendar-day ${day===today()?'is-today':''} ${day===selected?'is-selected':''} ${inMonth?'':'outside'}" data-cal-day="${day}"><span class="day-number">${d.getDate()}</span><span class="day-dots">${entries.slice(0,3).map(x=>`<i class="dot ${x.kind}"></i>`).join('')}</span><small>${entries.length?entries.length+' 項':''}</small></button>`;
    }).join('')}</div>`;
  }
  const listDays = calendarMode === 'agenda' ? Array.from({length:30},(_,i)=>addDays(selected,i)) : [selected];
  const agenda = listDays.map(day=>{const entries=eventEntries(day); return `<section class="agenda-day"><h3>${parse(day).toLocaleDateString('zh-TW',{month:'long',day:'numeric',weekday:'short'})}</h3>${entries.length?entries.map(calendarEntryCard).join(''):'<p class="mut">沒有行程</p>'}</section>`;}).join('');
  return head + grid + `<div class="selected-date-head"><strong>${calendarMode==='agenda'?'未來 30 天':parse(selected).toLocaleDateString('zh-TW',{month:'long',day:'numeric',weekday:'short'})}</strong><button data-add="events">＋ 新增行程</button></div>` + (calendarMode==='day'||calendarMode==='agenda'?agenda:agenda);
}
function shiftCalendar(amount) {
  if (calendarMode === 'month') { calendarCursor = new Date(calendarCursor.getFullYear(), calendarCursor.getMonth()+amount, 1); calendarSelected = iso(new Date(calendarCursor.getFullYear(), calendarCursor.getMonth(), 1)); }
  else if (calendarMode === 'week') calendarSelected = addDays(calendarSelected, amount*7);
  else calendarSelected = addDays(calendarSelected, amount*(calendarMode==='agenda'?30:1));
  if (calendarMode !== 'month') calendarCursor = parse(calendarSelected);
  render();
}


/* ---------- Health & Fitness ---------- */
/* ---------- Document Vault ---------- */
const DOC_CATEGORIES = { personal:'個人文件', identity:'身分證件', vehicle:'駕駛及車輛', insurance:'保險', education:'學歷證書', employment:'工作文件', financial:'財務文件', medical:'醫療文件', travel:'旅行文件', other:'其他' };
let documentQuery = '';
let documentCategory = 'all';
const docDateText = s => s ? new Date(`${s}T00:00:00`).toLocaleDateString('zh-TW',{year:'numeric',month:'2-digit',day:'2-digit'}) : '未設定';
function documentAlerts() {
  return activeRecords('documents').filter(d => d.expiryDate && diffDays(d.expiryDate) <= Number(d.remindDays ?? 30))
    .sort((a,b) => (a.expiryDate || '9999').localeCompare(b.expiryDate || '9999'));
}
function documentDialog(id='') {
  const item = activeRecords('documents').find(x=>x.id===id);
  const v = item || { category:'personal', remindDays:'30', issueDate:'', expiryDate:'', versions:[] };
  $('#form').innerHTML = `<h2>${item?'編輯':'新增'}文件</h2>
    <label>文件名稱<input name="name" required maxlength="100" value="${esc(v.name||'')}" placeholder="例如：汽車保險證書"></label>
    <label>文件分類<select name="category">${Object.entries(DOC_CATEGORIES).map(([k,l])=>`<option value="${k}" ${v.category===k?'selected':''}>${l}</option>`).join('')}</select></label>
    <label>發出機構／單位<input name="issuer" maxlength="100" value="${esc(v.issuer||'')}"></label>
    <label>文件編號／參考編號<input name="reference" maxlength="100" value="${esc(v.reference||'')}"></label>
    <div class="doc-date-grid"><label>發出日期<input name="issueDate" type="date" value="${esc(v.issueDate||'')}"></label><label>到期日期<input name="expiryDate" type="date" value="${esc(v.expiryDate||'')}"></label></div>
    <label>到期提醒<select name="remindDays">${[['30','提前 30 天'],['14','提前 14 天'],['7','提前 7 天'],['3','提前 3 天'],['0','到期當天']].map(([k,l])=>`<option value="${k}" ${String(v.remindDays??30)===k?'selected':''}>${l}</option>`).join('')}</select></label>
    <label>備註<textarea name="notes" rows="3" maxlength="1500">${esc(v.notes||'')}</textarea></label>
    <label>附件（PDF 或圖片，單檔最多 8 MB）<input id="doc-file" name="file" type="file" accept="application/pdf,image/*"><small class="mut">${v.attachmentName?`目前附件：${esc(v.attachmentName)}`:'尚未附加文件'}</small></label>
    ${item?.attachmentData ? `<button type="button" class="doc-download" data-doc-download="${esc(item.id)}">下載目前附件：${esc(item.attachmentName)}</button>`:''}
    ${item && item.versions?.length ? `<div class="doc-version-list"><p class="mut">舊附件版本（最多保留 3 個）</p>${item.versions.map((v,i)=>`<button type="button" data-doc-version="${esc(item.id)}" data-version-index="${i}">下載 ${esc(v.name||`舊版本 ${i+1}`)} · ${esc((v.savedAt||'').slice(0,10))}</button>`).join('')}</div>`:''}
    <div class="actions">${item?'<button type="button" class="archive">封存</button><button type="button" class="del">移至回收桶</button>':''}<button type="button" class="cancel">取消</button><button class="primary">儲存</button></div>`;
  $('#form').onsubmit = async e => {
    e.preventDefault();
    const f = $('#form'), data = Object.fromEntries(new FormData(f));
    const file = f.elements.file.files?.[0];
    if (data.issueDate && data.expiryDate && data.expiryDate < data.issueDate) { alert('到期日期不能早於發出日期。'); return; }
    let attachment = item ? { attachmentName:item.attachmentName||'', attachmentType:item.attachmentType||'', attachmentData:item.attachmentData||'', attachmentSize:item.attachmentSize||0, versions:[...(item.versions||[])] } : { attachmentName:'', attachmentType:'', attachmentData:'', attachmentSize:0, versions:[] };
    if (file) {
      if (!(file.type === 'application/pdf' || ['image/jpeg','image/png','image/webp','image/gif','image/heic','image/heif'].includes(file.type))) { alert('只支援 PDF、JPG、PNG、WebP、GIF 或 HEIC 圖片附件。'); return; }
      if (file.size > 8*1024*1024) { alert('單一附件不可超過 8 MB。'); return; }
      if (attachment.attachmentData) attachment.versions.unshift({ name:attachment.attachmentName, type:attachment.attachmentType, data:attachment.attachmentData, size:attachment.attachmentSize, savedAt:new Date().toISOString() });
      attachment.versions = attachment.versions.slice(0,3);
      const bytes = new Uint8Array(await file.arrayBuffer());
      attachment.attachmentName = file.name; attachment.attachmentType = file.type;
      attachment.attachmentData = bytesToB64(bytes); attachment.attachmentSize = file.size;
    }
    const record = { ...(item||{}), id:item?.id||uid(), name:data.name.trim(), category:data.category, issuer:data.issuer.trim(), reference:data.reference.trim(), issueDate:data.issueDate, expiryDate:data.expiryDate, remindDays:Number(data.remindDays), notes:data.notes.trim(), ...attachment, updatedAt:new Date().toISOString(), createdAt:item?.createdAt||new Date().toISOString() };
    if (item) Object.assign(item,record); else db.documents.push(record);
    await save(); $('#dlg').close(); render(); toast('文件資料已加密儲存');
  };
  $('#form .cancel').onclick=()=>$('#dlg').close();
  if(item) { $('#form .archive').onclick=()=>{ $('#dlg').close(); moveToArchive('documents',id); }; $('#form .del').onclick=()=>{ if(!confirm('將這份文件及附件移至回收桶？'))return; $('#dlg').close(); moveToRecycle('documents',id); }; }
  $('#dlg').showModal();
}
function documentDownload(id, version=-1) {
  const d=(db.documents||[]).find(x=>x.id===id); if(!d)return;
  const a=version<0?{name:d.attachmentName,type:d.attachmentType,data:d.attachmentData}:d.versions?.[version];
  if(!a?.data)return toast('這份文件沒有附件');
  const blob=new Blob([b64ToBytes(a.data)],{type:a.type||'application/octet-stream'}), url=URL.createObjectURL(blob), link=document.createElement('a');
  link.href=url; link.download=a.name||d.name; document.body.appendChild(link); link.click(); link.remove(); setTimeout(()=>URL.revokeObjectURL(url),1500);
}
function documentCard(d) {
  const expiry=d.expiryDate?`到期：${docDateText(d.expiryDate)}${diffDays(d.expiryDate)<0?' · 已過期':''}`:'沒有設定到期日';
  return `<article class="doc-card"><button class="doc-main" data-doc-edit="${esc(d.id)}"><span class="doc-icon">${d.attachmentType==='application/pdf'?'PDF':'FILE'}</span><span class="doc-info"><strong>${esc(d.name)}</strong><small>${esc(DOC_CATEGORIES[d.category]||'其他')} · ${esc(expiry)}</small><small>${d.attachmentName?'已附加：'+esc(d.attachmentName):'沒有附件'}${d.issuer?' · '+esc(d.issuer):''}</small></span><span class="health-chevron">›</span></button>${d.attachmentData?`<button class="doc-download" data-doc-download="${esc(d.id)}">下載附件</button>`:''}</article>`;
}
function documentsView() {
  const docs=activeRecords('documents').filter(d=>(documentCategory==='all'||d.category===documentCategory)&&(!documentQuery||`${d.name} ${d.issuer||''} ${d.reference||''} ${d.notes||''}`.toLowerCase().includes(documentQuery.toLowerCase()))).sort((a,b)=>(a.expiryDate||'9999').localeCompare(b.expiryDate||'9999'));
  const alerts=documentAlerts();
  return `<div class="vault-summary"><strong>${activeRecords('documents').length} 份文件</strong><span>${alerts.length} 份需要留意到期日</span></div>
    ${alerts.length?`<section class="doc-alerts"><h2>到期提醒</h2>${alerts.slice(0,5).map(d=>`<button data-doc-edit="${esc(d.id)}"><strong>${esc(d.name)}</strong><small>${diffDays(d.expiryDate)<0?'已過期 '+Math.abs(diffDays(d.expiryDate))+' 天':diffDays(d.expiryDate)===0?'今天到期':`${diffDays(d.expiryDate)} 天後到期`}</small></button>`).join('')}</section>`:''}
    <input id="doc-search" type="search" placeholder="搜尋文件名稱、機構或備註" value="${esc(documentQuery)}" aria-label="搜尋文件">
    <label class="doc-filter">文件分類<select id="doc-category"><option value="all">全部分類</option>${Object.entries(DOC_CATEGORIES).map(([k,l])=>`<option value="${k}" ${documentCategory===k?'selected':''}>${l}</option>`).join('')}</select></label>
    <div class="doc-list">${docs.length?docs.map(documentCard).join(''):'<p class="empty">目前沒有符合條件的文件。點擊右下角 ＋ 新增。</p>'}</div>
    <p class="health-footnote">文件及附件會隨整個保險庫加密儲存。單檔附件上限 8 MB；請定期匯出加密備份。此模組不會自動上傳雲端。</p>`;
}

const healthTypeLabel = { weight:'體重／身體數據', workout:'運動', sleep:'睡眠', water:'飲水' };
const healthActivityLabel = { football:'足球', running:'跑步', walking:'步行', strength:'重量訓練', cycling:'單車', swimming:'游泳', other:'其他' };
function healthRecords(type) {
  return activeRecords('healthRecords').filter(x => !type || x.type === type).sort((a,b) => (b.date || '').localeCompare(a.date || '') || (b.createdAt || 0)-(a.createdAt || 0));
}
function healthAddDialog(type='weight', id='') {
  const item = activeRecords('healthRecords').find(x => x.id === id);
  const v = { date:today(), ...(item || {}) };
  const fields = type === 'weight'
    ? `<label>日期<input name="date" type="date" value="${esc(v.date)}" required></label>
       <label>體重（kg）<input name="weight" type="number" min="0" max="500" step="0.1" inputmode="decimal" value="${esc(v.weight ?? '')}" required></label>
       <label>腰圍（cm，可選）<input name="waist" type="number" min="0" max="300" step="0.1" inputmode="decimal" value="${esc(v.waist ?? '')}"></label>
       <label>體脂（%，可選）<input name="bodyFat" type="number" min="0" max="100" step="0.1" inputmode="decimal" value="${esc(v.bodyFat ?? '')}"></label>`
    : type === 'workout'
    ? `<label>日期<input name="date" type="date" value="${esc(v.date)}" required></label>
       <label>運動類型<select name="activity">${Object.entries(healthActivityLabel).map(([k,l])=>`<option value="${k}" ${v.activity===k?'selected':''}>${l}</option>`).join('')}</select></label>
       <label>運動時間（分鐘）<input name="duration" type="number" min="1" max="1440" step="1" inputmode="numeric" value="${esc(v.duration ?? '')}" required></label>
       <label>距離（km，可選）<input name="distance" type="number" min="0" max="1000" step="0.1" inputmode="decimal" value="${esc(v.distance ?? '')}"></label>
       <label>備註<textarea name="notes" rows="3">${esc(v.notes || '')}</textarea></label>`
    : type === 'sleep'
    ? `<label>日期（起床日）<input name="date" type="date" value="${esc(v.date)}" required></label>
       <label>睡眠時間（小時）<input name="hours" type="number" min="0" max="24" step="0.1" inputmode="decimal" value="${esc(v.hours ?? '')}" required></label>
       <label>睡眠品質<select name="quality"><option value="">未評分</option>${[1,2,3,4,5].map(n=>`<option value="${n}" ${String(v.quality)===String(n)?'selected':''}>${n} / 5</option>`).join('')}</select></label>
       <label>備註<textarea name="notes" rows="3">${esc(v.notes || '')}</textarea></label>`
    : `<label>日期<input name="date" type="date" value="${esc(v.date)}" required></label>
       <label>飲水量（ml）<input name="amount" type="number" min="1" max="10000" step="1" inputmode="numeric" value="${esc(v.amount ?? '')}" required></label>
       <label>備註<textarea name="notes" rows="2">${esc(v.notes || '')}</textarea></label>`;
  $('#form').innerHTML = `<h2>${item?'編輯':'新增'}${healthTypeLabel[type]}</h2>${fields}
    <div class="actions">${item?'<button type="button" class="archive">封存</button><button type="button" class="del">移至回收桶</button>':''}<button type="button" class="cancel">取消</button><button class="primary">儲存</button></div>`;
  $('#form').onsubmit = e => {
    e.preventDefault();
    const raw = Object.fromEntries(new FormData($('#form')));
    const data = { type, date:raw.date, createdAt:item?.createdAt || Date.now() };
    for (const [k,val] of Object.entries(raw)) {
      if (k === 'date' || k === 'notes' && !val.trim()) continue;
      if (['weight','waist','bodyFat','duration','distance','hours','quality','amount'].includes(k)) {
        if (val !== '') data[k] = Number(val);
      } else data[k] = val;
    }
    if (item) {
      for (const key of ['waist','bodyFat','distance','notes','quality']) if (raw[key] === '') delete item[key];
      Object.assign(item,data);
    } else db.healthRecords.push({id:uid(),...data});
    save(); $('#dlg').close(); render(); toast('健康紀錄已儲存');
  };
  $('#form .cancel').onclick = () => $('#dlg').close();
  if (item) {
    $('#form .archive').onclick = () => { $('#dlg').close(); moveToArchive('healthRecords',id); };
    $('#form .del').onclick = () => { if (!confirm('將這筆健康紀錄移至回收桶？')) return; $('#dlg').close(); moveToRecycle('healthRecords',id); };
  }
  $('#dlg').showModal();
}
function healthRecordCard(x) {
  let detail = '';
  if (x.type === 'weight') detail = `${x.weight} kg${x.waist ? ` · 腰圍 ${x.waist} cm` : ''}${x.bodyFat ? ` · 體脂 ${x.bodyFat}%` : ''}`;
  if (x.type === 'workout') detail = `${healthActivityLabel[x.activity] || '運動'} · ${x.duration} 分鐘${x.distance ? ` · ${x.distance} km` : ''}`;
  if (x.type === 'sleep') detail = `${x.hours} 小時${x.quality ? ` · 品質 ${x.quality}/5` : ''}`;
  if (x.type === 'water') detail = `${Number(x.amount).toLocaleString()} ml`;
  return `<button class="health-record" data-health-edit="${esc(x.id)}"><span class="health-record-date">${esc(x.date)}</span><span class="health-record-main"><strong>${esc(healthTypeLabel[x.type] || '紀錄')}</strong><small>${esc(detail)}</small></span><span class="health-chevron">›</span></button>`;
}
function healthSummaryData() {
  const records = healthRecords();
  const weights = records.filter(x=>x.type==='weight');
  const workouts = records.filter(x=>x.type==='workout' && x.date >= daysAgo(6) && x.date <= today());
  const sleeps = records.filter(x=>x.type==='sleep').slice(0,7);
  const waters = records.filter(x=>x.type==='water' && x.date===today()).reduce((n,x)=>n+Number(x.amount||0),0);
  const workoutMinutes = workouts.reduce((n,x)=>n+Number(x.duration||0),0);
  return { latestWeight:weights[0], workoutCount:workouts.length, workoutMinutes, avgSleep:sleeps.length?sleeps.reduce((n,x)=>n+Number(x.hours||0),0)/sleeps.length:null, water:waters };
}
function healthView() {
  const s=healthSummaryData(), recent=healthRecords().slice(0,12);
  return `<div class="health-overview">
    <div class="health-stat"><small>最近體重</small><strong>${s.latestWeight?`${s.latestWeight.weight} kg`:'—'}</strong><span>${s.latestWeight?esc(s.latestWeight.date):'尚未記錄'}</span></div>
    <div class="health-stat"><small>本週運動</small><strong>${s.workoutMinutes} 分鐘</strong><span>${s.workoutCount} 次活動</span></div>
    <div class="health-stat"><small>最近睡眠平均</small><strong>${s.avgSleep===null?'—':s.avgSleep.toFixed(1)+' 小時'}</strong><span>最近最多 7 筆紀錄</span></div>
    <div class="health-stat"><small>今日飲水</small><strong>${s.water.toLocaleString()} ml</strong><span>今日累計</span></div>
  </div>
  <h2>快速新增</h2><div class="health-actions">
    <button data-health-add="weight">＋ 體重</button><button data-health-add="workout">＋ 運動</button>
    <button data-health-add="sleep">＋ 睡眠</button><button data-health-add="water">＋ 飲水</button>
  </div>
  <h2>最近紀錄</h2>${recent.length?recent.map(healthRecordCard).join(''):'<p class="empty">還沒有健康紀錄。可以先記錄體重或今天的運動。</p>'}
  <p class="health-footnote">這是個人生活紀錄工具，不提供醫療診斷或健康風險判斷。所有紀錄只儲存在本機加密保險庫。</p>`;
}

/* ---------- 筆記 ---------- */
let query = '';
let globalSearchQuery = '';
let globalSearchCategory = 'all';
let globalSearchFrom = '';
let globalSearchTo = '';
const when = ms => ms ? new Date(ms).toLocaleString('zh-TW', { month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit', hour12: false }) : '';
const noteCard = n => `<article class="note ${n.pinned ? 'pinned' : ''}">
  <div class="body" data-edit="notes" data-id="${esc(n.id)}">${esc(n.text).replace(/\n/g, '<br>')}</div>
  <footer><span class="mut">${when(n.created)}</span>
  <button data-note="pin" data-id="${esc(n.id)}">${n.pinned ? '取消置頂' : '置頂'}</button>
  <button data-note="task" data-id="${esc(n.id)}">轉待辦</button>
  <button data-note="archive" data-id="${esc(n.id)}">封存</button>
  <button data-note="del" data-id="${esc(n.id)}">刪除</button></footer></article>`;
function noteList() {
  const q = query.trim().toLowerCase();
  const list = activeRecords('notes').slice().reverse()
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
  else if (action === 'archive') { moveToArchive('notes', id); return; }
  else if (action === 'task') {
    const task = { id: uid(), done: false, title: String(n.text).split('\n')[0].slice(0, 80), due: today(), repeat: '' };
    db.tasks.push(task);
    toast('已加入今天的待辦', () => { db.tasks = db.tasks.filter(t => t.id !== task.id); });
  } else {
    moveToRecycle('notes', id);
  }
  if (action !== 'del') { save(); render(); }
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
  const items = (l.items||[]).filter(x=>!x.archivedAt&&!x.deletedAt).sort((a, b) => !!a.done - !!b.done);
  const left = items.filter(x => !x.done).length;
  return `<article class="note" data-list-card="${esc(l.id)}"><div class="body title" data-edit="lists" data-id="${esc(l.id)}">${esc(l.name)} <span class="mut">${items.length ? `· 剩 ${left} 項` : ''}</span></div>
    ${items.map(x => `<div class="item ${x.done ? 'done' : ''}"><button class="check" data-item="toggle" data-list="${esc(l.id)}" data-id="${esc(x.id)}" aria-label="打勾" aria-pressed="${!!x.done}">${x.done ? '✓' : ''}</button>
      <span>${esc(x.text)}</span><button class="x" data-item="remove" data-list="${esc(l.id)}" data-id="${esc(x.id)}" aria-label="刪除">×</button></div>`).join('')}
    <form class="additem" data-list="${esc(l.id)}"><input name="text" placeholder="新增項目" aria-label="新增項目" autocomplete="off" required><button>加入</button></form>
    ${items.length > left ? `<footer><button data-item="reset" data-list="${esc(l.id)}">全部取消打勾</button><button data-item="clear" data-list="${esc(l.id)}">刪除已打勾</button></footer>` : ''}</article>`;
}

/* ---------- Simple Finance ---------- */
const FINANCE_CATEGORIES = {
  expense: ['餐飲','交通','購物','帳單／水電','保險','娛樂','醫療／健康','教育','旅行','其他支出'],
  income: ['薪資','兼職／業務收入','投資收入','退款／補貼','其他收入']
};
let financeMonth = today().slice(0,7);
const financeMoney = cents => 'RM ' + (Math.abs(Number(cents)||0)/100).toLocaleString('en-MY',{minimumFractionDigits:2,maximumFractionDigits:2});
const financeSigned = (type,cents) => `${type==='income'?'+':'−'} ${financeMoney(cents)}`;
function financeDateAdd(date, frequency) {
  const [y,m,d]=date.split('-').map(Number);
  if(frequency==='weekly'){const x=new Date(y,m-1,d+7);return `${x.getFullYear()}-${String(x.getMonth()+1).padStart(2,'0')}-${String(x.getDate()).padStart(2,'0')}`;}
  const targetMonth=m; const last=new Date(y,m+1,0).getDate();
  const x=new Date(y,m,d>last?last:d);
  return `${x.getFullYear()}-${String(x.getMonth()+1).padStart(2,'0')}-${String(x.getDate()).padStart(2,'0')}`;
}
function generateDueFinanceTransactions() {
  db.recurringFinanceRules ||= [];
  let created=0;
  for(const rule of db.recurringFinanceRules){
    if(rule.paused) continue;
    let guard=0;
    while(rule.nextDate && rule.nextDate<=today() && (!rule.endDate || rule.nextDate<=rule.endDate) && guard<120){
      const exists=(db.financeTransactions||[]).some(x=>x.recurringRuleId===rule.id && x.date===rule.nextDate);
      if(!exists){db.financeTransactions.push({id:uid(),createdAt:Date.now(),type:rule.type,date:rule.nextDate,category:rule.category,amountCents:rule.amountCents,note:rule.note||'',recurringRuleId:rule.id});created++;}
      rule.nextDate=financeDateAdd(rule.nextDate,rule.frequency); guard++;
    }
    if(rule.endDate && rule.nextDate>rule.endDate) rule.paused=true;
  }
  if(created){save();toast(`已自動建立 ${created} 筆定期交易`);}
  return created;
}
function recurringFinanceDialog(){
  const cats=FINANCE_CATEGORIES.expense;
  $('#form').innerHTML=`<h2>新增定期交易</h2>
    <p class="mut">系統會在 App 解鎖時補齊已到期的交易；不會在 App 關閉時執行。</p>
    <label>交易類型<select name="type" id="finance-rule-type"><option value="expense">支出 Expense</option><option value="income">收入 Income</option></select></label>
    <label>金額（MYR）<input name="amount" type="number" inputmode="decimal" min="0.01" step="0.01" placeholder="0.00" required></label>
    <label>分類<select name="category" id="finance-rule-category">${cats.map(c=>`<option value="${esc(c)}">${esc(c)}</option>`).join('')}</select></label>
    <label>首次交易日期<input name="nextDate" type="date" value="${today()}" required></label>
    <label>重複週期<select name="frequency"><option value="monthly">每月</option><option value="weekly">每週</option></select></label>
    <label>結束日期（選填）<input name="endDate" type="date"></label>
    <label>備註（選填）<input name="note" maxlength="120" placeholder="例如：手機費"></label>
    <div class="actions"><button type="button" class="cancel">取消</button><button class="primary">建立定期規則</button></div>`;
  const typeEl=$('#finance-rule-type'), catEl=$('#finance-rule-category');
  typeEl.onchange=()=>{catEl.innerHTML=FINANCE_CATEGORIES[typeEl.value].map(c=>`<option value="${esc(c)}">${esc(c)}</option>`).join('');};
  $('#form').onsubmit=e=>{e.preventDefault();const f=new FormData(e.currentTarget),amount=Number(f.get('amount')),nextDate=String(f.get('nextDate')||''),endDate=String(f.get('endDate')||''),type=String(f.get('type')),frequency=String(f.get('frequency')),category=String(f.get('category'));
    if(!Number.isFinite(amount)||amount<=0||amount>999999999||!/^\d{4}-\d{2}-\d{2}$/.test(nextDate)||!['monthly','weekly'].includes(frequency)||!FINANCE_CATEGORIES[type]?.includes(category)||(endDate&&(!/^\d{4}-\d{2}-\d{2}$/.test(endDate)||endDate<nextDate))){alert('請檢查金額、日期及定期規則設定。');return;}
    db.recurringFinanceRules ||= [];db.recurringFinanceRules.push({id:uid(),type,amountCents:Math.round(amount*100),category,nextDate,endDate,frequency,note:String(f.get('note')||'').trim(),paused:false,createdAt:Date.now()});
    save();$('#dlg').close();generateDueFinanceTransactions();tab='finance';render();toast('定期交易規則已建立');};
  $('#form .cancel').onclick=()=>$('#dlg').close();$('#dlg').showModal();
}
function financeView() {
  const rows=activeRecords('financeTransactions').filter(x=>String(x.date||'').slice(0,7)===financeMonth).sort((a,b)=>b.date.localeCompare(a.date)||(b.createdAt||0)-(a.createdAt||0));
  const income=rows.filter(x=>x.type==='income').reduce((n,x)=>n+x.amountCents,0);
  const expense=rows.filter(x=>x.type==='expense').reduce((n,x)=>n+x.amountCents,0);
  const byCategory={};
  rows.filter(x=>x.type==='expense').forEach(x=>byCategory[x.category]=(byCategory[x.category]||0)+x.amountCents);
  const categoryRows=Object.entries(byCategory).sort((a,b)=>b[1]-a[1]).map(([name,total])=>`<div class="finance-category-row"><span>${esc(name)}</span><strong>${financeMoney(total)}</strong></div>`).join('');
  const transactionRows=rows.map(x=>`<article class="finance-transaction"><div class="finance-transaction-copy"><strong>${esc(x.category)}</strong><small>${esc(x.date)}${x.note?` · ${esc(x.note)}`:''}</small></div><strong class="finance-amount ${x.type==='income'?'income':'expense'}">${financeSigned(x.type,x.amountCents)}</strong><div class="finance-transaction-actions"><button data-finance-edit="${esc(x.id)}">編輯</button><button data-finance-delete="${esc(x.id)}">刪除</button></div></article>`).join('');
  const rules=(db.recurringFinanceRules||[]).map(r=>`<article class="finance-transaction"><div class="finance-transaction-copy"><strong>${esc(r.category)} · ${r.frequency==='monthly'?'每月':'每週'}</strong><small>${financeMoney(r.amountCents)} · 下次 ${esc(r.nextDate)}${r.paused?' · 已暫停':''}</small></div><div class="finance-transaction-actions"><button data-finance-rule-toggle="${esc(r.id)}">${r.paused?'啟用':'暫停'}</button><button data-finance-rule-delete="${esc(r.id)}">刪除</button></div></article>`).join('');
  return `<div class="finance-heading"><div><p class="mut">簡單記錄日常收入與支出</p><div class="inline-actions"><button class="primary" data-act="financeAdd">＋ 新增交易</button><button class="subtle-btn" data-act="financeRuleAdd">＋ 定期交易</button></div></div><label class="finance-month-label">月份<input id="finance-month" type="month" value="${esc(financeMonth)}"></label></div>` +
    `<div class="finance-summary"><article><small>本月收入</small><strong class="income">${financeMoney(income)}</strong></article><article><small>本月支出</small><strong class="expense">${financeMoney(expense)}</strong></article><article class="finance-net"><small>本月結餘</small><strong class="${income-expense<0?'expense':'income'}">${income-expense<0?'− ':''}${financeMoney(income-expense)}</strong></article></div>
    ${section('支出分類',categoryRows,'本月尚無支出紀錄')}
    ${section('定期交易規則',rules,'尚未設定定期交易')}
    ${section(`交易紀錄 · ${rows.length} 筆`,transactionRows,'本月尚無交易紀錄')}
    <p class="health-footnote">這是簡易收支紀錄，不管理現金／銀行帳戶餘額，也不處理轉帳或信用卡。</p>`;
}
function financeDialog(id='') {
  const item=(db.financeTransactions||[]).find(x=>x.id===id);
  const v=item||{type:'expense',date:today(),category:FINANCE_CATEGORIES.expense[0],amountCents:0,note:''};
  const categories=FINANCE_CATEGORIES[v.type]||FINANCE_CATEGORIES.expense;
  $('#form').innerHTML=`<h2>${item?'編輯':'新增'}交易</h2>
    <label>交易類型<select name="type" id="finance-type"><option value="expense" ${v.type==='expense'?'selected':''}>支出 Expense</option><option value="income" ${v.type==='income'?'selected':''}>收入 Income</option></select></label>
    <label>金額（MYR）<input name="amount" type="number" inputmode="decimal" min="0.01" step="0.01" value="${item?(v.amountCents/100).toFixed(2):''}" placeholder="0.00" required></label>
    <label>日期<input name="date" type="date" value="${esc(v.date)}" required></label>
    <label>分類<select name="category" id="finance-category">${categories.map(c=>`<option value="${esc(c)}" ${v.category===c?'selected':''}>${esc(c)}</option>`).join('')}</select></label>
    <label>備註（選填）<input name="note" type="text" maxlength="120" value="${esc(v.note||'')}" placeholder="例如：午餐、交通費"></label>
    <div class="actions">${item?'<button type="button" class="del" id="finance-move-delete">移至回收桶</button>':''}<button type="button" class="cancel">取消</button><button class="primary">儲存</button></div>`;
  const typeEl=$('#finance-type'), categoryEl=$('#finance-category');
  typeEl.onchange=()=>{const prev=categoryEl.value;categoryEl.innerHTML=FINANCE_CATEGORIES[typeEl.value].map(c=>`<option value="${esc(c)}">${esc(c)}</option>`).join('');if(FINANCE_CATEGORIES[typeEl.value].includes(prev))categoryEl.value=prev;};
  $('#form').onsubmit=e=>{e.preventDefault();const f=new FormData(e.currentTarget);const amount=Number(f.get('amount'));const date=String(f.get('date')||'');const type=String(f.get('type')||'');const category=String(f.get('category')||'');if(!Number.isFinite(amount)||amount<=0||amount>999999999){alert('請輸入有效的正數金額。');return;}if(!/^\d{4}-\d{2}-\d{2}$/.test(date)||!['income','expense'].includes(type)||!FINANCE_CATEGORIES[type].includes(category)){alert('交易資料無效，請檢查日期、類型及分類。');return;}const data={type,date,category,amountCents:Math.round(amount*100),note:String(f.get('note')||'').trim()};if(item)Object.assign(item,data);else db.financeTransactions.push({id:uid(),createdAt:Date.now(),...data});financeMonth=date.slice(0,7);save();$('#dlg').close();tab='finance';render();toast(item?'交易已更新':'交易已新增');};
  $('#form .cancel').onclick=()=>$('#dlg').close();
  if(item)$('#finance-move-delete').onclick=()=>{if(!confirm('將這筆交易移至回收桶？'))return;$('#dlg').close();moveToRecycle('financeTransactions',id);};
  $('#dlg').showModal();
}

/* ---------- Global Search 2.0 ---------- */
const GLOBAL_SEARCH_TYPES = [
  ['events','行程'],['tasks','待辦'],['notes','筆記'],['lists','清單'],['dates','重要日期'],
  ['habits','習慣'],['healthRecords','健康紀錄'],['documents','文件'],['financeTransactions','記賬交易']
];
const searchDate = value => {
  if (!value) return '';
  if (typeof value === 'number') return iso(new Date(value));
  const match = String(value).match(/\d{4}-\d{2}-\d{2}/);
  return match ? match[0] : '';
};
const searchHealthDetail = x => {
  if (x.type === 'weight') return `${x.weight ?? ''} kg ${x.waist ? `腰圍 ${x.waist} cm` : ''} ${x.bodyFat ? `體脂 ${x.bodyFat}%` : ''}`;
  if (x.type === 'workout') return `${healthActivityLabel[x.activity] || '運動'} ${x.duration ?? ''} 分鐘 ${x.distance ? `${x.distance} km` : ''} ${x.notes || ''}`;
  if (x.type === 'sleep') return `${x.hours ?? ''} 小時 ${x.quality ? `品質 ${x.quality}/5` : ''} ${x.notes || ''}`;
  if (x.type === 'water') return `${x.amount ?? ''} ml ${x.notes || ''}`;
  return x.notes || '';
};
function globalSearchIndex() {
  const rows = [];
  const add = (key, item, title, detail, date, listId = '') => {
    if (!item || item.archivedAt || item.deletedAt) return;
    const typeName = key === 'listItems' ? '清單項目' : (GLOBAL_SEARCH_TYPES.find(x => x[0] === key)?.[1] || '資料');
    const text = [title, detail, typeName].filter(Boolean).join(' ');
    rows.push({ key, id: item.id, listId, title: String(title || '未命名資料'), detail: String(detail || ''), date: searchDate(date), typeName, text: text.toLocaleLowerCase() });
  };
  for (const x of activeRecords('events')) add('events', x, x.title, [x.notes, x.category, x.startTime, x.endTime, x.repeat].join(' '), x.startDate);
  for (const x of activeRecords('tasks')) add('tasks', x, x.title, [x.done ? '已完成' : '未完成', x.time, x.repeat].join(' '), x.due);
  for (const x of activeRecords('notes')) add('notes', x, x.text, x.pinned ? '置頂筆記' : '', x.created);
  for (const x of activeRecords('lists')) {
    add('lists', x, x.name, `${(x.items || []).filter(i => !i.archivedAt && !i.deletedAt).length} 個項目`, x.createdAt);
    for (const item of x.items || []) add('listItems', item, item.text, `清單：${x.name} ${item.done ? '已完成' : '未完成'}`, item.createdAt || x.createdAt, x.id);
  }
  for (const x of activeRecords('dates')) add('dates', x, x.title, [x.repeat, x.remind ? `提前 ${x.remind} 天提醒` : ''].join(' '), x.date);
  for (const x of activeRecords('habits')) add('habits', x, x.name, `連續 ${streak(x)} 天`, x.updatedAt || x.createdAt);
  for (const x of activeRecords('healthRecords')) add('healthRecords', x, healthTypeLabel[x.type] || '健康紀錄', searchHealthDetail(x), x.date);
  for (const x of activeRecords('documents')) add('documents', x, x.name, [DOC_CATEGORIES[x.category] || x.category, x.issuer, x.reference, x.notes, x.expiryDate ? `到期 ${x.expiryDate}` : '', x.attachmentName].join(' '), x.expiryDate || x.issueDate || x.createdAt);
  for (const x of activeRecords('financeTransactions')) add('financeTransactions', x, `${x.category} · ${financeMoney(x.amountCents)}`, [x.type === 'income' ? '收入' : '支出', x.note], x.date);
  return rows;
}
function globalSearchResults() {
  const tokens = globalSearchQuery.trim().toLocaleLowerCase().split(/\s+/).filter(Boolean);
  const rows = globalSearchIndex().filter(x => {
    if (globalSearchCategory !== 'all' && x.key !== globalSearchCategory && !(globalSearchCategory === 'lists' && x.key === 'listItems')) return false;
    if (tokens.length && !tokens.every(t => x.text.includes(t))) return false;
    if (globalSearchFrom && (!x.date || x.date < globalSearchFrom)) return false;
    if (globalSearchTo && (!x.date || x.date > globalSearchTo)) return false;
    return true;
  }).sort((a,b) => (b.date || '').localeCompare(a.date || '') || a.title.localeCompare(b.title, 'zh-Hant'));
  const shown = rows.slice(0, 100);
  const body = shown.map(x => `<button class="global-search-result" data-search-open="${esc(x.key)}" data-id="${esc(x.id)}" ${x.listId ? `data-list-id="${esc(x.listId)}"` : ''}>
    <span class="global-search-result-icon">${({events:'▦',tasks:'✓',notes:'✎',lists:'☷',listItems:'☷',dates:'◷',habits:'↗',healthRecords:'＋',documents:'▤',financeTransactions:'＄'})[x.key] || '•'}</span>
    <span class="global-search-result-copy"><strong>${esc(x.title)}</strong><small>${esc(x.typeName)}${x.detail ? ` · ${esc(x.detail).slice(0,150)}` : ''}</small></span>
    <span class="global-search-result-date">${esc(x.date || '無日期')}</span><b>›</b>
  </button>`).join('');
  const hint = !globalSearchQuery.trim() && !globalSearchFrom && !globalSearchTo && globalSearchCategory === 'all'
    ? '最近資料會先顯示在這裡。輸入關鍵字即可搜尋所有模組。'
    : '搜尋範圍包含使用中的資料；已封存及回收桶資料可在「工具 → 資料管理」查看。';
  return `<div class="global-search-summary"><strong>${rows.length} 筆結果</strong><small>${rows.length > 100 ? '目前顯示最新 100 筆' : hint}</small></div>${body || '<div class="global-search-empty"><span>⌕</span><strong>找不到符合的資料</strong><small>試試其他關鍵字，或調整分類及日期範圍。</small></div>'}`;
}
function globalSearchView() {
  return `<div class="page-intro"><div><p class="eyebrow">WORKSPACE SEARCH</p><h2 class="page-heading">全域搜尋</h2><p class="mut">一次搜尋行程、筆記、待辦、文件、健康及財務紀錄。</p></div></div>
    <label class="global-search-field"><span>⌕</span><input id="global-search-input" type="search" autocomplete="off" placeholder="搜尋名稱、備註、分類或內容…" value="${esc(globalSearchQuery)}"><button type="button" data-search-clear aria-label="清除搜尋" ${globalSearchQuery ? '' : 'hidden'}>×</button></label>
    <div class="global-search-filters"><label>資料類型<select id="global-search-category"><option value="all">所有類型</option>${GLOBAL_SEARCH_TYPES.map(([k,l])=>`<option value="${k}" ${globalSearchCategory===k?'selected':''}>${l}</option>`).join('')}</select></label><div class="global-search-date-filters"><label>開始日期<input id="global-search-from" type="date" value="${esc(globalSearchFrom)}"></label><label>結束日期<input id="global-search-to" type="date" value="${esc(globalSearchTo)}"></label></div></div>
    <div id="global-search-results">${globalSearchResults()}</div>
    <p class="health-footnote">搜尋只會讀取已解鎖的本機加密資料。附件目前依文件名稱及附件檔名搜尋，不會掃描 PDF 或圖片內文。封存及回收桶資料不會混入一般搜尋結果。</p>`;
}

let manageMode = 'all';
let manageQuery = '';
const MANAGED_TYPES = ['tasks','notes','lists','dates','habits','events','healthRecords','documents','financeTransactions'];
const MANAGED_NAMES = {tasks:'待辦',notes:'筆記',lists:'清單',dates:'重要日期',habits:'習慣',events:'行程',healthRecords:'健康紀錄',documents:'文件',financeTransactions:'記賬交易'};
function manageDataView() {
  const rows=[];
  for (const key of MANAGED_TYPES) for (const item of (db[key]||[])) {
    const status=item.deletedAt?'trash':item.archivedAt?'archive':'active';
    if (manageMode==='archive' && status!=='archive') continue;
    if (manageMode==='trash' && status!=='trash') continue;
    if (manageMode==='all' && status!=='active') continue;
    const label=managedRecordLabel(key,item);
    const searchable=[label,MANAGED_NAMES[key],item.notes,item.note,item.issuer,item.reference,item.category,item.date,item.due,item.startDate].join(' ').toLowerCase();
    if (manageQuery && !searchable.includes(manageQuery.toLowerCase())) continue;
    rows.push({key,item,status,label});
  }
  for(const list of db.lists||[]) for(const item of list.items||[]){ const status=item.deletedAt?'trash':item.archivedAt?'archive':'active'; if(manageMode==='archive'&&status!=='archive'||manageMode==='trash'&&status!=='trash'||manageMode==='all'&&status!=='active')continue; const label=managedRecordLabel('listItems',item); if(manageQuery&&![label,'清單項目',list.name].join(' ').toLowerCase().includes(manageQuery.toLowerCase()))continue; rows.push({key:'listItems',item,status,label}); }
  rows.sort((a,b)=>String(b.item.deletedAt||b.item.archivedAt||b.item.updatedAt||b.item.createdAt||'').localeCompare(String(a.item.deletedAt||a.item.archivedAt||a.item.updatedAt||a.item.createdAt||'')));
  const body=rows.map(({key,item,status,label})=>`<article class="manage-row"><div class="manage-copy"><strong>${esc(label||'未命名資料')}</strong><small>${(key==='listItems'?'清單項目':MANAGED_NAMES[key])} · ${status==='trash'?'回收桶':status==='archive'?'已封存':'使用中'}</small></div><div class="manage-actions">${status==='active'?`<button data-manage-action="archive" data-type="${key}" data-id="${esc(item.id)}">封存</button><button data-manage-action="trash" data-type="${key}" data-id="${esc(item.id)}">刪除</button>`:`<button data-manage-action="restore" data-type="${key}" data-id="${esc(item.id)}">還原</button>${status==='archive'?`<button data-manage-action="trash" data-type="${key}" data-id="${esc(item.id)}">移至回收桶</button>`:`<button class="danger-text" data-manage-action="purge" data-type="${key}" data-id="${esc(item.id)}">永久刪除</button>`}`}</div></article>`).join('');
  const allItems=(db.lists||[]).flatMap(l=>l.items||[]); const counts={all:MANAGED_TYPES.reduce((n,k)=>n+activeRecords(k).length,0)+allItems.filter(x=>!x.archivedAt&&!x.deletedAt).length,archive:MANAGED_TYPES.reduce((n,k)=>n+(db[k]||[]).filter(x=>x.archivedAt&&!x.deletedAt).length,0)+allItems.filter(x=>x.archivedAt&&!x.deletedAt).length,trash:MANAGED_TYPES.reduce((n,k)=>n+(db[k]||[]).filter(x=>x.deletedAt).length,0)+allItems.filter(x=>x.deletedAt).length};
  return `<p class="mut">搜尋筆記、待辦、行程、重要日期、習慣、健康紀錄、文件、記賬交易及清單項目。</p><input id="manage-search" type="search" placeholder="搜尋所有資料…" value="${esc(manageQuery)}"><div class="manage-tabs">${[['all','使用中'],['archive','封存'],['trash','回收桶']].map(([k,l])=>`<button class="${manageMode===k?'selected':''}" data-manage-mode="${k}">${l} ${counts[k]}</button>`).join('')}</div><div class="manage-list">${body||'<p class="empty">沒有符合條件的資料。</p>'}</div><p class="health-footnote">回收桶內的資料仍然保存在加密資料庫中。永久刪除無法復原，請先確認已有需要的備份。</p>`;
}

/* ---------- Reminder Center 1.0 ---------- */
let reminderFilter = 'active';
const reminderDateLabel = day => {
  const n = diffDays(day);
  return n < 0 ? `逾期 ${-n} 天 · ${day}` : n === 0 ? '今天' : `${n} 天後 · ${day}`;
};
function reminderItems() {
  const out = [];
  const add = (kind, id, occurrence, title, detail, date, targetKey) => {
    const key = `${kind}:${id}:${occurrence}`;
    const state = db.reminderStates?.[key] || {};
    if (state.dismissedAt || (state.snoozedUntil && state.snoozedUntil > today())) return;
    out.push({ key, kind, id, occurrence, title, detail, date, targetKey, read: !!state.readAt, state });
  };
  for (const t of activeRecords('tasks')) {
    if (t.done || !t.due || !/^\d{4}-\d{2}-\d{2}$/.test(t.due)) continue;
    const n = diffDays(t.due);
    if (n <= 7) add('task', t.id, t.due, t.title || '未命名待辦', t.repeat ? `待辦 · ${repeatText(t)}` : '待辦事項', t.due, 'tasks');
  }
  for (const e of activeRecords('events')) {
    if (!e.startDate) continue;
    for (let i=0;i<=7;i++) {
      const day = addDays(today(), i);
      if (eventOccursOn(e, day)) add('event', e.id, day, e.title || '未命名行程', e.startTime ? `行程 · ${e.startTime}` : '行程安排', day, 'events');
    }
  }
  for (const x of activeRecords('dates')) {
    const day = nextDate(x);
    if (day && (x.repeat || day >= today()) && diffDays(day) <= Math.max(0, Number(x.remind || 0))) { const cycle=x.repeat==='monthly'?'每月':x.repeat==='yearly'?'每年':''; add('date', x.id, day, x.title || '重要日期', cycle ? `重要日期 · ${cycle}` : '重要日期', day, 'dates'); }
  }
  for (const d of activeRecords('documents')) {
    if (!d.expiryDate) continue;
    const n = diffDays(d.expiryDate);
    if (n <= Number(d.remindDays ?? 30)) add('document', d.id, d.expiryDate, d.name || '未命名文件', '文件到期日', d.expiryDate, 'documents');
  }
  for (const h of activeRecords('habits')) {
    if (!(h.log || []).includes(today())) add('habit', h.id, today(), h.name || '習慣打卡', '今天尚未打卡', today(), 'habits');
  }
  return out.sort((a,b) => a.date.localeCompare(b.date) || Number(a.read)-Number(b.read) || a.title.localeCompare(b.title));
}
function reminderSummary(items) {
  const unread = items.filter(x=>!x.read).length;
  const overdue = items.filter(x=>diffDays(x.date)<0).length;
  return { unread, overdue };
}
function reminderCenterView() {
  const all = reminderItems();
  const visible = reminderFilter === 'unread' ? all.filter(x=>!x.read) : all;
  const summary = reminderSummary(all);
  const rows = visible.map(x => `<article class="reminder-card ${x.read?'is-read':''}">
    <div class="reminder-card-top"><span class="reminder-kind">${({task:'待辦',event:'行程',date:'重要日期',document:'文件到期',habit:'習慣'})[x.kind]}</span><time class="${diffDays(x.date)<0?'bad':diffDays(x.date)===0?'warn':''}">${esc(reminderDateLabel(x.date))}</time></div>
    <button class="reminder-open" data-reminder-open="${esc(x.kind)}" data-id="${esc(x.id)}"><strong>${esc(x.title)}</strong><small>${esc(x.detail)}</small></button>
    <div class="reminder-actions">${x.read?'':`<button data-reminder-action="read" data-reminder-id="${esc(x.key)}">標記已讀</button>`}<button data-reminder-action="snooze" data-reminder-id="${esc(x.key)}">稍後提醒（1 天）</button><button data-reminder-action="done" data-reminder-id="${esc(x.key)}">已處理</button></div>
  </article>`).join('');
  return `<div class="page-intro"><div><p class="eyebrow">REMINDER CENTER</p><h2 class="page-heading">提醒中心</h2><p class="mut">集中查看待辦、行程、重要日期、文件到期及每日習慣。</p></div></div>
    <section class="reminder-summary"><div><strong>${all.length}</strong><small>待處理提醒</small></div><div><strong>${summary.unread}</strong><small>未讀</small></div><div><strong>${summary.overdue}</strong><small>已逾期</small></div></section>
    <div class="reminder-toolbar"><div class="manage-tabs"><button class="${reminderFilter==='active'?'selected':''}" data-reminder-filter="active">全部提醒</button><button class="${reminderFilter==='unread'?'selected':''}" data-reminder-filter="unread">未讀 ${summary.unread}</button></div><button class="reminder-mark-all" data-reminder-mark-all>全部標記已讀</button></div>
    <div class="reminder-list">${rows || '<div class="global-search-empty"><span>✓</span><strong>目前沒有待處理提醒</strong><small>有新行程、到期事項或待打卡習慣時會在這裡顯示。</small></div>'}</div>
    <p class="health-footnote">提醒狀態會保存在本機加密資料中。稍後提醒會延後一天；「已處理」只關閉這次提醒，不會刪除原始資料。</p>`;
}
function updateReminderState(key, patch) {
  db.reminderStates ||= {};
  db.reminderStates[key] = { ...(db.reminderStates[key] || {}), ...patch };
  save();
}
function reminderOpen(kind,id) {
  if (kind==='task') { tab='plan'; planSection='tasks'; render(); edit('tasks',id); }
  else if (kind==='event') { tab='plan'; planSection='calendar'; render(); edit('events',id); }
  else if (kind==='date') { tab='plan'; planSection='life'; render(); edit('dates',id); }
  else if (kind==='document') { tab='vault'; render(); documentDialog(id); }
  else if (kind==='habit') { tab='plan'; planSection='life'; render(); edit('habits',id); }
}

const VIEWS = {
  plan() {
    const sections = [['calendar','行事曆'],['tasks','待辦'],['lists','清單'],['life','生活']];
    return `<div class="page-intro"><div><p class="eyebrow">PLAN & ROUTINE</p><h2 class="page-heading">安排與日常</h2><p class="mut">集中管理行程、待辦、清單與生活習慣。</p></div></div><div class="plan-switcher" role="tablist">${sections.map(([key,label])=>`<button role="tab" aria-selected="${planSection===key}" class="${planSection===key?'selected':''}" data-plan-section="${key}">${label}</button>`).join('')}</div><div class="plan-content">${VIEWS[planSection]()}</div>`;
  },
  calendar() { return calendarView(); },
  health() { return healthView(); },
  vault() { return documentsView(); },
  today() {
    const tasks = activeRecords('tasks').filter(t => !t.done && (!t.due || diffDays(t.due) <= 0)).sort(byDue);
    const near = activeRecords('dates').filter(isNear).sort((a, b) => nextDate(a).localeCompare(nextDate(b)));
    const hasData = LISTS.some(k => (db[k] || []).length);
    const stale = hasData && (!db.lastBackup || diffDays(db.lastBackup) <= -7);
    const widgets = {
      backup: stale ? `<div class="card"><div class="body warn" data-go="more">${db.lastBackup ? '超過 7 天未備份' : '尚未備份過資料'}，點這裡匯出</div></div>` : '',
      capture: capture(1),
      todayOverview: (() => {
        const todayEvents = activeRecords('events').filter(e => eventOccursOn(e, today())).length;
        const dueTasks = activeRecords('tasks').filter(t => !t.done && (!t.due || diffDays(t.due) <= 0)).length;
        const expiringDocs = documentAlerts().filter(d => diffDays(d.expiryDate) <= 30).length;
        return `<section class="dashboard-overview"><div class="dashboard-overview-head"><div><p class="eyebrow">YOUR DAY</p><h2>今日概覽</h2></div><span>${new Date().toLocaleDateString('zh-TW',{month:'numeric',day:'numeric',weekday:'short'})}</span></div><div class="dashboard-overview-grid"><button data-go="calendar"><small>今日行程</small><strong>${todayEvents}</strong><span>項安排</span></button><button data-go="tasks"><small>待辦事項</small><strong>${dueTasks}</strong><span>項待處理</span></button><button data-go="vault"><small>文件提醒</small><strong>${expiringDocs}</strong><span>30 天內到期</span></button></div></section>`;
      })(),
      tasks: section('今天要做', tasks.map(taskCard).join(''), '沒有到期事項'),
      events: section('今日行程', activeRecords('events').filter(e => eventOccursOn(e, today())).sort((a,b) => (a.startTime || '99:99').localeCompare(b.startTime || '99:99')).map(e => calendarEntryCard({kind:'event', id:e.id, title:e.title, time:e.startTime || '', category:e.category, repeat:e.repeat})).join(''), '沒有安排行程'),
      habits: section('習慣打卡', activeRecords('habits').map(habitCard).join(''), '到「生活」頁新增習慣'),
      dates: section('快到的日期', near.map(dateCard).join(''), '沒有'),
      healthSummary: (() => { const s=healthSummaryData(); return section('健康摘要',
        `<div class="health-mini-grid"><div><small>最近體重</small><strong>${s.latestWeight?`${s.latestWeight.weight} kg`:'—'}</strong></div><div><small>本週運動</small><strong>${s.workoutMinutes} 分鐘</strong></div><div><small>今日飲水</small><strong>${s.water.toLocaleString()} ml</strong></div></div><button class="text-button" data-go="health">查看健康紀錄 →</button>`, '尚無健康資料'); })(),
      documentAlerts: (() => { const a=documentAlerts(); return section('文件到期提醒', a.slice(0,4).map(d=>`<button class="doc-alert-row" data-doc-edit="${esc(d.id)}"><strong>${esc(d.name)}</strong><small>${diffDays(d.expiryDate)<0?'已過期':diffDays(d.expiryDate)===0?'今天到期':`${diffDays(d.expiryDate)} 天後到期`}</small></button>`).join('') + `<button class="text-button" data-go="vault">開啟文件保險庫 →</button>`, '沒有即將到期的文件'); })(),
      upcomingEvents: (() => {
        const rows = [];
        for (let i=0;i<7;i++) {
          const d = new Date(); d.setDate(d.getDate()+i); const day=iso(d);
          const items = activeRecords('events').filter(e=>eventOccursOn(e,day)).sort((a,b)=>(a.startTime||'99:99').localeCompare(b.startTime||'99:99'));
          items.forEach(e=>rows.push(`<div class="upcoming-event"><small>${i===0?'今天':i===1?'明天':d.toLocaleDateString('zh-TW',{month:'numeric',day:'numeric',weekday:'short'})}</small>${calendarEntryCard({kind:'event',id:e.id,title:e.title,time:e.startTime||'',category:e.category,repeat:e.repeat})}</div>`));
        }
        return section('未來 7 天行程', rows.join(''), '未來 7 天沒有行程');
      })(),
      recentNotes: (() => {
        const items=activeRecords('notes').slice().sort((a,b)=>(b.created||0)-(a.created||0)).slice(0,3);
        return section('最近筆記', items.map(n=>`<article class="recent-note"><div class="body" data-edit="notes" data-id="${esc(n.id)}">${esc(n.text).slice(0,150).replace(/\n/g,'<br>')}</div><small class="mut">${when(n.created)}</small></article>`).join('') + `<button class="text-button" data-go="notes">查看全部筆記 →</button>`, '尚無筆記');
      })(),
      financeOverview: (() => {
        const month = today().slice(0,7);
        const rows = activeRecords('financeTransactions').filter(x=>String(x.date||'').slice(0,7)===month);
        const income = rows.filter(x=>x.type==='income').reduce((n,x)=>n+(Number(x.amountCents)||0),0);
        const expense = rows.filter(x=>x.type==='expense').reduce((n,x)=>n+(Number(x.amountCents)||0),0);
        const categories = {};
        rows.filter(x=>x.type==='expense').forEach(x=>categories[x.category]=(categories[x.category]||0)+(Number(x.amountCents)||0));
        const top = Object.entries(categories).sort((a,b)=>b[1]-a[1]).slice(0,3);
        const max = top.length ? top[0][1] : 1;
        const bars = top.map(([name,total])=>{const level=Math.max(10,Math.ceil(total/max*10)*10);return `<div class=\"dashboard-finance-category\"><div><span>${esc(name)}</span><strong>${financeMoney(total)}</strong></div><i><b class=\"bar-${level}\"></b></i></div>`;}).join('');
        return `<section class=\"dashboard-finance card-block\"><div class=\"dashboard-section-head\"><div><p class=\"eyebrow\">PERSONAL FINANCE</p><h2>本月財務</h2></div><button class=\"text-button\" data-go=\"finance\">查看記賬 →</button></div><div class=\"dashboard-finance-totals\"><div><small>收入</small><strong class=\"income\">${financeMoney(income)}</strong></div><div><small>支出</small><strong class=\"expense\">${financeMoney(expense)}</strong></div><div><small>結餘</small><strong class=\"${income-expense<0?'expense':'income'}\">${income-expense<0?'− ':''}${financeMoney(income-expense)}</strong></div></div>${bars?`<div class=\"dashboard-finance-categories\"><small>主要支出分類</small>${bars}</div>`:'<p class=\"mut dashboard-empty-hint\">本月尚無支出紀錄。</p>'}</section>`;
      })(),
      weekAtGlance: (() => {
        const days = Array.from({length:7},(_,i)=>{const d=new Date();d.setHours(12,0,0,0);d.setDate(d.getDate()+i);const key=iso(d);return {key,label:i===0?'今':i===1?'明':d.toLocaleDateString('zh-TW',{weekday:'short'}),count:activeRecords('events').filter(e=>eventOccursOn(e,key)).length};});
        const max = Math.max(1,...days.map(d=>d.count));
        return `<section class=\"dashboard-week card-block\"><div class=\"dashboard-section-head\"><div><p class=\"eyebrow\">NEXT 7 DAYS</p><h2>未來一週</h2></div><button class=\"text-button\" data-go=\"calendar\">開啟行事曆 →</button></div><div class=\"dashboard-week-bars\">${days.map(d=>{const level=d.count?Math.max(10,Math.ceil(d.count/max*10)*10):0;return `<button data-go=\"calendar\" aria-label=\"${d.key}，${d.count} 項行程\"><span class=\"week-bar-track\"><i class=\"bar-height-${level}\"></i></span><strong>${d.count||'·'}</strong><small>${d.label}</small></button>`;}).join('')}</div></section>`;
      })()
    };
    const order = Array.isArray(db.dashboard) ? db.dashboard : EMPTY().dashboard;
    const sizes = db.dashboardSizes || {};
    return `<div class="dashboard-tools"><button data-act="dashboardSettings">自訂首頁與排列</button><button data-act="quickCapture">＋ 快速記錄</button></div>` +
      order.filter(k => widgets[k] !== undefined).map(k => `<div class="dashboard-widget size-${sizes[k] === 'compact' ? 'compact' : 'standard'}" data-widget="${k}">${widgets[k]}</div>`).join('');
  },
  tasks() {
    const open = activeRecords('tasks').filter(t => !t.done).sort(byDue);
    const done = activeRecords('tasks').filter(t => t.done);
    return section('未完成', open.map(taskCard).join(''), '按右下角 ＋ 新增')
      + (done.length ? section('已完成', done.map(taskCard).join('')) : '');
  },
  lists() {
    return activeRecords('lists').map(listCard).join('') || '<p class="empty">按右下角 ＋ 建立第一個清單</p>';
  },
  life() {
    const dates = [...activeRecords('dates')].sort((a, b) => nextDate(a).localeCompare(nextDate(b)));
    return `<section class="life-hub"><div class="section-heading"><div><p class="eyebrow">PERSONAL LIFE</p><h2>生活管理</h2><p class="mut">個人財務、健康與重要文件，集中在這裡。</p></div></div><div class="life-shortcuts">
      <button class="life-shortcut" data-go="finance"><span class="shortcut-symbol finance-symbol">$</span><span><strong>簡易記賬</strong><small>收入、支出與每月結餘</small></span><b>›</b></button>
      <button class="life-shortcut" data-go="health"><span class="shortcut-symbol health-symbol">＋</span><span><strong>健康紀錄</strong><small>體重、運動、睡眠與飲水</small></span><b>›</b></button>
      <button class="life-shortcut" data-go="vault"><span class="shortcut-symbol vault-symbol">▤</span><span><strong>文件保險庫</strong><small>重要文件、附件及到期提醒</small></span><b>›</b></button>
      </div></section>`
      + section('重要日期', dates.map(dateCard).join(''), '生日、路稅、保險到期都可以記在這裡', 'dates')
      + section('習慣打卡', activeRecords('habits').map(habitCard).join(''), '例如運動、閱讀', 'habits');
  },
  notes() {
    return capture() + `<input id="search" type="search" placeholder="搜尋筆記" aria-label="搜尋筆記" value="${esc(query)}"><div id="notes">${noteList()}</div>`;
  },
  search() { return globalSearchView(); },
  reminders() { return reminderCenterView(); },
  manage() { return manageDataView(); },
  finance() { return financeView(); },
  more() {
    return `<div class="page-intro tools-intro"><div><p class="eyebrow">WORKSPACE SETTINGS</p><h2 class="page-heading">管理與設定</h2><p class="mut">集中管理資料、安全及備份。</p></div></div>
      <section class="admin-section"><div class="admin-section-title"><span class="admin-section-icon">◷</span><div><strong>提醒中心</strong><small>查看待辦、行程、文件到期及習慣提醒</small></div></div><button class="admin-link" data-go="reminders"><span>開啟提醒中心</span><b>›</b></button></section>
      <section class="admin-section"><div class="admin-section-title"><span class="admin-section-icon">⌕</span><div><strong>全域搜尋</strong><small>搜尋所有模組的使用中資料</small></div></div><button class="admin-link" data-go="search"><span>開啟全域搜尋</span><b>›</b></button></section>
      <section class="admin-section"><div class="admin-section-title"><span class="admin-section-icon">⌕</span><div><strong>資料管理</strong><small>搜尋、封存及還原工作臺資料</small></div></div><button class="admin-link" data-go="manage"><span>開啟資料管理</span><b>›</b></button></section>
      <section class="admin-section"><div class="admin-section-title"><span class="admin-section-icon">◇</span><div><strong>安全與備份</strong><small>保護及保存你的個人資料</small></div></div>
        <div class="admin-row"><div><strong>Owner PIN</strong><small>管理 6 位數快速解鎖 PIN</small></div><button class="subtle-btn" data-act="changePin">管理 <b>›</b></button></div>
        <div class="admin-row"><div><strong>加密備份</strong><small>匯出或還原工作臺資料</small></div><div class="inline-actions"><button class="subtle-btn" data-act="backup">匯出</button><button class="subtle-btn" data-act="restore">匯入</button></div></div>
        <div class="admin-row backup-status"><div><strong>自動加密備份</strong><small>保留最近 14 份本機快照</small></div><span class="status-dot">已啟用</span></div>
        <div id="auto-backups"><p class="mut">載入中…</p></div>
      </section>`;
  }
};


async function refreshBackupList() {
  const host = $('#auto-backups');
  if (!host) return;
  try {
    const backups = (await idbAll('backups')).sort((a,b)=>b.id-a.id);
    host.innerHTML = backups.length ? backups.map((b,i)=>`<div class="backup-row"><div><strong>${esc(new Date(b.createdAt).toLocaleString())}</strong><small>加密快照 ${i+1}</small></div><button type="button" data-snapshot="${b.id}">還原</button></div>`).join('') : '<p class="mut">目前尚未建立自動快照。首次資料變更後會開始建立。</p>';
    host.querySelectorAll('[data-snapshot]').forEach(button => button.onclick = async () => {
      const id = Number(button.dataset.snapshot);
      if (!confirm('還原會取代目前所有資料。建議先匯出目前資料，確定還原？')) return;
      try {
        const snapshot = backups.find(x => x.id === id);
        db = { ...EMPTY(), ...(await decryptPayload(snapshot.payload, dataKey)) };
        await save(); render(); toast('已還原加密快照');
      } catch { alert('快照無法解密，資料沒有變更。'); }
    });
  } catch { host.innerHTML = '<p class="bad">無法讀取自動備份。</p>'; }
}

function quickCaptureDialog() {
  $('#form').innerHTML = `<h2>快速記錄</h2>
    <p class="mut">直接輸入內容，選擇類型後即可儲存；也可以使用下方專用紀錄入口。</p>
    <label>紀錄類型<select name="captureType" id="capture-type"><option value="notes">筆記</option><option value="tasks">待辦事項</option><option value="events">行程</option></select></label>
    <label>內容<textarea name="captureText" id="capture-text" rows="3" placeholder="輸入想記下來的內容…" required></textarea></label>
    <label id="capture-date-wrap">日期<input type="date" name="captureDate" value="${today()}"></label>
    <label id="capture-time-wrap" hidden>開始時間（選填）<input type="time" name="captureTime"></label>
    <div class="actions"><button type="button" class="cancel">取消</button><button class="primary">儲存記錄</button></div>
    <h3 class="quick-subtitle">其他快速紀錄</h3>
    <div class="quick-capture-options compact-options">
      <button type="button" data-qcap="health"><strong>健康紀錄</strong><span>體重、運動、睡眠、飲水</span></button>
      <button type="button" data-qcap="documents"><strong>文件</strong><span>新增文件及附件</span></button>
    </div>`;
  $('#form').onsubmit = e => {
    e.preventDefault();
    const f = new FormData($('#form'));
    const type=f.get('captureType'), text=String(f.get('captureText')||'').trim();
    const date=String(f.get('captureDate')||today()), time=String(f.get('captureTime')||'');
    if (!text) return;
    if (type==='notes') db.notes.push({id:uid(),text,created:Date.now()});
    else if (type==='tasks') db.tasks.push({id:uid(),done:false,title:text,due:date,repeat:''});
    else db.events.push({id:uid(),title:text,startDate:date,endDate:date,startTime:time,endTime:'',category:'personal',repeat:'',repeatUntil:'',notes:''});
    save(); $('#dlg').close(); tab=type==='notes'?'notes':type==='events'?'calendar':'today'; render();
    toast(type==='notes'?'已快速儲存筆記':type==='tasks'?'已新增待辦':'已新增行程');
  };
  const typeEl=$('#capture-type'), dateWrap=$('#capture-date-wrap'), timeWrap=$('#capture-time-wrap');
  const sync=()=>{ dateWrap.hidden=typeEl.value==='notes'; timeWrap.hidden=typeEl.value!=='events'; };
  typeEl.onchange=sync; sync();
  $('#form .cancel').onclick = () => $('#dlg').close();
  $('#dlg').showModal();
}

function healthQuickDialog() {
  $('#form').innerHTML = `<h2>新增健康紀錄</h2><p class="mut">選擇要記錄的項目。</p>
    <div class="quick-capture-options">
      <button type="button" data-health-q="weight"><strong>體重／身體數據</strong><span>體重、腰圍、體脂</span></button>
      <button type="button" data-health-q="workout"><strong>運動</strong><span>活動類型、時間及距離</span></button>
      <button type="button" data-health-q="sleep"><strong>睡眠</strong><span>睡眠時數及品質</span></button>
      <button type="button" data-health-q="water"><strong>飲水</strong><span>記錄飲水量</span></button>
    </div><div class="actions"><button type="button" class="cancel">取消</button></div>`;
  $('#form').onsubmit = null;
  $('#form .cancel').onclick = () => $('#dlg').close();
  $('#dlg').showModal();
}

function dashboardSettingsDialog() {
  const choices = [['backup','備份提醒'],['capture','快速筆記'],['todayOverview','今日概覽'],['tasks','今日待辦'],['events','今日行程'],['upcomingEvents','未來 7 天行程清單'],['weekAtGlance','未來一週圖表'],['financeOverview','本月財務'],['habits','習慣打卡'],['dates','重要日期'],['healthSummary','健康摘要'],['documentAlerts','文件到期提醒'],['recentNotes','最近筆記']];
  const existing = Array.isArray(db.dashboard) ? db.dashboard : EMPTY().dashboard;
  const order = [...existing.filter(k=>choices.some(c=>c[0]===k)), ...choices.map(c=>c[0]).filter(k=>!existing.includes(k))];
  const active = new Set(existing);
  const sizeValues = { ...(db.dashboardSizes || {}) };
  const renderRows = () => order.map((id,i)=>{
    const label=choices.find(c=>c[0]===id)[1];
    return `<div class="widget-setting-row" data-widget-row="${id}">
      <label class="widget-choice"><input type="checkbox" name="widget" value="${id}" ${active.has(id)?'checked':''}><span>${label}</span></label>
      <div class="widget-row-tools">
        <select aria-label="${label}顯示大小" data-widget-size="${id}"><option value="standard" ${sizeValues[id]!=='compact'?'selected':''}>標準</option><option value="compact" ${sizeValues[id]==='compact'?'selected':''}>緊湊</option></select>
        <button type="button" data-widget-up="${id}" aria-label="上移" ${i===0?'disabled':''}>↑</button>
        <button type="button" data-widget-down="${id}" aria-label="下移" ${i===order.length-1?'disabled':''}>↓</button>
      </div>
    </div>`;
  }).join('');
  const paint=()=>{ $('#widget-settings-list').innerHTML=renderRows(); };
  $('#form').innerHTML = `<h2>自訂首頁</h2><p class="mut">選擇要顯示的 Widget，使用上下箭頭調整順序，也可設定顯示密度。取消勾選不會刪除資料。</p><div id="widget-settings-list">${renderRows()}</div>
    <div class="actions"><button type="button" class="cancel">取消</button><button class="primary">儲存設定</button></div>`;
  $('#form').onsubmit = e => {
    e.preventDefault();
    const rows=[...$('#widget-settings-list').querySelectorAll('[data-widget-row]')];
    db.dashboard=rows.filter(r=>r.querySelector('input[name="widget"]').checked).map(r=>r.dataset.widgetRow);
    db.dashboardSizes={...sizeValues,...Object.fromEntries(rows.map(r=>[r.dataset.widgetRow,r.querySelector('[data-widget-size]').value]))};
    save(); $('#dlg').close(); render();
  };
  $('#widget-settings-list').onclick = e => {
    const up=e.target.closest('[data-widget-up]'), down=e.target.closest('[data-widget-down]');
    if (!up && !down) return;
    const id=(up||down).dataset.widgetUp || (up||down).dataset.widgetDown;
    const index=order.indexOf(id), next=index+(up?-1:1);
    if(next<0||next>=order.length) return;
    [order[index],order[next]]=[order[next],order[index]];
    paint();
  };
  $('#widget-settings-list').onchange = e => {
    const checkbox=e.target.closest('input[name="widget"]');
    const size=e.target.closest('[data-widget-size]');
    if(checkbox) { if(checkbox.checked) active.add(checkbox.value); else active.delete(checkbox.value); }
    if(size) sizeValues[size.dataset.widgetSize]=size.value;
  };
  $('#form .cancel').onclick = () => $('#dlg').close();
  $('#dlg').showModal();
}

const TITLES = { today: '今日', plan: '安排', calendar: '行事曆', tasks: '待辦', notes: '筆記', lists: '清單', life: '生活', health: '健康紀錄', vault: '文件保險庫', more: '工具與設定', manage: '資料管理', finance: '簡易記賬', search: '全域搜尋', reminders: '提醒中心' };
const ADD = { today: 'tasks', calendar: 'events', tasks: 'tasks', notes: 'notes', lists: 'lists' };
function render() {
  if (tab === 'today' && Array.isArray(db.dashboard) && db.dashboardV2Migrated !== true) {
    for (const id of ['todayOverview','financeOverview']) if (!db.dashboard.includes(id)) db.dashboard.push(id);
    db.dashboardV2Migrated = true;
    save();
  }
  $('#title').textContent = TITLES[tab];
  $('#date').textContent = new Date().toLocaleDateString('zh-TW', { month: 'long', day: 'numeric', weekday: 'short' });
  $('#main').innerHTML = VIEWS[tab]();
  $('#fab').hidden = tab === 'search' || tab === 'manage' || tab === 'reminders';
  const badge = $('#reminder-badge'); if (badge) { const count = reminderItems().length; badge.textContent = count > 99 ? '99+' : String(count); badge.hidden = count === 0; }
  const activeTab = tab === 'search' || tab === 'manage' || tab === 'reminders' ? '' : (['plan','calendar','tasks','lists','life','finance','health','vault'].includes(tab) ? 'plan' : (['today','notes','more'].includes(tab) ? tab : 'more'));
  document.querySelectorAll('#nav [data-tab]').forEach(b => b.classList.toggle('on', b.dataset.tab === activeTab));
  if (tab === 'more' && dataKey) refreshBackupList();
}

document.querySelector('[data-open-reminders]')?.addEventListener('click',()=>{tab='reminders';reminderFilter='active';render();scrollTo(0,0);});

/* ---------- 匯出匯入 ---------- */
const DASHBOARD_WIDGET_IDS = new Set(['backup','capture','todayOverview','tasks','events','upcomingEvents','weekAtGlance','financeOverview','habits','dates','healthSummary','documentAlerts','recentNotes']);
function validateRestoredData(restored) {
  const okList = a => Array.isArray(a) && a.every(x => x && typeof x.id === 'string');
  if (!restored || typeof restored !== 'object' || Array.isArray(restored)) return false;
  if (!okList(restored.tasks) || !okList(restored.notes) || !LISTS.every(k => restored[k] === undefined || okList(restored[k]))) return false;
  if (!LISTS.every(k => (restored[k]||[]).every(x => (!x.archivedAt || typeof x.archivedAt==='string') && (!x.deletedAt || typeof x.deletedAt==='string')))) return false;
  if (!(restored.events || []).every(e => typeof e.startDate === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(e.startDate))) return false;
  if (!(restored.documents || []).every(d => typeof d.name==='string' && d.name.length<=100 && (!d.expiryDate || /^\d{4}-\d{2}-\d{2}$/.test(d.expiryDate)) && (!d.attachmentData || typeof d.attachmentData==='string') && (!d.versions || Array.isArray(d.versions)))) return false;
  if (!(restored.healthRecords || []).every(r => ['weight','workout','sleep','water'].includes(r.type) && /^\d{4}-\d{2}-\d{2}$/.test(r.date)
    && (r.type !== 'weight' || Number.isFinite(Number(r.weight)))
    && (r.type !== 'workout' || Number.isFinite(Number(r.duration)))
    && (r.type !== 'sleep' || Number.isFinite(Number(r.hours)))
    && (r.type !== 'water' || Number.isFinite(Number(r.amount))))) return false;
  if (!(restored.financeTransactions || []).every(r => ['income','expense'].includes(r.type) && /^\d{4}-\d{2}-\d{2}$/.test(r.date) && typeof r.category==='string' && r.category.length>0 && Number.isSafeInteger(r.amountCents) && r.amountCents>0 && (r.note===undefined || typeof r.note==='string'))) return false;
  if (restored.reminderStates !== undefined && (!restored.reminderStates || typeof restored.reminderStates !== 'object' || Array.isArray(restored.reminderStates) || Object.values(restored.reminderStates).some(v=>!v || typeof v!=='object' || Array.isArray(v)))) return false;
  if (restored.dashboard !== undefined && (!Array.isArray(restored.dashboard) || !restored.dashboard.every(x => DASHBOARD_WIDGET_IDS.has(x)))) return false;
  if (restored.dashboardSizes !== undefined && (!restored.dashboardSizes || typeof restored.dashboardSizes !== 'object' || Array.isArray(restored.dashboardSizes)
    || Object.entries(restored.dashboardSizes).some(([k,v]) => !DASHBOARD_WIDGET_IDS.has(k) || !['standard','compact'].includes(v)))) return false;
  if (!(restored.lists || []).every(l => okList(l.items)) || !(restored.habits || []).every(h => Array.isArray(h.log))
    || !(restored.dates || []).every(d => /^\d{4}-\d{2}-\d{2}$/.test(d.date))) return false;
  if (restored.recurringFinanceRules !== undefined && !Array.isArray(restored.recurringFinanceRules)) return false;
  if (!(restored.recurringFinanceRules || []).every(r => r && typeof r.id==='string' && ['income','expense'].includes(r.type) && Number.isSafeInteger(r.amountCents) && r.amountCents>0 && typeof r.category==='string' && /^\d{4}-\d{2}-\d{2}$/.test(r.nextDate) && ['weekly','monthly'].includes(r.frequency) && typeof r.paused==='boolean' && (r.endDate===undefined || r.endDate==='' || /^\d{4}-\d{2}-\d{2}$/.test(r.endDate)))) return false;
  return true;
}
function download(name, text, type) {
  const a = document.createElement('a');
  a.href = URL.createObjectURL(new Blob([text], { type }));
  a.download = name; a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 1000);
}
const ACTIONS = {
  dashboardSettings() { dashboardSettingsDialog(); },
  quickCapture() { quickCaptureDialog(); },
  financeAdd() { financeDialog(); },
  financeRuleAdd() { recurringFinanceDialog(); },
  changePin() {
    $('#form').innerHTML = `<h2>設定／更改 PIN</h2>
      <p class="mut">請先驗證 Owner Master Password，再設定新的 6 位數 PIN。PIN 僅作為本機快速解鎖憑證。</p>
      <label>Owner Master Password<input name="masterPassword" type="password" autocomplete="current-password" minlength="12" required></label>
      <label>新的 6 位數 PIN<input name="newPin" type="password" inputmode="numeric" pattern="[0-9]{6}" maxlength="6" minlength="6" autocomplete="new-password" required></label>
      <label>確認 PIN<input name="confirmPin" type="password" inputmode="numeric" pattern="[0-9]{6}" maxlength="6" minlength="6" autocomplete="new-password" required></label>
      <div class="actions"><button type="button" class="cancel">取消</button><button class="primary">儲存 PIN</button></div>`;
    $('#form').onsubmit = async e => {
      e.preventDefault(); const f=new FormData(e.currentTarget);
      const master=String(f.get('masterPassword')||''), pin=String(f.get('newPin')||''), confirmPin=String(f.get('confirmPin')||'');
      try {
        await unwrapDataKey(vaultMeta.passwordWrap, master);
        if(!/^\d{6}$/.test(pin)) throw new Error('PIN 必須是 6 位數字。');
        if(pin!==confirmPin) throw new Error('兩次輸入的 PIN 不一致。');
        await createPinWrap(pin); $('#dlg').close(); toast('PIN 已更新');
      } catch(err) { alert(err instanceof DOMException ? 'Owner Master Password 不正確。' : err.message); }
    };
    $('#form .cancel').onclick=()=>$('#dlg').close(); $('#dlg').showModal();
  },
  addNote() {
    const text = $('#draft').value.trim();
    if (!text) return $('#draft').focus();
    db.notes.push({ id: uid(), done: false, text, created: Date.now() });
    db.draft = ''; save(); render(); toast('已儲存到筆記');
  },
  async backup() {
    db.lastBackup = today();
    await save();
    const payload = await encryptPayload(db);
    const backupMeta = { version:vaultMeta.version, kdf:vaultMeta.kdf, iterations:vaultMeta.iterations, cipher:vaultMeta.cipher, passwordWrap:vaultMeta.passwordWrap, recoveryWrap:vaultMeta.recoveryWrap, createdAt:vaultMeta.createdAt };
    const envelope = { format:'personal-workspace-encrypted-backup', version:1, meta:backupMeta, payload, exportedAt:new Date().toISOString() };
    download(`personal-workspace-encrypted-${today()}.json`, JSON.stringify(envelope, null, 2), 'application/json');
    render();
  },
  restore() {
    const input = document.createElement('input');
    input.type = 'file'; input.accept = '.json,application/json';
    input.onchange = async () => {
      try {
        const data = JSON.parse(await input.files[0].text());
        let restored;
        if (data.format === 'personal-workspace-encrypted-backup' && data.version === 1 && data.meta && data.payload) {
          const secret = prompt('請輸入建立這份備份時使用的 Owner Master Password 或 Recovery Key：');
          if (!secret) return;
          let backupKey;
          try { backupKey = await unwrapDataKey(data.meta.passwordWrap, secret); }
          catch { backupKey = await unwrapDataKey(data.meta.recoveryWrap, secret.trim()); }
          restored = await decryptPayload(data.payload, backupKey);
        } else {
          // 舊版明文 JSON 僅作遷移用途；匯入後會立即重新加密儲存。
          restored = data;
        }
        if (!validateRestoredData(restored)) throw 0;
        if (!confirm('匯入會取代目前手機上的全部資料，確定？')) return;
        db = { ...EMPTY(), ...restored }; await save(); render();
      } catch { alert('備份無法解密或格式無效，資料沒有變更。'); }
    };
    input.click();
  },

};

/* ---------- 事件 ---------- */
const go = e => {
  if (e.target.closest('[data-open-search]')) { tab = 'search'; render(); $('#global-search-input')?.focus(); scrollTo(0,0); return; }
  if (e.target.closest('[data-lock-now]')) { lockVault('你已手動鎖定個人工作臺。'); return; }
  const b = e.target.closest('[data-tab]');
  if (b) { tab = b.dataset.tab; if (tab === 'plan' && !['calendar','tasks','lists','life'].includes(planSection)) planSection='calendar'; render(); scrollTo(0, 0); }
};
$('#nav').onclick = go;
$('header').onclick = go;
$('#form').onclick = e => {
  const b = e.target.closest('[data-qcap],[data-health-q],[data-doc-download],[data-doc-version]');
  if (b?.dataset.docDownload) documentDownload(b.dataset.docDownload);
  else if (b?.dataset.docVersion) documentDownload(b.dataset.docVersion, Number(b.dataset.versionIndex));
  else if (b?.dataset.qcap) { const type = b.dataset.qcap; $('#dlg').close(); if (type === 'health') healthQuickDialog(); else if (type === 'documents') documentDialog(); else edit(type); }
  else if (b?.dataset.healthQ) { const type=b.dataset.healthQ; $('#dlg').close(); healthAddDialog(type); }
};
$('#fab').onclick = () => { if(tab==='finance') financeDialog(); else if(tab==='health') healthQuickDialog(); else if(tab==='vault') documentDialog(); else if(['calendar','tasks','lists','life'].includes(tab)) edit(({calendar:'events',tasks:'tasks',lists:'lists',life:'dates'})[tab]); else quickCaptureDialog(); };
function openGlobalSearchResult(key, id, listId = '') {
  const item = key === 'listItems' ? (db.lists || []).find(x => x.id === listId)?.items?.find(x => x.id === id) : (db[key] || []).find(x => x.id === id);
  if (!item) { toast('這筆資料已不存在或已移至封存／回收桶'); return; }
  if (key === 'events') { tab='plan'; planSection='calendar'; render(); edit('events',id); }
  else if (key === 'tasks') { tab='plan'; planSection='tasks'; render(); edit('tasks',id); }
  else if (key === 'notes') { tab='notes'; render(); edit('notes',id); }
  else if (key === 'lists') { tab='plan'; planSection='lists'; render(); edit('lists',id); }
  else if (key === 'listItems') { tab='plan'; planSection='lists'; render(); const card=document.querySelector(`[data-list-card="${CSS.escape(listId)}"]`); card?.scrollIntoView({behavior:'smooth',block:'center'}); if(card){card.classList.add('search-target-pulse');setTimeout(()=>card.classList.remove('search-target-pulse'),1500);} }
  else if (key === 'dates' || key === 'habits') { tab='plan'; planSection='life'; render(); edit(key,id); }
  else if (key === 'healthRecords') { tab='health'; render(); healthAddDialog(item.type,id); }
  else if (key === 'documents') { tab='vault'; render(); documentDialog(id); }
  else if (key === 'financeTransactions') { tab='finance'; render(); financeDialog(id); }
}

function itemAction(action, listId, id) {
  const l = db.lists.find(x => x.id === listId);
  const before = l.items.map(x => ({ ...x }));
  const undo = () => { l.items = before; };
  if (action === 'toggle') { const x = l.items.find(x => x.id === id); x.done = !x.done; }
  if (action === 'reset') { l.items.forEach(x => { x.done = false; }); toast('已全部取消打勾', undo); }
  if (action === 'remove') { const item=l.items.find(x=>x.id===id); if(item)item.deletedAt=new Date().toISOString(); toast('已移至回收桶'); }
  if (action === 'clear') { l.items.forEach(x=>{if(x.done)x.deletedAt=new Date().toISOString();}); toast('已將打勾項目移至回收桶'); }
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
  if (e.target.id === 'global-search-input') { globalSearchQuery=e.target.value; const clear=$('[data-search-clear]'); if(clear)clear.hidden=!globalSearchQuery; const host=$('#global-search-results'); if(host)host.innerHTML=globalSearchResults(); }
  if (e.target.id === 'manage-search') { manageQuery=e.target.value; $('#main').innerHTML=manageDataView(); $('#manage-search')?.focus(); $('#manage-search')?.setSelectionRange(manageQuery.length,manageQuery.length); }
  if (e.target.id === 'doc-search') { documentQuery = e.target.value; const y=$('#doc-category')?.value||documentCategory; $('#main').innerHTML=documentsView(); const c=$('#doc-category'); if(c)c.value=y; const q=$('#doc-search'); q?.focus(); q?.setSelectionRange(q.value.length,q.value.length); }
};
$('#main').onchange = e => { if (e.target.id === 'global-search-category') { globalSearchCategory=e.target.value; $('#global-search-results').innerHTML=globalSearchResults(); } if (e.target.id === 'global-search-from') { globalSearchFrom=e.target.value; $('#global-search-results').innerHTML=globalSearchResults(); } if (e.target.id === 'global-search-to') { globalSearchTo=e.target.value; $('#global-search-results').innerHTML=globalSearchResults(); } if (e.target.id === 'doc-category') { documentCategory=e.target.value; $('#main').innerHTML=documentsView(); } if (e.target.id === 'finance-month') { financeMonth=e.target.value||today().slice(0,7); $('#main').innerHTML=financeView(); } };
$('#main').onclick = e => {
  const reminderFilterBtn=e.target.closest('[data-reminder-filter]'); if(reminderFilterBtn){reminderFilter=reminderFilterBtn.dataset.reminderFilter;render();return;}
  const reminderAction=e.target.closest('[data-reminder-action]'); if(reminderAction){const key=reminderAction.dataset.reminderId;const action=reminderAction.dataset.reminderAction;updateReminderState(key,action==='read'?{readAt:new Date().toISOString()}:action==='snooze'?{snoozedUntil:addDays(today(),1),readAt:new Date().toISOString()}:{dismissedAt:new Date().toISOString(),readAt:new Date().toISOString()});render();return;}
  if(e.target.closest('[data-reminder-mark-all]')){db.reminderStates ||= {};for(const item of reminderItems())db.reminderStates[item.key]={...(db.reminderStates[item.key]||{}),readAt:new Date().toISOString()};save();render();return;}
  const reminderOpenBtn=e.target.closest('[data-reminder-open]');if(reminderOpenBtn){reminderOpen(reminderOpenBtn.dataset.reminderOpen,reminderOpenBtn.dataset.id);return;}
  if (e.target.closest('[data-search-clear]')) { globalSearchQuery=''; const input=$('#global-search-input'); if(input)input.value=''; const clear=$('[data-search-clear]'); if(clear)clear.hidden=true; $('#global-search-results').innerHTML=globalSearchResults(); input?.focus(); return; }
  const searchOpen=e.target.closest('[data-search-open]');
  if(searchOpen){ openGlobalSearchResult(searchOpen.dataset.searchOpen,searchOpen.dataset.id,searchOpen.dataset.listId||''); return; }
  const planBtn=e.target.closest('[data-plan-section]');
  if(planBtn){planSection=planBtn.dataset.planSection;tab='plan';render();return;}
  const manageBtn=e.target.closest('[data-manage-action],[data-manage-mode]');
  if(manageBtn){ const d=manageBtn.dataset; if(d.manageMode){manageMode=d.manageMode;render();} else if(d.manageAction==='archive')moveToArchive(d.type,d.id); else if(d.manageAction==='trash')moveToRecycle(d.type,d.id); else if(d.manageAction==='restore')restoreManaged(d.type,d.id); else if(d.manageAction==='purge')permanentDelete(d.type,d.id); return; }
  const financeRuleToggle=e.target.closest('[data-finance-rule-toggle]');
  if(financeRuleToggle){const r=(db.recurringFinanceRules||[]).find(x=>x.id===financeRuleToggle.dataset.financeRuleToggle);if(r){r.paused=!r.paused;save();render();toast(r.paused?'定期規則已暫停':'定期規則已啟用');}return;}
  const financeRuleDelete=e.target.closest('[data-finance-rule-delete]');
  if(financeRuleDelete){const r=(db.recurringFinanceRules||[]).find(x=>x.id===financeRuleDelete.dataset.financeRuleDelete);if(r&&confirm('刪除這項定期規則？已生成的交易不會被刪除。')){db.recurringFinanceRules=db.recurringFinanceRules.filter(x=>x.id!==r.id);save();render();toast('定期規則已刪除');}return;}
  const financeEdit=e.target.closest('[data-finance-edit]');
  if(financeEdit){financeDialog(financeEdit.dataset.financeEdit);return;}
  const financeDelete=e.target.closest('[data-finance-delete]');
  if(financeDelete){moveToRecycle('financeTransactions',financeDelete.dataset.financeDelete);return;}
  const el = e.target.closest('[data-check],[data-edit],[data-act],[data-go],[data-note],[data-add],[data-habit],[data-item],[data-cal],[data-cal-shift],[data-cal-mode],[data-cal-day],[data-open-entry],[data-health-add],[data-health-edit],[data-doc-edit],[data-doc-download],[data-doc-version]');
  if (!el) return;
  const d = el.dataset;
  if (d.docEdit) documentDialog(d.docEdit);
  else if (d.docDownload) documentDownload(d.docDownload);
  else if (d.docVersion) documentDownload(d.docVersion, Number(d.versionIndex));
  else if (d.calShift) shiftCalendar(Number(d.calShift));
  else if (d.calMode) { calendarMode = d.calMode; render(); }
  else if (d.calDay) { calendarSelected = d.calDay; calendarCursor = parse(d.calDay); render(); }
  else if (d.openEntry) { if (d.openEntry==='document') documentDialog(d.id); else edit(({task:'tasks',event:'events',date:'dates'})[d.openEntry], d.id); }
  else if (d.healthAdd) healthAddDialog(d.healthAdd);
  else if (d.healthEdit) { const record=db.healthRecords.find(x=>x.id===d.healthEdit); if(record) healthAddDialog(record.type,record.id); }
  else if (d.cal) calendarDialog(d.cal);
  else if (d.add) edit(d.add);
  else if (d.habit) { toggleDay(db.habits.find(h => h.id === d.habit), d.day); save(); render(); }
  else if (d.item) itemAction(d.item, d.list, d.id);
  else if (d.note) noteAction(d.note, d.id);
  else if (d.go) { tab = d.go; if(['calendar','tasks','lists','life'].includes(tab)) planSection=tab; render(); }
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
bootVault();
navigator.storage?.persist?.();
if ('serviceWorker' in navigator) navigator.serviceWorker.register('sw.js');
