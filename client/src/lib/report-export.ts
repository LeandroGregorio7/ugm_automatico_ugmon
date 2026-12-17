import JSZip from 'jszip'
import { jsPDF } from 'jspdf'
import { sortInterferencesOfficial, type InterferenceGroup, type UgmQueueItem } from '@/types/ugm'

function xmlEsc(str: string | number): string {
  return String(str ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
}


function formatHistBanner(item: UgmQueueItem, yearStr: string, idx: number): string {
  const row = item.occupancy.find((r) => String(r.year) === String(yearStr))
  const stats = row ? ` | Total: ${row.total} | +${row.added} Novas | -${row.removed} Removidas` : ''
  return `MAPA HISTÓRICO ${idx + 1} — IMAGEM DE SATÉLITE (Google Earth Pro) ANO: ${yearStr}${stats}`
}

function getSortedHistImages(item: UgmQueueItem) {
  return [...item.histImages].sort((a, b) => (parseInt(a.year, 10) || 0) - (parseInt(b.year, 10) || 0))
}

function groupHeaderLabel(group: InterferenceGroup): string {
  return group === 'fundiaria'
    ? 'SITUAÇÃO FUNDIÁRIA'
    : group === 'urbanistica'
    ? 'SITUAÇÃO URBANÍSTICA'
    : group === 'ambiental'
    ? 'SITUAÇÃO AMBIENTAL'
    : 'OUTRA CAMADA'
}

async function fetchImageAsDataUrl(url: string): Promise<string> {
  if (!url) return ''
  if (url.startsWith('data:')) return url
  try {
    const resp = await fetch(url)
    const blob = await resp.blob()
    return await new Promise((resolve) => {
      const reader = new FileReader()
      reader.onloadend = () => resolve(String(reader.result || ''))
      reader.readAsDataURL(blob)
    })
  } catch {
    return ''
  }
}

function loadHtmlImage(src: string): Promise<HTMLImageElement | null> {
  if (!src) return Promise.resolve(null)
  return new Promise((resolve) => {
    const img = new Image()
    img.crossOrigin = 'anonymous'
    img.onload = () => resolve(img)
    img.onerror = () => resolve(null)
    img.src = src
  })
}

function canvasToPngBlob(canvas: HTMLCanvasElement): Promise<Blob> {
  return new Promise((resolve, reject) => {
    canvas.toBlob((b) => (b ? resolve(b) : reject(new Error('Falha ao gerar PNG'))), 'image/png')
  })
}

export function downloadBlob(blob: Blob, filename: string) {
  const url = URL.createObjectURL(blob)
  const a = document.createElement('a')
  a.href = url
  a.download = filename
  document.body.appendChild(a)
  a.click()
  a.remove()
  setTimeout(() => URL.revokeObjectURL(url), 1500)
}

/**
 * Generates a crisp PNG Data URL of the occupancy bar chart using native HTML5 Canvas.
 */
export function renderOccupancyChartDataUrl(item: UgmQueueItem): string {
  const canvas = document.createElement('canvas')
  canvas.width = 1140
  canvas.height = 500
  const ctx = canvas.getContext('2d')
  if (!ctx) return ''

  ctx.fillStyle = '#FFFFFF'
  ctx.fillRect(0, 0, canvas.width, canvas.height)

  ctx.fillStyle = '#0F3D5E'
  ctx.font = 'bold 24px Arial, sans-serif'
  ctx.textAlign = 'center'
  ctx.fillText('Evolução das Edificações: Total, Adições (Novas) e Remoções por Ano', canvas.width / 2, 38)

  // Legend
  const legendItems = [
    { label: 'Total Existente', color: '#0F3D5E' },
    { label: 'Adições (Novas)', color: '#16A34A' },
    { label: 'Remoções', color: '#DC2626' },
  ]
  let lx = canvas.width / 2 - 250
  ctx.font = 'bold 15px Arial, sans-serif'
  ctx.textAlign = 'left'
  for (const li of legendItems) {
    ctx.fillStyle = li.color
    ctx.fillRect(lx, 54, 18, 14)
    ctx.fillStyle = '#1E293B'
    ctx.fillText(li.label, lx + 24, 66)
    lx += 175
  }

  const rows = [...item.occupancy].sort((a, b) => a.year - b.year)
  if (rows.length === 0) return canvas.toDataURL('image/png')

  const padL = 75
  const padR = 35
  const padT = 92
  const padB = 65
  const plotW = canvas.width - padL - padR
  const plotH = canvas.height - padT - padB
  const maxVal = Math.max(
    1,
    ...rows.flatMap((r) => [r.total, r.added, r.removed])
  )

  ctx.strokeStyle = '#E2E8F0'
  ctx.lineWidth = 1
  ctx.fillStyle = '#475569'
  ctx.font = '14px Arial, sans-serif'
  ctx.textAlign = 'right'
  for (let st = 0; st <= 4; st++) {
    const val = Math.round((maxVal * st) / 4)
    const y = padT + plotH - (plotH * st) / 4
    ctx.beginPath()
    ctx.moveTo(padL, y)
    ctx.lineTo(padL + plotW, y)
    ctx.stroke()
    ctx.fillText(String(val), padL - 10, y + 5)
  }

  const slotW = plotW / rows.length
  const groupW = Math.min(130, slotW * 0.72)
  const barW = Math.max(12, Math.floor((groupW - 10) / 3))

  rows.forEach((row, i) => {
    const gx = padL + i * slotW + (slotW - (barW * 3 + 10)) / 2
    const series = [
      { val: row.total, color: '#0F3D5E' },
      { val: row.added, color: '#16A34A' },
      { val: row.removed, color: '#DC2626' },
    ]
    series.forEach((sr, sIdx) => {
      const h = (sr.val / maxVal) * plotH
      const x = gx + sIdx * (barW + 5)
      const y = padT + plotH - h
      ctx.fillStyle = sr.color
      ctx.fillRect(x, y, barW, h)

      ctx.fillStyle = '#0F172A'
      ctx.font = 'bold 13px Arial, sans-serif'
      ctx.textAlign = 'center'
      ctx.fillText(String(sr.val), x + barW / 2, y - 6)
    })

    ctx.fillStyle = '#1E293B'
    ctx.font = 'bold 16px Arial, sans-serif'
    ctx.textAlign = 'center'
    ctx.fillText(String(row.year), padL + i * slotW + slotW / 2, padT + plotH + 26)
  })

  ctx.strokeStyle = '#64748B'
  ctx.lineWidth = 1.5
  ctx.beginPath()
  ctx.moveTo(padL, padT)
  ctx.lineTo(padL, padT + plotH)
  ctx.lineTo(padL + plotW, padT + plotH)
  ctx.stroke()

  return canvas.toDataURL('image/png')
}

// ============================================================================
// 1. WORD (.DOCX) — SAME OFFICIAL BORDERED LANDSCAPE LAYOUT AS PDF
// ============================================================================
export async function buildDocxBlob(item: UgmQueueItem, logoUrl: string): Promise<Blob> {
  const zip = new JSZip()
  const media: Array<{ filename: string; b64: string }> = []
  const rels: string[] = []
  let rIdCounter = 1
  let docPrId = 1

  const addImage = (dataUrl: string, ext = 'jpeg'): string | null => {
    if (!dataUrl || !dataUrl.includes('base64,')) return null
    const b64 = dataUrl.split('base64,')[1]
    const filename = `image${rIdCounter}.${ext}`
    const rId = `rId${rIdCounter}`
    rIdCounter++
    media.push({ filename, b64 })
    rels.push(
      `<Relationship Id="${rId}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/image" Target="media/${filename}"/>`
    )
    return rId
  }

  const logoDataUrl = await fetchImageAsDataUrl(logoUrl)
  const logoRid = addImage(logoDataUrl, 'jpeg')
  const sitRid = addImage(item.situationMapDataUrl, 'jpeg')
  const chartDataUrl = renderOccupancyChartDataUrl(item)
  const chartRid = addImage(chartDataUrl, 'png')

  const imgRun = (rId: string | null, cx: number, cy: number) => {
    if (!rId) return ''
    const id = docPrId++
    return `<w:r><w:drawing><wp:inline distT="0" distB="0" distL="0" distR="0"><wp:extent cx="${cx}" cy="${cy}"/><wp:docPr id="${id}" name="Pic${id}"/><a:graphic xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main"><a:graphicData uri="http://schemas.openxmlformats.org/drawingml/2006/picture"><pic:pic xmlns:pic="http://schemas.openxmlformats.org/drawingml/2006/picture"><pic:nvPicPr><pic:cNvPr id="${id}" name="img${id}"/><pic:cNvPicPr/></pic:nvPicPr><pic:blipFill><a:blip r:embed="${rId}"/><a:stretch><a:fillRect/></a:stretch></pic:blipFill><pic:spPr><a:xfrm><a:off x="0" y="0"/><a:ext cx="${cx}" cy="${cy}"/></a:xfrm><a:prstGeom prst="rect"><a:avLst/></a:prstGeom></pic:spPr></pic:pic></a:graphicData></a:graphic></wp:inline></w:drawing></w:r>`
  }

  const p = (text: string | number, opts?: { bold?: boolean; size?: number; center?: boolean; color?: string; spaceAfter?: number; fill?: string }) => {
    const bold = opts?.bold ? '<w:b/>' : ''
    const size = opts?.size ?? 17
    const color = opts?.color ? `<w:color w:val="${opts.color}"/>` : ''
    const jc = opts?.center ? '<w:jc w:val="center"/>' : ''
    const shd = opts?.fill ? `<w:shd w:val="clear" w:fill="${opts.fill}"/>` : ''
    const sp = `<w:spacing w:before="${opts?.fill ? 20 : 0}" w:after="${opts?.spaceAfter ?? 40}"/>`
    return `<w:p><w:pPr>${jc}${shd}${sp}</w:pPr><w:r><w:rPr><w:rFonts w:ascii="Arial" w:hAnsi="Arial"/>${bold}${color}<w:sz w:val="${size}"/></w:rPr><w:t xml:space="preserve">${xmlEsc(text)}</w:t></w:r></w:p>`
  }

  const tblBorders = `<w:tblBorders><w:top w:val="single" w:sz="6" w:color="0F172A"/><w:left w:val="single" w:sz="6" w:color="0F172A"/><w:bottom w:val="single" w:sz="6" w:color="0F172A"/><w:right w:val="single" w:sz="6" w:color="0F172A"/><w:insideH w:val="single" w:sz="4" w:color="0F172A"/><w:insideV w:val="single" w:sz="4" w:color="0F172A"/></w:tblBorders>`
  const cellMar = `<w:tblCellMar><w:top w:w="70" w:type="dxa"/><w:left w:w="100" w:type="dxa"/><w:bottom w:w="70" w:type="dxa"/><w:right w:w="100" w:type="dxa"/></w:tblCellMar>`

  const fundList = item.interferences.filter((i) => i.group === 'fundiaria' && i.selected)
  const urbList = item.interferences.filter((i) => i.group === 'urbanistica' && i.selected)
  const ambList = item.interferences.filter((i) => i.group === 'ambiental' && i.selected)
  const otherList = item.interferences.filter((i) => i.group === 'outras' && i.selected)
  const selectedAll = sortInterferencesOfficial(item.interferences.filter((i) => i.selected))

  const occRowsXml = item.occupancy
    .map(
      (r) =>
        `<w:tr><w:tc>${p(r.year, { size: 15, center: true, spaceAfter: 15 })}</w:tc><w:tc>${p(r.added, { size: 15, center: true, spaceAfter: 15 })}</w:tc><w:tc>${p(r.removed, { size: 15, center: true, spaceAfter: 15 })}</w:tc><w:tc>${p(r.total, { bold: true, size: 15, center: true, spaceAfter: 15 })}</w:tc></w:tr>`
    )
    .join('')

  // PAGE 1: Official 2-column bordered table matching PDF layout
  const page1Table = `
    <w:tbl>
      <w:tblPr><w:tblW w:w="15600" w:type="dxa"/>${tblBorders}${cellMar}</w:tblPr>
      <w:tblGrid><w:gridCol w:w="9050"/><w:gridCol w:w="6550"/></w:tblGrid>
      <w:tr>
        <w:tc>
          <w:tcPr><w:tcW w:w="12200" w:type="dxa"/><w:shd w:val="clear" w:fill="FFFFFF"/></w:tcPr>
          <w:tbl>
            <w:tblPr><w:tblW w:w="100%" w:type="pct"/><w:tblBorders><w:top w:val="none"/><w:left w:val="none"/><w:bottom w:val="none"/><w:right w:val="none"/><w:insideH w:val="none"/><w:insideV w:val="none"/></w:tblBorders></w:tblPr>
            <w:tr>
              <w:tc><w:tcPr><w:tcW w:w="2100" w:type="dxa"/></w:tcPr><w:p><w:pPr><w:spacing w:before="0" w:after="0"/></w:pPr>${imgRun(logoRid, 1280000, 480000)}</w:p></w:tc>
              <w:tc>
                ${p('Secretaria de Estado de Proteção da Ordem Urbanística do Distrito Federal', { size: 16, spaceAfter: 15 })}
                ${p('Unidade de Geoprocessamento e Monitoramento – UGMON', { size: 16, spaceAfter: 25 })}
                ${p(`RELATÓRIO DE CARACTERIZAÇÃO DE ÁREA DE FISCALIZAÇÃO N.º UGM ${item.ugmNumber}/${item.ugmYear}`, { bold: true, size: 19, color: '0F3D5E', spaceAfter: 0 })}
              </w:tc>
            </w:tr>
          </w:tbl>
        </w:tc>
        <w:tc>
          <w:tcPr><w:tcW w:w="3400" w:type="dxa"/><w:shd w:val="clear" w:fill="BDD7EE"/></w:tcPr>
          ${p(item.date, { bold: true, size: 18, center: true, spaceAfter: 60 })}
          ${p(`Processo SEI: ${item.seiProcess}`, { bold: true, size: 16, center: true, spaceAfter: 0 })}
        </w:tc>
      </w:tr>
      <w:tr>
        <w:tc>
          <w:tcPr><w:gridSpan w:val="2"/><w:shd w:val="clear" w:fill="BDD7EE"/></w:tcPr>
          ${p(`Endereço: ${item.address}`, { bold: true, size: 18, spaceAfter: 0 })}
        </w:tc>
      </w:tr>
      <w:tr>
        <w:tc>
          <w:tcPr><w:tcW w:w="9050" w:type="dxa"/></w:tcPr>
          ${p(' MAPA 1: SITUAÇÃO', { bold: true, size: 18, color: '0F172A', spaceAfter: 40, fill: 'BDD7EE' })}
          <w:p><w:pPr><w:jc w:val="center"/><w:spacing w:before="0" w:after="60"/></w:pPr>${imgRun(sitRid, 5400000, 3400000)}</w:p>
          ${p(`Área de Monitoramento: ${item.metrics.areaHa > 0 ? item.metrics.areaHa.toFixed(2).replace('.', ',') + ' ha' : 'Ponto'}`, { bold: true, size: 16, spaceAfter: 20 })}
          ${p(`Coordenadas: ${item.metrics.coordsText}`, { size: 16, spaceAfter: 0 })}
        </w:tc>
        <w:tc>
          <w:tcPr><w:tcW w:w="6550" w:type="dxa"/></w:tcPr>
          ${p(' SITUAÇÃO FUNDIÁRIA:', { bold: true, size: 16, color: '0F172A', spaceAfter: 25, fill: 'BDD7EE' })}
          ${(fundList.length ? fundList : [{ findingText: 'Sem interferência selecionada.' }]).map((i) => p(`• ${i.findingText}`, { size: 15, spaceAfter: 20 })).join('')}
          ${p(' SITUAÇÃO URBANÍSTICA:', { bold: true, size: 16, color: '0F172A', spaceAfter: 25, fill: 'BDD7EE' })}
          ${(urbList.length ? urbList : [{ findingText: 'Sem interferência selecionada.' }]).map((i) => p(`• ${i.findingText}`, { size: 15, spaceAfter: 20 })).join('')}
          ${p(' SITUAÇÃO AMBIENTAL:', { bold: true, size: 16, color: '0F172A', spaceAfter: 25, fill: 'BDD7EE' })}
          ${(ambList.length ? ambList : [{ findingText: 'Sem interferência selecionada.' }]).map((i) => p(`• ${i.findingText}`, { size: 15, spaceAfter: 20 })).join('')}
          ${otherList.length ? p(' OUTRAS CAMADAS:', { bold: true, size: 16, color: '0F172A', spaceAfter: 25, fill: 'BDD7EE' }) + otherList.map((i) => p(`• ${i.findingText}`, { size: 15, spaceAfter: 20 })).join('') : ''}
          ${p(' PERFIL DA OCUPAÇÃO (Google Earth Pro):', { bold: true, size: 16, color: '0F172A', spaceAfter: 30, fill: 'BDD7EE' })}
          <w:tbl>
            <w:tblPr><w:tblW w:w="6300" w:type="dxa"/>${tblBorders}</w:tblPr>
            <w:tr>
              <w:tc><w:tcPr><w:shd w:val="clear" w:fill="00897B"/></w:tcPr>${p('Ano', { bold: true, size: 15, center: true, color: 'FFFFFF', spaceAfter: 15 })}</w:tc>
              <w:tc><w:tcPr><w:shd w:val="clear" w:fill="00897B"/></w:tcPr>${p('Novas', { bold: true, size: 15, center: true, color: 'FFFFFF', spaceAfter: 15 })}</w:tc>
              <w:tc><w:tcPr><w:shd w:val="clear" w:fill="00897B"/></w:tcPr>${p('Remov.', { bold: true, size: 15, center: true, color: 'FFFFFF', spaceAfter: 15 })}</w:tc>
              <w:tc><w:tcPr><w:shd w:val="clear" w:fill="00897B"/></w:tcPr>${p('Total', { bold: true, size: 15, center: true, color: 'FFFFFF', spaceAfter: 15 })}</w:tc>
            </w:tr>
            ${occRowsXml}
          </w:tbl>
        </w:tc>
      </w:tr>
    </w:tbl>
    ${p(`Relatório UGM nº ${item.ugmNumber}/${item.ugmYear} – Pág. 1`, { size: 15, center: true, color: '475569', spaceAfter: 0 })}
  `

  let pageNum = 1
  const boxedPage = (headerTitle: string, bodyXml: string) => {
    pageNum++
    return `
      <w:p><w:r><w:br w:type="page"/></w:r></w:p>
      <w:tbl>
        <w:tblPr><w:tblW w:w="15600" w:type="dxa"/>${tblBorders}${cellMar}</w:tblPr>
        <w:tr>
          <w:tc><w:tcPr><w:shd w:val="clear" w:fill="BDD7EE"/></w:tcPr>${p(headerTitle, { bold: true, size: 19, color: '0F172A', spaceAfter: 0 })}</w:tc>
        </w:tr>
        <w:tr>
          <w:tc>${bodyXml}</w:tc>
        </w:tr>
      </w:tbl>
      ${p(`Relatório UGM nº ${item.ugmNumber}/${item.ugmYear} – Pág. ${pageNum}`, { size: 15, center: true, color: '475569', spaceAfter: 0 })}
    `
  }

  // PAGES 2..N: Interference Maps (bordered with #BDD7EE header)
  const mapPagesXml = selectedAll
    .map((inf, idx) => {
      const rid = addImage(inf.mapImageDataUrl, 'jpeg')
      const header = `MAPA ${idx + 2} - ${groupHeaderLabel(inf.group)}: ${inf.findingText}`
      const body =
        `<w:p><w:pPr><w:jc w:val="center"/><w:spacing w:before="40" w:after="60"/></w:pPr>${imgRun(rid, 8200000, 4950000)}</w:p>` +
        p(`Fonte: ${inf.source}. Acessado em ${item.date}`, { size: 16, center: true, spaceAfter: 0 })
      return boxedPage(header, body)
    })
    .join('')

  // Historical Google Earth Pro Prints (sorted chronologically with Total / +Novas / -Removidas)
  const histPagesXml = getSortedHistImages(item)
    .map((h, idx) => {
      const imgSrc = h.annotatedDataUrl || h.dataUrl
      const ext = imgSrc.includes('image/png') ? 'png' : 'jpeg'
      const rid = addImage(imgSrc, ext)
      const header = formatHistBanner(item, h.year, idx)
      const body = `<w:p><w:pPr><w:jc w:val="center"/><w:spacing w:before="40" w:after="40"/></w:pPr>${imgRun(rid, 7600000, 4950000)}</w:p>`
      return boxedPage(header, body)
    })
    .join('')

  const chartPageXml = ''

  // Final Observations Page: Summary Table + Occupancy Table + 3-Series Grouped Chart + Texts + Signature
  const obsSummaryTable = `
    <w:tbl>
      <w:tblPr><w:tblW w:w="15200" w:type="dxa"/>${tblBorders}${cellMar}</w:tblPr>
      <w:tr>
        <w:tc><w:tcPr><w:tcW w:w="3200" w:type="dxa"/><w:shd w:val="clear" w:fill="BDD7EE"/></w:tcPr>${p('Situação Fundiária', { bold: true, size: 16, color: '0F3D5E', spaceAfter: 0 })}</w:tc>
        <w:tc><w:tcPr><w:tcW w:w="12000" w:type="dxa"/></w:tcPr>${(fundList.length ? fundList : [{ findingText: 'Sem interferência selecionada.' }]).map((i) => p(`• ${i.findingText}`, { size: 15, spaceAfter: 15 })).join('')}</w:tc>
      </w:tr>
      <w:tr>
        <w:tc><w:tcPr><w:tcW w:w="3200" w:type="dxa"/><w:shd w:val="clear" w:fill="BDD7EE"/></w:tcPr>${p('Situação Urbanística', { bold: true, size: 16, color: '0F3D5E', spaceAfter: 0 })}</w:tc>
        <w:tc><w:tcPr><w:tcW w:w="12000" w:type="dxa"/></w:tcPr>${(urbList.length ? urbList : [{ findingText: 'Sem interferência selecionada.' }]).map((i) => p(`• ${i.findingText}`, { size: 15, spaceAfter: 15 })).join('')}</w:tc>
      </w:tr>
      <w:tr>
        <w:tc><w:tcPr><w:tcW w:w="3200" w:type="dxa"/><w:shd w:val="clear" w:fill="BDD7EE"/></w:tcPr>${p('Situação Ambiental', { bold: true, size: 16, color: '0F3D5E', spaceAfter: 0 })}</w:tc>
        <w:tc><w:tcPr><w:tcW w:w="12000" w:type="dxa"/></w:tcPr>${(ambList.length ? ambList : [{ findingText: 'Sem interferência selecionada.' }]).map((i) => p(`• ${i.findingText}`, { size: 15, spaceAfter: 15 })).join('')}</w:tc>
      </w:tr>
      ${otherList.length ? `<w:tr><w:tc><w:tcPr><w:tcW w:w="3200" w:type="dxa"/><w:shd w:val="clear" w:fill="BDD7EE"/></w:tcPr>${p('Outras Camadas', { bold: true, size: 16, color: '0F3D5E', spaceAfter: 0 })}</w:tc><w:tc><w:tcPr><w:tcW w:w="12000" w:type="dxa"/></w:tcPr>${otherList.map((i) => p(`• ${i.findingText}`, { size: 15, spaceAfter: 15 })).join('')}</w:tc></w:tr>` : ''}
    </w:tbl>
  `

  const obsOccTable = `
    <w:tbl>
      <w:tblPr><w:tblW w:w="15200" w:type="dxa"/>${tblBorders}</w:tblPr>
      <w:tr>
        <w:tc><w:tcPr><w:shd w:val="clear" w:fill="00897B"/></w:tcPr>${p('Ano', { bold: true, size: 15, center: true, color: 'FFFFFF', spaceAfter: 15 })}</w:tc>
        <w:tc><w:tcPr><w:shd w:val="clear" w:fill="00897B"/></w:tcPr>${p('Adições (Novas)', { bold: true, size: 15, center: true, color: 'FFFFFF', spaceAfter: 15 })}</w:tc>
        <w:tc><w:tcPr><w:shd w:val="clear" w:fill="00897B"/></w:tcPr>${p('Remoções', { bold: true, size: 15, center: true, color: 'FFFFFF', spaceAfter: 15 })}</w:tc>
        <w:tc><w:tcPr><w:shd w:val="clear" w:fill="00897B"/></w:tcPr>${p('Total Existente', { bold: true, size: 15, center: true, color: 'FFFFFF', spaceAfter: 15 })}</w:tc>
      </w:tr>
      ${occRowsXml}
    </w:tbl>
  `

  const obsBody =
    p(item.introText, { size: 17, spaceAfter: 80 }) +
    p('Quadro Resumo das Situações:', { bold: true, size: 17, color: '0F3D5E', spaceAfter: 40 }) +
    obsSummaryTable +
    p('Quantitativo de Edificações (Tabela e Gráfico — Total, Adições e Remoções):', { bold: true, size: 17, color: '0F3D5E', spaceAfter: 40 }) +
    obsOccTable +
    `<w:p><w:pPr><w:jc w:val="center"/><w:spacing w:before="60" w:after="60"/></w:pPr>${imgRun(chartRid, 6400000, 2800000)}</w:p>` +
    p(item.conclusionText, { size: 17, spaceAfter: 140 }) +
    p(`Em ${item.date}`, { size: 17, center: true, spaceAfter: 80 }) +
    p(item.author, { bold: true, size: 18, center: true, spaceAfter: 15 }) +
    p(item.role, { size: 16, center: true, spaceAfter: 15 }) +
    p(`Matrícula n.º ${item.reg}`, { size: 16, center: true, spaceAfter: 0 })

  const obsPageXml = boxedPage('OBSERVAÇÕES:', obsBody)

  const docXml = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
  <w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"
              xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"
              xmlns:wp="http://schemas.openxmlformats.org/drawingml/2006/wordprocessingDrawing">
    <w:body>
      ${page1Table}
      ${mapPagesXml}
      ${histPagesXml}
      ${chartPageXml}
      ${obsPageXml}
      <w:sectPr>
        <w:pgSz w:w="16838" w:h="11906" w:orient="landscape"/>
        <w:pgMar w:top="520" w:right="600" w:bottom="520" w:left="600" w:header="300" w:footer="300" w:gutter="0"/>
      </w:sectPr>
    </w:body>
  </w:document>`

  zip.file(
    '[Content_Types].xml',
    `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Default Extension="png" ContentType="image/png"/><Default Extension="jpeg" ContentType="image/jpeg"/><Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/></Types>`
  )
  zip.file(
    '_rels/.rels',
    `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/></Relationships>`
  )
  zip.file(
    'word/_rels/document.xml.rels',
    `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">${rels.join('')}</Relationships>`
  )
  zip.file('word/document.xml', docXml)
  media.forEach((m) => zip.file(`word/media/${m.filename}`, m.b64, { base64: true }))

  return zip.generateAsync({ type: 'blob' })
}

