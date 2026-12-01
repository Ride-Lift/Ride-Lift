/* ============================================================
   Ride&Lift — Application Logic
   Firebase Auth (Google) + Cloud Firestore | localStorage fallback
   Ukrainian UI · Pure HTML/CSS/JS
   ============================================================

   ЯК ПІДКЛЮЧИТИ FIREBASE (для синхронізації між ПК і телефоном):
   1. Створіть проєкт у https://console.firebase.google.com/
   2. Authentication → Sign-in method → увімкніть Google
   3. Firestore Database → Створити базу даних → Правила (Rules):
      rules_version = '2';
      service cloud.firestore {
        match /databases/{database}/documents {
          match /users/{userId}/{document=**} {
            allow read, write: if request.auth != null && request.auth.uid == userId;
          }
        }
      }
   4. У налаштуваннях веб-додатка скопіюйте конфіг у FIREBASE_CONFIG нижче.
   ============================================================ */

'use strict';

// ── 1. КОНФІГУРАЦІЯ FIREBASE ─────────────────────────────────
const FIREBASE_CONFIG = {
  apiKey: "AIzaSyCdc_3UKTXmA-ZEvh6lJ4UPHz04B9f7cwk",
    authDomain: "ride-and-lift.firebaseapp.com",
    projectId: "ride-and-lift",
    storageBucket: "ride-and-lift.firebasestorage.app",
    messagingSenderId: "792492457715",
    appId: "1:792492457715:web:9f56562ac9151453478186",
    measurementId: "G-GWR77PH0D5"
};

const FIREBASE_CONFIGURED = ['apiKey', 'authDomain', 'projectId', 'appId'].every(key => {
  const value = FIREBASE_CONFIG[key];
  return typeof value === 'string' &&
    value.trim() !== '' &&
    !value.startsWith('YOUR_') &&
    !value.includes('YOUR_PROJECT');
});
const FIREBASE_ENABLED = FIREBASE_CONFIGURED && typeof firebase !== 'undefined';

// ── 2. СТАН ДОДАТКА ──────────────────────────────────────────
const LOCAL_KEY = 'rideAndLiftDB_v2';
const DEMO_TAG  = '__demo__';

let currentUser = null;
let syncMode    = 'local'; // 'local' | 'firebase'
let fbAuth      = null;
let fbStore     = null;
let diaryDate   = todayISO();
let gymDialogResolve = null;
let gymDialogMode = null;
let gymDialogReturnFocus = null;
let routePickerContext = null;
let routePoints = [];
let routeGeometry = null;
let routedDistanceKm = null;
let routeMap = null;
let routeLineLayer = null;
let routeMarkerLayer = null;
let routeRequestTimer = null;
let routeRequestController = null;
let routeRequestSequence = 0;
let routeNameRequestSeq = 0;
const routeGeocodeCache = new Map();
let leafletPromise = null;

function emptyDB() {
  return {
    bike: [],          // { id, date, name, distance, duration, surface, notes }
    moto: [],          // { id, date, name, distance, duration, durationLabel, notes }
    run: [],           // { id, date, name, distance, duration, notes, routePoints }
    gym: {
      schedules: [],   // { id, name, exercises: [{ id, name, targetSets, targetReps, targetWeight }] }
      workouts:  [],   // { id, date, scheduleId, scheduleName, name, entries: [{ name, weight, sets, reps, tonnage }] }
    },
    nutrition:   null, // { gender, age, height, weight, activity, goal, bmr, tdee, target, protein, fat, carbs }
    foodLog:     [],   // { id, date, meal, name, kcal, protein, fat, carbs }
    savedDishes: [],   // { id, name, kcal, protein, fat, carbs }
  };
}

let db = emptyDB();
let editingRecord = null;

// ── 3. ЛОКАЛЬНЕ ЗБЕРЕЖЕННЯ ──────────────────────────────────
function localSave() {
  try {
    localStorage.setItem(LOCAL_KEY, JSON.stringify(db));
  } catch (e) {
    console.warn('Помилка запису localStorage:', e);
  }
}

function localLoad() {
  try {
    const raw = localStorage.getItem(LOCAL_KEY);
    if (!raw) return;
    const p = JSON.parse(raw);
    if (!p || typeof p !== 'object') return;
    db = {
      bike:        Array.isArray(p.bike)           ? p.bike          : [],
      moto:        Array.isArray(p.moto)           ? p.moto          : [],
      run:         Array.isArray(p.run)            ? p.run           : [],
      gym: {
        schedules: Array.isArray(p.gym?.schedules) ? p.gym.schedules : [],
        workouts:  Array.isArray(p.gym?.workouts)  ? p.gym.workouts  : [],
      },
      nutrition:   p.nutrition && typeof p.nutrition === 'object' ? p.nutrition : null,
      foodLog:     Array.isArray(p.foodLog)        ? p.foodLog       : [],
      savedDishes: Array.isArray(p.savedDishes)    ? p.savedDishes   : [],
    };
  } catch (e) {
    console.error('Помилка читання localStorage:', e);
  }
}

// ── 4. FIREBASE AUTH & FIRESTORE ─────────────────────────────
function initFirebase() {
  if (!FIREBASE_CONFIGURED) {
    updateAuthUI(null, 'Firebase не налаштовано. Дані зберігаються локально.');
    return;
  }
  if (!FIREBASE_ENABLED) {
    updateAuthUI(null, 'Firebase SDK не завантажився. Дані зберігаються локально.');
    return;
  }
  try {
    const app = firebase.apps.length
      ? firebase.app()
      : firebase.initializeApp(FIREBASE_CONFIG);
    fbAuth  = app.auth();
    fbStore = app.firestore();

    fbAuth.onAuthStateChanged(async user => {
      currentUser = user;
      if (user) {
        const localData = JSON.parse(JSON.stringify(db));
        try {
          const hasCloudData = await loadFromFirestore(user.uid);
          if (!hasCloudData && hasUserData(localData)) {
            db = localData;
            await syncUserDataToFirestore(user.uid, localData);
          }
          syncMode = 'firebase';
          updateAuthUI(user);
          renderAll();
          toast(
            hasCloudData
              ? `Вітаємо, ${user.displayName || user.email}! Дані синхронізовано`
              : `Вітаємо, ${user.displayName || user.email}!`,
            'success'
          );
        } catch (err) {
          console.error('Firebase synchronization error:', err);
          currentUser = null;
          syncMode = 'local';
          db = localData;
          updateAuthUI(null, 'Не вдалося синхронізуватися з Firebase. Активний локальний режим.');
          renderAll();
          toast('Помилка синхронізації з Firebase: ' + err.message, 'error');
        }
      } else {
        syncMode = 'local';
        db = emptyDB();
        localLoad();
        updateAuthUI(null);
        renderAll();
      }
    });
  } catch (e) {
    console.error('Firebase init error:', e);
    updateAuthUI(null, 'Не вдалося запустити Firebase. Дані зберігаються локально.');
  }
}

async function loadFromFirestore(uid) {
  const col = name => fbStore.collection(`users/${uid}/${name}`);
  const [bikeSnap, motoSnap, runSnap, schSnap, wkSnap, foodSnap, dishSnap, nutSnap] = await Promise.all([
    col('bike').orderBy('date', 'desc').get(),
    col('moto').orderBy('date', 'desc').get(),
    col('run').orderBy('date', 'desc').get(),
    col('gym_schedules').get(),
    col('gym_workouts').orderBy('date', 'desc').get(),
    col('food_log').orderBy('date', 'desc').get(),
    col('saved_dishes').get(),
    fbStore.doc(`users/${uid}/settings/nutrition`).get(),
  ]);

  const cloudData = {
    bike: bikeSnap.docs.map(d => ({ id: d.id, ...d.data() })),
    moto: motoSnap.docs.map(d => ({ id: d.id, ...d.data() })),
    run: runSnap.docs.map(d => ({ id: d.id, ...d.data() })),
    gym: {
      schedules: schSnap.docs.map(d => ({ id: d.id, ...d.data() })),
      workouts: wkSnap.docs.map(d => ({ id: d.id, ...d.data() })),
    },
    foodLog: foodSnap.docs.map(d => ({ id: d.id, ...d.data() })),
    savedDishes: dishSnap.docs.map(d => ({ id: d.id, ...d.data() })),
    nutrition: nutSnap.exists ? nutSnap.data() : null,
  };
  db = cloudData;
  return hasUserData(cloudData);
}

function hasUserData(data) {
  return data.bike.length > 0 ||
    data.moto.length > 0 ||
    data.run.length > 0 ||
    data.gym.schedules.length > 0 ||
    data.gym.workouts.length > 0 ||
    data.foodLog.length > 0 ||
    data.savedDishes.length > 0 ||
    Boolean(data.nutrition);
}

async function syncUserDataToFirestore(uid, data) {
  const collections = [
    ['bike', data.bike],
    ['moto', data.moto],
    ['run', data.run],
    ['gym_schedules', data.gym.schedules],
    ['gym_workouts', data.gym.workouts],
    ['food_log', data.foodLog],
    ['saved_dishes', data.savedDishes],
  ];
  let batch = fbStore.batch();
  let writes = 0;
  const commits = [];

  for (const [collection, records] of collections) {
    for (const record of records) {
      const { id, ...recordData } = record;
      batch.set(fbStore.doc(`users/${uid}/${collection}/${id}`), recordData);
      writes += 1;
      if (writes === 400) {
        commits.push(batch.commit());
        batch = fbStore.batch();
        writes = 0;
      }
    }
  }
  if (data.nutrition) {
    batch.set(fbStore.doc(`users/${uid}/settings/nutrition`), data.nutrition);
    writes += 1;
  }
  if (writes > 0) commits.push(batch.commit());
  await Promise.all(commits);
}

async function persist(collection, id, data) {
  if (syncMode === 'firebase' && currentUser) {
    try {
      await fbStore.doc(`users/${currentUser.uid}/${collection}/${id}`).set(data);
    } catch (e) {
      toast('Не вдалося зберегти зміни у Firebase: ' + e.message, 'error');
      throw e;
    }
  } else {
    localSave();
  }
}

async function persistDel(collection, id) {
  if (syncMode === 'firebase' && currentUser) {
    try {
      await fbStore.doc(`users/${currentUser.uid}/${collection}/${id}`).delete();
    } catch (e) {
      toast('Не вдалося видалити запис у Firebase: ' + e.message, 'error');
      throw e;
    }
  } else {
    localSave();
  }
}

async function persistDoc(path, data) {
  if (syncMode === 'firebase' && currentUser) {
    try {
      await fbStore.doc(`users/${currentUser.uid}/${path}`).set(data);
    } catch (e) {
      toast('Не вдалося зберегти налаштування у Firebase: ' + e.message, 'error');
      throw e;
    }
  } else {
    localSave();
  }
}

async function signInWithGoogle() {
  if (!FIREBASE_ENABLED || !fbAuth) {
    toast(
      FIREBASE_CONFIGURED
        ? 'Firebase SDK недоступний. Перевірте підключення до мережі.'
        : 'Firebase не налаштовано. Дані зберігаються локально у цьому браузері.',
      'info'
    );
    return;
  }
  try {
    await fbAuth.signInWithPopup(new firebase.auth.GoogleAuthProvider());
  } catch (e) {
    toast('Помилка входу через Google: ' + e.message, 'error');
  }
}

async function signOutUser() {
  if (fbAuth) {
    try {
      await fbAuth.signOut();
      toast('Ви вийшли з акаунта', 'info');
    } catch (e) {
      toast('Помилка виходу з акаунта: ' + e.message, 'error');
    }
  }
}

function updateAuthUI(user, localMessage = 'Дані зберігаються у цьому браузері') {
  const syncEl   = document.getElementById('sync-status');
  const profiles = [
    {
      chip: document.getElementById('user-chip'),
      avatar: document.getElementById('user-avatar'),
      name: document.getElementById('user-name'),
    },
    {
      chip: document.getElementById('landing-user-chip'),
      avatar: document.getElementById('landing-user-avatar'),
      name: document.getElementById('landing-user-name'),
    },
  ];
  const signInButtons = [
    document.getElementById('btn-signin'),
    document.getElementById('btn-signin-landing'),
  ].filter(Boolean);
  const signOutButtons = [
    document.getElementById('btn-signout'),
    document.getElementById('btn-signout-landing'),
  ].filter(Boolean);

  if (user) {
    syncEl.className   = 'sync-pill cloud';
    syncEl.textContent = '☁️ Хмара';
    const displayName = user.displayName || user.email || 'Користувач';
    profiles.forEach(profile => {
      profile.chip?.classList.remove('hidden');
      profile.name.textContent = displayName;
      profile.name.title = displayName;
      if (user.photoURL) {
        profile.avatar.src = user.photoURL;
        profile.avatar.alt = `Аватар ${displayName}`;
        profile.avatar.classList.remove('hidden');
      } else {
        profile.avatar.removeAttribute('src');
        profile.avatar.alt = '';
        profile.avatar.classList.add('hidden');
      }
    });
    signInButtons.forEach(button => button.classList.add('hidden'));
    signOutButtons.forEach(button => button.classList.remove('hidden'));
  } else {
    syncEl.className   = 'sync-pill';
    syncEl.textContent = '💾 Локально';
    syncEl.title       = localMessage;
    profiles.forEach(profile => {
      profile.chip?.classList.add('hidden');
      profile.name.textContent = '';
      profile.name.removeAttribute('title');
      profile.avatar.removeAttribute('src');
      profile.avatar.alt = '';
      profile.avatar.classList.add('hidden');
    });
    signInButtons.forEach(button => button.classList.remove('hidden'));
    signOutButtons.forEach(button => button.classList.add('hidden'));
  }
  if (user) syncEl.title = 'Дані синхронізуються через Google та Firebase';
}

// ── 5. УТИЛІТИ ───────────────────────────────────────────────
function uid() {
  return Date.now().toString(36) + Math.random().toString(36).slice(2, 7);
}

function todayISO() {
  const now = new Date();
  const y = now.getFullYear();
  const m = String(now.getMonth() + 1).padStart(2, '0');
  const d = String(now.getDate()).padStart(2, '0');
  return `${y}-${m}-${d}`;
}

function fmtDate(iso) {
  if (!iso) return { day: '—', mon: '' };
  const [y, m, d] = iso.split('-');
  const months = ['січ','лют','бер','кві','тра','чер','лип','сер','вер','жов','лис','гру'];
  return { day: d, mon: `${months[+m - 1] || ''} '${y.slice(2)}` };
}

function readNumberInput(id, optional = false) {
  const input = document.getElementById(id);
  if (!input) return null;
  if (optional && input.value.trim() === '') return 0;
  if (!input.value.trim() || !input.validity.valid || !Number.isFinite(input.valueAsNumber)) return null;
  return input.valueAsNumber;
}

function parseDuration(str) {
  if (!str) return 0;
  str = String(str).trim();
  const safeMinutes = minutes =>
    Number.isSafeInteger(minutes) && minutes >= 0 ? minutes : null;
  if (/^\d{1,3}:\d{2}$/.test(str)) {
    const [h, m] = str.split(':').map(Number);
    return safeMinutes(h * 60 + m);
  }
  const mh = str.match(/(\d+(?:[.,]\d+)?)\s*(?:м\/г|мг)/i);
  if (mh) return safeMinutes(Math.round(parseFloat(mh[1].replace(',', '.')) * 60));
  const hm = str.match(/(\d+)\s*[гh]\s*(\d*)/i);
  if (hm) return safeMinutes(parseInt(hm[1], 10) * 60 + (parseInt(hm[2], 10) || 0));
  if (/^\d+$/.test(str)) return safeMinutes(Number(str));
  return null;
}

function fmtDuration(min) {
  if (!min) return '—';
  const h = Math.floor(min / 60);
  const m = min % 60;
  return h > 0 ? `${h} г ${m} хв` : `${m} хв`;
}

