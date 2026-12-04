import { MEALS, NUTRIENTS, parseNumber, portion, totals, dayKey, fromOpenFoodFacts, dishPer100 } from './logic.js';

const STORE = 'kalorie.v1';
const SCANNER_URL = 'https://cdn.jsdelivr.net/npm/barcode-detector@3/ponyfill/+esm';

const defaults = () => ({ goals: { kcal: 2200, protein: 140, fat: 70, carbs: 250 }, products: [], days: {}, drafts: {} });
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

// ---------- widok główny ----------
function render() {
  const today = dayKey(new Date()) === dayKey(current);
  $('#dayLabel').textContent = today ? 'Dzisiaj' : current.toLocaleDateString('pl-PL', { weekday: 'short', day: 'numeric', month: 'long' });

  const sum = totals(entries());
  const g = state.goals;
  const bar = k => `<div class="bar"><i class="${sum[k] > g[k] ? 'over' : ''}" style="width:${g[k] ? Math.min(100, sum[k] / g[k] * 100) : 0}%"></i></div>`;
  const left = g.kcal - sum.kcal;
  $('#summary').innerHTML = `
    <div class="big">${r(sum.kcal)} <span class="muted">/ ${r(g.kcal)} kcal</span></div>
    ${bar('kcal')}
    <div class="muted">${left >= 0 ? `Zostało ${r(left)} kcal` : `Ponad cel o ${r(-left)} kcal`}</div>
    <div class="macros">${[['protein', 'Białko'], ['fat', 'Tłuszcz'], ['carbs', 'Węgle']].map(([k, label]) =>
      `<div><div class="muted">${label}</div><b>${r(sum[k])}</b> / ${r(g[k])} g${bar(k)}</div>`).join('')}</div>`;

  $('#meals').innerHTML = MEALS.map((meal, i) => {
    const list = entries().filter(e => e.meal === i);
    return `<section class="card">
      <div class="row"><div><h2>${meal}</h2><div class="muted">${r(totals(list).kcal)} kcal</div></div>
      <button class="primary" data-add="${i}">+ Dodaj</button></div>
      ${list.map(e => `<button class="item" data-entry="${e.id}">
        <span>${esc(e.product.name)}<br><span class="muted">${e.grams} g</span></span>
        <span>${r(portion(e.product, e.grams).kcal)} kcal</span></button>`).join('')}
    </section>`;
  }).join('');
}

// ---------- okno dialogowe ----------
let stopCamera = () => {};
let back = null; // gdy ustawione, dolny przycisk wraca do potrawy zamiast zamykać okno
function open(html) {
  stopCamera();
  sheet.innerHTML = html + `<div class="actions"><button type="button" data-close>${back ? 'Wróć do potrawy' : 'Zamknij'}</button></div>`;
  if (!sheet.open) sheet.showModal();
  sheet.scrollTop = 0;
}
sheet.addEventListener('close', () => { stopCamera(); back = null; });
sheet.addEventListener('click', e => {
  if (!e.target.closest('[data-close]')) return;
  if (back) back(); else sheet.close();
});

const itemButton = p => `<button class="item" data-id="${esc(p.id)}"><span>${esc(p.name)}${p.recipe ? '<br><span class="muted">potrawa</span>' : ''}</span><span class="muted">${r(p.kcal)} kcal/100 g</span></button>`;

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
    const found = state.products.filter(p => p.id !== exclude && p.name.toLocaleLowerCase('pl').includes(q)).slice(0, 30);
    $('#results').innerHTML = found.map(itemButton).join('') || '<p class="muted">Nic tu jeszcze nie ma.</p>';
  };
  list();
  $('#q').oninput = list;
  $('#results').onclick = e => {
    const b = e.target.closest('[data-id]');
    if (b) done(state.products.find(p => p.id === b.dataset.id));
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
  const saved = state.products.find(p => p.id === key);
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
    if (!confirm(saved ? 'Usunąć potrawę? Wpisy w dzienniku zostaną.' : 'Wyczyścić tę potrawę?')) return;
    delete state.drafts[key];
    if (saved) state.products = state.products.filter(p => p.id !== key);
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
      recipe: { ingredients: draft.ingredients, weight: draft.weight, servings: draft.servings },
    };
    const i = state.products.findIndex(p => p.id === dish.id);
    if (i < 0) state.products.unshift(dish); else state.products[i] = dish;
    delete state.drafts[key];
    save();
    done(dish);
  };
}