// ============================================================================
// 2. PDF (NATIVE jsPDF) — RETURNS BLOB FOR BOTH SINGLE EXPORT & BATCH ZIP
// ============================================================================
export async function buildPdfBlob(item: UgmQueueItem, logoUrl: string): Promise<Blob> {
  const doc = new jsPDF({ orientation: 'landscape', unit: 'mm', format: 'a4' })
  const pageW = doc.internal.pageSize.getWidth()
  const pageH = doc.internal.pageSize.getHeight()
  const m = 10

  const logoDataUrl = await fetchImageAsDataUrl(logoUrl)
  const addFooter = (pageNum: number) => {
    doc.setFont('helvetica', 'normal')
    doc.setFontSize(8)
    doc.setTextColor(71, 85, 105)
    doc.text(`Relatório UGM nº ${item.ugmNumber}/${item.ugmYear} – Pág. ${pageNum}`, pageW / 2, pageH - 5, {
      align: 'center',
    })
  }

  // PAGE 1
  // Fundo azulado #BDD7EE no cabeçalho superior (Logo + Título + Data/Processo SEI) e linha de Endereço — idêntico ao Word
  doc.setFillColor(189, 215, 238)
  doc.rect(m, m, pageW - 2 * m, 25, 'F')
  doc.setDrawColor(15, 23, 42)
  doc.setLineWidth(0.35)
  doc.rect(m, m, pageW - 2 * m, pageH - 2 * m - 4)
  doc.line(m, m + 25, pageW - m, m + 25)
  doc.line(pageW - m - 55, m, pageW - m - 55, m + 18)
  doc.line(m, m + 18, pageW - m, m + 18)

  if (logoDataUrl) {
    try {
      doc.addImage(logoDataUrl, 'JPEG', m + 2, m + 2, 34, 13)
    } catch {
      // ignore
    }
  }

  doc.setTextColor(15, 23, 42)
  doc.setFont('helvetica', 'normal')
  doc.setFontSize(8.5)
  doc.text('Secretaria de Estado de Proteção da Ordem Urbanística do Distrito Federal', m + 40, m + 5.5)
  doc.text('Unidade de Geoprocessamento e Monitoramento – UGMON', m + 40, m + 10)
  doc.setFont('helvetica', 'bold')
  doc.setFontSize(10.5)
  doc.text(
    `RELATÓRIO DE CARACTERIZAÇÃO DE ÁREA DE FISCALIZAÇÃO N.º UGM ${item.ugmNumber}/${item.ugmYear}`,
    m + 40,
    m + 15.5
  )

  doc.setFontSize(9)
  doc.text(item.date, pageW - m - 27.5, m + 7, { align: 'center' })
  doc.text(item.seiProcess, pageW - m - 27.5, m + 14, { align: 'center' })
  doc.text(`Endereço: ${item.address}`, m + 3, m + 22.8, { maxWidth: pageW - 2 * m - 6 })

  const splitX = m + (pageW - 2 * m) * 0.58
  doc.line(splitX, m + 25, splitX, pageH - m - 4)

  doc.setFillColor(189, 215, 238)
  doc.rect(m + 1.5, m + 26.5, splitX - m - 3, 6, 'F')
  doc.setFont('helvetica', 'bold')
  doc.setFontSize(9.5)
  doc.setTextColor(15, 23, 42)
  doc.text('MAPA 1: SITUAÇÃO', m + 3, m + 30.8)

  if (item.situationMapDataUrl) {
    try {
      doc.addImage(item.situationMapDataUrl, 'JPEG', m + 3, m + 34, splitX - m - 6, 118)
    } catch {
      // ignore
    }
  }

  doc.setFont('helvetica', 'normal')
  doc.setFontSize(8.5)
  doc.text(
    `Área de Monitoramento: ${item.metrics.areaHa > 0 ? item.metrics.areaHa.toFixed(2).replace('.', ',') + ' ha' : 'Ponto'}`,
    m + 3,
    m + 159
  )
  doc.text(`Coordenadas: ${item.metrics.coordsText}`, m + 3, m + 165)

  const rightW = pageW - m - splitX - 6
  let ry = m + 31
  const otherSelected = item.interferences.filter((i) => i.group === 'outras' && i.selected)
  const sections = [
    { title: 'SITUAÇÃO FUNDIÁRIA:', list: item.interferences.filter((i) => i.group === 'fundiaria' && i.selected) },
    { title: 'SITUAÇÃO URBANÍSTICA:', list: item.interferences.filter((i) => i.group === 'urbanistica' && i.selected) },
    { title: 'SITUAÇÃO AMBIENTAL:', list: item.interferences.filter((i) => i.group === 'ambiental' && i.selected) },
    ...(otherSelected.length > 0 ? [{ title: 'OUTRAS CAMADAS:', list: otherSelected }] : []),
  ]

  for (const sec of sections) {
    doc.setFillColor(189, 215, 238)
    doc.rect(splitX + 2, ry - 3.6, rightW + 2, 5.2, 'F')
    doc.setFont('helvetica', 'bold')
    doc.setFontSize(8.5)
    doc.setTextColor(15, 23, 42)
    doc.text(sec.title, splitX + 3.5, ry)
    ry += 4.8
    doc.setFont('helvetica', 'normal')
    doc.setFontSize(7.8)
    doc.setTextColor(15, 23, 42)
    const items = sec.list.length > 0 ? sec.list.map((i) => `• ${i.findingText}`) : ['• Sem interferência selecionada.']
    for (const lineText of items) {
      const wrapped = doc.splitTextToSize(lineText, rightW)
      if (ry + wrapped.length * 3.4 > pageH - 58) break
      doc.text(wrapped, splitX + 3, ry)
      ry += wrapped.length * 3.4 + 0.8
    }
    ry += 2
  }

  if (item.occupancy.length > 0 && ry < pageH - 36) {
    doc.setFillColor(189, 215, 238)
    doc.rect(splitX + 2, ry - 3.5, rightW + 2, 5.0, 'F')
    doc.setFont('helvetica', 'bold')
    doc.setFontSize(8)
    doc.setTextColor(15, 23, 42)
    doc.text('PERFIL DA OCUPAÇÃO (Google Earth Pro):', splitX + 3.5, ry)
    ry += 4.2
    const cols = [20, 28, 30, 26]
    const headers = ['Ano', 'Novas', 'Remov.', 'Total']
    doc.setFillColor(0, 137, 123)
    doc.rect(splitX + 3, ry, rightW, 5, 'F')
    doc.setTextColor(255, 255, 255)
    doc.setFontSize(7.5)
    let cx = splitX + 3
    headers.forEach((h, idx) => {
      doc.text(h, cx + cols[idx] / 2, ry + 3.5, { align: 'center' })
      cx += cols[idx]
    })
    ry += 5
    doc.setTextColor(15, 23, 42)
    doc.setFont('helvetica', 'normal')
    for (const row of item.occupancy.slice(0, 8)) {
      if (ry > pageH - 18) break
      doc.rect(splitX + 3, ry, rightW, 4.4)
      cx = splitX + 3
      ;[row.year, row.added, row.removed, row.total].forEach((val, idx) => {
        doc.text(String(val), cx + cols[idx] / 2, ry + 3.1, { align: 'center' })
        cx += cols[idx]
      })
      ry += 4.4
    }
  }
  addFooter(1)

  let pageNum = 1
  const selectedAll = sortInterferencesOfficial(item.interferences.filter((i) => i.selected))
  for (let i = 0; i < selectedAll.length; i++) {
    const inf = selectedAll[i]
    doc.addPage()
    pageNum++
    doc.setDrawColor(15, 23, 42)
    doc.rect(m, m, pageW - 2 * m, pageH - 2 * m - 4)
    doc.setFillColor(189, 215, 238)
    doc.rect(m, m, pageW - 2 * m, 11, 'FD')
    doc.setFont('helvetica', 'bold')
    doc.setFontSize(9.5)
    doc.setTextColor(15, 23, 42)
    doc.text(`MAPA ${i + 2} - ${groupHeaderLabel(inf.group)}: ${inf.findingText}`, m + 3, m + 7, {
      maxWidth: pageW - 2 * m - 6,
    })

    if (inf.mapImageDataUrl) {
      try {
        doc.addImage(inf.mapImageDataUrl, 'JPEG', m + 6, m + 15, pageW - 2 * m - 12, 155)
      } catch {
        // ignore
      }
    }
    doc.setFont('helvetica', 'normal')
    doc.setFontSize(8.5)
    doc.text(`Fonte: ${inf.source}. Acessado em ${item.date}`, pageW / 2, pageH - m - 7, { align: 'center' })
    addFooter(pageNum)
  }

  const sortedHist = getSortedHistImages(item)
  for (let i = 0; i < sortedHist.length; i++) {
    const h = sortedHist[i]
    doc.addPage()
    pageNum++
    doc.setDrawColor(15, 23, 42)
    doc.rect(m, m, pageW - 2 * m, pageH - 2 * m - 4)
    doc.setFillColor(189, 215, 238)
    doc.rect(m, m, pageW - 2 * m, 11, 'FD')
    doc.setFont('helvetica', 'bold')
    doc.setFontSize(9.5)
    doc.setTextColor(15, 23, 42)
    doc.text(formatHistBanner(item, h.year, i), m + 3, m + 7, { maxWidth: pageW - 2 * m - 6 })
    try {
      const imgSrc = h.annotatedDataUrl || h.dataUrl
      const fmt = imgSrc.includes('image/png') ? 'PNG' : 'JPEG'
      doc.addImage(imgSrc, fmt, m + 15, m + 15, pageW - 2 * m - 30, 158)
    } catch {
      // ignore
    }
    addFooter(pageNum)
  }

  // OBSERVAÇÕES (Page A: Intro + Summary Table + Occupancy Table + 3-Series Grouped Chart)
  doc.addPage()
  pageNum++
  doc.setDrawColor(15, 23, 42)
  doc.rect(m, m, pageW - 2 * m, pageH - 2 * m - 4)
  doc.setFillColor(189, 215, 238)
  doc.rect(m, m, pageW - 2 * m, 10, 'FD')
  doc.setFont('helvetica', 'bold')
  doc.setFontSize(10)
  doc.setTextColor(15, 23, 42)
  doc.text('OBSERVAÇÕES:', m + 3, m + 6.8)

  let oy = m + 16
  doc.setFont('helvetica', 'normal')
  doc.setFontSize(8.5)
  const introLines = doc.splitTextToSize(item.introText, pageW - 2 * m - 8)
  doc.text(introLines, m + 4, oy)
  oy += introLines.length * 3.8 + 4

  // Summary Table inside OBSERVAÇÕES
  const sumW = pageW - 2 * m - 8
  const col1W = 46
  for (const sec of sections) {
    const txt = sec.list.length > 0 ? sec.list.map((i) => `• ${i.findingText}`).join('  ') : '• Sem interferência selecionada.'
    const lines = doc.splitTextToSize(txt, sumW - col1W - 4)
    const rowH = Math.max(7, lines.length * 3.4 + 3)
    doc.setFillColor(189, 215, 238)
    doc.rect(m + 4, oy, col1W, rowH, 'FD')
    doc.rect(m + 4 + col1W, oy, sumW - col1W, rowH)
    doc.setFont('helvetica', 'bold')
    doc.setFontSize(7.5)
    doc.setTextColor(15, 61, 94)
    doc.text(sec.title.replace(':', ''), m + 6, oy + 4.5)
    doc.setFont('helvetica', 'normal')
    doc.setTextColor(15, 23, 42)
    doc.text(lines, m + 4 + col1W + 2, oy + 4.2)
    oy += rowH
  }
  oy += 4

  // Side-by-side Occupancy Table (left 36%) + 3-Series Grouped Chart (right 64%)
  const occLeftW = sumW * 0.36
  const chartRightW = sumW * 0.62
  const chartUrl = renderOccupancyChartDataUrl(item)
  const blockStartY = oy

  if (item.occupancy.length > 0) {
    const cols = [occLeftW * 0.22, occLeftW * 0.26, occLeftW * 0.26, occLeftW * 0.26]
    doc.setFillColor(0, 137, 123)
    doc.rect(m + 4, oy, occLeftW, 5.5, 'F')
    doc.setTextColor(255, 255, 255)
    doc.setFont('helvetica', 'bold')
    doc.setFontSize(7.5)
    let cx = m + 4
    ;['Ano', 'Novas', 'Remov.', 'Total'].forEach((h, idx) => {
      doc.text(h, cx + cols[idx] / 2, oy + 3.8, { align: 'center' })
      cx += cols[idx]
    })
    oy += 5.5
    doc.setTextColor(15, 23, 42)
    doc.setFont('helvetica', 'normal')
    for (const row of item.occupancy.slice(0, 8)) {
      doc.rect(m + 4, oy, occLeftW, 5)
      cx = m + 4
      ;[row.year, row.added, row.removed, row.total].forEach((val, idx) => {
        doc.text(String(val), cx + cols[idx] / 2, oy + 3.5, { align: 'center' })
        cx += cols[idx]
      })
      oy += 5
    }
  }

  if (chartUrl) {
    try {
      doc.addImage(chartUrl, 'PNG', m + 4 + occLeftW + 4, blockStartY, chartRightW, 66)
    } catch {
      // ignore
    }
  }

  const afterChartY = Math.max(oy + 6, blockStartY + 70)
  doc.setFont('helvetica', 'normal')
  doc.setFontSize(8.2)
  const concLines = doc.splitTextToSize(item.conclusionText, sumW)
  doc.text(concLines, m + 4, Math.min(afterChartY, pageH - 42))

  const sy = pageH - 28
  doc.setFontSize(8.5)
  doc.text(`Em ${item.date}`, pageW / 2, sy, { align: 'center' })
  doc.setFont('helvetica', 'bold')
  doc.text(item.author, pageW / 2, sy + 5, { align: 'center' })
  doc.setFont('helvetica', 'normal')
  doc.text(`${item.role} — Matrícula n.º ${item.reg}`, pageW / 2, sy + 9.5, { align: 'center' })
  addFooter(pageNum)

  return doc.output('blob')
}

