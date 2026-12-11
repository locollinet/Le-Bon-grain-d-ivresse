import { jsPDF } from 'jspdf';
import autoTable from 'jspdf-autotable';
import type {
  AppSettings,
  CustomerSummary,
  FiscalDocument,
  OrderLine,
  OrderStatus,
  PaymentStatus,
  StockSummaryRow,
  SupplierPurchaseOrder,
  WineCatalogItem,
} from '../types/wine';
import { formatDateFR, maskClientName } from './wineMath';

const BRAND_RGB: [number, number, number] = [114, 28, 36]; // #721C24
const INK_RGB: [number, number, number] = [24, 24, 27]; // #18181B
const MUTED_RGB: [number, number, number] = [107, 106, 101]; // #6B6A65
const BORDER_RGB: [number, number, number] = [229, 228, 223]; // #E5E4DF
const TINT_RGB: [number, number, number] = [250, 249, 246]; // #FAF9F6
const DANGER_RGB: [number, number, number] = [185, 28, 28]; // #B91C1C
const SUCCESS_RGB: [number, number, number] = [21, 128, 61]; // #15803D

const PAYMENT_STATUS_LABEL: Record<PaymentStatus, string> = {
  paye: 'Payé',
  partiel: 'Partiel',
  en_attente: 'En attente de règlement',
  rembourse: 'Remboursé (avoir)',
};

const ORDER_STATUS_LABEL: Record<OrderStatus, string> = {
  attente_reception: 'Attente domaine',
  recu_lbg: 'Prêt en cave LBG',
  remis_client: 'Remis client',
  annule: 'Annulé',
};

/**
 * Normalise les espaces insécables fins (\u202f) et caractères typographiques
 * pour un rendu parfait en police vectorielle PDF WinAnsi (avec € et accents FR).
 */
export function pdfText(raw: string | number | null | undefined): string {
  if (raw === null || raw === undefined) return '';
  return String(raw)
    .replace(/[\u202f\u00a0]/g, ' ')
    .replace(/[’‘]/g, "'")
    .replace(/[“”]/g, '"')
    .replace(/…/g, '...')
    .replace(/·/g, ' - ')
    .replace(/—/g, '-')
    .replace(/–/g, '-');
}

export function pdfEur(amount: number): string {
  const safe = Number.isFinite(amount) ? amount : 0;
  const formatted = new Intl.NumberFormat('fr-FR', {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  }).format(safe);
  return pdfText(`${formatted} €`);
}

function sanitizeFilename(name: string): string {
  return (
    name
      .normalize('NFD')
      .replace(/[\u0300-\u036f]/g, '')
      .replace(/[^a-zA-Z0-9._-]+/g, '_')
      .replace(/_+/g, '_')
      .replace(/^_+|_+$/g, '')
      .slice(0, 90) || 'document'
  );
}

function getLastTableY(doc: jsPDF, fallbackY: number): number {
  const withTable = doc as jsPDF & { lastAutoTable?: { finalY?: number } };
  return withTable.lastAutoTable?.finalY ?? fallbackY;
}

function triggerPdfDownload(doc: jsPDF, filename: string): void {
  const safeName = filename.endsWith('.pdf')
    ? filename
    : `${sanitizeFilename(filename)}.pdf`;
  const blob = doc.output('blob');
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = safeName;
  link.rel = 'noopener';
  document.body.appendChild(link);
  link.click();
  document.body.removeChild(link);
  setTimeout(() => URL.revokeObjectURL(url), 10_000);
}

function drawFooterPageNumbers(doc: jsPDF, footerLine?: string): void {
  const pageCount = doc.getNumberOfPages();
  const pageWidth = doc.internal.pageSize.getWidth();
  const pageHeight = doc.internal.pageSize.getHeight();

  for (let i = 1; i <= pageCount; i++) {
    doc.setPage(i);
    doc.setDrawColor(...BORDER_RGB);
    doc.setLineWidth(0.3);
    doc.line(15, pageHeight - 16, pageWidth - 15, pageHeight - 16);

    doc.setFont('helvetica', 'normal');
    doc.setFontSize(7.5);
    doc.setTextColor(...MUTED_RGB);

    if (footerLine) {
      const wrapped = doc.splitTextToSize(pdfText(footerLine), pageWidth - 52);
      doc.text(wrapped.slice(0, 2), 15, pageHeight - 11.5);
    }

    doc.text(`Page ${i} / ${pageCount}`, pageWidth - 15, pageHeight - 11.5, {
      align: 'right',
    });
  }
}

