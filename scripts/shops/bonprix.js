/*
  BONPRIX (Dognet) — how their product feed becomes SJUSED products.

  Run through the shared importer:  npm run import -- bonprix "<feed>"
  The feed is a CSV separated by | (not commas), named "…xml feed.csv".

  ONE ROW PER SIZE. Rows sharing a `sku` are one product in one colour
  (the same as its URL path, checked on the whole feed); they are grouped
  back into one product here, and the sizes with stock (inStock > 0) become
  its sizes.

  SIZES are converted to the quiz's letters (XS–XXXL), using the SAME scale
  the quiz shows users next to each letter (Quiz.jsx → EU_CLOTHING), so a
  woman who picked "M · EU 38" matches bonprix size 38:
    women  34 XS · 36 S · 38 M · 40 L · 42 XL · 44 XXL · 46 XXXL
    men    44 XS · 46 S · 48 M · 50 L · 52 XL · 54 XXL · 56 XXXL
  "36/38" counts as both. When bonprix writes the letter itself
  ("48/50 (M)"), that letter is used, because it's what a customer picks in
  the shop. Sizes outside the quiz's range (women 48+, 4XL, men's jeans in
  waist inches) are ignored. Shoes are EU already. Hats are one size → NULL.

  STYLES reuse the rules already tuned for the other shops: Skvelamoda's
  Slovak clothing words for clothes, Humanic's shoe-type rules for shoes.

  LINKS: productUrl carries Tradedoubler parameters (?…anbieter=Tradedoubler).
  They are stripped, and the plain bonprix.sk URL is wrapped in our Dognet
  deeplink, as for every shop.
*/
import {
  parseCsv, normalize, has, budgetOf, parsePrice, dognetLink, MIN_PRICE_EUR,
} from './common.js';
import { stylesOf as clothingStyles, shortDescription } from './skvelamoda.js';
import { stylesOf as shoeStyles } from './humanic.js';

export const SOURCE = 'bonprix';

// ─── Reading the feed ───────────────────────────────────────────────────────

export function readItems(text) {
  const groups = new Map();
  for (const row of parseCsv(text, '|')) {
    if (!row.sku) continue;
    if (!groups.has(row.sku)) groups.set(row.sku, []);
    groups.get(row.sku).push(row);
  }
  return [...groups].map(([id, rows]) => ({ id, rows }));
}

