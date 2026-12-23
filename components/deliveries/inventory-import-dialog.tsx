'use client'

import React from "react"
import { useState, useCallback } from 'react'
import { Button } from '@/components/ui/button'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
} from '@/components/ui/dialog'
import { Upload, FileSpreadsheet, AlertCircle, CheckCircle2, Package } from 'lucide-react'
import { createClient } from '@/lib/supabase/client'
import * as XLSX from 'xlsx'
import { importProductFields, importQuantity, parseVariantLabel, protectQuantity, quantityPatch, stockConflict, variantKey, type InventoryStock } from '@/lib/inventory/edit-quantity'

type ImportProduct = InventoryStock & { id: string; name: string; has_variants?: boolean | null }
type ImportVariant = { id: string; attribute_name: string; attribute_value: string; quantity: number | null }

interface InventoryImportDialogProps {
  products?: ImportProduct[]
  onSuccess: () => void
}

// Column mapping for your Excel format - maps to product fields
const COLUMN_MAPPING: Record<string, string> = {
  'Category': 'category',
  'category': 'category',
  'Item': 'name',
  'item': 'name',
  'Product': 'name',
  'product': 'name',
  'Name': 'name',
  'name': 'name',
  'Quantity': 'quantity',
  'quantity': 'quantity',
  'Qty': 'quantity',
  'qty': 'quantity',
  // The Excel export now labels on-hand stock "In Store" to distinguish it from
  // in-China and undelivered stock. Accept it so an exported file still
  // re-imports. Initial/In China/Undelivered/Actual are intentionally NOT
  // mapped: they are derived from purchase_orders and deliveries, so importing
  // them would overwrite computed values with a stale snapshot.
  'In Store': 'quantity',
  'in store': 'quantity',
  'PRICE UNIT': 'price',
  'Price Unit': 'price',
  'price_unit': 'price',
  'Price': 'price',
  'price': 'price',
  'Unit Price': 'price',
  'SPX2': 'bundle_2',
  'spx2': 'bundle_2',
  '2-Pack': 'bundle_2',
  '2-pack': 'bundle_2',
  'SPX3': 'bundle_3',
  'spx3': 'bundle_3',
  '3-Pack': 'bundle_3',
  '3-pack': 'bundle_3',
  '4-Pack': 'bundle_4',
  '4-pack': 'bundle_4',
  '6-Pack': 'bundle_6',
  '6-pack': 'bundle_6',
  'B1G1': 'is_b1g1',
  'b1g1': 'is_b1g1',
  'Image': 'image_url',
  'image': 'image_url',
  'image_url': 'image_url',
  'Remarks': 'remarks',
  'remarks': 'remarks',
  'Notes': 'remarks',
  'notes': 'remarks',
  'Variant': 'variant',
  'variant': 'variant',
}

interface ParsedProduct {
  name: string
  category?: string
  quantity?: number
  price?: number
  // Any pack size, as `bundle_5`, `bundle_10`, ... Previously only 2/3/4/6 were
  // declared and mapped, so a "5-Pack" column in the sheet was silently
  // ignored - including one produced by our own export.
  [bundleField: `bundle_${number}`]: number | undefined
  is_b1g1?: boolean | string
  image_url?: string
  remarks?: string
  variant?: string  // Format: "AttributeName: AttributeValue" e.g., "Size: Large"
}

/**
 * The `bundle_N` field for a bundle column header, or null when it is not one.
 *
 * Accepts the forms that appear in real sheets and in our own export:
 * "5-Pack", "5 pack", "5pk", "5", "SPX5", "spx5".
 */
function bundleFieldFor(header: string): `bundle_${number}` | null {
  const h = header.toLowerCase().trim()
  const m = /^(?:spx\s*(\d+)|(\d+)\s*(?:-|\s)?\s*(?:pack|pk|pcs?)?)$/.exec(h)
  const n = Number.parseInt(m?.[1] || m?.[2] || '', 10)
  // 1 is the unit price, not a bundle, and would create a nonsense "1-pack".
  return Number.isFinite(n) && n >= 2 ? (`bundle_${n}` as const) : null
}