function drawDocumentHeader(
  doc: jsPDF,
  leftTitle: string,
  leftLines: string[],
  rightKicker: string,
  rightTitle: string,
  rightLines: string[],
  kickerColor: [number, number, number] = MUTED_RGB
): number {
  const pageWidth = doc.internal.pageSize.getWidth();
  const margin = 15;

  // Left: Company Identity
  doc.setFont('times', 'bold');
  doc.setFontSize(18);
  doc.setTextColor(...BRAND_RGB);
  doc.text(pdfText(leftTitle), margin, 21);

  doc.setFont('helvetica', 'normal');
  doc.setFontSize(8.5);
  doc.setTextColor(...MUTED_RGB);
  let leftY = 26.5;
  for (const line of leftLines.filter((l) => l.trim().length > 0)) {
    const wrapped = doc.splitTextToSize(pdfText(line), 102);
    doc.text(wrapped, margin, leftY);
    leftY += wrapped.length * 4;
  }

  // Right: Document Title & Metadata
  doc.setFont('helvetica', 'bold');
  doc.setFontSize(8.5);
  doc.setTextColor(...kickerColor);
  doc.text(pdfText(rightKicker.toUpperCase()), pageWidth - margin, 17, {
    align: 'right',
  });

  doc.setFont('courier', 'bold');
  doc.setFontSize(15);
  doc.setTextColor(...INK_RGB);
  doc.text(pdfText(rightTitle), pageWidth - margin, 23.5, { align: 'right' });

  doc.setFont('helvetica', 'normal');
  doc.setFontSize(8.5);
  doc.setTextColor(...MUTED_RGB);
  let rightY = 28.5;
  for (const line of rightLines.filter((l) => l.trim().length > 0)) {
    doc.text(pdfText(line), pageWidth - margin, rightY, { align: 'right' });
    rightY += 4.2;
  }

  const dividerY = Math.max(leftY, rightY) + 3;
  doc.setDrawColor(...BORDER_RGB);
  doc.setLineWidth(0.4);
  doc.line(margin, dividerY, pageWidth - margin, dividerY);

  return dividerY + 6;
}

function drawRecipientBox(
  doc: jsPDF,
  startY: number,
  kicker: string,
  title: string,
  leftLines: string[],
  rightLines: string[] = []
): number {
  const pageWidth = doc.internal.pageSize.getWidth();
  const margin = 15;
  const boxWidth = pageWidth - margin * 2;

  const cleanLeft = leftLines.filter((l) => l.trim().length > 0);
  const cleanRight = rightLines.filter((l) => l.trim().length > 0);

  doc.setFont('helvetica', 'normal');
  doc.setFontSize(8.5);
  const wrappedLeft: string[] = [];
  for (const l of cleanLeft) {
    wrappedLeft.push(...doc.splitTextToSize(pdfText(l), boxWidth * 0.6));
  }

  const linesCount = Math.max(wrappedLeft.length, cleanRight.length);
  const boxHeight = Math.max(20, 14 + linesCount * 4.2);

  doc.setFillColor(...TINT_RGB);
  doc.setDrawColor(...BORDER_RGB);
  doc.setLineWidth(0.3);
  doc.roundedRect(margin, startY, boxWidth, boxHeight, 2, 2, 'FD');

  doc.setFont('helvetica', 'bold');
  doc.setFontSize(7.5);
  doc.setTextColor(...MUTED_RGB);
  doc.text(pdfText(kicker.toUpperCase()), margin + 4.5, startY + 5.5);

  doc.setFont('helvetica', 'bold');
  doc.setFontSize(11);
  doc.setTextColor(...INK_RGB);
  doc.text(pdfText(title), margin + 4.5, startY + 10.8);

  doc.setFont('helvetica', 'normal');
  doc.setFontSize(8.5);
  doc.setTextColor(...MUTED_RGB);
  let y = startY + 15.2;
  for (const line of wrappedLeft) {
    doc.text(line, margin + 4.5, y);
    y += 4.2;
  }

  if (cleanRight.length > 0) {
    let ry = startY + 10.8;
    for (const line of cleanRight) {
      doc.text(pdfText(line), margin + boxWidth - 4.5, ry, { align: 'right' });
      ry += 4.2;
    }
  }

  return startY + boxHeight + 7;
}

function drawDualInfoBoxes(
  doc: jsPDF,
  startY: number,
  left: { kicker: string; title: string; lines: string[] },
  right: { kicker: string; title: string; lines: string[] }
): number {
  const pageWidth = doc.internal.pageSize.getWidth();
  const margin = 15;
  const gap = 5;
  const boxWidth = (pageWidth - margin * 2 - gap) / 2;

  doc.setFont('helvetica', 'normal');
  doc.setFontSize(8.5);
  const wrapCol = (lines: string[]) => {
    const out: string[] = [];
    for (const l of lines.filter((s) => s.trim().length > 0)) {
      out.push(...doc.splitTextToSize(pdfText(l), boxWidth - 9));
    }
    return out;
  };
  const leftWrapped = wrapCol(left.lines);
  const rightWrapped = wrapCol(right.lines);

  const linesCount = Math.max(leftWrapped.length, rightWrapped.length, 1);
  const boxHeight = Math.max(22, 15 + linesCount * 4.2);

  const drawBox = (
    x: number,
    kicker: string,
    title: string,
    wrapped: string[]
  ) => {
    doc.setFillColor(...TINT_RGB);
    doc.setDrawColor(...BORDER_RGB);
    doc.setLineWidth(0.3);
    doc.roundedRect(x, startY, boxWidth, boxHeight, 2, 2, 'FD');

    doc.setFont('helvetica', 'bold');
    doc.setFontSize(7.5);
    doc.setTextColor(...MUTED_RGB);
    doc.text(pdfText(kicker.toUpperCase()), x + 4.5, startY + 5.5);

    doc.setFont('helvetica', 'bold');
    doc.setFontSize(10.5);
    doc.setTextColor(...INK_RGB);
    const titleLines = doc.splitTextToSize(pdfText(title), boxWidth - 9);
    doc.text(titleLines[0] || '', x + 4.5, startY + 10.8);

    doc.setFont('helvetica', 'normal');
    doc.setFontSize(8.5);
    doc.setTextColor(...MUTED_RGB);
    let y = startY + 15.2;
    for (const line of wrapped) {
      doc.text(line, x + 4.5, y);
      y += 4.2;
    }
  };

  drawBox(margin, left.kicker, left.title, leftWrapped);
  drawBox(margin + boxWidth + gap, right.kicker, right.title, rightWrapped);

  return startY + boxHeight + 7;
}