function ingredientForm(key, done, product, index) {
  const draft = state.drafts[key];
  open(`<h2>${esc(product.name)}</h2>
    <form><label for="grams">Ile gramów?</label><input id="grams" inputmode="decimal" value="${draft.ingredients[index]?.grams ?? ''}">
    <p class="error" id="err"></p>
    <div class="actions"><button class="primary">${index === undefined ? 'Dodaj składnik' : 'Zapisz'}</button>
    ${index === undefined ? '' : '<button type="button" class="danger" id="remove">Usuń składnik</button>'}</div></form>`);
  $('#grams').focus();
  const finish = () => { save(); dishForm(key, done); };
  if (index !== undefined) $('#remove').onclick = () => { draft.ingredients.splice(index, 1); finish(); };
  sheet.querySelector('form').onsubmit = e => {
    e.preventDefault();
    const grams = parseNumber($('#grams').value);
    if (!(grams > 0)) return $('#err').textContent = 'Podaj gramaturę większą od zera.';
    draft.ingredients[index ?? draft.ingredients.length] = { grams, product: snapshot(product) };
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

async function lookup(done, barcode) {
  const own = state.products.find(p => p.barcode === barcode);
  if (own) return done(own);
  open(`<p>Szukam kodu ${esc(barcode)}…</p>`);
  const marker = sheet.firstElementChild;
  let product = null, note = 'Nie ma tego produktu w bazie. Przepisz wartości z etykiety.';
  try {
    const fields = 'product_name,product_name_pl,brands,nutriments';
    const res = await fetch(`https://world.openfoodfacts.org/api/v2/product/${encodeURIComponent(barcode)}.json?fields=${fields}`, { signal: AbortSignal.timeout(10000) });
    if (!res.ok && res.status !== 404) throw new Error(`HTTP ${res.status}`);
    product = fromOpenFoodFacts(barcode, await res.json());
    if (product) note = 'Dane z Open Food Facts. Porównaj z etykietą przed zapisaniem.';
  } catch {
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
    <p class="error" id="err"></p>
    <div class="actions"><button class="primary">Zapisz produkt</button></div></form>`);
  sheet.querySelector('form').onsubmit = e => {
    e.preventDefault();
    const next = { id: product.id || uid(), barcode: product.barcode || '', name: $('#name').value.trim() };
    for (const k of NUTRIENTS) next[k] = parseNumber($(`#${k}`).value);
    if (!next.name || NUTRIENTS.some(k => Number.isNaN(next[k]))) return $('#err').textContent = 'Uzupełnij nazwę i wszystkie liczby.';
    if (next.kcal > 900 || next.protein + next.fat + next.carbs > 100.5) return $('#err').textContent = 'Te wartości są niemożliwe na 100 g. Sprawdź etykietę.';
    const i = state.products.findIndex(p => p.id === next.id);
    if (i < 0) state.products.unshift(next); else state.products[i] = next;
    save();
    done(next);
  };
}

function amountForm(meal, product, entry) {
  open(`<h2>${esc(product.name)}</h2>
    <form><label for="grams">Ile gramów?</label><input id="grams" inputmode="decimal" value="${entry?.grams ?? ''}" required>
    <label for="meal">Posiłek</label><select id="meal">${MEALS.map((m, i) => `<option value="${i}" ${i === meal ? 'selected' : ''}>${m}</option>`).join('')}</select>
    ${product.serving ? `<div class="actions"><button type="button" id="serving">1 porcja (${product.serving} g)</button></div>` : ''}
    <p id="preview"></p><p class="error" id="err"></p>
    <div class="actions"><button class="primary">${entry ? 'Zapisz' : 'Dodaj do dziennika'}</button>
    <button type="button" id="edit">${product.recipe || state.products.find(p => p.id === product.id)?.recipe ? 'Edytuj potrawę' : 'Popraw produkt'}</button>
    ${entry ? '<button type="button" class="danger" id="remove">Usuń wpis</button>' : ''}</div></form>`);
  const grams = () => parseNumber($('#grams').value);
  const preview = () => {
    const p = portion(product, grams() || 0);
    $('#preview').textContent = `${r(p.kcal)} kcal · B ${r(p.protein)} g · T ${r(p.fat)} g · W ${r(p.carbs)} g`;
  };
  preview();
  $('#grams').oninput = preview;
  $('#grams').focus();
  if (product.serving) $('#serving').onclick = () => { $('#grams').value = product.serving; preview(); };
  $('#edit').onclick = () => {
    const saved = state.products.find(p => p.id === product.id) || product;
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
    if (!(grams() > 0)) return $('#err').textContent = 'Podaj gramaturę większą od zera.';
    // kopia produktu we wpisie: późniejsza edycja produktu nie zmienia historii
    const next = { id: entry?.id || uid(), meal: Number($('#meal').value), grams: grams(), product: snapshot(product) };
    const list = entries();
    state.days[dayKey(current)] = entry ? list.map(x => x.id === entry.id ? next : x) : [...list, next];
    commit();
  };
}

function commit() { save(); sheet.close(); render(); }

function settings() {
  open(`<h2>Cele dzienne</h2><form>
    <div class="grid2">${FIELDS.map(([k, label]) => `<div><label for="${k}">${label}</label><input id="${k}" inputmode="decimal" value="${state.goals[k]}"></div>`).join('')}</div>
    <div class="actions"><button class="primary">Zapisz cele</button></div></form>
    <h2>Kopia zapasowa</h2>
    <div class="actions"><button id="export">Zapisz kopię</button><button id="import">Wczytaj kopię</button></div>
    <input type="file" id="file" accept="application/json,.json" hidden><p class="error" id="err"></p>`);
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
  const item = e.target.closest('[data-entry]');
  if (item) {
    const entry = entries().find(x => x.id === item.dataset.entry);
    amountForm(entry.meal, entry.product, entry);
  }
};
const shift = days => { current.setDate(current.getDate() + days); render(); };
$('#prevDay').onclick = () => shift(-1);
$('#nextDay').onclick = () => shift(1);
$('#dayLabel').onclick = () => { current = new Date(); render(); };
$('#openSettings').onclick = settings;

navigator.storage?.persist?.();
if ('serviceWorker' in navigator) navigator.serviceWorker.register('sw.js');
render();