function esc(s) {
  return String(s ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function setEl(id, val) {
  const el = document.getElementById(id);
  if (el) el.textContent = val;
}

function emptyState(icon, msg) {
  return `<div class="empty-state"><div class="empty-icon">${icon}</div><div>${esc(msg)}</div></div>`;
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

// ── 6. НАВІГАЦІЯ ─────────────────────────────────────────────
function initTabs() {
  document.querySelectorAll('.tab-btn').forEach(btn => {
    btn.addEventListener('click', () => selectTab(btn.dataset.tab));
  });

  document.querySelectorAll('.sub-tab-btn').forEach(btn => {
    btn.addEventListener('click', () => {
      const group = btn.dataset.group;
      const panel = btn.dataset.panel;
      document.querySelectorAll(`.sub-tab-btn[data-group="${group}"]`).forEach(b => {
        const isActive = b.dataset.panel === panel;
        b.classList.toggle('active', isActive);
        b.setAttribute('aria-selected', String(isActive));
      });
      const prefix = group === 'gym' ? 'gym-panel-' : 'nut-panel-';
      document.querySelectorAll(`#section-${group === 'gym' ? 'gym' : 'nutrition'} .sub-panel`).forEach(p => {
        const isActive = p.id === `${prefix}${panel}`;
        p.classList.toggle('active', isActive);
        p.hidden = !isActive;
      });
    });
  });
}

function selectTab(tab) {
  const section = document.getElementById(`section-${tab}`);
  if (!section || !section.matches('#app-shell main > .section')) return;

  document.querySelectorAll('#app-shell .tab-btn').forEach(btn => {
    const isActive = btn.dataset.tab === tab;
    btn.classList.toggle('active', isActive);
    btn.setAttribute('aria-selected', String(isActive));
  });
  document.querySelectorAll('#app-shell main > .section').forEach(panel => {
    const isActive = panel === section;
    panel.classList.toggle('active', isActive);
    panel.hidden = !isActive;
  });
  document.documentElement.scrollTop = 0;
  document.body.scrollTop = 0;
  renderAll();
}

function initLandingNavigation() {
  document.querySelectorAll('[data-open-app]').forEach(button => {
    button.addEventListener('click', () => {
      document.getElementById('landing-page').classList.add('hidden');
      document.getElementById('app-shell').classList.remove('hidden');
      selectTab(button.dataset.openApp);
      window.scrollTo({ top: 0, behavior: 'smooth' });
    });
  });

  document.querySelectorAll('[data-open-landing]').forEach(link => {
    link.addEventListener('click', event => {
      event.preventDefault();
      document.getElementById('app-shell').classList.add('hidden');
      document.getElementById('landing-page').classList.remove('hidden');
      document.querySelector('.data-menu')?.removeAttribute('open');
      document.documentElement.scrollTop = 0;
      document.body.scrollTop = 0;
    });
  });
}

function renderAll() {
  renderBike();
  renderMoto();
  renderRun();
  renderSchedules();
  renderWorkouts();
  renderGymStats();
  renderNutritionSection();
  renderOverview();
}

// ── 7. ОГЛЯД (ДАШБОРД) ──────────────────────────────────────
function renderOverview() {
  const bikeKm  = db.bike.reduce((s, r) => s + (r.distance || 0), 0);
  const motoKm  = db.moto.reduce((s, r) => s + (r.distance || 0), 0);
  const runKm   = db.run.reduce((s, r) => s + (r.distance || 0), 0);
  const tonnage = db.gym.workouts.reduce((s, w) =>
    s + w.entries.reduce((ss, e) => ss + (e.tonnage || 0), 0), 0);
  const gymDays = db.gym.workouts.length;

  setEl('ov-bike-km',    bikeKm.toFixed(1));
  setEl('ov-bike-rides', db.bike.length);
  setEl('ov-moto-km',    motoKm.toFixed(1));
  setEl('ov-moto-rides', db.moto.length);
  setEl('ov-run-km',     runKm.toFixed(1));
  setEl('ov-run-count',  db.run.length);
  setEl('ov-gym-tons',   (tonnage / 1000).toFixed(1));
  setEl('ov-gym-days',   gymDays);

  // Today's nutrition summary on dashboard
  const today = todayISO();
  const todayFoods = db.foodLog.filter(f => f.date === today);
  const eaten = todayFoods.reduce((acc, f) => ({
    kcal:    acc.kcal    + (f.kcal    || 0),
    protein: acc.protein + (f.protein || 0),
    fat:     acc.fat     + (f.fat     || 0),
    carbs:   acc.carbs   + (f.carbs   || 0),
  }), { kcal: 0, protein: 0, fat: 0, carbs: 0 });

  const targets = getNutTargets();
  const pct = targets.kcal > 0 ? Math.min(999, Math.round((eaten.kcal / targets.kcal) * 100)) : 0;

  setEl('ov-nut-kcal', `${Math.round(eaten.kcal)} ккал`);
  setEl('ov-nut-pct',  `${pct}%`);
  setEl('ov-nut-sub',  db.nutrition
    ? `Ціль: ${targets.kcal} ккал · Залиш.: ${Math.max(0, targets.kcal - Math.round(eaten.kcal))}`
    : `Орієнтир: ${targets.kcal} ккал (налаштуйте в «Харчування»)`);

  const ovBars = document.getElementById('ov-nut-bars');
  if (ovBars) {
    ovBars.innerHTML = renderMacroBarsHTML(eaten, targets);
  }

  // Recent activities across all sections
  const recent = [];
  db.bike.forEach(r => recent.push({ type: 'bike', id: r.id, date: r.date, tag: 'Вело', cls: 'badge-bike', title: r.name, meta: `${r.distance} км` }));
  db.moto.forEach(r => recent.push({ type: 'moto', id: r.id, date: r.date, tag: 'Мото', cls: 'badge-moto', title: r.name, meta: `${r.distance} км` }));
  db.run.forEach(r => recent.push({ type: 'run', id: r.id, date: r.date, tag: 'Біг', cls: 'badge-run', title: r.name, meta: `${r.distance} км` }));
  db.gym.workouts.forEach(w => {
    const t = w.entries.reduce((s, e) => s + (e.tonnage || 0), 0);
    recent.push({ type: 'workout', id: w.id, date: w.date, tag: 'Силова', cls: 'badge-gym', title: w.name || w.scheduleName || 'Тренування', meta: `${Math.round(t)} кг` });
  });
  recent.sort((a, b) => (b.date || '').localeCompare(a.date || ''));

  const recEl = document.getElementById('ov-recent');
  if (recEl) {
    if (!recent.length) {
      recEl.innerHTML = `<div class="text-muted text-sm">Поки немає активностей. Додайте перший запис у потрібному розділі.</div>`;
    } else {
      recEl.innerHTML = recent.slice(0, 5).map(item => `
        <div class="activity-item">
          <span class="badge ${item.cls}">${item.tag}</span>
          <span class="activity-title">${esc(item.title)}</span>
          <span class="activity-meta num">${esc(item.meta)} · ${esc(item.date)}</span>
          <button class="btn btn-ghost btn-xs" onclick="openRecordEditor('${item.type}','${esc(item.id)}')" title="Редагувати" aria-label="Редагувати запис">✎</button>
        </div>`).join('');
    }
  }

  renderBarChart('bike-chart', db.bike, r => r.name, r => r.distance, 'км', 'var(--bike)', 5);
  renderBarChart('moto-chart', db.moto, r => r.name, r => r.distance, 'км', 'var(--moto)', 5);
  renderBarChart('run-chart', db.run, r => r.name, r => r.distance, 'км', 'var(--run)', 5);

  const exMap = {};
  db.gym.workouts.forEach(w => w.entries.forEach(e => {
    exMap[e.name] = (exMap[e.name] || 0) + (e.tonnage || 0);
  }));
  const gymRows = Object.entries(exMap)
    .sort((a, b) => b[1] - a[1])
    .slice(0, 5)
    .map(([label, val]) => ({ label, val }));
  renderBarChartRows('gym-chart', gymRows, 'кг', 'var(--gym)');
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
  if (!rows.length) {
    el.innerHTML = `<div class="text-muted text-sm">Немає даних</div>`;
    return;
  }
  const max = Math.max(...rows.map(r => r.val), 1);
  el.innerHTML = `<div class="bar-chart">${rows.map(r => `
    <div class="bar-row">
      <div class="bar-label" title="${esc(r.label)}">${esc(r.label)}</div>
      <div class="bar-track">
        <div class="bar-fill" style="width:${(r.val / max * 100).toFixed(1)}%;background:${color}"></div>
      </div>
      <div class="bar-num">${r.val % 1 ? r.val.toFixed(1) : r.val} ${unit}</div>
    </div>`).join('')}</div>`;
}

// ── 8. ВЕЛОЗАЇЗДИ ────────────────────────────────────────────
async function addBikeRecord(data) {
  const id = uid();
  db.bike.unshift({ id, ...data });
  await persist('bike', id, data);
  renderBike();
  renderOverview();
}

async function deleteBikeRecord(id) {
  db.bike = db.bike.filter(r => r.id !== id);
  await persistDel('bike', id);
  renderBike();
  renderOverview();
  toast('Велозаїзд видалено', 'info');
}

function renderBike() {
  const q   = (document.getElementById('bike-filter')?.value || '').toLowerCase();
  const sfc = document.getElementById('bike-surface-filter')?.value || '';

  const list = db.bike.filter(r => {
    const matchQ = !q || r.name.toLowerCase().includes(q) || (r.notes || '').toLowerCase().includes(q);
    const matchS = !sfc || r.surface === sfc;
    return matchQ && matchS;
  });

  const totalKm  = db.bike.reduce((s, r) => s + (r.distance || 0), 0);
  const totalMin = db.bike.reduce((s, r) => s + (r.duration || 0), 0);
  setEl('bike-stat-km',    totalKm.toFixed(1));
  setEl('bike-stat-rides', db.bike.length);
  setEl('bike-stat-time',  totalMin > 0 ? fmtDuration(totalMin) : '—');

  const box = document.getElementById('bike-list');
  if (!box) return;
  if (!list.length) {
    box.innerHTML = emptyState('🚴', q || sfc ? 'Записів за фільтром не знайдено' : 'Додайте перший велозаїзд');
    return;
  }

  box.innerHTML = list.map(r => {
    const d     = fmtDate(r.date);
    const speed = r.distance && r.duration ? (r.distance / (r.duration / 60)).toFixed(1) : null;
    return `
      <div class="record-card" style="--accent:var(--bike)">
        <div class="record-date-box">
          <div class="record-date-day num">${esc(d.day)}</div>
          <div class="record-date-mon">${esc(d.mon)}</div>
        </div>
        <div class="record-body">
          <div class="record-title">${esc(r.name)}</div>
          <div class="record-meta">
            <span class="meta-chip">📏 <strong class="num">${r.distance} км</strong></span>
            ${r.duration ? `<span class="meta-chip">⏱ <strong class="num">${fmtDuration(r.duration)}</strong></span>` : ''}
            ${speed     ? `<span class="meta-chip">⚡ <strong class="num">${speed} км/год</strong></span>` : ''}
            ${r.surface ? `<span class="badge badge-bike">${esc(r.surface)}</span>` : ''}
          </div>
          ${r.notes ? `<div class="record-note">${esc(r.notes)}</div>` : ''}
        </div>
        <div class="record-actions">
          <button class="btn btn-ghost btn-xs" onclick="openRecordEditor('bike','${esc(r.id)}')" title="Редагувати" aria-label="Редагувати велозаїзд">✎</button>
          <button class="btn btn-danger btn-xs" onclick="deleteBikeRecord('${esc(r.id)}')" title="Видалити" aria-label="Видалити велозаїзд">✕</button>
        </div>
      </div>`;
  }).join('');
}

function bindRouteNameManualGuard(inputId) {
  const input = document.getElementById(inputId);
  if (!input || input.dataset.guardBound) return;
  input.dataset.guardBound = 'true';
  input.addEventListener('input', () => {
    const val = input.value.trim();
    if (!val) {
      delete input.dataset.manualEdit;
      delete input.dataset.autoRouteName;
    } else if (val !== (input.dataset.autoRouteName || '')) {
      input.dataset.manualEdit = 'true';
    }
  });
}

function resetRouteNameGuard(inputId, pointsInputId) {
  const input = document.getElementById(inputId);
  if (input) {
    delete input.dataset.manualEdit;
    delete input.dataset.autoRouteName;
  }
  const pointsInput = document.getElementById(pointsInputId);
  if (pointsInput) pointsInput.value = '[]';
}

function initBikeForm() {
  const form = document.getElementById('bike-form');
  if (!form) return;
  document.getElementById('bike-date').value = todayISO();
  bindRouteNameManualGuard('bike-name');

  form.addEventListener('submit', async e => {
    e.preventDefault();
    const date     = document.getElementById('bike-date').value;
    const surface  = document.getElementById('bike-surface').value;
    const name     = document.getElementById('bike-name').value.trim();
    const distance = readNumberInput('bike-distance');
    const durationRaw = document.getElementById('bike-duration').value;
    const duration = parseDuration(durationRaw);
    const notes    = document.getElementById('bike-notes').value.trim();

    if (!date || !name || distance === null || distance <= 0 || duration === null) {
      toast("Перевірте дату, маршрут, дистанцію та тривалість", 'error');
      return;
    }
    const routePoints = readRoutePoints('bike-route-points');
    await addBikeRecord({ date, name, distance, duration, surface, notes, routePoints });
    toast(`Велозаїзд «${name}» додано`, 'success');
    form.reset();
    document.getElementById('bike-date').value = todayISO();
    resetRouteNameGuard('bike-name', 'bike-route-points');
  });

  document.getElementById('bike-filter')?.addEventListener('input', renderBike);
  document.getElementById('bike-surface-filter')?.addEventListener('change', renderBike);
}

// ── 9. МОТОЗАЇЗДИ ────────────────────────────────────────────
async function addMotoRecord(data) {
  const id = uid();
  db.moto.unshift({ id, ...data });
  await persist('moto', id, data);
  renderMoto();
  renderOverview();
}

async function deleteMotoRecord(id) {
  db.moto = db.moto.filter(r => r.id !== id);
  await persistDel('moto', id);
  renderMoto();
  renderOverview();
  toast('Мотозаїзд видалено', 'info');
}

function renderMoto() {
  const q    = (document.getElementById('moto-filter')?.value || '').toLowerCase();
  const list = db.moto.filter(r =>
    !q || r.name.toLowerCase().includes(q) || (r.notes || '').toLowerCase().includes(q));

  const totalKm  = db.moto.reduce((s, r) => s + (r.distance || 0), 0);
  const totalMin = db.moto.reduce((s, r) => s + (r.duration || 0), 0);
  setEl('moto-stat-km',    totalKm.toFixed(1));
  setEl('moto-stat-rides', db.moto.length);
  setEl('moto-stat-time',  totalMin > 0 ? fmtDuration(totalMin) : '—');

  const box = document.getElementById('moto-list');
  if (!box) return;
  if (!list.length) {
    box.innerHTML = emptyState('🏍', q ? 'Записів за фільтром не знайдено' : 'Додайте перший мотозаїзд');
    return;
  }

  box.innerHTML = list.map(r => {
    const d     = fmtDate(r.date);
    const speed = r.distance && r.duration ? (r.distance / (r.duration / 60)).toFixed(1) : null;
    const durTxt = r.durationLabel || (r.duration ? fmtDuration(r.duration) : '');
    return `
      <div class="record-card" style="--accent:var(--moto)">
        <div class="record-date-box">
          <div class="record-date-day num">${esc(d.day)}</div>
          <div class="record-date-mon">${esc(d.mon)}</div>
        </div>
        <div class="record-body">
          <div class="record-title">${esc(r.name)}</div>
          <div class="record-meta">
            <span class="meta-chip">📏 <strong class="num">${r.distance} км</strong></span>
            ${durTxt ? `<span class="meta-chip">⏱ <strong class="num">${esc(durTxt)}</strong></span>` : ''}
            ${speed  ? `<span class="meta-chip">⚡ <strong class="num">${speed} км/год</strong></span>` : ''}
          </div>
          ${r.notes ? `<div class="record-note">${esc(r.notes)}</div>` : ''}
        </div>
        <div class="record-actions">
          <button class="btn btn-ghost btn-xs" onclick="openRecordEditor('moto','${esc(r.id)}')" title="Редагувати" aria-label="Редагувати мотозаїзд">✎</button>
          <button class="btn btn-danger btn-xs" onclick="deleteMotoRecord('${esc(r.id)}')" title="Видалити" aria-label="Видалити мотозаїзд">✕</button>
        </div>
      </div>`;
  }).join('');
}

function initMotoForm() {
  const form = document.getElementById('moto-form');
  if (!form) return;
  document.getElementById('moto-date').value = todayISO();
  bindRouteNameManualGuard('moto-name');

  form.addEventListener('submit', async e => {
    e.preventDefault();
    const date        = document.getElementById('moto-date').value;
    const name        = document.getElementById('moto-name').value.trim();
    const distance    = readNumberInput('moto-distance');
    const durationRaw = document.getElementById('moto-duration').value.trim();
    const duration    = parseDuration(durationRaw);
    const notes       = document.getElementById('moto-notes').value.trim();

    if (!date || !name || distance === null || distance <= 0 || duration === null) {
      toast("Перевірте дату, маршрут, дистанцію та тривалість", 'error');
      return;
    }
    const durationLabel = /м\/?г/i.test(durationRaw) ? durationRaw : '';
    const routePoints = readRoutePoints('moto-route-points');
    await addMotoRecord({ date, name, distance, duration, durationLabel, notes, routePoints });
    toast(`Мотозаїзд «${name}» додано`, 'success');
    form.reset();
    document.getElementById('moto-date').value = todayISO();
    resetRouteNameGuard('moto-name', 'moto-route-points');
  });

  document.getElementById('moto-filter')?.addEventListener('input', renderMoto);
}

// ── 9a. БІГ ─────────────────────────────────────────────────
async function addRunRecord(data) {
  const id = uid();
  db.run.unshift({ id, ...data });
  await persist('run', id, data);
  renderRun();
  renderOverview();
}

async function deleteRunRecord(id) {
  db.run = db.run.filter(record => record.id !== id);
  await persistDel('run', id);
  renderRun();
  renderOverview();
  toast('Пробіжку видалено', 'info');
}

function renderRun() {
  const query = (document.getElementById('run-filter')?.value || '').toLowerCase();
  const list = db.run.filter(record =>
    !query || record.name.toLowerCase().includes(query) || (record.notes || '').toLowerCase().includes(query));
  const totalKm = db.run.reduce((sum, record) => sum + (record.distance || 0), 0);
  const totalMin = db.run.reduce((sum, record) => sum + (record.duration || 0), 0);
  setEl('run-stat-km', totalKm.toFixed(1));
  setEl('run-stat-count', db.run.length);
  setEl('run-stat-time', totalMin > 0 ? fmtDuration(totalMin) : '—');

  const box = document.getElementById('run-list');
  if (!box) return;
  if (!list.length) {
    box.innerHTML = emptyState('🏃', query ? 'Записів за фільтром не знайдено' : 'Додайте першу пробіжку');
    return;
  }

  box.innerHTML = list.map(record => {
    const date = fmtDate(record.date);
    const pace = record.distance && record.duration
      ? (() => {
          const seconds = Math.round(record.duration * 60 / record.distance);
          return `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, '0')} хв/км`;
        })()
      : '';
    return `
      <div class="record-card" style="--accent:var(--run)">
        <div class="record-date-box">
          <div class="record-date-day num">${esc(date.day)}</div>
          <div class="record-date-mon">${esc(date.mon)}</div>
        </div>
        <div class="record-body">
          <div class="record-title">${esc(record.name)}</div>
          <div class="record-meta">
            <span class="meta-chip">📏 <strong class="num">${record.distance} км</strong></span>
            ${record.duration ? `<span class="meta-chip">⏱ <strong class="num">${fmtDuration(record.duration)}</strong></span>` : ''}
            ${pace ? `<span class="meta-chip">⚡ <strong class="num">${pace}</strong></span>` : ''}
          </div>
          ${record.notes ? `<div class="record-note">${esc(record.notes)}</div>` : ''}
        </div>
        <div class="record-actions">
          <button class="btn btn-ghost btn-xs" onclick="openRecordEditor('run','${esc(record.id)}')" title="Редагувати" aria-label="Редагувати пробіжку">✎</button>
          <button class="btn btn-danger btn-xs" onclick="deleteRunRecord('${esc(record.id)}')" title="Видалити" aria-label="Видалити пробіжку">✕</button>
        </div>
      </div>`;
  }).join('');
}

function initRunForm() {
  const form = document.getElementById('run-form');
  if (!form) return;
  document.getElementById('run-date').value = todayISO();
  bindRouteNameManualGuard('run-name');

  form.addEventListener('submit', async event => {
    event.preventDefault();
    const date = document.getElementById('run-date').value;
    const name = document.getElementById('run-name').value.trim();
    const distance = readNumberInput('run-distance');
    const durationRaw = document.getElementById('run-duration').value.trim();
    const duration = parseDuration(durationRaw);
    const notes = document.getElementById('run-notes').value.trim();
    if (!date || !name || distance === null || distance <= 0 || duration === null) {
      toast('Перевірте дату, маршрут, дистанцію та тривалість', 'error');
      return;
    }

    await addRunRecord({
      date, name, distance, duration, notes,
      routePoints: readRoutePoints('run-route-points'),
    });
    toast(`Пробіжку «${name}» додано`, 'success');
    form.reset();
    document.getElementById('run-date').value = todayISO();
    resetRouteNameGuard('run-name', 'run-route-points');
  });
  document.getElementById('run-filter')?.addEventListener('input', renderRun);
}

// ── Route picker shared by bike, moto and running ────────────
function readRoutePoints(inputId) {
  const raw = document.getElementById(inputId)?.value || '[]';
  try {
    const points = JSON.parse(raw);
    if (!Array.isArray(points)) return [];
    return points.filter(point => point && typeof point === 'object' &&
      Number.isFinite(point.lat) && Number.isFinite(point.lng) &&
      point.lat >= -90 && point.lat <= 90 && point.lng >= -180 && point.lng <= 180
    ).map(point => ({ lat: point.lat, lng: point.lng }));
  } catch {
    return [];
  }
}

function routeDistanceKm(points) {
  const radians = degrees => degrees * Math.PI / 180;
  return points.slice(1).reduce((total, point, index) => {
    const previous = points[index];
    const dLat = radians(point.lat - previous.lat);
    const dLng = radians(point.lng - previous.lng);
    const rawA = Math.sin(dLat / 2) ** 2 +
      Math.cos(radians(previous.lat)) * Math.cos(radians(point.lat)) * Math.sin(dLng / 2) ** 2;
    const a = Math.max(0, Math.min(1, rawA));
    return total + 6371.0088 * 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
  }, 0);
}

function ensureLeaflet() {
  if (window.L) return Promise.resolve(true);
  if (leafletPromise) return leafletPromise;
  leafletPromise = new Promise(resolve => {
    if (!document.querySelector('link[data-route-leaflet]')) {
      const stylesheet = document.createElement('link');
      stylesheet.rel = 'stylesheet';
      stylesheet.href = 'https://unpkg.com/leaflet@1.9.4/dist/leaflet.css';
      stylesheet.dataset.routeLeaflet = 'true';
      document.head.appendChild(stylesheet);
    }

    const script = document.createElement('script');
    script.src = 'https://unpkg.com/leaflet@1.9.4/dist/leaflet.js';
    script.async = true;
    let settled = false;
    const finish = available => {
      if (settled) return;
      settled = true;
      clearTimeout(timeout);
      resolve(available);
    };
    const timeout = setTimeout(() => finish(Boolean(window.L)), 8000);
    script.onload = () => finish(Boolean(window.L));
    script.onerror = () => finish(false);
    document.head.appendChild(script);
  });
  return leafletPromise;
}

async function openRoutePicker(distanceInputId, pointsInputId, profile) {
  const distanceInput = document.getElementById(distanceInputId);
  const pointsInput = document.getElementById(pointsInputId);
  if (!distanceInput || !pointsInput || !['bike', 'moto', 'run'].includes(profile)) {
    toast('Не вдалося відкрити вибір маршруту', 'error');
    return;
  }

  cancelRouteRequest();
  routePickerContext = { distanceInputId, pointsInputId, profile };
  routePoints = readRoutePoints(pointsInputId);
  routeGeometry = null;
  routedDistanceKm = null;
  document.getElementById('route-modal').classList.remove('hidden');
  document.body.classList.add('modal-open');
  updateRouteDisplay();

  const hasLeaflet = await ensureLeaflet();
  if (document.getElementById('route-modal').classList.contains('hidden')) return;
  if (hasLeaflet) {
    initLeafletRouteMap();
  } else {
    leafletPromise = null;
    renderFallbackRouteMap();
    setRouteStatus('Офлайн-карта активна; прокладання дороги спробує під’єднатися до сервісу.');
  }
  updateRouteDisplay();
  if (routePoints.length >= 2) scheduleRouteRequest();
}

function initLeafletRouteMap() {
  const container = document.getElementById('route-map');
  if (!container || !window.L) return;
  if (routeMap) routeMap.remove();
  container.replaceChildren();

  routeMap = window.L.map(container, { zoomControl: true });
  window.L.tileLayer('https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png', {
    maxZoom: 19,
    attribution: '&copy; OpenStreetMap contributors',
  }).addTo(routeMap);
  routeLineLayer = window.L.polyline([], {
    color: getComputedStyle(document.documentElement).getPropertyValue(`--${routePickerContext.profile}`).trim(),
    weight: 5,
    opacity: .9,
  }).addTo(routeMap);
  routeMarkerLayer = window.L.layerGroup().addTo(routeMap);
  routeMap.on('click', event => addRoutePoint(event.latlng.lat, event.latlng.lng));

  if (routePoints.length) {
    const bounds = window.L.latLngBounds(routePoints.map(point => [point.lat, point.lng]));
    if (routePoints.length > 1) routeMap.fitBounds(bounds.pad(.18));
    else routeMap.setView(bounds.getCenter(), 14);
  } else {
    routeMap.setView([50.4501, 30.5234], 12);
  }
  renderLeafletRoute();
  setTimeout(() => routeMap?.invalidateSize(), 100);
}

function routeBounds() {
  if (!routePoints.length) {
    return { minLat: 50.35, maxLat: 50.55, minLng: 30.40, maxLng: 30.65 };
  }
  const latitudes = routePoints.map(point => point.lat);
  const longitudes = routePoints.map(point => point.lng);
  const centerLat = (Math.min(...latitudes) + Math.max(...latitudes)) / 2;
  const centerLng = (Math.min(...longitudes) + Math.max(...longitudes)) / 2;
  const latSpan = Math.max(.06, (Math.max(...latitudes) - Math.min(...latitudes)) * 1.5);
  const lngSpan = Math.max(.09, (Math.max(...longitudes) - Math.min(...longitudes)) * 1.5);
  return {
    minLat: centerLat - latSpan / 2,
    maxLat: centerLat + latSpan / 2,
    minLng: centerLng - lngSpan / 2,
    maxLng: centerLng + lngSpan / 2,
  };
}

function renderFallbackRouteMap() {
  const container = document.getElementById('route-map');
  if (!container) return;
  const bounds = routeBounds();
  const project = point => ({
    x: (point.lng - bounds.minLng) / (bounds.maxLng - bounds.minLng) * 1000,
    y: (bounds.maxLat - point.lat) / (bounds.maxLat - bounds.minLat) * 500,
  });
  const shownLine = routeGeometry?.length
    ? routeGeometry.map(point => project(point))
    : routePoints.map(point => project(point));
  const path = shownLine.map(point => `${point.x},${point.y}`).join(' ');
  const markers = routePoints.map((point, index) => {
    const position = project(point);
    return `<g data-route-marker="true">
      <circle cx="${position.x}" cy="${position.y}" r="15" fill="#0b0d14" stroke="var(--${routePickerContext.profile})" stroke-width="3"></circle>
      <text x="${position.x}" y="${position.y + 5}" text-anchor="middle" fill="#f1f5f9" font-size="13" font-weight="700">${index + 1}</text>
    </g>`;
  }).join('');
  container.innerHTML = `
    <div class="route-fallback-wrap">
      <svg class="route-fallback" viewBox="0 0 1000 500" preserveAspectRatio="none" role="img" aria-label="Офлайн-схема маршруту">
        <polyline points="${path}" fill="none" stroke="var(--${routePickerContext.profile})" stroke-width="5" stroke-linecap="round" stroke-linejoin="round"></polyline>
        ${markers}
      </svg>
      <span class="route-fallback-label">Офлайн-схема · натискайте, щоб додати точки</span>
    </div>`;
  container.querySelector('.route-fallback').addEventListener('click', event => {
    if (event.target.closest('[data-route-marker]')) return;
    const rect = event.currentTarget.getBoundingClientRect();
    const x = Math.max(0, Math.min(1, (event.clientX - rect.left) / rect.width));
    const y = Math.max(0, Math.min(1, (event.clientY - rect.top) / rect.height));
    addRoutePoint(
      bounds.maxLat - y * (bounds.maxLat - bounds.minLat),
      bounds.minLng + x * (bounds.maxLng - bounds.minLng)
    );
  });
}

function renderLeafletRoute() {
  if (!routeMap || !routeLineLayer || !routeMarkerLayer) return;
  routeMarkerLayer.clearLayers();
  const line = routeGeometry?.length
    ? routeGeometry.map(point => [point.lat, point.lng])
    : routePoints.map(point => [point.lat, point.lng]);
  routeLineLayer.setLatLngs(line);

  routePoints.forEach((point, index) => {
    const icon = window.L.divIcon({
      className: 'route-waypoint-icon',
      html: `<span>${index + 1}</span>`,
      iconSize: [30, 30],
      iconAnchor: [15, 15],
    });
    const marker = window.L.marker([point.lat, point.lng], { icon, draggable: true });
    marker.on('dragend', event => {
      const location = event.target.getLatLng();
      routePoints[index] = { lat: location.lat, lng: location.lng };
      routeGeometry = null;
      routedDistanceKm = null;
      updateRouteDisplay();
      scheduleRouteRequest();
    });
    marker.addTo(routeMarkerLayer);
  });
}

function addRoutePoint(lat, lng) {
  if (!Number.isFinite(lat) || !Number.isFinite(lng)) return;
  routePoints.push({ lat, lng });
  routeGeometry = null;
  routedDistanceKm = null;
  updateRouteDisplay();
  scheduleRouteRequest();
}

function undoRoutePoint() {
  if (!routePoints.length) return;
  routePoints.pop();
  routeGeometry = null;
  routedDistanceKm = null;
  cancelRouteRequest();
  updateRouteDisplay();
  if (routePoints.length >= 2) scheduleRouteRequest();
}

function clearRoutePoints() {
  routePoints = [];
  routeGeometry = null;
  routedDistanceKm = null;
  cancelRouteRequest();
  updateRouteDisplay();
  setRouteStatus('Додайте щонайменше дві точки.');
}

function updateRouteDisplay() {
  const distance = routedDistanceKm ?? routeDistanceKm(routePoints);
  const distanceLabel = document.getElementById('route-distance-label');
  const saveButton = document.getElementById('route-save-button');
  if (distanceLabel) distanceLabel.textContent = `${distance.toFixed(2)} км`;
  if (saveButton) saveButton.disabled = routePoints.length < 2 || !Number.isFinite(distance) || distance <= 0;
  if (routeMap) renderLeafletRoute();
  else if (!document.getElementById('route-modal').classList.contains('hidden')) renderFallbackRouteMap();
}

function setRouteStatus(message) {
  const status = document.getElementById('route-status');
  if (status) status.textContent = message;
}

function cancelRouteRequest() {
  clearTimeout(routeRequestTimer);
  routeRequestTimer = null;
  if (routeRequestController) routeRequestController.abort();
  routeRequestController = null;
  routeRequestSequence += 1;
}

function scheduleRouteRequest() {
  cancelRouteRequest();
  if (routePoints.length < 2) {
    setRouteStatus('Додайте ще одну точку, щоб прокласти маршрут.');
    return;
  }
  routeRequestTimer = setTimeout(requestRoutedDistance, 450);
  setRouteStatus('Показана пряма лінія; прокладаємо маршрут дорогою…');
}

async function requestRoutedDistance() {
  if (!routePickerContext || routePoints.length < 2) return;
  const requestId = routeRequestSequence;
  const profileName = { bike: 'велосипедний', moto: 'автомобільний', run: 'пішохідний' }[routePickerContext.profile];
  const routerProfile = { bike: 'bike', moto: 'car', run: 'foot' }[routePickerContext.profile];
  const coordinates = routePoints.map(point => `${point.lng},${point.lat}`).join(';');
  const controller = new AbortController();
  routeRequestController = controller;
  const timeout = setTimeout(() => controller.abort(), 9000);
  try {
    const response = await fetch(
      `https://routing.openstreetmap.de/routed-${routerProfile}/route/v1/driving/${coordinates}?overview=full&geometries=geojson&steps=false`,
      { signal: controller.signal, headers: { Accept: 'application/json' } }
    );
    if (!response.ok) throw new Error(`HTTP ${response.status}`);
    const result = await response.json();
    const route = result.routes?.[0];
    if (!route || !Number.isFinite(route.distance) || !Array.isArray(route.geometry?.coordinates)) {
      throw new Error('Маршрут не знайдено');
    }
    if (requestId !== routeRequestSequence) return;
    routeGeometry = route.geometry.coordinates.map(([lng, lat]) => ({ lat, lng }));
    routedDistanceKm = route.distance / 1000;
    const distanceLabel = document.getElementById('route-distance-label');
    if (distanceLabel) distanceLabel.textContent = `${routedDistanceKm.toFixed(2)} км`;
    if (routeMap) renderLeafletRoute();
    else renderFallbackRouteMap();
    setRouteStatus(`Прокладено маршрут (${profileName}).`);
  } catch {
    if (requestId !== routeRequestSequence) return;
    routeGeometry = null;
    routedDistanceKm = null;
    updateRouteDisplay();
    setRouteStatus('Сервіс маршрутизації недоступний; відстань підрахована по прямій лінії.');
  } finally {
    clearTimeout(timeout);
    if (routeRequestController === controller) routeRequestController = null;
  }
}

async function reverseGeocodePoint(point) {
  if (!point || !Number.isFinite(point.lat) || !Number.isFinite(point.lng)) return null;
  const key = `${point.lat.toFixed(4)},${point.lng.toFixed(4)}`;
  if (routeGeocodeCache.has(key)) return routeGeocodeCache.get(key);

  const req = (async () => {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 4500);
    try {
      const url = `https://nominatim.openstreetmap.org/reverse?format=jsonv2&lat=${encodeURIComponent(point.lat)}&lon=${encodeURIComponent(point.lng)}&zoom=18&addressdetails=1&accept-language=uk`;
      const res = await fetch(url, {
        signal: controller.signal,
        headers: { Accept: 'application/json' },
      });
      if (!res.ok) return null;
      return await res.json();
    } catch {
      return null;
    } finally {
      clearTimeout(timer);
    }
  })();

  routeGeocodeCache.set(key, req);
  return req;
}

function formatEndpointLabel(geo) {
  if (!geo || typeof geo !== 'object') return '';
  const addr = geo.address || {};
  const street = addr.road || addr.pedestrian || addr.footway || addr.cycleway || addr.path || addr.square || '';
  const house = addr.house_number || '';
  if (street && house) return `${street}, ${house}`;
  if (street) return street;
  const fallback = geo.name || addr.park || addr.suburb || addr.neighbourhood || addr.quarter || addr.city_district || addr.city || addr.town || addr.village || '';
  return String(fallback).trim();
}

function extractLandmarkLabel(geo, excludeSet) {
  if (!geo || typeof geo !== 'object') return '';
  const addr = geo.address || {};
  const notableCats = new Set(['leisure', 'tourism', 'historic', 'natural']);
  const notableTypes = new Set([
    'park', 'garden', 'nature_reserve', 'square', 'monument', 'memorial',
    'attraction', 'museum', 'viewpoint', 'artwork', 'stadium', 'fountain',
    'theatre', 'arts_centre', 'castle', 'ruins', 'peak', 'beach',
  ]);

  let candidate = addr.park || addr.garden || addr.square || addr.monument || addr.memorial || addr.attraction || '';
  if (!candidate && (notableCats.has(geo.category) || notableTypes.has(geo.addresstype) || notableTypes.has(geo.type))) {
    candidate = geo.name || '';
  }
  candidate = String(candidate || '').trim();
  if (!candidate || /^\d+$/.test(candidate)) return '';
  if (excludeSet.has(candidate.toLowerCase())) return '';
  return candidate;
}

function sampleIntermediatePoints(points) {
  if (!Array.isArray(points) || points.length <= 2) return [];
  const inner = points.slice(1, -1);
  if (inner.length <= 3) return inner;
  const idxs = [...new Set([0, Math.floor((inner.length - 1) / 2), inner.length - 1])];
  return idxs.map(i => inner[i]);
}

function pickPseudoRandomLandmarks(landmarks, seedPoint) {
  if (landmarks.length <= 2) return landmarks;
  const seed = Math.abs(Math.round((seedPoint.lat + seedPoint.lng) * 10000));
  const count = (seed % 2) + 1; // 1 or 2 landmarks
  const picked = [];
  const pool = landmarks.slice();
  let idx = seed % pool.length;
  while (picked.length < count && pool.length) {
    picked.push(pool.splice(idx % pool.length, 1)[0]);
    idx += 1;
  }
  return picked;
}

async function buildRouteDescription(points) {
  if (!Array.isArray(points) || points.length < 2) return null;
  const startPoint = points[0];
  const endPoint = points[points.length - 1];
  const midPoints = sampleIntermediatePoints(points);

  const [startGeo, endGeo, ...midGeos] = await Promise.all([
    reverseGeocodePoint(startPoint),
    reverseGeocodePoint(endPoint),
    ...midPoints.map(p => reverseGeocodePoint(p)),
  ]);

  const startLabel = formatEndpointLabel(startGeo);
  const endLabel = formatEndpointLabel(endGeo);
  if (!startLabel && !endLabel) return null;

  const exclude = new Set([startLabel, endLabel].filter(Boolean).map(s => s.toLowerCase()));
  const rawLandmarks = [];
  midGeos.forEach(geo => {
    const lm = extractLandmarkLabel(geo, exclude);
    if (lm && !rawLandmarks.some(x => x.toLowerCase() === lm.toLowerCase())) {
      rawLandmarks.push(lm);
    }
  });

  const chosenLandmarks = pickPseudoRandomLandmarks(rawLandmarks, startPoint);
  if (startLabel && endLabel) {
    if (chosenLandmarks.length) {
      return `${startLabel} — ${chosenLandmarks.join(' — ')} — ${endLabel}`;
    }
    if (startLabel.toLowerCase() === endLabel.toLowerCase()) {
      return `${startLabel} (кільце)`;
    }
    return `${startLabel} — ${endLabel}`;
  }
  return startLabel || endLabel || null;
}

function applyRouteDistance() {
  if (!routePickerContext || routePoints.length < 2) return;
  const distance = routedDistanceKm ?? routeDistanceKm(routePoints);
  if (!Number.isFinite(distance) || distance <= 0) {
    toast('Додайте коректні точки маршруту', 'error');
    return;
  }
  const distanceInput = document.getElementById(routePickerContext.distanceInputId);
  const pointsInput = document.getElementById(routePickerContext.pointsInputId);
  const nameInput = document.getElementById(`${routePickerContext.profile}-name`);
  if (!distanceInput || !pointsInput) {
    toast('Поле дистанції більше недоступне', 'error');
    closeRoutePicker();
    return;
  }
  distanceInput.value = distance.toFixed(2);
  pointsInput.value = JSON.stringify(routePoints);
  distanceInput.dispatchEvent(new Event('input', { bubbles: true }));

  const pointsSnapshot = routePoints.map(p => ({ lat: p.lat, lng: p.lng }));
  const seq = ++routeNameRequestSeq;
  if (nameInput && nameInput.dataset.manualEdit !== 'true') {
    buildRouteDescription(pointsSnapshot).then(desc => {
      if (!desc || seq !== routeNameRequestSeq) return;
      if (nameInput.dataset.manualEdit === 'true') return;
      nameInput.value = desc;
      nameInput.dataset.autoRouteName = desc;
    }).catch(() => {});
  }

  closeRoutePicker();
}

function closeRoutePicker() {
  const modal = document.getElementById('route-modal');
  if (!modal || modal.classList.contains('hidden')) return;
  modal.classList.add('hidden');
  cancelRouteRequest();
  if (routeMap) routeMap.remove();
  routeMap = null;
  routeLineLayer = null;
  routeMarkerLayer = null;
  routePickerContext = null;
  routedDistanceKm = null;
  if (document.querySelector('.modal-overlay:not(.hidden)')) document.body.classList.add('modal-open');
  else document.body.classList.remove('modal-open');
}

function initRoutePicker() {
  document.getElementById('route-modal')?.addEventListener('click', event => {
    if (event.target === event.currentTarget) closeRoutePicker();
  });
  document.addEventListener('keydown', event => {
    if (event.key === 'Escape' && !document.getElementById('route-modal').classList.contains('hidden')) {
      closeRoutePicker();
    }
  });
}

// ── 10. СИЛОВІ — КОНСТРУКТОР ГРАФІКА ТА ІСТОРІЯ ──────────────
function openGymDialog({ mode, title, message, value = '', label = 'Назва', confirmLabel, danger = false }) {
  if (gymDialogResolve) closeGymDialog(null);
  return new Promise(resolve => {
    const modal = document.getElementById('gym-dialog-modal');
    const inputGroup = document.getElementById('gym-dialog-input-group');
    const input = document.getElementById('gym-dialog-input');
    const confirmButton = document.getElementById('gym-dialog-confirm');
    gymDialogResolve = resolve;
    gymDialogMode = mode;
    gymDialogReturnFocus = document.activeElement;

    document.getElementById('gym-dialog-title').textContent = title;
    document.getElementById('gym-dialog-message').textContent = message;
    document.getElementById('gym-dialog-input-label').textContent = label;
    input.value = value;
    inputGroup.classList.toggle('hidden', mode !== 'text');
    confirmButton.textContent = confirmLabel;
    confirmButton.className = danger ? 'btn btn-danger' : 'btn btn-gym';

    modal.classList.remove('hidden');
    document.body.classList.add('modal-open');
    document.addEventListener('keydown', handleGymDialogKeydown);
    if (mode === 'text') {
      input.focus();
      input.select();
    } else {
      document.getElementById('gym-dialog-cancel').focus();
    }
  });
}

function openGymTextDialog(options) {
  return openGymDialog({ ...options, mode: 'text' });
}

function openGymConfirmDialog(options) {
  return openGymDialog({ ...options, mode: 'confirm', danger: true });
}

function submitGymDialog(event) {
  event.preventDefault();
  closeGymDialog(gymDialogMode === 'text'
    ? document.getElementById('gym-dialog-input').value
    : true);
}

function closeGymDialog(result = null) {
  const modal = document.getElementById('gym-dialog-modal');
  modal?.classList.add('hidden');
  document.removeEventListener('keydown', handleGymDialogKeydown);
  if (!document.querySelector('.modal-overlay:not(.hidden)')) {
    document.body.classList.remove('modal-open');
  }
  const resolve = gymDialogResolve;
  const returnFocus = gymDialogReturnFocus;
  gymDialogResolve = null;
  gymDialogMode = null;
  gymDialogReturnFocus = null;
  if (returnFocus?.isConnected) returnFocus.focus();
  resolve?.(result);
}

function handleGymDialogKeydown(event) {
  if (event.key !== 'Escape') return;
  event.preventDefault();
  closeGymDialog(null);
}

function initGymDialog() {
  document.getElementById('gym-dialog-modal')?.addEventListener('click', event => {
    if (event.target === event.currentTarget) closeGymDialog(null);
  });
}

async function openAddScheduleModal() {
  const name = await openGymTextDialog({
    title: 'Новий тренувальний день',
    message: 'Вкажіть назву для нового дня графіка.',
    label: 'Назва дня',
    confirmLabel: 'Додати',
  });
  if (!name?.trim()) return;
  await createSchedule(name.trim());
}

async function createSchedule(name) {
  const id = uid();
  db.gym.schedules.push({ id, name, exercises: [] });
  await persist('gym_schedules', id, { name, exercises: [] });
  renderSchedules();
  toast(`День «${name}» створено`, 'success');
}

async function renameSchedule(id) {
  const sched = db.gym.schedules.find(s => s.id === id);
  if (!sched) return;
  const name = await openGymTextDialog({
    title: 'Перейменувати тренувальний день',
    message: 'Введіть нову назву для дня графіка.',
    value: sched.name,
    label: 'Назва дня',
    confirmLabel: 'Зберегти',
  });
  if (!name?.trim() || name.trim() === sched.name) return;
  sched.name = name.trim();
  await persist('gym_schedules', id, { name: sched.name, exercises: sched.exercises });
  renderSchedules();
}

async function deleteSchedule(id) {
  const sched = db.gym.schedules.find(s => s.id === id);
  if (!sched) return;
  const confirmed = await openGymConfirmDialog({
    title: 'Видалити тренувальний день?',
    message: `Шаблон «${sched.name}» і його вправи буде видалено.`,
    confirmLabel: 'Видалити',
  });
  if (!confirmed) return;
  db.gym.schedules = db.gym.schedules.filter(s => s.id !== id);
  await persistDel('gym_schedules', id);
  renderSchedules();
  toast('Шаблон дня видалено', 'info');
}

function handleAddExToSchedule(e, scheduleId) {
  e.preventDefault();
  const inputs       = e.target.querySelectorAll('input');
  const name         = inputs[0].value.trim();
  const targetSets   = parseInt(inputs[1].value, 10);
  const targetReps   = parseInt(inputs[2].value, 10);
  const targetWeight = parseFloat(inputs[3].value);
  if (!name || !inputs[1].value || !inputs[2].value || !inputs[3].value ||
      ![inputs[1], inputs[2], inputs[3]].every(input => input.validity.valid && Number.isFinite(input.valueAsNumber)) ||
      targetSets < 1 || targetReps < 1 || targetWeight < 0) {
    toast('Заповніть назву, підходи, повторення та вагу', 'error');
    return;
  }
  addExToSchedule(scheduleId, { name, targetSets, targetReps, targetWeight });
  e.target.reset();
}

async function addExToSchedule(scheduleId, ex) {
  const sched = db.gym.schedules.find(s => s.id === scheduleId);
  if (!sched) return;
  sched.exercises.push({ id: uid(), ...ex });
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
  const box = document.getElementById('schedules-list');
  if (!box) return;
  if (!db.gym.schedules.length) {
    box.innerHTML = emptyState('📅', 'Створіть перший день графіка тренувань');
    return;
  }

  box.innerHTML = db.gym.schedules.map(s => `
    <div class="schedule-card">
      <div class="schedule-header">
        <div class="schedule-name">🏋️ ${esc(s.name)}</div>
        <div class="schedule-actions">
          <button class="btn btn-gym btn-xs" onclick="openWorkoutModal('${esc(s.id)}')">▶ Почати</button>
          <button class="btn btn-ghost btn-xs" onclick="renameSchedule('${esc(s.id)}')" title="Перейменувати">✎</button>
          <button class="btn btn-danger btn-xs" onclick="deleteSchedule('${esc(s.id)}')" title="Видалити">✕</button>
        </div>
      </div>

      ${s.exercises.length ? `
        <div class="ex-table-wrap">
          <table class="ex-table">
            <thead><tr><th>Вправа</th><th>Підх.</th><th>Повт.</th><th>Вага</th><th></th></tr></thead>
            <tbody>
              ${s.exercises.map(e => `
                <tr>
                  <td>${esc(e.name)}</td>
                  <td class="num">${e.targetSets}</td>
                  <td class="num">${e.targetReps}</td>
                  <td class="num">${e.targetWeight} кг</td>
                  <td>
                    <div class="schedule-ex-actions">
                      <button class="btn btn-ghost btn-xs" onclick="openRecordEditor('schedule-exercise','${esc(e.id)}','${esc(s.id)}')" title="Редагувати вправу" aria-label="Редагувати вправу">✎</button>
                      <button class="btn btn-danger btn-xs" onclick="removeExFromSchedule('${esc(s.id)}','${esc(e.id)}')" title="Видалити вправу" aria-label="Видалити вправу">✕</button>
                    </div>
                  </td>
                </tr>`).join('')}
            </tbody>
          </table>
        </div>` : `<div class="text-sm text-muted">Додайте вправи до цього дня нижче</div>`}

      <form class="add-ex-form" onsubmit="handleAddExToSchedule(event, '${esc(s.id)}')">
        <div class="ex-name-col">
          <span class="mini-label">Вправа</span>
          <input type="text" placeholder="Жим лежачи" style="--focus-color:var(--gym)" required />
        </div>
        <div>
          <span class="mini-label">Підх.</span>
          <input type="number" placeholder="4" min="1" style="--focus-color:var(--gym)" required />
        </div>
        <div>
          <span class="mini-label">Повт.</span>
          <input type="number" placeholder="8" min="1" style="--focus-color:var(--gym)" required />
        </div>
        <div>
          <span class="mini-label">Вага, кг</span>
          <input type="number" placeholder="80" min="0" step="0.5" style="--focus-color:var(--gym)" required />
        </div>
        <button type="submit" class="btn btn-gym btn-sm">+ Вправа</button>
      </form>
    </div>`).join('');
}

// ── Модальне вікно тренування ──
function openWorkoutModal(scheduleId = '') {
  const modal = document.getElementById('workout-modal');
  const sel   = document.getElementById('wk-schedule-sel');
  if (!modal || !sel) return;

  sel.innerHTML = '<option value="">— Вільне тренування —</option>' +
    db.gym.schedules.map(s =>
      `<option value="${esc(s.id)}"${s.id === scheduleId ? ' selected' : ''}>${esc(s.name)}</option>`
    ).join('');

  document.getElementById('wk-date').value = todayISO();
  document.getElementById('wk-name').value = '';
  document.getElementById('wk-exercises-body').innerHTML = '';

  if (scheduleId) onWorkoutScheduleChange();
  else addWorkoutExRow();

  modal.classList.remove('hidden');
  document.body.classList.add('modal-open');
  resetFoodPhotoUI('food');
}

function closeWorkoutModal() {
  document.getElementById('workout-modal')?.classList.add('hidden');
  document.body.classList.remove('modal-open');
}

function onWorkoutScheduleChange() {
  const schedId = document.getElementById('wk-schedule-sel').value;
  const tbody   = document.getElementById('wk-exercises-body');
  tbody.innerHTML = '';

  if (schedId) {
    const sched = db.gym.schedules.find(s => s.id === schedId);
    if (sched) {
      document.getElementById('wk-name').value = sched.name;
      if (sched.exercises.length) {
        sched.exercises.forEach(e => addWorkoutExRow(e.name, e.targetWeight, e.targetSets, e.targetReps));
      } else {
        addWorkoutExRow();
      }
      return;
    }
  }
  document.getElementById('wk-name').value = '';
  addWorkoutExRow();
}

function addWorkoutExRow(name = '', weight = '', sets = '', reps = '') {
  const tbody = document.getElementById('wk-exercises-body');
  const tr = document.createElement('tr');
  tr.className = 'wk-ex-row';
  tr.innerHTML = `
    <td><input type="text"   class="wk-ex-name"   placeholder="Вправа" value="${esc(name)}" /></td>
    <td><input type="number" class="wk-ex-weight" placeholder="кг" min="0" step="0.5" value="${esc(weight)}" /></td>
    <td><input type="number" class="wk-ex-sets"   placeholder="Підх." min="1" value="${esc(sets)}" /></td>
    <td><input type="number" class="wk-ex-reps"   placeholder="Повт." min="1" value="${esc(reps)}" /></td>
    <td class="wk-ex-tonnage num">—</td>
    <td><button type="button" class="btn btn-danger btn-xs" onclick="this.closest('tr').remove()">✕</button></td>
  `;
  tbody.appendChild(tr);

  ['wk-ex-weight', 'wk-ex-sets', 'wk-ex-reps'].forEach(cls =>
    tr.querySelector(`.${cls}`).addEventListener('input', () => updateRowTonnage(tr)));
  updateRowTonnage(tr);
}

function updateRowTonnage(tr) {
  const w = parseFloat(tr.querySelector('.wk-ex-weight').value) || 0;
  const s = parseInt(tr.querySelector('.wk-ex-sets').value, 10) || 0;
  const r = parseInt(tr.querySelector('.wk-ex-reps').value, 10) || 0;
  const t = w * s * r;
  tr.querySelector('.wk-ex-tonnage').textContent =
    Number.isFinite(t) && t > 0 ? `${t.toFixed(0)} кг` : '—';
}

async function saveWorkout() {
  const date    = document.getElementById('wk-date').value;
  const schedId = document.getElementById('wk-schedule-sel').value;
  const name    = document.getElementById('wk-name').value.trim() || 'Вільне тренування';
  if (!date) { toast('Оберіть дату тренування', 'error'); return; }

  const entries = [];
  for (const tr of document.querySelectorAll('.wk-ex-row')) {
    const nameInput = tr.querySelector('.wk-ex-name');
    const weightInput = tr.querySelector('.wk-ex-weight');
    const setsInput = tr.querySelector('.wk-ex-sets');
    const repsInput = tr.querySelector('.wk-ex-reps');
    const hasValues = [nameInput.value, weightInput.value, setsInput.value, repsInput.value]
      .some(value => value.trim() !== '');
    if (!hasValues) continue;

    const exName = nameInput.value.trim();
    const weight = weightInput.valueAsNumber;
    const sets = setsInput.valueAsNumber;
    const reps = repsInput.valueAsNumber;
    if (!exName || !weightInput.value || !setsInput.value || !repsInput.value ||
        ![weightInput, setsInput, repsInput].every(input => input.validity.valid && Number.isFinite(input.valueAsNumber)) ||
        weight < 0 || sets < 1 || reps < 1) {
      toast('Перевірте назву вправи, вагу, підходи та повторення', 'error');
      return;
    }

    const tonnage = weight * sets * reps;
    if (!Number.isFinite(tonnage)) {
      toast('Завеликі значення у вправі', 'error');
      return;
    }
    entries.push({ name: exName, weight, sets, reps, tonnage: +tonnage.toFixed(2) });
  }

  if (!entries.length) {
    toast('Додайте хоча б одну заповнену вправу', 'error');
    return;
  }

  const scheduleName = schedId ? (db.gym.schedules.find(s => s.id === schedId)?.name || '') : '';
  const id   = uid();
  const data = { date, scheduleId: schedId, scheduleName, name, entries };
  db.gym.workouts.unshift({ id, ...data });

  await persist('gym_workouts', id, data);
  closeWorkoutModal();
  renderWorkouts();
  renderGymStats();
  renderOverview();
  toast(`Тренування «${name}» збережено`, 'success');
}

async function deleteWorkout(id) {
  const workout = db.gym.workouts.find(item => item.id === id);
  if (!workout) return;
  const workoutName = workout.name || workout.scheduleName || 'Тренування';
  const confirmed = await openGymConfirmDialog({
    title: 'Видалити тренування?',
    message: `Запис «${workoutName}» буде видалено.`,
    confirmLabel: 'Видалити',
  });
  if (!confirmed) return;
  db.gym.workouts = db.gym.workouts.filter(w => w.id !== id);
  await persistDel('gym_workouts', id);
  renderWorkouts();
  renderGymStats();
  renderOverview();
  toast('Тренування видалено', 'info');
}

function renderWorkouts() {
  const q   = (document.getElementById('gym-log-filter')?.value || '').toLowerCase();
  const box = document.getElementById('workouts-list');
  if (!box) return;

  const list = db.gym.workouts.filter(w =>
    !q ||
    (w.name || '').toLowerCase().includes(q) ||
    (w.scheduleName || '').toLowerCase().includes(q) ||
    w.entries.some(e => e.name.toLowerCase().includes(q)));

  if (!list.length) {
    box.innerHTML = emptyState('🏋️', q ? 'Записів не знайдено' : 'Запишіть перше тренування');
    return;
  }

  box.innerHTML = list.map(w => {
    const d     = fmtDate(w.date);
    const total = w.entries.reduce((s, e) => s + (e.tonnage || 0), 0);
    return `
      <div class="workout-log-card">
        <div class="workout-log-header">
          <div style="display:flex;align-items:center;gap:.5rem;flex-wrap:wrap">
            <strong>${esc(d.day)} ${esc(d.mon)}</strong>
            ${w.scheduleName ? `<span class="badge badge-gym">${esc(w.scheduleName)}</span>` : ''}
            ${w.name && w.name !== w.scheduleName ? `<span class="text-sm text-muted">${esc(w.name)}</span>` : ''}
          </div>
          <div style="display:flex;align-items:center;gap:.6rem">
            <span class="text-sm text-muted">Тоннаж: <strong class="num" style="color:var(--gym)">${total.toFixed(0)} кг</strong></span>
            <div class="record-actions">
              <button class="btn btn-ghost btn-xs" onclick="openRecordEditor('workout','${esc(w.id)}')" title="Редагувати" aria-label="Редагувати тренування">✎</button>
              <button class="btn btn-danger btn-xs" onclick="deleteWorkout('${esc(w.id)}')" title="Видалити">✕</button>
            </div>
          </div>
        </div>
        <div class="workout-entries">
          ${w.entries.map(e => `
            <div class="workout-entry">
              <span class="entry-name">${esc(e.name)}</span>
              <span class="entry-meta num">${e.weight} кг × ${e.sets} × ${e.reps}</span>
              <span class="entry-tonnage">${e.tonnage} кг</span>
            </div>`).join('')}
        </div>
      </div>`;
  }).join('');
}

function renderGymStats() {
  const tonnage = db.gym.workouts.reduce((s, w) =>
    s + w.entries.reduce((ss, e) => ss + (e.tonnage || 0), 0), 0);
  const sets = db.gym.workouts.reduce((s, w) =>
    s + w.entries.reduce((ss, e) => ss + (e.sets || 0), 0), 0);

  setEl('gym-stat-tonnage', (tonnage / 1000).toFixed(1));
  setEl('gym-stat-sets',    sets);
  setEl('gym-stat-days',    db.gym.workouts.length);
}

// ── 11. ХАРЧУВАННЯ (CRONOMETER + FATSECRET) ──────────────────
const GOAL_MULT  = { loss: 0.80, maintain: 1.00, gain: 1.12 };
const MACRO_RATIOS = {
  loss:     { p: 0.35, f: 0.25, c: 0.40 },
  maintain: { p: 0.28, f: 0.27, c: 0.45 },
  gain:     { p: 0.26, f: 0.24, c: 0.50 },
};

const MEAL_META = [
  { key: 'breakfast', label: 'Сніданок', icon: '🌅' },
  { key: 'lunch',     label: 'Обід',     icon: '☀️' },
  { key: 'dinner',    label: 'Вечеря',   icon: '🌙' },
  { key: 'snack',     label: 'Перекус',  icon: '🍎' },
];

function getNutTargets() {
  if (db.nutrition && db.nutrition.target) {
    return {
      kcal:    db.nutrition.target,
      protein: db.nutrition.protein,
      fat:     db.nutrition.fat,
      carbs:   db.nutrition.carbs,
    };
  }
  return { kcal: 2200, protein: 150, fat: 70, carbs: 240 };
}

function calcNutritionProfile(data) {
  const base   = 10 * +data.weight + 6.25 * +data.height - 5 * +data.age;
  const bmr    = Math.round(data.gender === 'male' ? base + 5 : base - 161);
  const tdee   = Math.round(bmr * +data.activity);
  const target = Math.round(tdee * (GOAL_MULT[data.goal] || 1));
  const m      = MACRO_RATIOS[data.goal] || MACRO_RATIOS.maintain;
  return {
    ...data,
    bmr,
    tdee,
    target,
    protein: Math.round((target * m.p) / 4),
    fat:     Math.round((target * m.f) / 9),
    carbs:   Math.round((target * m.c) / 4),
  };
}

function renderMacroBarsHTML(eaten, targets) {
  const rows = [
    { label: 'Білки',     val: eaten.protein, max: targets.protein, color: 'var(--protein)' },
    { label: 'Жири',      val: eaten.fat,     max: targets.fat,     color: 'var(--fat)' },
    { label: 'Вуглеводи', val: eaten.carbs,   max: targets.carbs,   color: 'var(--carbs)' },
  ];
  return rows.map(r => {
    const pct = r.max > 0 ? Math.min(100, (r.val / r.max) * 100) : 0;
    const over = r.val > r.max;
    return `
      <div class="macro-progress-row">
        <div class="macro-progress-head">
          <span>${r.label}</span>
          <span class="macro-nums num">
            <strong style="color:${over ? 'var(--danger)' : 'var(--text)'}">${Math.round(r.val)}</strong> / ${r.max} г
          </span>
        </div>
        <div class="macro-track">
          <div class="macro-fill" style="width:${pct.toFixed(1)}%;background:${over ? 'var(--danger)' : r.color}"></div>
        </div>
      </div>`;
  }).join('');
}

function shiftDiaryDate(delta) {
  const d = new Date(diaryDate + 'T12:00:00');
  d.setDate(d.getDate() + delta);
  diaryDate = d.toISOString().slice(0, 10);
  const inp = document.getElementById('diary-date');
  if (inp) inp.value = diaryDate;
  renderNutritionSection();
}

function renderNutritionSection() {
  const dateInp = document.getElementById('diary-date');
  if (dateInp && !dateInp.value) dateInp.value = diaryDate;

  const targets = getNutTargets();
  const dayItems = db.foodLog.filter(f => f.date === diaryDate);
  const eaten = dayItems.reduce((acc, f) => ({
    kcal:    acc.kcal    + (f.kcal    || 0),
    protein: acc.protein + (f.protein || 0),
    fat:     acc.fat     + (f.fat     || 0),
    carbs:   acc.carbs   + (f.carbs   || 0),
  }), { kcal: 0, protein: 0, fat: 0, carbs: 0 });

  const diff = targets.kcal - Math.round(eaten.kcal);
  const over = diff < 0;

  setEl('diary-target-kcal', targets.kcal);
  setEl('diary-eaten-kcal',  Math.round(eaten.kcal));
  setEl('diary-rem-label',   over ? 'Перебір' : 'Залишилось');
  const remEl = document.getElementById('diary-rem-kcal');
  if (remEl) {
    remEl.textContent = Math.abs(diff);
    remEl.style.color = over ? 'var(--danger)' : 'var(--gym)';
  }

  // SVG Ring
  const circ = 414.69;
  const ratio = targets.kcal > 0 ? Math.min(1, eaten.kcal / targets.kcal) : 0;
  const ringFg = document.getElementById('nut-ring-fg');
  if (ringFg) {
    ringFg.style.strokeDashoffset = (circ * (1 - ratio)).toFixed(2);
    ringFg.classList.toggle('over', over);
  }
  setEl('diary-ring-val', Math.abs(diff));
  setEl('diary-ring-lbl', over ? 'перебір ккал' : 'залишилось ккал');

  const barsEl = document.getElementById('diary-macro-bars');
  if (barsEl) barsEl.innerHTML = renderMacroBarsHTML(eaten, targets);

  // FatSecret-style meals grid
  const mealsGrid = document.getElementById('meals-grid');
  if (mealsGrid) {
    mealsGrid.innerHTML = MEAL_META.map(m => {
      const items = dayItems.filter(f => f.meal === m.key);
      const sumKcal = items.reduce((s, f) => s + (f.kcal || 0), 0);
      return `
        <div class="meal-card">
          <div class="meal-header">
            <div class="meal-title">${m.icon} ${m.label}</div>
            <div style="display:flex;align-items:center;gap:.45rem">
              <span class="meal-kcal">${Math.round(sumKcal)} ккал</span>
              <button class="btn btn-ghost btn-xs" onclick="openFoodModal('${m.key}')" title="Додати у ${m.label}">+</button>
            </div>
          </div>
          ${items.length ? items.map(f => `
            <div class="food-item">
              <div class="food-item-info">
                <div class="food-item-name">${esc(f.name)}</div>
                <div class="food-item-macros num">Б ${f.protein || 0}г · Ж ${f.fat || 0}г · В ${f.carbs || 0}г</div>
              </div>
              <div class="food-item-right">
                <strong class="num" style="font-size:.82rem">${Math.round(f.kcal)}</strong>
                <div class="food-item-actions">
                  <button class="btn btn-ghost btn-xs" onclick="openRecordEditor('food','${esc(f.id)}')" title="Редагувати" aria-label="Редагувати запис про їжу">✎</button>
                  <button class="btn btn-danger btn-xs" onclick="deleteFoodEntry('${esc(f.id)}')" title="Видалити" aria-label="Видалити запис про їжу">✕</button>
                </div>
              </div>
            </div>`).join('') : `<div class="text-sm text-muted">Немає записів</div>`}
        </div>`;
    }).join('');
  }

  renderQuickDishes();
  if (db.nutrition) renderNutritionCalcResult(db.nutrition);
}

function renderQuickDishes() {
  const box = document.getElementById('quick-dishes-list');
  if (!box) return;
  if (!db.savedDishes.length) {
    box.innerHTML = emptyState('⭐', 'Збережіть улюблені страви для швидкого додавання в щоденник');
    return;
  }
  box.innerHTML = db.savedDishes.map(d => `
    <div class="quick-dish-card">
      <div class="quick-dish-title">${esc(d.name)}</div>
      <div class="quick-dish-meta num">${d.kcal} ккал · Б ${d.protein || 0} · Ж ${d.fat || 0} · В ${d.carbs || 0}</div>
      <div class="quick-dish-actions">
        <button class="btn btn-nut btn-xs" onclick="quickAddDishToDiary('${esc(d.id)}','breakfast')">🌅 Снід.</button>
        <button class="btn btn-nut btn-xs" onclick="quickAddDishToDiary('${esc(d.id)}','lunch')">☀️ Обід</button>
        <button class="btn btn-nut btn-xs" onclick="quickAddDishToDiary('${esc(d.id)}','dinner')">🌙 Веч.</button>
        <button class="btn btn-ghost btn-xs" onclick="openRecordEditor('dish','${esc(d.id)}')" title="Редагувати страву" aria-label="Редагувати страву">✎</button>
        <button class="btn btn-danger btn-xs" onclick="deleteSavedDish('${esc(d.id)}')" title="Видалити">✕</button>
      </div>
    </div>`).join('');
}

function openFoodModal(meal = 'breakfast') {
  const modal = document.getElementById('food-modal');
  if (!modal) return;
  document.getElementById('food-entry-form').reset();
  document.getElementById('food-meal').value = meal;

  const sel = document.getElementById('food-quick-sel');
  sel.innerHTML = '<option value="">— Ввести вручну —</option>' +
    db.savedDishes.map(d => `<option value="${esc(d.id)}">${esc(d.name)} (${d.kcal} ккал)</option>`).join('');

  modal.classList.remove('hidden');
  document.body.classList.add('modal-open');
  resetFoodPhotoUI('food');
}

function closeFoodModal() {
  document.getElementById('food-modal')?.classList.add('hidden');
  document.body.classList.remove('modal-open');
}

function fillFromQuickDish() {
  const id = document.getElementById('food-quick-sel').value;
  const dish = db.savedDishes.find(d => d.id === id);
  if (!dish) return;
  document.getElementById('food-name').value    = dish.name;
  document.getElementById('food-kcal').value    = dish.kcal;
  document.getElementById('food-protein').value = dish.protein || 0;
  document.getElementById('food-fat').value     = dish.fat || 0;
  document.getElementById('food-carbs').value   = dish.carbs || 0;
}

async function submitFoodEntry() {
  const meal    = document.getElementById('food-meal').value;
  const name    = document.getElementById('food-name').value.trim();
  const kcal    = readNumberInput('food-kcal');
  const protein = readNumberInput('food-protein', true);
  const fat     = readNumberInput('food-fat', true);
  const carbs   = readNumberInput('food-carbs', true);
  const saveD   = document.getElementById('food-save-dish').checked;

  if (!name || kcal === null || protein === null || fat === null || carbs === null) {
    toast('Перевірте назву, калорійність та БЖВ страви', 'error');
    return;
  }

  const id   = uid();
  const data = { date: diaryDate, meal, name, kcal, protein, fat, carbs };
  db.foodLog.unshift({ id, ...data });
  await persist('food_log', id, data);

  if (saveD) {
    const dishId   = uid();
    const dishData = { name, kcal, protein, fat, carbs };
    db.savedDishes.push({ id: dishId, ...dishData });
    await persist('saved_dishes', dishId, dishData);
  }

  closeFoodModal();
  renderNutritionSection();
  renderOverview();
  toast(`«${name}» додано до щоденника`, 'success');
}

async function quickAddDishToDiary(dishId, meal) {
  const dish = db.savedDishes.find(d => d.id === dishId);
  if (!dish) return;
  const id   = uid();
  const data = {
    date:    diaryDate,
    meal,
    name:    dish.name,
    kcal:    dish.kcal,
    protein: dish.protein || 0,
    fat:     dish.fat || 0,
    carbs:   dish.carbs || 0,
  };
  db.foodLog.unshift({ id, ...data });
  await persist('food_log', id, data);
  renderNutritionSection();
  renderOverview();
  toast(`«${dish.name}» додано за ${diaryDate}`, 'success');
}

async function deleteFoodEntry(id) {
  db.foodLog = db.foodLog.filter(f => f.id !== id);
  await persistDel('food_log', id);
  renderNutritionSection();
  renderOverview();
}

async function deleteSavedDish(id) {
  db.savedDishes = db.savedDishes.filter(d => d.id !== id);
  await persistDel('saved_dishes', id);
  renderQuickDishes();
  toast('Страву видалено', 'info');
}

function openRecordEditor(type, id, parentId = '') {
  let record;
  let title;
  let fields;

  if (type === 'bike') {
    record = db.bike.find(item => item.id === id);
    title = 'Редагувати велозаїзд';
    const surfaces = ['', 'Асфальт / Шосе', 'Ґрунт / MTB', 'Гравій', 'Змішане', 'Велотрек'];
    fields = record && `
      <div class="form-row">
        <div class="form-group">
          <label for="edit-date">Дата *</label>
          <input id="edit-date" type="date" value="${esc(record.date)}" required />
        </div>
        <div class="form-group">
          <label for="edit-surface">Тип покриття</label>
          <select id="edit-surface">${surfaces.map(surface =>
            `<option value="${esc(surface)}"${surface === record.surface ? ' selected' : ''}>${surface || '— Не вказано —'}</option>`
          ).join('')}</select>
        </div>
      </div>
      <div class="form-group">
        <label for="edit-name">Маршрут *</label>
        <input id="edit-name" type="text" value="${esc(record.name)}" required />
      </div>
      <div class="form-row">
        <div class="form-group">
          <label for="edit-distance">Дистанція (км) *</label>
          <input id="edit-distance" type="number" min="0.1" step="0.01" value="${esc(record.distance)}" required />
          <input id="edit-route-points" type="hidden" value="${esc(JSON.stringify(record.routePoints || []))}" />
          <button type="button" class="btn btn-ghost btn-sm route-open-button" onclick="openRoutePicker('edit-distance','edit-route-points','bike')">🗺 Маршрут на карті</button>
        </div>
        <div class="form-group">
          <label for="edit-duration">Час (хв)</label>
          <input id="edit-duration" type="text" value="${record.duration || ''}" placeholder="95 або 1:35" />
        </div>
      </div>
      <div class="form-group">
        <label for="edit-notes">Нотатки</label>
        <textarea id="edit-notes">${esc(record.notes || '')}</textarea>
      </div>`;
  } else if (type === 'moto') {
    record = db.moto.find(item => item.id === id);
    title = 'Редагувати мотозаїзд';
    fields = record && `
      <div class="form-group">
        <label for="edit-date">Дата *</label>
        <input id="edit-date" type="date" value="${esc(record.date)}" required />
      </div>
      <div class="form-group">
        <label for="edit-name">Маршрут / локація *</label>
        <input id="edit-name" type="text" value="${esc(record.name)}" required />
      </div>
      <div class="form-row">
        <div class="form-group">
          <label for="edit-distance">Дистанція (км) *</label>
          <input id="edit-distance" type="number" min="0.1" step="0.01" value="${esc(record.distance)}" required />
          <input id="edit-route-points" type="hidden" value="${esc(JSON.stringify(record.routePoints || []))}" />
          <button type="button" class="btn btn-ghost btn-sm route-open-button" onclick="openRoutePicker('edit-distance','edit-route-points','moto')">🗺 Маршрут на карті</button>
        </div>
        <div class="form-group">
          <label for="edit-duration">Тривалість / мотогодини</label>
          <input id="edit-duration" type="text" value="${esc(record.durationLabel || record.duration || '')}" placeholder="2:15 або 2.2 м/г" />
        </div>
      </div>
      <div class="form-group">
        <label for="edit-notes">Нотатки</label>
        <textarea id="edit-notes">${esc(record.notes || '')}</textarea>
      </div>`;
  } else if (type === 'run') {
    record = db.run.find(item => item.id === id);
    title = 'Редагувати пробіжку';
    fields = record && `
      <div class="form-row">
        <div class="form-group">
          <label for="edit-date">Дата *</label>
          <input id="edit-date" type="date" value="${esc(record.date)}" required />
        </div>
        <div class="form-group">
          <label for="edit-name">Маршрут *</label>
          <input id="edit-name" type="text" value="${esc(record.name)}" required />
        </div>
      </div>
      <div class="form-row">
        <div class="form-group">
          <label for="edit-distance">Дистанція (км) *</label>
          <input id="edit-distance" type="number" min="0.1" step="0.01" value="${esc(record.distance)}" required />
          <input id="edit-route-points" type="hidden" value="${esc(JSON.stringify(record.routePoints || []))}" />
          <button type="button" class="btn btn-ghost btn-sm route-open-button" onclick="openRoutePicker('edit-distance','edit-route-points','run')">🗺 Маршрут на карті</button>
        </div>
        <div class="form-group">
          <label for="edit-duration">Час (хв або г:хх)</label>
          <input id="edit-duration" type="text" value="${record.duration || ''}" placeholder="32 або 0:32" />
        </div>
      </div>
      <div class="form-group">
        <label for="edit-notes">Нотатки</label>
        <textarea id="edit-notes">${esc(record.notes || '')}</textarea>
      </div>`;
  } else if (type === 'workout') {
    record = db.gym.workouts.find(item => item.id === id);
    title = 'Редагувати тренування';
    fields = record && `
      <div class="form-row">
        <div class="form-group">
          <label for="edit-date">Дата *</label>
          <input id="edit-date" type="date" value="${esc(record.date)}" required />
        </div>
        <div class="form-group">
          <label for="edit-name">Назва тренування</label>
          <input id="edit-name" type="text" value="${esc(record.name || '')}" />
        </div>
      </div>
      <div class="form-group">
        <label>Вправи</label>
        <div id="edit-workout-rows" class="edit-workout-rows"></div>
      </div>
      <button class="btn btn-ghost btn-sm" type="button" onclick="addEditWorkoutExerciseRow()">+ Додати вправу</button>`;
  } else if (type === 'food') {
    record = db.foodLog.find(item => item.id === id);
    title = 'Редагувати запис харчування';
    fields = record && `
      <div class="form-row">
        <div class="form-group">
          <label for="edit-date">Дата *</label>
          <input id="edit-date" type="date" value="${esc(record.date)}" required />
        </div>
        <div class="form-group">
          <label for="edit-meal">Прийом їжі *</label>
          <select id="edit-meal" required>
            <option value="breakfast"${record.meal === 'breakfast' ? ' selected' : ''}>Сніданок</option>
            <option value="lunch"${record.meal === 'lunch' ? ' selected' : ''}>Обід</option>
            <option value="dinner"${record.meal === 'dinner' ? ' selected' : ''}>Вечеря</option>
            <option value="snack"${record.meal === 'snack' ? ' selected' : ''}>Перекус</option>
          </select>
        </div>
      </div>
      <div class="form-group">
        <label for="edit-name">Назва страви / продукту *</label>
        <input id="edit-name" type="text" value="${esc(record.name)}" required />
      </div>
      <div class="form-row">
        <div class="form-group">
          <label for="edit-kcal">Калорії (ккал) *</label>
          <input id="edit-kcal" type="number" min="0" step="1" value="${esc(record.kcal)}" required />
        </div>
        <div class="form-group">
          <label for="edit-protein">Білки (г)</label>
          <input id="edit-protein" type="number" min="0" step="0.1" value="${esc(record.protein || 0)}" />
        </div>
      </div>
      <div class="form-row">
        <div class="form-group">
          <label for="edit-fat">Жири (г)</label>
          <input id="edit-fat" type="number" min="0" step="0.1" value="${esc(record.fat || 0)}" />
        </div>
        <div class="form-group">
          <label for="edit-carbs">Вуглеводи (г)</label>
          <input id="edit-carbs" type="number" min="0" step="0.1" value="${esc(record.carbs || 0)}" />
        </div>
      </div>`;
  } else if (type === 'dish') {
    record = db.savedDishes.find(item => item.id === id);
    title = 'Редагувати швидку страву';
    fields = record && `
      <div class="form-group">
        <label for="edit-name">Назва страви *</label>
        <input id="edit-name" type="text" value="${esc(record.name)}" required />
      </div>
      <div class="form-row">
        <div class="form-group">
          <label for="edit-kcal">Калорії (ккал) *</label>
          <input id="edit-kcal" type="number" min="0" step="1" value="${esc(record.kcal)}" required />
        </div>
        <div class="form-group">
          <label for="edit-protein">Білки (г)</label>
          <input id="edit-protein" type="number" min="0" step="0.1" value="${esc(record.protein || 0)}" />
        </div>
      </div>
      <div class="form-row">
        <div class="form-group">
          <label for="edit-fat">Жири (г)</label>
          <input id="edit-fat" type="number" min="0" step="0.1" value="${esc(record.fat || 0)}" />
        </div>
        <div class="form-group">
          <label for="edit-carbs">Вуглеводи (г)</label>
          <input id="edit-carbs" type="number" min="0" step="0.1" value="${esc(record.carbs || 0)}" />
        </div>
      </div>`;
  } else if (type === 'schedule-exercise') {
    const schedule = db.gym.schedules.find(item => item.id === parentId);
    record = schedule?.exercises.find(item => item.id === id);
    title = 'Редагувати вправу в графіку';
    fields = record && `
      <div class="form-group">
        <label for="edit-name">Вправа *</label>
        <input id="edit-name" type="text" value="${esc(record.name)}" required />
      </div>
      <div class="form-row">
        <div class="form-group">
          <label for="edit-sets">Підходи *</label>
          <input id="edit-sets" type="number" min="1" step="1" value="${esc(record.targetSets)}" required />
        </div>
        <div class="form-group">
          <label for="edit-reps">Повторення *</label>
          <input id="edit-reps" type="number" min="1" step="1" value="${esc(record.targetReps)}" required />
        </div>
      </div>
      <div class="form-group">
        <label for="edit-weight">Вага (кг) *</label>
        <input id="edit-weight" type="number" min="0" step="0.5" value="${esc(record.targetWeight)}" required />
      </div>`;
  }

  if (!record || !fields) {
    toast('Запис не знайдено', 'error');
    return;
  }

  editingRecord = { type, id, parentId };
  document.getElementById('edit-record-title').textContent = title;
  document.getElementById('edit-record-fields').innerHTML = fields;
  if (type === 'workout') {
    (record.entries || []).forEach(entry =>
      addEditWorkoutExerciseRow(entry.name, entry.weight, entry.sets, entry.reps));
  }
  const modal = document.getElementById('edit-record-modal');
  modal.classList.remove('hidden');
  document.body.classList.add('modal-open');
  modal.querySelector('#edit-record-fields input, #edit-record-fields select')?.focus();
}

function addEditWorkoutExerciseRow(name = '', weight = '', sets = '', reps = '') {
  const container = document.getElementById('edit-workout-rows');
  if (!container) return;
  const row = document.createElement('div');
  row.className = 'edit-workout-row';
  row.innerHTML = `
    <input type="text" class="edit-ex-name" aria-label="Назва вправи" placeholder="Вправа" value="${esc(name)}" required />
    <input type="number" class="edit-ex-weight" aria-label="Вага, кг" placeholder="кг" min="0" step="0.5" value="${esc(weight)}" required />
    <input type="number" class="edit-ex-sets" aria-label="Підходи" placeholder="Підходи" min="1" step="1" value="${esc(sets)}" required />
    <input type="number" class="edit-ex-reps" aria-label="Повторення" placeholder="Повторення" min="1" step="1" value="${esc(reps)}" required />
    <button class="btn btn-danger btn-xs" type="button" onclick="this.closest('.edit-workout-row').remove()" aria-label="Видалити вправу">✕</button>`;
  container.appendChild(row);
}

async function persistRecordEdit(collection, records, id, data) {
  const record = records.find(item => item.id === id);
  if (!record) {
    toast('Запис не знайдено', 'error');
    return false;
  }
  const previous = { ...record };
  Object.assign(record, data);
  try {
    await persist(collection, id, data);
  } catch {
    Object.assign(record, previous);
    return false;
  }
  return true;
}

async function saveEditedRecord(event) {
  event.preventDefault();
  if (!editingRecord) return;

  const { type, id, parentId } = editingRecord;
  const name = document.getElementById('edit-name')?.value.trim() || '';
  let saved = false;

  if (type === 'bike' || type === 'moto' || type === 'run') {
    const date = document.getElementById('edit-date').value;
    const distance = readNumberInput('edit-distance');
    const durationRaw = document.getElementById('edit-duration').value.trim();
    const duration = parseDuration(durationRaw);
    const notes = document.getElementById('edit-notes').value.trim();
    if (!date || !name || distance === null || distance <= 0 || duration === null) {
      toast('Перевірте дату, маршрут, дистанцію та тривалість', 'error');
      return;
    }

    const routePoints = readRoutePoints('edit-route-points');
    let collection;
    let records;
    let data;
    if (type === 'bike') {
      collection = 'bike';
      records = db.bike;
      data = { date, surface: document.getElementById('edit-surface').value, name, distance, duration, notes, routePoints };
    } else if (type === 'moto') {
      collection = 'moto';
      records = db.moto;
      data = {
        date, name, distance, duration,
        durationLabel: /м\/?г/i.test(durationRaw) ? durationRaw : '',
        notes, routePoints,
      };
    } else {
      collection = 'run';
      records = db.run;
      data = { date, name, distance, duration, notes, routePoints };
    }
    saved = await persistRecordEdit(collection, records, id, data);
    if (saved) {
      if (type === 'bike') renderBike();
      else if (type === 'moto') renderMoto();
      else renderRun();
      renderOverview();
    }
  } else if (type === 'workout') {
    const date = document.getElementById('edit-date').value;
    if (!date) {
      toast('Оберіть дату тренування', 'error');
      return;
    }
    const entries = [];
    for (const row of document.querySelectorAll('#edit-workout-rows .edit-workout-row')) {
      const nameInput = row.querySelector('.edit-ex-name');
      const weightInput = row.querySelector('.edit-ex-weight');
      const setsInput = row.querySelector('.edit-ex-sets');
      const repsInput = row.querySelector('.edit-ex-reps');
      const exerciseName = nameInput.value.trim();
      const weight = weightInput.valueAsNumber;
      const sets = setsInput.valueAsNumber;
      const reps = repsInput.valueAsNumber;
      if (!exerciseName || ![weightInput, setsInput, repsInput]
        .every(input => input.value && input.validity.valid && Number.isFinite(input.valueAsNumber)) ||
        weight < 0 || sets < 1 || reps < 1) {
        toast('Перевірте назву вправи, вагу, підходи та повторення', 'error');
        return;
      }
      const tonnage = weight * sets * reps;
      if (!Number.isFinite(tonnage)) {
        toast('Завеликі значення у вправі', 'error');
        return;
      }
      entries.push({ name: exerciseName, weight, sets, reps, tonnage: +tonnage.toFixed(2) });
    }
    if (!entries.length) {
      toast('Залиште хоча б одну вправу', 'error');
      return;
    }
    const original = db.gym.workouts.find(item => item.id === id);
    const data = {
      date,
      scheduleId: original?.scheduleId || '',
      scheduleName: original?.scheduleName || '',
      name: name || 'Вільне тренування',
      entries,
    };
    saved = await persistRecordEdit('gym_workouts', db.gym.workouts, id, data);
    if (saved) {
      renderWorkouts();
      renderGymStats();
      renderOverview();
    }
  } else if (type === 'food' || type === 'dish') {
    const kcal = readNumberInput('edit-kcal');
    const protein = readNumberInput('edit-protein', true);
    const fat = readNumberInput('edit-fat', true);
    const carbs = readNumberInput('edit-carbs', true);
    if (!name || kcal === null || protein === null || fat === null || carbs === null) {
      toast('Перевірте назву, калорійність та БЖВ', 'error');
      return;
    }
    const data = type === 'food'
      ? {
          date: document.getElementById('edit-date').value,
          meal: document.getElementById('edit-meal').value,
          name, kcal, protein, fat, carbs,
        }
      : { name, kcal, protein, fat, carbs };
    if (type === 'food' && (!data.date || !data.meal)) {
      toast('Оберіть дату та прийом їжі', 'error');
      return;
    }
    saved = await persistRecordEdit(type === 'food' ? 'food_log' : 'saved_dishes',
      type === 'food' ? db.foodLog : db.savedDishes, id, data);
    if (saved) {
      if (type === 'food') {
        renderNutritionSection();
        renderOverview();
      } else {
        renderQuickDishes();
      }
    }
  } else if (type === 'schedule-exercise') {
    const schedule = db.gym.schedules.find(item => item.id === parentId);
    const exercise = schedule?.exercises.find(item => item.id === id);
    const targetSets = readNumberInput('edit-sets');
    const targetReps = readNumberInput('edit-reps');
    const targetWeight = readNumberInput('edit-weight');
    if (!schedule || !exercise) {
      toast('Вправу не знайдено', 'error');
      return;
    }
    if (!name || targetSets === null || targetReps === null || targetWeight === null ||
        targetSets < 1 || targetReps < 1 || targetWeight < 0) {
      toast('Перевірте назву вправи, підходи, повторення та вагу', 'error');
      return;
    }
    const previous = { ...exercise };
    Object.assign(exercise, { name, targetSets, targetReps, targetWeight });
    try {
      await persist('gym_schedules', schedule.id, { name: schedule.name, exercises: schedule.exercises });
      saved = true;
    } catch {
      Object.assign(exercise, previous);
    }
    if (saved) renderSchedules();
  }

  if (!saved) return;
  closeRecordEditor();
  toast('Зміни збережено', 'success');
}

function closeRecordEditor() {
  document.getElementById('edit-record-modal')?.classList.add('hidden');
  document.body.classList.remove('modal-open');
  editingRecord = null;
}

function renderNutritionCalcResult(data) {
  const box = document.getElementById('nutrition-result');
  if (!box) return;

  setEl('nut-bmr',    data.bmr);
  setEl('nut-tdee',   data.tdee);
  setEl('nut-target', data.target);

  const m = MACRO_RATIOS[data.goal] || MACRO_RATIOS.maintain;
  document.getElementById('nut-macros').innerHTML = `
    <div class="macro-progress-row">
      <div class="macro-progress-head"><span>🥩 Білки (${Math.round(m.p * 100)}%)</span><strong class="num">${data.protein} г</strong></div>
      <div class="macro-track"><div class="macro-fill" style="width:${m.p * 100}%;background:var(--protein)"></div></div>
    </div>
    <div class="macro-progress-row">
      <div class="macro-progress-head"><span>🫒 Жири (${Math.round(m.f * 100)}%)</span><strong class="num">${data.fat} г</strong></div>
      <div class="macro-track"><div class="macro-fill" style="width:${m.f * 100}%;background:var(--fat)"></div></div>
    </div>
    <div class="macro-progress-row">
      <div class="macro-progress-head"><span>🌾 Вуглеводи (${Math.round(m.c * 100)}%)</span><strong class="num">${data.carbs} г</strong></div>
      <div class="macro-track"><div class="macro-fill" style="width:${m.c * 100}%;background:var(--carbs)"></div></div>
    </div>`;

  const goalTxt = { loss: 'Схуднення', maintain: 'Підтримка', gain: 'Набір маси' }[data.goal] || '';
  setEl('nut-formula-note', `Розрахунок за формулою Міффліна — Сан Жеора · Мета: ${goalTxt}. Ціль автоматично застосована в щоденнику.`);
  box.classList.remove('hidden');

  ['gender', 'age', 'height', 'weight', 'activity', 'goal'].forEach(k => {
    const el = document.getElementById(`nut-${k}`);
    if (el && data[k] !== undefined) el.value = data[k];
  });
}

function initNutrition() {
  const dInp = document.getElementById('diary-date');
  if (dInp) {
    dInp.value = diaryDate;
    dInp.addEventListener('change', () => {
      diaryDate = dInp.value || todayISO();
      renderNutritionSection();
    });
  }

  document.getElementById('dish-form')?.addEventListener('submit', async e => {
    e.preventDefault();
    const name    = document.getElementById('dish-name').value.trim();
    const kcal    = readNumberInput('dish-kcal');
    const protein = readNumberInput('dish-protein', true);
    const fat     = readNumberInput('dish-fat', true);
    const carbs   = readNumberInput('dish-carbs', true);
    if (!name || kcal === null || protein === null || fat === null || carbs === null) {
      toast('Перевірте назву, калорійність та БЖВ страви', 'error');
      return;
    }
    const id   = uid();
    const data = { name, kcal, protein, fat, carbs };
    db.savedDishes.push({ id, ...data });
    await persist('saved_dishes', id, data);
    e.target.reset();
    resetFoodPhotoUI('dish');
    renderQuickDishes();
    toast(`Страву «${name}» збережено`, 'success');
  });

  initFoodPhotoAnalysis('dish');
  initFoodPhotoAnalysis('food');

  document.getElementById('nutrition-form')?.addEventListener('submit', async e => {
    e.preventDefault();
    const gender   = document.getElementById('nut-gender').value;
    const age      = readNumberInput('nut-age');
    const height   = readNumberInput('nut-height');
    const weight   = readNumberInput('nut-weight');
    const activity = document.getElementById('nut-activity').value;
    const goal     = document.getElementById('nut-goal').value;

    if (!gender || age === null || height === null || weight === null || !activity || !goal) {
      toast('Перевірте поля та допустимі межі калькулятора', 'error');
      return;
    }
    const res = calcNutritionProfile({ gender, age, height, weight, activity, goal });
    db.nutrition = res;
    await persistDoc('settings/nutrition', res);
    renderNutritionSection();
    renderOverview();
    toast('Цілі харчування збережено', 'success');
  });
}

// ── 11a. GEMINI АНАЛІЗ ФОТО СТРАВИ (ПРОКСІ + ВЛАСНИЙ КЛЮЧ) ───
// Вкажіть URL вашого проксі (наприклад Cloudflare Worker / Vercel serverless),
// який додає GEMINI_API_KEY на сервері та повертає JSON { title, calories, protein, fat, carbs }
// або прозору відповідь Gemini API.
const GEMINI_PROXY_URL   = '';
const GEMINI_KEY_STORAGE = 'rideAndLiftGeminiKey';
const GEMINI_MODEL       = 'gemini-3.5-flash-lite';

function getGeminiProxyUrl() {
  const localProxy = typeof window !== 'undefined' ? window.GEMINI_LOCAL_CONFIG?.proxyUrl : '';
  return String(localProxy || GEMINI_PROXY_URL || '').trim();
}

function getGeminiStorageKey() {
  const accountScope = currentUser?.uid ? `uid_${currentUser.uid}` : 'guest';
  return `${GEMINI_KEY_STORAGE}_${accountScope}`;
}

function getGeminiApiKey() {
  try {
    const perAccountKey = (localStorage.getItem(getGeminiStorageKey()) || '').trim();
    if (perAccountKey) return perAccountKey;
  } catch {
    // ignore storage errors
  }
  const localCfgKey = typeof window !== 'undefined' ? window.GEMINI_LOCAL_CONFIG?.apiKey : '';
  if (localCfgKey && String(localCfgKey).trim()) return String(localCfgKey).trim();
  return '';
}

function saveGeminiKeyFromBox(prefix) {
  const input = document.getElementById(`${prefix}-key-input`);
  const box   = document.getElementById(`${prefix}-key-box`);
  const key   = (input?.value || '').trim();
  const storageKey = getGeminiStorageKey();
  try {
    if (!key) {
      localStorage.removeItem(storageKey);
      box?.classList.add('hidden');
      setPhotoStatus(prefix, getGeminiProxyUrl()
        ? 'Персональний ключ скинуто. Використовується спільний ключ проксі.'
        : 'Персональний ключ скинуто.', 'info');
      return;
    }
    localStorage.setItem(storageKey, key);
    box?.classList.add('hidden');
    setPhotoStatus(prefix, 'Персональний ключ збережено для поточного акаунта.', 'ok');
  } catch {
    setPhotoStatus(prefix, 'Не вдалося зберегти ключ у localStorage.', 'err');
  }
}

function setPhotoStatus(prefix, text, kind = '') {
  const el = document.getElementById(`${prefix}-photo-status`);
  if (!el) return;
  if (!text) {
    el.textContent = '';
    el.className = 'photo-ai-status hidden';
    return;
  }
  el.textContent = text;
  el.className = `photo-ai-status${kind ? ' ' + kind : ''}`;
}

function setPhotoLoading(prefix, loading) {
  const btn = document.querySelector(`[data-photo-trigger="${prefix}"]`);
  if (!btn) return;
  btn.disabled = loading;
  btn.classList.toggle('loading', loading);
  const label = btn.querySelector('.photo-ai-label');
  if (label) label.textContent = loading ? 'Аналізуємо фото…' : 'Визначити за фото';
}

function getNutritionFormFieldIds(prefix) {
  return ['name', 'kcal', 'protein', 'fat', 'carbs'].map(k => `${prefix}-${k}`);
}

function resetFoodPhotoUI(prefix) {
  getNutritionFormFieldIds(prefix).forEach(id => {
    const el = document.getElementById(id);
    if (el) {
      delete el.dataset.manualEdit;
      delete el.dataset.aiFilled;
    }
  });
  const fileInp = document.getElementById(`${prefix}-photo-input`);
  if (fileInp) fileInp.value = '';
  setPhotoStatus(prefix, '');
  document.getElementById(`${prefix}-key-box`)?.classList.add('hidden');
}

function compressImageToJpegBase64(file, maxDim = 1024, quality = 0.8) {
  return new Promise((resolve, reject) => {
    const objectUrl = URL.createObjectURL(file);
    const img = new Image();
    img.onload = () => {
      try {
        let { width, height } = img;
        if (!width || !height) throw new Error('Порожнє зображення');
        if (Math.max(width, height) > maxDim) {
          const scale = maxDim / Math.max(width, height);
          width  = Math.round(width * scale);
          height = Math.round(height * scale);
        }
        const canvas = document.createElement('canvas');
        canvas.width  = width;
        canvas.height = height;
        const ctx = canvas.getContext('2d');
        if (!ctx) throw new Error('Canvas недоступний');
        ctx.drawImage(img, 0, 0, width, height);
        const dataUrl = canvas.toDataURL('image/jpeg', quality);
        const base64 = dataUrl.split(',')[1];
        if (!base64) throw new Error('Помилка кодування JPEG');
        resolve(base64);
      } catch (err) {
        reject(err);
      } finally {
        URL.revokeObjectURL(objectUrl);
      }
    };
    img.onerror = () => {
      URL.revokeObjectURL(objectUrl);
      reject(new Error('Не вдалося прочитати зображення'));
    };
    img.src = objectUrl;
  });
}

async function analyzeDishPhotoWithGemini(base64Jpeg, existingTitle, apiKey, proxyUrl) {
  const hint = existingTitle
    ? `Користувач уже вказав орієнтовну назву: "${existingTitle}". Врахуй її при оцінці порції.`
    : 'Визнач найточнішу коротку назву страви українською мовою.';

  const promptText = [
    'Ти нутриціолог. Проаналізуй фото страви та оціни її приблизну калорійність і БЖУ на одну видиму порцію.',
    hint,
    'Поверни суворо JSON з полями: title (рядок українською), calories (ккал, число), protein (білки в грамах, число), fat (жири в грамах, число), carbs (вуглеводи в грамах, число).',
  ].join(' ');

  const responseSchema = {
    type: 'OBJECT',
    properties: {
      title:    { type: 'STRING' },
      calories: { type: 'NUMBER' },
      protein:  { type: 'NUMBER' },
      fat:      { type: 'NUMBER' },
      carbs:    { type: 'NUMBER' },
    },
    required: ['title', 'calories', 'protein', 'fat', 'carbs'],
  };

  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), 25000);
  try {
    let res;
    if (apiKey) {
      const endpoint = `https://generativelanguage.googleapis.com/v1beta/models/${GEMINI_MODEL}:generateContent?key=${encodeURIComponent(apiKey)}`;
      res = await fetch(endpoint, {
        method: 'POST',
        signal: controller.signal,
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          contents: [{
            parts: [
              { text: promptText },
              { inline_data: { mime_type: 'image/jpeg', data: base64Jpeg } },
            ],
          }],
          generationConfig: {
            temperature: 0.2,
            responseMimeType: 'application/json',
            responseSchema,
          },
        }),
      });
    } else if (proxyUrl) {
      res = await fetch(proxyUrl, {
        method: 'POST',
        signal: controller.signal,
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          imageBase64: base64Jpeg,
          mimeType: 'image/jpeg',
          existingTitle,
          model: GEMINI_MODEL,
          prompt: promptText,
          responseSchema,
        }),
      });
    } else {
      throw new Error('Проксі аналізу фото не налаштовано (GEMINI_PROXY_URL).');
    }

    if (res.status === 429) {
      throw new Error('Перевищено ліміт запитів (429). Спробуйте за хвилину.');
    }
    if (res.status === 400 || res.status === 401 || res.status === 403) {
      throw new Error(apiKey ? 'Невірний або обмежений API-ключ Gemini.' : 'Помилка доступу до проксі-сервера.');
    }
    if (res.status >= 502 && res.status <= 504) {
      throw new Error('Проксі-сервер тимчасово недоступний. Спробуйте пізніше.');
    }
    if (!res.ok) {
      throw new Error(`Помилка сервісу аналізу (HTTP ${res.status}).`);
    }

    const payload = await res.json();
    let parsed = payload;
    if (payload?.candidates) {
      const rawText = payload?.candidates?.[0]?.content?.parts?.[0]?.text;
      if (!rawText) throw new Error('Модель повернула порожню відповідь.');
      const cleanJson = rawText.replace(/^```json\s*/i, '').replace(/```$/i, '').trim();
      parsed = JSON.parse(cleanJson);
    } else if (typeof payload?.text === 'string') {
      const cleanJson = payload.text.replace(/^```json\s*/i, '').replace(/```$/i, '').trim();
      parsed = JSON.parse(cleanJson);
    }

    const title    = String(parsed?.title || '').trim();
    const calories = Number(parsed?.calories);
    const protein  = Number(parsed?.protein);
    const fat      = Number(parsed?.fat);
    const carbs    = Number(parsed?.carbs);

    if (!title || !Number.isFinite(calories) || calories < 0) {
      throw new Error('Некоректний формат даних від моделі.');
    }
    return {
      title,
      calories: Math.round(calories),
      protein:  Number.isFinite(protein) && protein >= 0 ? Math.round(protein * 10) / 10 : 0,
      fat:      Number.isFinite(fat)     && fat >= 0     ? Math.round(fat * 10) / 10     : 0,
      carbs:    Number.isFinite(carbs)   && carbs >= 0   ? Math.round(carbs * 10) / 10   : 0,
    };
  } catch (err) {
    if (err?.name === 'AbortError') {
      throw new Error('Таймаут запиту. Перевірте інтернет-з’єднання.');
    }
    if (err instanceof SyntaxError) {
      throw new Error('Невалідна відповідь JSON від моделі. Спробуйте ще раз.');
    }
    if (err instanceof TypeError) {
      throw new Error('Помилка мережі або проксі недоступний.');
    }
    throw err;
  } finally {
    clearTimeout(timeout);
  }
}

