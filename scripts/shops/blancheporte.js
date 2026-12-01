/*
  BLANCHEPORTE (Dognet) — how their product feed becomes SJUSED products.

  Run through the shared importer:  npm run import -- blancheporte "<feed>"
  The feed is Google-Shopping XML (~300 MB) with extra s31_* fields. It is
  read with a small tag extractor rather than a full XML parser: the file
  is mostly repeated shipping blocks, and parsing all of it into objects
  would need several GB of memory for the dozen fields used here.

  ONE ITEM PER SIZE. Items sharing g:item_group_id are one product in one
  colour (checked on the whole feed: every group has one colour and one
  page). They are grouped back here; sizes with stock become its sizes.
  Stock (s31_variant_attribute_pocet_ks_na_sklade) is only filled in for
  about 4 in 10 items; where it's missing the size counts as available,
  since the feed lists only in-stock items.

  SIZES, converted to the quiz's letters:
    women   EU numbers "38", "38/40" — the quiz's own scale, shared with
            bonprix (EU_TO_LETTER): 38 = M, 48+ is beyond XXXL → ignored.
    men     the letter Blancheporte writes ("87/96 (M)") wins; without one,
            chest-cm ranges ("87/96") use Blancheporte's own table below;
            EU numbers ("48/50") use the quiz scale. Shirt COLLAR sizes
            ("39/40", "41/42" — consecutive numbers) are ignored: read as EU
            sizes they would turn a 43/44 collar into XS.
    shoes   EU already.

  STYLES: the same rules as bonprix (Skvelamoda's clothing words + bonprix's
  basics fallback; Humanic's shoe rules) — Blancheporte sells the same kind
  of plain, Slovak-named basics.

  Left out: lingerie, swimwear, nightwear, home textiles, slippers, belts
  and accessories, sets, and anything without a clear gender or category.
*/
import {
  normalize, has, budgetOf, parsePrice, dognetLink, MIN_PRICE_EUR,
} from './common.js';
import { shortDescription } from './skvelamoda.js';
import { styleClothes, styleShoes, EU_TO_LETTER } from './bonprix.js';

export const SOURCE = 'blancheporte';

// ─── Reading the feed ───────────────────────────────────────────────────────

const FIELDS = {
  id: 'g:id', title: 'title', description: 'description', link: 'link',
  image: 'g:image_link', price: 'g:price', sale: 'g:sale_price',
  group: 'g:item_group_id', path: 'g:product_type',
  colourGroup: 's31_attribute_skupinova_barva', colour: 's31_attribute_barva_produktu',
  material: 's31_attribute_material', size: 's31_variant_attribute_velikost',
  stock: 's31_variant_attribute_pocet_ks_na_sklade', sizeTable: 's31_attribute_velikostni_tabulka',
  brand: 's31_attribute_znacka',
};
const tagRegex = Object.fromEntries(Object.entries(FIELDS).map(([k, tag]) => (
  [k, new RegExp(`<${tag}>([\\s\\S]*?)</${tag}>`)]
)));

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
  const chunks = text.split('<item>');
  for (let i = 1; i < chunks.length; i++) {
    const chunk = chunks[i].slice(0, chunks[i].indexOf('</item>'));
    const row = {};
    for (const [k, re] of Object.entries(tagRegex)) {
      const m = chunk.match(re);
      row[k] = m ? decodeXml(m[1]) : '';
    }
    const id = row.group || row.id;
    if (!id) continue;
    if (!groups.has(id)) groups.set(id, []);
    groups.get(id).push(row);
  }
  return [...groups].map(([id, rows]) => ({ id, rows }));
}

