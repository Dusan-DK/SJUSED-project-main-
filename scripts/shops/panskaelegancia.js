/*
  PÁNSKA ELEGANCIA (Dognet) — how their Heureka feed becomes SJUSED products.

  Run through the shared importer:  npm run import -- panskaelegancia "<feed>"
  The feed is Heureka XML (<SHOP><SHOPITEM>…), ~50 MB. Most of it is
  accessories — wallets, bags, watches, belts, cufflinks — which are left
  out. Kept: men's clothing and shoes, women's shoes, shorts and blouses,
  and winter hats.

  ONE ITEM PER SIZE. Items sharing ITEMGROUP_ID are one product in one
  colour (one image per group, checked on the whole feed); the size is the
  PARAM "Veľkosť" or "Vyberte veľkosť". There is NO stock information in
  this feed, so every listed size counts as available.

  SIZES, converted to the quiz's letters:
    letters  M, XL, 3XL, "S/M", "XS/34" → used directly
    numbers  women: the quiz's EU scale (38 = M); men: the quiz's EU scale,
             EXCEPT shirts — men's shirts are sized by COLLAR (38–48 cm),
             which would read as EU sizes (48 = M) and be wrong, so numbers
             are ignored for shirts. Men's jeans use waist inches (29–34),
             which the EU scale ignores by itself.
    shoes    EU, half sizes count for both neighbours. "Uni" → no size.

  STYLES: bonprix's clothing rules and Humanic's shoe rules, plus — for
  this shop's classic menswear — shoe names decide first (derby, oxford,
  loafer → elegant / old money), and plain dress shirts count as elegant.

  Damaged or second-quality items ("jemné povrchové škrabance") are left
  out. LINKS: the shop URL (with its variant parameter, which selects the
  colour shown) is wrapped in our Dognet deeplink.
*/
import { normalize, has, budgetOf, parsePrice, dognetLink, MIN_PRICE_EUR } from './common.js';
import { shortDescription } from './skvelamoda.js';
import { styleClothes, styleShoes, EU_TO_LETTER } from './bonprix.js';

export const SOURCE = 'panskaelegancia';

// ─── Reading the feed ───────────────────────────────────────────────────────

const FIELDS = ['ITEM_ID', 'ITEMGROUP_ID', 'MANUFACTURER', 'PRODUCTNAME', 'DESCRIPTION', 'URL',
                'IMGURL', 'PRICE_VAT', 'CATEGORYTEXT'];
const tagRegex = Object.fromEntries(FIELDS.map((t) => [t, new RegExp(`<${t}>([\\s\\S]*?)</${t}>`)]));
const PARAM = /<PARAM>\s*<PARAM_NAME>([\s\S]*?)<\/PARAM_NAME>\s*<VAL>([\s\S]*?)<\/VAL>\s*<\/PARAM>/g;

function decodeXml(s) {
  return s
    .replace(/^\s*<!\[CDATA\[([\s\S]*)\]\]>\s*$/, '$1')
    .replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'").replace(/&#(\d+);/g, (_, n) => String.fromCodePoint(Number(n)))
    .replace(/&amp;/g, '&')
    .trim();
}

// Returns one item per PRODUCT (= colour): { id, rows: [one per size] }.
export function readItems(text) {
  const groups = new Map();
  const chunks = text.split('<SHOPITEM>');
  for (let i = 1; i < chunks.length; i++) {
    const chunk = chunks[i].slice(0, chunks[i].indexOf('</SHOPITEM>'));
    const row = {};
    for (const t of FIELDS) {
      const m = chunk.match(tagRegex[t]);
      row[t] = m ? decodeXml(m[1]) : '';
    }
    row.params = {};
    for (const [, name, val] of chunk.matchAll(PARAM)) row.params[decodeXml(name)] = decodeXml(val);
    const id = row.ITEMGROUP_ID || row.ITEM_ID;
    if (!id) continue;
    if (!groups.has(id)) groups.set(id, []);
    groups.get(id).push(row);
  }
  return [...groups].map(([id, rows]) => ({ id, rows }));
}

export function preview(item) {
  const r = item.rows[0];
  return { image: r.IMGURL, name: r.PRODUCTNAME, url: r.URL, meta: r.CATEGORYTEXT.split('|').pop().trim() };
}

// ─── Category & gender ──────────────────────────────────────────────────────