function applyPhotoNutritionResult(prefix, result) {
  const map = {
    [`${prefix}-name`]:    result.title,
    [`${prefix}-kcal`]:    result.calories,
    [`${prefix}-protein`]: result.protein,
    [`${prefix}-fat`]:     result.fat,
    [`${prefix}-carbs`]:   result.carbs,
  };
  Object.entries(map).forEach(([id, val]) => {
    const el = document.getElementById(id);
    if (!el) return;
    if (el.dataset.manualEdit === 'true' && String(el.value).trim() !== '') return;
    el.value = val;
    el.dataset.aiFilled = 'true';
  });
}

function initFoodPhotoAnalysis(prefix) {
  const trigger  = document.querySelector(`[data-photo-trigger="${prefix}"]`);
  const keyBtn   = document.querySelector(`[data-photo-key-toggle="${prefix}"]`);
  const keyBox   = document.getElementById(`${prefix}-key-box`);
  const keyInput = document.getElementById(`${prefix}-key-input`);
  const fileInp  = document.getElementById(`${prefix}-photo-input`);
  if (!trigger || !fileInp) return;

  getNutritionFormFieldIds(prefix).forEach(id => {
    const el = document.getElementById(id);
    if (!el || el.dataset.photoGuardBound) return;
    el.dataset.photoGuardBound = 'true';
    el.addEventListener('input', () => {
      if (String(el.value).trim() === '') {
        delete el.dataset.manualEdit;
        delete el.dataset.aiFilled;
      } else {
        el.dataset.manualEdit = 'true';
      }
    });
  });

  keyBtn?.addEventListener('click', () => {
    if (!keyBox) return;
    const willShow = keyBox.classList.contains('hidden');
    keyBox.classList.toggle('hidden', !willShow);
    if (willShow && keyInput) {
      keyInput.value = getGeminiApiKey();
      keyInput.focus();
    }
  });

  trigger.addEventListener('click', () => {
    const apiKey   = getGeminiApiKey();
    const proxyUrl = getGeminiProxyUrl();
    if (!apiKey && !proxyUrl) {
      keyBox?.classList.remove('hidden');
      if (keyInput) keyInput.focus();
      setPhotoStatus(prefix, 'Проксі не налаштовано (GEMINI_PROXY_URL). Введіть власний ключ 🔑 нижче.', 'err');
      return;
    }
    fileInp.value = '';
    fileInp.click();
  });

  fileInp.addEventListener('change', async () => {
    const file = fileInp.files?.[0];
    if (!file) return;
    const apiKey   = getGeminiApiKey();
    const proxyUrl = getGeminiProxyUrl();
    if (!apiKey && !proxyUrl) {
      setPhotoStatus(prefix, 'Проксі не налаштовано (GEMINI_PROXY_URL) і не задано власний ключ.', 'err');
      return;
    }

    setPhotoLoading(prefix, true);
    setPhotoStatus(prefix, 'Стискаємо фото та визначаємо КБЖУ…');
    try {
      const base64 = await compressImageToJpegBase64(file, 1024, 0.8);
      const existingTitle = (document.getElementById(`${prefix}-name`)?.value || '').trim();
      const result = await analyzeDishPhotoWithGemini(base64, existingTitle, apiKey, proxyUrl);
      applyPhotoNutritionResult(prefix, result);
      setPhotoStatus(prefix, `Розпізнано: ${result.title} (~${result.calories} ккал). Можете відредагувати поля.`, 'ok');
    } catch (err) {
      setPhotoStatus(prefix, err?.message || 'Не вдалося проаналізувати фото.', 'err');
    } finally {
      setPhotoLoading(prefix, false);
      fileInp.value = '';
    }
  });
}

