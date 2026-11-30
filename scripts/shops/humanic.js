/*
  HUMANIC (Awin) — how their product feed becomes SJUSED products.

  Run through the shared importer:  npm run import -- humanic "<feed>"
  The feed arrives as "…xml feed.gz" but is a gzipped CSV (Awin's standard
  format). The importer unpacks it; this file only sees the text.

  ONE ROW PER SIZE. A shoe in 9 sizes is 9 rows sharing the product id at
  the end of merchant_deep_link (…/HRT-CT-II-biela/2221147165). Rows are
  grouped back into one product here, and the in-stock rows give its sizes.

  SIZES are read from merchant_product_id = <product id><3 digits>:
    ≥ 150 → EU size × 10:  …420 = EU 42, …375 = EU 37.5
    < 150 → UK size × 10:  …075 = UK 7.5   (Adidas, Nike, New Balance, Puma…)
  UK → EU differs by brand (UK 8 is EU 42 at Adidas, 42.5 at Nike), so UK-coded
  products get sizes = NULL (unknown): still shown, never hidden, no "In your
  size" badge. A wrong badge is worse than none.
  A half size (37.5) counts for both 37 and 38 — users pick whole sizes.

  LINKS: the feed comes from Awin via Dognet, and its aw_deep_link carries
  DOGNET'S Awin tracking (a=496083), not ours — SJUSED has no Awin account.
  So, as for every shop, the plain shop URL (merchant_deep_link) is wrapped in
  our Dognet deeplink (common.js → dognetLink). aw_deep_link is never used.

  QUALITY OVER QUANTITY, as for every shop: kids' shoes, bags, belts,
  slippers and water shoes are left out, as is anything this file can't
  place. Every skip has a reason, counted in the import report.
*/
import {
  parseCsv, normalize, has, capitalize, budgetOf, parsePrice, dognetLink, MIN_PRICE_EUR, MAX_STYLES,
} from './common.js';

export const SOURCE = 'humanic';

const SHOE_SIZE_MIN = 35; // must match SHOE_SIZES in validation.js / migration 006
const SHOE_SIZE_MAX = 47;

// ─── Reading the feed ───────────────────────────────────────────────────────

const productIdOf = (row) => row.merchant_deep_link.match(/\/(\d+)\/?$/)?.[1] ?? null;

// Returns one item per PRODUCT: { id, rows: [every size row] }.
export function readItems(text) {
  const groups = new Map();
  for (const row of parseCsv(text)) {
    const id = productIdOf(row);
    if (!id) continue;
    if (!groups.has(id)) groups.set(id, []);
    groups.get(id).push(row);
  }
  return [...groups].map(([id, rows]) => ({ id, rows }));
}

export function preview(item) {
  const r = item.rows[0];
  return {
    image: r.merchant_image_url,
    name: `${r.brand_name} ${r.product_name}`,
    url: r.merchant_deep_link,
    meta: `${r['Fashion:suitable_for']} · ${r.merchant_category.split('>').pop().trim()}`,
  };
}

// ─── Which products are considered ──────────────────────────────────────────

const GENDERS = { 'Dámy': 'female', 'Páni': 'male' }; // 'Deti' (kids) → skipped

// Footwear that isn't street/everyday wear.
const EXCLUDED_TYPES = ['domáca', 'k vode', 'gumák', 'hálov', 'prvé kroky'];

// ─── Sizes ──────────────────────────────────────────────────────────────────

/*
  Returns the in-stock EU sizes as strings ('38', '39'…), or null when they
  can't be read reliably (UK-coded, or any size row missing its code).
*/
function sizesOf(id, inStockRows) {
  const codes = inStockRows.map((r) => r.merchant_product_id.slice(id.length));
  if (codes.some((c) => !/^\d{3}$/.test(c))) return null;

  const numbers = codes.map(Number);
  if (numbers.some((n) => n < 150)) return null; // UK sizes — see header

  const sizes = new Set();
  for (const n of numbers) {
    const eu = n / 10;
    // Whole size → itself; anything in between (37.5, 40⅔ coded 407) → the
    // whole sizes on either side.
    for (const s of Number.isInteger(eu) ? [eu] : [Math.floor(eu), Math.ceil(eu)]) {
      if (s >= SHOE_SIZE_MIN && s <= SHOE_SIZE_MAX) sizes.add(String(s));
    }
  }
  return sizes.size ? [...sizes].sort((a, b) => a - b) : null;
}

// ─── Styles ─────────────────────────────────────────────────────────────────

// Matched against the lowercased brand name, exactly.
const STREET_BRANDS = ['nike', 'adidas', 'puma', 'new balance', 'converse', 'vans', 'reebok',
                       'jordan', 'asics', 'fila', 'karl kani', 'champion', 'dc shoes', 'diadora',
                       'le coq sportif', 'kappa', 'ellesse', 'buffalo', 'dr. martens'];
const OLD_MONEY_BRANDS = ['polo ralph lauren', 'ralph lauren', 'lacoste', 'tommy hilfiger', 'gant',
                          'lloyd', 'sebago', 'boss', 'hackett', 'barbour', 'church\'s', 'tod\'s'];

const NEUTRAL = ['čierna', 'biela', 'béžová', 'šedá'];
const CLASSIC = ['hnedá', 'béžová', 'biela', 'čierna'];
const LOUD = ['zelená', 'červená', 'ružová', 'fialová', 'žltá', 'oranžová', 'viacfarebna', 'zlatá', 'strieborná'];

// Real leather or suede. "imitácia kože" is faux, so it doesn't count.
const isLeather = (m) => !/imitácia/.test(m) && /koža|kožou|nubuk|velúr|scotch grain/.test(m);

