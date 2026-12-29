import JSZip from 'jszip'
import * as XLSX from 'xlsx'

export type PaySheet = {
  name: string
  title: string
  subtitle: string
  columns: { label: string; width: number; type?: 'money' | 'date' | 'count' }[]
  rows: (string | number | null)[][]
}

// Business dates are calendar days. Excel counts a fictitious 29 February 1900.
function serial(day: string) {
  const ms = Date.parse(day + 'T00:00:00Z')
  if (!/^\d{4}-\d{2}-\d{2}$/.test(day) || day < '1900-01-01' ||
      !Number.isFinite(ms) || new Date(ms).toISOString().slice(0, 10) !== day) {
    throw new Error('Invalid payout date')
  }
  return ms / 86_400_000 + (day < '1900-03-01' ? 25568 : 25569)
}

function textCell(value: string): XLSX.CellObject {
  if (typeof value !== 'string' || value.length > 32767) throw new Error('Invalid payout text')
  // Treat names, references and notes as literal strings even when they start with "=".
  return { t: 's', v: value }
}

function worksheet({ title, subtitle, columns, rows }: PaySheet): XLSX.WorkSheet {
  if (!columns.length || columns.length > 16384 || rows.length > 1048576 - 4 ||
      columns.some(c => !c.label.trim() || !(c.width > 0 && c.width <= 255))) {
    throw new Error('Invalid payout sheet dimensions')
  }
  // A dense worksheet avoids allocating one dictionary key per cell on large delivery lists.
  const data = [[textCell(title)], [textCell(subtitle)], [], columns.map(c => textCell(c.label))]
  for (const row of rows) {
    if (row.length !== columns.length) throw new Error('Payout row does not match its headings')
    const cells: XLSX.CellObject[] = []
    for (let i = 0; i < row.length; ++i) {
      const value = row[i]
      if (value === null) continue
      const type = columns[i].type
      if (type === 'date' && typeof value === 'string') {
        cells[i] = { t: 'n', v: serial(value), z: 'dd mmm yyyy' }
      } else if (!type && typeof value === 'string') {
        cells[i] = textCell(value)
      } else {
        if (type === 'date' || typeof value !== 'number' || !Number.isFinite(value) ||
            (type === 'count' && !Number.isSafeInteger(value))) throw new Error('Invalid payout value')
        cells[i] = { t: 'n', v: value, z: type === 'money' ? '"Rs" #,##0.00' : type === 'count' ? '#,##0' : 'General' }
      }
    }
    data.push(cells)
  }
  const last = XLSX.utils.encode_col(columns.length - 1)
  return {
    '!data': data,
    '!ref': `A1:${last}${data.length}`,
    '!autofilter': { ref: `A4:${last}${data.length}` },
    '!merges': columns.length > 1 ? [1, 2].map(i => XLSX.utils.decode_range(`A${i}:${last}${i}`)) : [],
    '!cols': columns.map(c => ({ width: c.width })),
    '!rows': [32, 32, 7, 34].map(hpt => ({ hpt })),
  }
}

// SheetJS CE writes typed cells and filters but doesn't write frozen panes or header styles.
// Append three styles to its existing table so its date and currency formats keep their IDs.
async function formatHeaders(zip: JSZip, count: number) {
  const styles = 'xl/styles.xml'
  let xml = await zip.file(styles)!.async('string')
  function append(tag: string, elements: string[]) {
    const match = xml.match(new RegExp(`<${tag} count="([0-9]+)">`))
    if (!match) throw new Error('Missing Excel style table')
    const start = Number(match[1])
    xml = xml.replace(match[0], `<${tag} count="${start + elements.length}">`)
      .replace(`</${tag}>`, elements.join('') + `</${tag}>`)
    return start
  }
  const font = append('fonts', [15, 11, 11].map((size, i) =>
    `<font>${i === 1 ? '' : '<b/>'}<sz val="${size}"/><color rgb="${i === 1 ? 'FF194A47' : 'FFFFFFFF'}"/><name val="Calibri"/></font>`))
  const fill = append('fills', ['103F40', 'E3F4EF', '12635F'].map(rgb =>
    `<fill><patternFill patternType="solid"><fgColor rgb="FF${rgb}"/><bgColor indexed="64"/></patternFill></fill>`))
  const style = append('cellXfs', [0, 1, 2].map(i =>
    `<xf numFmtId="0" fontId="${font + i}" fillId="${fill + i}" borderId="0" xfId="0" applyFont="1" applyFill="1" applyAlignment="1"><alignment horizontal="left" vertical="center" indent="1" wrapText="1"/></xf>`))
  zip.file(styles, xml)
  for (let i = 1; i <= count; ++i) {
    const path = `xl/worksheets/sheet${i}.xml`
    const sheet = await zip.file(path)!.async('string')
    const end = sheet.indexOf('</row>', sheet.indexOf('<row r="4"'))
    const header = sheet.slice(0, end)
      .replace('<sheetView workbookViewId="0"/>', '<sheetView workbookViewId="0"><pane ySplit="4" topLeftCell="A5" activePane="bottomLeft" state="frozen"/><selection pane="bottomLeft" activeCell="A5" sqref="A5"/></sheetView>')
      .replace(/<c r="[A-Z]+([124])"/g, (cell, row) => `${cell} s="${style + (row === '4' ? 2 : Number(row) - 1)}"`)
    zip.file(path, header + sheet.slice(end))
  }
}

export async function writeRiderPayWorkbook(sheets: PaySheet[]): Promise<Uint8Array> {
  const workbook = XLSX.utils.book_new()
  const names = new Set<string>()
  for (const sheet of sheets) {
    const key = sheet.name.trim().toLowerCase()
    if (!key || key === '__proto__' || names.has(key)) throw new Error('Invalid payout sheet name')
    names.add(key)
    XLSX.utils.book_append_sheet(workbook, worksheet(sheet), sheet.name)
  }
  const zip = await JSZip.loadAsync(XLSX.write(workbook, { type: 'buffer', bookType: 'xlsx', ignoreEC: false }))
  await formatHeaders(zip, sheets.length)
  return zip.generateAsync({ type: 'uint8array', compression: 'DEFLATE', compressionOptions: { level: 4 } })
}