export function InventoryImportDialog({ onSuccess, products = [] }: InventoryImportDialogProps) {
  const [allowExisting, setAllowExisting] = useState(false)
  const [beforeImport, setBeforeImport] = useState<ImportProduct[]>([])
  const [open, setOpen] = useState(false)
  const [file, setFile] = useState<File | null>(null)
  const [isLoading, setIsLoading] = useState(false)
  const [previewData, setPreviewData] = useState<ParsedProduct[]>([])
  const [totalCount, setTotalCount] = useState(0)
  const [result, setResult] = useState<{
    success: boolean
    totalRows?: number
    insertedRows?: number
    updatedRows?: number
    protectedStock?: string[]
    skippedProducts?: string[]
    error?: string
  } | null>(null)
  const [isDragging, setIsDragging] = useState(false)

  const handleDragOver = useCallback((e: React.DragEvent) => {
    e.preventDefault()
    setIsDragging(true)
  }, [])

  const handleDragLeave = useCallback((e: React.DragEvent) => {
    e.preventDefault()
    setIsDragging(false)
  }, [])

  const parseExcelFile = async (file: File): Promise<ParsedProduct[]> => {
    return new Promise((resolve, reject) => {
      const reader = new FileReader()
      
      reader.onload = (e) => {
        try {
          const data = e.target?.result
          const workbook = XLSX.read(data, { type: 'binary' })
          const sheetName = workbook.SheetNames[0]
          const worksheet = workbook.Sheets[sheetName]
          const jsonData = XLSX.utils.sheet_to_json(worksheet, { defval: '' })
          
          // Parse and map the data
          const products: ParsedProduct[] = []
          
          for (const row of jsonData as Record<string, unknown>[]) {
            const product: ParsedProduct = { name: '' }
            
            // Map columns from your Excel format
            for (const [excelCol, value] of Object.entries(row)) {
              // Falls back to a pattern match so ANY pack size works, not just
              // the handful spelled out in COLUMN_MAPPING.
              const mappedField = COLUMN_MAPPING[excelCol]
                || COLUMN_MAPPING[excelCol.toLowerCase().trim()]
                || bundleFieldFor(excelCol)
              if (mappedField && value !== '' && value !== null && value !== undefined) {
                const strValue = String(value).trim()
                if (strValue) {
                  if (['quantity'].includes(mappedField)) {
                    try {
                      product.quantity = quantityPatch(null, strValue).quantity
                    } catch {
                      const rowNumber = typeof row.__rowNum__ === 'number' ? row.__rowNum__ + 1 : products.length + 2
                      throw new Error('Invalid stock quantity “' + strValue + '” on spreadsheet row ' + rowNumber + '. Use a whole number of zero or more.')
                    }
                    // Bundle prices are money and MUST be parsed as numbers.
                    // They previously fell through to the string branch below,
                    // so an imported tier landed in JSONB as "375" rather than
                    // 375, leaving arithmetic to string coercion.
                  } else if (mappedField.startsWith('bundle_') || ['price', 'price_spx2', 'price_spx3', 'price_b1g1'].includes(mappedField)) {
                    // Remove currency symbols and parse
                    const numVal = parseFloat(strValue.replace(/[^0-9.-]/g, ''))
                    if (!isNaN(numVal)) {
                      (product as unknown as Record<string, number>)[mappedField] = numVal
                    }
                  } else {
                    (product as unknown as Record<string, string>)[mappedField] = strValue
                  }
                }
              }
            }
            
            // Only add if we have a name
            if (product.name) {
              products.push(product)
            }
          }
          
          resolve(products)
        } catch (error) {
          reject(error)
        }
      }
      
      reader.onerror = () => reject(new Error('Failed to read file'))
      reader.readAsBinaryString(file)
    })
  }

  const handleDrop = useCallback(async (e: React.DragEvent) => {
    e.preventDefault()
    setIsDragging(false)
    if (isLoading) return
    const droppedFile = e.dataTransfer.files[0]
    if (droppedFile && (droppedFile.name.endsWith('.csv') || droppedFile.name.endsWith('.xlsx') || droppedFile.name.endsWith('.xls'))) {
      setBeforeImport(products)
      setAllowExisting(false)
      setTotalCount(0)
      setPreviewData([])
      setFile(droppedFile)
      setResult(null)
      
      // Parse and preview
      try {
        const products = await parseExcelFile(droppedFile)
        if (!products.length) throw new Error('No products found. Check the Item or Product column.')
        setTotalCount(products.length)
        setPreviewData(products.slice(0, 5))
      } catch (error) {
        setPreviewData([])
        setTotalCount(0)
        setResult({ success: false, error: (error as Error).message })
      }
    }
  }, [products, isLoading])

  const handleFileChange = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const selectedFile = e.target.files?.[0]
    if (selectedFile) {
      setBeforeImport(products)
      setAllowExisting(false)
      setTotalCount(0)
      setPreviewData([])
      setFile(selectedFile)
      setResult(null)
      
      // Parse and preview
      try {
        const products = await parseExcelFile(selectedFile)
        if (!products.length) throw new Error('No products found. Check the Item or Product column.')
        setTotalCount(products.length)
        setPreviewData(products.slice(0, 5))
      } catch (error) {
        setPreviewData([])
        setTotalCount(0)
        setResult({ success: false, error: (error as Error).message })
      }
    }
  }

  const handleImport = async () => {
    if (!file) return

    setIsLoading(true)
    setResult(null)

    try {
      const products = await parseExcelFile(file)
      
      if (products.length === 0) {
        setResult({
          success: false,
          error: 'No valid product data found. Make sure your file has an "Item" or "Product" column.'
        })
        setIsLoading(false)
        return
      }

      const supabase = createClient()
      let insertedCount = 0
      let updatedCount = 0
      const protectedStock: string[] = []
      const skippedProducts: string[] = []

      // Group products by name to handle variants
      const productGroups: Record<string, ParsedProduct[]> = Object.create(null)
      for (const product of products) {
        const key = product.name.trim().toLowerCase()
        if (!productGroups[key]) productGroups[key] = []
        productGroups[key].push(product)
      }

      // Process each product group
      for (const [key, group] of Object.entries(productGroups)) {
        const firstProduct = group[0]
        const hasVariants = group.some(p => p.variant && p.variant.trim())
        const matches = beforeImport.filter(p => p.name.trim().toLowerCase() === key)
        const original = matches[0]
        const { data: existingProducts, error: lookupError } = await supabase
          .from('products')
          .select('id, name, has_variants, quantity, last_counted_at')
          .eq('name', original?.name ?? firstProduct.name.trim())
        if (lookupError) throw lookupError
        const existing: ImportProduct | undefined = existingProducts?.[0]
        if (matches.length > 1 || (existingProducts?.length ?? 0) > 1 || (original && existing?.id !== original.id)) {
          skippedProducts.push(firstProduct.name + ' (name or product ID needs review)')
          continue
        }

        if (!hasVariants && new Set(group.map(row => row.quantity)).size > 1) {
          skippedProducts.push(firstProduct.name + ' (conflicting quantities)')
          continue
        }
        const incoming: (ReturnType<typeof parseVariantLabel> & { row: ParsedProduct })[] = []
        if (hasVariants) {
          try {
            for (const row of group) incoming.push({ row, ...parseVariantLabel(row.variant ?? '') })
          } catch {
            skippedProducts.push(firstProduct.name + ' (check the variant type and value on every row)')
            continue
          }
        }
        const savedVariants: ImportVariant[] = []
        if (existing && hasVariants) {
          const { data, error } = await supabase.from('product_variants')
            .select('id,attribute_name,attribute_value,quantity').eq('product_id', existing.id)
          if (error) throw error
          savedVariants.push(...(data ?? []))
        }
        const byKey = new Map(savedVariants.map(v => [variantKey(v.attribute_name, v.attribute_value), v]))
        if (byKey.size !== savedVariants.length || new Set(incoming.map(v => v.key)).size !== incoming.length) {
          skippedProducts.push(firstProduct.name + ' (duplicate variant)')
          continue
        }

        // Build bundle prices object from EVERY bundle_N the sheet supplied,
        // so a 5-Pack or 10-Pack column survives the import.
        const bundlePrices: Record<string, number> = {}
        for (const [field, val] of Object.entries(firstProduct)) {
          if (!field.startsWith('bundle_')) continue
          const n = Number.parseInt(field.slice('bundle_'.length), 10)
          const amount = Number(val)
          if (n >= 2 && Number.isFinite(amount) && amount > 0) bundlePrices[String(n)] = amount
        }
        
        // Check if B1G1 - can be boolean, "Yes", or truthy value
        const isB1g1 = firstProduct.is_b1g1 === true || 
                       firstProduct.is_b1g1 === 'Yes' || 
                       firstProduct.is_b1g1 === 'yes' ||
                       firstProduct.is_b1g1 === 'YES' ||
                       firstProduct.is_b1g1 === '1'

        let productId: string
        let changed = false
        if (existing) {
          productId = existing.id
          const fields = importProductFields(firstProduct, bundlePrices, isB1g1, hasVariants && !existing.has_variants)
          const writable = allowExisting && !!original && !existing.last_counted_at
          const requested = hasVariants ? undefined : firstProduct.quantity
          const stock = importQuantity(original ?? existing, requested,
            writable && !existing.has_variants && !original?.has_variants)
          if (stock.patch.quantity === undefined && requested != null && requested !== existing.quantity) {
            protectedStock.push(firstProduct.name)
          }
          if (Object.keys(fields).length || stock.patch.quantity !== undefined) {
            const update = supabase.from('products')
              .update({ ...fields, ...stock.patch, updated_at: new Date().toISOString() })
              .eq('id', existing.id)
            const { data, error } = await protectQuantity(update, original ?? existing, stock.patch).select('id')
            if (error) throw error
            if (data?.length !== 1) {
              skippedProducts.push(firstProduct.name + ' (stock changed, refresh Inventory)')
              continue
            }
            changed = true
          }
        } else {
          const { data: newProduct, error } = await supabase.from('products').insert({
            name: firstProduct.name, category: firstProduct.category ?? null,
            quantity: hasVariants ? 0 : (firstProduct.quantity ?? 0),
            price: firstProduct.price ?? 0, bundle_prices: bundlePrices, is_b1g1: isB1g1,
            image_url: firstProduct.image_url ?? null, remarks: firstProduct.remarks ?? null,
            has_variants: hasVariants, is_active: true, updated_at: new Date().toISOString(),
          }).select('id').single()
          if (error) throw error
          if (!newProduct) throw new Error('Could not add ' + firstProduct.name)
          insertedCount++
          productId = newProduct.id
        }

        // Merge in place. Deleting and recreating all rows would drop saved
        // counts, identities, photos and supplier links missing from the file.
        for (const { row, attribute_name, attribute_value, key: variantId } of incoming) {
          const prior = byKey.get(variantId)
          const price = row.price !== firstProduct.price ? row.price : null
          if (prior) {
            const stock = importQuantity(prior, row.quantity,
              allowExisting && !!original && !existing?.last_counted_at && !original.last_counted_at)
            if (stock.skipped) protectedStock.push(firstProduct.name + ' (' + row.variant + ')')
            if (row.price == null && stock.patch.quantity === undefined) continue
            const update = supabase.from('product_variants').update({
              ...stock.patch,
              ...(row.price != null ? { price_override: price } : {}),
              updated_at: new Date().toISOString(),
            }).eq('product_id', productId).eq('id', prior.id)
            const { data, error } = await protectQuantity(update, prior, stock.patch, 'variant').select('id')
            if (error) throw error
            if (data?.length !== 1) throw new Error(firstProduct.name + ' (' + row.variant + '). ' + stockConflict)
          } else {
            const { error } = await supabase.from('product_variants').insert({
              product_id: productId, attribute_name, attribute_value,
              quantity: row.quantity ?? 0, price_override: price ?? null, updated_at: new Date().toISOString(),
            })
            if (error) throw error
          }
          changed = true
        }
        if (existing && changed) updatedCount++
      }

      setResult({
        success: true,
        totalRows: products.length,
        insertedRows: insertedCount,
        updatedRows: updatedCount,
        protectedStock, skippedProducts,
      })
      onSuccess()
    } catch (error) {
      setResult({
        success: false,
        error: (error as Error).message + ' Earlier rows may already be saved. Refresh Inventory before retrying.'
      })
    } finally {
      setIsLoading(false)
    }
  }

  const handleClose = () => {
    setOpen(false)
    setFile(null)
    setAllowExisting(false)
    setBeforeImport([])
    setResult(null)
    setPreviewData([])
    setTotalCount(0)
  }

  return (
    <Dialog open={open} onOpenChange={next => next ? setOpen(true) : !isLoading && handleClose()}>
      <DialogTrigger asChild>
        <Button variant="outline">
          <Upload className="mr-2 h-4 w-4" />
          Import Excel
        </Button>
      </DialogTrigger>
      <DialogContent className="sm:max-w-[700px] max-h-[90vh] overflow-y-auto">
        <DialogHeader>
          <DialogTitle>Import Inventory from Excel</DialogTitle>
          <DialogDescription>
            Upload your inventory Excel file. Products will be matched by name - existing products will be updated, new products will be added.
          </DialogDescription>
        </DialogHeader>

        <div className="py-4">
          {/* Drop Zone */}
          <div
            className={`border-2 border-dashed rounded-lg p-8 text-center transition-colors ${
              isDragging
                ? 'border-primary bg-primary/5'
                : 'border-muted-foreground/25 hover:border-muted-foreground/50'
            }`}
            onDragOver={handleDragOver}
            onDragLeave={handleDragLeave}
            onDrop={handleDrop}
          >
            {file ? (
              <div className="flex items-center justify-center gap-2">
                <FileSpreadsheet className="h-8 w-8 text-primary" />
                <div className="text-left">
                  <p className="font-medium">{file.name}</p>
                  <p className="text-sm text-muted-foreground">
                    {(file.size / 1024).toFixed(1)} KB - {totalCount} products found
                  </p>
                </div>
              </div>
            ) : (
              <>
                <Upload className="mx-auto h-10 w-10 text-muted-foreground mb-2" />
                <p className="text-sm text-muted-foreground mb-2">
                  Drag and drop your inventory Excel file here
                </p>
                <input
                  type="file"
                  accept=".csv,.xlsx,.xls"
                  onChange={handleFileChange}
                  className="hidden"
                  id="inventory-file-upload"
                />
                <Button
                  variant="outline"
                  size="sm"
                  onClick={() => document.getElementById('inventory-file-upload')?.click()}
                >
                  Browse Files
                </Button>
              </>
            )}
          </div>

          {file && !result?.success && (
            <div className="mt-4 space-y-2 text-sm">
              <label className="flex items-start gap-2">
                <input type="checkbox" className="mt-1" checked={allowExisting} disabled={isLoading}
                  onChange={e => setAllowExisting(e.target.checked)} />
                Replace existing quantities from this file for products without an approved count.
              </label>
              <p className="text-xs text-muted-foreground">
                Blank cells keep current stock. A typed 0 clears stock when replacement is enabled.
                Use Edit Product or a new count for approved products. New products and variants use the quantities supplied.
              </p>
            </div>
          )}

          {/* Preview */}
          {previewData.length > 0 && !result && (
            <div className="mt-4 border rounded-lg overflow-hidden">
              <div className="bg-muted px-4 py-2 flex items-center gap-2">
                <Package className="h-4 w-4" />
                <span className="text-sm font-medium">Preview (first 5 of {totalCount} products)</span>
              </div>
              <div className="max-h-48 overflow-y-auto">
                <table className="w-full text-sm">
                  <thead className="bg-muted/50 sticky top-0">
                    <tr>
                      <th className="text-left px-3 py-2">Category</th>
                      <th className="text-left px-3 py-2">Item</th>
                      <th className="text-left px-3 py-2">Variant</th>
                      <th className="text-right px-3 py-2">Qty</th>
                      <th className="text-right px-3 py-2">Price</th>
                      <th className="text-right px-3 py-2">Bundles</th>
                      <th className="text-center px-3 py-2">B1G1</th>
                    </tr>
                  </thead>
                  <tbody>
                    {previewData.map((product, idx) => (
                      <tr key={idx} className="border-t">
                        <td className="px-3 py-2 text-muted-foreground">{product.category || '-'}</td>
                        <td className="px-3 py-2 font-medium">{product.name}</td>
                        <td className="px-3 py-2 text-violet-600">{product.variant || '-'}</td>
                        <td className="px-3 py-2 text-right">{product.quantity ?? '-'}</td>
                        <td className="px-3 py-2 text-right">{product.price ? `Rs ${product.price}` : '-'}</td>
                        <td className="px-3 py-2 text-right text-xs">
                          {/* Every pack size found, smallest first - the preview
                              must show what will actually be imported. */}
                          {Object.entries(product)
                            .filter(([f, v]) => f.startsWith('bundle_') && Number(v) > 0)
                            .map(([f, v]) => [Number.parseInt(f.slice(7), 10), Number(v)] as const)
                            .sort((a, b) => a[0] - b[0])
                            .map(([n, v]) => `${n}pk: Rs${v}`)
                            .join(', ') || '-'}
                        </td>
                        <td className="px-3 py-2 text-center">{product.is_b1g1 ? 'Yes' : '-'}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </div>
          )}

          {/* Result Display */}
          {result && (
            <div className={`mt-4 p-4 rounded-lg ${
              result.success ? 'bg-green-50 dark:bg-green-950' : 'bg-red-50 dark:bg-red-950'
            }`}>
              <div className="flex items-start gap-2">
                {result.success ? (
                  <CheckCircle2 className="h-5 w-5 text-green-600 dark:text-green-400 mt-0.5" />
                ) : (
                  <AlertCircle className="h-5 w-5 text-red-600 dark:text-red-400 mt-0.5" />
                )}
                <div>
                  {result.success ? (
                    <>
                      <p className="font-medium text-green-800 dark:text-green-200">
                        {result.skippedProducts?.length || result.protectedStock?.length ? 'Import finished with exceptions' : 'Import Successful'}
                      </p>
                      <p className="text-sm text-green-700 dark:text-green-300">
                        {result.insertedRows} new products added, {result.updatedRows} existing products updated
                      </p>
                      {!!result.protectedStock?.length && (
                        <details className="mt-2 text-sm">
                          <summary>Kept {result.protectedStock.length} existing quantities. Review these in Edit Product.</summary>
                          <p>{result.protectedStock.join(', ')}</p>
                        </details>
                      )}
                      {!!result.skippedProducts?.length && (
                        <details open className="mt-2 text-sm">
                          <summary>Skipped {result.skippedProducts.length} products</summary>
                          <p>{result.skippedProducts.join(', ')}</p>
                        </details>
                      )}
                    </>
                  ) : (
                    <>
                      <p className="font-medium text-red-800 dark:text-red-200">
                        Import Failed
                      </p>
                      <p className="text-sm text-red-700 dark:text-red-300">
                        {result.error}
                      </p>
                    </>
                  )}
                </div>
              </div>
            </div>
          )}

          {/* Expected Format */}
          <div className="mt-4 p-3 bg-muted rounded-lg">
            <p className="text-sm font-medium mb-2">Expected Excel columns:</p>
            <div className="grid grid-cols-3 gap-2 text-xs">
              <div><span className="text-muted-foreground">Category</span> → Category</div>
              <div><span className="text-muted-foreground">Item</span> → Product Name</div>
              <div><span className="text-muted-foreground">Variant</span> → Size: Large</div>
              <div><span className="text-muted-foreground">Quantity</span> → Stock Qty</div>
              <div><span className="text-muted-foreground">PRICE UNIT</span> → Unit Price</div>
              <div><span className="text-muted-foreground">2-Pack</span> → Bundle price for 2</div>
              <div><span className="text-muted-foreground">3-Pack</span> → Bundle price for 3</div>
              <div><span className="text-muted-foreground">4-Pack / 6-Pack</span> → etc.</div>
              <div><span className="text-muted-foreground">B1G1</span> → &quot;Yes&quot; if offer</div>
              <div><span className="text-muted-foreground">Image</span> → Image URL</div>
              <div><span className="text-muted-foreground">Remarks</span> → Notes</div>
            </div>
            <p className="text-xs text-muted-foreground mt-2">
              For products with variants, add multiple rows with same Item name but different Variant values (e.g., &quot;Size: Medium&quot;, &quot;Size: Large&quot;).
            </p>
          </div>
        </div>

        <DialogFooter>
          <Button variant="outline" disabled={isLoading} onClick={handleClose}>
            {result?.success ? 'Close' : 'Cancel'}
          </Button>
          {!result?.success && (
            <Button onClick={handleImport} disabled={!file || isLoading || !totalCount}>
              {isLoading ? 'Importing...' : `Import ${totalCount > 0 ? `${totalCount} Products` : ''}`}
            </Button>
          )}
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}