// ── 12. ЕКСПОРТ / ІМПОРТ JSON ────────────────────────────────
function exportJSON() {
  const blob = new Blob([JSON.stringify(db, null, 2)], { type: 'application/json' });
  const url  = URL.createObjectURL(blob);
  const a    = Object.assign(document.createElement('a'), {
    href: url,
    download: `ride-and-lift-backup-${todayISO()}.json`,
  });
  a.click();
  URL.revokeObjectURL(url);
  toast('Бекап JSON завантажено', 'success');
}

function importJSON() {
  const input = Object.assign(document.createElement('input'), { type: 'file', accept: '.json,application/json' });
  input.onchange = async () => {
    const file = input.files[0];
    if (!file) return;
    try {
      const p = JSON.parse(await file.text());
      if (!p || typeof p !== 'object') throw new Error('Некоректний JSON');
      if (Array.isArray(p.bike))           db.bike          = p.bike;
      if (Array.isArray(p.moto))           db.moto          = p.moto;
      if (Array.isArray(p.run))            db.run           = p.run;
      if (Array.isArray(p.gym?.schedules)) db.gym.schedules = p.gym.schedules;
      if (Array.isArray(p.gym?.workouts))  db.gym.workouts  = p.gym.workouts;
      if (Array.isArray(p.foodLog))        db.foodLog       = p.foodLog;
      if (Array.isArray(p.savedDishes))    db.savedDishes   = p.savedDishes;
      if (p.nutrition)                     db.nutrition     = p.nutrition;
      localSave();
      renderAll();
      toast('Дані успішно імпортовано', 'success');
    } catch (err) {
      toast('Помилка імпорту: ' + err.message, 'error');
    }
  };
  input.click();
}