// ============================================================================
// 1. BON DE LIVRAISON (strictly zero prices, zero margins)
// ============================================================================

export function buildDeliverySlipPdf(
  refCommande: string,
  orders: OrderLine[],
  catalogMap: Map<string, WineCatalogItem>,
  settings: AppSettings
): jsPDF {
  const doc = new jsPDF({ orientation: 'portrait', unit: 'mm', format: 'a4' });
  const first = orders[0];

  const leftLines = [
    settings.companyAddress || '',
    [settings.companyEmail, settings.companyPhone].filter(Boolean).join(' - '),
  ];
  const rightLines = [
    first ? `Date : ${formatDateFR(first.date)}` : '',
    `Réf. commande : ${refCommande}`,
  ];

  let y = drawDocumentHeader(
    doc,
    settings.companyName || "Le Bon Grain de l'Ivresse",
    leftLines,
    'Bon de livraison',
    `BL-${refCommande}`,
    rightLines
  );

  const clientName = first
    ? `${first.prenomClient} ${first.nomClient}`.trim() || 'Client'
    : 'Client';
  const recipientLines: string[] = [];
  if (first?.deliveryAddress) recipientLines.push(first.deliveryAddress);
  if (first?.carrier) {
    recipientLines.push(
      `Transporteur : ${first.carrier}${first.trackingNumber ? ` - Suivi : ${first.trackingNumber}` : ''}`
    );
  }
  const rightRecipientLines = first?.vente ? [`Campagne : ${first.vente}`] : [];

  y = drawRecipientBox(
    doc,
    y,
    'Destinataire',
    clientName,
    recipientLines,
    rightRecipientLines
  );

  const rows = orders.map((line) => {
    const cat = catalogMap.get(line.catalogId);
    const sub = cat
      ? [cat.domaine, cat.millesime, cat.format || '75 cl']
          .filter(Boolean)
          .join(' - ')
      : '';
    const label = sub ? `${line.produitLabel}\n${sub}` : line.produitLabel;
    return [pdfText(label), `${line.qte} btl`, '[   ] Vérifié'];
  });

  autoTable(doc, {
    startY: y,
    margin: { left: 15, right: 15, bottom: 24 },
    head: [['Domaine & Cuvée', 'Qté commandée', 'Contrôle colis']],
    body: rows,
    theme: 'plain',
    styles: {
      font: 'helvetica',
      fontSize: 9.5,
      textColor: INK_RGB,
      cellPadding: { top: 3, bottom: 3, left: 2, right: 2 },
      lineColor: BORDER_RGB,
      lineWidth: { bottom: 0.2 },
    },
    headStyles: {
      fontStyle: 'bold',
      fontSize: 8,
      textColor: MUTED_RGB,
      lineColor: INK_RGB,
      lineWidth: { bottom: 0.5 },
    },
    columnStyles: {
      0: { cellWidth: 'auto' },
      1: { halign: 'right', fontStyle: 'bold', cellWidth: 34 },
      2: { halign: 'right', textColor: MUTED_RGB, cellWidth: 34 },
    },
  });

  const totalBottles = orders.reduce((s, o) => s + o.qte, 0);
  const pageWidth = doc.internal.pageSize.getWidth();
  const pageHeight = doc.internal.pageSize.getHeight();
  let bottomY = getLastTableY(doc, y + 30) + 12;

  if (bottomY > pageHeight - 36) {
    doc.addPage();
    bottomY = 25;
  }

  doc.setDrawColor(...BORDER_RGB);
  doc.setLineWidth(0.3);
  doc.line(15, bottomY, pageWidth - 15, bottomY);

  doc.setFont('helvetica', 'normal');
  doc.setFontSize(9.5);
  doc.setTextColor(...MUTED_RGB);
  doc.text('Total colis :', 15, bottomY + 8);
  doc.setFont('helvetica', 'bold');
  doc.setTextColor(...INK_RGB);
  doc.text(
    `${totalBottles} bouteille${totalBottles > 1 ? 's' : ''}`,
    36,
    bottomY + 8
  );

  doc.setDrawColor(...INK_RGB);
  doc.setLineWidth(0.35);
  doc.line(pageWidth - 78, bottomY + 18, pageWidth - 15, bottomY + 18);
  doc.setFont('helvetica', 'normal');
  doc.setFontSize(8);
  doc.setTextColor(...MUTED_RGB);
  doc.text(
    'Date & signature réception client',
    pageWidth - 46.5,
    bottomY + 22.5,
    { align: 'center' }
  );

  drawFooterPageNumbers(
    doc,
    settings.companyName || "Le Bon Grain de l'Ivresse - Bon de livraison"
  );
  return doc;
}

