/* ============================================================
   RIDE & LIFT LOG — Application Logic
   Firebase Auth + Firestore sync | localStorage fallback
   Ukrainian UI | No frameworks, pure JS
   ============================================================

   FIRESTORE SECURITY RULES (paste in Firebase Console → Firestore → Rules):
   ──────────────────────────────────────────────────────────────────────────
   rules_version = '2';
   service cloud.firestore {
     match /databases/{database}/documents {
       match /users/{userId}/{document=**} {
         allow read, write: if request.auth != null && request.auth.uid == userId;
       }
     }
   }
   ──────────────────────────────────────────────────────────────────────────
*/

'use strict';

// ══════════════════════════════════════════════════════════════
//  1. FIREBASE CONFIG
//     Replace placeholder values with your Firebase project config.
//     Leave as-is to run in offline/localStorage-only mode.
// ══════════════════════════════════════════════════════════════
const FIREBASE_CONFIG = {
  apiKey:            'YOUR_API_KEY',
  authDomain:        'YOUR_PROJECT.firebaseapp.com',
  projectId:         'YOUR_PROJECT_ID',
  storageBucket:     'YOUR_PROJECT.appspot.com',
  messagingSenderId: 'YOUR_SENDER_ID',
  appId:             'YOUR_APP_ID',
};

// Auto-detect: Firebase is active only when config is filled in AND SDK loaded
const FIREBASE_ENABLED =
  typeof firebase !== 'undefined' &&
  FIREBASE_CONFIG.apiKey !== 'YOUR_API_KEY';

// ══════════════════════════════════════════════════════════════
//  2. GLOBAL STATE
// ══════════════════════════════════════════════════════════════
let currentUser = null;    // Firebase User object (null = logged out)
let syncMode    = 'local'; // 'local' | 'firebase'

/** Main data store (matches Firestore collections under users/{uid}/) */
let db = {
  bike: [],           // { id, date, name, distance, duration, routeType, notes }
  moto: [],           // { id, date, name, distance, duration, notes }
  gym: {
    schedules: [],    // { id, name, exercises:[{id,name,targetSets,targetReps,targetWeight}] }
    workouts:  [],    // { id, date, scheduleId, scheduleName, name, entries:[{name,weight,sets,reps,tonnage}] }
  },
  nutrition: null,    // { gender,age,height,weight,activity,goal,bmr,tdee,target,protein,fat,carbs }
};

const LOCAL_KEY = 'rideAndLiftLogDB';
const DEMO_TAG  = '__demo__';

// ══════════════════════════════════════════════════════════════
//  3. LOCAL STORAGE
// ══════════════════════════════════════════════════════════════
function localSave() {
  try { localStorage.setItem(LOCAL_KEY, JSON.stringify(db)); }
  catch (e) { console.warn('localStorage write error:', e); }
}

function localLoad() {
  try {
    const raw = localStorage.getItem(LOCAL_KEY);
    if (!raw) return;
    const p = JSON.parse(raw);
    if (!p || typeof p !== 'object') return;
    if (Array.isArray(p.bike))                db.bike          = p.bike;
    if (Array.isArray(p.moto))                db.moto          = p.moto;
    if (Array.isArray(p.gym?.schedules))      db.gym.schedules = p.gym.schedules;
    if (Array.isArray(p.gym?.workouts))       db.gym.workouts  = p.gym.workouts;
    if (p.nutrition && typeof p.nutrition === 'object') db.nutrition = p.nutrition;
  } catch (e) { console.error('localStorage read error:', e); }
}

// ══════════════════════════════════════════════════════════════
//  4. FIREBASE INIT & AUTH
// ══════════════════════════════════════════════════════════════
let fbAuth, fbStore;

function initFirebase() {
  if (!FIREBASE_ENABLED) return;
  try {
    firebase.initializeApp(FIREBASE_CONFIG);
    fbAuth  = firebase.auth();
    fbStore = firebase.firestore();

    fbAuth.onAuthStateChanged(async user => {
      currentUser = user;
      if (user) {
        syncMode = 'firebase';
        updateAuthUI(user);
        try {
          await loadFromFirestore(user.uid);
          renderAll();
          toast(`Привіт, ${user.displayName || user.email}! Дані синхронізовано ✓`, 'success');
        } catch (err) {
          toast('Помилка завантаження з хмари: ' + err.message, 'error');
          renderAll();
        }
      } else {
        syncMode    = 'local';
        currentUser = null;
        db          = { bike: [], moto: [], gym: { schedules: [], workouts: [] }, nutrition: null };
        localLoad();
        updateAuthUI(null);
        renderAll();
      }
    });
  } catch (e) {
    console.error('Firebase init error:', e);
  }
}

/** Load all user data from Firestore into local db */
async function loadFromFirestore(uid) {
  const col = name => fbStore.collection(`users/${uid}/${name}`);

  const [bikeSnap, motoSnap, schSnap, wkSnap, nutSnap] = await Promise.all([
    col('bike').orderBy('date', 'desc').get(),
    col('moto').orderBy('date', 'desc').get(),
    col('gym_schedules').get(),
    col('gym_workouts').orderBy('date', 'desc').get(),
    fbStore.doc(`users/${uid}/settings/nutrition`).get(),
  ]);

  db.bike          = bikeSnap.docs.map(d => ({ id: d.id, ...d.data() }));
  db.moto          = motoSnap.docs.map(d => ({ id: d.id, ...d.data() }));
  db.gym.schedules = schSnap.docs.map(d => ({ id: d.id, ...d.data() }));
  db.gym.workouts  = wkSnap.docs.map(d => ({ id: d.id, ...d.data() }));
  db.nutrition     = nutSnap.exists ? nutSnap.data() : null;
}

/** Persist a document to Firestore OR localStorage */
async function persist(collection, id, data) {
  if (syncMode === 'firebase' && currentUser) {
    await fbStore.doc(`users/${currentUser.uid}/${collection}/${id}`).set(data);
  } else {
    localSave();
  }
}

/** Delete a document from Firestore OR update localStorage */
async function persistDel(collection, id) {
  if (syncMode === 'firebase' && currentUser) {
    await fbStore.doc(`users/${currentUser.uid}/${collection}/${id}`).delete();
  } else {
    localSave();
  }
}

