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

function upsertProduct(p) {
  p.updatedAt = Date.now();
  const i = state.products.findIndex(x => x.id === p.id);
  if (i < 0) state.products.unshift(p); else state.products[i] = p;
  save();
  // zmiana wspólnego produktu trafia też do drugiej osoby
  if (user && isShared(p.id)) pushShared(p).catch(() => {});
}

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

function render() {
  const today = dayKey(new Date()) === dayKey(current);
  $('#dayLabel').textContent = today ? 'Dzisiaj' : current.toLocaleDateString('pl-PL', { weekday: 'long', day: 'numeric', month: 'long' });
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
function open(html) {
  stopCamera();
  sheet.dataset.view = '';
  sheet.innerHTML = html + `<div class="actions"><button type="button" data-close>${back ? 'Wróć do potrawy' : 'Zamknij'}</button></div>`;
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

// Wybór produktu: do dziennika albo jako składnik potrawy. done(produkt) mówi, co dalej.
function pickProduct(title, done, { buttons = '', exclude } = {}) {
  open(`<h2>${esc(title)}</h2>
    <div class="actions"><button class="primary" id="scan">Skanuj kod</button><button id="manual">Nowy produkt</button>${buttons}</div>
    <label for="code">Kod kreskowy ręcznie</label>
    <div class="row"><input id="code" inputmode="numeric" autocomplete="off"><button id="find">Szukaj</button></div>
    <label for="q">Moje produkty i potrawy</label><input id="q" placeholder="Szukaj po nazwie" autocomplete="off">
    <div id="results"></div>`);
  const list = () => {
    const q = $('#q').value.trim().toLocaleLowerCase('pl');
    const found = catalog().filter(p => p.id !== exclude && p.name.toLocaleLowerCase('pl').includes(q)).slice(0, 30);
    $('#results').innerHTML = found.map(itemButton).join('') || '<p class="muted">Nic tu jeszcze nie ma.</p>';
  };
  list();
  $('#q').oninput = list;
  $('#results').onclick = e => {
    const b = e.target.closest('[data-id]');
    if (b) done(findProduct(b.dataset.id));
  };
  $('#scan').onclick = () => scan(done);
  $('#manual').onclick = () => productForm(done, {});
  $('#find').onclick = () => {
    const code = $('#code').value.replace(/\D/g, '');
    if (code) lookup(done, code);
  };
}

function addMenu(meal) {
  const done = product => amountForm(meal, product);
  pickProduct(MEALS[meal], done, {
    buttons: `<button id="newDish">${state.drafts.new ? 'Dokończ potrawę' : 'Nowa potrawa'}</button><button id="copy">Kopiuj posiłek</button>`,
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
    ${draft.ingredients.map((i, n) => `<button type="button" class="item" data-ing="${n}"><span>${esc(i.product.name)}<br><span class="muted">${i.grams} g</span></span><span>${r(portion(i.product, i.grams).kcal)} kcal</span></button>`).join('')}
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
  const draft = state.drafts[key];
  open(`<h2>${esc(product.name)}</h2>
    <form>${amountFields()}
    <p class="error" id="err"></p>
    <div class="actions"><button class="primary">${index === undefined ? 'Dodaj składnik' : 'Zapisz'}</button>
    ${index === undefined ? '' : '<button type="button" class="danger" id="remove">Usuń składnik</button>'}</div></form>`);
  const amount = bindAmount(product, draft.ingredients[index]);
  const finish = () => { save(); dishForm(key, done); };
  if (index !== undefined) $('#remove').onclick = () => { draft.ingredients.splice(index, 1); finish(); };
  sheet.querySelector('form').onsubmit = e => {
    e.preventDefault();
    if (!(amount().grams > 0)) return $('#err').textContent = 'Podaj ilość większą od zera.';
    draft.ingredients[index ?? draft.ingredients.length] = { ...amount(), product: snapshot(product) };
    finish();
  };
}

// ---------- skaner i produkty ----------
async function scan(done) {
  open(`<h2>Skaner</h2><video playsinline muted></video><p id="status" class="muted">Uruchamiam aparat…</p>`);
  const video = sheet.querySelector('video');
  const status = $('#status');
  let active = true, stream;
  stopCamera = () => { active = false; stream?.getTracks().forEach(t => t.stop()); };
  try {
    stream = await navigator.mediaDevices.getUserMedia({ video: { facingMode: 'environment', width: { ideal: 1280 } } });
    if (!active) return stream.getTracks().forEach(t => t.stop());
    video.srcObject = stream;
    await video.play();
    const { BarcodeDetector } = await import(SCANNER_URL);
    const detector = new BarcodeDetector({ formats: ['ean_13', 'ean_8', 'upc_a', 'upc_e'] });
    status.textContent = 'Skieruj aparat na kod kreskowy.';
    while (active) {
      const [hit] = await detector.detect(video);
      if (hit && active) return lookup(done, hit.rawValue);
      await new Promise(next => setTimeout(next, 150));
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
    if (product) note = 'Dane z Open Food Facts. Porównaj z etykietą przed zapisaniem.';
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
    if (!next.name || NUTRIENTS.some(k => Number.isNaN(next[k]))) return $('#err').textContent = 'Uzupełnij nazwę i wszystkie liczby.';
    if (next.kcal > 900 || next.protein + next.fat + next.carbs > 100.5) return $('#err').textContent = 'Te wartości są niemożliwe na 100 g. Sprawdź etykietę.';
    const optional = id => parseNumber($(`#${id}`).value) || null;
    Object.assign(next, { serving: optional('serving'), pack: optional('pack') });
    const mname = $('#mname').value.trim();
    if (mname && optional('mgrams')) next.measure = { name: mname, grams: optional('mgrams') };
    else if (mname || optional('mgrams')) return $('#err').textContent = 'Własna miara potrzebuje nazwy i wagi.';
    upsertProduct(next);
    done(next);
  };
}

// ---------- wybór ilości ----------
const amountFields = () => `<label>Miara</label><div class="chips" id="units"></div>
  <label for="qty" id="qtyLabel"></label><input id="qty" inputmode="decimal">
  <div class="chips" id="quick"></div>
  <p id="preview"></p>`;

// Ożywia pola ilości; zwraca funkcję dającą { grams, measure? }.
function bindAmount(product, previous) {
  const list = measures(product);
  const kept = previous?.measure && list.find(m => m.id === previous.measure.id && m.grams === previous.measure.grams);
  let unit = kept || list.find(m => m.id === (previous ? 'g' : 'serving')) || list.at(-1);
  $('#qty').value = kept ? previous.measure.qty : previous ? previous.grams : unit.id === 'g' ? 100 : 1;

  const value = () => {
    const qty = parseNumber($('#qty').value);
    const grams = Math.round(qty * unit.grams * 10) / 10;
    return { grams, measure: unit.id === 'g' ? undefined : { id: unit.id, name: unit.name, grams: unit.grams, qty } };
  };
  const preview = () => {
    const { grams } = value();
    const p = portion(product, grams || 0);
    $('#preview').innerHTML = `<b>${r(p.kcal)} kcal</b> w ${grams || 0} g · B ${r(p.protein)} g · T ${r(p.fat)} g · W ${r(p.carbs)} g`;
  };
  const draw = () => {
    $('#units').innerHTML = list.map(m => `<button type="button" data-unit="${m.id}" aria-pressed="${m === unit}">${esc(m.name)}${m.id === 'g' ? '' : `<span class="muted">${m.approx ? '≈ ' : ''}${m.grams} g</span>`}</button>`).join('');
    $('#qtyLabel').textContent = unit.id === 'g' ? 'Ile gramów?' : `Ile razy: ${unit.name}?`;
    $('#quick').innerHTML = (unit.id === 'g' ? [50, 100, 150, 200] : [0.5, 1, 2, 3]).map(n => `<button type="button" data-qty="${n}">${String(n).replace('.', ',')}</button>`).join('');
    preview();
  };
  $('#units').onclick = e => {
    const b = e.target.closest('[data-unit]');
    if (!b) return;
    const grams = value().grams;
    unit = list.find(m => m.id === b.dataset.unit);
    $('#qty').value = unit.id === 'g' ? grams || 100 : 1;
    draw();
  };
  $('#quick').onclick = e => {
    const b = e.target.closest('[data-qty]');
    if (b) { $('#qty').value = b.dataset.qty; preview(); }
  };
  $('#qty').oninput = preview;
  draw();
  return value;
}

// Wysyła wpis do dziennika drugiej osoby; potrawa idzie z przepisem, żeby mogła ją potem dojeść.
function sendMeal(entry) {
  const full = findProduct(entry.product.id);
  return sync.sendMeal({
    fromName: state.profile.name || user.email, day: dayKey(current), meal: entry.meal,
    grams: entry.grams, measure: entry.measure, product: full?.recipe ? full : entry.product,
  });
}

// opts.incoming: posiłek odebrany od drugiej osoby (podpowiada ilość, po dodaniu znika ze skrzynki)
function amountForm(meal, product, entry, opts = {}) {
  const canSend = user && sync.configured;
  open(`<h2>${esc(product.name)}</h2>
    ${opts.incoming ? `<p class="muted">Od: ${esc(opts.incoming.fromName)}. Możesz zmienić ilość przed dodaniem.</p>` : ''}
    <form>${amountFields()}
    <label for="meal">Posiłek</label><select id="meal">${MEALS.map((m, i) => `<option value="${i}" ${i === meal ? 'selected' : ''}>${m}</option>`).join('')}</select>
    ${canSend && !entry && !opts.incoming ? '<label class="check"><input type="checkbox" id="sendToo"> Dodaj to samo drugiej osobie</label>' : ''}
    <p class="error" id="err"></p>
    <div class="actions"><button class="primary">${entry ? 'Zapisz' : 'Dodaj do dziennika'}</button>
    ${canSend && entry ? '<button type="button" id="sendMeal">Wyślij drugiej osobie</button>' : ''}
    <button type="button" id="edit">${product.recipe || findProduct(product.id)?.recipe ? 'Edytuj potrawę' : 'Popraw produkt'}</button>
    ${user && findProduct(product.id) ? `<button type="button" id="share">${isShared(product.id) ? 'Przestań udostępniać' : 'Udostępnij'}</button>` : ''}
    ${entry ? '<button type="button" class="danger" id="remove">Usuń wpis</button>' : ''}</div>
    <p class="muted" id="shareStatus"></p></form>`);
  const amount = bindAmount(product, entry || opts.incoming);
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
      b.textContent = isShared(saved.id) ? 'Przestań udostępniać' : 'Udostępnij';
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
  sheet.querySelector('form').onsubmit = e => {
    e.preventDefault();
    if (!(amount().grams > 0)) return $('#err').textContent = 'Podaj ilość większą od zera.';
    // kopia produktu we wpisie: późniejsza edycja produktu nie zmienia historii
    const next = { id: entry?.id || uid(), meal: Number($('#meal').value), ...amount(), product: snapshot(product) };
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
  open(`<h2>Cele dzienne</h2><form>
    <div class="grid2">${FIELDS.map(([k, label]) => `<div><label for="${k}">${label}</label><input id="${k}" inputmode="decimal" value="${state.goals[k]}"></div>`).join('')}</div>
    <div class="actions"><button class="primary">Zapisz cele</button></div></form>
    <h2>Wspólne produkty i potrawy</h2>${accountSection()}
    <h2>Kopia zapasowa</h2>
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
