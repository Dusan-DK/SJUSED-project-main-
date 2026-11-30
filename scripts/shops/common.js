/*
  Helpers shared by every shop's rules (scripts/shops/<shop>.js).
  Pure functions, apart from readFeedText which reads the file.
*/
import fs from 'node:fs';
import zlib from 'node:zlib';

// ─── Reading the file ───────────────────────────────────────────────────────

/*
  Returns the feed as text. Accepts the file as downloaded: plain, or gzip
  (.gz) — detected by its first two bytes, not the name, because networks
  name these files inconsistently ("…xml feed.gz" that holds a CSV).
*/
export function readFeedText(filePath) {
  const bytes = fs.readFileSync(filePath);
  const gzipped = bytes[0] === 0x1f && bytes[1] === 0x8b;
  // maxOutputLength: refuse to inflate anything absurd (a malformed archive).
  const raw = gzipped ? zlib.gunzipSync(bytes, { maxOutputLength: 1024 ** 3 }) : bytes;
  return raw.toString('utf8').replace(/^﻿/, ''); // drop a UTF-8 BOM
}

/*
  Minimal RFC 4180 CSV parser: "quoted fields", "" inside quotes, and line
  breaks inside quoted fields. `delimiter` is ',' by default; bonprix uses
  '|'. Returns one object per row, keyed by the header row.
*/
export function parseCsv(text, delimiter = ',') {
  const rows = [];
  let row = [];
  let field = '';
  let quoted = false;

  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (quoted) {
      if (c === '"') {
        if (text[i + 1] === '"') { field += '"'; i++; } else quoted = false;
      } else field += c;
    } else if (c === '"') quoted = true;
    else if (c === delimiter) { row.push(field); field = ''; }
    else if (c === '\n' || c === '\r') {
      if (c === '\r' && text[i + 1] === '\n') i++;
      row.push(field); field = '';
      rows.push(row); row = [];
    } else field += c;
  }
  if (field !== '' || row.length) { row.push(field); rows.push(row); }

  const [header, ...data] = rows.filter((r) => r.length > 1 || r[0] !== '');
  return data.map((r) => Object.fromEntries(header.map((h, i) => [h, r[i] ?? ''])));
}

// ─── Text ───────────────────────────────────────────────────────────────────

export function normalize(text) {
  return String(text ?? '')
    .replace(/<[^>]*>/g, ' ')          // descriptions can contain HTML
    .replace(/&nbsp;| /g, ' ')
    .replace(/&amp;/g, '&')
    .replace(/&quot;/g, '"')
    .replace(/&#39;|&apos;/g, "'")
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/\s+/g, ' ')
    .trim();
}

/*
  Word-start matching for Slovak. has(text, ['mikin']) is true for mikina,
  mikiny, mikinou. A stem ending in $ must be the WHOLE word: 'rifle$'
  matches "rifle" but not "riflová". \p{L} = any letter, so the boundaries
  work for č, š, ž… (\b does not).
*/
const regexCache = new Map();
function stemRegex(stem) {
  const whole = stem.endsWith('$');
  const body = (whole ? stem.slice(0, -1) : stem).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  return new RegExp(`(?<!\\p{L})${body}${whole ? '(?!\\p{L})' : ''}`, 'iu');
}
export function has(text, stems) {
  return stems.some((s) => {
    if (!regexCache.has(s)) regexCache.set(s, stemRegex(s));
    return regexCache.get(s).test(text);
  });
}

export const capitalize = (s) => (s ? s[0].toUpperCase() + s.slice(1) : s);

// ─── Budget ─────────────────────────────────────────────────────────────────

// Agreed 2026-11-30: <25 low, 25–50 medium, 50–100 high, >100 premium.
export const MIN_PRICE_EUR = 5; // below this a listing is almost always junk
export function budgetOf(price) {
  if (price < 25) return 'low';
  if (price < 50) return 'medium';
  if (price < 100) return 'high';
  return 'premium';
}

export function parsePrice(value) {
  const n = parseFloat(String(value ?? '').replace(',', '.'));
  return Number.isFinite(n) ? n : null;
}

// ─── Affiliate link ─────────────────────────────────────────────────────────

/*
  SJUSED earns through Dognet, for every shop. A feed's own links either go
  straight to the shop (earn nothing) or carry someone else's tracking (the
  Humanic feed's Awin links are Dognet's own Awin account, not ours). So
  every product link is the PLAIN shop URL wrapped in our Dognet deeplink:
  go.dognet.com counts the click for our channel, then redirects to `url`.

  The chid identifies the SJUSED channel. It is visible in every link we
  publish, so it is not a secret; same chid for every Dognet campaign.
*/
export const DOGNET_CHANNEL_ID = process.env.DOGNET_CHANNEL_ID || 'cGBBivYY';

export function dognetLink(shopUrl) {
  return `https://go.dognet.com/?chid=${encodeURIComponent(DOGNET_CHANNEL_ID)}&url=${encodeURIComponent(shopUrl)}`;
}

// Every product a shop returns is cut to at most 3 styles: the existing
// catalogue has 1–3, and more would let one product match everybody.
export const MAX_STYLES = 3;