/** Persist a single named document (e.g. nutrition profile) */
async function persistDoc(path, data) {
  if (syncMode === 'firebase' && currentUser) {
    await fbStore.doc(`users/${currentUser.uid}/${path}`).set(data);
  } else {
    localSave();
  }
}

// ── Auth actions ──────────────────────────────────────────────
async function signInWithGoogle() {
  if (!FIREBASE_ENABLED || !fbAuth) {
    toast('Firebase не налаштовано. Відредагуйте FIREBASE_CONFIG у app.js.', 'error');
    return;
  }
  try {
    await fbAuth.signInWithPopup(new firebase.auth.GoogleAuthProvider());
  } catch (e) {
    toast('Помилка входу: ' + e.message, 'error');
  }
}

async function signOut() {
  if (fbAuth) await fbAuth.signOut();
}

// ── Auth UI ───────────────────────────────────────────────────
function updateAuthUI(user) {
  const banner     = document.getElementById('auth-banner');
  const authBtn    = document.getElementById('btn-auth-toggle');
  const syncStatus = document.getElementById('sync-status');

  if (user) {
    banner?.classList.add('hidden');
    if (authBtn) {
      authBtn.textContent = `👤 ${user.displayName || user.email} · Вийти`;
      authBtn.classList.remove('hidden');
      authBtn.onclick = signOut;
    }
    if (syncStatus) syncStatus.innerHTML = `<span class="sync-badge sync-ok">☁️ Синхронізовано</span>`;
  } else {
    if (FIREBASE_ENABLED) banner?.classList.remove('hidden');
    if (authBtn) authBtn.classList.add('hidden');
    if (syncStatus) syncStatus.innerHTML = `<span class="sync-badge sync-local">💾 Локально</span>`;
  }
}

// ══════════════════════════════════════════════════════════════
//  5. UTILITIES
// ══════════════════════════════════════════════════════════════
function uid() {
  return Date.now().toString(36) + Math.random().toString(36).slice(2, 7);
}

function todayISO() {
  return new Date().toISOString().slice(0, 10);
}

/** Format ISO date string into { day, mon } */
function fmtDate(iso) {
  if (!iso) return { day: '—', mon: '' };
  const [y, m, d] = iso.split('-');
  const months = ['січ','лют','бер','кві','тра','чер','лип','сер','вер','жов','лис','гру'];
  return { day: d, mon: `${months[+m - 1]} '${y.slice(2)}` };
}

/** Parse duration from "90", "1:30", "1г30", "1h30" → minutes */
function parseDuration(str) {
  if (!str) return 0;
  str = str.trim();
  if (/^\d{1,3}:\d{2}$/.test(str)) {
    const [h, m] = str.split(':').map(Number);
    return h * 60 + m;
  }
  if (/^\d+$/.test(str)) return parseInt(str, 10);
  const hm = str.match(/(\d+)[гh]\s*(\d*)/i);
  if (hm) return parseInt(hm[1], 10) * 60 + (parseInt(hm[2], 10) || 0);
  return parseInt(str, 10) || 0;
}

function fmtDuration(min) {
  if (!min && min !== 0) return '—';
  const h = Math.floor(min / 60);
  const m = min % 60;
  return h > 0 ? `${h} г ${m} хв` : `${m} хв`;
}