// Matched against the lowercased CATEGORYTEXT. First match wins.
const CATEGORIES = [
  ['shoes', ['pánske tenisky', 'pánske poltopánky', 'dámska obuv']],
  ['headwear', ['zimné čiapky']],
  ['bottoms', ['pánske kraťasy', 'pánske džínsy', 'pánske klasické nohavice', 'pánske tepláky', 'dámske kraťasy']],
  ['tops', ['pánske tričká', 'pánske mikiny', 'pánske svetre', 'pánske košele', 'pánske bundy',
            'pánske vesty', 'dámske blúzky']],
];
const categoryOf = (path) => CATEGORIES.find(([, keys]) => keys.some((k) => path.includes(k)))?.[0] ?? null;

function genderOf(path, lowerTitle) {
  if (/pánsk/.test(path)) return 'male';
  if (/dámsk/.test(path)) return 'female';
  if (has(lowerTitle, ['dámsk', 'dámy$'])) return 'female';
  if (has(lowerTitle, ['pánsk', 'pánov$'])) return 'male';
  return null;
}

// ─── Sizes ──────────────────────────────────────────────────────────────────

const LETTERS = { XS: 'XS', S: 'S', M: 'M', L: 'L', XL: 'XL', XXL: 'XXL', '2XL': 'XXL', '3XL': 'XXXL', XXXL: 'XXXL' };
const ORDER = ['XS', 'S', 'M', 'L', 'XL', 'XXL', 'XXXL'];
const sizeLabel = (row) => normalize(row.params['Veľkosť'] ?? row.params['Vyberte veľkosť'] ?? '');

function clothingSizes(labels, gender, isShirt) {
  const out = new Set();
  for (const label of labels) {
    const parts = label.toUpperCase().split('/').map((s) => s.trim());
    const letters = parts.filter((p) => LETTERS[p]);
    if (letters.length) { for (const l of letters) out.add(LETTERS[l]); continue; }
    if (isShirt && gender === 'male') continue; // collar cm — see header
    for (const p of parts) {
      const l = /^\d{2}$/.test(p) ? EU_TO_LETTER[gender][Number(p)] : null;
      if (l) out.add(l);
    }
  }
  return out;
}

function shoeSizes(labels) {
  const out = new Set();
  for (const label of labels) {
    const eu = parseFloat(label.replace(',', '.'));
    if (!Number.isFinite(eu)) continue;
    for (const s of Number.isInteger(eu) ? [eu] : [Math.floor(eu), Math.ceil(eu)]) {
      if (s >= 35 && s <= 47) out.add(String(s));
    }
  }
  return out;
}

function sizesOf(category, gender, rows, isShirt) {
  if (category === 'headwear') return null;
  const labels = rows.map(sizeLabel).filter((l) => l && !/^uni/i.test(l));
  const set = category === 'shoes' ? shoeSizes(labels) : clothingSizes(labels, gender, isShirt);
  if (set.size === 0) return null;
  return category === 'shoes' ? [...set].sort((a, b) => a - b) : ORDER.filter((l) => set.has(l));
}

// ─── Names ──────────────────────────────────────────────────────────────────

/*
  Names carry the shop's internal codes: "(bx2028)", "RX4190", "NX5101R",
  "skl.39", "100-D-110-1", a leading "10524-3 ". They mean nothing to a
  shopper, so they're removed.
*/
function tidyName(raw) {
  return raw
    .replace(/\(\s*[a-z]{2}\d{3,5}[a-z]?\s*\)/gi, ' ')
    .replace(/\bskl\.\s*\d+\b/gi, ' ')
    .replace(/\b[A-Z]{2}\d{3,5}[A-Za-z]?\b/g, ' ')
    // Dash-joined codes of capitals/digits with a digit in them: "98-DP-205-Y",
    // "BD-B-802-3", "100-D-110-1". Shoppers' words are lowercase, so safe.
    .replace(/\b(?=[A-Z0-9-]*\d)[A-Z0-9]{1,6}(?:-[A-Z0-9]{1,6}){2,}\b/g, ' ')
    .replace(/^\s*\d[\d-]*\s+/, '')
    .replace(/\s+[–-]\s*$/, '')
    .replace(/\s+/g, ' ')
    .replace(/[\s,.;:–-]+$/u, '')
    .trim();
}

// ─── Styles ─────────────────────────────────────────────────────────────────

const DRESS_SHOES = ['poltopánk', 'derby', 'oxford', 'brogue', 'mokasín', 'loafer', 'monk', 'lodičk', 'balerín'];
const LEATHER = ['kožen', 'semiš', 'lakovan', 'nubuk', 'velúr'];
const CLASSIC = ['čierna', 'hnedá', 'tmavohnedá', 'svetlohnedá', 'béžová', 'bežová', 'camel', 'granatová',
                 'bordová', 'krémová', 'taupe', 'koňak'];

