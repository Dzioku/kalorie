import { MEALS, NUTRIENTS, parseNumber, portion, totals, dayKey, fromOpenFoodFacts, dishPer100, measures } from './logic.js';
import * as sync from './sync.js';

const STORE = 'kalorie.v1';
const SCANNER_URL = 'https://cdn.jsdelivr.net/npm/barcode-detector@3/ponyfill/+esm';

const defaults = () => ({ goals: { kcal: 2200, protein: 140, fat: 70, carbs: 250 }, products: [], days: {}, drafts: {}, shared: [], profile: { name: '' } });
let user = null, syncError = '';
let state = load();
let current = new Date();

function load() {
  const raw = localStorage.getItem(STORE);
  return raw ? { ...defaults(), ...JSON.parse(raw) } : defaults();
}
function save() { localStorage.setItem(STORE, JSON.stringify(state)); }

const $ = sel => document.querySelector(sel);
const sheet = $('#sheet');
const esc = s => String(s ?? '').replace(/[&<>"']/g, c => `&#${c.charCodeAt(0)};`);
const r = n => Math.round(n);
const entries = () => state.days[dayKey(current)] || [];
const uid = () => Date.now().toString(36) + Math.random().toString(36).slice(2, 7);

// ---------- katalog: własne produkty + wspólne od drugiej osoby ----------
const isShared = id => state.shared.some(p => p.id === id);
function catalog() {
  const own = new Set(state.products.map(p => p.id));
  return [...state.products, ...state.shared.filter(p => !own.has(p.id))];
}
const findProduct = id => catalog().find(p => p.id === id);

function pushShared(p) {
  return sync.share({ ...p, sharedBy: state.profile.name || user.email, updatedAt: p.updatedAt || Date.now() });
}

// share: nowy produkt z kodem kreskowym od razu trafia do wspólnej bazy (gdy jesteś zalogowany)
function upsertProduct(p, { share = false } = {}) {
  p.updatedAt = Date.now();
  const i = state.products.findIndex(x => x.id === p.id);
  if (i < 0) state.products.unshift(p); else state.products[i] = p;
  save();
  if (!user) return;
  // zmiana wspólnego produktu trafia też do drugiej osoby
  if (isShared(p.id)) pushShared(p).catch(() => {});
  else if (share && p.barcode) {
    state.shared = [...state.shared, p];
    save();
    pushShared(p).catch(() => {});
  }
}

// Zwraca opis problemu z wartościami na 100 g albo '' gdy są w porządku.
function nutritionProblem(p) {
  if (NUTRIENTS.some(k => typeof p[k] !== 'number' || Number.isNaN(p[k]))) return 'Uzupełnij wszystkie liczby.';
  if (p.kcal > 900 || p.protein + p.fat + p.carbs > 100.5) return 'Te wartości są niemożliwe na 100 g. Sprawdź etykietę.';
  return '';
}

let noteFor = null; // jednorazowa informacja dla ekranu ilości, np. że produkt zapisał się sam

function onShared(list, err) {
  if (!list) { syncError = err?.code === 'permission-denied' ? 'Brak dostępu do wspólnej bazy. Sprawdź reguły w Firebase.' : 'Nie udało się pobrać wspólnych produktów.'; return; }
  syncError = '';
  state.shared = list;
  // nowsza wersja ze wspólnych zastępuje własną kopię
  for (const doc of list) {
    const i = state.products.findIndex(p => p.id === doc.id);
    if (i >= 0 && (doc.updatedAt || 0) > (state.products[i].updatedAt || 0)) state.products[i] = doc;
  }
  save();
}

const fmt = n => (Math.round(n * 10) / 10).toLocaleString('pl-PL');
const amountLabel = e => e.measure ? `${fmt(e.measure.qty)}× ${esc(e.measure.name)} (${fmt(e.grams)} g)` : `${fmt(e.grams)} g`;
const nums = s => `<div class="nums"><span>${r(s.kcal)} kcal</span><span>${fmt(s.protein)}</span><span>${fmt(s.fat)}</span><span>${fmt(s.carbs)}</span></div>`;

// ---------- widok główny ----------
function renderWeek() {
  const start = new Date(current);
  start.setDate(current.getDate() - (current.getDay() + 6) % 7); // poniedziałek
  const todayKey = dayKey(new Date()), selected = dayKey(current);
  $('#week').innerHTML = Array.from({ length: 7 }, (_, i) => {
    const d = new Date(start);
    d.setDate(start.getDate() + i);
    const k = dayKey(d);
    const cls = [k === selected && 'sel', k === todayKey && 'today'].filter(Boolean).join(' ');
    const label = d.toLocaleDateString('pl-PL', { weekday: 'short' })[0].toUpperCase();
    return `<button data-day="${k}" class="${cls}" aria-label="${d.toLocaleDateString('pl-PL', { weekday: 'long', day: 'numeric' })}"><span>${label}</span>
      <b class="${(state.days[k] || []).length ? 'done' : ''}">${d.getDate()}</b></button>`;
  }).join('');
}

const TOTALS = [['kcal', 'Kcal', 'kcal'], ['protein', 'Białko', 'g'], ['fat', 'Tł.', 'g'], ['carbs', 'Węgl.', 'g']];

const dayTitle = () => dayKey(new Date()) === dayKey(current) ? 'Dzisiaj' : current.toLocaleDateString('pl-PL', { weekday: 'long', day: 'numeric', month: 'long' });

function render() {
  $('#dayLabel').textContent = dayTitle();
  renderWeek();
  renderInbox();

  const sum = totals(entries());
  const g = state.goals;
  $('#totals').innerHTML = `<div class="wrap">${TOTALS.map(([k, label, unit]) => {
    const over = sum[k] > g[k];
    return `<div class="tot ${k} ${over ? 'over' : ''}">
      <div class="bar"><i class="${over ? 'over' : ''}" style="width:${g[k] ? Math.min(100, sum[k] / g[k] * 100) : 0}%"></i></div>
      ${label} <b>${r(sum[k])}</b><div class="muted">/${r(g[k])} ${unit}</div></div>`;
  }).join('')}</div>`;

  $('#meals').innerHTML = MEALS.map((meal, i) => {
    const list = entries().filter(e => e.meal === i);
    return `<section class="meal">
      <div class="meal-head"><div class="grow"><h2>${meal}</h2>${nums(totals(list))}</div>
        <div class="side"><button class="plus" data-add="${i}" aria-label="Dodaj do: ${meal}">+</button></div></div>
      ${list.map(e => `<div class="entry"><button class="entry-main" data-entry="${e.id}">
        <span class="name">${esc(e.product.name)}</span><span class="amt">${amountLabel(e)}</span>${nums(portion(e.product, e.grams))}</button>
        <button class="del" data-del="${e.id}" aria-label="Usuń: ${esc(e.product.name)}">✕</button></div>`).join('')}
    </section>`;
  }).join('');
}

function toast(text, undo) {
  const t = $('#toast');
  t.innerHTML = `<span>${esc(text)}</span><button type="button">Cofnij</button>`;
  t.hidden = false;
  clearTimeout(toast.timer);
  t.querySelector('button').onclick = () => { t.hidden = true; undo(); };
  toast.timer = setTimeout(() => { t.hidden = true; }, 5000);
}

function removeEntry(id) {
  const key = dayKey(current);
  const list = entries();
  const index = list.findIndex(e => e.id === id);
  if (index < 0) return;
  const [entry] = list.splice(index, 1);
  state.days[key] = list;
  save();
  render();
  toast(`Usunięto: ${entry.product.name}`, () => {
    (state.days[key] ||= []).splice(index, 0, entry);
    save();
    render();
  });
}

// ---------- okno dialogowe ----------
let stopCamera = () => {};
let back = null; // gdy ustawione, dolny przycisk wraca do potrawy zamiast zamykać okno
// Okno na cały ekran; pierwszy <h2> treści trafia do zielonego nagłówka obok strzałki „wróć”.
function open(html) {
  stopCamera();
  sheet.dataset.view = '';
  sheet.innerHTML = `<div class="sheet-head"><button type="button" class="back" data-close aria-label="Wróć">‹</button><div class="sheet-title"></div></div>
    <div class="sheet-body">${html}</div>`;
  const h2 = sheet.querySelector('.sheet-body > h2:first-child');
  if (h2) { sheet.querySelector('.sheet-title').innerHTML = h2.innerHTML; h2.remove(); }
  if (!sheet.open) sheet.showModal();
  sheet.scrollTop = 0;
}
sheet.addEventListener('close', () => { stopCamera(); back = null; });
sheet.addEventListener('click', e => {
  if (!e.target.closest('[data-close]')) return;
  if (back) back(); else sheet.close();
});

function itemButton(p) {
  const tags = [p.recipe && 'potrawa', isShared(p.id) && `wspólne${p.sharedBy ? ` · ${p.sharedBy}` : ''}`].filter(Boolean).join(' · ');
  return `<button class="item" data-id="${esc(p.id)}"><span>${esc(p.name)}${tags ? `<br><span class="muted">${esc(tags)}</span>` : ''}</span><span class="muted">${r(p.kcal)} kcal/100 g</span></button>`;
}

const BARCODE_ICON = '<svg viewBox="0 0 24 24" width="22" height="22" aria-hidden="true"><path d="M3 7V4h3M18 4h3v3M21 17v3h-3M6 20H3v-3M7 8v8M10 8v8M13 8v8M16 8v8" stroke="currentColor" stroke-width="1.8" fill="none" stroke-linecap="round"/></svg>';

// Ostatnie wpisy z dziennika, bez powtórzeń produktu (dla jednego posiłku albo wszystkich).
function recentEntries(meal) {
  const seen = new Set(), out = [];
  for (const day of Object.keys(state.days).sort().reverse()) {
    for (const e of [...state.days[day]].reverse()) {
      if ((meal !== undefined && e.meal !== meal) || seen.has(e.product.id)) continue;
      seen.add(e.product.id);
      out.push(e);
      if (out.length >= 8) return out;
    }
  }
  return out;
}

function lastUse(id) {
  for (const day of Object.keys(state.days).sort().reverse()) {
    const e = [...state.days[day]].reverse().find(x => x.product.id === id);
    if (e) return e;
  }
  return null;
}

// Wybór produktu: do dziennika albo jako składnik potrawy. done(produkt) mówi, co dalej.
// quickMeal: posiłek, do którego ✓ przy „ostatnio używanych” dodaje od razu.
function pickProduct(title, done, { subtitle = '', extra = '', exclude, quickMeal } = {}) {
  open(`<h2>${esc(title)}${subtitle ? `<small>${esc(subtitle)}</small>` : ''}</h2>
    <div class="search"><input id="q" type="search" placeholder="Szukaj albo wpisz kod kreskowy" autocomplete="off" enterkeyhint="search">
      <button type="button" id="scan" class="icon" aria-label="Skanuj kod kreskowy">${BARCODE_ICON}</button></div>
    <div class="chips filters" id="filters">${[['all', 'Wszystko'], ['products', 'Produkty'], ['dishes', 'Potrawy']].map(([f, label]) =>
      `<button type="button" data-f="${f}" aria-pressed="${f === 'all'}">${label}</button>`).join('')}</div>
    <div id="results"></div>
    <div class="bottombar"><button type="button" id="manual"><i>+</i>Nowy produkt</button>${extra}</div>`);
  let filter = 'all';
  const added = {}; // id wpisu z „ostatnich” -> id dodanego właśnie wpisu
  const recent = recentEntries(quickMeal).filter(e => e.product.id !== exclude);
  const keep = p => p.id !== exclude && (filter === 'all' || (filter === 'dishes') === !!p.recipe);
  const recentRow = e => `<div class="recent ${added[e.id] ? 'on' : ''}"><button type="button" class="item" data-recent="${esc(e.id)}">
      <span><span class="muted">↺</span> ${esc(e.product.name)}<br><span class="muted">${amountLabel(e)}</span></span>
      <span>${r(portion(e.product, e.grams).kcal)} kcal</span></button>
      ${quickMeal !== undefined ? `<button type="button" class="tick" data-tick="${esc(e.id)}" aria-label="Dodaj od razu: ${esc(e.product.name)}">✓</button>` : ''}</div>`;
  const list = () => {
    const q = $('#q').value.trim().toLocaleLowerCase('pl');
    const code = /^\d{8,14}$/.test(q);
    let html = code ? `<button type="button" class="item" id="findCode"><span>Szukaj kodu ${esc(q)}</span><span>›</span></button>` : '';
    if (!q) {
      const rec = recent.filter(e => keep(findProduct(e.product.id) || e.product));
      if (rec.length) html += `<p class="section">Ostatnio używane${quickMeal !== undefined ? ' w tym posiłku' : ''}:</p>${rec.map(recentRow).join('')}`;
      html += '<p class="section">Moje produkty i potrawy:</p>';
    }
    const found = catalog().filter(p => keep(p) && p.name.toLocaleLowerCase('pl').includes(q)).slice(0, 40);
    html += found.map(itemButton).join('') || (code ? '' : '<p class="muted">Nic nie znaleziono. Zeskanuj kod albo dodaj nowy produkt.</p>');
    $('#results').innerHTML = html;
  };
  list();
  $('#q').oninput = list;
  $('#q').onkeydown = e => {
    if (e.key !== 'Enter') return;
    e.preventDefault();
    if ($('#findCode')) $('#findCode').click(); else $('#q').blur();
  };
  $('#filters').onclick = e => {
    const b = e.target.closest('[data-f]');
    if (!b) return;
    filter = b.dataset.f;
    $('#filters').querySelectorAll('button').forEach(x => x.setAttribute('aria-pressed', x === b));
    list();
  };
  $('#results').onclick = e => {
    const tick = e.target.closest('[data-tick]');
    if (tick) {
      // ✓ dodaje z tą samą ilością co ostatnio; drugie dotknięcie cofa
      const src = recent.find(x => x.id === tick.dataset.tick);
      const key = dayKey(current);
      if (added[src.id]) {
        state.days[key] = entries().filter(x => x.id !== added[src.id]);
        delete added[src.id];
      } else {
        const p = findProduct(src.product.id) || src.product;
        const next = { id: uid(), meal: quickMeal, grams: src.grams, measure: src.measure, product: snapshot(p) };
        state.days[key] = [...entries(), next];
        added[src.id] = next.id;
      }
      save();
      render();
      return list();
    }
    if (e.target.closest('#findCode')) return lookup(done, $('#q').value.trim());
    const rec = e.target.closest('[data-recent]');
    if (rec) {
      const src = recent.find(x => x.id === rec.dataset.recent);
      return done(findProduct(src.product.id) || src.product);
    }
    const b = e.target.closest('[data-id]');
    if (b) done(findProduct(b.dataset.id));
  };
  $('#scan').onclick = () => scan(done);
  $('#manual').onclick = () => productForm(done, {});
}

function addMenu(meal) {
  const done = product => amountForm(meal, product);
  pickProduct(MEALS[meal], done, {
    subtitle: dayTitle(), quickMeal: meal,
    extra: `<button type="button" id="newDish"><i>+</i>${state.drafts.new ? 'Dokończ potrawę' : 'Nowa potrawa'}</button><button type="button" id="copy"><i>+</i>Kopiuj posiłek</button>`,
  });
  $('#newDish').onclick = () => dishForm('new', done);
  $('#copy').onclick = () => copyMenu(meal);
}

function copyMenu(meal) {
  const target = dayKey(current);
  const groups = Object.keys(state.days).sort().reverse().flatMap(day => MEALS.map((name, i) => ({
    day, i, name, list: state.days[day].filter(e => e.meal === i),
  }))).filter(g => g.list.length && !(g.day === target && g.i === meal)).slice(0, 30);
  open(`<h2>Kopiuj do: ${MEALS[meal]}</h2>
    ${groups.map((g, n) => `<button class="item" data-group="${n}"><span>${esc(new Date(`${g.day}T12:00`).toLocaleDateString('pl-PL', { weekday: 'short', day: 'numeric', month: 'long' }))} · ${g.name}<br>
      <span class="muted">${g.list.map(e => `${esc(e.product.name)} (${e.grams} g)`).join(', ')}</span></span>
      <span>${r(totals(g.list).kcal)} kcal</span></button>`).join('') || '<p class="muted">Nie ma jeszcze czego kopiować.</p>'}`);
  sheet.querySelectorAll('[data-group]').forEach(b => b.onclick = () => {
    const copies = groups[b.dataset.group].list.map(e => ({ ...e, id: uid(), meal }));
    state.days[target] = [...entries(), ...copies];
    commit();
  });
}

// ---------- potrawy ----------
const snapshot = ({ recipe, ...product }) => product;

// key: 'new' albo id edytowanej potrawy. Szkic zapisuje się, więc zamknięcie okna go nie gubi.
function dishForm(key, done) {
  back = null;
  const saved = findProduct(key);
  const draft = state.drafts[key] ||= saved
    ? { name: saved.name, ingredients: structuredClone(saved.recipe.ingredients), weight: saved.recipe.weight ?? '', servings: saved.recipe.servings ?? '' }
    : { name: '', ingredients: [], weight: '', servings: '' };
  save();
  const raw = draft.ingredients.reduce((s, i) => s + i.grams, 0);
  open(`<h2>${saved ? 'Edycja potrawy' : 'Nowa potrawa'}</h2>
    <form><label for="dname">Nazwa</label><input id="dname" value="${esc(draft.name)}">
    <label>Składniki (razem ${r(raw)} g)</label>
    ${draft.ingredients.map((i, n) => `<button type="button" class="item" data-ing="${n}"><span>${esc(i.product.name)}<br><span class="muted">${amountLabel(i)}</span></span><span>${r(portion(i.product, i.grams).kcal)} kcal</span></button>`).join('')}
    <div class="actions"><button type="button" id="addIng">+ Dodaj składnik</button></div>
    <div class="grid2"><div><label for="weight">Waga gotowej potrawy (g)</label><input id="weight" inputmode="decimal" placeholder="${r(raw)}" value="${esc(draft.weight)}"></div>
    <div><label for="servings">Liczba porcji</label><input id="servings" inputmode="decimal" placeholder="opcjonalnie" value="${esc(draft.servings)}"></div></div>
    <p id="preview"></p><p class="error" id="err"></p>
    <div class="actions"><button class="primary">Zapisz potrawę</button>
    <button type="button" class="danger" id="drop">${saved ? 'Usuń potrawę' : 'Wyczyść'}</button></div></form>`);
  const weight = () => $('#weight').value.trim() === '' ? raw : parseNumber($('#weight').value);
  const preview = () => {
    if (!draft.ingredients.length || !(weight() > 0)) return $('#preview').textContent = '';
    const p = dishPer100(draft.ingredients, weight());
    $('#preview').textContent = `Na 100 g: ${r(p.kcal)} kcal · B ${r(p.protein)} g · T ${r(p.fat)} g · W ${r(p.carbs)} g`;
  };
  preview();
  sheet.querySelector('form').oninput = () => {
    Object.assign(draft, { name: $('#dname').value, weight: $('#weight').value, servings: $('#servings').value });
    save();
    preview();
  };
  sheet.querySelectorAll('[data-ing]').forEach(b => b.onclick = () => {
    const n = Number(b.dataset.ing);
    back = () => dishForm(key, done);
    ingredientForm(key, done, draft.ingredients[n].product, n);
  });
  $('#addIng').onclick = () => {
    back = () => dishForm(key, done);
    pickProduct('Składnik', product => ingredientForm(key, done, product), { exclude: key });
  };
  $('#drop').onclick = () => {
    const shared = saved && isShared(key);
    if (!confirm(saved ? `Usunąć potrawę?${shared ? ' Zniknie też ze wspólnych.' : ''} Wpisy w dzienniku zostaną.` : 'Wyczyścić tę potrawę?')) return;
    if (shared && !user) return alert('Ta potrawa jest wspólna. Zaloguj się w ustawieniach, żeby ją usunąć.');
    delete state.drafts[key];
    if (saved) state.products = state.products.filter(p => p.id !== key);
    if (shared) { state.shared = state.shared.filter(p => p.id !== key); sync.unshare(key).catch(() => {}); }
    commit();
  };
  sheet.querySelector('form').onsubmit = e => {
    e.preventDefault();
    const name = draft.name.trim();
    const servings = String(draft.servings).trim() === '' ? null : parseNumber(draft.servings);
    if (!name || !draft.ingredients.length) return $('#err').textContent = 'Podaj nazwę i dodaj przynajmniej jeden składnik.';
    if (!(weight() > 0)) return $('#err').textContent = 'Waga potrawy musi być większa od zera.';
    if (servings !== null && !(servings > 0)) return $('#err').textContent = 'Liczba porcji musi być większa od zera.';
    const dish = {
      id: saved?.id || uid(), barcode: '', name, ...dishPer100(draft.ingredients, weight()),
      serving: servings ? Math.round(weight() / servings) : null,
      dish: true, pack: Math.round(weight()),
      recipe: { ingredients: draft.ingredients, weight: draft.weight, servings: draft.servings },
    };
    delete state.drafts[key];
    upsertProduct(dish);
    done(dish);
  };
}

function ingredientForm(key, done, product, index) {
  noteFor = null;
  const draft = state.drafts[key];
  const finish = () => { save(); dishForm(key, done); };
  const picker = amountPicker(product, draft.ingredients[index] || lastUse(product.id), amount => {
    draft.ingredients[index ?? draft.ingredients.length] = { ...amount, product: snapshot(product) };
    finish();
  });
  open(`<h2>${esc(product.name)}<small>składnik potrawy</small></h2>${picker.html}<p class="error" id="err"></p>
    ${index === undefined ? '' : '<div class="links"><button type="button" class="link danger" id="remove">Usuń składnik</button></div>'}`);
  picker.bind();
  if (index !== undefined) $('#remove').onclick = () => { draft.ingredients.splice(index, 1); finish(); };
}

// ---------- skaner i produkty ----------
// Czytnik kodów ładujemy zawczasu (z pamięci offline), żeby skaner otwierał się od razu.
let detectorPromise = null;
function getDetector() {
  detectorPromise ||= import(SCANNER_URL).then(async ({ BarcodeDetector }) => {
    const detector = new BarcodeDetector({ formats: ['ean_13', 'ean_8', 'upc_a', 'upc_e'] });
    const warm = document.createElement('canvas');
    warm.width = warm.height = 16;
    await detector.detect(warm).catch(() => {}); // pierwsze wywołanie ładuje moduł WASM
    return detector;
  }).catch(err => { detectorPromise = null; throw err; });
  return detectorPromise;
}

// Kod jest czytelny, gdy jest duży i ostry, więc: wysoka rozdzielczość, ciągłe ostrzenie i lekkie
// przybliżenie (telefon trzymany dalej łapie ostrość). Analizujemy tylko środkowy pas klatki
// w pełnej rozdzielczości — to kilkanaście razy szybsze niż cała klatka — a co kilka klatek
// próbujemy z lekkim obrotem, żeby przechylony kod też się łapał.
async function scan(done) {
  open(`<h2>Skaner</h2><div class="scanbox"><video playsinline muted></video><div class="aim"></div></div>
    <p id="status" class="muted">Uruchamiam aparat…</p>`);
  const video = sheet.querySelector('video');
  const status = $('#status');
  let active = true, stream;
  stopCamera = () => { active = false; stream?.getTracks().forEach(t => t.stop()); };
  try {
    const detectorReady = getDetector();
    stream = await navigator.mediaDevices.getUserMedia({
      video: { facingMode: 'environment', width: { ideal: 1920 }, height: { ideal: 1080 } },
    });
    if (!active) return stream.getTracks().forEach(t => t.stop());
    const track = stream.getVideoTracks()[0];
    try {
      const caps = track.getCapabilities?.() || {};
      const wanted = {};
      if (caps.focusMode?.includes('continuous')) wanted.focusMode = 'continuous';
      if (caps.zoom) wanted.zoom = Math.min(caps.zoom.max, Math.max(caps.zoom.min, 2));
      if (Object.keys(wanted).length) await track.applyConstraints({ advanced: [wanted] });
    } catch { /* aparat bez tych ustawień też zadziała */ }
    video.srcObject = stream;
    await video.play();
    const detector = await detectorReady;
    status.textContent = 'Ustaw kod w ramce.';
    const canvas = document.createElement('canvas');
    const ctx = canvas.getContext('2d', { willReadFrequently: true });
    const ANGLES = [0, 0, -10, 0, 10]; // głównie prosto, czasem z lekkim obrotem
    for (let n = 0; active; n++) {
      if (video.readyState >= 2 && video.videoWidth) {
        const vw = video.videoWidth, vh = video.videoHeight, side = Math.min(vw, vh);
        canvas.width = side;
        canvas.height = side * 0.5 | 0;
        ctx.setTransform(1, 0, 0, 1, canvas.width / 2, canvas.height / 2);
        ctx.rotate(-ANGLES[n % ANGLES.length] * Math.PI / 180);
        ctx.drawImage(video, -vw / 2, -vh / 2);
        const [hit] = await detector.detect(canvas);
        if (hit && active) return lookup(done, hit.rawValue);
      }
      await new Promise(next => requestAnimationFrame(next));
    }
  } catch (err) {
    if (!active) return;
    stopCamera();
    status.className = 'error';
    status.textContent = `Skaner nie działa (${err.name}: ${err.message}). Wpisz kod ręcznie.`;
  }
}

async function fetchProduct(barcode) {
  const fields = 'product_name,product_name_pl,brands,nutriments,serving_quantity,serving_size,quantity,product_quantity,product_quantity_unit';
  const res = await fetch(`https://world.openfoodfacts.org/api/v2/product/${encodeURIComponent(barcode)}.json?fields=${fields}`, { signal: AbortSignal.timeout(10000) });
  if (!res.ok && res.status !== 404) throw new Error(`HTTP ${res.status}`);
  return fromOpenFoodFacts(barcode, await res.json());
}

async function lookup(done, barcode) {
  const own = catalog().find(p => p.barcode === barcode);
  // produkty zapisane przed dodaniem miar jednorazowo uzupełniamy z bazy
  if (own && own.pack !== undefined) return done(own);
  open(`<p>Szukam kodu ${esc(barcode)}…</p>`);
  const marker = sheet.firstElementChild;
  let product = null, note = 'Nie ma tego produktu w bazie. Przepisz wartości z etykiety.';
  try {
    product = await fetchProduct(barcode);
    if (own) {
      if (product) { Object.assign(own, { pack: product.pack, serving: product.serving }); save(); }
      if (sheet.open && marker.isConnected) done(own);
      return;
    }
    if (product && !nutritionProblem(product)) {
      // komplet danych: zapisujemy od razu i przechodzimy do wyboru ilości
      product.id = uid();
      upsertProduct(product, { share: true });
      noteFor = { id: product.id, text: `Zapisano z Open Food Facts${user ? ' i dodano do wspólnych' : ''}. Jeśli coś nie zgadza się z etykietą, użyj „Popraw produkt”.` };
      if (sheet.open && marker.isConnected) done(product);
      return;
    }
    if (product) note = 'Open Food Facts ma niepełne lub błędne dane tego produktu. Uzupełnij je z etykiety.';
  } catch {
    if (own) {
      if (sheet.open && marker.isConnected) done(own);
      return;
    }
    note = 'Nie udało się połączyć z bazą. Możesz wpisać wartości ręcznie.';
  }
  // użytkownik mógł w międzyczasie zamknąć okno
  if (!sheet.open || !marker.isConnected) return;
  productForm(done, product || { barcode }, note);
}

const FIELDS = [['kcal', 'Kalorie (kcal)'], ['protein', 'Białko (g)'], ['fat', 'Tłuszcz (g)'], ['carbs', 'Węglowodany (g)']];

function productForm(done, product, note = '') {
  open(`<h2>Produkt</h2><p class="muted">${esc(note)}</p>
    <form><label for="name">Nazwa</label><input id="name" value="${esc(product.name)}" required>
    <p class="muted">Wartości na 100 g</p>
    <div class="grid2">${FIELDS.map(([k, label]) => `<div><label for="${k}">${label}</label><input id="${k}" inputmode="decimal" value="${product[k] ?? ''}" required></div>`).join('')}</div>
    <p class="muted">Miary (opcjonalnie, w gramach)</p>
    <div class="grid2"><div><label for="serving">1 porcja</label><input id="serving" inputmode="decimal" value="${product.serving ?? ''}"></div>
    <div><label for="pack">1 opakowanie</label><input id="pack" inputmode="decimal" value="${product.pack ?? ''}"></div>
    <div><label for="mname">Własna miara</label><input id="mname" placeholder="np. kromka" value="${esc(product.measure?.name)}"></div>
    <div><label for="mgrams">ile waży</label><input id="mgrams" inputmode="decimal" value="${product.measure?.grams ?? ''}"></div></div>
    <p class="error" id="err"></p>
    <div class="actions"><button class="primary">Zapisz produkt</button></div></form>`);
  sheet.querySelector('form').onsubmit = e => {
    e.preventDefault();
    const next = { id: product.id || uid(), barcode: product.barcode || '', name: $('#name').value.trim() };
    for (const k of NUTRIENTS) next[k] = parseNumber($(`#${k}`).value);
    if (!next.name) return $('#err').textContent = 'Podaj nazwę.';
    const problem = nutritionProblem(next);
    if (problem) return $('#err').textContent = problem;
    const optional = id => parseNumber($(`#${id}`).value) || null;
    Object.assign(next, { serving: optional('serving'), pack: optional('pack') });
    const mname = $('#mname').value.trim();
    if (mname && optional('mgrams')) next.measure = { name: mname, grams: optional('mgrams') };
    else if (mname || optional('mgrams')) return $('#err').textContent = 'Własna miara potrzebuje nazwy i wagi.';
    // nowy produkt z kodem (np. przepisany z etykiety) od razu trafia do wspólnych
    upsertProduct(next, { share: !product.id });
    done(next);
  };
}

// Wysyła wpis do dziennika drugiej osoby; potrawa idzie z przepisem, żeby mogła ją potem dojeść.
function sendMeal(entry) {
  const full = findProduct(entry.product.id);
  return sync.sendMeal({
    fromName: state.profile.name || user.email, day: dayKey(current), meal: entry.meal,
    grams: entry.grams, measure: entry.measure, product: full?.recipe ? full : entry.product,
  });
}

// ---------- wybór ilości (jak w Fitatu) ----------
// Gotowe wiersze (dotknięcie = wybór) + własna ilość w miarach albo gramach. pick({ grams, measure? }).
function amountPicker(product, previous, pick) {
  const list = measures(product);
  const gramsUnit = list.find(m => m.id === 'g');
  const kcalOf = g => r(portion(product, g).kcal);
  const quick = [];
  const addQuick = (qty, unit) => {
    if (unit && qty > 0 && !quick.some(q => q.unit.id === unit.id && q.qty === qty)) quick.push({ qty, unit });
  };
  const prevUnit = previous?.measure && list.find(m => m.id === previous.measure.id && m.grams === previous.measure.grams);
  if (prevUnit) addQuick(previous.measure.qty, prevUnit);
  else if (previous?.grams) addQuick(previous.grams, gramsUnit);
  for (const id of ['serving', 'pack', 'own']) addQuick(1, list.find(m => m.id === id));
  const startUnit = prevUnit || list.find(m => ['serving', 'pack', 'own'].includes(m.id)) || list.find(m => m.id === 'łyżka');
  const units = list.filter(m => m.id !== 'g');

  const html = `<div class="qrows">
    ${quick.map((q, i) => `<button type="button" class="qrow" data-quick="${i}"><span class="ql">${fmt(q.qty)} × ${esc(q.unit.name)}</span>
      <span class="qg">${fmt(q.qty * q.unit.grams)} g</span><span class="qk">${kcalOf(q.qty * q.unit.grams)} kcal</span><span class="go">›</span></button>`).join('')}
    <div class="qrow edit"><input id="qty" inputmode="decimal" aria-label="Ilość">
      <select id="unit" aria-label="Miara">${units.map(m => `<option value="${esc(m.id)}">× ${esc(m.name)}${m.approx ? ' ≈' : ''}</option>`).join('')}</select>
      <span class="qg" id="ug"></span><span class="qk" id="uk"></span><button type="button" class="go" id="pickUnit" aria-label="Wybierz tę ilość">›</button></div>
    <div class="qrow edit"><input id="grams" inputmode="decimal" aria-label="Gramy"><span class="ql">× g</span>
      <span class="qg"></span><span class="qk" id="gk"></span><button type="button" class="go" id="pickGrams" aria-label="Wybierz tę ilość">›</button></div>
  </div>${ringsHtml(product)}`;

  function bind() {
    $('#unit').value = startUnit.id;
    $('#qty').value = prevUnit ? previous.measure.qty : 1;
    $('#grams').value = previous && !prevUnit ? previous.grams : 100;
    const unitValue = () => {
      const unit = list.find(m => m.id === $('#unit').value);
      return { unit, qty: parseNumber($('#qty').value) };
    };
    const update = () => {
      const { unit, qty } = unitValue(), g = qty * unit.grams, gr = parseNumber($('#grams').value);
      $('#ug').textContent = g > 0 ? `${fmt(g)} g` : '';
      $('#uk').textContent = g > 0 ? `${kcalOf(g)} kcal` : '';
      $('#gk').textContent = gr > 0 ? `${kcalOf(gr)} kcal` : '';
    };
    ['qty', 'unit', 'grams'].forEach(id => { $(`#${id}`).oninput = update; });
    update();
    const emit = (qty, unit) => {
      const grams = Math.round(qty * unit.grams * 10) / 10;
      if (!(grams > 0)) return void ($('#err').textContent = 'Podaj ilość większą od zera.');
      pick({ grams, measure: unit.id === 'g' ? undefined : { id: unit.id, name: unit.name, grams: unit.grams, qty } });
    };
    sheet.querySelectorAll('[data-quick]').forEach(b => { b.onclick = () => emit(quick[b.dataset.quick].qty, quick[b.dataset.quick].unit); });
    $('#pickUnit').onclick = () => { const { unit, qty } = unitValue(); emit(qty, unit); };
    $('#pickGrams').onclick = () => emit(parseNumber($('#grams').value), gramsUnit);
    $('#qty').onkeydown = e => { if (e.key === 'Enter') { e.preventDefault(); $('#pickUnit').click(); } };
    $('#grams').onkeydown = e => { if (e.key === 'Enter') { e.preventDefault(); $('#pickGrams').click(); } };
  }
  return { html, bind };
}

// Kółka makro: wypełnienie = udział składnika w energii, jak w Fitatu.
function ringsHtml(product) {
  const per = product.dish && product.serving ? { label: '1 × porcja', g: product.serving } : { label: '100 g', g: 100 };
  const p = portion(product, per.g);
  const energy = p.protein * 4 + p.fat * 9 + p.carbs * 4 || 1;
  const C = 2 * Math.PI * 17;
  const ring = (k, label, factor) => `<div class="mring ${k}"><svg viewBox="0 0 40 40" aria-hidden="true"><circle cx="20" cy="20" r="17" class="track"/>
    <circle cx="20" cy="20" r="17" class="arc" stroke-dasharray="${C * Math.min(1, p[k] * factor / energy)} ${C}" transform="rotate(-90 20 20)"/></svg>
    <b>${fmt(p[k])}<br>g</b><span>${label}</span></div>`;
  return `<p class="section">W ${per.label}:</p><div class="mrings"><div class="mring"><div class="kcbig">${r(p.kcal)}</div><span>Kalorie</span></div>
    ${ring('protein', 'Białka', 4)}${ring('fat', 'Tłuszcze', 9)}${ring('carbs', 'Węglow.', 4)}</div>`;
}

const ingredientsHtml = dish => !dish.recipe ? '' : `<p class="section">Składniki (cała potrawa${dish.recipe.servings ? `, porcje: ${esc(dish.recipe.servings)}` : ''}):</p>
  ${dish.recipe.ingredients.map(i => `<div class="ingrow"><span>${esc(i.product.name)}</span><span class="muted">${amountLabel(i)}</span></div>`).join('')}`;

// opts.incoming: posiłek odebrany od drugiej osoby (podpowiada ilość, po dodaniu znika ze skrzynki)
function amountForm(meal, product, entry, opts = {}) {
  const canSend = user && sync.configured;
  const full = findProduct(product.id) || product;
  const note = noteFor?.id === product.id ? noteFor.text : '';
  noteFor = null;
  const picker = amountPicker(product, entry || opts.incoming || lastUse(product.id), amount => {
    // kopia produktu we wpisie: późniejsza edycja produktu nie zmienia historii
    const next = { id: entry?.id || uid(), meal: Number($('#meal').value), ...amount, product: snapshot(product) };
    const list = entries();
    state.days[dayKey(current)] = entry ? list.map(x => x.id === entry.id ? next : x) : [...list, next];
    if ($('#sendToo')?.checked) sendMeal(next).catch(() => alert('Nie udało się wysłać posiłku drugiej osobie. Spróbuj z wpisu w dzienniku.'));
    if (opts.incoming) {
      // potrawę zapamiętujemy, żeby dało się zalogować kolejną porcję
      if (product.recipe && !findProduct(product.id)) upsertProduct({ ...product });
      inbox = inbox.filter(m => m.id !== opts.incoming.id);
      sync.deleteMeal(opts.incoming.id).catch(() => {});
    }
    commit();
  });
  open(`<h2>${esc(product.name)}${entry ? '<small>zmień ilość</small>' : ''}</h2>
    ${opts.incoming ? `<p class="muted">Od: ${esc(opts.incoming.fromName)}. Wybierz, ile zjadłeś(-aś).</p>` : ''}
    ${note ? `<p class="muted">${esc(note)}</p>` : ''}
    <div class="mealpick"><label for="meal">Posiłek</label><select id="meal">${MEALS.map((m, i) => `<option value="${i}" ${i === meal ? 'selected' : ''}>${m}</option>`).join('')}</select></div>
    ${canSend && !entry && !opts.incoming ? '<label class="check"><input type="checkbox" id="sendToo"> Dodaj to samo drugiej osobie</label>' : ''}
    ${picker.html}<p class="error" id="err"></p>
    ${ingredientsHtml(full)}
    <div class="links">
      <button type="button" class="link" id="edit">${full.recipe ? 'Edytuj potrawę' : 'Popraw produkt'}</button>
      ${canSend && entry ? '<button type="button" class="link" id="sendMeal">Wyślij drugiej osobie</button>' : ''}
      ${user && findProduct(product.id) ? `<button type="button" class="link" id="share">${isShared(product.id) ? 'Przestań udostępniać' : 'Udostępnij produkt'}</button>` : ''}
      ${entry ? '<button type="button" class="link danger" id="remove">Usuń wpis</button>' : ''}
    </div><p class="muted" id="shareStatus"></p>`);
  picker.bind();
  if ($('#sendMeal')) $('#sendMeal').onclick = async () => {
    const b = $('#sendMeal'), status = $('#shareStatus');
    b.disabled = true;
    try {
      await sendMeal(entry);
      status.textContent = 'Wysłane. Druga osoba zobaczy ten posiłek na górze swojego dziennika.';
    } catch (err) {
      status.textContent = err?.code === 'permission-denied' ? 'Brak dostępu. Sprawdź reguły w Firebase.' : 'Nie udało się. Sprawdź internet.';
    }
    b.disabled = false;
  };
  if ($('#share')) $('#share').onclick = async () => {
    const b = $('#share'), status = $('#shareStatus');
    const saved = findProduct(product.id);
    b.disabled = true;
    try {
      if (isShared(saved.id)) {
        await sync.unshare(saved.id);
        state.shared = state.shared.filter(p => p.id !== saved.id);
        // druga osoba traci go z listy, więc zostawiamy sobie własną kopię
        if (!state.products.some(p => p.id === saved.id)) upsertProduct({ ...saved });
        status.textContent = 'Już nie jest udostępniane.';
      } else {
        await pushShared(saved);
        state.shared = [...state.shared, saved];
        status.textContent = 'Udostępnione. Druga osoba zobaczy to na liście „Moje produkty i potrawy”.';
      }
      save();
      b.textContent = isShared(saved.id) ? 'Przestań udostępniać' : 'Udostępnij produkt';
    } catch (err) {
      status.textContent = err?.code === 'permission-denied' ? 'Brak dostępu. Sprawdź reguły w Firebase.' : 'Nie udało się. Sprawdź internet.';
    }
    b.disabled = false;
  };
  $('#edit').onclick = () => {
    const saved = findProduct(product.id) || product;
    // po poprawce wracamy do tego samego wpisu, żeby nie dodać go drugi raz
    const done = next => amountForm(meal, next, entry);
    if (saved.recipe) dishForm(saved.id, done); else productForm(done, saved);
  };
  if (entry) $('#remove').onclick = () => {
    state.days[dayKey(current)] = entries().filter(e => e.id !== entry.id);
    commit();
  };
}

// ---------- posiłki odebrane od drugiej osoby ----------
let inbox = [];
function renderInbox() {
  $('#inbox').innerHTML = inbox.map(m => `<section class="inbox-card">
    <div class="muted">Od: ${esc(m.fromName)} · ${MEALS[m.meal] || ''}, ${esc(new Date(`${m.day}T12:00`).toLocaleDateString('pl-PL', { day: 'numeric', month: 'long' }))}</div>
    <div class="name">${esc(m.product.name)}</div>
    <div class="muted">${amountLabel(m)} · ${r(portion(m.product, m.grams).kcal)} kcal</div>
    <div class="actions"><button class="primary" data-accept="${esc(m.id)}">Dodaj do dziennika</button><button data-reject="${esc(m.id)}">Odrzuć</button></div>
  </section>`).join('');
}
$('#inbox').onclick = e => {
  const accept = e.target.closest('[data-accept]'), reject = e.target.closest('[data-reject]');
  if (accept) {
    const m = inbox.find(x => x.id === accept.dataset.accept);
    current = new Date(`${m.day}T12:00`);
    render();
    amountForm(m.meal, m.product, null, { incoming: m });
  } else if (reject && confirm('Odrzucić ten posiłek?')) {
    inbox = inbox.filter(x => x.id !== reject.dataset.reject);
    renderInbox();
    sync.deleteMeal(reject.dataset.reject).catch(() => {});
  }
};

function commit() { save(); sheet.close(); render(); }

// ---------- konto do udostępniania ----------
function accountSection() {
  if (!sync.configured) return '<p class="muted">Udostępnianie nie jest jeszcze skonfigurowane.</p>';
  const error = syncError ? `<p class="error">${esc(syncError)}</p>` : '';
  if (!user) return `<form id="login">
    <label for="email">E-mail</label><input id="email" type="email" autocomplete="username" required>
    <label for="password">Hasło</label><input id="password" type="password" autocomplete="current-password" required>
    <p class="error" id="loginErr"></p>${error}
    <div class="actions"><button class="primary">Zaloguj</button></div></form>`;
  return `<p>Zalogowano: ${esc(user.email)}</p>
    <label for="pname">Twoje imię (widzi je druga osoba)</label>
    <div class="row"><input id="pname" value="${esc(state.profile.name)}" autocomplete="off"><button type="button" id="saveName">Zapisz</button></div>
    <p class="muted">Wspólnych pozycji: ${state.shared.length}. Twój identyfikator: <span style="user-select:all">${esc(user.uid)}</span></p>${error}
    <div class="actions"><button type="button" id="logout">Wyloguj</button></div>`;
}

function bindAccount() {
  if ($('#login')) $('#login').onsubmit = async e => {
    e.preventDefault();
    const err = $('#loginErr');
    err.textContent = 'Loguję…';
    try {
      await sync.signIn($('#email').value.trim(), $('#password').value);
    } catch (x) {
      if (!err.isConnected) return;
      err.textContent = x?.code === 'auth/network-request-failed' ? 'Brak internetu.'
        : x?.code === 'auth/too-many-requests' ? 'Za dużo prób. Spróbuj za chwilę.'
        : 'Zły e-mail lub hasło.';
    }
  };
  if ($('#saveName')) $('#saveName').onclick = () => {
    state.profile.name = $('#pname').value.trim();
    save();
    $('#saveName').textContent = 'Zapisano';
  };
  if ($('#logout')) $('#logout').onclick = () => sync.signOut();
}

// gdy zmieni się stan logowania przy otwartych ustawieniach, odśwież je
const refreshSettings = () => { if (sheet.open && sheet.dataset.view === 'settings') settings(); };

function settings() {
  open(`<h2>Ustawienia</h2><h3>Cele dzienne</h3><form>
    <div class="grid2">${FIELDS.map(([k, label]) => `<div><label for="${k}">${label}</label><input id="${k}" inputmode="decimal" value="${state.goals[k]}"></div>`).join('')}</div>
    <div class="actions"><button class="primary">Zapisz cele</button></div></form>
    <h3>Wspólne produkty i potrawy</h3>${accountSection()}
    <h3>Kopia zapasowa</h3>
    <div class="actions"><button id="export">Zapisz kopię</button><button id="import">Wczytaj kopię</button></div>
    <input type="file" id="file" accept="application/json,.json" hidden><p class="error" id="err"></p>`);
  sheet.dataset.view = 'settings';
  bindAccount();
  sheet.querySelector('form').onsubmit = e => {
    e.preventDefault();
    for (const k of NUTRIENTS) {
      const v = parseNumber($(`#${k}`).value);
      if (!Number.isNaN(v)) state.goals[k] = v;
    }
    commit();
  };
  $('#export').onclick = () => {
    const a = document.createElement('a');
    a.href = URL.createObjectURL(new Blob([JSON.stringify(state)], { type: 'application/json' }));
    a.download = `kalorie-${dayKey(new Date())}.json`;
    a.click();
    setTimeout(() => URL.revokeObjectURL(a.href), 1000);
  };
  $('#import').onclick = () => $('#file').click();
  $('#file').onchange = async e => {
    try {
      const data = JSON.parse(await e.target.files[0].text());
      if (!Array.isArray(data.products) || typeof data.days !== 'object' || !data.goals) throw new Error('format');
      if (!confirm('Zastąpić obecne dane danymi z kopii?')) return;
      state = { ...defaults(), ...data };
      commit();
    } catch {
      $('#err').textContent = 'To nie jest poprawna kopia z tej aplikacji.';
    }
  };
}

$('#meals').onclick = e => {
  const add = e.target.closest('[data-add]');
  if (add) return addMenu(Number(add.dataset.add));
  const del = e.target.closest('[data-del]');
  if (del) return removeEntry(del.dataset.del);
  const item = e.target.closest('[data-entry]');
  if (item) {
    const entry = entries().find(x => x.id === item.dataset.entry);
    amountForm(entry.meal, entry.product, entry);
  }
};
const shift = days => { current.setDate(current.getDate() + days); render(); };
$('#prevDay').onclick = () => shift(-7);
$('#nextDay').onclick = () => shift(7);
$('#week').onclick = e => {
  const b = e.target.closest('[data-day]');
  if (b) { current = new Date(`${b.dataset.day}T12:00`); render(); }
};
$('#dayLabel').onclick = () => { current = new Date(); render(); };
$('#openSettings').onclick = settings;

// skaner przygotowujemy w tle chwilę po starcie
setTimeout(() => getDetector().catch(() => {}), 1500);

sync.init(
  u => { user = u; if (!u) { inbox = []; renderInbox(); } refreshSettings(); },
  (list, err) => { onShared(list, err); refreshSettings(); },
  list => { inbox = list; renderInbox(); },
).catch(() => { syncError = 'Nie udało się uruchomić udostępniania (brak internetu?).'; });

navigator.storage?.persist?.();
if ('serviceWorker' in navigator) {
  // po aktualizacji przeładuj raz, żeby wszystkie pliki były z tej samej wersji
  const updating = !!navigator.serviceWorker.controller;
  navigator.serviceWorker.addEventListener('controllerchange', () => { if (updating) location.reload(); });
  navigator.serviceWorker.register('sw.js');
}
render();
