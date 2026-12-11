import React, { useEffect, useMemo, useState } from 'react';
import {
  ArrowDownLeft,
  ArrowUpRight,
  CheckCircle2,
  CreditCard,
  FileText,
  Loader2,
  Receipt,
  Sparkles,
  Trash2,
  Upload,
  X,
} from 'lucide-react';
import {
  ExpenseCategory,
  FiscalDocument,
  LotStatus,
  LotType,
  OperatingExpense,
  OrderLine,
  OrderStatus,
  PaymentMethod,
  PaymentStatus,
  StorageSite,
  SupplierLot,
  WineCatalogItem,
} from '../types/wine';
import {
  formatDateFR,
  formatEUR,
  getDefaultStorageSiteId,
  getOrderLineUnpaidTTC,
  normalizeSearchText,
} from '../utils/wineMath';

type DocumentKind = 'achat' | 'vente' | 'charge' | 'paiement';
type DirectionHintMode = 'auto' | DocumentKind;

interface ParsedInvoiceLine {
  matchedCatalogId: string;
  domaine: string;
  cuvee: string;
  quantity: number;
  unitPriceHT: number;
  unitPriceTTC: number;
}

interface ParsedInvoiceResult {
  documentKind: DocumentKind;
  direction: 'achat' | 'vente';
  directionReason: string;
  counterpartyName: string;
  counterpartyEmail: string;
  invoiceNumber: string;
  referencedDocumentNumber: string;
  invoiceDate: string;
  paymentStatusDetected: 'paye' | 'partiel' | 'non_paye' | 'inconnu';
  paymentReason: string;
  paymentMethod: PaymentMethod | '';
  paidAt: string;
  paymentDueDate: string;
  amountPaidTTC: number;
  matchedUnpaidIds: string[];
  deliveryAddress: string;
  matchedStorageSiteId: string;
  expenseCategory: ExpenseCategory;
  expenseLabel: string;
  tvaRatePct: number;
  shippingTotalHT: number;
  totalHT: number;
  totalTVA: number;
  totalTTC: number;
  lines: ParsedInvoiceLine[];
}

export interface UnpaidCandidate {
  id: string;
  kind: 'lot' | 'invoice' | 'order' | 'expense';
  rawId: string;
  ref: string;
  counterparty: string;
  amountTTC: number;
  date: string;
}

export interface PaymentReconciliationPayload {
  lotIds: string[];
  invoiceIds: string[];
  orderRefs: string[];
  expenseIds: string[];
  paymentMethod: PaymentMethod;
  paidAt: string;
  summaryText: string;
}

interface InvoiceAIModalProps {
  isOpen: boolean;
  onClose: () => void;
  initialDirectionHint?: DirectionHintMode;
  catalog: WineCatalogItem[];
  storageSites: StorageSite[];
  lots: SupplierLot[];
  orders: OrderLine[];
  invoices: FiscalDocument[];
  expenses: OperatingExpense[];
  currentUserUid: string;
  existingInvoiceRefs?: Set<string>;
  onApplyAchat: (
    lots: SupplierLot[],
    newCatalogItems: WineCatalogItem[],
    summaryText: string
  ) => void;
  onApplyVente: (
    orders: OrderLine[],
    newCatalogItems: WineCatalogItem[],
    summaryText: string
  ) => void;
  onApplyCharge: (expense: OperatingExpense, summaryText: string) => void;
  onApplyPaymentReconciliation: (payload: PaymentReconciliationPayload) => void;
}

const SAMPLE_PURCHASE_INVOICE = `DOMAINE SYLVAIN PATAILLE - 21160 MARSANNAY-LA-CÔTE
FACTURE N° FA-2026-0842
Date : 14/11/2026
Client : LE BON GRAIN DE L'IVRESSE (Romain Becker)

Désignation                                  Qté    PU HT      Total HT
Marsannay rouge 2023                          12    21,30 €    255,60 €
Bourgogne Méchalots blanc 2023                 6    18,60 €    111,60 €
Frais de transport France                      1    32,00 €     32,00 €

Total HT : 399,20 €
TVA 20,0 % : 79,84 €
Total TTC à payer sous 30 jours : 479,04 €`;

const SAMPLE_SALE_INVOICE = `LE BON GRAIN DE L'IVRESSE — Romain Becker
FACTURE CLIENT N° LBG-2026-019
Date : 17/11/2026
Facturé à : Jérémie Rebelo (jeremie.rebelo@gmail.com)
Livraison : 14 rue des Vignes, 21200 Beaune

Désignation                                  Qté    PU TTC     Total TTC
Domaine Tissot - Sursis 2022                   3    41,00 €    123,00 €
Domaine Labet - Les Champs Rouges 2022         2    65,00 €    130,00 €

Total HT : 210,83 €
TVA 20,0 % : 42,17 €
Total TTC : 253,00 € — Payé par virement le 17/11/2026`;

const EXPENSE_CAT_LABELS: Record<ExpenseCategory, string> = {
  stockage: 'Stockage / Entrepôt prestataire',
  transport: 'Transport / Navette / Livraisons',
  emballage: 'Cartons & Emballages',
  commissions: 'Commissions (HelloAsso / CB)',
  degustation: 'Dégustations / Événements',
  autre: 'Autres frais généraux',
};

