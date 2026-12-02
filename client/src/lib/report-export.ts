import JSZip from 'jszip'
import html2canvas from 'html2canvas'
import { jsPDF } from 'jspdf'
import type { UgmQueueItem } from '@/types/ugm'

function xmlEsc(str: string | number): string {
  return String(str ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
}

async function fetchImageAsDataUrl(url: string): Promise<string> {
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

export function downloadBlob(blob: Blob, filename: string) {
  const url = URL.createObjectURL(blob)
  const a = document.createElement('a')
  a.href = url
  a.download = filename
  document.body.appendChild(a)
  a.click()
  a.remove()
  setTimeout(() => URL.revokeObjectURL(url), 1000)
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

  const logoDataUrl = logoUrl.startsWith('data:') ? logoUrl : await fetchImageAsDataUrl(logoUrl)
  const logoRid = addImage(logoDataUrl, 'jpeg')
  const sitRid = addImage(item.situationMapDataUrl, 'jpeg')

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
  const selectedAll = item.interferences.filter((i) => i.selected)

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
      const rid = addImage(h.dataUrl, 'jpeg')
      return (
        `<w:p><w:r><w:br w:type="page"/></w:r></w:p>` +
        p(`MAPA HISTÓRICO ${idx + 1} — IMAGEM DE SATÉLITE ANO: ${h.year}`, true, 22) +
        imgParagraph(rid, 5400000, 3500000)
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

export async function exportReportPdf(containerEl: HTMLElement, filename: string) {
  const doc = new jsPDF({ orientation: 'landscape', unit: 'mm', format: 'a4' })
  const pages = Array.from(containerEl.querySelectorAll<HTMLElement>('.report-sheet'))
  for (let i = 0; i < pages.length; i++) {
    const canvas = await html2canvas(pages[i], { scale: 1.5, useCORS: true, allowTaint: true })
    const imgData = canvas.toDataURL('image/jpeg', 0.92)
    if (i > 0) doc.addPage()
    const pageW = doc.internal.pageSize.getWidth()
    const pageH = doc.internal.pageSize.getHeight()
    const ratio = Math.min((pageW - 10) / canvas.width, (pageH - 10) / canvas.height)
    doc.addImage(imgData, 'JPEG', 5, 5, canvas.width * ratio, canvas.height * ratio)
  }
  doc.save(filename)
}

export async function exportReportPng(containerEl: HTMLElement, filename: string) {
  const firstPage = containerEl.querySelector<HTMLElement>('.report-sheet')
  if (!firstPage) return
  const canvas = await html2canvas(firstPage, { scale: 2, useCORS: true, allowTaint: true })
  canvas.toBlob((blob) => {
    if (blob) downloadBlob(blob, filename)
  })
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
