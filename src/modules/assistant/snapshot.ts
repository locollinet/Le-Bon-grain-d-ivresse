import {
  computeBottleEconomics,
  computeCustomerSummaries,
  computeOrderLineEconomics,
  computeStockSummaries,
  deriveInitialDomains,
  estimateSiteMonthlyStorageCostHT,
  getDefaultLogisticsPerBottle,
  getOrderLineUnpaidTTC,
  maskClientName,
  normalizeSearchText,
  resolveCustomerKey,
} from '../../utils/wineMath';
import { DEFAULT_STORAGE_SITES } from '../../data/seedData';
import type { AssistantToolContext } from './tools';

export const MAX_SNAPSHOT_CHARS = 120_000;

const COLOR_CODE: Record<string, string> = {
  Rouge: 'R',
  Blanc: 'B',
  'Rosé': 'Ro',
  Effervescent: 'E',
  Orange: 'O',
  'Jaune / Oxydatif': 'J',
  'Doux / Liquoreux': 'D',
};

const FRENCH_REGION_KEYWORDS = [
  'france',
  'bourgogne',
  'chablis',
  'maconnais',
  'cote de nuits',
  'cote de beaune',
  'cote chalonnaise',
  'jura',
  'champagne',
  'rhone',
  'loire',
  'languedoc',
  'roussillon',
  'beaujolais',
  'alsace',
  'provence',
  'bandol',
  'sud-ouest',
  'sud ouest',
  'bordeaux',
  'savoie',
  'alpes',
  'corse',
  'cognac',
  'armagnac',
  'anjou',
  'saumur',
  'sancerre',
  'pouilly',
  'vouvray',
  'chinon',
  'cahors',
  'madiran',
  'jurancon',
  'bugey',
  'auvergne',
];

const FOREIGN_COUNTRY_RULES: Array<{ country: string; keywords: string[] }> = [
  {
    country: 'Italie',
    keywords: [
      'italie',
      'piemont',
      'toscane',
      'barolo',
      'barbaresco',
      'brunello',
      'chianti',
      'sicilia',
      'sicile',
      'etna',
      'venetie',
      'valpolicella',
      'alto adige',
      'frioul',
      'sardaigne',
      'campanie',
      'pouilles',
      'ombrie',
      'abruzzes',
    ],
  },
  {
    country: 'Espagne',
    keywords: [
      'espagne',
      'gredos',
      'rioja',
      'ribera',
      'priorat',
      'jerez',
      'galice',
      'bierzo',
      'rias baixas',
      'catalogne',
      'penedes',
      'valdeorras',
      'jumilla',
      'navarre',
      'andalousie',
      'tenerife',
      'canaries',
    ],
  },
  {
    country: 'Allemagne',
    keywords: ['allemagne', 'mosel', 'moselle', 'rheingau', 'pfalz', 'rheinhessen', 'baden', 'nahe', 'franken'],
  },
  {
    country: 'Suisse',
    keywords: ['suisse', 'valais', 'vaud', 'lavaux', 'geneve', 'neuchatel', 'grisons'],
  },
  {
    country: 'Autriche',
    keywords: ['autriche', 'wachau', 'kamptal', 'kremstal', 'burgenland', 'styrie'],
  },
  {
    country: 'Portugal',
    keywords: ['portugal', 'douro', 'dao', 'alentejo', 'vinho verde', 'bairrada', 'madere', 'porto'],
  },
  { country: 'Grèce', keywords: ['grece', 'santorin', 'naoussa', 'peloponnese', 'crete'] },
  { country: 'USA', keywords: ['usa', 'etats unis', 'californie', 'napa', 'sonoma', 'oregon', 'willamette'] },
  { country: 'Australie', keywords: ['australie', 'barossa', 'margaret river', 'yarra'] },
  { country: 'Nouvelle-Zélande', keywords: ['nouvelle zelande', 'marlborough', 'central otago'] },
  { country: 'Afrique du Sud', keywords: ['afrique du sud', 'stellenbosch', 'swartland'] },
  { country: 'Argentine', keywords: ['argentine', 'mendoza', 'salta', 'patagonie'] },
  { country: 'Chili', keywords: ['chili', 'maipo', 'colchagua', 'casablanca'] },
];

