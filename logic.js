// Czysta logika, bez DOM — da się ją sprawdzić osobno.
export const MEALS = ['Śniadanie', 'II śniadanie', 'Obiad', 'Podwieczorek', 'Kolacja'];
export const NUTRIENTS = ['kcal', 'protein', 'fat', 'carbs'];

export function parseNumber(value) {
  const text = String(value ?? '').trim().replace(',', '.');
  if (text === '') return NaN;
  const n = Number(text);
  return Number.isFinite(n) && n >= 0 ? n : NaN;
}

// Wartości produktu są na 100 g; wpis w dzienniku ma gramaturę.
export function portion(per100, grams) {
  return Object.fromEntries(NUTRIENTS.map(k => [k, (per100[k] || 0) * grams / 100]));
}

export function totals(entries) {
  const sum = { kcal: 0, protein: 0, fat: 0, carbs: 0 };
  for (const e of entries) {
    const p = portion(e.product, e.grams);
    for (const k of NUTRIENTS) sum[k] += p[k];
  }
  return sum;
}

export function dayKey(date) {
  const pad = n => String(n).padStart(2, '0');
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;
}

// Odpowiedź Open Food Facts → produkt. Brakujące wartości zostają puste (null),
// żeby użytkownik uzupełnił je z etykiety zamiast po cichu liczyć zero.
export function fromOpenFoodFacts(barcode, json) {
  const p = json && json.product;
  if (!p) return null;
  const n = p.nutriments || {};
  const num = v => {
    const x = parseNumber(v);
    return Number.isNaN(x) ? null : Math.round(x * 10) / 10;
  };
  let kcal = num(n['energy-kcal_100g']);
  if (kcal === null) {
    const kj = num(n['energy-kj_100g'] ?? n['energy_100g']);
    if (kj !== null) kcal = Math.round(kj / 4.184);
  }
  // wielkość opakowania i porcji; mililitry traktujemy jak gramy
  const size = v => {
    const x = num(v);
    return x > 0 && x <= 5000 ? x : null;
  };
  const brand = (p.brands || '').split(',')[0].trim();
  const name = (p.product_name_pl || p.product_name || '').trim();
  return {
    barcode,
    name: [name, brand].filter(Boolean).join(' · '),
    kcal,
    protein: num(n.proteins_100g),
    fat: num(n.fat_100g),
    carbs: num(n.carbohydrates_100g),
    serving: size(p.serving_quantity),
    pack: size(p.product_quantity),
  };
}

// Miary domowe są orientacyjne: prawdziwa waga łyżki zależy od produktu.
const HOUSEHOLD = [['łyżeczka', 5], ['łyżka', 15], ['szklanka', 250]];

// Propozycje ilości dla produktu. Zawsze kończą się na zwykłych gramach.
export function measures(product) {
  const list = [];
  const add = (id, name, grams, approx = false) => { if (grams > 0) list.push({ id, name, grams, approx }); };
  add('serving', 'porcja', product.serving);
  add('pack', product.dish ? 'cała potrawa' : 'opakowanie', product.pack);
  const own = product.measure;
  if (own?.name) add('own', own.name, own.grams);
  for (const [name, grams] of HOUSEHOLD) {
    if (own?.name?.toLocaleLowerCase('pl') !== name) add(name, name, grams, true);
  }
  list.push({ id: 'g', name: 'gramy', grams: 1, approx: false });
  return list;
}

// Potrawa: wartości na 100 g liczone z wagi gotowego dania (po gotowaniu może być inna niż suma składników).
export function dishPer100(ingredients, weight) {
  const sum = totals(ingredients);
  return Object.fromEntries(NUTRIENTS.map(k => [k, Math.round(sum[k] / weight * 10000) / 100]));
}
