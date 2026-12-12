/**
 * Turns rows of a WooCommerce product CSV export (Products → Export) into a
 * plan of Medusa products. Pure functions only: no database access, so the
 * mapping can be unit tested and checked with --dry-run before anything is
 * written.
 *
 * Supported WooCommerce product types: simple, variable (with its variation
 * rows). Grouped, external and other types are skipped with a warning.
 */

export type WooRow = Record<string, string>

export type PlannedVariant = {
  title: string
  sku?: string
  /** Option title → value, e.g. { Size: "330 ml" } */
  options: Record<string, string>
  /** Regular price in the shop currency, major units (e.g. 2.9) */
  price: number
  /** WooCommerce sale price, imported into a Medusa "sale" price list */
  salePrice?: number
  /** Stock quantity; undefined when WooCommerce doesn't manage stock */
  stock?: number
  inStock: boolean
  /** Grams, from WooCommerce kilograms */
  weight?: number
  wooId: string
}

export type PlannedProduct = {
  wooId: string
  title: string
  handle: string
  description?: string
  subtitle?: string
  published: boolean
  images: string[]
  /** Category paths, e.g. [["Drinks", "Lemonade"]] from "Drinks > Lemonade" */
  categories: string[][]
  tags: string[]
  options: { title: string; values: string[] }[]
  variants: PlannedVariant[]
}

export type ImportPlan = {
  products: PlannedProduct[]
  warnings: string[]
}

/** Medusa needs at least one option; WooCommerce simple products have none. */
export const DEFAULT_OPTION = { title: 'Default option', value: 'Default option value' }

const list = (value: string | undefined) =>
  (value ?? '')
    .split(',')
    .map((item) => item.trim())
    .filter(Boolean)

const number = (value: string | undefined) => {
  const trimmed = (value ?? '').trim().replace(',', '.')
  if (!trimmed) {
    return undefined
  }
  const parsed = Number(trimmed)
  return Number.isFinite(parsed) ? parsed : undefined
}

export function slugify(text: string) {
  return text
    .normalize('NFKD')
    .replace(/[̀-ͯ]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-|-$/g, '')
}

/** WooCommerce descriptions are HTML; Medusa's are plain text. */
export function stripHtml(html: string | undefined) {
  if (!html) {
    return undefined
  }
  const text = html
    .replace(/<br\s*\/?>/gi, '\n')
    .replace(/<\/(p|li|h[1-6])>/gi, '\n')
    .replace(/<[^>]+>/g, '')
    .replace(/&amp;/g, '&')
    .replace(/&nbsp;/g, ' ')
    .replace(/\\n/g, '\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim()
  return text || undefined
}

/** "Attribute 1 name" / "Attribute 1 value(s)" pairs of a row. */
function attributes(row: WooRow) {
  const result: { name: string; values: string[] }[] = []
  for (let index = 1; row[`Attribute ${index} name`] !== undefined; index++) {
    const name = row[`Attribute ${index} name`].trim()
    if (name) {
      result.push({ name, values: list(row[`Attribute ${index} value(s)`]) })
    }
  }
  return result
}

function types(row: WooRow) {
  return list(row['Type']).map((type) => type.toLowerCase())
}

function variantFrom(row: WooRow, title: string, options: Record<string, string>): PlannedVariant {
  const kg = number(row['Weight (kg)'])
  return {
    title,
    sku: row['SKU']?.trim() || undefined,
    options,
    price: number(row['Regular price']) ?? 0,
    salePrice: number(row['Sale price']),
    stock: number(row['Stock']),
    inStock: row['In stock?']?.trim() !== '0',
    weight: kg === undefined ? undefined : Math.round(kg * 1000),
    wooId: row['ID']?.trim(),
  }
}

export function planImport(rows: WooRow[]): ImportPlan {
  const warnings: string[] = []
  const products: PlannedProduct[] = []
  const usedHandles = new Set<string>()

  const uniqueHandle = (name: string) => {
    const base = slugify(name) || 'product'
    let handle = base
    for (let n = 2; usedHandles.has(handle); n++) {
      handle = `${base}-${n}`
    }
    usedHandles.add(handle)
    return handle
  }

  // WooCommerce links a variation to its parent by "id:<ID>" or by the parent's SKU.
  const variationsByParent = new Map<string, WooRow[]>()
  for (const row of rows) {
    if (types(row).includes('variation')) {
      const parent = row['Parent']?.trim() ?? ''
      variationsByParent.set(parent, [...(variationsByParent.get(parent) ?? []), row])
    }
  }

  for (const row of rows) {
    const rowTypes = types(row)
    const name = row['Name']?.trim()
    const id = row['ID']?.trim()

    if (rowTypes.includes('variation')) {
      continue
    }

    if (!name) {
      warnings.push(`Row with ID ${id || '?'}: no name, skipped`)
      continue
    }

    if (!rowTypes.includes('simple') && !rowTypes.includes('variable')) {
      warnings.push(`"${name}": type "${row['Type']}" isn't supported, skipped`)
      continue
    }

    const product: PlannedProduct = {
      wooId: id,
      title: name,
      handle: uniqueHandle(name),
      description: stripHtml(row['Description']),
      subtitle: stripHtml(row['Short description'])?.split('\n')[0],
      published: row['Published']?.trim() === '1',
      images: list(row['Images']),
      categories: list(row['Categories']).map((path) =>
        path.split('>').map((part) => part.trim()).filter(Boolean)
      ),
      tags: list(row['Tags']),
      options: [],
      variants: [],
    }

    if (rowTypes.includes('simple')) {
      product.options = [{ title: DEFAULT_OPTION.title, values: [DEFAULT_OPTION.value] }]
      product.variants = [
        variantFrom(row, name, { [DEFAULT_OPTION.title]: DEFAULT_OPTION.value }),
      ]
    } else {
      const variations = [
        ...(variationsByParent.get(`id:${id}`) ?? []),
        ...(row['SKU']?.trim() ? variationsByParent.get(row['SKU'].trim()) ?? [] : []),
      ]
      const parentAttributes = attributes(row)

      if (!variations.length || !parentAttributes.length) {
        warnings.push(`"${name}": variable product without variations or attributes, skipped`)
        continue
      }

      product.options = parentAttributes.map((attribute) => ({
        title: attribute.name,
        values: attribute.values,
      }))

      for (const variation of variations) {
        const values = Object.fromEntries(
          attributes(variation).map((attribute) => [attribute.name, attribute.values[0]])
        )
        const missing = product.options.filter((option) => !values[option.title])
        if (missing.length) {
          // WooCommerce allows "any <attribute>" variations; Medusa needs one value per option.
          warnings.push(
            `"${name}": variation ${variation['ID']} has no value for ${missing.map((option) => option.title).join(', ')}, skipped`
          )
          continue
        }
        const options = Object.fromEntries(
          product.options.map((option) => [option.title, values[option.title]])
        )
        product.variants.push(variantFrom(variation, Object.values(options).join(' / '), options))
      }

      if (!product.variants.length) {
        warnings.push(`"${name}": no importable variations, skipped`)
        continue
      }
    }

    for (const variant of product.variants) {
      if (!variant.price) {
        warnings.push(`"${name}" (${variant.title}): no regular price, imported at 0`)
      }
    }

    products.push(product)
  }

  return { products, warnings }
}