/*
  The shop's own shoe type (last part of merchant_category) decides the base
  style; brand, colour and material refine it.
*/
export function stylesOf({ type, brand, colour, material }) {
  const street = STREET_BRANDS.includes(brand);
  const oldMoneyBrand = OLD_MONEY_BRANDS.includes(brand);
  const loud = LOUD.includes(colour);
  const neutral = NEUTRAL.includes(colour);
  const classic = CLASSIC.includes(colour) && !loud;
  const leather = isLeather(material);
  const styles = new Set();

  const isType = (...stems) => has(type, stems);

  if (isType('lodičk', 'balerín', 'elegantn', 'klasická nazúvacia')) {
    // Pumps, ballet flats, dress shoes, loafers.
    styles.add('elegant');
    if (classic && (leather || oldMoneyBrand)) styles.add('oldMoney');
    if (neutral) styles.add('minimalist');
  } else if (isType('čižmy$', 'čižmy nad')) {
    // Tall boots.
    styles.add('elegant');
    if (['hnedá', 'béžová'].includes(colour) && leather) styles.add('oldMoney');
    if (neutral) styles.add('minimalist');
  } else if (isType('chelsea')) {
    styles.add('casual');
    if (classic && leather) styles.add('oldMoney');
    if (neutral) styles.add('minimalist');
  } else if (isType('tenisky', 'športové tenisky', 'sportová', 'športová')) {
    // Sneakers: everyday by default, streetwear for street brands, old money
    // for classic court sneakers from preppy brands, minimal in plain leather.
    styles.add('casual');
    if (street) styles.add('streetwear');
    if (oldMoneyBrand && classic) styles.add('oldMoney');
    if (['biela', 'čierna'].includes(colour) && leather && !street) styles.add('minimalist');
  } else if (isType('espadril')) {
    styles.add('casual');
    if (classic) styles.add('oldMoney');
  } else if (isType('sandál', 'žabk', 'šľapk', 'naťahovac', 'našuchovac')) {
    // Sandals, flip-flops, slides, slip-ons.
    styles.add('casual');
    if (neutral && leather) styles.add('minimalist');
  } else if (isType('členkov', 'čižmičk', 'šnurovac', 'snurovac', 'snehul', 'outdoor')) {
    // Ankle boots, lace-ups, snow and outdoor boots.
    styles.add('casual');
    if (street) styles.add('streetwear');
    if (neutral && !isType('snehul', 'outdoor')) styles.add('minimalist');
    if (classic && leather && oldMoneyBrand) styles.add('oldMoney');
  }

  return [...styles].slice(0, MAX_STYLES);
}

// ─── One product → SJUSED product or skip reason ────────────────────────────

/*
  Awin's product_name is often the bare model code in capitals ("EASY
  GOING"), sometimes with underscores or a stray trailing comma
  ("Tayil_Derb_ptwt", "Grand Court Base 00s,"). Title-case the all-caps ones;
  leave mixed-case names as the shop wrote them.
*/
function tidyName(raw) {
  const name = raw.replace(/_/g, ' ').replace(/[\s,;:.-]+$/u, '').replace(/\s+/g, ' ').trim();
  return name === name.toUpperCase()
    ? name.toLowerCase().replace(/(^|[\s-])(\p{L})/gu, (_, sep, ch) => sep + ch.toUpperCase())
    : name;
}

export function mapItem({ id, rows }) {
  const r = rows[0];
  const gender = GENDERS[r['Fashion:suitable_for']];
  if (!gender) return { skip: r['Fashion:suitable_for'] === 'Deti' ? 'kids' : 'unknown gender' };

  const path = normalize(r.merchant_category).toLowerCase();
  if (!path.includes('obuv')) return { skip: 'not shoes' }; // bags, belts, socks
  const type = path.split('>').pop().trim();
  if (has(type, EXCLUDED_TYPES)) return { skip: 'excluded type' };

  const inStock = rows.filter((x) => x.stock_status === 'in stock');
  if (inStock.length === 0) return { skip: 'sold out' };

  const link = normalize(r.merchant_deep_link);
  if (!/^https:\/\/www\.humanic\.net\//.test(link)) return { skip: 'bad link' };
  const image = r.merchant_image_url;
  if (!/^https:\/\//.test(image)) return { skip: 'no image' };

  // Sizes can be priced differently; show the cheapest available.
  const prices = inStock.map((x) => parsePrice(x.search_price)).filter((p) => p !== null);
  if (prices.length === 0) return { skip: 'no price' };
  const price = Math.min(...prices);
  if (price < MIN_PRICE_EUR) return { skip: 'price under minimum' };

  const brand = normalize(r.brand_name);
  const colour = normalize(r.colour).toLowerCase();
  // custom_3 = "Humanic, <model> <colour>, <material>" — the material is the
  // last part, when there are three.
  const parts = normalize(r.custom_3).split(',').map((s) => s.trim());
  const material = parts.length >= 3 ? parts.at(-1).toLowerCase() : '';

  const styles = stylesOf({ type, brand: brand.toLowerCase(), colour, material });
  if (styles.length === 0) return { skip: 'no style matched' };

  const model = tidyName(normalize(r.product_name));
  return {
    product: {
      source_id: id,
      name: model.toLowerCase().startsWith(brand.toLowerCase()) ? model : `${brand} ${model}`,
      category: 'shoes',
      gender,
      budget_range: budgetOf(price),
      price_eur: Math.round(price * 100) / 100,
      image_url: image,
      affiliate_url: dognetLink(link),
      style_archetype: styles,
      brand: brand || null,
      description: [capitalize(type), colour, material].filter(Boolean).join(' · ') || null,
      sizes: sizesOf(id, inStock),
      shop_url: link,
    },
  };
}