// ── 13. ДЕМО-ДАНІ ────────────────────────────────────────────
function loadDemoData() {
  const total = db.bike.length + db.moto.length + db.run.length + db.gym.workouts.length + db.foodLog.length;
  if (total > 0 && !confirm('Додати демо-дані до поточних записів?')) return;

  const today = todayISO();

  [
    { date: today,        name: 'Ранкова шосейка: Парк — Набережна', distance: 44.5, duration: 92,  surface: 'Асфальт / Шосе', notes: 'Змастив ланцюг перед виїздом' },
    { date: '2026-11-24', name: 'Лісова стежка MTB',                 distance: 29.2, duration: 108, surface: 'Ґрунт / MTB',    notes: 'Тиск 2.0 бар, сухий ґрунт' },
    { date: '2026-11-19', name: 'Велотрек: темповий блок',           distance: 32.0, duration: 56,  surface: 'Велотрек',       notes: 'Середня 34.2 км/год' },
  ].forEach(d => db.bike.unshift({ id: uid() + DEMO_TAG, ...d }));

  [
    { date: '2026-11-26', name: 'Перевал — Серпантин',   distance: 185, duration: 150, durationLabel: '2:30',   notes: 'Перевірив тиск 2.4/2.6, сухий асфальт' },
    { date: '2026-11-18', name: 'Ендуро: Лісові просіки', distance: 64,  duration: 132, durationLabel: '2.2 м/г', notes: 'Заміна повітряного фільтра після виїзду' },
  ].forEach(d => db.moto.unshift({ id: uid() + DEMO_TAG, ...d }));

  const ex = (name, s, r, w) => ({ id: uid(), name, targetSets: s, targetReps: r, targetWeight: w });
  const dayA = { id: uid() + DEMO_TAG, name: 'День A — Жим і плечі', exercises: [ex('Жим лежачи', 4, 6, 100), ex('Жим гантелей під кутом', 4, 10, 34), ex('Махи гантелями', 3, 15, 12)] };
  const dayB = { id: uid() + DEMO_TAG, name: 'День B — Тяга та ноги', exercises: [ex('Присідання зі штангою', 4, 5, 125), ex('Тяга штанги в нахилі', 4, 8, 85), ex('Підтягування з вагою', 4, 8, 12.5)] };
  db.gym.schedules.push(dayA, dayB);

  [dayA, dayB].forEach((sched, idx) => {
    const dt = idx === 0 ? today : '2026-11-26';
    db.gym.workouts.unshift({
      id: uid() + DEMO_TAG,
      date: dt,
      scheduleId: sched.id,
      scheduleName: sched.name,
      name: sched.name,
      entries: sched.exercises.map(e => ({
        name: e.name, weight: e.targetWeight, sets: e.targetSets, reps: e.targetReps,
        tonnage: +(e.targetWeight * e.targetSets * e.targetReps).toFixed(2),
      })),
    });
  });

  db.nutrition = calcNutritionProfile({ gender: 'male', age: 29, height: 179, weight: 81, activity: '1.55', goal: 'maintain' });

  [
    { name: 'Вівсянка з протеїном і бананом', kcal: 440, protein: 34, fat: 9,  carbs: 56 },
    { name: 'Куряче філе з гречкою та салатом', kcal: 560, protein: 48, fat: 12, carbs: 62 },
    { name: 'Сир кисломолочний 5% з горіхами', kcal: 310, protein: 28, fat: 15, carbs: 14 },
  ].forEach(d => db.savedDishes.push({ id: uid() + DEMO_TAG, ...d }));

  [
    { date: today, meal: 'breakfast', name: 'Вівсянка з протеїном і бананом', kcal: 440, protein: 34, fat: 9,  carbs: 56 },
    { date: today, meal: 'lunch',     name: 'Куряче філе з гречкою та салатом', kcal: 560, protein: 48, fat: 12, carbs: 62 },
    { date: today, meal: 'snack',     name: 'Протеїновий батончик',             kcal: 210, protein: 20, fat: 7,  carbs: 18 },
  ].forEach(f => db.foodLog.unshift({ id: uid() + DEMO_TAG, ...f }));

  localSave();
  renderAll();
  toast('Демо-дані завантажено', 'success');
}

