/*
  Import / refresh one shop's products from its affiliate feed.

    npm run import -- <shop> "C:\path\to\feed"                  DRY RUN
    npm run import -- <shop> "C:\path\to\feed" --apply          write to LOCAL DB
    npm run import -- <shop> "C:\path\to\feed" --apply --prod   write to PRODUCTION
                                                (address in .env.production)

  Shops: see SHOPS below. Each has a rules file in scripts/shops/<shop>.js
  that knows that feed's format and decides what becomes a product. Shortcuts:
  npm run import:<shop> (skvelamoda, humanic, bonprix, blancheporte, panskaelegancia) -- "<feed>" [--apply].
  The feed can be passed as downloaded, plain or gzipped (.gz).

  DRY RUN (default) touches nothing. It prints what WOULD happen and writes a
  review page (<shop>-review.html, next to the feed file) with sample
  products for every style, so the tagging can be checked by eye first.

  --apply writes to the database in DATABASE_URL / .env, in one transaction:
    1. new products are added, known ones (same shop id) are updated — name,
       price, budget, image, styles, sizes… everything is refreshed;
    2. that shop's products that are no longer in the feed, or no longer pass
       the rules, are marked active = false: hidden from recommendations but
       kept, so Liked lists don't break. They come back if they reappear.
  Only that shop's products are touched — never another shop's, and never
  the hand-added catalogue (source IS NULL).

  Safety: if the feed would deactivate more than half of the shop's
  currently active products — a truncated or wrong file, usually — it stops
  without writing. Add --force only if that drop is real.

  Shop rules files export:
    SOURCE            stored in products.source
    readItems(text)   → the feed's items, in whatever shape mapItem wants
    mapItem(item)     → { product } or { skip: 'reason' }
    preview(item)     → { image, name, url, meta } for the review page
*/
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { readFeedText } from './shops/common.js';

const SHOPS = ['skvelamoda', 'humanic', 'bonprix', 'blancheporte', 'panskaelegancia'];
const BATCH = 500;
const MAX_DEACTIVATE_SHARE = 0.5;
const REVIEW_SAMPLES = 36;

const args = process.argv.slice(2);
const apply = args.includes('--apply');
const force = args.includes('--force');
const prod = args.includes('--prod');
const [shopName, feedPath] = args.filter((a) => !a.startsWith('--'));

if (!SHOPS.includes(shopName) || !feedPath || !fs.existsSync(feedPath)) {
  console.error(`Usage: npm run import -- <${SHOPS.join('|')}> "<path to feed>" [--apply] [--prod] [--force]`);
  process.exit(1);
}

/*
  --prod: write to PRODUCTION, whose address is kept in .env.production
  (one line: DATABASE_URL=<Render "External Database URL">; git-ignored).

  This replaces setting DATABASE_URL in the terminal, which twice failed
  silently (wrong syntax for that terminal) and fell back to the local .env,
  so a "production" import quietly went to the local database. Read from a
  file, with a hard stop if it's missing or local, that can't happen.
  Without --prod the import always uses the local .env, as before.
*/
const PROD_ENV_FILE = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', '.env.production');
const isLocalHost = (h) => ['localhost', '127.0.0.1', '::1', ''].includes(h);

if (prod && apply) {
  if (!fs.existsSync(PROD_ENV_FILE)) {
    console.error(`--prod needs ${PROD_ENV_FILE}`);
    console.error('Create it with one line:  DATABASE_URL=<External Database URL from Render>');
    process.exit(1);
  }
  const { parse } = await import('dotenv');
  const url = parse(fs.readFileSync(PROD_ENV_FILE)).DATABASE_URL;
  let host = '';
  try { host = new URL(url).hostname; } catch { /* stays '' */ }
  if (isLocalHost(host)) {
    console.error(`STOPPED: .env.production has no remote DATABASE_URL (found host "${host}"). Nothing was written.`);
    process.exit(1);
  }
  // Set BEFORE db.js loads: dotenv never overrides a variable already set,
  // so the local .env can no longer win.
  process.env.DATABASE_URL = url;
  process.env.NODE_ENV = 'production'; // db.js turns on SSL, which Render requires
}
const shop = await import(`./shops/${shopName}.js`);
const SOURCE = shop.SOURCE;

// ─── Read + map ─────────────────────────────────────────────────────────────

const items = shop.readItems(readFeedText(feedPath));
if (items.length === 0) {
  console.error('No products found — is this the right file for this shop?');
  process.exit(1);
}

const products = [];
const skipped = new Map(); // reason → count
const noStyle = [];        // samples of what the style rules left out
const seen = new Set();

