/*
  SKVELAMODA (Dognet) — how one item of their Google-Shopping XML feed
  becomes (or doesn't become) an SJUSED product.

  Run through the shared importer:  npm run import -- skvelamoda "<feed>"
  Helpers shared with other shops are in ./common.js.

  Every rule works on Slovak words, using has() from common.js: 'mikin'
  matches mikina, mikiny, mikinou; a stem ending in $ must be the whole word,
  so 'rifle$' matches "rifle" but not "riflová bunda" (a denim jacket, which
  is a top, not bottoms).

  Slovak spelling changes inside a word (košeľa → košele, plášť → plášte),
  so some stems are listed twice.

  QUALITY OVER QUANTITY: when a rule isn't sure, the item is left out rather
  than guessed. Every skip has a reason, counted in the import report.
*/
import { XMLParser } from 'fast-xml-parser';
import { normalize, has, budgetOf, parsePrice, MIN_PRICE_EUR, MAX_STYLES } from './common.js';

export const SOURCE = 'skvelamoda';

// ─── Which feed items are even considered ───────────────────────────────────

// The shop also sells carpets, furniture, toys… Only these trees are fashion.
const FASHION_PATHS = ['dámska móda', 'pánska móda', 'dámska obuv', 'pánska obuv'];
// The sale tree mixes clothes with jewellery and kids' items; its items are
// only kept when the TITLE alone says gender and category.
const SALE_PATH = 'oblečenie v zľave';

// Things that are not one wearable piece in our five categories.
const EXCLUDE = [
  'detsk', 'dievč', 'chlapč',                 // kids
  'plavk', 'bikin', 'pyžam', 'župan', 'nočn', // swim & sleep
  'spodn', 'podprsen', 'boxerk', 'slipy$', 'tangá$', 'nohavičk',
  'pančuch', 'ponož', 'papu',                 // hosiery, slippers
  'komplet', 'súprav', 'sada$', 'kostým',     // multi-piece sets
  // Hair accessories are caught by 'vlas' (…do vlasov, Vlasové doplnky), not
  // by 'spon'/'gumič' — those also appear on clothes ("s gumičkou v páse").
  'rukavic', 'šál', 'šatk', 'čelenk', 'vlas',
  'okuliar', 'tetovan', 'náušnic', 'prsteň', 'náhrdeln', 'náramok', 'retiazk',
  'pozlát', 'kabelk', 'peňažen', 'ruksak', 'taška', 'hodink', 'opasok$',
  'karneval', 'maska$',
];

// ─── Category ───────────────────────────────────────────────────────────────

// Checked IN ORDER — first match wins. Dresses come before tops so
// "košeľové šaty" (shirt dress) is a dress, not a shirt.
const CATEGORY_RULES = [
  ['shoes', ['obuv', 'topánk', 'tenisk', 'čižm', 'sandál', 'lodičk', 'botask',
             'poltopánk', 'šľapk', 'mokasín', 'balerín', 'espadril', 'tramk', 'sneaker',
             'kroks']],
  ['headwear', ['čiapk', 'šiltovk', 'klobúk', 'baret']],
  ['dresses', ['šaty$', 'minišat', 'maxišat', 'overal']],
  ['bottoms', ['nohavic', 'rifle$', 'džínsy$', 'legín', 'tepláky$', 'sukn', 'sukň',
               'kraťas', 'šortk', 'jogger', 'culott', 'kapsáč']],
  ['tops', ['mikin', 'sveter', 'svetr', 'trič', 'top$', 'topy$', 'blúz', 'košeľ', 'košel',
            'polokošeľ', 'bund', 'kabát', 'plášť', 'plášt', 'sako', 'sakó', 'kardigán',
            'rolák', 'body$', 'vest', 'tunik', 'parka', 'bomber', 'crop', 'trenčkot']],
];

function categoryOf(text) {
  for (const [category, stems] of CATEGORY_RULES) {
    if (has(text, stems)) return category;
  }
  return null;
}

// ─── Gender ─────────────────────────────────────────────────────────────────

function genderOf(text) {
  const female = has(text, ['dámsk', 'dámy$', 'dámam']);
  const male = has(text, ['pánsk', 'pánov$', 'pánom']);
  if (female === male) return null; // neither, or both: not sure → skip
  return female ? 'female' : 'male';
}

// ─── Styles ─────────────────────────────────────────────────────────────────

// Patterns / loud details. Their presence rules out minimalist, and the
// streetwear ones also rule out elegant and old money.
const PATTERNED = ['potlač', 'vzor', 'kvet', 'pásik', 'pruh', 'kockov', 'flitr', 'nápis',
                   'motív', 'ombre', 'maskáč', 'výšiv', 'srdieč', 'leopard', 'zebr'];
// 'kapuc' (hood) is NOT here: most winter jackets have one. A hood only
// counts as streetwear on a hoodie — see stylesOf.
const STREET = ['potlač', 'oversize', 'cargo', 'kapsáč', 'bomber', 'teplák', 'jogger', 'baggy',
                'nápis', 'maskáč', 'army$', 'šiltovk', 'tenisk', 'botask', 'dier', 'tramk',
                'sneaker', 'tie-dye'];

