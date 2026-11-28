import { jsPDF } from 'jspdf'
import autoTable from 'jspdf-autotable'

export interface RiderSheetRow { line: string[]; address?: string | null; rider: string; contractor: string; qty: number; amount: number; product: string; fromVan: boolean; /** units of this order already on the van (partial keeps) */ vanQty?: number }

const HEADERS = ['Customer Name', 'Contact #1', 'Contact #2', 'Region', 'Qty', 'Products', 'Amt', 'Payment Method', 'SalesType', 'Notes / address', 'MEDIUM'] as const

/** The rider's stock for the day: units per product, split into kept-on-van and issued-by-store. */
function stockOf(list: RiderSheetRow[]) {
  const m = new Map<string, { units: number; van: number }>()
  for (const d of list) { const s = m.get(d.product) ?? { units: 0, van: 0 }; s.units += d.qty; s.van += Math.min(d.qty, d.vanQty ?? (d.fromVan ? d.qty : 0)); m.set(d.product, s) }
  return [...m.entries()].sort((a, b) => b[1].units - a[1].units || a[0].localeCompare(b[0])).map(([product, s]) => ({ product, units: s.units, van: s.van, store: s.units - s.van }))
}

/**
 * Riders' day sheet as a printable PDF: A4 landscape, black & white (laser), one rider per page, 40 clients a
 * page, totals row, the stock-to-load block under the list, signature line in the footer.
 */
