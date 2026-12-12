/**
 * Imports products from a WooCommerce product CSV export into Medusa.
 *
 *   npx medusa exec ./src/scripts/import-woocommerce.ts [file.csv] [dry-run] [currency=eur]
 *
 * (The Medusa CLI rejects unknown --flags, so the options are plain words.)
 * Without a file it imports data/woocommerce-sample.csv. dry-run prints the
 * plan (products, variants, warnings) and writes nothing.
 *
 * What it maps:
 * - simple and variable products (variations become variants; attributes become options)
 * - categories with their hierarchy ("Drinks > Lemonade"), tags, images, draft/published
 * - regular prices; sale prices go into one "WooCommerce sale prices" price list
 * - stock quantities, as inventory levels at the store's stock location
 *
 * Re-running is safe: a product whose handle already exists is skipped.
 */
import { readFileSync } from 'fs'
import path from 'path'
import {
  createInventoryLevelsWorkflow,
  createPriceListsWorkflow,
  createProductCategoriesWorkflow,
  createProductTagsWorkflow,
  createProductsWorkflow,
} from '@medusajs/medusa/core-flows'
import {
  ContainerRegistrationKeys,
  MedusaError,
  PriceListStatus,
  ProductStatus,
} from '@medusajs/framework/utils'
import type { ExecArgs } from '@medusajs/framework/types'
import { parseCsv } from '../lib/woocommerce/csv'
import { planImport, slugify, type PlannedProduct } from '../lib/woocommerce/map'

const SALE_PRICE_LIST = 'WooCommerce sale prices'

export default async function importWooCommerce({ container, args = [] }: ExecArgs) {
  const logger = container.resolve(ContainerRegistrationKeys.LOGGER)
  const query = container.resolve(ContainerRegistrationKeys.QUERY)

  const options = args.map((arg) => arg.replace(/^--/, ''))
  const dryRun = options.includes('dry-run')
  const currency = (options.find((arg) => arg.startsWith('currency='))?.split('=')[1] ?? 'eur').toLowerCase()
  const file = path.resolve(
    options.find((arg) => arg !== 'dry-run' && !arg.startsWith('currency=')) ??
      path.join(process.cwd(), 'data/woocommerce-sample.csv')
  )

  const plan = planImport(parseCsv(readFileSync(file, 'utf8')))
  logger.info(`Read ${plan.products.length} product(s) from ${path.basename(file)}`)
  plan.warnings.forEach((warning) => logger.warn(warning))

  if (dryRun) {
    for (const product of plan.products) {
      logger.info(
        `${product.published ? 'published' : 'draft    '}  ${product.handle}  ` +
          `(${product.variants.length} variant(s): ${product.variants.map((v) => `${v.title} ${v.price} ${currency}`).join(', ')})`
      )
    }
    logger.info('Dry run: nothing written.')
    return
  }

  // ---- What the store already has --------------------------------------------

  const [{ data: salesChannels }, { data: shippingProfiles }, { data: stockLocations }, { data: existing }] =
    await Promise.all([
      query.graph({ entity: 'sales_channel', fields: ['id'] }),
      query.graph({ entity: 'shipping_profile', fields: ['id'] }),
      query.graph({ entity: 'stock_location', fields: ['id'] }),
      query.graph({ entity: 'product', fields: ['handle'] }),
    ])

  const salesChannel = salesChannels[0]
  const shippingProfile = shippingProfiles[0]
  const stockLocation = stockLocations[0]
  if (!salesChannel || !shippingProfile || !stockLocation) {
    throw new MedusaError(
      MedusaError.Types.NOT_FOUND,
      'Needs a sales channel, shipping profile and stock location. Run the initial data seed first.'
    )
  }

  const takenHandles = new Set(existing.map((product) => product.handle))
  const products = plan.products.filter((product) => {
    if (takenHandles.has(product.handle)) {
      logger.info(`Skipping "${product.title}": handle "${product.handle}" already exists`)
      return false
    }
    return true
  })
  if (!products.length) {
    logger.info('Nothing new to import.')
    return
  }

  const categoryIds = await ensureCategories(container, products)
  const tagIds = await ensureTags(container, products)

  // ---- Products ---------------------------------------------------------------

  const { result: created } = await createProductsWorkflow(container).run({
    input: {
      products: products.map((product) => ({
        title: product.title,
        handle: product.handle,
        subtitle: product.subtitle,
        description: product.description,
        status: product.published ? ProductStatus.PUBLISHED : ProductStatus.DRAFT,
        thumbnail: product.images[0],
        images: product.images.map((url) => ({ url })),
        shipping_profile_id: shippingProfile.id,
        sales_channels: [{ id: salesChannel.id }],
        category_ids: product.categories.map((categoryPath) => categoryIds.get(categoryPath.join(' > '))!),
        tag_ids: product.tags.map((tag) => tagIds.get(tag)!),
        // Options belong to this product only, as WooCommerce's local attributes do.
        options: product.options.map((option) => ({ ...option, is_exclusive: true })),
        metadata: { woocommerce_id: product.wooId },
        variants: product.variants.map((variant) => ({
          title: variant.title,
          sku: variant.sku,
          options: variant.options,
          weight: variant.weight,
          manage_inventory: variant.stock !== undefined,
          prices: [{ amount: variant.price, currency_code: currency }],
          metadata: { woocommerce_id: variant.wooId },
        })),
      })),
    },
  })
  logger.info(`Created ${created.length} product(s)`)

  // ---- Stock and sale prices, matched back to the new variants by SKU or WooCommerce id ----

  const { data: variants } = await query.graph({
    entity: 'product_variant',
    fields: ['id', 'metadata', 'inventory_items.inventory_item_id'],
    filters: { product_id: created.map((product) => product.id) },
  })
  const variantFor = (wooId: string) =>
    variants.find((variant) => (variant.metadata as Record<string, unknown> | null)?.woocommerce_id === wooId)

  const inventoryLevels: { location_id: string; inventory_item_id: string; stocked_quantity: number }[] = []
  const salePrices: { amount: number; currency_code: string; variant_id: string }[] = []

  for (const planned of products.flatMap((product) => product.variants)) {
    const variant = variantFor(planned.wooId)
    if (!variant) {
      continue
    }
    const inventoryItemId = variant.inventory_items?.[0]?.inventory_item_id
    if (planned.stock !== undefined && inventoryItemId) {
      inventoryLevels.push({
        location_id: stockLocation.id,
        inventory_item_id: inventoryItemId,
        stocked_quantity: planned.inStock ? planned.stock : 0,
      })
    }
    if (planned.salePrice !== undefined && planned.salePrice < planned.price) {
      salePrices.push({ amount: planned.salePrice, currency_code: currency, variant_id: variant.id })
    }
  }

  if (inventoryLevels.length) {
    await createInventoryLevelsWorkflow(container).run({ input: { inventory_levels: inventoryLevels } })
    logger.info(`Set stock for ${inventoryLevels.length} variant(s)`)
  }

  if (salePrices.length) {
    await createPriceListsWorkflow(container).run({
      input: {
        price_lists_data: [
          {
            title: SALE_PRICE_LIST,
            description: `Sale prices imported from ${path.basename(file)}`,
            // No type given: Medusa price lists default to "sale", shown as a discount.
            status: PriceListStatus.ACTIVE,
            prices: salePrices,
          },
        ],
      },
    })
    logger.info(`Added ${salePrices.length} sale price(s) to "${SALE_PRICE_LIST}"`)
  }

  logger.info('WooCommerce import finished.')
}