for (const item of items) {
  const result = shop.mapItem(item);
  if (result.skip) {
    skipped.set(result.skip, (skipped.get(result.skip) ?? 0) + 1);
    if (result.skip === 'no style matched') noStyle.push(item);
    continue;
  }
  // A shop's ids should be unique; if that ever breaks, the first wins.
  if (seen.has(result.product.source_id)) {
    skipped.set('duplicate id', (skipped.get('duplicate id') ?? 0) + 1);
    continue;
  }
  seen.add(result.product.source_id);
  products.push(result.product);
}

// ─── Report ─────────────────────────────────────────────────────────────────

function countBy(list, key) {
  const m = new Map();
  for (const x of list) for (const k of [].concat(key(x))) m.set(k, (m.get(k) ?? 0) + 1);
  return [...m].sort((a, b) => b[1] - a[1]);
}
const line = (pairs) => pairs.map(([k, v]) => `${k} ${v}`).join(' · ');

console.log(`\n${SOURCE}: ${items.length} feed items → ${products.length} products pass the rules\n`);
console.log('Skipped:     ', line([...skipped].sort((a, b) => b[1] - a[1])));
console.log('By zone:     ', line(countBy(products, (p) => `${p.gender}/${p.category}`)));
console.log('Styles:      ', line(countBy(products, (p) => p.style_archetype)));
console.log('Budget:      ', line(countBy(products, (p) => p.budget_range)));
console.log('Sizes known: ', `${products.filter((p) => p.sizes).length} of ${products.length}`);
console.log('No description:', products.filter((p) => !p.description).length);

// ─── Review page ────────────────────────────────────────────────────────────

// Deterministic sample: the same feed always gives the same review page, so
// a change in the rules shows up as a change in the page.
function sample(list, n) {
  if (list.length <= n) return list;
  const step = list.length / n;
  return Array.from({ length: n }, (_, i) => list[Math.floor(i * step)]);
}
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);

function card({ image, name, url, meta, desc }) {
  return `<a class="card" href="${esc(url)}" target="_blank" rel="noopener noreferrer">
    <img src="${esc(image)}" alt="" loading="lazy" referrerpolicy="no-referrer">
    <b>${esc(name)}</b><small>${esc(meta)}</small>${desc ? `<i>${esc(desc)}</i>` : ''}</a>`;
}

const STYLES = ['elegant', 'oldMoney', 'streetwear', 'minimalist', 'casual'];
const sections = STYLES.map((style) => {
  const tagged = products.filter((p) => p.style_archetype.includes(style));
  return `<h2>${style} <span>${tagged.length} products · showing ${Math.min(tagged.length, REVIEW_SAMPLES)}</span></h2>
  <div class="grid">${sample(tagged, REVIEW_SAMPLES).map((p) => card({
    image: p.image_url, name: p.name, url: p.shop_url, desc: p.description,
    meta: `${p.gender} · ${p.category} · ${p.budget_range} (${p.price_eur} €) · ${p.style_archetype.join(', ')}`
      + (p.sizes ? ` · sizes ${p.sizes.join(' ')}` : ''),
  })).join('')}</div>`;
});
sections.push(`<h2>Left out — no style matched <span>${noStyle.length} items · showing ${Math.min(noStyle.length, REVIEW_SAMPLES)}</span></h2>
  <div class="grid">${sample(noStyle, REVIEW_SAMPLES).map((it) => card(shop.preview(it))).join('')}</div>`);

const reviewPath = path.join(path.dirname(path.resolve(feedPath)), `${SOURCE}-review.html`);
fs.writeFileSync(reviewPath, `<!doctype html><meta charset="utf-8"><title>${SOURCE} import review</title>
<style>
  body{font:14px system-ui,sans-serif;margin:24px;background:#f5f8fb;color:#0f172a}
  h1{margin:0 0 4px} p{color:#475569;margin:0 0 16px}
  h2{margin:32px 0 12px} h2 span{font-size:13px;font-weight:400;color:#64748b}
  .grid{display:grid;grid-template-columns:repeat(auto-fill,minmax(170px,1fr));gap:12px}
  .card{display:flex;flex-direction:column;gap:4px;background:#fff;border-radius:12px;padding:10px;
        text-decoration:none;color:inherit;box-shadow:0 0 0 1px #e2e8f0}
  .card img{width:100%;aspect-ratio:3/4;object-fit:contain;background:#fff}
  small{color:#64748b} i{color:#475569;font-size:12px}
</style>
<h1>${SOURCE} import review</h1>
<p>${products.length} of ${items.length} feed items pass. Each card links to the shop page (plain link — clicking here doesn't count as an affiliate click). Check: does each product look like the style it's listed under?</p>
${sections.join('\n')}`);
console.log(`\nReview page:  ${reviewPath}`);