export async function buildRiderSheetPdf({ date, day, rows }: { date: string; day: string; rows: RiderSheetRow[] }): Promise<ArrayBuffer> {
  const doc = new jsPDF({ orientation: 'landscape', unit: 'mm', format: 'a4' })
  const riders = [...new Set(rows.map((d) => d.rider))]
  const PAGE_ROW_BUDGET = 36
  doc.setFont('helvetica', 'normal'); doc.setFontSize(6.5)
  const addressLines = new Map(rows.filter((row) => row.address).map((row) => [row, doc.splitTextToSize(`Address: ${row.address}`, 67) as string[]]))
  const clip = (v: string, max: number) => (v.length > max ? `${v.slice(0, max - 1)}…` : v)
  // Black & white, laser-friendly, but legible at a glance: black title band per rider, black header row,
  // light-grey zebra, bold client name / amount, special rows (trade-in, exchange, drop-off, call-before)
  // boxed in grey with bold text, a totals row, and a footer on every page.
  const GREY: [number, number, number] = [235, 235, 235], DARK: [number, number, number] = [0, 0, 0]
  // Same client with several items = ONE delivery: the lines are shaded as a block, with a thick left bar and the
  // name in a box, so the rider reads one stop (owner, 5 Nov).
  const SAME_CLIENT = /SAME (?:CLIENT )?(\d+)\/(\d+)/
  const BLOCK: [number, number, number] = [255, 244, 204]
  const SPECIAL = /^(TRADE IN|EXCHANGE|DROP OFF|REFUND)$/
  const ATTENTION = /call before|address not confirmed|landline|deliver together|collect|trade-in|in :|same \d/i
  const footer = (rider: string, pageOfRider: string) => {
    doc.setFontSize(6.5); doc.setFont('helvetica', 'normal'); doc.setTextColor(0)
    // 12 mm above the paper edge: office printers cut the last ~8 mm of an A4 landscape page (owner, 5 Nov).
    doc.setLineWidth(0.2); doc.line(6, 194, 291, 194)
    doc.text(`${rider} · ${day}`, 6, 197.5)
    doc.text('Signature rider: ____________________     Storekeeper: ____________________', 110, 197.5)
    doc.text(pageOfRider, 291, 197.5, { align: 'right' })
  }
  const titleBand = (rider: string, subtitle: string) => {
    doc.setFillColor(...DARK); doc.rect(6, 5, 285, 9, 'F')
    doc.setTextColor(255); doc.setFontSize(13); doc.setFont('helvetica', 'bold'); doc.text(rider.toUpperCase(), 9, 11.3)
    doc.setFontSize(8); doc.setFont('helvetica', 'normal'); doc.text(subtitle, 289, 11.3, { align: 'right' })
    doc.setTextColor(0)
  }
  let first = true
  for (const rider of riders) {
    // RECTO-VERSO (owner, 6 Nov): a rider's sheet must never share a leaf with another rider. If the previous rider
    // ended on an odd page, add a blank filler so this one starts on the front of a new sheet.
    if (!first && doc.getNumberOfPages() % 2 === 1) {
      doc.addPage()
      doc.setFontSize(7); doc.setTextColor(150); doc.text('(back of previous sheet - intentionally blank)', 148.5, 105, { align: 'center' }); doc.setTextColor(0)
    }
    const list = rows.filter((d) => d.rider === rider)
    const total = list.reduce((s, d) => s + d.amount, 0)
    const units = list.reduce((s, d) => s + d.qty, 0)
    const chunks: RiderSheetRow[][] = [[]]
    let pageRows = 0
    for (const row of list) {
      const rowCost = 1 + (addressLines.get(row)?.length ?? 0)
      if (pageRows + rowCost > PAGE_ROW_BUDGET) { chunks.push([]); pageRows = 0 }
      chunks[chunks.length - 1].push(row)
      pageRows += rowCost
    }
    const pages = chunks.length
    let printedRows = 0
    for (const [p, chunk] of chunks.entries()) {
      if (!first) doc.addPage()
      first = false
      titleBand(rider, `${day}   ·   ${list[0]?.contractor ?? ''}   ·   ${list.length} orders   ·   ${units} units   ·   Rs ${total.toLocaleString('en-US')}`)
      const body = chunk.map((d, n) => {
        const line = d.line.slice(0, 11)
        line[0] = clip(line[0], 26); line[3] = clip(line[3], 20); line[5] = clip(line[5], 38); line[9] = clip(line[9], 70)
        return [String(printedRows + n + 1), ...line]
      })
      printedRows += chunk.length
      const isLast = p === pages - 1
      if (isLast) body.push(['', 'TOTAL', '', '', '', String(units), `${list.length} orders`, total.toLocaleString('en-US'), '', '', '', ''])
      autoTable(doc, {
        startY: 17,
        margin: { left: 6, right: 6, top: 6, bottom: 18 },
        head: [['#', ...HEADERS.slice(0, 11)]],
        body,
        styles: { font: 'helvetica', fontSize: 6.5, cellPadding: { top: 0.9, bottom: 0.9, left: 1, right: 1 }, overflow: 'ellipsize', valign: 'middle', minCellHeight: 4.4, textColor: 0, lineWidth: 0.1, lineColor: 120 },
        headStyles: { fillColor: DARK, textColor: 255, fontSize: 6.5, fontStyle: 'bold', lineColor: 0 },
        alternateRowStyles: { fillColor: [247, 247, 247] },
        theme: 'grid',
        // 'auto', never 'avoid': 'avoid' pushed a table that was a few mm too tall onto a fresh page and left the
        // title band alone on a blank page (Jeffrey, 6 Nov). PER_PAGE keeps each chunk comfortably on one page.
        pageBreak: 'auto',
        columnStyles: {
          0: { cellWidth: 6, halign: 'center' }, 1: { cellWidth: 36, fontStyle: 'bold' }, 2: { cellWidth: 16 }, 3: { cellWidth: 16 }, 4: { cellWidth: 26 }, 5: { cellWidth: 7, halign: 'center', fontStyle: 'bold' },
          6: { cellWidth: 52 }, 7: { cellWidth: 13, halign: 'right', fontStyle: 'bold' }, 8: { cellWidth: 16 }, 9: { cellWidth: 15 }, 10: { cellWidth: 70 }, 11: { cellWidth: 12, halign: 'center' },
        },
        didParseCell: (data) => {
          if (data.section !== 'body') return
          const row = data.row.raw as string[]
          const special = SPECIAL.test(row[9] ?? ''), attention = ATTENTION.test(row[10] ?? '')
          if (isLast && data.row.index === body.length - 1) { data.cell.styles.fillColor = GREY; data.cell.styles.fontStyle = 'bold'; data.cell.styles.lineWidth = 0.3; data.cell.styles.lineColor = 0; return }
          if (data.column.index === 10) {
            const lines = addressLines.get(chunk[data.row.index])
            if (lines) data.cell.text = [...(row[10] ? [clip(row[10], 55)] : []), ...lines]
          }
          if (special) { data.cell.styles.fillColor = GREY; if (data.column.index === 9 || data.column.index === 10) data.cell.styles.fontStyle = 'bold' }
          if (attention && data.column.index === 10) data.cell.styles.fontStyle = 'bold'
          const sc = SAME_CLIENT.exec(row[10] ?? '')
          if (sc) {
            data.cell.styles.fillColor = BLOCK
            if (data.column.index === 1) { data.cell.styles.fontStyle = 'bold'; data.cell.text = [`${row[1]}  ${sc[1]}/${sc[2]}`] }
            if (data.column.index === 10) data.cell.styles.textColor = [160, 90, 0]
          }
        },
        didDrawCell: (data) => {
          if (data.section !== 'body' || data.column.index !== 0) return
          const row = data.row.raw as string[]
          const sc = SAME_CLIENT.exec(row[10] ?? '')
          if (!sc) return
          // Thick bar down the left edge of the block; the first line gets a top cap, the last a bottom cap.
          doc.setDrawColor(200, 120, 0); doc.setLineWidth(1.2)
          doc.line(data.cell.x + 0.6, data.cell.y, data.cell.x + 0.6, data.cell.y + data.cell.height)
          doc.setLineWidth(0.1)
        },
      })
      footer(rider, pages > 1 ? `page ${p + 1} / ${pages}` : '')
      // After the last client page: the rider's stock for the day (what the storekeeper counts out with him).
      if (isLast) {
        const stock = stockOf(list)
        const half = Math.ceil(stock.length / 2)
        const cols = [stock.slice(0, half), stock.slice(half)]
        const lastY = (doc as unknown as { lastAutoTable?: { finalY?: number } }).lastAutoTable?.finalY ?? 20
        let y = lastY + 6
        if (y + (half + 3) * 4.4 > 190) { doc.addPage(); titleBand(rider, `${day}   ·   stock`); footer(rider, 'stock'); y = 19 }
        doc.setFillColor(...GREY); doc.rect(6, y - 3.5, 285, 5.5, 'F')
        doc.setFontSize(8.5); doc.setFont('helvetica', 'bold'); doc.setTextColor(0); doc.text(`STOCK TO LOAD  ·  ${units} units  ·  ${stock.length} products`, 8, y)
        doc.setFont('helvetica', 'normal')
        const anyVan = stock.some((s) => s.van > 0)
        const head = anyVan ? ['Product', 'Units', 'On van', 'Store'] : ['Product', 'Units']
        const rowsOf = (part: typeof stock) => part.map((s) => (anyVan ? [s.product, String(s.units), s.van ? String(s.van) : '', s.store ? String(s.store) : ''] : [s.product, String(s.units)]))
        cols.forEach((part, i) => {
          if (!part.length) return
          autoTable(doc, {
            startY: y + 3,
            margin: { left: i === 0 ? 6 : 150, right: i === 0 ? 150 : 6, top: 6, bottom: 10 },
            tableWidth: 138,
            head: [head],
            body: rowsOf(part),
            styles: { font: 'helvetica', fontSize: 6.5, cellPadding: { top: 0.8, bottom: 0.8, left: 1, right: 1 }, overflow: 'ellipsize', minCellHeight: 4.2, textColor: 0, lineWidth: 0.1, lineColor: 120 },
            headStyles: { fillColor: DARK, textColor: 255, fontSize: 6.5, fontStyle: 'bold' },
            alternateRowStyles: { fillColor: [247, 247, 247] },
            theme: 'grid',
            columnStyles: anyVan ? { 0: { cellWidth: 90, fontStyle: 'bold' }, 1: { cellWidth: 16, halign: 'right', fontStyle: 'bold' }, 2: { cellWidth: 16, halign: 'right' }, 3: { cellWidth: 16, halign: 'right' } } : { 0: { cellWidth: 118, fontStyle: 'bold' }, 1: { cellWidth: 20, halign: 'right', fontStyle: 'bold' } },
            pageBreak: 'auto',
          })
        })
      }
    }
  }
  if (riders.length === 0) { doc.setFontSize(12); doc.text(`No assigned orders on ${day}.`, 10, 15) }
  return doc.output('arraybuffer')
}