/** Creates any missing categories, parents first, and returns "A > B" → category id. */
async function ensureCategories(container: ExecArgs['container'], products: PlannedProduct[]) {
  const query = container.resolve(ContainerRegistrationKeys.QUERY)
  const { data: existing } = await query.graph({
    entity: 'product_category',
    fields: ['id', 'handle'],
  })
  // Handles encode the path ("drinks-lemonade"), so the same name under two parents stays apart.
  const byHandle = new Map(existing.map((category) => [category.handle, category.id as string]))
  const ids = new Map<string, string>()

  for (const categoryPath of products.flatMap((product) => product.categories)) {
    let parentId: string | undefined
    for (let depth = 1; depth <= categoryPath.length; depth++) {
      const handle = slugify(categoryPath.slice(0, depth).join(' '))
      let id = byHandle.get(handle)
      if (!id) {
        const { result } = await createProductCategoriesWorkflow(container).run({
          input: {
            product_categories: [
              { name: categoryPath[depth - 1], handle, is_active: true, parent_category_id: parentId },
            ],
          },
        })
        id = result[0].id
        byHandle.set(handle, id)
      }
      parentId = id
    }
    ids.set(categoryPath.join(' > '), parentId!)
  }
  return ids
}

/** Creates any missing tags and returns tag value → tag id. */
async function ensureTags(container: ExecArgs['container'], products: PlannedProduct[]) {
  const query = container.resolve(ContainerRegistrationKeys.QUERY)
  const wanted = [...new Set(products.flatMap((product) => product.tags))]
  const { data: existing } = await query.graph({ entity: 'product_tag', fields: ['id', 'value'] })
  const missing = wanted.filter((value) => !existing.some((tag) => tag.value === value))

  if (missing.length) {
    await createProductTagsWorkflow(container).run({
      input: { product_tags: missing.map((value) => ({ value })) },
    })
  }
  const { data: all } = await query.graph({ entity: 'product_tag', fields: ['id', 'value'] })
  return new Map(all.map((tag) => [tag.value as string, tag.id as string]))
}
