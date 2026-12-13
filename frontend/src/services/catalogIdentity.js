const fail = () => { throw Object.assign(new Error('A unique store product and selling unit are required.'), { code: 'UNMAPPED_PRODUCT_UNIT' }) }

export function defaultSellingUnit(product) {
  const candidates = (product?.units || []).filter(unit => product.defaultUnitId ? unit.id === product.defaultUnitId : unit.factor === 1)
  return candidates.length === 1 ? candidates[0] : undefined
}

export function lookupSellingUnit(products, storeId, code) {
  if (!storeId || typeof code !== 'string' || !code.trim()) fail()
  const found = []
  for (const product of products.filter(item => item.storeId === storeId && !item.archivedAt && !item.deleted)) {
    const bindings = product.barcodes || []
    const aliases = bindings.filter(binding => binding.barcode === code)
    for (const alias of aliases) {
      const units = product.units.filter(unit => unit.id === alias.unitId)
      if (units.length !== 1) fail()
      found.push({ product, unit: units[0] })
    }
    // Legacy single barcodes are supported only for an unambiguous base unit.
    if (!aliases.length && !bindings.length && product.barcode === code) {
      const unit = defaultSellingUnit(product)
      if (!unit) fail()
      found.push({ product, unit })
    }
    if (product.sku?.toLowerCase() === code.toLowerCase() && !aliases.length && product.barcode !== code) {
      const unit = defaultSellingUnit(product)
      if (!unit) fail()
      found.push({ product, unit })
    }
  }
  if (found.length !== 1) fail()
  return found[0]
}