const NEUTRAL_SHADES = ['čiern', 'biel', 'siv', 'béžov', 'tmavosiv', 'svetlosiv', 'ecru',
                        'krémov', 'smotanov'];
const NEUTRAL_COLOURS = ['čierna', 'biela', 'sivá', 'béžová', 'krémová', 'smotanová'];

const CLASSIC_SHADES = ['béžov', 'hned', 'tmavomodr', 'námorn', 'krémov', 'ecru', 'smotanov',
                        'karamel', 'camel', 'bordov', 'olivov', 'tmavozelen', 'ťavej', 'koňak'];
const CLASSIC_PIECES = ['kabát', 'plášť', 'plášt', 'kardigán', 'sveter', 'svetr', 'sako', 'sakó',
                        'košeľ', 'košel', 'polokošeľ', 'rolák', 'mokasín', 'poltopánk', 'blúz',
                        'trenčkot'];
const FINE_MATERIALS = ['vln', 'kašmír', 'tvíd', 'tweed', 'pleten', 'menčestr', 'semiš',
                        'ľan', 'hodváb'];

const SIMPLE_PIECES = ['trič', 'top$', 'topy$', 'rolák', 'sveter', 'svetr', 'kardigán',
                       'nohavic', 'sukn', 'sukň', 'šaty$', 'kabát', 'blúz', 'košeľ', 'košel',
                       'body$', 'legín', 'rifle$', 'džínsy$', 'sako', 'sakó', 'plášť', 'plášt'];

/*
  Returns at most 3 styles, most distinctive first. Products in the existing
  catalogue have 1–3; more than that would let one product match everybody.

  `text` is the title + the shop's category — what the product IS.
  `description` is used ONLY to spot fine materials (vlnený, kašmír…): feed
  descriptions are long and full of filler, and using them for everything
  tagged floral dresses as streetwear because the text mentioned a print.
*/
export function stylesOf({ text, description = '', colour }) {
  // "bez kapucne" = WITHOUT a hood (also the shop's category "Mikiny bez kapucne").
  const hoodie = has(text, ['mikin']) && has(text, ['kapuc']) && !/bez kapuc/u.test(text);
  const street = hoodie || has(text, STREET);
  const patterned = has(text, PATTERNED);
  const styles = [];

  // ELEGANT — explicit dressy words. Never for hoodies, prints, joggers.
  if (!street && has(text, ['elegant', 'spoločensk', 'večern', 'koktejl', 'satén', 'flitr',
                            'čipk', 'lodičk', 'plisovan', 'puzdrov', 'ceruzkov', 'sako', 'sakó',
                            'zamat', 'perl', 'šifón', 'poltopánk', 'mokasín', 'trenčkot'])) {
    styles.push('elegant');
  }

  // OLD MONEY — a classic piece in a classic shade or fine material, or a
  // fine material on its own (wool, cashmere, tweed…). Never loud.
  if (!street && !has(text, ['flitr', 'lesk', 'leopard', 'zebr', 'neón', 'kapuc'])) {
    const classicPiece = has(text, CLASSIC_PIECES);
    const classicShade = has(text, CLASSIC_SHADES);
    const fine = has(`${text} ${description}`, FINE_MATERIALS);
    if ((classicPiece && (classicShade || fine)) || (fine && !patterned)) {
      styles.push('oldMoney');
    }
  }

  if (street) styles.push('streetwear');

  // MINIMALIST — a simple piece, neutral colour, no pattern or loud detail.
  const neutral = NEUTRAL_COLOURS.includes(colour) || has(text, NEUTRAL_SHADES);
  if ((has(text, ['basic', 'rebrovan', 'jednoduch', 'jednofareb', 'hladk'])
       || (neutral && has(text, SIMPLE_PIECES)))
      && !patterned && !has(text, ['flitr', 'kapuc', 'dier', 'volán', 'strapc'])) {
    styles.push('minimalist');
  }

  // CASUAL — everyday pieces and words.
  if (has(text, ['rifle$', 'riflov', 'džíns', 'denim', 'trič', 'mikin', 'voľn', 'pohodln',
                 'ležérn', 'každodenn', 'bavlnen', 'kraťas', 'šortk', 'tenisk', 'legín',
                 'tepláky$', 'letn', 'parka', 'prešívan', 'mom$', 'kockov', 'botask',
                 'mikinov', 'úplet', 'bežn', 'bund', 'vest', 'zimn', 'prechodn',
                 // shoes & hats
                 'tramk', 'sneaker', 'trekingov', 'šľapk', 'kroks', 'sandál', 'čiapk',
                 'šiltovk', 'kapsáč'])) {
    styles.push('casual');
  }

  return styles.slice(0, MAX_STYLES);
}

// ─── Description ────────────────────────────────────────────────────────────

