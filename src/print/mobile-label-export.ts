import { strToU8, zipSync } from 'fflate'
import type { LabelFields } from './label-layout'

const spreadsheet = 'http://schemas.openxmlformats.org/spreadsheetml/2006/main'
const office = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships'
const packageRels = 'http://schemas.openxmlformats.org/package/2006/relationships'
const contentType = 'application/vnd.openxmlformats-officedocument.spreadsheetml.'

function xmlText(value: string) {
  return value.replace(/[\x00-\x08\x0b\x0c\x0e-\x1f]/g, '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
}

export type MobileLabelHeaders = readonly [string, string, string, string]

export function downloadMobileLabels(labels: LabelFields[],
  headers: MobileLabelHeaders = ['物料码', '物料名称及 SKU', '成色', '参考售价']) {
  const rows = [headers, ...labels.map(label => [
    label.code, `${label.model} ${label.part}`, label.grade, label.price,
  ])]
  // Shared strings preserve leading zeroes and keep codes and label copy as text.
  const strings = [...new Set(rows.flat())]
  const indices = new Map(strings.map((value, index) => [value, index]))
  const sheetRows = rows.map((row, index) => {
    const number = index + 1
    const cells = row.map((value, column) => `<c r="${'ABCD'[column]}${number}" t="s"><v>${indices.get(value)}</v></c>`)
    return `<row r="${number}">${cells.join('')}</row>`
  }).join('')
  const files = {
    '[Content_Types].xml': `<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">
      <Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>
      <Override PartName="/xl/workbook.xml" ContentType="${contentType}sheet.main+xml"/>
      <Override PartName="/xl/worksheets/sheet1.xml" ContentType="${contentType}worksheet+xml"/>
      <Override PartName="/xl/sharedStrings.xml" ContentType="${contentType}sharedStrings+xml"/>
    </Types>`,
    '_rels/.rels': `<Relationships xmlns="${packageRels}">
      <Relationship Id="rId1" Type="${office}/officeDocument" Target="xl/workbook.xml"/>
    </Relationships>`,
    'xl/_rels/workbook.xml.rels': `<Relationships xmlns="${packageRels}">
      <Relationship Id="rId1" Type="${office}/worksheet" Target="worksheets/sheet1.xml"/>
      <Relationship Id="rId2" Type="${office}/sharedStrings" Target="sharedStrings.xml"/>
    </Relationships>`,
    'xl/workbook.xml': `<workbook xmlns="${spreadsheet}" xmlns:r="${office}">
      <sheets><sheet name="配件标签" sheetId="1" r:id="rId1"/></sheets>
    </workbook>`,
    'xl/worksheets/sheet1.xml': `<worksheet xmlns="${spreadsheet}">
      <dimension ref="A1:D${rows.length}"/><sheetData>${sheetRows}</sheetData>
    </worksheet>`,
    'xl/sharedStrings.xml': `<sst xmlns="${spreadsheet}" count="${rows.length * 4}" uniqueCount="${strings.length}">${strings.map(value =>
      `<si><t xml:space="preserve">${xmlText(value)}</t></si>`).join('')}</sst>`,
  }
  const bytes = new Uint8Array(zipSync(Object.fromEntries(Object.entries(files).map(([path, xml]) => [path,
    strToU8(`<?xml version="1.0" encoding="UTF-8"?>${xml}`)]))))
  const url = URL.createObjectURL(new Blob([bytes], { type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' }))
  const link = document.createElement('a')
  link.href = url
  link.download = 'DP26-配件标签.xlsx'
  document.body.append(link)
  link.click()
  link.remove()
  window.setTimeout(() => URL.revokeObjectURL(url), 30_000)
}