export function downloadDeliverySlipPdf(
  refCommande: string,
  orders: OrderLine[],
  catalogMap: Map<string, WineCatalogItem>,
  settings: AppSettings
): void {
  const doc = buildDeliverySlipPdf(refCommande, orders, catalogMap, settings);
  triggerPdfDownload(doc, `BL-${sanitizeFilename(refCommande)}.pdf`);
}

// ============================================================================
// 2. FACTURE & FACTURE D'AVOIR
// ============================================================================

export function buildInvoicePdf(
  fiscalDoc: FiscalDocument,
  settings: AppSettings
): jsPDF {
  const doc = new jsPDF({ orientation: 'portrait', unit: 'mm', format: 'a4' });
  const isAvoir = fiscalDoc.docType === 'avoir';
  const comp = fiscalDoc.companySnapshot;
  const cust = fiscalDoc.customerSnapshot;

  const companyLines: string[] = [];
  const formLine = [
    comp.companyLegalForm,
    comp.companyCapital ? `au capital de ${comp.companyCapital}` : '',
  ]
    .filter(Boolean)
    .join(' ');
  if (formLine) companyLines.push(formLine);
  if (comp.companyAddress) companyLines.push(comp.companyAddress);
  const regLine = [
    comp.companySiret ? `SIRET : ${comp.companySiret}` : '',
    comp.companyRcs || '',
  ]
    .filter(Boolean)
    .join(' - ');
  if (regLine) companyLines.push(regLine);
  if (comp.companyVatNumber) {
    companyLines.push(`TVA intracom. : ${comp.companyVatNumber}`);
  }
  const contactLine = [comp.companyEmail, comp.companyPhone]
    .filter(Boolean)
    .join(' - ');
  if (contactLine) companyLines.push(contactLine);

  const rightLines = [
    `Date d'émission : ${formatDateFR(fiscalDoc.date)}`,
    `Réf. commande : ${fiscalDoc.refCommande}`,
    fiscalDoc.relatedInvoiceNumber
      ? `Annule facture ${fiscalDoc.relatedInvoiceNumber}`
      : '',
  ];

  let y = drawDocumentHeader(
    doc,
    comp.companyName || settings.companyName || "Le Bon Grain de l'Ivresse",
    companyLines,
    isAvoir ? "Facture d'avoir" : 'Facture',
    fiscalDoc.invoiceNumber,
    rightLines,
    isAvoir ? DANGER_RGB : MUTED_RGB
  );

  const fullPersonName = `${cust.prenom || ''} ${cust.nom || ''}`.trim();
  const recipientTitle = cust.companyName || fullPersonName || 'Client';
  const custLeftLines: string[] = [];
  if (cust.companyName && fullPersonName) custLeftLines.push(fullPersonName);
  const hasDistinctShipping = Boolean(
    cust.shippingAddress &&
      cust.shippingAddress.trim() &&
      cust.shippingAddress.trim() !== (cust.billingAddress || '').trim()
  );
  if (cust.billingAddress) {
    custLeftLines.push(
      hasDistinctShipping
        ? `Facturation : ${cust.billingAddress}`
        : cust.billingAddress
    );
  }
  if (hasDistinctShipping && cust.shippingAddress) {
    custLeftLines.push(`Livraison : ${cust.shippingAddress}`);
  }
  const custFiscal = [
    cust.siret ? `SIRET : ${cust.siret}` : '',
    cust.vatNumber ? `TVA : ${cust.vatNumber}` : '',
  ]
    .filter(Boolean)
    .join(' - ');
  if (custFiscal) custLeftLines.push(custFiscal);

  const custRightLines: string[] = [];
  if (fiscalDoc.vente) custRightLines.push(`Campagne : ${fiscalDoc.vente}`);
  if (cust.email) custRightLines.push(cust.email);

  y = drawRecipientBox(
    doc,
    y,
    'Facturé à',
    recipientTitle,
    custLeftLines,
    custRightLines
  );

  const tableRows = fiscalDoc.lines.map((l) => {
    const title = l.domaine ? `${l.domaine} - ${l.cuvee}` : l.cuvee;
    const meta = [l.millesime, l.format].filter(Boolean).join(' - ');
    const label = meta ? `${title}\n${meta}` : title;
    return [
      pdfText(label),
      String(l.qte),
      pdfEur(l.prixUnitaireTTC),
      `${l.tvaRatePct} %`,
      pdfEur(l.totalHT),
      pdfEur(l.totalTTC),
    ];
  });

  if (fiscalDoc.shippingTTC && fiscalDoc.shippingTTC !== 0) {
    const rate = settings.tvaRate ?? 0.2;
    tableRows.push([
      'Frais de port & emballage',
      '1',
      pdfEur(Math.abs(fiscalDoc.shippingTTC)),
      `${Math.round(rate * 100)} %`,
      pdfEur(fiscalDoc.shippingTTC / (1 + rate)),
      pdfEur(fiscalDoc.shippingTTC),
    ]);
  }

  autoTable(doc, {
    startY: y,
    margin: { left: 15, right: 15, bottom: 26 },
    head: [['Désignation', 'Qté', 'PU TTC', 'TVA', 'Total HT', 'Total TTC']],
    body: tableRows,
    theme: 'plain',
    styles: {
      font: 'helvetica',
      fontSize: 9,
      textColor: INK_RGB,
      cellPadding: { top: 2.8, bottom: 2.8, left: 1.8, right: 1.8 },
      lineColor: BORDER_RGB,
      lineWidth: { bottom: 0.2 },
    },
    headStyles: {
      fontStyle: 'bold',
      fontSize: 7.8,
      textColor: MUTED_RGB,
      lineColor: INK_RGB,
      lineWidth: { bottom: 0.5 },
    },
    columnStyles: {
      0: { cellWidth: 'auto' },
      1: { halign: 'right', cellWidth: 14 },
      2: { halign: 'right', cellWidth: 24 },
      3: { halign: 'right', textColor: MUTED_RGB, cellWidth: 16 },
      4: { halign: 'right', cellWidth: 25 },
      5: { halign: 'right', fontStyle: 'bold', cellWidth: 26 },
    },
  });

  const pageWidth = doc.internal.pageSize.getWidth();
  const pageHeight = doc.internal.pageSize.getHeight();
  let totalsY = getLastTableY(doc, y + 30) + 8;

  if (totalsY > pageHeight - 48) {
    doc.addPage();
    totalsY = 24;
  }

  // Left: Payment Status & IBAN
  const payStatus = fiscalDoc.paymentStatus ?? 'en_attente';
  doc.setFont('helvetica', 'bold');
  doc.setFontSize(8.5);
  doc.setTextColor(...INK_RGB);
  doc.text('Statut de règlement :', 15, totalsY);
  doc.setTextColor(
    ...(payStatus === 'paye' ? SUCCESS_RGB : isAvoir ? DANGER_RGB : BRAND_RGB)
  );
  doc.text(
    pdfText(PAYMENT_STATUS_LABEL[payStatus] || payStatus),
    50,
    totalsY
  );

  let payY = totalsY + 4.8;
  doc.setFont('helvetica', 'normal');
  doc.setFontSize(8);
  doc.setTextColor(...MUTED_RGB);
  if (fiscalDoc.paidAt && payStatus === 'paye') {
    doc.text(
      pdfText(
        `Payé le ${formatDateFR(fiscalDoc.paidAt)}${fiscalDoc.paymentMethod ? ` (${fiscalDoc.paymentMethod})` : ''}`
      ),
      15,
      payY
    );
    payY += 4.5;
  }

  if (!isAvoir && payStatus !== 'paye' && comp.companyIban) {
    const ibanHeight = comp.companyBic ? 13 : 8.5;
    doc.setFillColor(...TINT_RGB);
    doc.setDrawColor(...BORDER_RGB);
    doc.roundedRect(15, payY, 92, ibanHeight, 1.5, 1.5, 'FD');
    doc.setFont('courier', 'normal');
    doc.setFontSize(8);
    doc.setTextColor(...INK_RGB);
    doc.text(pdfText(`IBAN : ${comp.companyIban}`), 18, payY + 5);
    if (comp.companyBic) {
      doc.text(pdfText(`BIC  : ${comp.companyBic}`), 18, payY + 9.5);
    }
  }

  // Right: HT / TVA / TTC Totals
  const labelX = pageWidth - 78;
  const valX = pageWidth - 15;

  doc.setFont('helvetica', 'normal');
  doc.setFontSize(9.5);
  doc.setTextColor(...MUTED_RGB);
  doc.text('Total HT', labelX, totalsY);
  doc.setTextColor(...INK_RGB);
  doc.text(pdfEur(fiscalDoc.totalHT), valX, totalsY, { align: 'right' });

  doc.setTextColor(...MUTED_RGB);
  doc.text('TVA', labelX, totalsY + 6);
  doc.setTextColor(...INK_RGB);
  doc.text(pdfEur(fiscalDoc.totalTVA), valX, totalsY + 6, { align: 'right' });

  doc.setDrawColor(...INK_RGB);
  doc.setLineWidth(0.45);
  doc.line(labelX, totalsY + 9.5, valX, totalsY + 9.5);

  doc.setFont('helvetica', 'bold');
  doc.setFontSize(11);
  doc.setTextColor(...INK_RGB);
  doc.text(
    isAvoir ? 'Net à déduire TTC' : 'Net à payer TTC',
    labelX,
    totalsY + 15.5
  );
  doc.setTextColor(...BRAND_RGB);
  doc.text(pdfEur(fiscalDoc.totalTTC), valX, totalsY + 15.5, {
    align: 'right',
  });

  drawFooterPageNumbers(
    doc,
    comp.companyLegalLine || settings.companyLegalLine || ''
  );
  return doc;
}