export const InvoiceAIModal: React.FC<InvoiceAIModalProps> = ({
  isOpen,
  onClose,
  initialDirectionHint = 'auto',
  catalog,
  storageSites,
  lots,
  orders,
  invoices,
  expenses,
  currentUserUid,
  existingInvoiceRefs,
  onApplyAchat,
  onApplyVente,
  onApplyCharge,
  onApplyPaymentReconciliation,
}) => {
  const defaultSiteId = getDefaultStorageSiteId(storageSites);

  const [directionHint, setDirectionHint] =
    useState<DirectionHintMode>(initialDirectionHint);
  const [textContent, setTextContent] = useState('');
  const [fileName, setFileName] = useState<string | null>(null);
  const [fileBase64, setFileBase64] = useState<string | null>(null);
  const [mimeType, setMimeType] = useState<string | null>(null);
  const [isDragging, setIsDragging] = useState(false);

  const [isAnalyzing, setIsAnalyzing] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [result, setResult] = useState<ParsedInvoiceResult | null>(null);

  // Stock & logistics execution options
  const [achatLotType, setAchatLotType] = useState<LotType>('avance');
  const [achatLotStatus, setAchatLotStatus] =
    useState<LotStatus>('recu_cave');
  const [venteOrderStatus, setVenteOrderStatus] =
    useState<OrderStatus>('remis_client');
  const [selectedSiteId, setSelectedSiteId] = useState<string>(defaultSiteId);

  // Payment fields (auto-filled by AI, editable)
  const [markAsPaid, setMarkAsPaid] = useState<boolean>(false);
  const [paymentMethod, setPaymentMethod] = useState<PaymentMethod>('virement');
  const [paidAt, setPaidAt] = useState<string>(
    new Date().toISOString().slice(0, 10)
  );
  const [paymentDueDate, setPaymentDueDate] = useState<string>('');

  // Selected IDs for reconciliation mode
  const [selectedUnpaidIds, setSelectedUnpaidIds] = useState<Set<string>>(
    () => new Set()
  );

  useEffect(() => {
    if (isOpen) {
      setDirectionHint(initialDirectionHint);
      if (
        storageSites.length > 0 &&
        !storageSites.some((s) => s.id === selectedSiteId)
      ) {
        setSelectedSiteId(getDefaultStorageSiteId(storageSites));
      }
    }
  }, [isOpen, initialDirectionHint, storageSites, selectedSiteId]);

  const catalogMap = useMemo(
    () => new Map(catalog.map((c) => [c.id, c])),
    [catalog]
  );

  const unpaidCandidates = useMemo<UnpaidCandidate[]>(() => {
    const list: UnpaidCandidate[] = [];

    // 1. Lots fournisseurs non payés (groupés par lot)
    for (const l of lots) {
      if (l.paymentStatus !== 'non_paye') continue;
      const cat = catalogMap.get(l.catalogId);
      const tva = 1 + (l.tvaRatePct ?? 20) / 100;
      const ht = l.coutUnitaireHT * l.qteCommandee + (l.shippingHT ?? 0);
      list.push({
        id: `lot:${l.id}`,
        kind: 'lot',
        rawId: l.id,
        ref: l.referenceFacture,
        counterparty: cat?.domaine ?? 'Domaine',
        amountTTC: Number((ht * tva).toFixed(2)),
        date: l.dateAchat,
      });
    }

    // 2. Factures clients émises impayées
    for (const inv of invoices) {
      if (
        inv.docType !== 'facture' ||
        inv.paymentStatus === 'paye' ||
        inv.creditNoteNumber
      ) {
        continue;
      }
      const client =
        inv.customerSnapshot.companyName ||
        `${inv.customerSnapshot.prenom} ${inv.customerSnapshot.nom}`.trim();
      list.push({
        id: `inv:${inv.id}`,
        kind: 'invoice',
        rawId: inv.id,
        ref: inv.invoiceNumber,
        counterparty: client,
        amountTTC: Number(inv.totalTTC.toFixed(2)),
        date: inv.date,
      });
    }

    // 3. Commandes non encore facturées mais impayées (regroupées par refCommande)
    const ordByRef = new Map<string, { total: number; client: string; date: string }>();
    for (const o of orders) {
      if (o.statut === 'annule' || o.source === 'perso' || o.invoiceId) continue;
      const unpaid = getOrderLineUnpaidTTC(o);
      if (unpaid <= 0.01) continue;
      const cur = ordByRef.get(o.refCommande) ?? {
        total: 0,
        client: `${o.prenomClient} ${o.nomClient}`.trim(),
        date: o.date,
      };
      cur.total += unpaid;
      ordByRef.set(o.refCommande, cur);
    }
    for (const [ref, info] of ordByRef.entries()) {
      list.push({
        id: `ord:${ref}`,
        kind: 'order',
        rawId: ref,
        ref,
        counterparty: info.client,
        amountTTC: Number(info.total.toFixed(2)),
        date: info.date,
      });
    }

    // 4. Charges d'exploitation à payer
    for (const exp of expenses) {
      if (exp.paymentStatus !== 'non_paye') continue;
      const ttc = exp.amountHT * (1 + exp.tvaRatePct / 100);
      list.push({
        id: `exp:${exp.id}`,
        kind: 'expense',
        rawId: exp.id,
        ref: exp.invoiceNumber || exp.label,
        counterparty: exp.supplier || exp.label,
        amountTTC: Number(ttc.toFixed(2)),
        date: exp.date,
      });
    }

    return list;
  }, [lots, invoices, orders, expenses, catalogMap]);

  if (!isOpen) return null;

  const loadFile = (file: File) => {
    setErrorMsg(null);
    setFileName(file.name);
    setMimeType(file.type || 'application/pdf');
    const reader = new FileReader();
    reader.onload = () => {
      const dataUrl = String(reader.result || '');
      const base64 = dataUrl.includes(',') ? dataUrl.split(',')[1] : dataUrl;
      setFileBase64(base64);
    };
    reader.readAsDataURL(file);
  };

  const handleFileChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (file) loadFile(file);
  };

  const handleDrop = (e: React.DragEvent<HTMLDivElement>) => {
    e.preventDefault();
    setIsDragging(false);
    const file = e.dataTransfer.files?.[0];
    if (file) loadFile(file);
  };

  const handleAnalyze = async () => {
    if (!fileBase64 && !textContent.trim()) {
      setErrorMsg(
        'Ajoutez un fichier (image/PDF) ou collez le texte d’une facture ou preuve de paiement.'
      );
      return;
    }

    setIsAnalyzing(true);
    setErrorMsg(null);
    setResult(null);

    try {
      const response = await fetch('/api/parse-invoice', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          fileBase64: fileBase64 || undefined,
          mimeType: mimeType || undefined,
          textContent: textContent.trim() || undefined,
          directionHint,
          catalogHints: catalog.map((c) => ({
            id: c.id,
            domaine: c.domaine,
            cuvee: c.cuvee,
            tarifAchatHT: c.tarifAchatHT,
            prixLbgTTC: c.prixLbgTTC,
          })),
          storageSiteHints: storageSites.map((s) => ({
            id: s.id,
            name: s.name,
            providerName: s.providerName,
            deliveryAddress: s.deliveryAddress,
          })),
          unpaidHints: unpaidCandidates.map((u) => ({
            id: u.id,
            kind: u.kind,
            ref: u.ref,
            counterparty: u.counterparty,
            amountTTC: u.amountTTC,
            date: u.date,
          })),
        }),
      });

      const rawBody = await response.text();
      let data: Record<string, unknown> = {};
      try {
        data = rawBody ? (JSON.parse(rawBody) as Record<string, unknown>) : {};
      } catch {
        throw new Error(
          `Réponse serveur invalide (HTTP ${response.status}). Vérifiez la connexion ou réessayez.`
        );
      }

      if (!response.ok) {
        throw new Error(
          (typeof data.error === 'string' && data.error) ||
            "Échec de l'analyse de la facture par le serveur."
        );
      }

      const findCatalogFallback = (domaine: string, cuvee: string): string => {
        const needle = normalizeSearchText(`${domaine} ${cuvee}`);
        const cuveeNeedle = normalizeSearchText(cuvee);
        if (!cuveeNeedle) return '';
        const exact = catalog.find(
          (c) =>
            normalizeSearchText(c.cuvee) === cuveeNeedle ||
            normalizeSearchText(`${c.domaine} ${c.cuvee}`) === needle
        );
        if (exact) return exact.id;
        const partial = catalog.find((c) => {
          const candCuvee = normalizeSearchText(c.cuvee);
          return (
            (candCuvee.length > 4 && cuveeNeedle.includes(candCuvee)) ||
            (cuveeNeedle.length > 4 && candCuvee.includes(cuveeNeedle))
          );
        });
        return partial?.id ?? '';
      };

      const parsed = data as Partial<ParsedInvoiceResult>;
      const tvaRatePct = Number(parsed.tvaRatePct ?? 20);
      const tvaFactor = 1 + tvaRatePct / 100;

      const rawKind = parsed.documentKind;
      const validKind: DocumentKind =
        rawKind === 'vente' ||
        rawKind === 'charge' ||
        rawKind === 'paiement' ||
        rawKind === 'achat'
          ? rawKind
          : parsed.direction === 'vente'
            ? 'vente'
            : 'achat';

      const detectedPayStatus: ParsedInvoiceResult['paymentStatusDetected'] =
        parsed.paymentStatusDetected === 'paye' ||
        parsed.paymentStatusDetected === 'partiel' ||
        parsed.paymentStatusDetected === 'non_paye'
          ? parsed.paymentStatusDetected
          : 'inconnu';

      const rawPayMethod = String(parsed.paymentMethod || '');
      const validPayMethod: PaymentMethod | '' = (
        ['virement', 'cb', 'helloasso', 'especes', 'cheque', 'autre'] as const
      ).includes(rawPayMethod as PaymentMethod)
        ? (rawPayMethod as PaymentMethod)
        : '';

      const rawCat = String(parsed.expenseCategory || 'stockage');
      const validExpCat: ExpenseCategory = (
        ['stockage', 'transport', 'emballage', 'commissions', 'degustation', 'autre'] as const
      ).includes(rawCat as ExpenseCategory)
        ? (rawCat as ExpenseCategory)
        : 'autre';

      const siteIds = new Set(storageSites.map((s) => s.id));
      const matchedSiteId =
        parsed.matchedStorageSiteId && siteIds.has(parsed.matchedStorageSiteId)
          ? parsed.matchedStorageSiteId
          : defaultSiteId;

      const invoiceNum =
        String(parsed.invoiceNumber || '') ||
        `FAC-${Date.now().toString().slice(-5)}`;
      const invoiceDate =
        String(parsed.invoiceDate || '') ||
        new Date().toISOString().slice(0, 10);

      // Compute matched unpaid candidates (from AI + deterministic fallback)
      const matchedSet = new Set<string>(
        Array.isArray(parsed.matchedUnpaidIds)
          ? parsed.matchedUnpaidIds.filter((id) =>
              unpaidCandidates.some((u) => u.id === id)
            )
          : []
      );
      const refNeedle = normalizeSearchText(
        String(parsed.referencedDocumentNumber || invoiceNum)
      );
      const partyNeedle = normalizeSearchText(String(parsed.counterpartyName || ''));
      const paidAmountNeedle =
        Number(parsed.amountPaidTTC ?? 0) > 0
          ? Number(parsed.amountPaidTTC)
          : Number(parsed.totalTTC ?? 0);
      for (const cand of unpaidCandidates) {
        const candRef = normalizeSearchText(cand.ref);
        const candParty = normalizeSearchText(cand.counterparty);
        if (refNeedle && candRef && (candRef.includes(refNeedle) || refNeedle.includes(candRef))) {
          matchedSet.add(cand.id);
        } else if (
          partyNeedle &&
          candParty &&
          (candParty.includes(partyNeedle) || partyNeedle.includes(candParty)) &&
          paidAmountNeedle > 0 &&
          Math.abs(cand.amountTTC - paidAmountNeedle) < 1
        ) {
          matchedSet.add(cand.id);
        }
      }

      // If user dropped an already-paid invoice matching an existing unpaid item, offer reconciliation directly
      const finalKind: DocumentKind =
        validKind !== 'paiement' &&
        detectedPayStatus === 'paye' &&
        matchedSet.size > 0 &&
        directionHint === 'auto'
          ? 'paiement'
          : validKind;

      const normalized: ParsedInvoiceResult = {
        documentKind: finalKind,
        direction:
          finalKind === 'vente' || parsed.direction === 'vente'
            ? 'vente'
            : 'achat',
        directionReason: String(parsed.directionReason || ''),
        counterpartyName: String(parsed.counterpartyName || ''),
        counterpartyEmail: String(parsed.counterpartyEmail || ''),
        invoiceNumber: invoiceNum,
        referencedDocumentNumber: String(parsed.referencedDocumentNumber || ''),
        invoiceDate,
        paymentStatusDetected: detectedPayStatus,
        paymentReason: String(parsed.paymentReason || ''),
        paymentMethod: validPayMethod,
        paidAt: String(parsed.paidAt || ''),
        paymentDueDate: String(parsed.paymentDueDate || ''),
        amountPaidTTC: Number(parsed.amountPaidTTC ?? 0),
        matchedUnpaidIds: Array.from(matchedSet),
        deliveryAddress: String(parsed.deliveryAddress || ''),
        matchedStorageSiteId: matchedSiteId,
        expenseCategory: validExpCat,
        expenseLabel:
          String(parsed.expenseLabel || '') ||
          `${EXPENSE_CAT_LABELS[validExpCat]} — ${String(parsed.counterpartyName || invoiceNum)}`,
        tvaRatePct,
        shippingTotalHT: Number(parsed.shippingTotalHT ?? 0),
        totalHT: Number(parsed.totalHT ?? 0),
        totalTVA: Number(parsed.totalTVA ?? 0),
        totalTTC: Number(parsed.totalTTC ?? 0),
        lines: Array.isArray(parsed.lines)
          ? parsed.lines.map((l: Partial<ParsedInvoiceLine>) => {
              const rawMatched = l.matchedCatalogId || '';
              const validMatched = catalog.some((c) => c.id === rawMatched)
                ? rawMatched
                : findCatalogFallback(
                    l.domaine || String(parsed.counterpartyName || ''),
                    l.cuvee || ''
                  );
              const ht = Number(l.unitPriceHT ?? 0);
              const ttc = Number(l.unitPriceTTC ?? 0);
              const unitPriceHT =
                ht > 0 ? ht : ttc > 0 ? Number((ttc / tvaFactor).toFixed(2)) : 0;
              const unitPriceTTC =
                ttc > 0 ? ttc : ht > 0 ? Number((ht * tvaFactor).toFixed(2)) : 0;
              return {
                matchedCatalogId: validMatched,
                domaine:
                  l.domaine || String(parsed.counterpartyName || '') || 'Domaine',
                cuvee: l.cuvee || 'Cuvée sans libellé',
                quantity: Math.max(1, Number(l.quantity ?? 1)),
                unitPriceHT,
                unitPriceTTC,
              };
            })
          : [],
      };

      setResult(normalized);
      setSelectedSiteId(matchedSiteId);
      setMarkAsPaid(
        detectedPayStatus === 'paye' || finalKind === 'paiement'
      );
      setPaymentMethod(validPayMethod || 'virement');
      setPaidAt(normalized.paidAt || invoiceDate);
      setPaymentDueDate(normalized.paymentDueDate || '');
      setSelectedUnpaidIds(matchedSet);
    } catch (err: unknown) {
      setErrorMsg(
        err instanceof Error
          ? err.message
          : "Erreur inattendue lors de l'analyse."
      );
    } finally {
      setIsAnalyzing(false);
    }
  };

  const recomputeTotals = (
    lines: ParsedInvoiceLine[],
    shippingTotalHT: number,
    tvaRatePct: number
  ) => {
    const winesHT = lines.reduce(
      (s, l) => s + l.unitPriceHT * l.quantity,
      0
    );
    const totalHT = Number((winesHT + shippingTotalHT).toFixed(2));
    const totalTVA = Number(((totalHT * tvaRatePct) / 100).toFixed(2));
    const totalTTC = Number((totalHT + totalTVA).toFixed(2));
    return { totalHT, totalTVA, totalTTC };
  };

  const updateLine = (idx: number, patch: Partial<ParsedInvoiceLine>) => {
    if (!result) return;
    const factor = 1 + result.tvaRatePct / 100;
    const nextLines = result.lines.map((l, i) => {
      if (i !== idx) return l;
      const merged = { ...l, ...patch };
      if (patch.unitPriceHT !== undefined && patch.unitPriceTTC === undefined) {
        merged.unitPriceTTC = Number((patch.unitPriceHT * factor).toFixed(2));
      } else if (
        patch.unitPriceTTC !== undefined &&
        patch.unitPriceHT === undefined
      ) {
        merged.unitPriceHT = Number((patch.unitPriceTTC / factor).toFixed(2));
      }
      return merged;
    });
    const totals = recomputeTotals(
      nextLines,
      result.shippingTotalHT,
      result.tvaRatePct
    );
    setResult({ ...result, lines: nextLines, ...totals });
  };

  const removeLine = (idx: number) => {
    if (!result) return;
    const nextLines = result.lines.filter((_, i) => i !== idx);
    const totals = recomputeTotals(
      nextLines,
      result.shippingTotalHT,
      result.tvaRatePct
    );
    setResult({ ...result, lines: nextLines, ...totals });
  };

  const toggleUnpaidSelection = (id: string) => {
    setSelectedUnpaidIds((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  };

  const handleConfirm = () => {
    if (!result) return;

    // Case 1: Payment reconciliation mode
    if (result.documentKind === 'paiement') {
      if (selectedUnpaidIds.size === 0) return;
      const lotIds: string[] = [];
      const invoiceIds: string[] = [];
      const orderRefs: string[] = [];
      const expenseIds: string[] = [];
      for (const composite of selectedUnpaidIds) {
        const sepIdx = composite.indexOf(':');
        if (sepIdx <= 0) continue;
        const kind = composite.slice(0, sepIdx);
        const rawId = composite.slice(sepIdx + 1);
        if (kind === 'lot') lotIds.push(rawId);
        else if (kind === 'inv') invoiceIds.push(rawId);
        else if (kind === 'ord') orderRefs.push(rawId);
        else if (kind === 'exp') expenseIds.push(rawId);
      }
      const totalMatched =
        lotIds.length + invoiceIds.length + orderRefs.length + expenseIds.length;
      onApplyPaymentReconciliation({
        lotIds,
        invoiceIds,
        orderRefs,
        expenseIds,
        paymentMethod,
        paidAt: paidAt || result.invoiceDate,
        summaryText: `Preuve de paiement rapprochée : ${totalMatched} pièce(s) passée(s) en « Payé ».`,
      });
      setResult(null);
      setTextContent('');
      setFileName(null);
      setFileBase64(null);
      onClose();
      return;
    }

    // Case 2: Operating Expense / Logistics Provider Invoice
    if (result.documentKind === 'charge') {
      const ts = new Date().toISOString();
      const computedHT =
        result.totalHT > 0
          ? result.totalHT
          : result.totalTTC > 0
            ? Number((result.totalTTC / (1 + result.tvaRatePct / 100)).toFixed(2))
            : 0;
      const expense: OperatingExpense = {
        id: `exp_ia_${Date.now()}`,
        date: result.invoiceDate,
        category: result.expenseCategory,
        label: result.expenseLabel || `Facture ${result.counterpartyName}`,
        supplier: result.counterpartyName || undefined,
        invoiceNumber: result.invoiceNumber || undefined,
        amountHT: computedHT,
        tvaRatePct: result.tvaRatePct,
        paymentStatus: markAsPaid ? 'paye' : 'non_paye',
        paymentDueDate: !markAsPaid && paymentDueDate ? paymentDueDate : undefined,
        paidAt: markAsPaid ? paidAt || result.invoiceDate : undefined,
        paymentMethod: markAsPaid ? paymentMethod : undefined,
        storageSiteId: selectedSiteId || undefined,
        notes: `Import IA (${result.invoiceNumber})`,
        createdByUid: currentUserUid,
        createdAt: ts,
        updatedAt: ts,
      };
      onApplyCharge(
        expense,
        `Charge « ${expense.label} » (${formatEUR(expense.amountHT)} HT · ${
          markAsPaid ? 'Réglée' : 'À payer'
        }) enregistrée dans Finances.`
      );
      setResult(null);
      setTextContent('');
      setFileName(null);
      setFileBase64(null);
      onClose();
      return;
    }

    if (result.lines.length === 0) return;

    const newCatalogItems: WineCatalogItem[] = [];
    const totalBottles = result.lines.reduce((s, l) => s + l.quantity, 0);
    const shippingPerBottle =
      totalBottles > 0 ? result.shippingTotalHT / totalBottles : 0;

    const resolvedIds = result.lines.map((line, idx) => {
      if (line.matchedCatalogId) {
        const exists = catalog.some((c) => c.id === line.matchedCatalogId);
        if (exists) return line.matchedCatalogId;
      }
      const created: WineCatalogItem = {
        id: `cat_ia_${Date.now()}_${idx}`,
        vente:
          result.documentKind === 'achat'
            ? `Achat ${line.domaine}`
            : 'Vente Facture IA',
        domaine: line.domaine || result.counterpartyName || 'Domaine',
        cuvee: line.cuvee,
        reference: `${line.domaine} - ${line.cuvee}`,
        region: 'À classer',
        color: 'Blanc',
        tarifAchatHT:
          result.documentKind === 'achat'
            ? line.unitPriceHT
            : Math.max(0, Number(((line.unitPriceTTC / 1.2 - 4.5) * 0.9).toFixed(2))),
        prixLbgTTC:
          result.documentKind === 'vente'
            ? line.unitPriceTTC
            : Math.round((line.unitPriceHT / 0.9 + 4.5) * 1.2),
        benchTTC: null,
        benchSource: 'À renseigner',
        dispoPublic: false,
        notes: `Créée via lecture IA facture ${result.invoiceNumber}`,
      };
      newCatalogItems.push(created);
      return created.id;
    });

    if (result.documentKind === 'achat') {
      const newLots: SupplierLot[] = result.lines.map((line, idx) => ({
        id: `lot_ia_${Date.now()}_${idx}`,
        catalogId: resolvedIds[idx],
        storageSiteId: selectedSiteId || undefined,
        dateAchat: result.invoiceDate,
        typeAchat: achatLotType,
        qteCommandee: line.quantity,
        qteRecue: achatLotStatus === 'recu_cave' ? line.quantity : 0,
        coutUnitaireHT: line.unitPriceHT,
        tvaRatePct: result.tvaRatePct,
        shippingHT: Number((shippingPerBottle * line.quantity).toFixed(2)),
        statutLot: achatLotStatus,
        referenceFacture: result.invoiceNumber,
        paymentStatus: markAsPaid ? 'paye' : 'non_paye',
        paymentDueDate: !markAsPaid && paymentDueDate ? paymentDueDate : undefined,
        paidAt: markAsPaid ? paidAt || result.invoiceDate : undefined,
        notes: `Import IA (${result.counterpartyName})`,
      }));

      onApplyAchat(
        newLots,
        newCatalogItems,
        `Facture d'achat ${result.invoiceNumber} intégrée (${
          markAsPaid ? 'Réglée' : 'À payer'
        }) : +${totalBottles} bouteille(s).`
      );
    } else {
      const nameParts = result.counterpartyName.trim().split(/\s+/);
      const prenomClient = nameParts.length > 1 ? nameParts[0] : '';
      const nomClient =
        nameParts.length > 1
          ? nameParts.slice(1).join(' ')
          : result.counterpartyName || 'Client';

      const newOrders: OrderLine[] = result.lines.map((line, idx) => ({
        id: `ord_ia_${Date.now()}_${idx}`,
        date: result.invoiceDate,
        refCommande: result.invoiceNumber,
        invoiceNumber: result.invoiceNumber,
        vente: 'Vente Facturée',
        nomClient,
        prenomClient,
        emailClient: result.counterpartyEmail || '',
        catalogId: resolvedIds[idx],
        produitLabel: line.cuvee,
        prixUnitaireTTC: line.unitPriceTTC,
        tvaRatePct: result.tvaRatePct,
        qte: line.quantity,
        qteRemise: venteOrderStatus === 'remis_client' ? line.quantity : 0,
        statut: venteOrderStatus,
        source: 'facture_ia',
        paymentStatus: markAsPaid ? 'paye' : 'en_attente',
        paymentMethod: markAsPaid ? paymentMethod : undefined,
        paidAt: markAsPaid ? paidAt || result.invoiceDate : undefined,
        deliveryMode: result.deliveryAddress ? 'expedition' : 'remise_main',
        deliveryAddress: result.deliveryAddress || undefined,
        storageSiteId: selectedSiteId || undefined,
        notes: `Import IA facture client ${result.invoiceNumber}`,
      }));

      onApplyVente(
        newOrders,
        newCatalogItems,
        `Facture client ${result.invoiceNumber} intégrée (${
          markAsPaid ? 'Payée' : 'À encaisser'
        }) : -${totalBottles} bouteille(s).`
      );
    }

    setResult(null);
    setTextContent('');
    setFileName(null);
    setFileBase64(null);
    onClose();
  };

  const canConfirm =
    Boolean(result) &&
    (result?.documentKind === 'paiement'
      ? selectedUnpaidIds.size > 0
      : result?.documentKind === 'charge'
        ? result.totalHT > 0 || result.totalTTC > 0
        : (result?.lines.length ?? 0) > 0);

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/45 p-4"
      role="dialog"
      aria-modal="true"
      aria-labelledby="ia-invoice-title"
    >
      <div className="w-full max-w-5xl max-h-[92vh] flex flex-col bg-white border border-[#E5E4DF] rounded-xl shadow-2xl overflow-hidden">
        {/* Header */}
        <div className="flex items-center justify-between px-6 py-4 border-b border-[#E5E4DF]">
          <div>
            <h2
              id="ia-invoice-title"
              className="text-xl font-semibold text-[#141413] flex items-center gap-2"
            >
              <Sparkles className="w-5 h-5 text-[#721C24]" />
              <span>Facture IA &amp; Rapprochement Paiements</span>
            </h2>
            <p className="text-sm text-[#6B6B66] mt-0.5">
              Glissez un PDF ou une photo (facture domaine, client, prestataire logistique ou preuve de virement) : l’IA extrait tout et met à jour stocks, charges et paiements.
            </p>
          </div>
          <button
            onClick={onClose}
            className="p-2 text-[#6B6B66] hover:text-[#141413] hover:bg-[#F6F6F4] rounded-lg cursor-pointer"
            aria-label="Fermer"
          >
            <X className="w-5 h-5" />
          </button>
        </div>

        {/* Body */}
        <div className="flex-1 overflow-y-auto p-6 space-y-5">
          {/* Step 1: Direction Selector + Drag & Drop Upload */}
          <div className="grid grid-cols-1 lg:grid-cols-3 gap-4">
            <div className="lg:col-span-3 flex flex-wrap items-center justify-between gap-3 p-3.5 bg-[#FAF9F7] border border-[#E5E4DF] rounded-lg">
              <div className="text-xs font-medium text-[#141413]">
                Type de document :
              </div>
              <div className="flex flex-wrap items-center gap-1 p-1 bg-[#ECEAE4] rounded-lg">
                {(
                  [
                    ['auto', 'Auto (IA)', null],
                    ['achat', 'Achat vin (+ Stock)', ArrowDownLeft],
                    ['vente', 'Vente client (- Stock)', ArrowUpRight],
                    ['charge', 'Charge / Prestataire', Receipt],
                    ['paiement', 'Preuve de paiement', CreditCard],
                  ] as const
                ).map(([mode, label, Icon]) => (
                  <button
                    key={mode}
                    type="button"
                    onClick={() => setDirectionHint(mode)}
                    className={`inline-flex items-center gap-1.5 px-2.5 py-1.5 text-xs font-medium rounded-md transition-colors cursor-pointer ${
                      directionHint === mode
                        ? mode === 'vente'
                          ? 'bg-[#721C24] text-white shadow-sm'
                          : mode === 'achat'
                            ? 'bg-[#15803D] text-white shadow-sm'
                            : 'bg-[#141413] text-white shadow-sm'
                        : 'text-[#4B4B46] hover:bg-white/60'
                    }`}
                  >
                    {Icon && <Icon className="w-3.5 h-3.5" />}
                    <span>{label}</span>
                  </button>
                ))}
              </div>
            </div>

            {/* Drag & drop file upload */}
            <div
              onDragOver={(e) => {
                e.preventDefault();
                setIsDragging(true);
              }}
              onDragLeave={() => setIsDragging(false)}
              onDrop={handleDrop}
              className={`border-2 border-dashed rounded-lg p-4 flex flex-col justify-between transition-colors ${
                isDragging
                  ? 'border-[#721C24] bg-[#FDF8F8]'
                  : 'border-[#D8D6D0] bg-[#FAF9F7]'
              }`}
            >
              <div>
                <div className="text-xs font-medium text-[#141413] mb-1">
                  1. Glisser-déposer un PDF ou photo
                </div>
                <p className="text-xs text-[#6B6B66]">
                  Facture vigneron, client, prestataire logistique ou avis de virement (.pdf, .png, .jpg).
                </p>
              </div>

              <div className="mt-4 space-y-2">
                <label className="w-full flex items-center justify-center gap-2 px-4 py-2 text-xs font-medium text-[#141413] bg-white hover:bg-[#ECEAE4] border border-[#D8D6D0] rounded-lg cursor-pointer transition-colors">
                  <Upload className="w-4 h-4 text-[#721C24]" />
                  <span>
                    {fileName ? 'Changer le fichier' : 'Choisir un fichier'}
                  </span>
                  <input
                    type="file"
                    accept="application/pdf,image/*"
                    onChange={handleFileChange}
                    className="hidden"
                  />
                </label>
                {fileName && (
                  <div className="flex items-center justify-between text-xs text-[#15803D] bg-white px-2.5 py-1.5 border border-[#BBF7D0] rounded">
                    <span className="truncate flex items-center gap-1.5">
                      <FileText className="w-3.5 h-3.5 shrink-0" />
                      {fileName}
                    </span>
                    <button
                      type="button"
                      onClick={() => {
                        setFileName(null);
                        setFileBase64(null);
                        setMimeType(null);
                      }}
                      className="text-[#6B6B66] hover:text-[#141413] ml-2"
                    >
                      ×
                    </button>
                  </div>
                )}
              </div>
            </div>

            {/* Text paste */}
            <div className="lg:col-span-2 space-y-2">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <label className="text-xs font-medium text-[#141413]">
                  2. Ou coller le texte d’une facture / avis de paiement
                </label>
                <div className="flex items-center gap-2">
                  <button
                    type="button"
                    onClick={() => {
                      setTextContent(SAMPLE_PURCHASE_INVOICE);
                      setDirectionHint('auto');
                      setResult(null);
                    }}
                    className="text-xs font-medium text-[#15803D] hover:underline cursor-pointer"
                  >
                    Tester facture Achat
                  </button>
                  <span aria-hidden="true" className="text-[#C7C5BE]">
                    ·
                  </span>
                  <button
                    type="button"
                    onClick={() => {
                      setTextContent(SAMPLE_SALE_INVOICE);
                      setDirectionHint('auto');
                      setResult(null);
                    }}
                    className="text-xs font-medium text-[#721C24] hover:underline cursor-pointer"
                  >
                    Tester facture Vente
                  </button>
                </div>
              </div>
              <textarea
                rows={5}
                value={textContent}
                onChange={(e) => setTextContent(e.target.value)}
                placeholder="Collez ici le texte d'une facture, d'un avis de virement ou d'une facture de stockage…"
                className="w-full p-3 text-xs font-mono-num bg-[#FAF9F7] border border-[#D8D6D0] rounded-lg focus:outline-none focus:border-[#721C24] focus:bg-white"
              />
              <div className="flex justify-end">
                <button
                  type="button"
                  disabled={isAnalyzing || (!fileBase64 && !textContent.trim())}
                  onClick={handleAnalyze}
                  className="inline-flex items-center gap-2 px-4 py-2 text-xs font-medium text-white bg-[#141413] hover:bg-[#2A2A28] disabled:opacity-40 rounded-lg transition-colors cursor-pointer"
                >
                  {isAnalyzing ? (
                    <Loader2 className="w-3.5 h-3.5 animate-spin" />
                  ) : (
                    <Sparkles className="w-3.5 h-3.5" />
                  )}
                  <span>
                    {isAnalyzing
                      ? 'Analyse en cours…'
                      : 'Analyser le document avec l’IA'}
                  </span>
                </button>
              </div>
            </div>
          </div>

          {errorMsg && (
            <div className="p-3.5 text-sm text-[#B91C1C] bg-[#FEF2F2] border border-[#FECACA] rounded-lg">
              {errorMsg}
            </div>
          )}

          {/* Step 2: Verification Panel */}
          {result && (
            <div className="space-y-4 pt-2 border-t border-[#E5E4DF]">
              {result.documentKind !== 'paiement' &&
                existingInvoiceRefs?.has(result.invoiceNumber.trim()) && (
                  <div className="p-3 text-xs text-[#92400E] bg-[#FFFBEB] border border-[#FDE68A] rounded-lg flex flex-wrap items-center justify-between gap-2">
                    <span>
                      La référence{' '}
                      <span className="font-mono-num font-semibold">
                        {result.invoiceNumber}
                      </span>{' '}
                      existe déjà dans votre historique. S’il s’agit d’une preuve de règlement, basculez sur « Preuve paiement ».
                    </span>
                    <button
                      type="button"
                      onClick={() =>
                        setResult({ ...result, documentKind: 'paiement' })
                      }
                      className="px-2.5 py-1 rounded bg-[#92400E] text-white font-medium cursor-pointer"
                    >
                      Passer en rapprochement paiement
                    </button>
                  </div>
                )}

              {/* Action Banner + Switcher */}
              <div
                className={`p-4 rounded-xl border flex flex-col lg:flex-row lg:items-center justify-between gap-4 ${
                  result.documentKind === 'achat'
                    ? 'bg-[#F0FDF4] border-[#BBF7D0]'
                    : result.documentKind === 'vente'
                      ? 'bg-[#FDF2F4] border-[#F5C2C7]'
                      : result.documentKind === 'charge'
                        ? 'bg-[#EFF6FF] border-[#BFDBFE]'
                        : 'bg-[#FFFBEB] border-[#FDE68A]'
                }`}
              >
                <div className="space-y-1">
                  <div className="text-sm font-semibold text-[#141413]">
                    {result.documentKind === 'achat' &&
                      'ENTRÉE DE STOCK — Facture d’achat fournisseur'}
                    {result.documentKind === 'vente' &&
                      'SORTIE DE STOCK — Facture de vente client'}
                    {result.documentKind === 'charge' &&
                      'CHARGE D’EXPLOITATION — Prestataire / Frais généraux'}
                    {result.documentKind === 'paiement' &&
                      'PREUVE DE PAIEMENT — Rapprochement & mise à jour statut'}
                  </div>
                  <p className="text-xs text-[#141413]/80">
                    {result.directionReason}
                  </p>
                </div>

                <div className="flex flex-wrap items-center gap-1 p-1 bg-white/85 border border-[#D8D6D0] rounded-lg shrink-0">
                  {(
                    [
                      ['achat', '+ Achat'],
                      ['vente', '- Vente'],
                      ['charge', 'Charge'],
                      ['paiement', 'Paiement'],
                    ] as const
                  ).map(([k, lbl]) => (
                    <button
                      key={k}
                      type="button"
                      onClick={() =>
                        setResult({
                          ...result,
                          documentKind: k,
                          direction: k === 'vente' ? 'vente' : 'achat',
                        })
                      }
                      className={`px-2.5 py-1 text-xs font-medium rounded cursor-pointer ${
                        result.documentKind === k
                          ? 'bg-[#18181B] text-white'
                          : 'text-[#6B6B66]'
                      }`}
                    >
                      {lbl}
                    </button>
                  ))}
                </div>
              </div>

              {/* Payment Detection Strip */}
              <div className="p-3.5 rounded-xl border border-[#E5E4DF] bg-[#FAF9F7] space-y-3">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="flex items-center gap-2 text-xs">
                    <CheckCircle2
                      className={`w-4 h-4 ${
                        markAsPaid ? 'text-[#15803D]' : 'text-[#B45309]'
                      }`}
                    />
                    <span className="font-semibold text-[#18181B]">
                      Statut de paiement détecté :{' '}
                      <span
                        className={
                          markAsPaid ? 'text-[#15803D]' : 'text-[#B45309]'
                        }
                      >
                        {markAsPaid ? 'Payé / Acquitté' : 'À payer / À encaisser'}
                      </span>
                    </span>
                    {result.paymentReason && (
                      <span className="text-[#6B6A65]">
                        ({result.paymentReason})
                      </span>
                    )}
                  </div>
                  <label className="flex items-center gap-2 text-xs font-medium cursor-pointer">
                    <input
                      type="checkbox"
                      checked={markAsPaid}
                      onChange={(e) => setMarkAsPaid(e.target.checked)}
                      className="accent-[#15803D]"
                    />
                    Marquer automatiquement comme réglé / payé
                  </label>
                </div>

                <div className="grid grid-cols-2 sm:grid-cols-4 gap-3 text-xs">
                  <div>
                    <label className="block text-[11px] font-medium text-[#6B6B66] mb-1">
                      Mode de règlement
                    </label>
                    <select
                      value={paymentMethod}
                      onChange={(e) =>
                        setPaymentMethod(e.target.value as PaymentMethod)
                      }
                      className="w-full px-2.5 py-1.5 bg-white border border-[#D8D6D0] rounded-md"
                    >
                      <option value="virement">Virement</option>
                      <option value="cb">Carte bancaire</option>
                      <option value="helloasso">HelloAsso</option>
                      <option value="cheque">Chèque</option>
                      <option value="especes">Espèces</option>
                      <option value="autre">Autre</option>
                    </select>
                  </div>
                  {markAsPaid ? (
                    <div>
                      <label className="block text-[11px] font-medium text-[#6B6B66] mb-1">
                        Date de règlement
                      </label>
                      <input
                        type="date"
                        value={paidAt}
                        onChange={(e) => setPaidAt(e.target.value)}
                        className="w-full px-2.5 py-1.5 bg-white border border-[#D8D6D0] rounded-md font-mono"
                      />
                    </div>
                  ) : (
                    <div>
                      <label className="block text-[11px] font-medium text-[#6B6B66] mb-1">
                        Échéance de paiement
                      </label>
                      <input
                        type="date"
                        value={paymentDueDate}
                        onChange={(e) => setPaymentDueDate(e.target.value)}
                        className="w-full px-2.5 py-1.5 bg-white border border-[#D8D6D0] rounded-md font-mono"
                      />
                    </div>
                  )}
                  <div className="col-span-2">
                    <label className="block text-[11px] font-medium text-[#6B6B66] mb-1">
                      Adresse de livraison détectée
                    </label>
                    <input
                      value={result.deliveryAddress}
                      onChange={(e) =>
                        setResult({ ...result, deliveryAddress: e.target.value })
                      }
                      placeholder="Adresse de livraison client ou cave…"
                      className="w-full px-2.5 py-1.5 bg-white border border-[#D8D6D0] rounded-md"
                    />
                  </div>
                </div>
              </div>

              {/* MODE PAIEMENT : Rapprochement contre pièces impayées */}
              {result.documentKind === 'paiement' && (
                <div className="space-y-3">
                  <div className="flex items-center justify-between">
                    <h3 className="text-xs font-semibold uppercase tracking-wider text-[#6B6B66]">
                      Sélectionnez les pièces à passer en « Payé » ({unpaidCandidates.length} impayée{unpaidCandidates.length > 1 ? 's' : ''})
                    </h3>
                    <span className="text-xs font-mono font-semibold text-[#15803D]">
                      {selectedUnpaidIds.size} sélectionnée(s)
                    </span>
                  </div>
                  <div className="border border-[#E5E4DF] rounded-lg divide-y divide-[#E5E4DF] max-h-64 overflow-y-auto">
                    {unpaidCandidates.map((cand) => {
                      const checked = selectedUnpaidIds.has(cand.id);
                      const isSuggested = result.matchedUnpaidIds.includes(cand.id);
                      const kindLabel =
                        cand.kind === 'lot'
                          ? 'Lot domaine'
                          : cand.kind === 'invoice'
                            ? 'Facture client'
                            : cand.kind === 'order'
                              ? 'Commande client'
                              : 'Charge prestataire';
                      return (
                        <label
                          key={cand.id}
                          className={`p-3 flex items-center justify-between gap-3 text-xs cursor-pointer ${
                            checked ? 'bg-[#F0FDF4]' : 'hover:bg-[#FAF9F6]'
                          }`}
                        >
                          <div className="flex items-center gap-3 min-w-0">
                            <input
                              type="checkbox"
                              checked={checked}
                              onChange={() => toggleUnpaidSelection(cand.id)}
                              className="accent-[#15803D]"
                            />
                            <div className="min-w-0">
                              <div className="font-medium text-[#18181B] flex items-center gap-2">
                                <span className="font-mono">{cand.ref}</span>
                                <span className="px-1.5 py-0.5 rounded bg-[#ECEAE4] text-[10px]">
                                  {kindLabel}
                                </span>
                                {isSuggested && (
                                  <span className="px-1.5 py-0.5 rounded bg-[#BBF7D0] text-[#166534] text-[10px] font-semibold">
                                    Suggéré par l’IA
                                  </span>
                                )}
                              </div>
                              <div className="text-[#6B6B66] truncate">
                                {cand.counterparty} · {formatDateFR(cand.date)}
                              </div>
                            </div>
                          </div>
                          <div className="font-mono font-semibold text-[#18181B] shrink-0">
                            {formatEUR(cand.amountTTC)} TTC
                          </div>
                        </label>
                      );
                    })}
                    {unpaidCandidates.length === 0 && (
                      <div className="p-6 text-center text-xs text-[#6B6B66]">
                        Aucune pièce impayée en attente dans l’application.
                      </div>
                    )}
                  </div>
                </div>
              )}

              {/* MODE CHARGE / PRESTATAIRE */}
              {result.documentKind === 'charge' && (
                <div className="grid grid-cols-1 sm:grid-cols-3 gap-3 text-xs">
                  <div>
                    <label className="block text-[11px] font-medium text-[#6B6B66] mb-1">
                      Catégorie de charge
                    </label>
                    <select
                      value={result.expenseCategory}
                      onChange={(e) =>
                        setResult({
                          ...result,
                          expenseCategory: e.target.value as ExpenseCategory,
                        })
                      }
                      className="w-full px-2.5 py-1.5 bg-white border border-[#D8D6D0] rounded-md"
                    >
                      {Object.entries(EXPENSE_CAT_LABELS).map(([k, l]) => (
                        <option key={k} value={k}>
                          {l}
                        </option>
                      ))}
                    </select>
                  </div>
                  <div className="sm:col-span-2">
                    <label className="block text-[11px] font-medium text-[#6B6B66] mb-1">
                      Libellé de la charge
                    </label>
                    <input
                      value={result.expenseLabel}
                      onChange={(e) =>
                        setResult({ ...result, expenseLabel: e.target.value })
                      }
                      className="w-full px-2.5 py-1.5 bg-white border border-[#D8D6D0] rounded-md"
                    />
                  </div>
                  <div>
                    <label className="block text-[11px] font-medium text-[#6B6B66] mb-1">
                      Prestataire / Fournisseur
                    </label>
                    <input
                      value={result.counterpartyName}
                      onChange={(e) =>
                        setResult({
                          ...result,
                          counterpartyName: e.target.value,
                        })
                      }
                      className="w-full px-2.5 py-1.5 bg-white border border-[#D8D6D0] rounded-md"
                    />
                  </div>
                  <div>
                    <label className="block text-[11px] font-medium text-[#6B6B66] mb-1">
                      N° Facture · Date
                    </label>
                    <div className="flex gap-1.5">
                      <input
                        value={result.invoiceNumber}
                        onChange={(e) =>
                          setResult({ ...result, invoiceNumber: e.target.value })
                        }
                        className="w-1/2 px-2 py-1.5 bg-white border border-[#D8D6D0] rounded-md font-mono"
                      />
                      <input
                        type="date"
                        value={result.invoiceDate}
                        onChange={(e) =>
                          setResult({ ...result, invoiceDate: e.target.value })
                        }
                        className="w-1/2 px-2 py-1.5 bg-white border border-[#D8D6D0] rounded-md font-mono"
                      />
                    </div>
                  </div>
                  <div>
                    <label className="block text-[11px] font-medium text-[#6B6B66] mb-1">
                      Montant HT (€) · TVA (%) · Site lié
                    </label>
                    <div className="flex gap-1.5">
                      <input
                        type="number"
                        step="0.01"
                        value={result.totalHT}
                        onChange={(e) =>
                          setResult({
                            ...result,
                            totalHT: Number(e.target.value) || 0,
                          })
                        }
                        className="w-24 px-2 py-1.5 bg-white border border-[#D8D6D0] rounded-md font-mono"
                      />
                      <input
                        type="number"
                        step="0.5"
                        value={result.tvaRatePct}
                        onChange={(e) =>
                          setResult({
                            ...result,
                            tvaRatePct: Number(e.target.value) || 0,
                          })
                        }
                        className="w-16 px-2 py-1.5 bg-white border border-[#D8D6D0] rounded-md font-mono"
                      />
                      <select
                        value={selectedSiteId}
                        onChange={(e) => setSelectedSiteId(e.target.value)}
                        className="flex-1 px-2 py-1.5 bg-white border border-[#D8D6D0] rounded-md"
                      >
                        {storageSites.map((s) => (
                          <option key={s.id} value={s.id}>
                            {s.name}
                          </option>
                        ))}
                      </select>
                    </div>
                  </div>
                </div>
              )}

              {/* MODE ACHAT / VENTE : Metadata & Lines */}
              {(result.documentKind === 'achat' ||
                result.documentKind === 'vente') && (
                <>
                  <div className="grid grid-cols-2 md:grid-cols-6 gap-3">
                    <div className="col-span-2 md:col-span-1">
                      <label className="block text-[11px] font-medium text-[#6B6B66] mb-1">
                        {result.documentKind === 'achat'
                          ? 'Fournisseur / Domaine'
                          : 'Client'}
                      </label>
                      <input
                        type="text"
                        value={result.counterpartyName}
                        onChange={(e) =>
                          setResult({
                            ...result,
                            counterpartyName: e.target.value,
                          })
                        }
                        className="w-full px-2.5 py-1.5 text-xs bg-white border border-[#D8D6D0] rounded-md"
                      />
                    </div>
                    <div>
                      <label className="block text-[11px] font-medium text-[#6B6B66] mb-1">
                        N° Facture
                      </label>
                      <input
                        type="text"
                        value={result.invoiceNumber}
                        onChange={(e) =>
                          setResult({ ...result, invoiceNumber: e.target.value })
                        }
                        className="w-full px-2.5 py-1.5 text-xs font-mono-num bg-white border border-[#D8D6D0] rounded-md"
                      />
                    </div>
                    <div>
                      <label className="block text-[11px] font-medium text-[#6B6B66] mb-1">
                        Date facture
                      </label>
                      <input
                        type="date"
                        value={result.invoiceDate}
                        onChange={(e) =>
                          setResult({ ...result, invoiceDate: e.target.value })
                        }
                        className="w-full px-2.5 py-1.5 text-xs font-mono-num bg-white border border-[#D8D6D0] rounded-md"
                      />
                    </div>
                    <div>
                      <label className="block text-[11px] font-medium text-[#6B6B66] mb-1">
                        TVA (%) &amp; Port HT
                      </label>
                      <div className="flex gap-1.5">
                        <input
                          type="number"
                          value={result.tvaRatePct}
                          onChange={(e) =>
                            setResult({
                              ...result,
                              tvaRatePct: Number(e.target.value),
                            })
                          }
                          className="w-16 px-2 py-1.5 text-xs font-mono-num bg-white border border-[#D8D6D0] rounded-md"
                        />
                        <input
                          type="number"
                          step="0.5"
                          value={result.shippingTotalHT}
                          onChange={(e) =>
                            setResult({
                              ...result,
                              shippingTotalHT: Number(e.target.value),
                            })
                          }
                          className="w-full px-2 py-1.5 text-xs font-mono-num bg-white border border-[#D8D6D0] rounded-md"
                        />
                      </div>
                    </div>
                    <div>
                      <label className="block text-[11px] font-medium text-[#6B6B66] mb-1">
                        {result.documentKind === 'achat'
                          ? 'Lieu de réception'
                          : 'Cave de sortie'}
                      </label>
                      <select
                        value={selectedSiteId}
                        onChange={(e) => setSelectedSiteId(e.target.value)}
                        className="w-full px-2 py-1.5 text-xs bg-white border border-[#D8D6D0] rounded-md"
                      >
                        {storageSites.map((s) => (
                          <option key={s.id} value={s.id}>
                            {s.name}
                          </option>
                        ))}
                      </select>
                    </div>
                    <div>
                      <label className="block text-[11px] font-medium text-[#6B6B66] mb-1">
                        {result.documentKind === 'achat'
                          ? 'Type & Statut lot'
                          : 'Statut livraison'}
                      </label>
                      {result.documentKind === 'achat' ? (
                        <div className="flex gap-1">
                          <select
                            value={achatLotType}
                            onChange={(e) =>
                              setAchatLotType(e.target.value as LotType)
                            }
                            className="w-1/2 px-1.5 py-1.5 text-xs bg-white border border-[#D8D6D0] rounded-md"
                          >
                            <option value="avance">Avance</option>
                            <option value="allocation">Alloc.</option>
                            <option value="cave">Cave</option>
                          </select>
                          <select
                            value={achatLotStatus}
                            onChange={(e) =>
                              setAchatLotStatus(e.target.value as LotStatus)
                            }
                            className="w-1/2 px-1.5 py-1.5 text-xs bg-white border border-[#D8D6D0] rounded-md"
                          >
                            <option value="recu_cave">Reçu</option>
                            <option value="en_transit">Transit</option>
                            <option value="commande_payee">Cmd</option>
                          </select>
                        </div>
                      ) : (
                        <select
                          value={venteOrderStatus}
                          onChange={(e) =>
                            setVenteOrderStatus(e.target.value as OrderStatus)
                          }
                          className="w-full px-2 py-1.5 text-xs bg-white border border-[#D8D6D0] rounded-md"
                        >
                          <option value="remis_client">Remis au client</option>
                          <option value="recu_lbg">Prêt en cave (LBG)</option>
                          <option value="attente_reception">
                            En attente domaine
                          </option>
                        </select>
                      )}
                    </div>
                  </div>

                  {/* Extracted Lines Table */}
                  <div className="border border-[#E5E4DF] rounded-lg overflow-hidden">
                    <table className="w-full text-left border-collapse text-xs">
                      <thead>
                        <tr className="bg-[#FAF9F7] text-[#6B6B66] border-b border-[#E5E4DF]">
                          <th className="py-2.5 px-3 font-medium">
                            Cuvée extraite
                          </th>
                          <th className="py-2.5 px-3 font-medium">
                            Rattachement Catalogue
                          </th>
                          <th className="py-2.5 px-3 font-medium text-right">
                            Qté
                          </th>
                          <th className="py-2.5 px-3 font-medium text-right">
                            PU HT (€)
                          </th>
                          <th className="py-2.5 px-3 font-medium text-right">
                            PU TTC (€)
                          </th>
                          <th className="py-2.5 px-3 font-medium text-right">
                            Total ligne
                          </th>
                          <th className="py-2.5 px-2 font-medium w-8"></th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-[#ECEAE4]">
                        {result.lines.map((line, idx) => (
                          <tr key={idx}>
                            <td className="py-2 px-3">
                              <div className="font-medium text-[#141413]">
                                {line.cuvee}
                              </div>
                              <div className="text-[11px] text-[#6B6B66]">
                                {line.domaine}
                              </div>
                            </td>
                            <td className="py-2 px-3">
                              <select
                                value={line.matchedCatalogId}
                                onChange={(e) =>
                                  updateLine(idx, {
                                    matchedCatalogId: e.target.value,
                                  })
                                }
                                className={`w-full max-w-[230px] px-2 py-1 text-xs rounded border ${
                                  line.matchedCatalogId
                                    ? 'border-[#D8D6D0] bg-white'
                                    : 'border-[#F59E0B] bg-[#FFFBEB]'
                                }`}
                              >
                                <option value="">
                                  + Créer cette cuvée au catalogue
                                </option>
                                {catalog.map((c) => (
                                  <option key={c.id} value={c.id}>
                                    {c.domaine} — {c.cuvee}
                                  </option>
                                ))}
                              </select>
                            </td>
                            <td className="py-2 px-3 text-right">
                              <input
                                type="number"
                                min={1}
                                value={line.quantity}
                                onChange={(e) =>
                                  updateLine(idx, {
                                    quantity: Math.max(1, Number(e.target.value)),
                                  })
                                }
                                className="w-16 px-2 py-1 text-right font-mono-num border border-[#D8D6D0] rounded"
                              />
                            </td>
                            <td className="py-2 px-3 text-right">
                              <input
                                type="number"
                                step="0.01"
                                value={line.unitPriceHT}
                                onChange={(e) =>
                                  updateLine(idx, {
                                    unitPriceHT: Number(e.target.value),
                                  })
                                }
                                className="w-20 px-2 py-1 text-right font-mono-num border border-[#D8D6D0] rounded"
                              />
                            </td>
                            <td className="py-2 px-3 text-right">
                              <input
                                type="number"
                                step="0.01"
                                value={line.unitPriceTTC}
                                onChange={(e) =>
                                  updateLine(idx, {
                                    unitPriceTTC: Number(e.target.value),
                                  })
                                }
                                className="w-20 px-2 py-1 text-right font-mono-num border border-[#D8D6D0] rounded"
                              />
                            </td>
                            <td className="py-2 px-3 text-right font-mono-num font-medium">
                              {formatEUR(
                                (result.documentKind === 'achat'
                                  ? line.unitPriceHT
                                  : line.unitPriceTTC) * line.quantity
                              )}
                            </td>
                            <td className="py-2 px-2 text-right">
                              <button
                                type="button"
                                onClick={() => removeLine(idx)}
                                className="p-1 text-[#9E9B93] hover:text-[#B91C1C] rounded cursor-pointer"
                                title="Retirer cette ligne"
                                aria-label="Retirer cette ligne"
                              >
                                <Trash2 className="w-3.5 h-3.5" />
                              </button>
                            </td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>

                  <div className="flex flex-wrap items-center justify-between gap-4 text-xs text-[#6B6B66] bg-[#FAF9F7] px-4 py-2.5 rounded-lg border border-[#E5E4DF] tabular-nums">
                    <div>
                      Total HT :{' '}
                      <span className="font-semibold text-[#141413]">
                        {formatEUR(result.totalHT)}
                      </span>
                    </div>
                    <div>
                      TVA ({result.tvaRatePct} %) :{' '}
                      <span className="font-semibold text-[#141413]">
                        {formatEUR(result.totalTVA)}
                      </span>
                    </div>
                    <div>
                      Port HT :{' '}
                      <span className="font-semibold text-[#141413]">
                        {formatEUR(result.shippingTotalHT)}
                      </span>
                    </div>
                    <div>
                      Total TTC :{' '}
                      <span className="font-semibold text-[#141413]">
                        {formatEUR(result.totalTTC)}
                      </span>
                    </div>
                  </div>
                </>
              )}
            </div>
          )}
        </div>

        {/* Footer */}
        <div className="flex items-center justify-between px-6 py-4 border-t border-[#E5E4DF] bg-[#FAF9F7]">
          <button
            type="button"
            onClick={onClose}
            className="px-4 py-2 text-sm font-medium text-[#6B6B66] hover:text-[#141413] cursor-pointer"
          >
            Fermer
          </button>
          <button
            type="button"
            disabled={!canConfirm}
            onClick={handleConfirm}
            className={`px-5 py-2 text-sm font-medium text-white rounded-lg transition-colors disabled:opacity-40 disabled:cursor-not-allowed cursor-pointer ${
              result?.documentKind === 'vente'
                ? 'bg-[#721C24] hover:bg-[#5B151C]'
                : 'bg-[#15803D] hover:bg-[#166534]'
            }`}
          >
            {!result && 'Valider le document'}
            {result?.documentKind === 'achat' &&
              `Valider l'entrée en stock (+${result.lines.reduce((s, l) => s + l.quantity, 0)} btl)`}
            {result?.documentKind === 'vente' &&
              `Valider la sortie de stock (-${result.lines.reduce((s, l) => s + l.quantity, 0)} btl)`}
            {result?.documentKind === 'charge' &&
              'Enregistrer la charge dans Finances'}
            {result?.documentKind === 'paiement' &&
              `Valider le paiement (${selectedUnpaidIds.size} pièce${selectedUnpaidIds.size > 1 ? 's' : ''})`}
          </button>
        </div>
      </div>
    </div>
  );
};