if (!apply) {
  console.log('\nDRY RUN — nothing was written. Add --apply to write to the database.\n');
  process.exit(0);
}

// ─── Apply ──────────────────────────────────────────────────────────────────

// Imported here, not at the top, so a dry run never opens a DB connection.
const { default: db } = await import('../db.js');
const client = await db.connect();

// Say loudly WHERE this is writing. A DATABASE_URL that a terminal silently
// failed to set falls back to the local .env, and the run looks the same.
{
  const { rows: [t] } = await client.query('SELECT current_database() AS db');
  let host = '?';
  try { host = new URL(process.env.DATABASE_URL).hostname; } catch { /* keep '?' */ }
  const local = isLocalHost(host);
  console.log(`\nWRITING TO: database "${t.db}" on ${host} (${local ? 'LOCAL' : 'PRODUCTION'})`);
  // Belt and braces: --prod must never end up writing locally.
  if (prod && local) {
    console.error('STOPPED: --prod was given but this is the local database. Nothing was written.');
    client.release();
    await db.end();
    process.exit(1);
  }
}

try {
  const activeBefore = Number((await client.query(
    'SELECT count(*) FROM products WHERE source = $1 AND active', [SOURCE],
  )).rows[0].count);
  const incomingIds = products.map((p) => p.source_id);

  const wouldDeactivate = Number((await client.query(
    'SELECT count(*) FROM products WHERE source = $1 AND active AND NOT (source_id = ANY($2::text[]))',
    [SOURCE, incomingIds],
  )).rows[0].count);

  if (activeBefore > 0 && wouldDeactivate / activeBefore > MAX_DEACTIVATE_SHARE && !force) {
    console.error(`\nSTOPPED: this feed would hide ${wouldDeactivate} of ${activeBefore} active ${SOURCE} products.`);
    console.error('That usually means a truncated or wrong file. Nothing was written.');
    console.error('If the drop is real, run again with --force.\n');
    process.exitCode = 1;
  } else {
    await client.query('BEGIN');

    let inserted = 0;
    let updated = 0;
    for (let i = 0; i < products.length; i += BATCH) {
      const batch = products.slice(i, i + BATCH).map(({ shop_url: _unused, ...p }) => p);
      /*
        One statement per 500 products instead of one per product — against a
        remote database that is the difference between seconds and minutes.
        `xmax = 0` is true only for a freshly inserted row.
      */
      const { rows } = await client.query(
        `INSERT INTO products
           (source, source_id, name, category, gender, budget_range, price_eur,
            image_url, affiliate_url, style_archetype, brand, description, sizes,
            active, updated_at)
         SELECT $1, x.source_id, x.name, x.category, x.gender, x.budget_range, x.price_eur,
                x.image_url, x.affiliate_url, x.style_archetype, x.brand, x.description, x.sizes,
                true, now()
           FROM jsonb_to_recordset($2::jsonb) AS x(
             source_id text, name text, category text, gender text, budget_range text,
             price_eur numeric, image_url text, affiliate_url text, style_archetype text[],
             brand text, description text, sizes text[])
         ON CONFLICT (source, source_id) DO UPDATE SET
           name = EXCLUDED.name,
           category = EXCLUDED.category,
           gender = EXCLUDED.gender,
           budget_range = EXCLUDED.budget_range,
           price_eur = EXCLUDED.price_eur,
           image_url = EXCLUDED.image_url,
           affiliate_url = EXCLUDED.affiliate_url,
           style_archetype = EXCLUDED.style_archetype,
           brand = EXCLUDED.brand,
           description = EXCLUDED.description,
           sizes = EXCLUDED.sizes,
           active = true,
           updated_at = now()
         RETURNING (xmax = 0) AS inserted`,
        [SOURCE, JSON.stringify(batch)],
      );
      for (const r of rows) r.inserted ? inserted++ : updated++;
    }

    const deactivated = await client.query(
      `UPDATE products SET active = false, updated_at = now()
        WHERE source = $1 AND active AND NOT (source_id = ANY($2::text[]))`,
      [SOURCE, incomingIds],
    );

    await client.query('COMMIT');
    console.log(`\nAPPLIED: ${inserted} added · ${updated} updated · ${deactivated.rowCount} hidden (left the feed)\n`);
  }
} catch (err) {
  await client.query('ROLLBACK').catch(() => {});
  console.error('\nImport FAILED, nothing was written:', err.message);
  process.exitCode = 1;
} finally {
  client.release();
  await db.end();
}
