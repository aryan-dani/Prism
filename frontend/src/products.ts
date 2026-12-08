export type PrismProduct = 'mayhem' | 'expo'

export const PRODUCTS: Array<{
  id: PrismProduct
  name: string
  line: string
  detail: string
}> = [
  {
    id: 'mayhem',
    name: 'Mayhem',
    line: 'Universal agent',
    detail: 'One question across HR, Finance, Support, Privacy, and Legal, or a file in this chat.',
  },
  {
    id: 'expo',
    name: 'Expo',
    line: 'Customer support',
    detail: 'A support desk for repairs, parts, and warranty. No sign-in.',
  },
]

const STORAGE_KEY = 'prism_product'

export function readProduct(): PrismProduct | null {
  const raw = sessionStorage.getItem(STORAGE_KEY)
  return raw === 'mayhem' || raw === 'expo' ? raw : null
}

export function writeProduct(product: PrismProduct) {
  sessionStorage.setItem(STORAGE_KEY, product)
}

export function clearProduct() {
  sessionStorage.removeItem(STORAGE_KEY)
}

export function productLine(product: PrismProduct): string {
  return product === 'expo' ? 'Expo · customer support' : 'Mayhem · universal agent'
}