/** Escape HTML entities */
function esc(s) {
  return String(s ?? '').replace(/&/g,'&amp;').replace(/</g,'&lt;').replace(/>/g,'&gt;').replace(/"/g,'&quot;');
}

function emptyState(icon, msg) {
  return `<div class="empty-state"><div class="empty-icon">${icon}</div><div>${msg}</div></div>`;
}

function toast(msg, type = 'info') {
  const c = document.getElementById('toast-container');
  if (!c) return;
  const el = document.createElement('div');
  el.className = `toast ${type}`;
  el.textContent = msg;
  c.appendChild(el);
  setTimeout(() => el.remove(), 3100);
}

function setEl(id, val) {
  const el = document.getElementById(id);
  if (el) el.textContent = val;
}

function renderAll() {
  renderBike();
  renderMoto();
  renderSchedules();
  renderWorkouts();
  renderGymStats();
  renderOverview();
  if (db.nutrition) renderNutritionResult(db.nutrition);
}

// ══════════════════════════════════════════════════════════════
//  6. NAVIGATION
// ══════════════════════════════════════════════════════════════
function initTabs() {
  document.querySelectorAll('.tab-btn').forEach(btn => {
    btn.addEventListener('click', () => {
      const tab = btn.dataset.tab;
      document.querySelectorAll('.tab-btn').forEach(b =>
        b.classList.toggle('active', b.dataset.tab === tab));
      document.querySelectorAll('.section').forEach(s =>
        s.classList.toggle('active', s.id === `section-${tab}`));
      renderAll();
    });
  });
}

function initGymSubTabs() {
  document.querySelectorAll('.gym-tab-btn').forEach(btn => {
    btn.addEventListener('click', () => {
      const panel = btn.dataset.gymTab;
      document.querySelectorAll('.gym-tab-btn').forEach(b =>
        b.classList.toggle('active', b.dataset.gymTab === panel));
      document.querySelectorAll('.gym-panel').forEach(p =>
        p.classList.toggle('active', p.id === `gym-panel-${panel}`));
    });
  });
}

// ══════════════════════════════════════════════════════════════
//  7. OVERVIEW
// ══════════════════════════════════════════════════════════════
function renderOverview() {
  const bikeKm  = db.bike.reduce((s, r) => s + (r.distance || 0), 0);
  const motoKm  = db.moto.reduce((s, r) => s + (r.distance || 0), 0);
  const tonnage = db.gym.workouts.reduce((s, w) =>
    s + w.entries.reduce((ss, e) => ss + (e.tonnage || 0), 0), 0);
  const gymDays = new Set(db.gym.workouts.map(w => w.date)).size;

  setEl('ov-bike-km',    bikeKm.toFixed(1));
  setEl('ov-bike-rides', db.bike.length);
  setEl('ov-moto-km',    motoKm.toFixed(1));
  setEl('ov-moto-rides', db.moto.length);
  setEl('ov-gym-tons',   (tonnage / 1000).toFixed(1));
  setEl('ov-gym-days',   gymDays);
  setEl('ov-total-km',   (bikeKm + motoKm).toFixed(1));

  renderBarChart('bike-chart', db.bike,
    r => r.name, r => r.distance, 'км', 'var(--accent1)', 5);
  renderBarChart('moto-chart', db.moto,
    r => r.name, r => r.distance, 'км', 'var(--accent2)', 5);

  // Gym: top exercises by cumulative tonnage
  const exMap = {};
  db.gym.workouts.forEach(w => w.entries.forEach(e => {
    exMap[e.name] = (exMap[e.name] || 0) + (e.tonnage || 0);
  }));
  renderBarChartRows('gym-chart',
    Object.entries(exMap)
      .sort((a, b) => b[1] - a[1]).slice(0, 6)
      .map(([label, val]) => ({ label, val })),
    'кг', 'var(--accent3)');
}

function renderBarChart(id, data, labelFn, valFn, unit, color, limit) {
  const rows = data.slice()
    .sort((a, b) => valFn(b) - valFn(a))
    .slice(0, limit)
    .map(r => ({ label: labelFn(r), val: valFn(r) }));
  renderBarChartRows(id, rows, unit, color);
}

function renderBarChartRows(id, rows, unit, color) {
  const el = document.getElementById(id);
  if (!el) return;
  if (!rows.length) { el.innerHTML = `<div class="text-muted text-sm">Немає даних</div>`; return; }
  const max = Math.max(...rows.map(r => r.val), 1);
  el.innerHTML = `<div class="bar-chart">${rows.map(r => `
    <div class="bar-row">
      <div class="bar-label" title="${esc(r.label)}">${esc(r.label)}</div>
      <div class="bar-track">
        <div class="bar-fill" style="width:${(r.val/max*100).toFixed(1)}%;background:${color}"></div>
      </div>
      <div class="bar-num">${typeof r.val === 'number' && r.val%1 ? r.val.toFixed(1) : r.val} ${unit}</div>
    </div>`).join('')}</div>`;
}

// ══════════════════════════════════════════════════════════════
//  8. BIKE SECTION
// ══════════════════════════════════════════════════════════════
async function addBikeRecord(data) {
  const id     = uid();
  const record = { id, ...data };
  db.bike.unshift(record);
  await persist('bike', id, data);
  renderBike();
  renderOverview();
}

async function deleteBikeRecord(id) {
  db.bike = db.bike.filter(r => r.id !== id);
  await persistDel('bike', id);
  renderBike();
  renderOverview();
}

function renderBike() {
  const filter = (document.getElementById('bike-filter')?.value || '').toLowerCase();
  const type   =  document.getElementById('bike-type-filter')?.value || '';

  const recs = db.bike.filter(r => {
    const tText = !filter || r.name.toLowerCase().includes(filter) || (r.notes||'').toLowerCase().includes(filter);
    const tType = !type   || r.routeType === type;
    return tText && tType;
  });

  const totalKm  = db.bike.reduce((s, r) => s + (r.distance || 0), 0);
  const totalMin = db.bike.reduce((s, r) => s + (r.duration  || 0), 0);
  setEl('bike-stat-km',    totalKm.toFixed(1));
  setEl('bike-stat-rides', db.bike.length);
  setEl('bike-stat-time',  totalMin > 0 ? fmtDuration(totalMin) : '—');

  const list = document.getElementById('bike-list');
  if (!list) return;

  if (!recs.length) {
    list.innerHTML = emptyState('🚴', filter || type ? 'Немає записів за фільтром' : 'Додайте перший заїзд!');
    return;
  }

  list.innerHTML = recs.map(r => {
    const d     = fmtDate(r.date);
    const speed = r.distance && r.duration ? (r.distance / (r.duration / 60)).toFixed(1) : null;
    return `
      <div class="record-card" data-id="${esc(r.id)}">
        <div class="record-left">
          <div class="record-date-day">${esc(d.day)}</div>
          <div class="record-date-mon">${esc(d.mon)}</div>
        </div>
        <div class="record-body">
          <div class="record-title">${esc(r.name)}</div>
          <div class="record-meta">
            <span class="meta-chip">📏 <strong>${r.distance} км</strong></span>
            ${r.duration ? `<span class="meta-chip">⏱ <strong>${fmtDuration(r.duration)}</strong></span>` : ''}
            ${speed     ? `<span class="meta-chip">⚡ <strong>${speed} км/год</strong></span>` : ''}
            ${r.routeType ? `<span class="badge badge-blue">${esc(r.routeType)}</span>` : ''}
          </div>
          ${r.notes ? `<div class="record-note">${esc(r.notes)}</div>` : ''}
        </div>
        <div class="record-actions">
          <button class="btn btn-danger btn-sm" onclick="deleteBikeRecord('${esc(r.id)}')">✕</button>
        </div>
      </div>`;
  }).join('');
}

function initBikeForm() {
  const form = document.getElementById('bike-form');
  if (!form) return;
  document.getElementById('bike-date').value = todayISO();

  form.addEventListener('submit', async e => {
    e.preventDefault();
    const name      = document.getElementById('bike-name').value.trim();
    const distance  = parseFloat(document.getElementById('bike-distance').value);
    const duration  = parseDuration(document.getElementById('bike-duration').value);
    const routeType = document.getElementById('bike-route-type').value;
    const notes     = document.getElementById('bike-notes').value.trim();
    const date      = document.getElementById('bike-date').value;

    if (!name || !date || isNaN(distance) || distance <= 0) {
      toast("Заповніть обов'язкові поля: дата, маршрут, дистанція", 'error'); return;
    }
    await addBikeRecord({ date, name, distance, duration, routeType, notes });
    toast(`Заїзд «${name}» додано ✓`, 'success');
    form.reset();
    document.getElementById('bike-date').value = todayISO();
  });

  document.getElementById('bike-filter')?.addEventListener('input', renderBike);
  document.getElementById('bike-type-filter')?.addEventListener('change', renderBike);
}

// ══════════════════════════════════════════════════════════════
//  9. MOTO SECTION
// ══════════════════════════════════════════════════════════════
async function addMotoRecord(data) {
  const id     = uid();
  const record = { id, ...data };
  db.moto.unshift(record);
  await persist('moto', id, data);
  renderMoto();
  renderOverview();
}

async function deleteMotoRecord(id) {
  db.moto = db.moto.filter(r => r.id !== id);
  await persistDel('moto', id);
  renderMoto();
  renderOverview();
}

function renderMoto() {
  const filter = (document.getElementById('moto-filter')?.value || '').toLowerCase();
  const recs   = db.moto.filter(r =>
    !filter || r.name.toLowerCase().includes(filter) || (r.notes||'').toLowerCase().includes(filter));

  const totalKm  = db.moto.reduce((s, r) => s + (r.distance || 0), 0);
  const totalMin = db.moto.reduce((s, r) => s + (r.duration  || 0), 0);
  setEl('moto-stat-km',    totalKm.toFixed(1));
  setEl('moto-stat-rides', db.moto.length);
  setEl('moto-stat-time',  totalMin > 0 ? fmtDuration(totalMin) : '—');

  const list = document.getElementById('moto-list');
  if (!list) return;

  if (!recs.length) {
    list.innerHTML = emptyState('🏍', filter ? 'Немає записів за фільтром' : 'Додайте перший мотозаїзд!');
    return;
  }

  list.innerHTML = recs.map(r => {
    const d     = fmtDate(r.date);
    const speed = r.distance && r.duration ? (r.distance / (r.duration / 60)).toFixed(1) : null;
    return `
      <div class="record-card" style="--accent:var(--accent2)" data-id="${esc(r.id)}">
        <div class="record-left">
          <div class="record-date-day">${esc(d.day)}</div>
          <div class="record-date-mon">${esc(d.mon)}</div>
        </div>
        <div class="record-body">
          <div class="record-title">${esc(r.name)}</div>
          <div class="record-meta">
            <span class="meta-chip">📏 <strong>${r.distance} км</strong></span>
            ${r.duration ? `<span class="meta-chip">⏱ <strong>${fmtDuration(r.duration)}</strong></span>` : ''}
            ${speed     ? `<span class="meta-chip">⚡ <strong>${speed} км/год</strong></span>` : ''}
          </div>
          ${r.notes ? `<div class="record-note">${esc(r.notes)}</div>` : ''}
        </div>
        <div class="record-actions">
          <button class="btn btn-danger btn-sm" onclick="deleteMotoRecord('${esc(r.id)}')">✕</button>
        </div>
      </div>`;
  }).join('');
}

function initMotoForm() {
  const form = document.getElementById('moto-form');
  if (!form) return;
  document.getElementById('moto-date').value = todayISO();

  form.addEventListener('submit', async e => {
    e.preventDefault();
    const name     = document.getElementById('moto-name').value.trim();
    const distance = parseFloat(document.getElementById('moto-distance').value);
    const duration = parseDuration(document.getElementById('moto-duration').value);
    const notes    = document.getElementById('moto-notes').value.trim();
    const date     = document.getElementById('moto-date').value;

    if (!name || !date || isNaN(distance) || distance <= 0) {
      toast("Заповніть обов'язкові поля: дата, маршрут, дистанція", 'error'); return;
    }
    await addMotoRecord({ date, name, distance, duration, notes });
    toast(`Мотозаїзд «${name}» додано ✓`, 'success');
    form.reset();
    document.getElementById('moto-date').value = todayISO();
  });

  document.getElementById('moto-filter')?.addEventListener('input', renderMoto);
}

// ══════════════════════════════════════════════════════════════
//  10. GYM — SCHEDULE BUILDER
// ══════════════════════════════════════════════════════════════
function openAddScheduleModal() {
  const name = prompt("Назва дня тренування:", "День A — Тяга");
  if (!name?.trim()) return;
  createSchedule(name.trim());
}

async function createSchedule(name) {
  const id       = uid();
  const schedule = { id, name, exercises: [] };
  db.gym.schedules.push(schedule);
  await persist('gym_schedules', id, { name, exercises: [] });
  renderSchedules();
  toast(`День «${name}» створено ✓`, 'success');
}

async function deleteSchedule(id) {
  if (!confirm('Видалити цей день тренувального графіка?')) return;
  db.gym.schedules = db.gym.schedules.filter(s => s.id !== id);
  await persistDel('gym_schedules', id);
  renderSchedules();
  toast('День видалено', 'info');
}

async function renameSchedule(id) {
  const sched = db.gym.schedules.find(s => s.id === id);
  if (!sched) return;
  const name = prompt("Нова назва дня:", sched.name);
  if (!name?.trim() || name.trim() === sched.name) return;
  sched.name = name.trim();
  await persist('gym_schedules', id, { name: sched.name, exercises: sched.exercises });
  renderSchedules();
  toast(`Перейменовано на «${sched.name}»`, 'success');
}

/** Called from inline add-exercise form onsubmit */
function handleAddExToSchedule(event, scheduleId) {
  event.preventDefault();
  const inputs      = event.target.querySelectorAll('input');
  const name        = inputs[0].value.trim();
  const targetSets  = parseInt(inputs[1].value, 10);
  const targetReps  = parseInt(inputs[2].value, 10);
  const targetWeight = parseFloat(inputs[3].value);
  if (!name || isNaN(targetSets) || isNaN(targetReps) || isNaN(targetWeight)) return;
  addExToSchedule(scheduleId, { name, targetSets, targetReps, targetWeight });
  event.target.reset();
  event.target.querySelector('input').focus();
}

async function addExToSchedule(scheduleId, exercise) {
  const sched = db.gym.schedules.find(s => s.id === scheduleId);
  if (!sched) return;
  sched.exercises.push({ id: uid(), ...exercise });
  await persist('gym_schedules', scheduleId, { name: sched.name, exercises: sched.exercises });
  renderSchedules();
}

async function removeExFromSchedule(scheduleId, exId) {
  const sched = db.gym.schedules.find(s => s.id === scheduleId);
  if (!sched) return;
  sched.exercises = sched.exercises.filter(e => e.id !== exId);
  await persist('gym_schedules', scheduleId, { name: sched.name, exercises: sched.exercises });
  renderSchedules();
}

function renderSchedules() {
  const list = document.getElementById('schedules-list');
  if (!list) return;

  if (!db.gym.schedules.length) {
    list.innerHTML = emptyState('📅', 'Створіть перший день тренувального графіка!');
    return;
  }

  list.innerHTML = db.gym.schedules.map(s => `
    <div class="schedule-card">
      <div class="schedule-header">
        <div class="schedule-name">🏋️ ${esc(s.name)}</div>
        <div class="schedule-actions">
          <button class="btn btn-gym btn-sm" onclick="openWorkoutModal('${esc(s.id)}')">▶ Тренуватись</button>
          <button class="btn btn-ghost btn-sm" onclick="renameSchedule('${esc(s.id)}')">✎ Перейменувати</button>
          <button class="btn btn-danger btn-sm" onclick="deleteSchedule('${esc(s.id)}')">🗑</button>
        </div>
      </div>

      ${s.exercises.length ? `
        <div class="ex-table-wrap">
          <table class="ex-table">
            <thead>
              <tr><th>Вправа</th><th>Підходи</th><th>Повт</th><th>Вага</th><th></th></tr>
            </thead>
            <tbody>
              ${s.exercises.map(e => `
                <tr>
                  <td>${esc(e.name)}</td>
                  <td>${e.targetSets}</td>
                  <td>${e.targetReps}</td>
                  <td>${e.targetWeight} кг</td>
                  <td>
                    <button class="btn btn-danger btn-sm"
                      onclick="removeExFromSchedule('${esc(s.id)}','${esc(e.id)}')">✕</button>
                  </td>
                </tr>`).join('')}
            </tbody>
          </table>
        </div>` :
        `<div class="text-muted text-sm mb-1">Вправ ще не додано</div>`}

      <form class="add-ex-form" onsubmit="handleAddExToSchedule(event,'${esc(s.id)}')">
        <div class="add-ex-col flex-2">
          <span class="input-label">Назва вправи *</span>
          <input type="text" class="ex-name-input" placeholder="Станова тяга, Жим лежачи…" required />
        </div>
        <div class="add-ex-col flex-1">
          <span class="input-label">Підходи</span>
          <input type="number" placeholder="5" min="1" step="1" required />
        </div>
        <div class="add-ex-col flex-1">
          <span class="input-label">Повтор.</span>
          <input type="number" placeholder="5" min="1" step="1" required />
        </div>
        <div class="add-ex-col flex-1">
          <span class="input-label">Вага, кг</span>
          <input type="number" placeholder="100" min="0" step="0.5" required />
        </div>
        <button type="submit" class="btn btn-gym btn-sm" style="align-self:flex-end;margin-bottom:1px">+ Вправу</button>
      </form>
    </div>`).join('');
}

// ══════════════════════════════════════════════════════════════
//  11. GYM — WORKOUT LOG
// ══════════════════════════════════════════════════════════════
function openWorkoutModal(scheduleId) {
  const modal = document.getElementById('workout-modal');
  if (!modal) return;

  // Populate schedule selector
  const sel = document.getElementById('wk-schedule-sel');
  sel.innerHTML = '<option value="">— Вільне тренування —</option>' +
    db.gym.schedules.map(s =>
      `<option value="${esc(s.id)}"${s.id === scheduleId ? ' selected' : ''}>${esc(s.name)}</option>`
    ).join('');

  document.getElementById('wk-date').value = todayISO();
  document.getElementById('wk-name').value = '';
  document.getElementById('wk-exercises-body').innerHTML = '';

  if (scheduleId) {
    onWorkoutScheduleChange();
  } else {
    addWorkoutExRow();
  }

  modal.classList.remove('hidden');
  document.body.classList.add('modal-open');
}

function closeWorkoutModal() {
  document.getElementById('workout-modal')?.classList.add('hidden');
  document.body.classList.remove('modal-open');
}

/** When schedule selector changes: pre-fill exercises from that day */
function onWorkoutScheduleChange() {
  const schedId = document.getElementById('wk-schedule-sel').value;
  const tbody   = document.getElementById('wk-exercises-body');
  tbody.innerHTML = '';

  if (schedId) {
    const sched = db.gym.schedules.find(s => s.id === schedId);
    if (sched) {
      document.getElementById('wk-name').value = sched.name;
      sched.exercises.forEach(e =>
        addWorkoutExRow(e.name, e.targetWeight, e.targetSets, e.targetReps));
      return;
    }
  }
  document.getElementById('wk-name').value = '';
  addWorkoutExRow();
}

/** Add an editable exercise row to the workout modal table */
function addWorkoutExRow(name = '', weight = '', sets = '', reps = '') {
  const tbody = document.getElementById('wk-exercises-body');
  const row   = document.createElement('tr');
  row.className = 'wk-ex-row';
  row.innerHTML = `
    <td><input type="text"   class="wk-ex-name"   placeholder="Вправа" value="${esc(name)}" /></td>
    <td><input type="number" class="wk-ex-weight" placeholder="кг" min="0" step="0.5" value="${esc(weight)}" /></td>
    <td><input type="number" class="wk-ex-sets"   placeholder="Підх"   min="1" value="${esc(sets)}" /></td>
    <td><input type="number" class="wk-ex-reps"   placeholder="Пов"    min="1" value="${esc(reps)}" /></td>
    <td class="wk-ex-tonnage">—</td>
    <td><button class="btn btn-danger btn-sm" onclick="this.closest('tr').remove()">✕</button></td>
  `;
  tbody.appendChild(row);

  // Live tonnage update
  ['wk-ex-weight','wk-ex-sets','wk-ex-reps'].forEach(cls =>
    row.querySelector(`.${cls}`).addEventListener('input', () => updateRowTonnage(row)));

  if (weight && sets && reps) updateRowTonnage(row);
}

function updateRowTonnage(row) {
  const w = parseFloat(row.querySelector('.wk-ex-weight').value) || 0;
  const s = parseInt(row.querySelector('.wk-ex-sets').value,  10) || 0;
  const r = parseInt(row.querySelector('.wk-ex-reps').value,  10) || 0;
  const t = w * s * r;
  row.querySelector('.wk-ex-tonnage').textContent = t > 0 ? `${t} кг` : '—';
}

async function saveWorkout() {
  const date     = document.getElementById('wk-date').value;
  const schedId  = document.getElementById('wk-schedule-sel').value;
  const name     = document.getElementById('wk-name').value.trim() || 'Вільне тренування';

  if (!date) { toast('Оберіть дату тренування', 'error'); return; }

  const entries = [];
  document.querySelectorAll('.wk-ex-row').forEach(row => {
    const exName = row.querySelector('.wk-ex-name').value.trim();
    const weight = parseFloat(row.querySelector('.wk-ex-weight').value);
    const sets   = parseInt(row.querySelector('.wk-ex-sets').value, 10);
    const reps   = parseInt(row.querySelector('.wk-ex-reps').value, 10);
    if (exName && !isNaN(weight) && !isNaN(sets) && !isNaN(reps)) {
      entries.push({ name: exName, weight, sets, reps, tonnage: +(weight * sets * reps).toFixed(2) });
    }
  });

  if (!entries.length) { toast('Додайте хоча б одну вправу', 'error'); return; }

  const scheduleName = schedId
    ? (db.gym.schedules.find(s => s.id === schedId)?.name || '') : '';

  const id      = uid();
  const workout = { id, date, scheduleId: schedId, scheduleName, name, entries };
  db.gym.workouts.unshift(workout);

  await persist('gym_workouts', id, { date, scheduleId: schedId, scheduleName, name, entries });

  closeWorkoutModal();
  renderWorkouts();
  renderGymStats();
  renderOverview();
  toast(`Тренування «${name}» збережено ✓`, 'success');
}

async function deleteWorkout(id) {
  if (!confirm('Видалити запис тренування?')) return;
  db.gym.workouts = db.gym.workouts.filter(w => w.id !== id);
  await persistDel('gym_workouts', id);
  renderWorkouts();
  renderGymStats();
  renderOverview();
  toast('Тренування видалено', 'info');
}

function renderWorkouts() {
  const filter = (document.getElementById('gym-log-filter')?.value || '').toLowerCase();
  const list   = document.getElementById('workouts-list');
  if (!list) return;

  let workouts = db.gym.workouts;
  if (filter) {
    workouts = workouts.filter(w =>
      w.name.toLowerCase().includes(filter) ||
      w.entries.some(e => e.name.toLowerCase().includes(filter)));
  }

  if (!workouts.length) {
    list.innerHTML = emptyState('🏋️', filter ? 'Немає записів за фільтром' : 'Почніть перше тренування!');
    return;
  }

  list.innerHTML = workouts.map(w => {
    const d            = fmtDate(w.date);
    const totalTonnage = w.entries.reduce((s, e) => s + (e.tonnage || 0), 0);
    return `
      <div class="workout-log-card">
        <div class="workout-log-header">
          <div class="workout-log-title">
            <span class="workout-log-date">${esc(d.day)} ${esc(d.mon)}</span>
            ${w.scheduleName ? `<span class="badge badge-green">${esc(w.scheduleName)}</span>` : ''}
            ${w.name && w.name !== w.scheduleName
              ? `<span class="text-muted text-sm">${esc(w.name)}</span>` : ''}
          </div>
          <div class="workout-log-meta">
            тоннаж: <strong>${totalTonnage.toFixed(0)} кг</strong> · ${w.entries.length} вправ
            <button class="btn btn-danger btn-sm" onclick="deleteWorkout('${esc(w.id)}')">🗑</button>
          </div>
        </div>
        <div class="workout-entries">
          ${w.entries.map(e => `
            <div class="workout-entry">
              <span class="entry-name">${esc(e.name)}</span>
              <span class="entry-meta">${e.weight} кг × ${e.sets} × ${e.reps}</span>
              <span class="entry-tonnage">${e.tonnage} кг</span>
            </div>`).join('')}
        </div>
      </div>`;
  }).join('');
}

function renderGymStats() {
  const totalTonnage = db.gym.workouts.reduce((s, w) =>
    s + w.entries.reduce((ss, e) => ss + (e.tonnage || 0), 0), 0);
  const totalSets  = db.gym.workouts.reduce((s, w) =>
    s + w.entries.reduce((ss, e) => ss + (e.sets || 0), 0), 0);
  const uniqueDays = new Set(db.gym.workouts.map(w => w.date)).size;

  setEl('gym-stat-tonnage', (totalTonnage / 1000).toFixed(1));
  setEl('gym-stat-sets',    totalSets);
  setEl('gym-stat-days',    uniqueDays);
}

// ══════════════════════════════════════════════════════════════
//  12. NUTRITION SECTION
// ══════════════════════════════════════════════════════════════
/**
 * Mifflin-St Jeor BMR formula:
 *   Men:   10w + 6.25h − 5a + 5
 *   Women: 10w + 6.25h − 5a − 161
 */
function calcBMR(gender, age, height, weight) {
  const base = 10 * weight + 6.25 * height - 5 * age;
  return gender === 'male' ? base + 5 : base - 161;
}

const GOAL_MULT = { loss: 0.80, maintain: 1.00, gain: 1.10 };
const GOAL_LABEL= { loss: 'Схуднення', maintain: 'Підтримка', gain: 'Набір маси' };

/** Macro split (protein%/fat%/carb%) by goal */
const MACROS = {
  loss:    { p: 0.35, f: 0.25, c: 0.40 },
  maintain:{ p: 0.25, f: 0.30, c: 0.45 },
  gain:    { p: 0.25, f: 0.25, c: 0.50 },
};

function calcNutrition(data) {
  const { gender, age, height, weight, activity, goal } = data;
  const bmr    = Math.round(calcBMR(gender, +age, +height, +weight));
  const tdee   = Math.round(bmr * +activity);
  const target = Math.round(tdee * GOAL_MULT[goal]);
  const m      = MACROS[goal];
  // 1g protein = 4 kcal, 1g fat = 9 kcal, 1g carbs = 4 kcal
  const protein = Math.round((target * m.p) / 4);
  const fat     = Math.round((target * m.f) / 9);
  const carbs   = Math.round((target * m.c) / 4);
  return { ...data, bmr, tdee, target, protein, fat, carbs };
}

function renderNutritionResult(data) {
  const resultEl = document.getElementById('nutrition-result');
  if (!resultEl) return;

  setEl('nut-bmr',    data.bmr);
  setEl('nut-tdee',   data.tdee);
  setEl('nut-target', data.target);

  const m = MACROS[data.goal] || MACROS.maintain;

  document.getElementById('nut-macros').innerHTML = `
    <div class="macro-row">
      <div class="macro-label">🥩 Білки</div>
      <div class="macro-bar-wrap">
        <div class="macro-bar" style="width:${m.p*100}%;background:var(--accent1)"></div>
      </div>
      <div class="macro-val"><strong>${data.protein} г</strong>
        <span class="text-muted">(${Math.round(m.p*100)}%)</span></div>
    </div>
    <div class="macro-row">
      <div class="macro-label">🫒 Жири</div>
      <div class="macro-bar-wrap">
        <div class="macro-bar" style="width:${m.f*100}%;background:var(--warning)"></div>
      </div>
      <div class="macro-val"><strong>${data.fat} г</strong>
        <span class="text-muted">(${Math.round(m.f*100)}%)</span></div>
    </div>
    <div class="macro-row">
      <div class="macro-label">🌾 Вуглеводи</div>
      <div class="macro-bar-wrap">
        <div class="macro-bar" style="width:${m.c*100}%;background:var(--accent3)"></div>
      </div>
      <div class="macro-val"><strong>${data.carbs} г</strong>
        <span class="text-muted">(${Math.round(m.c*100)}%)</span></div>
    </div>`;

  const actLabel = { '1.2':'Низька', '1.375':'Помірна', '1.55':'Висока', '1.725':'Дуже висока' };

  document.getElementById('nut-info').innerHTML = `
    <p><strong>Формула:</strong> Міффліна — Сан Жеора</p>
    <p><strong>Стать:</strong> ${data.gender === 'male' ? 'Чоловік' : 'Жінка'} ·
       <strong>Вік:</strong> ${data.age} р ·
       <strong>Зріст:</strong> ${data.height} см ·
       <strong>Вага:</strong> ${data.weight} кг</p>
    <p><strong>Активність:</strong> ${actLabel[String(data.activity)] || data.activity} (×${data.activity}) ·
       <strong>Мета:</strong> ${GOAL_LABEL[data.goal]}</p>
    <p style="margin-top:.5rem;font-style:italic">
      Цифри орієнтовні. Коригуйте відповідно до самопочуття та динаміки ваги.</p>`;

  resultEl.classList.remove('hidden');

  // Sync form fields with saved profile
  ['nut-gender','nut-age','nut-height','nut-weight','nut-activity','nut-goal'].forEach(id => {
    const key = id.replace('nut-', '');
    const el  = document.getElementById(id);
    if (el && data[key] !== undefined) el.value = data[key];
  });
}

function initNutritionForm() {
  const form = document.getElementById('nutrition-form');
  if (!form) return;

  // Load saved profile on init
  if (db.nutrition) renderNutritionResult(db.nutrition);

  form.addEventListener('submit', async e => {
    e.preventDefault();
    const gender   = document.getElementById('nut-gender').value;
    const age      = parseInt(document.getElementById('nut-age').value, 10);
    const height   = parseInt(document.getElementById('nut-height').value, 10);
    const weight   = parseFloat(document.getElementById('nut-weight').value);
    const activity = document.getElementById('nut-activity').value;
    const goal     = document.getElementById('nut-goal').value;

    if (!gender || !age || !height || !weight || !activity || !goal) {
      toast('Заповніть усі поля', 'error'); return;
    }

    const result = calcNutrition({ gender, age, height, weight, activity, goal });
    db.nutrition = result;
    await persistDoc('settings/nutrition', result);
    renderNutritionResult(result);
    toast('Профіль збережено та розраховано ✓', 'success');
  });
}

// ══════════════════════════════════════════════════════════════
//  13. EXPORT / IMPORT
// ══════════════════════════════════════════════════════════════
function exportJSON() {
  const blob = new Blob([JSON.stringify(db, null, 2)], { type: 'application/json' });
  const url  = URL.createObjectURL(blob);
  const a    = Object.assign(document.createElement('a'), {
    href: url, download: `ride-lift-log-${todayISO()}.json`
  });
  a.click();
  URL.revokeObjectURL(url);
  toast('Бекап скачано ✓', 'success');
}

function importJSON() {
  const input = Object.assign(document.createElement('input'), { type: 'file', accept: '.json,application/json' });
  input.onchange = async () => {
    const file = input.files[0];
    if (!file) return;
    try {
      const parsed = JSON.parse(await file.text());
      if (!parsed || typeof parsed !== 'object') throw new Error('Невірний формат файлу');

      if (Array.isArray(parsed.bike))                db.bike          = parsed.bike;
      if (Array.isArray(parsed.moto))                db.moto          = parsed.moto;
      if (Array.isArray(parsed.gym?.schedules))      db.gym.schedules = parsed.gym.schedules;
      if (Array.isArray(parsed.gym?.workouts))       db.gym.workouts  = parsed.gym.workouts;
      if (parsed.nutrition)                          db.nutrition     = parsed.nutrition;

      localSave();
      renderAll();
      toast(`Імпортовано: ${db.bike.length} вело · ${db.moto.length} мото · ${db.gym.workouts.length} тренувань`, 'success');
    } catch (err) {
      toast('Помилка імпорту: ' + err.message, 'error');
    }
  };
  input.click();
}

// ══════════════════════════════════════════════════════════════
//  14. DEMO DATA
// ══════════════════════════════════════════════════════════════
function loadDemoData() {
  if (db.bike.length + db.moto.length + db.gym.workouts.length > 0) {
    if (!confirm('Додати демо-дані до існуючих записів?')) return;
  }

  // ── Bike
  [
    { date:'2026-11-25', name:'Ранкова шосейка: кільце Парк—Набережна',    distance:42.3, duration:95,  routeType:'Шосе',       notes:'Тримав пульс 145–155, мастив ланцюг.' },
    { date:'2026-11-22', name:'Ґрунтовий маршрут: Лісова дорога',           distance:28.7, duration:112, routeType:'Ґрунт / MTB', notes:'Впав на 3-му підйомі, замінив покришку.' },
    { date:'2026-11-18', name:'Змішаний тур: Гірки—Поляна',                 distance:55.0, duration:130, routeType:'Змішаний',    notes:'' },
    { date:'2026-11-10', name:'Велотрек: швидкісний сет',                   distance:30.0, duration:55,  routeType:'Велотрек',    notes:'Середня швидкість 32.7 км/год. Особистий рекорд!' },
    { date:'2026-11-05', name:'Гірський ґрунт з набором 800 м',             distance:35.4, duration:150, routeType:'Ґрунт / MTB', notes:'Задній перемикач підігнув, потрібно вирівняти.' },
  ].forEach(d => db.bike.unshift({ id: uid() + DEMO_TAG, ...d }));

  // ── Moto
  [
    { date:'2026-11-24', name:"Об'їзна: М5 — Коломна",          distance:180, duration:135, notes:'Перевірив тиск, поміняв масло.' },
    { date:'2026-11-19', name:'Гірський серпантин Красна Поляна', distance:95,  duration:110, notes:'Дощ наприкінці, гальмував обережно.' },
    { date:'2026-11-12', name:'Вихідного дня: кільце по області', distance:240, duration:200, notes:'' },
  ].forEach(d => db.moto.unshift({ id: uid() + DEMO_TAG, ...d }));

  // ── Gym schedules
  const makeEx = (name, s, r, w) => ({ id: uid(), name, targetSets:s, targetReps:r, targetWeight:w });
  const schedA = {
    id: uid() + DEMO_TAG, name: 'День A — Тяга',
    exercises: [makeEx('Станова тяга',5,5,140), makeEx('Тяга до пояса',4,10,80), makeEx('Підтягування',4,8,10)],
  };
  const schedB = {
    id: uid() + DEMO_TAG, name: 'День B — Жим',
    exercises: [makeEx('Жим лежачи',5,5,110), makeEx('Жим гантелей кутом',4,10,40), makeEx('Трицепс на блоці',3,15,25)],
  };
  const schedC = {
    id: uid() + DEMO_TAG, name: 'День C — Ноги',
    exercises: [makeEx('Присідання',5,5,130), makeEx('Жим ногами',3,15,200), makeEx('Румунська тяга',3,12,90)],
  };
  db.gym.schedules.push(schedA, schedB, schedC);

  // ── Gym workouts (based on the schedules)
  const makeEntries = (sched, mod = 1) =>
    sched.exercises.map(e => {
      const w = +(e.targetWeight * mod).toFixed(1);
      return { name: e.name, weight: w, sets: e.targetSets, reps: e.targetReps, tonnage: +(w * e.targetSets * e.targetReps).toFixed(2) };
    });

  [
    { date:'2026-11-28', sched: schedA, mod: 1 },
    { date:'2026-11-26', sched: schedB, mod: 1 },
    { date:'2026-11-24', sched: schedC, mod: 1 },
    { date:'2026-11-21', sched: schedA, mod: 0.964 },
    { date:'2026-11-19', sched: schedB, mod: 0.95  },
  ].forEach(({ date, sched, mod }) => {
    db.gym.workouts.unshift({
      id: uid() + DEMO_TAG,
      date,
      scheduleId:   sched.id,
      scheduleName: sched.name,
      name:         sched.name,
      entries:      makeEntries(sched, mod),
    });
  });

  // ── Nutrition demo profile
  db.nutrition = calcNutrition({ gender:'male', age:30, height:178, weight:82, activity:'1.55', goal:'maintain' });

  localSave();
  renderAll();
  toast('Демо-дані завантажено: велозаїзди, мотозаїзди, 3 дні графіка, 5 тренувань, профіль харчування ✓', 'success');
}

function clearDemoData() {
  const before = db.bike.length + db.moto.length + db.gym.workouts.length + db.gym.schedules.length;
  db.bike          = db.bike.filter(r => !r.id.includes(DEMO_TAG));
  db.moto          = db.moto.filter(r => !r.id.includes(DEMO_TAG));
  db.gym.schedules = db.gym.schedules.filter(s => !s.id.includes(DEMO_TAG));
  db.gym.workouts  = db.gym.workouts.filter(w => !w.id.includes(DEMO_TAG));
  const after = db.bike.length + db.moto.length + db.gym.workouts.length + db.gym.schedules.length;
  localSave();
  renderAll();
  toast(`Видалено ${before - after} демо-записів`, 'info');
}

// ══════════════════════════════════════════════════════════════
//  15. BOOTSTRAP
// ══════════════════════════════════════════════════════════════
document.addEventListener('DOMContentLoaded', () => {
  // Load localStorage data first (Firebase will override on login)
  localLoad();

  // Show sync status badge (local mode until Firebase responds)
  updateAuthUI(null);

  // Initialize Firebase (async; fires onAuthStateChanged when ready)
  initFirebase();

  // UI wiring
  initTabs();
  initGymSubTabs();
  initBikeForm();
  initMotoForm();
  initNutritionForm();

  // Header buttons
  document.getElementById('btn-export')?.addEventListener('click', exportJSON);
  document.getElementById('btn-import')?.addEventListener('click', importJSON);
  document.getElementById('btn-demo')?.addEventListener('click', loadDemoData);
  document.getElementById('btn-clear-demo')?.addEventListener('click', clearDemoData);
  document.getElementById('btn-signin')?.addEventListener('click', signInWithGoogle);
  document.getElementById('gym-log-filter')?.addEventListener('input', renderWorkouts);

  // Close workout modal on overlay click
  document.getElementById('workout-modal')?.addEventListener('click', e => {
    if (e.target === e.currentTarget) closeWorkoutModal();
  });

  // Initial render
  renderAll();
});