export async function exportReportPdf(item: UgmQueueItem, logoUrl: string) {
  const blob = await buildPdfBlob(item, logoUrl)
  downloadBlob(blob, `UGM_${item.ugmNumber}_${item.ugmYear}.pdf`)
}

// ============================================================================
// 3. PNG — RENDERS ALL PAGES (PAGE 1 + ALL MAPS + HISTORICAL + CHART + OBS)
// ============================================================================
function drawWrappedCanvasText(
  ctx: CanvasRenderingContext2D,
  text: string,
  x: number,
  y: number,
  maxW: number,
  lineH: number
): number {
  const paragraphs = text.split('\n')
  let cy = y
  for (const para of paragraphs) {
    const words = para.split(' ')
    let line = ''
    for (const word of words) {
      const test = line ? `${line} ${word}` : word
      if (ctx.measureText(test).width > maxW && line) {
        ctx.fillText(line, x, cy)
        line = word
        cy += lineH
      } else {
        line = test
      }
    }
    if (line) {
      ctx.fillText(line, x, cy)
      cy += lineH
    }
  }
  return cy
}

export async function buildAllReportPngPages(
  item: UgmQueueItem,
  logoUrl: string
): Promise<Array<{ filename: string; blob: Blob }>> {
  const pages: Array<{ filename: string; blob: Blob }> = []
  const W = 1920
  const H = 1358
  const m = 48
  const w = W - 2 * m
  const h = H - 2 * m - 26

  const makePageCanvas = () => {
    const c = document.createElement('canvas')
    c.width = W
    c.height = H
    const ctx = c.getContext('2d')!
    ctx.fillStyle = '#FFFFFF'
    ctx.fillRect(0, 0, W, H)
    ctx.strokeStyle = '#0F172A'
    ctx.lineWidth = 2.5
    ctx.strokeRect(m, m, w, h)
    return { c, ctx }
  }

  const drawFooter = (ctx: CanvasRenderingContext2D, pageNum: number) => {
    ctx.textAlign = 'center'
    ctx.fillStyle = '#475569'
    ctx.font = '18px Arial, sans-serif'
    ctx.fillText(`Relatório UGM nº ${item.ugmNumber}/${item.ugmYear} – Pág. ${pageNum}`, W / 2, H - 20)
    ctx.textAlign = 'left'
  }

  // ===== PAGE 1: FICHA SÍNTESE =====
  {
    const { c, ctx } = makePageCanvas()
    const headerH = 160
    ctx.fillStyle = '#BDD7EE'
    ctx.fillRect(m, m, w, headerH)
    ctx.strokeStyle = '#0F172A'
    ctx.beginPath()
    ctx.moveTo(m, m + 112)
    ctx.lineTo(m + w, m + 112)
    ctx.moveTo(m, m + headerH)
    ctx.lineTo(m + w, m + headerH)
    ctx.moveTo(m + w - 340, m)
    ctx.lineTo(m + w - 340, m + 112)
    ctx.stroke()

    const logoImg = await loadHtmlImage(logoUrl)
    if (logoImg) ctx.drawImage(logoImg, m + 16, m + 16, 210, 80)

    ctx.fillStyle = '#0F172A'
    ctx.font = '20px Arial, sans-serif'
    ctx.fillText('Secretaria de Estado de Proteção da Ordem Urbanística do Distrito Federal', m + 250, m + 36)
    ctx.fillText('Unidade de Geoprocessamento e Monitoramento – UGMON', m + 250, m + 64)
    ctx.font = 'bold 24px Arial, sans-serif'
    ctx.fillText(
      `RELATÓRIO DE CARACTERIZAÇÃO DE ÁREA DE FISCALIZAÇÃO N.º UGM ${item.ugmNumber}/${item.ugmYear}`,
      m + 250,
      m + 98
    )

    ctx.textAlign = 'center'
    ctx.font = 'bold 21px Arial, sans-serif'
    ctx.fillText(item.date, m + w - 170, m + 46)
    ctx.fillText(item.seiProcess, m + w - 170, m + 88)

    ctx.textAlign = 'left'
    ctx.font = 'bold 21px Arial, sans-serif'
    ctx.fillText(`Endereço: ${item.address}`, m + 18, m + 144)

    const splitX = m + Math.round(w * 0.58)
    ctx.beginPath()
    ctx.moveTo(splitX, m + headerH)
    ctx.lineTo(splitX, m + h)
    ctx.stroke()

    ctx.font = 'bold 22px Arial, sans-serif'
    ctx.fillStyle = '#BDD7EE'
    ctx.fillRect(m + 8, m + headerH + 14, splitX - m - 16, 34)
    ctx.fillStyle = '#0F172A'
    ctx.fillText('MAPA 1: SITUAÇÃO', m + 18, m + headerH + 38)

    const mapImg = await loadHtmlImage(item.situationMapDataUrl)
    if (mapImg) ctx.drawImage(mapImg, m + 18, m + headerH + 54, splitX - m - 36, 760)

    ctx.fillStyle = '#0F172A'
    ctx.font = '20px Arial, sans-serif'
    ctx.fillText(
      `Área de Monitoramento: ${item.metrics.areaHa > 0 ? item.metrics.areaHa.toFixed(2).replace('.', ',') + ' ha' : 'Ponto'}`,
      m + 18,
      m + headerH + 860
    )
    ctx.fillText(`Coordenadas: ${item.metrics.coordsText}`, m + 18, m + headerH + 896)

    const rightW = m + w - splitX - 36
    let ry = m + headerH + 38
    const sections = [
      { title: 'SITUAÇÃO FUNDIÁRIA:', list: item.interferences.filter((i) => i.group === 'fundiaria' && i.selected) },
      { title: 'SITUAÇÃO URBANÍSTICA:', list: item.interferences.filter((i) => i.group === 'urbanistica' && i.selected) },
      { title: 'SITUAÇÃO AMBIENTAL:', list: item.interferences.filter((i) => i.group === 'ambiental' && i.selected) },
    ]
    for (const sec of sections) {
      ctx.fillStyle = '#0F3D5E'
      ctx.font = 'bold 20px Arial, sans-serif'
      ctx.fillText(sec.title, splitX + 18, ry)
      ry += 28
      ctx.fillStyle = '#0F172A'
      ctx.font = '18px Arial, sans-serif'
      const lines = sec.list.length ? sec.list.map((i) => `• ${i.findingText}`) : ['• Sem interferência selecionada.']
      for (const l of lines) {
        if (ry > m + h - 250) break
        ry = drawWrappedCanvasText(ctx, l, splitX + 18, ry, rightW, 24) + 4
      }
      ry += 12
    }

    // Mini Occupancy Table on Page 1 PNG
    if (item.occupancy.length > 0 && ry < m + h - 130) {
      ctx.fillStyle = '#0F3D5E'
      ctx.font = 'bold 19px Arial, sans-serif'
      ctx.fillText('PERFIL DA OCUPAÇÃO (Google Earth Pro):', splitX + 18, ry)
      ry += 14
      const colW = rightW / 4
      ctx.fillStyle = '#00897B'
      ctx.fillRect(splitX + 18, ry, rightW, 30)
      ctx.fillStyle = '#FFFFFF'
      ctx.font = 'bold 16px Arial, sans-serif'
      ctx.textAlign = 'center'
      ;['Ano', 'Novas', 'Remov.', 'Total'].forEach((hdr, i) => {
        ctx.fillText(hdr, splitX + 18 + colW * i + colW / 2, ry + 21)
      })
      ry += 30
      ctx.font = '16px Arial, sans-serif'
      for (const row of item.occupancy.slice(0, 6)) {
        if (ry + 28 > m + h - 10) break
        ctx.strokeStyle = '#94A3B8'
        ctx.lineWidth = 1
        ctx.strokeRect(splitX + 18, ry, rightW, 26)
        ctx.fillStyle = '#0F172A'
        ;[row.year, row.added, row.removed, row.total].forEach((val, i) => {
          ctx.fillText(String(val), splitX + 18 + colW * i + colW / 2, ry + 19)
        })
        ry += 26
      }
      ctx.textAlign = 'left'
    }

    drawFooter(ctx, 1)
    pages.push({
      filename: `Pag01_Situacao.png`,
      blob: await canvasToPngBlob(c),
    })
  }

  let pageNum = 1
  const pad2 = (n: number) => String(n).padStart(2, '0')

  // ===== INTERFERENCE MAP PAGES =====
  const selectedAll = sortInterferencesOfficial(item.interferences.filter((i) => i.selected))
  for (let i = 0; i < selectedAll.length; i++) {
    const inf = selectedAll[i]
    pageNum++
    const { c, ctx } = makePageCanvas()
    ctx.fillStyle = '#BDD7EE'
    ctx.fillRect(m, m, w, 64)
    ctx.strokeRect(m, m, w, 64)
    ctx.fillStyle = '#0F172A'
    ctx.font = 'bold 23px Arial, sans-serif'
    ctx.fillText(`MAPA ${i + 2} - ${groupHeaderLabel(inf.group)}: ${inf.findingText}`.slice(0, 120), m + 18, m + 41)

    const img = await loadHtmlImage(inf.mapImageDataUrl)
    if (img) ctx.drawImage(img, m + 28, m + 82, w - 56, h - 144)

    ctx.textAlign = 'center'
    ctx.font = '19px Arial, sans-serif'
    ctx.fillText(`Fonte: ${inf.source}. Acessado em ${item.date}`, W / 2, m + h - 22)
    drawFooter(ctx, pageNum)
    pages.push({
      filename: `Pag${pad2(pageNum)}_Mapa${i + 2}_${inf.group}.png`,
      blob: await canvasToPngBlob(c),
    })
  }

  // ===== HISTORICAL GOOGLE EARTH PRO PAGES (with Total / +Novas / -Removidas) =====
  const sortedHist = getSortedHistImages(item)
  for (let i = 0; i < sortedHist.length; i++) {
    const hi = sortedHist[i]
    pageNum++
    const { c, ctx } = makePageCanvas()
    ctx.fillStyle = '#BDD7EE'
    ctx.fillRect(m, m, w, 64)
    ctx.strokeRect(m, m, w, 64)
    ctx.fillStyle = '#0F172A'
    ctx.font = 'bold 22px Arial, sans-serif'
    ctx.fillText(formatHistBanner(item, hi.year, i), m + 18, m + 41)

    const img = await loadHtmlImage(hi.annotatedDataUrl || hi.dataUrl)
    if (img) {
      const maxW = w - 80
      const maxH = h - 110
      const ratio = Math.min(maxW / img.width, maxH / img.height)
      const dw = img.width * ratio
      const dh = img.height * ratio
      ctx.drawImage(img, (W - dw) / 2, m + 82 + (maxH - dh) / 2, dw, dh)
    }
    drawFooter(ctx, pageNum)
    pages.push({
      filename: `Pag${pad2(pageNum)}_Historico_${hi.year}.png`,
      blob: await canvasToPngBlob(c),
    })
  }

  // ===== FINAL OBSERVATIONS PAGE (Summary Table + Occupancy Table + 3-Series Grouped Chart + Signature) =====
  {
    pageNum++
    const { c, ctx } = makePageCanvas()
    ctx.fillStyle = '#BDD7EE'
    ctx.fillRect(m, m, w, 64)
    ctx.strokeRect(m, m, w, 64)
    ctx.fillStyle = '#0F172A'
    ctx.font = 'bold 24px Arial, sans-serif'
    ctx.fillText('OBSERVAÇÕES:', m + 18, m + 42)

    let oy = m + 100
    ctx.font = '19px Arial, sans-serif'
    oy = drawWrappedCanvasText(ctx, item.introText, m + 28, oy, w - 56, 26) + 16

    // Summary Table
    const sumSecs = [
      { title: 'Situação Fundiária', list: item.interferences.filter((i) => i.group === 'fundiaria' && i.selected) },
      { title: 'Situação Urbanística', list: item.interferences.filter((i) => i.group === 'urbanistica' && i.selected) },
      { title: 'Situação Ambiental', list: item.interferences.filter((i) => i.group === 'ambiental' && i.selected) },
    ]
    for (const sec of sumSecs) {
      const txt = sec.list.length ? sec.list.map((i) => `• ${i.findingText}`).join('   ') : '• Sem interferência selecionada.'
      ctx.fillStyle = '#E8F1F8'
      ctx.fillRect(m + 28, oy, 290, 56)
      ctx.strokeStyle = '#334155'
      ctx.lineWidth = 1.2
      ctx.strokeRect(m + 28, oy, 290, 56)
      ctx.strokeRect(m + 318, oy, w - 346, 56)
      ctx.fillStyle = '#0F3D5E'
      ctx.font = 'bold 17px Arial, sans-serif'
      ctx.fillText(sec.title, m + 40, oy + 34)
      ctx.fillStyle = '#0F172A'
      ctx.font = '15px Arial, sans-serif'
      drawWrappedCanvasText(ctx, txt.slice(0, 260), m + 330, oy + 22, w - 370, 19)
      oy += 56
    }

    oy += 22
    const occLeftW = Math.round((w - 56) * 0.36)
    const chartRightW = w - 56 - occLeftW - 24
    const blockY = oy

    // Occupancy Table on Left
    if (item.occupancy.length > 0) {
      const colW = occLeftW / 4
      ctx.fillStyle = '#00897B'
      ctx.fillRect(m + 28, oy, occLeftW, 34)
      ctx.fillStyle = '#FFFFFF'
      ctx.font = 'bold 16px Arial, sans-serif'
      ctx.textAlign = 'center'
      ;['Ano', 'Novas', 'Remov.', 'Total'].forEach((hdr, i) => {
        ctx.fillText(hdr, m + 28 + colW * i + colW / 2, oy + 23)
      })
      oy += 34
      ctx.font = '16px Arial, sans-serif'
      for (const row of item.occupancy.slice(0, 8)) {
        ctx.strokeStyle = '#94A3B8'
        ctx.strokeRect(m + 28, oy, occLeftW, 30)
        ctx.fillStyle = '#0F172A'
        ;[row.year, row.added, row.removed, row.total].forEach((val, i) => {
          ctx.fillText(String(val), m + 28 + colW * i + colW / 2, oy + 21)
        })
        oy += 30
      }
      ctx.textAlign = 'left'
    }

    // 3-Series Grouped Chart on Right
    const chartUrl = renderOccupancyChartDataUrl(item)
    const chartImg = await loadHtmlImage(chartUrl)
    if (chartImg) {
      ctx.drawImage(chartImg, m + 28 + occLeftW + 24, blockY, chartRightW, 430)
    }

    const afterY = Math.max(oy + 24, blockY + 448)
    ctx.fillStyle = '#0F172A'
    ctx.font = '18px Arial, sans-serif'
    drawWrappedCanvasText(ctx, item.conclusionText, m + 28, Math.min(afterY, m + h - 220), w - 56, 25)

    ctx.textAlign = 'center'
    const sy = m + h - 135
    ctx.font = '19px Arial, sans-serif'
    ctx.fillText(`Em ${item.date}`, W / 2, sy)
    ctx.font = 'bold 21px Arial, sans-serif'
    ctx.fillText(item.author, W / 2, sy + 36)
    ctx.font = '18px Arial, sans-serif'
    ctx.fillText(`${item.role} — Matrícula n.º ${item.reg}`, W / 2, sy + 66)

    drawFooter(ctx, pageNum)
    pages.push({
      filename: `Pag${pad2(pageNum)}_Observacoes.png`,
      blob: await canvasToPngBlob(c),
    })
  }

  return pages
}

