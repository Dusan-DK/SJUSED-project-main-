/*
  Sizes, as part of the profile and the recommendations.

  quiz_profiles gets three OPTIONAL sizes. NULL means "skipped / don't know",
  and recommendations then ignore size for that kind of product:
    top_size    → tops and dresses     XS … XXXL
    bottom_size → bottoms              XS … XXXL
    shoe_size   → shoes                EU 35 … 47
  (Headwear has no size.)

  products gets `sizes`: the sizes the product is available in, using the same
  labels ('M', '38'). NULL means UNKNOWN — none of the existing products and
  nothing in the current Skvelamoda feed has size data, so for now every
  product is unknown. Unknown products are still shown, ranked below products
  confirmed in the user's size; a product whose sizes are known and don't
  include the user's size is hidden.

  The CHECKs repeat validation.js on purpose: the import script writes
  products.sizes without going through the API, so the database is the last
  line of defence against a typo like 'm' or 'XL ' silently never matching.

  SAFE ON AN EXISTING DATABASE: only adds nullable columns, so every existing
  row stays valid and existing users simply have no sizes yet.
*/

BEGIN;

ALTER TABLE quiz_profiles
  ADD COLUMN IF NOT EXISTS top_size    TEXT,
  ADD COLUMN IF NOT EXISTS bottom_size TEXT,
  ADD COLUMN IF NOT EXISTS shoe_size   TEXT;

ALTER TABLE quiz_profiles
  ADD CONSTRAINT quiz_profiles_top_size_check
    CHECK (top_size IN ('XS','S','M','L','XL','XXL','XXXL')),
  ADD CONSTRAINT quiz_profiles_bottom_size_check
    CHECK (bottom_size IN ('XS','S','M','L','XL','XXL','XXXL')),
  ADD CONSTRAINT quiz_profiles_shoe_size_check
    CHECK (shoe_size IN ('35','36','37','38','39','40','41','42','43','44','45','46','47'));

ALTER TABLE products
  ADD COLUMN IF NOT EXISTS sizes TEXT[];

-- <@ is "every element is one of these". A NULL column passes a CHECK.
ALTER TABLE products
  ADD CONSTRAINT products_sizes_check
    CHECK (sizes <@ ARRAY['XS','S','M','L','XL','XXL','XXXL',
                          '35','36','37','38','39','40','41','42','43','44','45','46','47']::text[]);

COMMIT;