const plainUrl = (url) => normalize(url).replace(/[?#].*$/, '');

export function preview(item) {
  const r = item.rows[0];
  return {
    image: r['productImage|url'],
    name: r.name,
    url: plainUrl(r.productUrl),
    meta: r['categories|category#name'],
  };
}

// ─── Category & gender ──────────────────────────────────────────────────────

const GENDERS = { 'žena': 'female', 'muž': 'male' }; // Dieťa (kids), Dom (home) → skipped

// The shop's own category (last part of the path) → ours. Anything not
// listed (lingerie, swimwear, bags, belts, jewellery, suits…) is skipped.
const CATEGORY_BY_LEAF = {
  'šaty': 'dresses', 'kombinézy': 'dresses',
  'nohavice': 'bottoms', 'džínsy': 'bottoms', 'sukne': 'bottoms', 'legíny': 'bottoms',
  'kraťasy': 'bottoms',
  'svetre': 'tops', 'blúzky': 'tops', 'bundy a plášte': 'tops', 'bundy': 'tops', 'tričká': 'tops',
  'mikiny': 'tops', 'sakó': 'tops', 'saká': 'tops', 'topy': 'tops', 'tuniky': 'tops', 'košele': 'tops',
  'čiapky a klobúky': 'headwear',
};
// Lingerie, swimwear and accessories trees, even where a leaf name matches
// (e.g. "Dámska bielizeň > Dámske body").
const EXCLUDED_TREES = ['bielizeň', 'na pláž', 'príslušenstvo'];
// Multi-packs and sets aren't one piece.
const EXCLUDED_TITLES = /(\d+\s*ks\b|súprav|komplet|\bset\b|pyžam|\bsada\b|\d-dieln|dirndl)/iu;

function categoryOf(path) {
  const parts = path.split('>').map((s) => s.trim());
  const leaf = parts.at(-1);
  if (parts.some((p) => p.includes('obuv'))) return 'shoes';
  if (leaf === 'čiapky a klobúky') return 'headwear'; // its tree is "Doplnky a príslušenstvo"
  if (parts.some((p) => EXCLUDED_TREES.some((t) => p.includes(t)))) return null;
  return CATEGORY_BY_LEAF[leaf] ?? null;
}

// ─── Sizes ──────────────────────────────────────────────────────────────────

// Must match the quiz (Quiz.jsx EU_CLOTHING) and validation.js.
// Exported: Blancheporte uses the same scale.
export const EU_TO_LETTER = {
  female: { 34: 'XS', 36: 'S', 38: 'M', 40: 'L', 42: 'XL', 44: 'XXL', 46: 'XXXL' },
  male:   { 44: 'XS', 46: 'S', 48: 'M', 50: 'L', 52: 'XL', 54: 'XXL', 56: 'XXXL' },
};
const LETTERS = { XS: 'XS', S: 'S', M: 'M', L: 'L', XL: 'XL', XXL: 'XXL', '3XL': 'XXXL', XXXL: 'XXXL' };

function clothingSizes(labels, gender) {
  const out = new Set();
  for (const label of labels) {
    // A letter in the label wins: "48/50 (M)", "48/50 M", plain "M".
    const letter = label.match(/(?:^|\(|\s)(XXXL|3XL|XXL|XL|XS|S|M|L)(?:\)|$)/)?.[1];
    if (letter) { out.add(LETTERS[letter]); continue; }
    // Otherwise EU numbers: "38" or "36/38".
    if (/^\d{2}(\/\d{2})?$/.test(label)) {
      for (const n of label.split('/')) {
        const l = EU_TO_LETTER[gender][Number(n)];
        if (l) out.add(l);
      }
    }
    // Anything else (waist inches, 4XL+, plus sizes past XXXL) is ignored.
  }
  return out;
}

function shoeSizes(labels) {
  const out = new Set();
  for (const label of labels) {
    for (const part of label.split('/')) {
      const eu = parseFloat(part.replace(',', '.'));
      if (!Number.isFinite(eu)) continue;
      for (const s of Number.isInteger(eu) ? [eu] : [Math.floor(eu), Math.ceil(eu)]) {
        if (s >= 35 && s <= 47) out.add(String(s));
      }
    }
  }
  return out;
}

const ORDER = ['XS', 'S', 'M', 'L', 'XL', 'XXL', 'XXXL'];
function sizesOf(category, gender, inStockRows) {
  if (category === 'headwear') return null;
  const labels = inStockRows.map((r) => normalize(r.size)).filter(Boolean);
  const set = category === 'shoes' ? shoeSizes(labels) : clothingSizes(labels, gender);
  if (set.size === 0) return null; // nothing readable → unknown, never hidden
  return category === 'shoes'
    ? [...set].sort((a, b) => a - b)
    : ORDER.filter((l) => set.has(l));
}

// ─── Styles: bonprix's own words ────────────────────────────────────────────

/*
  Bonprix names its everyday basics with words the Skvelamoda rules don't
  know (pulóver, tunika, chino, palazzo, džersej…), so about 1 in 5 of its
  clothes matched no style. These rules run ONLY when the shared rules found
  nothing, so Skvelamoda's reviewed tagging is unaffected.
*/
const PATTERN = ['vzor', 'kvet', 'pásik', 'pruh', 'kockov', 'potlač', 'výšiv', 'žakár', 'leopard', 'flitr'];
const BASIC_PIECES = ['pulóver', 'tunik', 'rolák', 'košeľ', 'nohavic', 'šaty$', 'blúz', 'top$', 'sukn',
                      'chino', 'kombinéz', 'overal', 'bermud', 'blejzer'];

function bonprixStyles(text, colour) {
  const styles = [];
  if (has(text, ['palazzo', 'marlene', 'zavinovac', 's pukmi', 'so záhybmi', 'puzdrov', 'blejzer'])) {
    styles.push('elegant');
  }
  // Cable knit, chinos, creased trousers, shirts, blazers — in camel/brown/cream/white.
  if (has(text, ['osmičkov', 'pulóver', 'chino', 's pukmi', 'košeľ', 'blejzer'])
      && ['béžová', 'hnedá', 'biela'].includes(colour) && !has(text, ['potlač', 'flitr', 'leopard'])) {
    styles.push('oldMoney');
  }
  if (has(text, BASIC_PIECES) && ['čierna', 'biela', 'šedá', 'béžová'].includes(colour)
      && !has(text, PATTERN)) {
    styles.push('minimalist');
  }
  if (has(text, [...BASIC_PIECES, 'džersej', 'twill', 'viskóz', 'mini$', 'maxi$', 'termo', 'funkčn',
                 'sveter', 'svetr', 'mikin', 'trič', 'bund', 'kabát', 'vest'])) {
    styles.push('casual');
  }
  return styles.slice(0, 3);
}

/*
  Old money is the easiest style to over-tag on cheap knitwear: "pletený"
  (knitted) alone makes the shared rules say old money. Never for Christmas
  jumpers, "…-look" imitations ("vo vlnenom vzhľade" = wool LOOK), hoodies
  and sweatshirts, or oversize pieces.
*/
const NOT_OLD_MONEY = ['vianočn', 'vzhľad', 'mikin', 'kapuc', 'oversize', 'sob$', 'santa', 'sobom'];
// Decorated pieces aren't minimalist, whatever their colour.
const NOT_MINIMALIST = ['ligot', 'aplikác', 'ozdob', 'used', 'animal', 'flitr', 'trblie', 'strapc', 'čipk'];

/*
  The two style functions below are exported so other shops with the same
  kind of plain, Slovak-named basics (Blancheporte) get exactly the same
  tagging. Arguments are lowercased.
*/
export function styleShoes({ leaf, lowerTitle, colour, material, brand = 'bonprix' }) {
  let styles = shoeStyles({ type: `${leaf} ${lowerTitle}`, brand, colour, material });
  // Sport/barefoot shoes in a tree Humanic's rules don't name.
  if (styles.length === 0 && has(`${leaf} ${lowerTitle}`, ['športov', 'barefoot', 'obuv'])) styles = ['casual'];
  return styles;
}

export function styleClothes({ leaf, lowerTitle, colour, material }) {
  // The colour column is added to the text, so shade rules ("béžov…") see
  // it — bonprix rarely repeats the colour in the name.
  const text = `${lowerTitle} ${leaf} ${colour}`;
  let styles = clothingStyles({
    text,
    // The MATERIAL column ("70% vlna, 30% polyamid"), not the marketing
    // description, which mentions knit and wool on almost everything.
    // "pletenina" (knit fabric) is stripped: it's ordinary jersey there,
    // so only real fibres (vlna, kašmír, hodváb, ľan…) count as fine.
    description: material.replace(/pleten\p{L}*/gu, ''),
    colour,
  });
  if (styles.length === 0) styles = bonprixStyles(text, colour);
  if (has(text, NOT_OLD_MONEY)) styles = styles.filter((s) => s !== 'oldMoney');
  if (has(text, NOT_MINIMALIST)) styles = styles.filter((s) => s !== 'minimalist');
  if (styles.length === 0 && has(text, ['sveter', 'svetr', 'mikin', 'pulóver'])) styles = ['casual'];
  return styles;
}

// ─── One product → SJUSED product or skip reason ────────────────────────────

const materialOf = (raw) => normalize(raw).toLowerCase();

export function mapItem({ id, rows }) {
  const r = rows[0];
  const path = normalize(r['categories|category#name']).toLowerCase();

  const gender = GENDERS[path.split('>')[0].trim()];
  if (!gender) return { skip: path.startsWith('dieťa') ? 'kids' : 'not clothing (home)' };

  const category = categoryOf(path);
  if (!category) return { skip: 'excluded type' };

  const title = normalize(r.name);
  if (EXCLUDED_TITLES.test(title)) return { skip: 'set / multi-pack' };

  const inStock = rows.filter((x) => Number(x.inStock) > 0);
  if (inStock.length === 0) return { skip: 'sold out' };

  const link = plainUrl(r.productUrl);
  if (!/^https:\/\/www\.bonprix\.sk\//.test(link)) return { skip: 'bad link' };
  const image = normalize(r['productImage|url']);
  if (!/^https:\/\//.test(image)) return { skip: 'no image' };

  // SalePrice, when set and lower, is what the customer pays. Sizes can be
  // priced differently (larger sizes often cost more) — show the cheapest.
  const prices = inStock.map((x) => {
    const regular = parsePrice(x.price);
    const sale = parsePrice(x.SalePrice);
    return sale !== null && regular !== null && sale < regular ? sale : regular;
  }).filter((p) => p !== null);
  if (prices.length === 0) return { skip: 'no price' };
  const price = Math.min(...prices);
  if (price < MIN_PRICE_EUR) return { skip: 'price under minimum' };

  const colour = normalize(r.Colour).toLowerCase();
  const leaf = path.split('>').at(-1).trim();
  const lowerTitle = title.toLowerCase();
  const styles = category === 'shoes'
    ? styleShoes({ leaf, lowerTitle, colour, material: materialOf(r.material) })
    : styleClothes({ leaf, lowerTitle, colour, material: materialOf(r.material) });
  if (styles.length === 0) return { skip: 'no style matched' };

  return {
    product: {
      source_id: id,
      name: title,
      category,
      gender,
      budget_range: budgetOf(price),
      price_eur: Math.round(price * 100) / 100,
      image_url: image,
      affiliate_url: dognetLink(link),
      style_archetype: styles,
      brand: 'bonprix',
      description: shortDescription(r.description),
      sizes: sizesOf(category, gender, inStock),
      shop_url: link,
    },
  };
}