export function downloadInvoicePdf(
  fiscalDoc: FiscalDocument,
  settings: AppSettings
): void {
  const doc = buildInvoicePdf(fiscalDoc, settings);
  const custLabel =
    fiscalDoc.customerSnapshot.companyName ||
    `${fiscalDoc.customerSnapshot.prenom} ${fiscalDoc.customerSnapshot.nom}`.trim();
  const base = custLabel
    ? `${fiscalDoc.invoiceNumber}_${custLabel}`
    : fiscalDoc.invoiceNumber;
  triggerPdfDownload(doc, `${sanitizeFilename(base)}.pdf`);
}

// ============================================================================
// 3. BON DE COMMANDE FOURNISSEUR (PO)
// ============================================================================

export function buildPurchaseOrderPdf(
  po: SupplierPurchaseOrder,
  settings: AppSettings,
  domainAddress?: string,
  deliverySiteName?: string,
  fallbackDeliveryAddress?: string
): jsPDF {
  const doc = new jsPDF({ orientation: 'portrait', unit: 'mm', format: 'a4' });

  const companyLines: string[] = [];
  if (settings.companyAddress) companyLines.push(settings.companyAddress);
  const fiscalLine = [
    settings.companySiret ? `SIRET : ${settings.companySiret}` : '',
    settings.companyVatNumber ? `TVA : ${settings.companyVatNumber}` : '',
  ]
    .filter(Boolean)
    .join(' - ');
  if (fiscalLine) companyLines.push(fiscalLine);
  const contactLine = [settings.companyEmail, settings.companyPhone]
    .filter(Boolean)
    .join(' - ');
  if (contactLine) companyLines.push(contactLine);

  const rightLines = [
    `Date : ${formatDateFR(po.date)}`,
    po.expectedDeliveryDate
      ? `Livraison souhaitée : ${formatDateFR(po.expectedDeliveryDate)}`
      : '',
  ];

  let y = drawDocumentHeader(
    doc,
    settings.companyName || "Le Bon Grain de l'Ivresse",
    companyLines,
    'Bon de commande fournisseur',
    po.poNumber,
    rightLines
  );

  const resolvedDeliveryAddr =
    po.deliveryAddress ||
    fallbackDeliveryAddress ||
    settings.defaultDeliveryAddress ||
    settings.companyAddress ||
    'À préciser';

  y = drawDualInfoBoxes(
    doc,
    y,
    {
      kicker: 'Destinataire (Domaine / Fournisseur)',
      title: po.domaineName,
      lines: domainAddress ? [domainAddress] : [],
    },
    {
      kicker: 'Adresse de livraison',
      title:
        deliverySiteName ||
        settings.companyName ||
        "Le Bon Grain de l'Ivresse",
      lines: [resolvedDeliveryAddr],
    }
  );

  const rows = po.lines.map((l) => [
    pdfText(`${l.cuvee}${l.millesime ? ` (${l.millesime})` : ''}`),
    pdfText(l.format || '75 cl'),
    String(l.qte),
    pdfEur(l.coutUnitaireHT),
    pdfEur(l.totalHT),
  ]);

  autoTable(doc, {
    startY: y,
    margin: { left: 15, right: 15, bottom: 26 },
    head: [['Cuvée', 'Format', 'Qté (btl)', 'Tarif HT EXW', 'Total HT']],
    body: rows,
    theme: 'plain',
    styles: {
      font: 'helvetica',
      fontSize: 9.5,
      textColor: INK_RGB,
      cellPadding: { top: 3, bottom: 3, left: 2, right: 2 },
      lineColor: BORDER_RGB,
      lineWidth: { bottom: 0.2 },
    },
    headStyles: {
      fontStyle: 'bold',
      fontSize: 8,
      textColor: MUTED_RGB,
      lineColor: INK_RGB,
      lineWidth: { bottom: 0.5 },
    },
    columnStyles: {
      0: { cellWidth: 'auto', fontStyle: 'bold' },
      1: { cellWidth: 22, textColor: MUTED_RGB },
      2: { halign: 'right', cellWidth: 22 },
      3: { halign: 'right', cellWidth: 30 },
      4: { halign: 'right', fontStyle: 'bold', cellWidth: 30 },
    },
  });

  const pageWidth = doc.internal.pageSize.getWidth();
  const pageHeight = doc.internal.pageSize.getHeight();
  let totalsY = getLastTableY(doc, y + 30) + 9;

  if (totalsY > pageHeight - 40) {
    doc.addPage();
    totalsY = 24;
  }

  const labelX = pageWidth - 78;
  const valX = pageWidth - 15;

  doc.setFont('helvetica', 'normal');
  doc.setFontSize(9.5);
  doc.setTextColor(...MUTED_RGB);
  doc.text('Total bouteilles', labelX, totalsY);
  doc.setFont('helvetica', 'bold');
  doc.setTextColor(...INK_RGB);
  doc.text(`${po.totalBottles} btl`, valX, totalsY, { align: 'right' });

  doc.setDrawColor(...INK_RGB);
  doc.setLineWidth(0.45);
  doc.line(labelX, totalsY + 3.5, valX, totalsY + 3.5);

  doc.setFont('helvetica', 'bold');
  doc.setFontSize(11);
  doc.setTextColor(...INK_RGB);
  doc.text('Total HT EXW', labelX, totalsY + 9.5);
  doc.setTextColor(...BRAND_RGB);
  doc.text(pdfEur(po.totalHT), valX, totalsY + 9.5, { align: 'right' });

  if (po.notes) {
    const notesY = totalsY + 18;
    doc.setFont('helvetica', 'bold');
    doc.setFontSize(8.5);
    doc.setTextColor(...MUTED_RGB);
    doc.text('Notes :', 15, notesY);
    doc.setFont('helvetica', 'normal');
    const wrapped = doc.splitTextToSize(pdfText(po.notes), pageWidth - 30);
    doc.text(wrapped, 15, notesY + 4.5);
  }

  drawFooterPageNumbers(
    doc,
    settings.companyLegalLine || settings.companyName || "Le Bon Grain de l'Ivresse"
  );
  return doc;
}

