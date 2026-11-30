/*
  Columns for importing products from affiliate feeds (scripts/import-skvelamoda.js).

  source, source_id  Where a product came from and the shop's own id for it
                     ('skvelamoda', '1250'). The UNIQUE pair is what lets a
                     re-import UPDATE a product instead of adding a duplicate.
                     Hand-added products (the original 121) keep both NULL;
                     Postgres treats NULLs as distinct, so they never collide.
  price_eur          The feed's current price. Stored for the budget tier and
                     for later, but deliberately not shown on the cards.
  active             false = no longer in the shop's feed (sold out / removed).
                     Hidden from recommendations, but the row is KEPT, so
                     people's Liked lists and the activity log stay intact, and
                     it reappears by itself if the shop restocks it.
  updated_at         When the import last touched it.

  SAFE ON AN EXISTING DATABASE: adds columns only; every existing product
  becomes active = true, which is what it already was in practice.
*/

BEGIN;

ALTER TABLE products
  ADD COLUMN IF NOT EXISTS source     TEXT,
  ADD COLUMN IF NOT EXISTS source_id  TEXT,
  ADD COLUMN IF NOT EXISTS price_eur  NUMERIC(10, 2),
  ADD COLUMN IF NOT EXISTS active     BOOLEAN NOT NULL DEFAULT true,
  ADD COLUMN IF NOT EXISTS updated_at TIMESTAMP;

ALTER TABLE products
  ADD CONSTRAINT products_source_source_id_key UNIQUE (source, source_id);

COMMIT;