function clearDemoData() {
  db.bike          = db.bike.filter(r => !r.id.includes(DEMO_TAG));
  db.moto          = db.moto.filter(r => !r.id.includes(DEMO_TAG));
  db.gym.schedules = db.gym.schedules.filter(s => !s.id.includes(DEMO_TAG));
  db.gym.workouts  = db.gym.workouts.filter(w => !w.id.includes(DEMO_TAG));
  db.foodLog       = db.foodLog.filter(f => !f.id.includes(DEMO_TAG));
  db.savedDishes   = db.savedDishes.filter(d => !d.id.includes(DEMO_TAG));
  localSave();
  renderAll();
  toast('Демо-дані очищено', 'info');
}

function initLandingGuide() {
  const tabsWrap = document.querySelector('.guide-tabs');
  const runner   = document.querySelector('.guide-tab-runner');
  const tabs     = Array.from(document.querySelectorAll('.guide-tab'));
  const panels   = Array.from(document.querySelectorAll('.guide-panel'));
  if (!tabsWrap || !runner || !tabs.length) return;

  function moveRunner(tab) {
    if (!tab) return;
    runner.style.width = `${tab.offsetWidth}px`;
    runner.style.transform = `translateX(${tab.offsetLeft}px)`;
  }

  function activateGuideTab(targetTab) {
    const key = targetTab.dataset.guideTab;
    tabs.forEach(t => {
      const isActive = t === targetTab;
      t.classList.toggle('active', isActive);
      t.setAttribute('aria-selected', isActive ? 'true' : 'false');
    });
    panels.forEach(p => {
      const match = p.dataset.guidePanel === key;
      p.classList.toggle('active', match);
      p.hidden = !match;
    });
    moveRunner(targetTab);
  }

  tabs.forEach(tab => {
    tab.addEventListener('click', () => activateGuideTab(tab));
  });

  window.addEventListener('resize', () => {
    const active = tabs.find(t => t.classList.contains('active'));
    if (active) moveRunner(active);
  });

  document.querySelectorAll('[data-open-landing]').forEach(el => {
    el.addEventListener('click', () => {
      requestAnimationFrame(() => {
        const active = tabs.find(t => t.classList.contains('active'));
        if (active) moveRunner(active);
      });
    });
  });

  requestAnimationFrame(() => {
    const active = tabs.find(t => t.classList.contains('active')) || tabs[0];
    moveRunner(active);
  });
}

// ── 14. ІНІЦІАЛІЗАЦІЯ ────────────────────────────────────────
document.addEventListener('DOMContentLoaded', () => {
  localLoad();
  initGymDialog();
  initLandingNavigation();
  initLandingGuide();
  initFirebase();
  initTabs();
  initBikeForm();
  initMotoForm();
  initRunForm();
  initRoutePicker();
  initNutrition();

  ['btn-signin', 'btn-signin-landing'].forEach(id =>
    document.getElementById(id)?.addEventListener('click', signInWithGoogle));
  ['btn-signout', 'btn-signout-landing'].forEach(id =>
    document.getElementById(id)?.addEventListener('click', signOutUser));
  document.getElementById('btn-export')?.addEventListener('click', exportJSON);
  document.getElementById('btn-import')?.addEventListener('click', importJSON);
  document.getElementById('gym-log-filter')?.addEventListener('input', renderWorkouts);

  ['workout-modal', 'food-modal'].forEach(id => {
    document.getElementById(id)?.addEventListener('click', e => {
      if (e.target === e.currentTarget) {
        e.currentTarget.classList.add('hidden');
        document.body.classList.remove('modal-open');
      }
    });
  });

  renderAll();
});