export function downloadPurchaseOrderPdf(
  po: SupplierPurchaseOrder,
  settings: AppSettings,
  domainAddress?: string,
  deliverySiteName?: string,
  fallbackDeliveryAddress?: string
): void {
  const doc = buildPurchaseOrderPdf(
    po,
    settings,
    domainAddress,
    deliverySiteName,
    fallbackDeliveryAddress
  );
  triggerPdfDownload(
    doc,
    `${sanitizeFilename(`${po.poNumber}_${po.domaineName}`)}.pdf`
  );
}

// ============================================================================
// 4. RÉCAPITULATIF / BON CLIENT (strictly zero internal margins or private notes)
// ============================================================================

export function buildCustomerSlipPdf(
  customer: CustomerSummary,
  settings: AppSettings
): jsPDF {
  const doc = new jsPDF({ orientation: 'portrait', unit: 'mm', format: 'a4' });
  const displayName =
    customer.companyName ||
    maskClientName(customer.prenom, customer.nom, settings.anonymizeClients);

  let y = drawDocumentHeader(
    doc,
    settings.companyName || "Le Bon Grain de l'Ivresse",
    [
      settings.companyAddress || '',
      [settings.companyEmail, settings.companyPhone].filter(Boolean).join(' - '),
    ],
    'Récapitulatif client',
    displayName,
    [`Édité le ${formatDateFR(new Date().toISOString().slice(0, 10))}`]
  );

  const clientDetails: string[] = [];
  const hasDistinctSlipShipping = Boolean(
    customer.shippingAddress &&
      customer.shippingAddress.trim() &&
      customer.shippingAddress.trim() !== (customer.billingAddress || '').trim()
  );
  if (customer.billingAddress) {
    clientDetails.push(
      hasDistinctSlipShipping
        ? `Facturation : ${customer.billingAddress}`
        : customer.billingAddress
    );
  }
  if (hasDistinctSlipShipping && customer.shippingAddress) {
    clientDetails.push(`Livraison : ${customer.shippingAddress}`);
  }
  if (!settings.anonymizeClients && customer.email) {
    clientDetails.push(customer.email);
  }
  const kpiRight = [
    `Total TTC : ${pdfEur(customer.caTotalTTC)} (${customer.totalBouteilles} btl)`,
    `Solde à régler : ${pdfEur(customer.resteAEncaisserTTC)}`,
    `Cave : ${customer.bouteillesPretesLBG} prêtes - ${customer.bouteillesAttenteDomaine} attente - ${customer.bouteillesRemises} remises`,
  ];

  y = drawRecipientBox(doc, y, 'Client', displayName, clientDetails, kpiRight);

  const activeOrders = customer.orders
    .filter((o) => o.statut !== 'annule')
    .sort((a, b) => b.date.localeCompare(a.date));

  const rows = activeOrders.map((o) => [
    formatDateFR(o.date),
    pdfText(`${o.produitLabel}${o.vente ? `\n${o.vente}` : ''}`),
    String(o.qte),
    pdfEur(o.prixUnitaireTTC * o.qte),
    pdfText(ORDER_STATUS_LABEL[o.statut] || o.statut),
  ]);

  autoTable(doc, {
    startY: y,
    margin: { left: 15, right: 15, bottom: 24 },
    head: [['Date', 'Cuvée & Campagne', 'Qté', 'Total TTC', 'Statut']],
    body: rows,
    theme: 'plain',
    styles: {
      font: 'helvetica',
      fontSize: 9,
      textColor: INK_RGB,
      cellPadding: { top: 2.5, bottom: 2.5, left: 2, right: 2 },
      lineColor: BORDER_RGB,
      lineWidth: { bottom: 0.2 },
    },
    headStyles: {
      fontStyle: 'bold',
      fontSize: 7.8,
      textColor: MUTED_RGB,
      lineColor: INK_RGB,
      lineWidth: { bottom: 0.5 },
    },
    columnStyles: {
      0: { cellWidth: 22, textColor: MUTED_RGB },
      1: { cellWidth: 'auto' },
      2: { halign: 'right', cellWidth: 14 },
      3: { halign: 'right', fontStyle: 'bold', cellWidth: 26 },
      4: { halign: 'right', cellWidth: 34 },
    },
  });

  drawFooterPageNumbers(
    doc,
    settings.companyName || "Le Bon Grain de l'Ivresse - Récapitulatif client"
  );
  return doc;
}

