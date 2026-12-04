import { MEALS, NUTRIENTS, parseNumber, portion, totals, dayKey, fromOpenFoodFacts } from './logic.js';

const STORE = 'kalorie.v1';
const SCANNER_URL = 'https://cdn.jsdelivr.net/npm/barcode-detector@3/ponyfill/+esm';

const defaults = () => ({ goals: { kcal: 2200, protein: 140, fat: 70, carbs: 250 }, products: [], days: {} });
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
function open(html) {
  stopCamera();
  sheet.innerHTML = html + '<div class="actions"><button data-close>Zamknij</button></div>';
  if (!sheet.open) sheet.showModal();
  sheet.scrollTop = 0;
}
sheet.addEventListener('close', () => stopCamera());
sheet.addEventListener('click', e => { if (e.target.closest('[data-close]')) sheet.close(); });

function addMenu(meal) {
  open(`<h2>${MEALS[meal]}</h2>
    <div class="actions"><button class="primary" id="scan">Skanuj kod</button><button id="manual">Nowy produkt</button></div>
    <label for="code">Kod kreskowy ręcznie</label>
    <div class="row"><input id="code" inputmode="numeric" autocomplete="off"><button id="find">Szukaj</button></div>
    <label for="q">Moje produkty</label><input id="q" placeholder="Szukaj po nazwie" autocomplete="off">
    <div id="results"></div>`);
  const list = () => {
    const q = $('#q').value.trim().toLocaleLowerCase('pl');
    const found = state.products.filter(p => p.name.toLocaleLowerCase('pl').includes(q)).slice(0, 30);
    $('#results').innerHTML = found.map(p => `<button class="item" data-id="${p.id}"><span>${esc(p.name)}</span><span class="muted">${r(p.kcal)} kcal/100 g</span></button>`).join('')
      || '<p class="muted">Nic tu jeszcze nie ma.</p>';
  };
  list();
  $('#q').oninput = list;
  $('#results').onclick = e => {
    const b = e.target.closest('[data-id]');
    if (b) amountForm(meal, state.products.find(p => p.id === b.dataset.id));
  };
  $('#scan').onclick = () => scan(meal);
  $('#manual').onclick = () => productForm(meal, {});
  $('#find').onclick = () => {
    const code = $('#code').value.replace(/\D/g, '');
    if (code) lookup(meal, code);
  };
}

async function scan(meal) {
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
      if (hit && active) return lookup(meal, hit.rawValue);
      await new Promise(done => setTimeout(done, 150));
    }
  } catch (err) {
    if (!active) return;
    stopCamera();
    status.className = 'error';
    status.textContent = `Skaner nie działa (${err.name}: ${err.message}). Wpisz kod ręcznie.`;
  }
}

async function lookup(meal, barcode) {
  const own = state.products.find(p => p.barcode === barcode);
  if (own) return amountForm(meal, own);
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
  productForm(meal, product || { barcode }, note);
}

const FIELDS = [['kcal', 'Kalorie (kcal)'], ['protein', 'Białko (g)'], ['fat', 'Tłuszcz (g)'], ['carbs', 'Węglowodany (g)']];

function productForm(meal, product, note = '') {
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
    amountForm(meal, next);
  };
}

function amountForm(meal, product, entry) {
  open(`<h2>${esc(product.name)}</h2>
    <form><label for="grams">Ile gramów?</label><input id="grams" inputmode="decimal" value="${entry?.grams ?? ''}" required>
    <label for="meal">Posiłek</label><select id="meal">${MEALS.map((m, i) => `<option value="${i}" ${i === meal ? 'selected' : ''}>${m}</option>`).join('')}</select>
    <p id="preview"></p><p class="error" id="err"></p>
    <div class="actions"><button class="primary">${entry ? 'Zapisz' : 'Dodaj do dziennika'}</button>
    <button type="button" id="edit">Popraw produkt</button>
    ${entry ? '<button type="button" class="danger" id="remove">Usuń wpis</button>' : ''}</div></form>`);
  const grams = () => parseNumber($('#grams').value);
  const preview = () => {
    const p = portion(product, grams() || 0);
    $('#preview').textContent = `${r(p.kcal)} kcal · B ${r(p.protein)} g · T ${r(p.fat)} g · W ${r(p.carbs)} g`;
  };
  preview();
  $('#grams').oninput = preview;
  $('#grams').focus();
  $('#edit').onclick = () => productForm(meal, state.products.find(p => p.id === product.id) || product);
  if (entry) $('#remove').onclick = () => {
    state.days[dayKey(current)] = entries().filter(e => e.id !== entry.id);
    commit();
  };
  sheet.querySelector('form').onsubmit = e => {
    e.preventDefault();
    if (!(grams() > 0)) return $('#err').textContent = 'Podaj gramaturę większą od zera.';
    // kopia produktu we wpisie: późniejsza edycja produktu nie zmienia historii
    const next = { id: entry?.id || uid(), meal: Number($('#meal').value), grams: grams(), product: { ...product } };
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