function normLoose(value: string): string {
  return normalizeSearchText(value)
    .replace(/['’\-_/.,;:()]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

export function inferWineCountry(region: string, appellation?: string): string {
  const combined = normLoose(`${region} ${appellation ?? ''}`);
  if (!combined) return 'France';
  for (const rule of FOREIGN_COUNTRY_RULES) {
    if (rule.keywords.some((kw) => combined.includes(kw))) {
      return rule.country;
    }
  }
  if (FRENCH_REGION_KEYWORDS.some((kw) => combined.includes(kw))) {
    return 'France';
  }
  return region.trim() ? `Hors France (${region.trim()})` : 'France';
}

function cell(v: unknown): string {
  if (v === null || v === undefined) return '';
  return String(v).replace(/[\t\r\n|]+/g, ' ').replace(/\s+/g, ' ').trim();
}

function num(v: number, decimals = 2): string {
  if (!Number.isFinite(v)) return '0';
  const rounded = Number(v.toFixed(decimals));
  return String(rounded);
}

interface AxisBucket {
  label: string;
  bottles: number;
  caTTC: number;
  caHT: number;
  coutTotalHT: number;
  margeNetteHT: number;
}

function addAxis(
  map: Map<string, AxisBucket>,
  label: string,
  bottles: number,
  caTTC: number,
  caHT: number,
  coutTotalHT: number,
  margeNetteHT: number
): void {
  const key = label || 'Non renseigné';
  const cur = map.get(key) ?? {
    label: key,
    bottles: 0,
    caTTC: 0,
    caHT: 0,
    coutTotalHT: 0,
    margeNetteHT: 0,
  };
  cur.bottles += bottles;
  cur.caTTC += caTTC;
  cur.caHT += caHT;
  cur.coutTotalHT += coutTotalHT;
  cur.margeNetteHT += margeNetteHT;
  map.set(key, cur);
}

function formatAxisTable(title: string, map: Map<string, AxisBucket>, maxRows = 40): string[] {
  const rows = Array.from(map.values())
    .sort((a, b) => b.margeNetteHT - a.margeNetteHT)
    .slice(0, maxRows);
  if (rows.length === 0) return [];
  const lines = [`## ${title}`, 'axe\tbtl\tcaTTC\tcaHT\tmargeNetHT\tmargePct'];
  for (const r of rows) {
    const pct = r.coutTotalHT > 0 ? (r.margeNetteHT / r.coutTotalHT) * 100 : 0;
    lines.push(
      [
        cell(r.label),
        r.bottles,
        num(r.caTTC),
        num(r.caHT),
        num(r.margeNetteHT),
        num(pct, 1),
      ].join('\t')
    );
  }
  return lines;
}

/**
 * Construit un snapshot TSV hiérarchique et borné (<= MAX_SNAPSHOT_CHARS) contenant
 * toute la base métier pré-calculée avec wineMath.ts, dans le respect strict
 * de la confidentialité (anonymizeClients + zéro e-mail/IBAN/SIRET).
 */
export function buildAssistantSnapshot(ctx: AssistantToolContext): string {
  const todayIso = new Date().toISOString().slice(0, 10);
  const todayMs = Date.parse(`${todayIso}T00:00:00Z`);
  const adjustments = ctx.adjustments ?? [];
  const stockTransfers = ctx.stockTransfers ?? [];
  const storageSites = ctx.storageSites?.length
    ? ctx.storageSites
    : DEFAULT_STORAGE_SITES;
  const customerProfiles = ctx.customerProfiles ?? [];
  const purchaseOrders = ctx.purchaseOrders ?? [];
  const expenses = ctx.expenses ?? [];
  const invoices = ctx.invoices ?? [];
  const anon = ctx.settings.anonymizeClients;

  const catalogMap = new Map(ctx.catalog.map((c) => [c.id, c]));
  const stockRows = computeStockSummaries(
    ctx.catalog,
    ctx.lots,
    ctx.orders,
    adjustments,
    stockTransfers,
    storageSites
  );
  const customers = computeCustomerSummaries(ctx.orders, catalogMap, ctx.settings, customerProfiles);
  const domainList = ctx.domains?.length ? ctx.domains : deriveInitialDomains(ctx.catalog);

  const isDemoMode = ctx.lots.some((l) => l.origin === 'demo');
  const defaultLogisticsHT = getDefaultLogisticsPerBottle(ctx.settings);

  // --- 1. Agrégats P&L, axes croisés, TVA & Trésorerie ---
  let bottlesSold = 0;
  let caTTC = 0;
  let caHT = 0;
  let shippingClientHT = 0;
  let coutVinHT = 0;
  let fraisLogistiqueTheoriqueHT = 0;
  let margeCommercialeHT = 0;
  let persoBottles = 0;
  let persoCostHT = 0;

  const byMonth = new Map<string, AxisBucket>();
  const byCampaign = new Map<string, AxisBucket>();
  const byCountryRegion = new Map<string, AxisBucket>();
  const byColor = new Map<string, AxisBucket>();
  const byChannel = new Map<string, AxisBucket>();
  const byCertification = new Map<string, AxisBucket>();

  const validNonCancelledOrders = ctx.orders.filter((o) => o.statut !== 'annule');

  for (const o of validNonCancelledOrders) {
    const cat = catalogMap.get(o.catalogId);
    const econ = computeOrderLineEconomics(o, cat, ctx.settings);
    if (econ.isPerso) {
      persoBottles += o.qte;
      persoCostHT += econ.coutVinHT;
      continue;
    }

    const tvaRate = o.tvaRatePct !== undefined ? o.tvaRatePct / 100 : ctx.settings.tvaRate;
    const shipClientTTC = o.shippingFeeClientTTC ?? 0;
    const shipClientHT = shipClientTTC / (1 + tvaRate);
    const lineCostHT = econ.coutVinHT + econ.fraisLogistiqueHT;

    bottlesSold += o.qte;
    caTTC += econ.caTTC + shipClientTTC;
    caHT += econ.caHT;
    shippingClientHT += shipClientHT;
    coutVinHT += econ.coutVinHT;
    fraisLogistiqueTheoriqueHT += econ.fraisLogistiqueHT;
    margeCommercialeHT += econ.margeEuroTotal;

    const monthKey = o.date?.slice(0, 7) || 'Inconnu';
    const country = cat ? inferWineCountry(cat.region, cat.appellation) : 'France';
    const regionLabel = cat ? `${country} / ${cat.region || 'Autre'}` : 'Inconnu';
    const channelLabel = `${cat?.canal ?? 'Standard'} (${o.source})`;

    addAxis(byMonth, monthKey, o.qte, econ.caTTC, econ.caHT, lineCostHT, econ.margeEuroTotal);
    addAxis(byCampaign, o.vente || 'Sans campagne', o.qte, econ.caTTC, econ.caHT, lineCostHT, econ.margeEuroTotal);
    addAxis(byCountryRegion, regionLabel, o.qte, econ.caTTC, econ.caHT, lineCostHT, econ.margeEuroTotal);
    addAxis(byColor, cat?.color ?? 'Inconnue', o.qte, econ.caTTC, econ.caHT, lineCostHT, econ.margeEuroTotal);
    addAxis(byChannel, channelLabel, o.qte, econ.caTTC, econ.caHT, lineCostHT, econ.margeEuroTotal);
    addAxis(
      byCertification,
      cat?.certification || 'Non précisée',
      o.qte,
      econ.caTTC,
      econ.caHT,
      lineCostHT,
      econ.margeEuroTotal
    );
  }

  const totalExpensesHT = expenses.reduce((s, e) => s + e.amountHT, 0);
  const actualLotShippingHT = ctx.lots.reduce((s, l) => s + (l.shippingHT ?? 0), 0);
  const coutCasseAjustementHT = adjustments.reduce(
    (s, a) => s + (a.qtyDelta < 0 ? Math.abs(a.qtyDelta) * a.unitCostHT : 0),
    0
  );
  const totalAvoirsHT = invoices
    .filter((i) => i.docType === 'avoir')
    .reduce((s, av) => s + Math.abs(av.totalHT), 0);

  const margeBruteVinsHT = caHT + shippingClientHT - coutVinHT;
  const resultatNetExploitationHT =
    margeBruteVinsHT -
    actualLotShippingHT -
    totalExpensesHT -
    persoCostHT -
    coutCasseAjustementHT;

  const totalCostCommercialHT = coutVinHT + fraisLogistiqueTheoriqueHT;
  const margeCommercialePct =
    totalCostCommercialHT > 0 ? (margeCommercialeHT / totalCostCommercialHT) * 100 : 0;

  // TVA exacte (alignée sur AccountingView)
  const allInvoiceIds = new Set(invoices.map((d) => d.id));
  let tvaCollecteeFacturee = 0;
  let unpaidInvoicesCount = 0;
  let unpaidInvoicesTTC = 0;
  for (const doc of invoices) {
    tvaCollecteeFacturee += doc.totalTVA;
    if (doc.docType === 'facture' && doc.paymentStatus !== 'paye' && doc.paymentStatus !== 'rembourse') {
      unpaidInvoicesCount += 1;
      unpaidInvoicesTTC += doc.totalTTC;
    }
  }

  let tvaCollecteeNonFacturee = 0;
  const uninvoicedRefs = new Set<string>();
  for (const o of validNonCancelledOrders) {
    if (o.source === 'perso' || o.prixUnitaireTTC <= 0) continue;
    if (!o.invoiceId && !o.invoiceNumber) {
      uninvoicedRefs.add(o.refCommande);
    }
    if (o.invoiceId && allInvoiceIds.has(o.invoiceId)) continue;
    const rate = o.tvaRatePct !== undefined ? o.tvaRatePct / 100 : ctx.settings.tvaRate;
    const lineTTC = o.prixUnitaireTTC * o.qte + (o.shippingFeeClientTTC ?? 0);
    tvaCollecteeNonFacturee += lineTTC - lineTTC / (1 + rate);
  }

  const tvaCollectee = tvaCollecteeFacturee + tvaCollecteeNonFacturee;
  const tvaDeductibleLots = ctx.lots.reduce((s, l) => {
    const rate = (l.tvaRatePct ?? ctx.settings.tvaRate * 100) / 100;
    const baseHT = l.coutUnitaireHT * l.qteCommandee + (l.shippingHT ?? 0);
    return s + baseHT * rate;
  }, 0);
  const tvaDeductibleCharges = expenses.reduce(
    (s, e) => s + e.amountHT * (e.tvaRatePct / 100),
    0
  );
  const tvaDeductible = tvaDeductibleLots + tvaDeductibleCharges;
  const tvaNette = tvaCollectee - tvaDeductible;

  const resteAEncaisserTTC = ctx.orders.reduce((s, o) => s + getOrderLineUnpaidTTC(o), 0);
  const dettesDomainesHT = ctx.lots
    .filter((l) => l.paymentStatus === 'non_paye')
    .reduce((s, l) => s + l.coutUnitaireHT * l.qteCommandee + (l.shippingHT ?? 0), 0);
  const stockValoriseHT = stockRows.reduce((s, r) => s + r.capitalImmobiliseHT, 0);
  const totalPhysiqueCave = stockRows.reduce((s, r) => s + r.physiqueCave, 0);
  const totalDisponibleLibre = stockRows.reduce((s, r) => s + Math.max(0, r.disponibleVente), 0);
  const totalDeficitBottles = stockRows.reduce(
    (s, r) => s + (r.disponibleVente < 0 ? Math.abs(r.disponibleVente) : 0),
    0
  );
  const cashNetEstime = resteAEncaisserTTC - dettesDomainesHT - Math.max(0, tvaNette);
  const siteSummaryParts = storageSites.map((s) => {
    const qty = stockRows.reduce(
      (sum, r) => sum + Math.max(0, r.physiqueBySite?.[s.id] ?? 0),
      0
    );
    const estCost = estimateSiteMonthlyStorageCostHT(s, qty);
    return `${cell(s.name)}(${s.isBilled ? 'facture' : 'gratuit'}):${qty}btl${estCost > 0 ? `/${num(estCost)}HT_mois` : ''}`;
  });

  // --- 2. Header + Bilans globaux ---
  const summarySection = [
    '# CONTEXTE & BILANS PRE-CALCULES (Le Bon Grain de l Ivresse)',
    `date_jour=${todayIso}\tdataMode=${isDemoMode ? 'demo' : 'excel_strict'}\tanonymizeClients=${anon ? 'ON' : 'OFF'}\ttva=${num(ctx.settings.tvaRate * 100, 1)}%\tlogistique_defaut_HT=${num(defaultLogisticsHT)} (amont=${num(ctx.settings.fraisLogistiqueAmont)} + aval=${num(ctx.settings.fraisLogistiqueAval)})\ttaux_marque_cible=${num(ctx.settings.tauxMarqueCibleExw * 100, 1)}%`,
    '',
    '## P&L & TRESORERIE GLOBALE (EUR)',
    `btl_vendues=${bottlesSold}\tca_TTC=${num(caTTC)}\tca_HT=${num(caHT)}\tcout_vin_HT=${num(coutVinHT)}\tlogistique_theorique_HT=${num(fraisLogistiqueTheoriqueHT)}\tmarge_commerciale_HT=${num(margeCommercialeHT)}\tmarge_commerciale_pct=${num(margeCommercialePct, 1)}%`,
    `port_facture_clients_HT=${num(shippingClientHT)}\tport_reel_lots_HT=${num(actualLotShippingHT)}\tcharges_exploitation_HT=${num(totalExpensesHT)}\tcasse_ajustements_HT=${num(coutCasseAjustementHT)}\tcave_perso_btl=${persoBottles}\tcave_perso_HT=${num(persoCostHT)}\tavoirs_HT=${num(totalAvoirsHT)}\tresultat_net_exploitation_HT=${num(resultatNetExploitationHT)}`,
    `tva_collectee=${num(tvaCollectee)} (facturee=${num(tvaCollecteeFacturee)}, non_facturee=${num(tvaCollecteeNonFacturee)})\ttva_deductible=${num(tvaDeductible)} (lots=${num(tvaDeductibleLots)}, charges=${num(tvaDeductibleCharges)})\ttva_nette=${num(tvaNette)}`,
    `commandes_non_facturees=${uninvoicedRefs.size}\tfactures_impayees=${unpaidInvoicesCount} (${num(unpaidInvoicesTTC)} TTC)\treste_a_encaisser_clients_TTC=${num(resteAEncaisserTTC)}\tdettes_domaines_HT=${num(dettesDomainesHT)}\tcash_net_estime=${num(cashNetEstime)}`,
    `stock_physique_cave_btl=${totalPhysiqueCave}\tdisponible_libre_btl=${totalDisponibleLibre}\tdeficit_a_commander_btl=${totalDeficitBottles}\tcapital_immobilise_stock_HT=${num(stockValoriseHT)}`,
    `stock_par_site=${siteSummaryParts.join(' | ')}\ttransferts_intersites=${stockTransfers.length}`,
    '',
    ...formatAxisTable('PNL PAR MOIS (YYYY-MM)', byMonth, 36),
    '',
    ...formatAxisTable('PNL PAR CAMPAGNE / VENTE', byCampaign, 30),
    '',
    ...formatAxisTable('PNL PAR PAYS / REGION', byCountryRegion, 30),
    '',
    ...formatAxisTable('PNL PAR COULEUR', byColor, 15),
    '',
    ...formatAxisTable('PNL PAR CANAL / SOURCE', byChannel, 15),
    '',
    ...formatAxisTable('PNL PAR CERTIFICATION', byCertification, 15),
  ].join('\n');

  // --- 3. Catalogue & Stock complet (format compact groupé par domaine, sans perte) ---
  const domainGroups = new Map<
    string,
    { headerBase: string; rows: Array<(typeof stockRows)[number]>; venteCounts: Map<string, number> }
  >();
  for (const row of stockRows) {
    const c = row.catalog;
    const country = inferWineCountry(c.region, c.appellation);
    const headerBase = `${cell(c.domaine)}|${cell(country)}|${cell(c.region)}`;
    let grp = domainGroups.get(headerBase);
    if (!grp) {
      grp = { headerBase, rows: [], venteCounts: new Map() };
      domainGroups.set(headerBase, grp);
    }
    grp.rows.push(row);
    const v = cell(c.vente);
    grp.venteCounts.set(v, (grp.venteCounts.get(v) ?? 0) + 1);
  }

  const catalogLines = [
    `## CATALOGUE & STOCK COMPLET (${stockRows.length} cuvees, groupe par >Domaine|Pays|Region|Vente)`,
    '# cuvee|coul(R/B/Ro/E/O/J/D)|[app:...]|[mil:...]|[fmt!=75cl]|[certif]|[ap:...]|[canal!=Standard]|[v:vente]|exw/ttc[b:bench(vs%)]|m:eur(pct%)|[c/cd/r/d/cap/av]|[priv]',
  ];
  for (const grp of domainGroups.values()) {
    let primaryVente = '';
    let topCount = -1;
    for (const [v, count] of grp.venteCounts.entries()) {
      if (count > topCount) {
        topCount = count;
        primaryVente = v;
      }
    }
    catalogLines.push(`>${grp.headerBase}|${primaryVente}`);

    for (const row of grp.rows) {
      const c = row.catalog;
      const econ = computeBottleEconomics(c, ctx.settings);
      const colorCode = COLOR_CODE[c.color] ?? cell(c.color);
      const parts: string[] = [cell(c.cuvee), colorCode];

      if (c.appellation) parts.push(`app:${cell(c.appellation)}`);
      if (c.millesime && !c.cuvee.includes(String(c.millesime))) {
        parts.push(`mil:${cell(c.millesime)}`);
      }
      const fmtNorm = c.format?.replace(/\s+/g, '').toLowerCase() ?? '';
      if (c.format && fmtNorm !== '75cl') parts.push(cell(c.format));
      if (c.certification) parts.push(cell(c.certification));
      if (c.apogee) parts.push(`ap:${cell(c.apogee)}`);
      if (c.canal && c.canal !== 'Standard') parts.push(cell(c.canal));
      const rowVente = cell(c.vente);
      if (rowVente && rowVente !== primaryVente) parts.push(`v:${rowVente}`);

      const benchStr =
        c.benchTTC !== null
          ? `b${num(c.benchTTC)}${econ.vsBenchPct !== null ? `(${num(econ.vsBenchPct, 1)}%)` : ''}`
          : '';
      parts.push(`${num(c.tarifAchatHT)}/${num(c.prixLbgTTC)}${benchStr}`);
      parts.push(`m${num(econ.margeEuro)}(${num(econ.margePct, 1)}%)`);

      const stockTokens: string[] = [];
      if (row.physiqueCave !== 0) stockTokens.push(`c${row.physiqueCave}`);
      if (row.enCommandeFournisseur !== 0) stockTokens.push(`cd${row.enCommandeFournisseur}`);
      if (row.reserveClients !== 0) stockTokens.push(`r${row.reserveClients}`);
      if (row.disponibleVente !== 0) stockTokens.push(`d${row.disponibleVente}`);
      if (row.capitalImmobiliseHT !== 0) stockTokens.push(`cap${num(row.capitalImmobiliseHT)}`);
      if (row.hasAdvanceStock) stockTokens.push('av');
      if (stockTokens.length > 0) parts.push(stockTokens.join(','));

      if (!c.dispoPublic) parts.push('priv');

      catalogLines.push(parts.join('|'));
    }
  }
  const catalogSection = catalogLines.join('\n');

  // --- 4. Domaines fournisseurs, dettes & POs ---
  const unpaidByDomain = new Map<string, number>();
  for (const lot of ctx.lots) {
    if (lot.paymentStatus !== 'non_paye') continue;
    const domName = catalogMap.get(lot.catalogId)?.domaine ?? '';
    const key = normLoose(domName);
    unpaidByDomain.set(
      key,
      (unpaidByDomain.get(key) ?? 0) + lot.coutUnitaireHT * lot.qteCommandee + (lot.shippingHT ?? 0)
    );
  }
  const openPoByDomain = new Map<string, number>();
  for (const po of purchaseOrders) {
    if (po.statut === 'recu') continue;
    const key = normLoose(po.domaineName);
    openPoByDomain.set(key, (openPoByDomain.get(key) ?? 0) + po.totalHT);
  }
  const statsByDomain = new Map<string, { cuvees: number; dispo: number; deficit: number }>();
  for (const r of stockRows) {
    const key = normLoose(r.catalog.domaine);
    const cur = statsByDomain.get(key) ?? { cuvees: 0, dispo: 0, deficit: 0 };
    cur.cuvees += 1;
    if (r.disponibleVente < 0) cur.deficit += Math.abs(r.disponibleVente);
    else cur.dispo += r.disponibleVente;
    statsByDomain.set(key, cur);
  }

  const domainLines = [
    `## DOMAINES FOURNISSEURS (${domainList.length})`,
    'domaine\tregion\tdelai\tfrancoHT\tcuvees\tdispo\tdeficit\tdettesHT\tbcOuvertsHT',
  ];
  for (const d of domainList) {
    const key = normLoose(d.nom);
    const st = statsByDomain.get(key);
    domainLines.push(
      [
        cell(d.nom),
        cell(d.region),
        cell(d.delaiPaiement ?? ''),
        d.francoPortHT !== undefined ? num(d.francoPortHT) : '',
        st?.cuvees ?? 0,
        st?.dispo ?? 0,
        st?.deficit ?? 0,
        num(unpaidByDomain.get(key) ?? 0),
        num(openPoByDomain.get(key) ?? 0),
      ].join('\t')
    );
  }
  if (purchaseOrders.length > 0) {
    domainLines.push('', '## BONS DE COMMANDE FOURNISSEURS', 'poNumber\tdomaine\tdate\tprevu\tstatut\tbtl\ttotalHT');
    for (const po of purchaseOrders.slice(0, 60)) {
      domainLines.push(
        [
          cell(po.poNumber),
          cell(po.domaineName),
          cell(po.date),
          cell(po.expectedDeliveryDate ?? ''),
          cell(po.statut),
          po.totalBottles,
          num(po.totalHT),
        ].join('\t')
      );
    }
  }
  const domainsSection = domainLines.join('\n');

  // --- 5. Clients & CRM (strictement anonymisés si anonymizeClients=true, zéro email/IBAN/tél) ---
  const customerDisplayByKey = new Map<string, string>();
  const nameToEmail = new Map<string, string>();
  const aliasToKey = new Map<string, string>();
  for (const p of customerProfiles) {
    const cleanEmail = p.email?.trim().toLowerCase();
    const nKey = `${normalizeSearchText(p.nom)}_${normalizeSearchText(p.prenom)}`;
    const primaryKey = cleanEmail || nKey || p.id;
    if (cleanEmail) {
      aliasToKey.set(cleanEmail, primaryKey);
      if (nKey !== '_') nameToEmail.set(nKey, primaryKey);
    }
    if (nKey !== '_') aliasToKey.set(nKey, primaryKey);
    for (const m of p.mergedEmails ?? []) {
      const cm = m.trim().toLowerCase();
      if (cm) aliasToKey.set(cm, primaryKey);
    }
  }
  for (const o of ctx.orders) {
    const cleanEmail = o.emailClient?.trim().toLowerCase();
    if (cleanEmail) {
      const nKey = `${normalizeSearchText(o.nomClient)}_${normalizeSearchText(o.prenomClient)}`;
      if (!nameToEmail.has(nKey)) {
        nameToEmail.set(nKey, aliasToKey.get(cleanEmail) ?? cleanEmail);
      }
    }
  }

  const customerRows: string[] = [];
  const readyPickupLines: string[] = [];

  customers.forEach((c, idx) => {
    const displayName = maskClientName(c.prenom, c.nom, anon, idx);
    customerDisplayByKey.set(c.key, displayName);
    const labelWithCompany =
      !anon && c.companyName ? `${displayName} (${c.companyName})` : displayName;

    let joursInactif = '';
    if (c.derniereDate) {
      const lastMs = Date.parse(`${c.derniereDate.slice(0, 10)}T00:00:00Z`);
      if (Number.isFinite(lastMs) && Number.isFinite(todayMs)) {
        joursInactif = String(Math.max(0, Math.floor((todayMs - lastMs) / 86_400_000)));
      }
    }

    customerRows.push(
      [
        cell(labelWithCompany),
        cell(c.customerType),
        c.totalCommandes,
        c.totalBouteilles,
        num(c.caTotalTTC),
        num(c.margeTotaleEuro),
        num(c.margeMoyennePct, 1),
        num(c.resteAEncaisserTTC),
        c.bouteillesPretesLBG,
        c.bouteillesAttenteDomaine,
        cell(c.derniereDate),
        joursInactif,
        cell(c.domainesFavoris.join(', ')),
      ].join('\t')
    );

    if (c.bouteillesPretesLBG > 0) {
      for (const o of c.orders) {
        if (o.statut !== 'recu_lbg') continue;
        const qty = Math.max(0, o.qte - (o.qteRemise ?? 0));
        if (qty <= 0) continue;
        readyPickupLines.push(
          [cell(displayName), cell(o.produitLabel), qty, cell(o.vente)].join('\t')
        );
      }
    }
  });

  const buildClientsSection = (maxClients: number): string => {
    const slice = customerRows.slice(0, maxClients);
    const lines = [
      slice.length < customers.length
        ? `## CLIENTS & CRM (${slice.length} principaux sur ${customers.length})`
        : `## CLIENTS & CRM (${customers.length})`,
      'client\tsegment\tcmds\tbtl\tcaTTC\tmargeEUR\tmarge%\tduTTC\tpretes\tattente\tderniereDate\tjoursInactif\tdomainesFavoris',
      ...slice,
    ];
    if (readyPickupLines.length > 0) {
      lines.push(
        '',
        `## BOUTEILLES PRETES EN CAVE A REMETTRE (${readyPickupLines.length} lignes)`,
        'client\tcuvee\tqte\tvente',
        ...readyPickupLines.slice(0, 150)
      );
    }
    return lines.join('\n');
  };

  // --- 6. Campagnes, Lots fournisseurs actifs/non payés, Charges, Factures, Ajustements ---
  const opsLines: string[] = [];
  if (ctx.campaigns.length > 0) {
    opsLines.push('## PLANNING DES CAMPAGNES', 'nom\tdomaine\touverture\tlivraison\tcanal\tstatut\tcibleBtl');
    for (const cp of ctx.campaigns) {
      opsLines.push(
        [
          cell(cp.nom),
          cell(cp.domaine),
          cell(cp.dateOuverture),
          cell(cp.dateLivraisonEstimee ?? ''),
          cell(cp.canal),
          cell(cp.statut),
          cp.targetBottles ?? '',
        ].join('\t')
      );
    }
  }

  const activeOrUnpaidLots = ctx.lots.filter(
    (l) => l.qteRecue < l.qteCommandee || l.paymentStatus === 'non_paye'
  );
  if (activeOrUnpaidLots.length > 0) {
    opsLines.push(
      '',
      `## LOTS FOURNISSEURS EN ATTENTE OU NON PAYES (${activeOrUnpaidLots.length})`,
      'domaine\tcuvee\tdate\tref\ttype\tstatut\tcmd\trecu\tcoutHT\tportHT\tpaye'
    );
    for (const l of activeOrUnpaidLots.slice(0, 100)) {
      const cat = catalogMap.get(l.catalogId);
      opsLines.push(
        [
          cell(cat?.domaine ?? ''),
          cell(cat?.cuvee ?? l.catalogId),
          cell(l.dateAchat),
          cell(l.referenceFacture),
          cell(l.typeAchat),
          cell(l.statutLot),
          l.qteCommandee,
          l.qteRecue,
          num(l.coutUnitaireHT),
          num(l.shippingHT ?? 0),
          cell(l.paymentStatus ?? ''),
        ].join('\t')
      );
    }
  }

  if (expenses.length > 0) {
    opsLines.push('', `## CHARGES D EXPLOITATION (${expenses.length})`, 'date\tcat\tlibelle\tfournisseur\tht\ttva%');
    for (const e of expenses.slice(0, 80)) {
      opsLines.push(
        [
          cell(e.date),
          cell(e.category),
          cell(e.label),
          cell(e.supplier ?? ''),
          num(e.amountHT),
          num(e.tvaRatePct, 1),
        ].join('\t')
      );
    }
  }

  if (invoices.length > 0) {
    opsLines.push('', `## FACTURES & AVOIRS EMIS (${invoices.length})`, 'numero\ttype\tdate\tvente\tclient\tht\ttva\tttc\tstatut');
    for (const inv of [...invoices].sort((a, b) => b.date.localeCompare(a.date)).slice(0, 80)) {
      const snapName = maskClientName(
        inv.customerSnapshot.prenom,
        inv.customerSnapshot.nom,
        anon
      );
      opsLines.push(
        [
          cell(inv.invoiceNumber),
          cell(inv.docType),
          cell(inv.date),
          cell(inv.vente),
          cell(snapName),
          num(inv.totalHT),
          num(inv.totalTVA),
          num(inv.totalTTC),
          cell(inv.paymentStatus ?? ''),
        ].join('\t')
      );
    }
  }

  if (adjustments.length > 0) {
    opsLines.push('', `## AJUSTEMENTS DE STOCK (${adjustments.length})`, 'date\tcuvee\tmotif\tdelta\tcoutHT');
    for (const a of adjustments.slice(0, 60)) {
      const cat = catalogMap.get(a.catalogId);
      opsLines.push(
        [
          cell(a.date),
          cell(cat ? `${cat.domaine} - ${cat.cuvee}` : a.catalogId),
          cell(a.reason),
          a.qtyDelta,
          num(a.unitCostHT),
        ].join('\t')
      );
    }
  }
  const opsSection = opsLines.join('\n');

  // --- 7. Commandes détaillées récentes (fenêtre hiérarchique bornée) ---
  const sortedOrders = [...validNonCancelledOrders].sort((a, b) =>
    b.date.localeCompare(a.date)
  );

  const buildOrdersSection = (maxOrders: number): string => {
    if (sortedOrders.length === 0 || maxOrders <= 0) {
      return `## COMMANDES DETAILLEES (0/${sortedOrders.length} lignes affichees ; bilans & fiches clients 100% complets)`;
    }
    const slice = sortedOrders.slice(0, maxOrders);
    const lines = [
      `## COMMANDES DETAILLEES (${slice.length} plus recentes sur ${sortedOrders.length} ; bilans & fiches clients 100% complets)`,
      'date\tref\tvente\tclient\tcuvee\tqte\tpuTTC\tstatut\tsource\tpaye\tfacture',
    ];
    for (const o of slice) {
      const cKey = resolveCustomerKey(o, nameToEmail, aliasToKey);
      const clientLabel =
        o.source === 'perso'
          ? 'Cave perso'
          : customerDisplayByKey.get(cKey) ??
            maskClientName(o.prenomClient, o.nomClient, anon);
      lines.push(
        [
          cell(o.date),
          cell(o.refCommande),
          cell(o.vente),
          cell(clientLabel),
          cell(o.produitLabel),
          o.qte,
          num(o.prixUnitaireTTC),
          cell(o.statut),
          cell(o.source),
          cell(o.paymentStatus ?? ''),
          cell(o.invoiceNumber ?? ''),
        ].join('\t')
      );
    }
    return lines.join('\n');
  };

  for (const clientLimit of [customers.length, 300, 100, 30]) {
    const baseHead = [
      summarySection,
      catalogSection,
      domainsSection,
      buildClientsSection(clientLimit),
      opsSection,
    ]
      .filter(Boolean)
      .join('\n\n');

    for (const orderLimit of [200, 100, 50, 0]) {
      const candidate = `${baseHead}\n\n${buildOrdersSection(orderLimit)}`;
      if (candidate.length <= MAX_SNAPSHOT_CHARS) {
        return candidate;
      }
    }
  }

  // Ultime garde-fou si catalogue géant : tronquer proprement sous MAX_SNAPSHOT_CHARS
  const minimalHead = [
    summarySection,
    catalogSection,
    domainsSection,
    buildClientsSection(20),
    opsSection,
  ]
    .filter(Boolean)
    .join('\n\n');
  return `${minimalHead}\n\n${buildOrdersSection(0)}`.slice(0, MAX_SNAPSHOT_CHARS);
}
