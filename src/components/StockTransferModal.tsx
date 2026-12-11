import React, { useMemo, useState } from 'react';
import {
  ArrowLeftRight,
  FileText,
  Loader2,
  Plus,
  Sparkles,
  Trash2,
  Upload,
  X,
  AlertTriangle,
} from 'lucide-react';
import type {
  StockSummaryRow,
  StockTransfer,
  StockTransferLine,
  StorageSite,
  WineCatalogItem,
} from '../types/wine';
import { normalizeSearchText } from '../utils/wineMath';

interface ParsedTransferApiResult {
  fromSiteId?: string;
  toSiteId?: string;
  directionReason?: string;
  transferDate?: string;
  referenceDoc?: string;
  transportCostHT?: number;
  notes?: string;
  lines?: Array<{
    matchedCatalogId?: string;
    domaine?: string;
    cuvee?: string;
    quantity?: number;
  }>;
}

interface StockTransferModalProps {
  isOpen: boolean;
  onClose: () => void;
  catalog: WineCatalogItem[];
  stockRows: StockSummaryRow[];
  storageSites: StorageSite[];
  currentUserUid: string;
  onCreateTransfer: (
    transfer: StockTransfer,
    createTransportExpense: boolean
  ) => Promise<void>;
}

interface DraftTransferLine {
  key: string;
  catalogId: string;
  qty: number;
}