/*
  Feed descriptions are long and mostly boilerplate ("…vyrobená z vysoko
  kvalitného materiálu podľa najnovších módnych trendov…"). The card wants one
  short line, like the existing catalogue: first sentence, boilerplate cut.
*/
const BOILERPLATE = /,?\s*(vyroben|ušit|ktor|v ktor|ideáln|perfektn|ktorá|ktoré|ktorý|podľa najnov)/iu;
const DESCRIPTION_MAX = 120;

export function shortDescription(raw) {
  let text = normalize(raw).split(/(?<=[.!?])\s/)[0] ?? '';
  const cut = text.search(BOILERPLATE);
  if (cut > 20) text = text.slice(0, cut);
  text = text.replace(/[\s,.;:–-]+$/u, '');
  if (text.length > DESCRIPTION_MAX) {
    text = text.slice(0, text.lastIndexOf(' ', DESCRIPTION_MAX - 1)) + '…';
  }
  return text.length >= 10 ? text : null;
}

// ─── Affiliate link ─────────────────────────────────────────────────────────

/*
  The feed's links go straight to the shop and earn nothing. Dognet's deeplink
  wraps them: go.dognet.com counts the click, then redirects to `url`. The
  chid identifies the SJUSED channel; it is visible in every link we publish,
  so it is not a secret.
*/
export const DOGNET_CHANNEL_ID = process.env.DOGNET_CHANNEL_ID || 'cGBBivYY';

export function dognetLink(shopUrl) {
  return `https://go.dognet.com/?chid=${encodeURIComponent(DOGNET_CHANNEL_ID)}&url=${encodeURIComponent(shopUrl)}`;
}

// ─── One item → product or skip reason ──────────────────────────────────────

/*
  `item` is one <item> from the feed as parsed by fast-xml-parser with
  namespace prefixes removed (g:title → title). Returns
  { product } or { skip: 'reason' }.
*/
export function mapItem(item) {
  const path = normalize(item.product_type).toLowerCase();
  const leaf = path.split('>').pop().trim();
  const title = normalize(item.title);
  const lowerTitle = title.toLowerCase();

  const inFashion = FASHION_PATHS.some((p) => path.includes(p));
  const inSale = path.includes(SALE_PATH);
  if (!inFashion && !inSale) return { skip: 'not fashion' };

  if (has(`${lowerTitle} ${path}`, EXCLUDE)) return { skip: 'excluded type' };

  // Category: the shop's own category first, then the title. The sale tree's
  // category says nothing, so there it's the title only.
  const category = (inFashion && categoryOf(leaf)) || categoryOf(lowerTitle)
    // A whole "… obuv" tree is shoes even when the leaf is just "Dámska obuv".
    || (inFashion && path.includes('obuv') ? 'shoes' : null);
  if (!category) return { skip: 'unknown category' };

  const gender = (inFashion && genderOf(path)) || genderOf(lowerTitle);
  if (!gender) return { skip: 'unknown gender' };

  const link = normalize(item.link);
  const image = normalize(item.image_link);
  if (!/^https:\/\//.test(link)) return { skip: 'bad link' };
  if (!/^https:\/\//.test(image)) return { skip: 'no image' };

  // sale_price, when present and lower, is what the customer actually pays.
  const regular = parsePrice(item.price);
  const sale = parsePrice(item.sale_price);
  const price = sale !== null && regular !== null && sale < regular ? sale : regular;
  if (price === null) return { skip: 'no price' };
  if (price < MIN_PRICE_EUR) return { skip: 'price under minimum' };

  if (item.availability && item.availability !== 'in_stock') return { skip: 'not in stock' };

  const details = [].concat(item.product_detail ?? []);
  const colour = normalize(details.find((d) => normalize(d.attribute_name) === 'Farba')?.attribute_value).toLowerCase();

  const styles = stylesOf({
    // Not the sale tree's leaf: "…oblečenie v zľave" says nothing about style.
    text: inFashion ? `${lowerTitle} ${leaf}` : lowerTitle,
    description: normalize(item.description).slice(0, 300).toLowerCase(),
    colour,
  });
  if (styles.length === 0) return { skip: 'no style matched' };

  return {
    product: {
      source_id: String(item.id),
      name: title,
      category,
      gender,
      budget_range: budgetOf(price),
      price_eur: Math.round(price * 100) / 100,
      image_url: image,
      affiliate_url: dognetLink(link),
      sizes: null, // this feed has no size data
      shop_url: link, // for the review page only; not stored
      style_archetype: styles,
      brand: normalize(item.brand) || null,
      description: shortDescription(item.description),
    },
  };
}

// ─── Reading the feed ───────────────────────────────────────────────────────

const parser = new XMLParser({
  removeNSPrefix: true,   // g:title → title
  parseTagValue: false,   // keep ids and prices as strings, never numbers
  ignoreAttributes: true,
  isArray: (name) => ['item', 'product_detail', 'additional_image_link'].includes(name),
});

export function readItems(text) {
  return parser.parse(text)?.rss?.channel?.item ?? [];
}

// For the review page's "left out" section.
export function preview(item) {
  return {
    image: normalize(item.image_link),
    name: normalize(item.title),
    url: normalize(item.link),
    meta: normalize(item.product_type).split('>').pop().trim(),
  };
}
