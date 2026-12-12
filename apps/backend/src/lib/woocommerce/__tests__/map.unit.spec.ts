import { readFileSync } from 'fs'
import path from 'path'
import { parseCsv } from '../csv'
import { DEFAULT_OPTION, planImport, slugify, stripHtml } from '../map'

const sample = readFileSync(
  path.join(__dirname, '../../../../data/woocommerce-sample.csv'),
  'utf8'
)

describe('parseCsv', () => {
  it('handles quotes, escaped quotes, commas and line breaks inside fields', () => {
    const rows = parseCsv('﻿Name,Description\r\n"A, B","Say ""hi""\nthere"\r\n')
    expect(rows).toEqual([{ Name: 'A, B', Description: 'Say "hi"\nthere' }])
  })
})

describe('planImport', () => {
  const { products, warnings } = planImport(parseCsv(sample))
  const byTitle = (title: string) => products.find((product) => product.title === title)!

  it('imports simple and variable products and skips unsupported types', () => {
    expect(products.map((product) => product.title)).toEqual([
      'Sparkling Lemonade',
      'Peach Iced Tea',
      'Yerba Mate Cola',
      'Tasting Box (6 bottles)',
      'Logo Glass',
    ])
    expect(warnings).toContain(
      '"Our Drinks at Your Supermarket": type "external" isn\'t supported, skipped'
    )
  })

  it('turns attributes into options and variations into variants', () => {
    const lemonade = byTitle('Sparkling Lemonade')
    expect(lemonade.options).toEqual([
      { title: 'Size', values: ['330 ml', '1 L'] },
      { title: 'Flavour', values: ['Classic', 'Raspberry'] },
    ])
    expect(lemonade.variants).toHaveLength(4)
    expect(lemonade.variants[1]).toMatchObject({
      title: '330 ml / Raspberry',
      sku: 'LEMON-330-RASP',
      options: { Size: '330 ml', Flavour: 'Raspberry' },
      price: 2.9,
      salePrice: 2.5,
      stock: 120,
      weight: 360,
    })
    expect(lemonade.variants[3].inStock).toBe(false)
  })

  it('links variations by parent SKU as well as by id', () => {
    expect(byTitle('Peach Iced Tea').variants.map((variant) => variant.sku)).toEqual([
      'ICETEA-330',
      'ICETEA-1L',
    ])
  })

  it('gives simple products the default option Medusa requires', () => {
    const cola = byTitle('Yerba Mate Cola')
    expect(cola.options).toEqual([{ title: DEFAULT_OPTION.title, values: [DEFAULT_OPTION.value] }])
    expect(cola.variants[0]).toMatchObject({ sku: 'MATE-500', price: 3.5, stock: 150 })
    expect(cola.tags).toEqual(['new-arrival', 'vegan'])
  })

  it('maps categories, publish state and descriptions', () => {
    expect(byTitle('Sparkling Lemonade').categories).toEqual([['Drinks', 'Lemonade']])
    expect(byTitle('Tasting Box (6 bottles)').categories).toEqual([['Gifts'], ['Drinks']])
    expect(byTitle('Logo Glass').published).toBe(false)
    expect(byTitle('Sparkling Lemonade').images).toHaveLength(1)
    expect(byTitle('Sparkling Lemonade').images[0]).toMatch(/^https:\/\/images\.unsplash\.com\//)
    expect(byTitle('Sparkling Lemonade').description).toBe(
      'Our sparkling lemonade is made with real lemon juice, cane sugar and nothing else.\nBest served "ice cold", obviously.'
    )
  })
})

describe('helpers', () => {
  it('slugifies names into handles', () => {
    expect(slugify('Tasting Box (6 bottles)')).toBe('tasting-box-6-bottles')
    expect(slugify('Café Crème')).toBe('cafe-creme')
  })

  it('strips HTML lists into lines', () => {
    expect(stripHtml('<ul><li>One</li><li>Two</li></ul>')).toBe('One\nTwo')
  })
})