export const StockTransferModal: React.FC<StockTransferModalProps> = ({
  isOpen,
  onClose,
  catalog,
  stockRows,
  storageSites,
  currentUserUid,
  onCreateTransfer,
}) => {
  const defaultFrom = storageSites[0]?.id ?? 'site_cave_pretee';
  const defaultTo =
    storageSites.find((s) => s.id !== defaultFrom)?.id ?? defaultFrom;

  const [fromSiteId, setFromSiteId] = useState(defaultFrom);
  const [toSiteId, setToSiteId] = useState(defaultTo);
  const [transferDate, setTransferDate] = useState(
    new Date().toISOString().slice(0, 10)
  );
  const [referenceDoc, setReferenceDoc] = useState('');
  const [transportCostHT, setTransportCostHT] = useState<number>(0);
  const [createExpense, setCreateExpense] = useState(true);
  const [notes, setNotes] = useState('');
  const [sourceMode, setSourceMode] = useState<'manual' | 'pdf_ia'>('manual');
  const [directionReason, setDirectionReason] = useState<string | null>(null);

  const [lines, setLines] = useState<DraftTransferLine[]>(() => [
    {
      key: `trl_${Date.now()}`,
      catalogId: catalog[0]?.id ?? '',
      qty: 6,
    },
  ]);

  // PDF / AI extraction state
  const [fileName, setFileName] = useState<string | null>(null);
  const [fileBase64, setFileBase64] = useState<string | null>(null);
  const [mimeType, setMimeType] = useState<string | null>(null);
  const [textContent, setTextContent] = useState('');
  const [isDragging, setIsDragging] = useState(false);
  const [analyzing, setAnalyzing] = useState(false);
  const [saving, setSaving] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  const catalogMap = useMemo(
    () => new Map(catalog.map((c) => [c.id, c])),
    [catalog]
  );
  const stockByCat = useMemo(
    () => new Map(stockRows.map((r) => [r.catalog.id, r])),
    [stockRows]
  );

  React.useEffect(() => {
    if (!isOpen) return;
    if (storageSites.length > 0 && !storageSites.some((s) => s.id === fromSiteId)) {
      const nextFrom = storageSites[0].id;
      setFromSiteId(nextFrom);
      const nextTo = storageSites.find((s) => s.id !== nextFrom)?.id ?? nextFrom;
      setToSiteId(nextTo);
    } else if (
      storageSites.length > 1 &&
      (!storageSites.some((s) => s.id === toSiteId) || toSiteId === fromSiteId)
    ) {
      const nextTo = storageSites.find((s) => s.id !== fromSiteId)?.id ?? fromSiteId;
      setToSiteId(nextTo);
    }
    if (catalog.length > 0) {
      setLines((prev) =>
        prev.map((l) => (l.catalogId ? l : { ...l, catalogId: catalog[0].id }))
      );
    }
  }, [isOpen, storageSites, catalog, fromSiteId, toSiteId]);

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

  const findCatalogFallback = (domaine: string, cuvee: string): string => {
    const needle = normalizeSearchText(`${domaine} ${cuvee}`);
    const cuveeNeedle = normalizeSearchText(cuvee);
    if (!cuveeNeedle) return catalog[0]?.id ?? '';
    const exact = catalog.find(
      (c) =>
        normalizeSearchText(c.cuvee) === cuveeNeedle ||
        normalizeSearchText(`${c.domaine} ${c.cuvee}`) === needle
    );
    if (exact) return exact.id;
    const partial = catalog.find((c) => {
      const cand = normalizeSearchText(c.cuvee);
      return (
        (cand.length > 4 && cuveeNeedle.includes(cand)) ||
        (cuveeNeedle.length > 4 && cand.includes(cuveeNeedle))
      );
    });
    return partial?.id ?? catalog[0]?.id ?? '';
  };

  const handleAnalyzePdf = async () => {
    if (!fileBase64 && !textContent.trim()) {
      setErrorMsg(
        'Déposez un PDF/photo de bon de transfert ou collez son texte.'
      );
      return;
    }
    setAnalyzing(true);
    setErrorMsg(null);
    setDirectionReason(null);
    try {
      const response = await fetch('/api/parse-transfer', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          fileBase64: fileBase64 || undefined,
          mimeType: mimeType || undefined,
          textContent: textContent.trim() || undefined,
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
        }),
      });

      const raw = await response.text();
      let data: ParsedTransferApiResult & { error?: string } = {};
      try {
        data = raw ? (JSON.parse(raw) as ParsedTransferApiResult & { error?: string }) : {};
      } catch {
        throw new Error(`Réponse serveur invalide (HTTP ${response.status}).`);
      }
      if (!response.ok) {
        throw new Error(
          data.error || "Impossible d'analyser le document de transfert."
        );
      }

      const siteIds = new Set(storageSites.map((s) => s.id));
      const nextFrom =
        data.fromSiteId && siteIds.has(data.fromSiteId)
          ? data.fromSiteId
          : fromSiteId;
      let nextTo =
        data.toSiteId && siteIds.has(data.toSiteId) ? data.toSiteId : toSiteId;
      if (nextTo === nextFrom && storageSites.length > 1) {
        nextTo = storageSites.find((s) => s.id !== nextFrom)?.id ?? nextTo;
      }

      setFromSiteId(nextFrom);
      setToSiteId(nextTo);
      if (data.transferDate) setTransferDate(data.transferDate);
      if (data.referenceDoc) setReferenceDoc(data.referenceDoc);
      if (typeof data.transportCostHT === 'number' && data.transportCostHT >= 0) {
        setTransportCostHT(data.transportCostHT);
      }
      if (data.notes) setNotes(data.notes);
      if (data.directionReason) setDirectionReason(data.directionReason);
      setSourceMode('pdf_ia');

      if (Array.isArray(data.lines) && data.lines.length > 0) {
        setLines(
          data.lines.map((l, idx) => {
            const matchedId =
              l.matchedCatalogId && catalogMap.has(l.matchedCatalogId)
                ? l.matchedCatalogId
                : findCatalogFallback(l.domaine ?? '', l.cuvee ?? '');
            return {
              key: `trl_ia_${Date.now()}_${idx}`,
              catalogId: matchedId,
              qty: Math.max(1, Math.round(Number(l.quantity) || 1)),
            };
          })
        );
      }
    } catch (err) {
      setErrorMsg(
        err instanceof Error
          ? err.message
          : "Erreur inattendue lors de l'analyse."
      );
    } finally {
      setAnalyzing(false);
    }
  };

  const handleSwapSites = () => {
    setFromSiteId(toSiteId);
    setToSiteId(fromSiteId);
  };

  const addLine = () => {
    const nextWine =
      catalog.find((c) => !lines.some((l) => l.catalogId === c.id)) ??
      catalog[0];
    if (!nextWine) return;
    setLines((prev) => [
      ...prev,
      { key: `trl_${Date.now()}_${prev.length}`, catalogId: nextWine.id, qty: 6 },
    ]);
  };

  const removeLine = (key: string) => {
    setLines((prev) => (prev.length <= 1 ? prev : prev.filter((l) => l.key !== key)));
  };

  const totalBottles = lines.reduce((s, l) => s + Math.max(0, l.qty), 0);
  const sameSiteError = fromSiteId === toSiteId;

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (sameSiteError) {
      setErrorMsg('Le site source et le site destination doivent être différents.');
      return;
    }
    const validLines: StockTransferLine[] = lines
      .filter((l) => l.catalogId && l.qty > 0)
      .map((l) => {
        const cat = catalogMap.get(l.catalogId);
        return {
          catalogId: l.catalogId,
          domaine: cat?.domaine ?? '',
          cuvee: cat?.cuvee ?? l.catalogId,
          qty: Math.max(1, Math.round(l.qty)),
        };
      });
    if (validLines.length === 0) {
      setErrorMsg('Ajoutez au moins une cuvée à transférer.');
      return;
    }

    setSaving(true);
    setErrorMsg(null);
    try {
      const tr: StockTransfer = {
        id: `tr_${Date.now()}`,
        date: transferDate,
        fromSiteId,
        toSiteId,
        referenceDoc:
          referenceDoc.trim() || `TR-${transferDate.replace(/-/g, '')}`,
        lines: validLines,
        totalBottles: validLines.reduce((s, l) => s + l.qty, 0),
        transportCostHT: transportCostHT > 0 ? transportCostHT : undefined,
        source: sourceMode,
        notes: notes.trim() || undefined,
        createdByUid: currentUserUid,
        createdAt: new Date().toISOString(),
      };
      await onCreateTransfer(tr, transportCostHT > 0 && createExpense);
      setFileName(null);
      setFileBase64(null);
      setTextContent('');
      setDirectionReason(null);
      onClose();
    } catch (err) {
      setErrorMsg(
        err instanceof Error
          ? err.message
          : 'Impossible de valider le transfert.'
      );
    } finally {
      setSaving(false);
    }
  };

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/45 p-4"
      role="dialog"
      aria-modal="true"
    >
      <form
        onSubmit={handleSubmit}
        className="w-full max-w-4xl max-h-[92vh] flex flex-col bg-white border border-[#E5E4DF] rounded-xl shadow-2xl overflow-hidden"
      >
        {/* Header */}
        <div className="flex items-center justify-between px-6 py-4 border-b border-[#E5E4DF]">
          <div className="flex items-center gap-2.5">
            <ArrowLeftRight className="w-5 h-5 text-[#721C24]" />
            <div>
              <h2 className="font-serif text-xl font-semibold text-[#18181B]">
                Mouvement de stock entre 2 sites (PDF / Manuel)
              </h2>
              <p className="text-xs text-[#6B6A65]">
                Glissez le PDF du prestataire ou bon de sortie : l’IA lit les cuvées et met à jour les stocks de vos 2 lieux.
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="p-1.5 text-[#6B6A65] hover:text-[#18181B] cursor-pointer"
          >
            <X className="w-5 h-5" />
          </button>
        </div>

        {/* Body */}
        <div className="flex-1 overflow-y-auto p-6 space-y-5 text-sm">
          {/* Drag & Drop PDF Zone */}
          <div className="grid grid-cols-1 lg:grid-cols-3 gap-4">
            <div
              onDragOver={(e) => {
                e.preventDefault();
                setIsDragging(true);
              }}
              onDragLeave={() => setIsDragging(false)}
              onDrop={handleDrop}
              className={`border-2 border-dashed rounded-xl p-4 flex flex-col justify-between transition-colors ${
                isDragging
                  ? 'border-[#721C24] bg-[#FDF8F8]'
                  : 'border-[#D8D6D0] bg-[#FAF9F7]'
              }`}
            >
              <div>
                <div className="text-xs font-semibold text-[#18181B] mb-1">
                  Glisser-déposer le PDF / photo
                </div>
                <p className="text-xs text-[#6B6A65]">
                  Bon de sortie prestataire, BL interne, bordereau palette (.pdf, .png, .jpg).
                </p>
              </div>
              <div className="mt-3 space-y-2">
                <label className="w-full flex items-center justify-center gap-2 px-3 py-2 text-xs font-medium text-[#141413] bg-white hover:bg-[#ECEAE4] border border-[#D8D6D0] rounded-lg cursor-pointer">
                  <Upload className="w-3.5 h-3.5 text-[#721C24]" />
                  <span>{fileName ? 'Changer le fichier' : 'Choisir un PDF / image'}</span>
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
                      className="text-[#6B6A65] ml-2"
                    >
                      ×
                    </button>
                  </div>
                )}
              </div>
            </div>

            <div className="lg:col-span-2 space-y-2">
              <label className="block text-xs font-medium text-[#6B6A65]">
                Ou coller le texte du bon de transfert / mail prestataire
              </label>
              <textarea
                rows={4}
                value={textContent}
                onChange={(e) => setTextContent(e.target.value)}
                placeholder="Ex : Bon de sortie #BL-402 — Départ Entrepôt Prestataire vers Cave prêtée : 2 ct×6 Tissot Sursis 2022…"
                className="w-full p-2.5 text-xs font-mono bg-[#FAF9F7] border border-[#D8D6D0] rounded-lg focus:bg-white focus:outline-none focus:border-[#721C24]"
              />
              <div className="flex justify-end">
                <button
                  type="button"
                  disabled={analyzing || (!fileBase64 && !textContent.trim())}
                  onClick={() => void handleAnalyzePdf()}
                  className="inline-flex items-center gap-2 px-4 py-2 text-xs font-medium text-white bg-[#18181B] hover:bg-[#3F3F46] disabled:opacity-40 rounded-lg cursor-pointer"
                >
                  {analyzing ? (
                    <Loader2 className="w-3.5 h-3.5 animate-spin" />
                  ) : (
                    <Sparkles className="w-3.5 h-3.5" />
                  )}
                  {analyzing ? 'Lecture IA en cours…' : 'Lire le bon avec l’IA'}
                </button>
              </div>
            </div>
          </div>

          {errorMsg && (
            <div className="p-3 text-xs text-[#B91C1C] bg-[#FEF2F2] border border-[#FECACA] rounded-lg">
              {errorMsg}
            </div>
          )}

          {directionReason && (
            <div className="p-3 text-xs text-[#166534] bg-[#F0FDF4] border border-[#BBF7D0] rounded-lg">
              <strong>Analyse IA :</strong> {directionReason}
            </div>
          )}

          {/* Sites Direction Selector */}
          <div className="grid grid-cols-1 sm:grid-cols-11 gap-2 items-end bg-[#FAF9F6] border border-[#E5E4DF] rounded-xl p-4">
            <div className="sm:col-span-5">
              <label className="block text-xs font-medium text-[#6B6A65] mb-1">
                Site de départ (Sortie -) *
              </label>
              <select
                value={fromSiteId}
                onChange={(e) => setFromSiteId(e.target.value)}
                className="w-full px-3 py-2 bg-white border border-[#E5E4DF] rounded-lg text-sm font-medium"
              >
                {storageSites.map((s) => (
                  <option key={s.id} value={s.id}>
                    {s.name}
                    {s.providerName ? ` (${s.providerName})` : ''}
                  </option>
                ))}
              </select>
            </div>

            <div className="sm:col-span-1 flex justify-center">
              <button
                type="button"
                onClick={handleSwapSites}
                title="Inverser départ et arrivée"
                className="p-2 rounded-lg border border-[#E5E4DF] bg-white hover:bg-[#ECEAE4] text-[#721C24] cursor-pointer"
              >
                <ArrowLeftRight className="w-4 h-4" />
              </button>
            </div>

            <div className="sm:col-span-5">
              <label className="block text-xs font-medium text-[#6B6A65] mb-1">
                Site d’arrivée (Entrée +) *
              </label>
              <select
                value={toSiteId}
                onChange={(e) => setToSiteId(e.target.value)}
                className="w-full px-3 py-2 bg-white border border-[#E5E4DF] rounded-lg text-sm font-medium"
              >
                {storageSites.map((s) => (
                  <option key={s.id} value={s.id}>
                    {s.name}
                    {s.providerName ? ` (${s.providerName})` : ''}
                  </option>
                ))}
              </select>
            </div>

            {sameSiteError && (
              <div className="sm:col-span-11 text-xs text-[#B91C1C] flex items-center gap-1.5 pt-1">
                <AlertTriangle className="w-3.5 h-3.5" />
                Sélectionnez 2 sites différents.
              </div>
            )}
          </div>

          {/* Metadata */}
          <div className="grid grid-cols-1 sm:grid-cols-4 gap-3 text-xs">
            <div>
              <label className="block font-medium text-[#6B6A65] mb-1">
                Date du mouvement
              </label>
              <input
                type="date"
                value={transferDate}
                onChange={(e) => setTransferDate(e.target.value)}
                className="w-full px-3 py-2 border border-[#E5E4DF] rounded-lg"
              />
            </div>
            <div>
              <label className="block font-medium text-[#6B6A65] mb-1">
                Référence du bon / BL
              </label>
              <input
                value={referenceDoc}
                onChange={(e) => setReferenceDoc(e.target.value)}
                placeholder="BL-2026-014"
                className="w-full px-3 py-2 border border-[#E5E4DF] rounded-lg font-mono"
              />
            </div>
            <div>
              <label className="block font-medium text-[#6B6A65] mb-1">
                Frais manutention / transport HT (€)
              </label>
              <input
                type="number"
                min="0"
                step="0.5"
                value={transportCostHT}
                onChange={(e) =>
                  setTransportCostHT(Math.max(0, Number(e.target.value) || 0))
                }
                className="w-full px-3 py-2 border border-[#E5E4DF] rounded-lg font-mono"
              />
            </div>
            <div>
              <label className="block font-medium text-[#6B6A65] mb-1">
                Notes / Transporteur
              </label>
              <input
                value={notes}
                onChange={(e) => setNotes(e.target.value)}
                placeholder="Palette, navette…"
                className="w-full px-3 py-2 border border-[#E5E4DF] rounded-lg"
              />
            </div>
          </div>

          {transportCostHT > 0 && (
            <label className="flex items-center gap-2 text-xs text-[#18181B] bg-[#FAF9F6] p-3 rounded-lg border border-[#E5E4DF] cursor-pointer">
              <input
                type="checkbox"
                checked={createExpense}
                onChange={(e) => setCreateExpense(e.target.checked)}
                className="accent-[#721C24]"
              />
              Enregistrer automatiquement une charge d’exploitation de{' '}
              <strong className="font-mono">{transportCostHT.toFixed(2)} € HT</strong>{' '}
              dans l’onglet <strong>Finances</strong>
            </label>
          )}

          {/* Wine lines */}
          <div className="space-y-2">
            <div className="flex items-center justify-between">
              <span className="text-xs font-semibold uppercase tracking-wider text-[#6B6A65]">
                Bouteilles transférées ({lines.length} cuvée{lines.length > 1 ? 's' : ''})
              </span>
              <button
                type="button"
                onClick={addLine}
                className="text-xs font-medium text-[#721C24] hover:underline flex items-center gap-1 cursor-pointer"
              >
                <Plus className="w-3.5 h-3.5" />
                Ajouter une cuvée
              </button>
            </div>

            <div className="border border-[#E5E4DF] rounded-lg overflow-hidden">
              <table className="w-full text-xs">
                <thead className="bg-[#F6F6F4] text-[#6B6A65] uppercase">
                  <tr>
                    <th className="text-left py-2 px-3">Domaine · Cuvée</th>
                    <th className="text-right py-2 px-3">Stock site départ</th>
                    <th className="text-right py-2 px-3">Qté (btl)</th>
                    <th className="py-2 px-2"></th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-[#E5E4DF]">
                  {lines.map((line) => {
                    const row = stockByCat.get(line.catalogId);
                    const sourceQty = row?.physiqueBySite?.[fromSiteId] ?? 0;
                    const exceeds = line.qty > sourceQty;
                    return (
                      <tr key={line.key}>
                        <td className="py-2 px-3">
                          <select
                            value={line.catalogId}
                            onChange={(e) =>
                              setLines((prev) =>
                                prev.map((p) =>
                                  p.key === line.key
                                    ? { ...p, catalogId: e.target.value }
                                    : p
                                )
                              )
                            }
                            className="w-full px-2.5 py-1.5 border border-[#E5E4DF] rounded bg-white"
                          >
                            {catalog.map((c) => {
                              const st = stockByCat.get(c.id);
                              const sq = st?.physiqueBySite?.[fromSiteId] ?? 0;
                              return (
                                <option key={c.id} value={c.id}>
                                  {c.domaine} — {c.cuvee} (Départ: {sq} btl)
                                </option>
                              );
                            })}
                          </select>
                        </td>
                        <td
                          className={`py-2 px-3 text-right font-mono whitespace-nowrap ${
                            exceeds ? 'text-[#B45309] font-semibold' : 'text-[#6B6A65]'
                          }`}
                        >
                          {sourceQty} btl
                          {exceeds && ' (!)'}
                        </td>
                        <td className="py-2 px-3 text-right">
                          <input
                            type="number"
                            min="1"
                            value={line.qty}
                            onChange={(e) => {
                              const v = Math.max(
                                1,
                                Math.round(Number(e.target.value) || 1)
                              );
                              setLines((prev) =>
                                prev.map((p) =>
                                  p.key === line.key ? { ...p, qty: v } : p
                                )
                              );
                            }}
                            className="w-20 px-2 py-1 text-right font-mono border border-[#E5E4DF] rounded"
                          />
                        </td>
                        <td className="py-2 px-2 text-right">
                          <button
                            type="button"
                            onClick={() => removeLine(line.key)}
                            disabled={lines.length <= 1}
                            className="p-1 text-[#6B6A65] hover:text-[#B91C1C] disabled:opacity-30 cursor-pointer"
                          >
                            <Trash2 className="w-3.5 h-3.5" />
                          </button>
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          </div>
        </div>

        {/* Footer */}
        <div className="px-6 py-4 border-t border-[#E5E4DF] bg-[#FAF9F6] flex flex-col sm:flex-row sm:items-center justify-between gap-3">
          <div className="text-xs text-[#6B6A65]">
            Total du transfert :{' '}
            <strong className="font-mono text-[#18181B]">
              {totalBottles} bouteille{totalBottles > 1 ? 's' : ''}
            </strong>
          </div>
          <div className="flex gap-2">
            <button
              type="button"
              onClick={onClose}
              className="px-4 py-2 rounded-lg border border-[#E5E4DF] bg-white text-xs font-medium cursor-pointer"
            >
              Annuler
            </button>
            <button
              type="submit"
              disabled={saving || sameSiteError || lines.length === 0}
              className="px-4 py-2 rounded-lg bg-[#721C24] hover:bg-[#5E161D] disabled:opacity-40 text-white text-xs font-medium cursor-pointer"
            >
              {saving
                ? 'Enregistrement…'
                : 'Valider le transfert inter-sites'}
            </button>
          </div>
        </div>
      </form>
    </div>
  );
};
