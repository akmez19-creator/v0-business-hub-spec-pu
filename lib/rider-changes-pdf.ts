import { jsPDF } from 'jspdf'
import autoTable from 'jspdf-autotable'
import type { RiderChanges } from '@/lib/rider-sheet-changes'

const DARK: [number, number, number] = [0, 0, 0]
const GREY: [number, number, number] = [235, 235, 235]
const fmtRs = (n: number) => `Rs ${Math.round(n).toLocaleString('en-US')}`
const hhmm = (iso: string) => new Date(iso).toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit', timeZone: 'Indian/Mauritius' })

/**
 * One page per rider: what changed since his sheet was printed - orders to ADD, orders to take OFF (with why),
 * quantity/product CHANGES and the net stock to add to / remove from his load. Black and white, laser-friendly.
 */
export function buildChangesPdf({ day, changes }: { day: string; changes: RiderChanges[] }): ArrayBuffer {
  const doc = new jsPDF({ orientation: 'landscape', unit: 'mm', format: 'a4' })
  changes.forEach((c, i) => {
    if (i > 0) doc.addPage()
    doc.setFillColor(...DARK); doc.rect(6, 5, 285, 9, 'F')
    doc.setTextColor(255); doc.setFontSize(13); doc.setFont('helvetica', 'bold'); doc.text(`${c.rider.toUpperCase()}  -  CHANGES`, 9, 11.3)
    doc.setFontSize(8); doc.setFont('helvetica', 'normal')
    doc.text(`${day}   ·   replaces the sheet printed at ${hhmm(c.issuedAt)}   ·   +${c.added.length}  -${c.removed.length}  ~${c.changed.length}`, 289, 11.3, { align: 'right' })
    doc.setTextColor(0)

    let y = 19
    const table = (title: string, head: string[], body: string[][], widths: number[]) => {
      if (!body.length) return
      doc.setFillColor(...GREY); doc.rect(6, y - 3.5, 285, 5.5, 'F')
      doc.setFontSize(8.5); doc.setFont('helvetica', 'bold'); doc.text(title, 8, y)
      autoTable(doc, {
        startY: y + 3, margin: { left: 6, right: 6, top: 6, bottom: 10 }, tableWidth: widths.reduce((a, b) => a + b, 0), theme: 'grid', head: [head], body,
        styles: { font: 'helvetica', fontSize: 7, cellPadding: { top: 1, bottom: 1, left: 1.2, right: 1.2 }, textColor: 0, lineWidth: 0.1, lineColor: 120, overflow: 'linebreak', minCellHeight: 4.6 },
        headStyles: { fillColor: DARK, textColor: 255, fontStyle: 'bold' },
        alternateRowStyles: { fillColor: [247, 247, 247] },
        columnStyles: Object.fromEntries(widths.map((w, k) => [k, { cellWidth: w, ...(k === 0 ? { fontStyle: 'bold' as const } : {}) }])),
      })
      y = ((doc as unknown as { lastAutoTable?: { finalY?: number } }).lastAutoTable?.finalY ?? y) + 7
    }
    table('ADD TO HIS ROUND  (new orders since the print)', ['Customer', 'Product', 'Qty', 'Region / address', 'Amt'],
      c.added.map((o) => [o.customer ?? '', o.product, String(o.qty), [o.locality, o.address].filter(Boolean).join('\n'), fmtRs(o.amount)]), [60, 70, 15, 100, 30])
    table('TAKE OFF HIS ROUND  (cross out on the sheet)', ['Customer', 'Product', 'Qty', 'Region', 'Why'],
      c.removed.map((o) => [o.customer ?? '', o.product, String(o.qty), o.locality ?? '', o.reason]), [75, 95, 15, 45, 40])
    table('CORRECTED  (use the new figure)', ['Customer', 'Was', 'Now'],
      c.changed.map(({ before, after }) => [after.customer ?? '', `${before.product} x${before.qty} · ${fmtRs(before.amount)}`, `${after.product} x${after.qty} · ${fmtRs(after.amount)}`]), [75, 100, 100])
    if (c.addresses?.length) {
      if (y > 170) { doc.addPage(); y = 14 }
      table('ADDRESS / LOCALITY CHANGES  (no stock movement)', ['Customer', 'Was', 'Now'], c.addresses.map(({ before, after }) => [after.customer ?? '', [before.locality, before.address === undefined ? 'Address not recorded on old sheet' : before.address ?? 'No verified address'].filter(Boolean).join('\n'), [after.locality, after.address ?? 'No verified address'].filter(Boolean).join('\n')]), [65, 105, 105])
    }
    if (c.net.length) {
      if (y > 170) { doc.addPage(); y = 14 }
      table('LOAD ADJUSTMENT  (units to put in / take out of his van)', ['Product', 'Units'], c.net.map((n) => [n.product, `${n.delta > 0 ? '+' : ''}${n.delta}`]), [110, 25])
    }
    doc.setFontSize(6.5); doc.setFont('helvetica', 'normal')
    doc.setLineWidth(0.2); doc.line(6, 203, 291, 203)
    doc.text(`${c.rider} · ${day} · changes`, 6, 206.5)
    doc.text('Signature rider: ____________________     Storekeeper: ____________________', 110, 206.5)
  })
  if (!changes.length) { doc.setFontSize(12); doc.text('No changes since the sheets were printed.', 10, 15) }
  return doc.output('arraybuffer')
}