export async function exportReportPng(item: UgmQueueItem, logoUrl: string) {
  const pages = await buildAllReportPngPages(item, logoUrl)
  if (pages.length === 1) {
    downloadBlob(pages[0].blob, `UGM_${item.ugmNumber}_${item.ugmYear}_Pag01.png`)
    return
  }
  const pngZip = new JSZip()
  pages.forEach((p) => pngZip.file(p.filename, p.blob))
  const out = await pngZip.generateAsync({ type: 'blob' })
  downloadBlob(out, `UGM_${item.ugmNumber}_${item.ugmYear}_Todas_Paginas_PNG.zip`)
}

// ============================================================================
// 4. LOTE ZIP — INCLUDES DOCX + PDF + ALL PNG PAGES FOR EVERY ITEM IN QUEUE
// ============================================================================
export async function exportBatchDocxZip(
  items: UgmQueueItem[],
  logoUrl: string,
  onProgress?: (msg: string) => void
) {
  const batchZip = new JSZip()
  for (let i = 0; i < items.length; i++) {
    const item = items[i]
    const folder = `UGM_${item.ugmNumber}_${item.ugmYear}`
    onProgress?.(`Empacotando ${folder} (${i + 1}/${items.length}): Word, PDF e PNGs...`)

    const [docxBlob, pdfBlob, pngPages] = await Promise.all([
      buildDocxBlob(item, logoUrl),
      buildPdfBlob(item, logoUrl),
      buildAllReportPngPages(item, logoUrl),
    ])

    batchZip.file(`${folder}/${folder}.docx`, docxBlob)
    batchZip.file(`${folder}/${folder}.pdf`, pdfBlob)
    pngPages.forEach((pg) => {
      batchZip.file(`${folder}/PNG/${pg.filename}`, pg.blob)
    })
  }
  const out = await batchZip.generateAsync({ type: 'blob' })
  downloadBlob(out, `Lote_Completo_UGM_DF_Legal_${new Date().toISOString().slice(0, 10)}.zip`)
}