function shoeStyleOf(lowerTitle, leaf, colour) {
  if (has(lowerTitle, DRESS_SHOES)) {
    const styles = ['elegant'];
    if (has(lowerTitle, LEATHER) && CLASSIC.some((c) => colour.startsWith(c.split('-')[0]))) styles.push('oldMoney');
    if (colour === 'čierna') styles.push('minimalist');
    return styles;
  }
  if (has(lowerTitle, ['espadril'])) {
    return CLASSIC.some((c) => colour.startsWith(c)) ? ['casual', 'oldMoney'] : ['casual'];
  }
  return styleShoes({ leaf, lowerTitle, colour, material: has(lowerTitle, LEATHER) ? 'koža' : '' });
}

// Plain dress shirts are this shop's core; the shared rules only call them
// old money / minimalist by colour. Casual shirts (flannel, check, denim,
// short sleeves) stay as the shared rules say.
const CASUAL_SHIRT = ['flanel', 'kockov', 'džíns', 'rifľ', 'krátk', 'havaj', 'potlač'];

const BASE_COLOURS = [['čiern', 'čierna'], ['hned', 'hnedá'], ['béž', 'béžová'], ['bež', 'béžová'], ['biel', 'biela'],
                     ['šed', 'šedá'], ['siv', 'šedá'], ['krém', 'krémová'], ['bordo', 'bordová']];
function baseColour(c) {
  if (!c || c.includes('+') || c.includes('-')) return c; // two-tone stays as it is
  return BASE_COLOURS.find(([stem]) => c.includes(stem))?.[1] ?? c;
}

// ─── One product → SJUSED product or skip reason ────────────────────────────

const DAMAGED = /škrabanc|poškoden|\bvad[ay]\b|defekt|druhá trieda|ii\. trieda/iu;
const EXCLUDED_TITLES = /(\d+\s*ks\b|súprav|komplet|\bset\b|\bsada\b|darček)/iu;

// A few items carry the German supplier name ("Bedrucktes Herren-T-Shirt").
const GERMAN = /\b(Herren|Damen|mit|und|für|Bedruckt\w*)\b/u;

export function mapItem({ id, rows }) {
  const r = rows[0];
  const path = normalize(r.CATEGORYTEXT).toLowerCase();
  const rawTitle = normalize(r.PRODUCTNAME);
  const lowerTitle = rawTitle.toLowerCase();

  const category = categoryOf(path);
  if (!category) return { skip: 'not clothing (accessories)' };
  if (DAMAGED.test(`${rawTitle} ${r.DESCRIPTION}`)) return { skip: 'damaged / second quality' };
  if (EXCLUDED_TITLES.test(rawTitle)) return { skip: 'set / multi-pack' };
  if (GERMAN.test(rawTitle)) return { skip: 'not in Slovak' };
  const gender = genderOf(path, lowerTitle);
  if (!gender) return { skip: 'unknown gender' };

  const link = normalize(r.URL);
  if (!/^https:\/\/www\.panskaelegancia\.sk\//.test(link)) return { skip: 'bad link' };
  const image = normalize(r.IMGURL);
  if (!/^https:\/\//.test(image)) return { skip: 'no image' };

  const prices = rows.map((x) => parsePrice(x.PRICE_VAT)).filter((p) => p !== null);
  if (prices.length === 0) return { skip: 'no price' };
  const price = Math.min(...prices);
  if (price < MIN_PRICE_EUR) return { skip: 'price under minimum' };

  // Shades are reduced to their base colour ("tmavohnedá" → "hnedá"), the
  // form the shared colour rules use.
  const colour = baseColour(normalize(r.params['Vyberte variant'] ?? r.params.Farba ?? '').toLowerCase());
  const leaf = path.split('|').at(-1).trim();
  const isShirt = path.includes('košele');

  let styles;
  if (category === 'shoes') {
    styles = shoeStyleOf(lowerTitle, leaf, colour);
  } else {
    styles = styleClothes({ leaf, lowerTitle, colour, material: lowerTitle });
    if (isShirt && !has(lowerTitle, CASUAL_SHIRT) && !styles.includes('elegant')) {
      styles = ['elegant', ...styles].slice(0, 3);
    }
  }
  if (styles.length === 0) return { skip: 'no style matched' };

  return {
    product: {
      source_id: id,
      name: tidyName(rawTitle),
      category,
      gender,
      budget_range: budgetOf(price),
      price_eur: Math.round(price * 100) / 100,
      image_url: image,
      affiliate_url: dognetLink(link),
      style_archetype: styles,
      brand: normalize(r.MANUFACTURER) || null,
      description: shortDescription(r.DESCRIPTION),
      sizes: sizesOf(category, gender, rows, isShirt),
      shop_url: link,
    },
  };
}
