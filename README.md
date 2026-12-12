# Thirstlab: WooCommerce → Medusa migration demo

A headless shop for a fictional drinks brand, built on [Medusa 2](https://medusajs.com) with the official Next.js
storefront, plus an importer that moves a WooCommerce catalogue into Medusa.

I built it to practice the migration a real WooCommerce shop goes through when it moves to Medusa: export the products
from WooCommerce, check the mapping without writing anything, import, and see the same products, variants, prices and
stock in the new storefront.

![Imported product in the Next.js storefront, with the WooCommerce sale price as a Medusa price list](docs/storefront-sale-price.png)

## The WooCommerce importer

```bash
cd apps/backend
npx medusa exec ./src/scripts/import-woocommerce.ts dry-run              # show the plan, write nothing
npx medusa exec ./src/scripts/import-woocommerce.ts                      # import data/woocommerce-sample.csv
npx medusa exec ./src/scripts/import-woocommerce.ts path/to/export.csv currency=eur
```

It reads the CSV that **WooCommerce → Products → Export** produces.

| WooCommerce | Medusa |
| --- | --- |
| Simple product | Product with one variant (and Medusa's default option) |
| Variable product + variation rows | Product with options and variants; variations are linked by `id:<ID>` or parent SKU |
| Attributes (`Attribute N name` / `value(s)`) | Product-specific options |
| Regular price | Variant price in the chosen currency |
| Sale price | One active "WooCommerce sale prices" price list, so the storefront shows the discount |
| Stock / In stock? | Inventory levels at the store's stock location (0 when out of stock) |
| `Drinks > Lemonade` categories | Nested product categories, created if missing |
| Tags, images (comma-separated URLs), published / draft | Tags, images and thumbnail, product status |
| HTML description | Plain text |
| WooCommerce IDs | `metadata.woocommerce_id` on products and variants, so the import is traceable |

Design decisions:

- **Plan first, then write.** `src/lib/woocommerce/` is pure code (CSV parsing and mapping) with unit tests; the script
  only takes the plan and runs Medusa's own workflows (`createProductsWorkflow`, `createInventoryLevelsWorkflow`,
  `createPriceListsWorkflow`, ...), so validation and events work as if the products were created in the admin.
- **Safe to re-run.** Products are matched by handle; ones that already exist are skipped.
- **Loud about what it can't map.** Grouped and external products, and "any value" variations (Medusa needs one value
  per option) are skipped with a warning instead of being imported wrong.

Not covered yet (the next steps of a full migration): customers and orders, product reviews, SEO redirects from the old
WooCommerce URLs to the new handles, and images re-uploaded to Medusa's file storage instead of hotlinked.

## Run it locally

Needs Node 22.23+, PostgreSQL and pnpm.

```bash
pnpm install
cp apps/backend/.env.template apps/backend/.env    # set DATABASE_URL to your Postgres database
cd apps/backend && npx medusa db:migrate         # tables plus the demo region, store and stock location
npx medusa exec ./src/scripts/import-woocommerce.ts
cd ../.. && pnpm dev                             # backend on :9000 (admin at /app), storefront on :8000
```

The storefront reads `apps/storefront/.env.local`: `NEXT_PUBLIC_MEDUSA_BACKEND_URL=http://localhost:9000`,
`NEXT_PUBLIC_DEFAULT_REGION=dk` and `NEXT_PUBLIC_MEDUSA_PUBLISHABLE_KEY` (from the admin: Settings → Publishable API Keys).

## Tests

```bash
cd apps/backend && pnpm run test:unit -- src/lib/woocommerce
```

## Project layout

Medusa's DTC starter (a pnpm/Turborepo monorepo); its original README is in [docs/medusa-starter.md](docs/medusa-starter.md).

- `apps/backend/src/lib/woocommerce/` – CSV parser and WooCommerce → Medusa mapping, with tests
- `apps/backend/src/scripts/import-woocommerce.ts` – the import script
- `apps/backend/data/woocommerce-sample.csv` – a sample WooCommerce export (fictional products)
- `apps/storefront/` – the Next.js storefront

The clothing products in the store come from Medusa's own demo seed; the drinks are the imported WooCommerce products.

## Photo credits

Product photos are from [Unsplash](https://unsplash.com), hotlinked from the sample export:
[Julia D'Alkmin](https://unsplash.com/@jdalkmin) (Sparkling Lemonade),
[Lachlan Wang](https://unsplash.com/@lachlanwang) (Peach Iced Tea),
[Jay Gajjar](https://unsplash.com/@jaygajjar) (Yerba Mate Cola),
[Dolshyne](https://unsplash.com/@dolshyne) (Tasting Box),
[Kajetan Powolny](https://unsplash.com/@brutalgeometric) (Logo Glass).