export function downloadCustomerSlipPdf(
  customer: CustomerSummary,
  settings: AppSettings
): void {
  const doc = buildCustomerSlipPdf(customer, settings);
  const label =
    customer.companyName ||
    maskClientName(customer.prenom, customer.nom, settings.anonymizeClients);
  triggerPdfDownload(doc, `Recap_${sanitizeFilename(label)}.pdf`);
}

// ============================================================================
// 5. CARTE DES VINS (Vitrine client TTC / Pro HT)
// ============================================================================

export function buildWineListPdf(
  groupedByRegion: Array<[string, StockSummaryRow[]]>,
  settings: AppSettings,
  priceMode: 'ttc' | 'ht'
): jsPDF {
  const doc = new jsPDF({ orientation: 'portrait', unit: 'mm', format: 'a4' });
  const unitLabel = priceMode === 'ht' ? 'HT' : 'TTC';
  const totalCount = groupedByRegion.reduce((s, [, r]) => s + r.length, 0);

  let y = drawDocumentHeader(
    doc,
    settings.showcaseTitle ||
      settings.companyName ||
      "Le Bon Grain de l'Ivresse",
    [
      settings.showcaseSubtitle || '',
      [settings.companyPhone, settings.companyEmail, settings.companyWebsite]
        .filter(Boolean)
        .join(' - '),
    ],
    `Carte des vins (${unitLabel})`,
    `${totalCount} cuvée${totalCount > 1 ? 's' : ''}`,
    [`Éditée le ${formatDateFR(new Date().toISOString().slice(0, 10))}`]
  );

  const rows: Array<Array<string | { content: string; colSpan?: number; styles?: Record<string, unknown> }>> = [];
  for (const [region, items] of groupedByRegion) {
    rows.push([
      {
        content: pdfText(region.toUpperCase()),
        colSpan: settings.showcaseShowStock ? 4 : 3,
        styles: {
          fillColor: TINT_RGB,
          textColor: BRAND_RGB,
          fontStyle: 'bold',
          fontSize: 8.5,
          cellPadding: { top: 2.5, bottom: 2.5, left: 2, right: 2 },
        },
      },
    ]);
    for (const r of items) {
      const price =
        priceMode === 'ht'
          ? r.catalog.prixLbgTTC / (1 + settings.tvaRate)
          : r.catalog.prixLbgTTC;
      const meta = [
        r.catalog.color,
        r.catalog.millesime,
        r.catalog.format && r.catalog.format !== '75 cl'
          ? r.catalog.format
          : null,
        r.catalog.certification,
      ]
        .filter(Boolean)
        .join(' - ');
      const line: string[] = [
        pdfText(`${r.catalog.domaine} - ${r.catalog.cuvee}`),
        pdfText(meta),
      ];
      if (settings.showcaseShowStock) {
        line.push(r.disponibleVente > 0 ? `${r.disponibleVente} btl` : '-');
      }
      line.push(`${pdfEur(price)} ${unitLabel}`);
      rows.push(line);
    }
  }

  const head = settings.showcaseShowStock
    ? [['Domaine & Cuvée', 'Détails', 'Dispo', `Tarif ${unitLabel}`]]
    : [['Domaine & Cuvée', 'Détails', `Tarif ${unitLabel}`]];

  autoTable(doc, {
    startY: y,
    margin: { left: 15, right: 15, bottom: 24 },
    head,
    body: rows,
    theme: 'plain',
    styles: {
      font: 'helvetica',
      fontSize: 8.8,
      textColor: INK_RGB,
      cellPadding: { top: 2.2, bottom: 2.2, left: 2, right: 2 },
      lineColor: BORDER_RGB,
      lineWidth: { bottom: 0.15 },
    },
    headStyles: {
      fontStyle: 'bold',
      fontSize: 7.8,
      textColor: MUTED_RGB,
      lineColor: INK_RGB,
      lineWidth: { bottom: 0.5 },
    },
    columnStyles: settings.showcaseShowStock
      ? {
          0: { cellWidth: 'auto', fontStyle: 'bold' },
          1: { cellWidth: 42, textColor: MUTED_RGB, fontSize: 8 },
          2: { halign: 'right', cellWidth: 18, textColor: MUTED_RGB },
          3: { halign: 'right', fontStyle: 'bold', cellWidth: 28 },
        }
      : {
          0: { cellWidth: 'auto', fontStyle: 'bold' },
          1: { cellWidth: 46, textColor: MUTED_RGB, fontSize: 8 },
          2: { halign: 'right', fontStyle: 'bold', cellWidth: 30 },
        },
  });

  drawFooterPageNumbers(
    doc,
    settings.companyLegalLine || settings.companyName || "Le Bon Grain de l'Ivresse"
  );
  return doc;
}

export function downloadWineListPdf(
  groupedByRegion: Array<[string, StockSummaryRow[]]>,
  settings: AppSettings,
  priceMode: 'ttc' | 'ht'
): void {
  const doc = buildWineListPdf(groupedByRegion, settings, priceMode);
  const dateTag = new Date().toISOString().slice(0, 10);
  triggerPdfDownload(
    doc,
    `Carte_des_vins_${priceMode.toUpperCase()}_${dateTag}.pdf`
  );
}