const plainUrl = (url) => normalize(url).replace(/[?#].*$/, '');

export function preview(item) {
  const r = item.rows[0];
  return { image: r.image, name: r.title, url: plainUrl(r.link), meta: r.path };
}

// ─── Category & gender ──────────────────────────────────────────────────────

const EXCLUDED = ['bielizeň', 'domov', 'plavky', 'pyžam', 'župan', 'nočn', 'domáca obuv',
                  'ponožky', 'opasky', 'doplnky', 'šperky'];

// The shop's second level (Dámska móda > THIS > …) → ours.
const CATEGORY_BY_SECTION = {
  'vesty, svetre a pulóvre': 'tops', 'blúzky a tuniky': 'tops', 'tričká a topy': 'tops',
  'kabáty, bundy a saká': 'tops', 'svetre a pulóvre': 'tops',
  'tričká, polo tričká a košele': 'tops', 'kabáty, bundy a vesty': 'tops',
  'šaty': 'dresses',
  'nohavice': 'bottoms', 'džínsy': 'bottoms', 'sukne': 'bottoms', 'šortky': 'bottoms',
  'krátke nohavice, bermudy a šortky': 'bottoms',
};

// For sections that don't say (petite, brands, sale): decide by the name.
const TITLE_CATEGORIES = [
  ['dresses', ['šaty$', 'overal', 'kombinéz']],
  ['bottoms', ['nohavic', 'džíns', 'sukň', 'sukn', 'legín', 'šortk', 'bermud', 'kraťas', 'jegging']],
  ['tops', ['pulóver', 'sveter', 'svetr', 'blúz', 'košeľ', 'trič', 'top$', 'tunik', 'mikin', 'bund',
            'kabát', 'vest', 'sako', 'kardigán', 'rolák', 'parka']],
];

function categoryOf(path, lowerTitle) {
  const parts = path.split('>').map((s) => s.trim());
  if (parts[0] === 'obuv') return 'shoes';
  const bySection = CATEGORY_BY_SECTION[parts[1]];
  if (bySection && (parts[0] === 'dámska móda' || parts[0] === 'pánska móda')) return bySection;
  for (const [category, stems] of TITLE_CATEGORIES) if (has(lowerTitle, stems)) return category;
  return null;
}

function genderOf(path, sizeTable, lowerTitle) {
  if (/dámsk/.test(path)) return 'female';
  if (/pánsk/.test(path)) return 'male';
  if (sizeTable.endsWith('size-table-women')) return 'female';
  if (sizeTable.endsWith('size-table-men')) return 'male';
  if (has(lowerTitle, ['dámsk'])) return 'female';
  if (has(lowerTitle, ['pánsk'])) return 'male';
  return null;
}

// ─── Sizes ──────────────────────────────────────────────────────────────────

const LETTERS = { XS: 'XS', S: 'S', M: 'M', L: 'L', XL: 'XL', XXL: 'XXL', '3XL': 'XXXL', XXXL: 'XXXL' };
// Blancheporte's men's chest ranges, read off its own labels ("87/96 (M)").
const MEN_CHEST = [[69, 'XS'], [77, 'S'], [87, 'M'], [97, 'L'], [107, 'XL'], [117, 'XXL'], [127, 'XXXL']];
const chestLetter = (from) => MEN_CHEST.find(([start], i) => from >= start
  && (i === MEN_CHEST.length - 1 || from < MEN_CHEST[i + 1][0]))?.[1];

function clothingSizes(labels, gender) {
  const out = new Set();
  for (const label of labels) {
    const letter = label.match(/\((XXXL|3XL|XXL|XL|XS|S|M|L)\)/)?.[1];
    if (letter) { out.add(LETTERS[letter]); continue; }
    const m = label.match(/^(\d{2,3})(?:[/-](\d{2,3}))?$/);
    if (!m) continue;
    const a = Number(m[1]); const b = m[2] ? Number(m[2]) : null;
    if (gender === 'male') {
      // Chest cm ranges span ~9 ("87/96"); EU pairs differ by 2 ("72/74"),
      // so the gap tells them apart — not the size of the numbers.
      if (b !== null && b - a >= 7) {   // chest cm "87/96"
        if (a <= 136) { const l = chestLetter(a); if (l) out.add(l); }
        continue;
      }
      if (b !== null && b - a === 1) continue; // collar "41/42" → ignore
    }
    for (const n of b === null ? [a] : [a, b]) {
      const l = EU_TO_LETTER[gender][n];
      if (l) out.add(l);
    }
  }
  return out;
}

function shoeSizes(labels) {
  const out = new Set();
  for (const label of labels) {
    if (!/^\d{2}([/-]\d{2})?$/.test(label)) continue;
    for (const n of label.split(/[/-]/).map(Number)) if (n >= 35 && n <= 47) out.add(String(n));
  }
  return out;
}

const ORDER = ['XS', 'S', 'M', 'L', 'XL', 'XXL', 'XXXL'];
function sizesOf(category, gender, inStock) {
  const labels = inStock.map((r) => normalize(r.size)).filter(Boolean);
  const set = category === 'shoes' ? shoeSizes(labels) : clothingSizes(labels, gender);
  if (set.size === 0) return null; // nothing readable → unknown, never hidden
  return category === 'shoes' ? [...set].sort((x, y) => x - y) : ORDER.filter((l) => set.has(l));
}

// ─── One product → SJUSED product or skip reason ────────────────────────────

const EXCLUDED_TITLES = /(\d+\s*ks\b|súprav|komplet|\bset\b|\bsada\b|v sadách|\d-dieln|balenie)/iu;

/*
  The shared rules call any "potlač" (print) streetwear — right for graphic
  tees, wrong here, where prints are florals and leopard on dresses and
  skirts. For Blancheporte, streetwear needs a real street signal.
*/
const STREET_SIGNALS = ['oversize', 'cargo', 'kapsáč', 'teplák', 'jogger', 'baggy', 'nápis', 'tenisk',
                        'sneaker', 'bomber', 'maskáč', 'fila', 'mikin'];

// Shoe items carry their size in the name ("Kožené baleríny veľ. 40").
const tidyName = (t) => t.replace(/\s*,?\s*veľ\.\s*[\d/,.\s-]+$/u, '').trim();

export function mapItem({ id, rows }) {
  const r = rows[0];
  const path = normalize(r.path).toLowerCase();
  const title = normalize(r.title);
  const lowerTitle = title.toLowerCase();

  if (EXCLUDED.some((w) => path.includes(w))) return { skip: 'excluded type' };
  if (EXCLUDED_TITLES.test(title)) return { skip: 'set / multi-pack' };

  const category = categoryOf(path, lowerTitle);
  if (!category) return { skip: 'unknown category' };
  const gender = genderOf(path, r.sizeTable, lowerTitle);
  if (!gender) return { skip: 'unknown gender' };
  if (r.sizeTable.endsWith('size-table-children')) return { skip: 'kids' };

  const inStock = rows.filter((x) => x.stock === '' || Number(x.stock) > 0);
  if (inStock.length === 0) return { skip: 'sold out' };

  const link = plainUrl(inStock[0].link);
  if (!/^https:\/\/www\.blancheporte\.sk\//.test(link)) return { skip: 'bad link' };
  const image = normalize(r.image);
  if (!/^https:\/\//.test(image)) return { skip: 'no image' };

  const prices = inStock.map((x) => {
    const regular = parsePrice(x.price);
    const sale = parsePrice(x.sale);
    return sale !== null && regular !== null && sale < regular ? sale : regular;
  }).filter((p) => p !== null);
  if (prices.length === 0) return { skip: 'no price' };
  const price = Math.min(...prices);
  if (price < MIN_PRICE_EUR) return { skip: 'price under minimum' };

  // The simple colour group ("béžová") drives the rules; the exact shade
  // ("karamelová", "slonová kosť") is added to the text so shade words count.
  const colour = normalize(r.colourGroup).toLowerCase();
  const shade = normalize(r.colour).toLowerCase();
  const leaf = path.split('>').at(-1).trim();
  const material = normalize(r.material).toLowerCase();
  let styles = category === 'shoes'
    ? styleShoes({ leaf, lowerTitle: `${lowerTitle} ${shade}`, colour, material, brand: normalize(r.brand).toLowerCase() })
    : styleClothes({ leaf, lowerTitle: `${lowerTitle} ${shade}`, colour, material });
  if (styles.includes('streetwear') && !has(lowerTitle, STREET_SIGNALS)) {
    styles = styles.filter((s) => s !== 'streetwear');
    if (styles.length === 0) styles = ['casual'];
  }
  if (styles.length === 0) return { skip: 'no style matched' };

  return {
    product: {
      source_id: id,
      name: tidyName(title),
      category,
      gender,
      budget_range: budgetOf(price),
      price_eur: Math.round(price * 100) / 100,
      image_url: image,
      affiliate_url: dognetLink(link),
      style_archetype: styles,
      brand: normalize(r.brand) || 'Blancheporte',
      description: shortDescription(r.description),
      sizes: sizesOf(category, gender, inStock),
      shop_url: link,
    },
  };
}
