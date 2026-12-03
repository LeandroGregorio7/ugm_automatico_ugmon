import JSZip from 'jszip'
import { jsPDF } from 'jspdf'
import { sortInterferencesOfficial, type UgmQueueItem } from '@/types/ugm'

function xmlEsc(str: string | number): string {
  return String(str ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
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
  canvas.width = 1100
  canvas.height = 520
  const ctx = canvas.getContext('2d')
  if (!ctx) return ''

  ctx.fillStyle = '#FFFFFF'
  ctx.fillRect(0, 0, canvas.width, canvas.height)

  ctx.fillStyle = '#0F3D5E'
  ctx.font = 'bold 26px Arial, sans-serif'
  ctx.textAlign = 'center'
  ctx.fillText('Evolução do Número de Edificações Detectadas por Ano', canvas.width / 2, 46)

  const rows = item.occupancy
  if (rows.length === 0) return canvas.toDataURL('image/png')

  const padL = 80
  const padR = 40
  const padT = 80
  const padB = 75
  const plotW = canvas.width - padL - padR
  const plotH = canvas.height - padT - padB
  const maxVal = Math.max(1, ...rows.map((r) => r.total))
  const colors = ['#440154', '#482878', '#3e4989', '#31688e', '#26828e', '#35b779', '#6ece58', '#d99b26']

  // Horizontal grid lines
  ctx.strokeStyle = '#E2E8F0'
  ctx.lineWidth = 1
  ctx.fillStyle = '#475569'
  ctx.font = '14px Arial, sans-serif'
  ctx.textAlign = 'right'
  for (let s = 0; s <= 4; s++) {
    const val = Math.round((maxVal * s) / 4)
    const y = padT + plotH - (plotH * s) / 4
    ctx.beginPath()
    ctx.moveTo(padL, y)
    ctx.lineTo(padL + plotW, y)
    ctx.stroke()
    ctx.fillText(String(val), padL - 10, y + 5)
  }

  // Bars
  const slotW = plotW / rows.length
  const barW = Math.min(82, slotW * 0.62)
  rows.forEach((row, i) => {
    const h = (row.total / maxVal) * plotH
    const x = padL + i * slotW + (slotW - barW) / 2
    const y = padT + plotH - h
    ctx.fillStyle = colors[i % colors.length]
    ctx.fillRect(x, y, barW, h)

    ctx.fillStyle = '#0F172A'
    ctx.font = 'bold 16px Arial, sans-serif'
    ctx.textAlign = 'center'
    ctx.fillText(String(row.total), x + barW / 2, y - 8)

    ctx.fillStyle = '#334155'
    ctx.font = '15px Arial, sans-serif'
    ctx.fillText(String(row.year), x + barW / 2, padT + plotH + 26)
  })

  // Axes
  ctx.strokeStyle = '#64748B'
  ctx.lineWidth = 1.5
  ctx.beginPath()
  ctx.moveTo(padL, padT)
  ctx.lineTo(padL, padT + plotH)
  ctx.lineTo(padL + plotW, padT + plotH)
  ctx.stroke()

  return canvas.toDataURL('image/png')
}

export async function buildDocxBlob(item: UgmQueueItem, logoUrl: string): Promise<Blob> {
  const zip = new JSZip()
  const media: Array<{ filename: string; b64: string }> = []
  const rels: string[] = []
  let rIdCounter = 1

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

  const imgParagraph = (rId: string | null, cx = 5400000, cy = 3200000) => {
    if (!rId) return ''
    return `<w:p><w:pPr><w:jc w:val="center"/></w:pPr><w:r><w:drawing><wp:inline distT="0" distB="0" distL="0" distR="0"><wp:extent cx="${cx}" cy="${cy}"/><wp:docPr id="1" name="Picture"/><a:graphic xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main"><a:graphicData uri="http://schemas.openxmlformats.org/drawingml/2006/picture"><pic:pic xmlns:pic="http://schemas.openxmlformats.org/drawingml/2006/picture"><pic:nvPicPr><pic:cNvPr id="0" name="img"/><pic:cNvPicPr/></pic:nvPicPr><pic:blipFill><a:blip r:embed="${rId}"/><a:stretch><a:fillRect/></a:stretch></pic:blipFill><pic:spPr><a:xfrm><a:off x="0" y="0"/><a:ext cx="${cx}" cy="${cy}"/></a:xfrm><a:prstGeom prst="rect"><a:avLst/></a:prstGeom></pic:spPr></pic:pic></a:graphicData></a:graphic></wp:inline></w:drawing></w:r></w:p>`
  }

  const p = (text: string | number, bold = false, size = 20, center = false) =>
    `<w:p>${center ? '<w:pPr><w:jc w:val="center"/></w:pPr>' : ''}<w:r><w:rPr>${bold ? '<w:b/>' : ''}<w:sz w:val="${size}"/></w:rPr><w:t xml:space="preserve">${xmlEsc(text)}</w:t></w:r></w:p>`

  const fundList = item.interferences.filter((i) => i.group === 'fundiaria' && i.selected)
  const urbList = item.interferences.filter((i) => i.group === 'urbanistica' && i.selected)
  const ambList = item.interferences.filter((i) => i.group === 'ambiental' && i.selected)
  const otherList = item.interferences.filter((i) => i.group === 'outras' && i.selected)
  const selectedAll = sortInterferencesOfficial(item.interferences.filter((i) => i.selected))

  const mapPagesXml = selectedAll
    .map((inf, idx) => {
      const rid = addImage(inf.mapImageDataUrl, 'jpeg')
      const grpLabel =
        inf.group === 'fundiaria'
          ? 'SITUAÇÃO FUNDIÁRIA'
          : inf.group === 'urbanistica'
          ? 'SITUAÇÃO URBANÍSTICA'
          : inf.group === 'ambiental'
          ? 'SITUAÇÃO AMBIENTAL'
          : 'OUTRA CAMADA'
      return (
        `<w:p><w:r><w:br w:type="page"/></w:r></w:p>` +
        p(`MAPA ${idx + 2} - ${grpLabel}: ${inf.findingText}`, true, 22) +
        imgParagraph(rid, 5800000, 3550000) +
        p(`Fonte: ${inf.source}. Acessado em ${item.date}`, false, 18, true)
      )
    })
    .join('')

  const histPagesXml = item.histImages
    .map((h, idx) => {
      const imgSrc = h.annotatedDataUrl || h.dataUrl
      const ext = imgSrc.includes('image/png') ? 'png' : 'jpeg'
      const rid = addImage(imgSrc, ext)
      return (
        `<w:p><w:r><w:br w:type="page"/></w:r></w:p>` +
        p(`MAPA HISTÓRICO ${idx + 1} — IMAGEM DE SATÉLITE (Google Earth Pro) ANO: ${h.year}`, true, 22) +
        imgParagraph(rid, 5600000, 3550000)
      )
    })
    .join('')

  const occRows = item.occupancy
    .map(
      (r) =>
        `<w:tr><w:tc>${p(r.year, false, 18, true)}</w:tc><w:tc>${p(r.added, false, 18, true)}</w:tc><w:tc>${p(r.removed, false, 18, true)}</w:tc><w:tc>${p(r.total, true, 18, true)}</w:tc></w:tr>`
    )
    .join('')

  const docXml = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
  <w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"
              xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"
              xmlns:wp="http://schemas.openxmlformats.org/drawingml/2006/wordprocessingDrawing">
    <w:body>
      ${imgParagraph(logoRid, 1400000, 520000)}
      ${p('Secretaria de Estado de Proteção da Ordem Urbanística do Distrito Federal', false, 18, true)}
      ${p('Unidade de Geoprocessamento e Monitoramento – UGMON', false, 18, true)}
      ${p(`RELATÓRIO DE CARACTERIZAÇÃO DE ÁREA DE FISCALIZAÇÃO N.º UGM ${item.ugmNumber}/${item.ugmYear}`, true, 22, true)}
      ${p(`Data: ${item.date}  |  Processo SEI: ${item.seiProcess}`, true, 18, true)}
      ${p(`Endereço: ${item.address}`, true, 20)}
      ${p('MAPA 1: SITUAÇÃO', true, 20)}
      ${imgParagraph(sitRid, 5400000, 3300000)}
      ${p(`Área de Monitoramento: ${item.metrics.areaHa > 0 ? item.metrics.areaHa.toFixed(2) + ' ha' : 'Ponto'} | Coordenadas: ${item.metrics.coordsText}`, false, 18)}
      ${p('SITUAÇÃO FUNDIÁRIA:', true, 20)}
      ${(fundList.length ? fundList : [{ findingText: 'Nenhuma interferência selecionada.' }]).map((i) => p(`• ${i.findingText}`, false, 18)).join('')}
      ${p('SITUAÇÃO URBANÍSTICA:', true, 20)}
      ${(urbList.length ? urbList : [{ findingText: 'Nenhuma interferência selecionada.' }]).map((i) => p(`• ${i.findingText}`, false, 18)).join('')}
      ${p('SITUAÇÃO AMBIENTAL:', true, 20)}
      ${(ambList.length ? ambList : [{ findingText: 'Nenhuma interferência selecionada.' }]).map((i) => p(`• ${i.findingText}`, false, 18)).join('')}
      ${otherList.length ? p('OUTRAS INTERFERÊNCIAS:', true, 20) + otherList.map((i) => p(`• ${i.findingText}`, false, 18)).join('') : ''}
      ${p('PERFIL DA OCUPAÇÃO (Google Earth Pro):', true, 20)}
      <w:tbl>
        <w:tblPr><w:tblBorders><w:top w:val="single" w:sz="4"/><w:left w:val="single" w:sz="4"/><w:bottom w:val="single" w:sz="4"/><w:right w:val="single" w:sz="4"/><w:insideH w:val="single" w:sz="4"/><w:insideV w:val="single" w:sz="4"/></w:tblBorders></w:tblPr>
        <w:tr><w:tc>${p('Ano', true, 18, true)}</w:tc><w:tc>${p('Construções Novas', true, 18, true)}</w:tc><w:tc>${p('Construções Removidas', true, 18, true)}</w:tc><w:tc>${p('Total Existente', true, 18, true)}</w:tc></w:tr>
        ${occRows}
      </w:tbl>
      ${mapPagesXml}
      ${histPagesXml}
      <w:p><w:r><w:br w:type="page"/></w:r></w:p>
      ${p('EVOLUÇÃO DO NÚMERO DE EDIFICAÇÕES DETECTADAS POR ANO', true, 22, true)}
      ${imgParagraph(chartRid, 5600000, 2700000)}
      <w:p><w:r><w:br w:type="page"/></w:r></w:p>
      ${p('OBSERVAÇÕES:', true, 22)}
      ${p(item.introText, false, 20)}
      ${p(item.conclusionText, false, 20)}
      ${p(`Em ${item.date}`, false, 20, true)}
      ${p(item.author, true, 20, true)}
      ${p(item.role, false, 18, true)}
      ${p(`Matrícula n.º ${item.reg}`, false, 18, true)}
      <w:sectPr><w:pgSz w:w="16838" w:h="11906" w:orient="landscape"/></w:sectPr>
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

/**
 * Native jsPDF generator (zero html2canvas — avoids Tailwind v4 oklch() crash completely).
 */
export async function exportReportPdf(item: UgmQueueItem, logoUrl: string) {
  const doc = new jsPDF({ orientation: 'landscape', unit: 'mm', format: 'a4' })
  const pageW = doc.internal.pageSize.getWidth() // 297mm
  const pageH = doc.internal.pageSize.getHeight() // 210mm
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

  // ===== PAGE 1: FICHA SÍNTESE =====
  doc.setDrawColor(15, 23, 42)
  doc.setLineWidth(0.35)
  doc.rect(m, m, pageW - 2 * m, pageH - 2 * m - 4)

  // Header box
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

  doc.setFontSize(9)
  doc.text(`Endereço: ${item.address}`, m + 3, m + 22.8, { maxWidth: pageW - 2 * m - 6 })

  // Split left (58%) / right (42%)
  const splitX = m + (pageW - 2 * m) * 0.58
  doc.line(splitX, m + 25, splitX, pageH - m - 4)

  // Left: MAPA 1
  doc.setFont('helvetica', 'bold')
  doc.setFontSize(9.5)
  doc.text('MAPA 1: SITUAÇÃO', m + 3, m + 31)

  if (item.situationMapDataUrl) {
    try {
      doc.addImage(item.situationMapDataUrl, 'JPEG', m + 3, m + 34, splitX - m - 6, 118)
    } catch {
      // ignore
    }
  } else {
    doc.setFont('helvetica', 'italic')
    doc.setFontSize(9)
    doc.text('Mapa 1 não capturado.', m + 50, m + 90)
  }

  doc.setFont('helvetica', 'normal')
  doc.setFontSize(8.5)
  doc.text(
    `Área de Monitoramento: ${item.metrics.areaHa > 0 ? item.metrics.areaHa.toFixed(2).replace('.', ',') + ' ha' : 'Ponto'}`,
    m + 3,
    m + 159
  )
  doc.text(`Coordenadas: ${item.metrics.coordsText}`, m + 3, m + 165)

  // Right: Interferences + Occupancy Table
  const rightW = pageW - m - splitX - 6
  let ry = m + 31
  const sections = [
    { title: 'SITUAÇÃO FUNDIÁRIA:', list: item.interferences.filter((i) => i.group === 'fundiaria' && i.selected) },
    { title: 'SITUAÇÃO URBANÍSTICA:', list: item.interferences.filter((i) => i.group === 'urbanistica' && i.selected) },
    { title: 'SITUAÇÃO AMBIENTAL:', list: item.interferences.filter((i) => i.group === 'ambiental' && i.selected) },
  ]

  for (const sec of sections) {
    doc.setFont('helvetica', 'bold')
    doc.setFontSize(8.5)
    doc.setTextColor(15, 61, 94)
    doc.text(sec.title, splitX + 3, ry)
    ry += 4.2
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

  // Mini occupancy table on Page 1
  if (item.occupancy.length > 0 && ry < pageH - 36) {
    doc.setFont('helvetica', 'bold')
    doc.setFontSize(8)
    doc.setTextColor(15, 61, 94)
    doc.text('PERFIL DA OCUPAÇÃO (Google Earth Pro):', splitX + 3, ry)
    ry += 3.5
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

  // ===== PAGES 2..N: INTERFERENCE MAPS =====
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
    const grp =
      inf.group === 'fundiaria'
        ? 'SITUAÇÃO FUNDIÁRIA'
        : inf.group === 'urbanistica'
        ? 'SITUAÇÃO URBANÍSTICA'
        : inf.group === 'ambiental'
        ? 'SITUAÇÃO AMBIENTAL'
        : 'OUTRA CAMADA'
    doc.text(`MAPA ${i + 2} - ${grp}: ${inf.findingText}`, m + 3, m + 7, { maxWidth: pageW - 2 * m - 6 })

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

  // ===== HISTORICAL GOOGLE EARTH PRO PRINTS =====
  for (let i = 0; i < item.histImages.length; i++) {
    const h = item.histImages[i]
    doc.addPage()
    pageNum++
    doc.setDrawColor(15, 23, 42)
    doc.rect(m, m, pageW - 2 * m, pageH - 2 * m - 4)
    doc.setFillColor(189, 215, 238)
    doc.rect(m, m, pageW - 2 * m, 11, 'FD')
    doc.setFont('helvetica', 'bold')
    doc.setFontSize(10)
    doc.setTextColor(15, 23, 42)
    doc.text(`IMAGEM DE SATÉLITE (Google Earth Pro) — ANO: ${h.year}`, m + 3, m + 7)
    try {
      const imgSrc = h.annotatedDataUrl || h.dataUrl
      const fmt = imgSrc.includes('image/png') ? 'PNG' : 'JPEG'
      doc.addImage(imgSrc, fmt, m + 15, m + 15, pageW - 2 * m - 30, 158)
    } catch {
      // ignore
    }
    addFooter(pageNum)
  }

  // ===== OCCUPANCY CHART PAGE =====
  const chartUrl = renderOccupancyChartDataUrl(item)
  if (chartUrl) {
    doc.addPage()
    pageNum++
    doc.setDrawColor(15, 23, 42)
    doc.rect(m, m, pageW - 2 * m, pageH - 2 * m - 4)
    doc.addImage(chartUrl, 'PNG', m + 18, m + 22, pageW - 2 * m - 36, 130)
    addFooter(pageNum)
  }

  // ===== FINAL PAGE: OBSERVAÇÕES & ASSINATURA =====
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

  let oy = m + 18
  doc.setFont('helvetica', 'normal')
  doc.setFontSize(9.5)
  const introLines = doc.splitTextToSize(item.introText, pageW - 2 * m - 10)
  doc.text(introLines, m + 5, oy)
  oy += introLines.length * 4.8 + 6

  const concLines = doc.splitTextToSize(item.conclusionText, pageW - 2 * m - 10)
  doc.text(concLines, m + 5, oy)

  // Signature
  const sy = pageH - 42
  doc.setFont('helvetica', 'normal')
  doc.text(`Em ${item.date}`, pageW / 2, sy, { align: 'center' })
  doc.setFont('helvetica', 'bold')
  doc.text(item.author, pageW / 2, sy + 9, { align: 'center' })
  doc.setFont('helvetica', 'normal')
  doc.text(item.role, pageW / 2, sy + 14.5, { align: 'center' })
  doc.text(`Matrícula n.º ${item.reg}`, pageW / 2, sy + 20, { align: 'center' })
  addFooter(pageNum)

  doc.save(`UGM_${item.ugmNumber}_${item.ugmYear}.pdf`)
}

/**
 * Native HTML5 Canvas PNG export of Page 1 (zero html2canvas / oklch issues).
 */
export async function exportReportPng(item: UgmQueueItem, logoUrl: string) {
  const canvas = document.createElement('canvas')
  canvas.width = 1920
  canvas.height = 1358
  const ctx = canvas.getContext('2d')
  if (!ctx) return

  ctx.fillStyle = '#FFFFFF'
  ctx.fillRect(0, 0, canvas.width, canvas.height)

  const m = 48
  const w = canvas.width - 2 * m
  const h = canvas.height - 2 * m - 26

  ctx.strokeStyle = '#0F172A'
  ctx.lineWidth = 2.5
  ctx.strokeRect(m, m, w, h)

  // Header lines
  const headerH = 160
  ctx.beginPath()
  ctx.moveTo(m, m + 112)
  ctx.lineTo(m + w, m + 112)
  ctx.moveTo(m, m + headerH)
  ctx.lineTo(m + w, m + headerH)
  ctx.moveTo(m + w - 340, m)
  ctx.lineTo(m + w - 340, m + 112)
  ctx.stroke()

  const logoImg = await loadHtmlImage(logoUrl)
  if (logoImg) {
    ctx.drawImage(logoImg, m + 16, m + 16, 210, 80)
  }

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

  // Left: Map 1
  ctx.font = 'bold 22px Arial, sans-serif'
  ctx.fillText('MAPA 1: SITUAÇÃO', m + 18, m + headerH + 38)

  const mapImg = await loadHtmlImage(item.situationMapDataUrl)
  if (mapImg) {
    ctx.drawImage(mapImg, m + 18, m + headerH + 54, splitX - m - 36, 760)
  } else {
    ctx.fillStyle = '#F1F5F9'
    ctx.fillRect(m + 18, m + headerH + 54, splitX - m - 36, 760)
  }

  ctx.fillStyle = '#0F172A'
  ctx.font = '20px Arial, sans-serif'
  ctx.fillText(
    `Área de Monitoramento: ${item.metrics.areaHa > 0 ? item.metrics.areaHa.toFixed(2).replace('.', ',') + ' ha' : 'Ponto'}`,
    m + 18,
    m + headerH + 860
  )
  ctx.fillText(`Coordenadas: ${item.metrics.coordsText}`, m + 18, m + headerH + 896)

  // Right column wrapped text helper
  const drawWrapped = (text: string, x: number, y: number, maxW: number, lineH: number) => {
    const words = text.split(' ')
    let line = ''
    let cy = y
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
    return cy
  }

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
      ry = drawWrapped(l, splitX + 18, ry, rightW, 24) + 6
    }
    ry += 14
  }

  ctx.textAlign = 'center'
  ctx.fillStyle = '#475569'
  ctx.font = '18px Arial, sans-serif'
  ctx.fillText(`Relatório UGM nº ${item.ugmNumber}/${item.ugmYear} – Pág. 1`, canvas.width / 2, canvas.height - 20)

  canvas.toBlob((blob) => {
    if (blob) downloadBlob(blob, `UGM_${item.ugmNumber}_${item.ugmYear}_Pag1.png`)
  }, 'image/png')
}

export async function exportBatchDocxZip(items: UgmQueueItem[], logoUrl: string) {
  const batchZip = new JSZip()
  for (const item of items) {
    const blob = await buildDocxBlob(item, logoUrl)
    batchZip.file(`UGM_${item.ugmNumber}_${item.ugmYear}.docx`, blob)
  }
  const out = await batchZip.generateAsync({ type: 'blob' })
  downloadBlob(out, `Lote_UGM_DF_Legal_${new Date().toISOString().slice(0, 10)}.zip`)
}
