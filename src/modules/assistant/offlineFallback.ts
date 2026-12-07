import {
  formatEUR,
  formatPct,
  normalizeSearchText,
} from '../../utils/wineMath';
import {
  sanitizeForPrivacy,
  TOOLS,
  type AssistantToolContext,
} from './tools';
import type {
  AssistantAnswer,
  AssistantToolName,
  ResultCard,
} from './types';

export interface OfflineAssistantResult {
  answer: AssistantAnswer;
  cards: ResultCard[];
}

const FRENCH_MONTHS: Record<string, string> = {
  janvier: '01',
  fevrier: '02',
  mars: '03',
  avril: '04',
  mai: '05',
  juin: '06',
  juillet: '07',
  aout: '08',
  septembre: '09',
  octobre: '10',
  novembre: '11',
  decembre: '12',
};

function extractPeriodMonth(normQ: string): string | undefined {
  const isoMatch = normQ.match(/\b(20\d{2}-\d{2})\b/);
  if (isoMatch) return isoMatch[1];

  for (const [name, mm] of Object.entries(FRENCH_MONTHS)) {
    const re = new RegExp(`\\b${name}\\s+(20\\d{2})\\b`);
    const m = normQ.match(re);
    if (m) return `${m[1]}-${mm}`;
  }

  const yearOnly = normQ.match(/\b(20\d{2})\b/);
  if (yearOnly) return yearOnly[1];
  return undefined;
}

function detectKnownDomain(normQ: string, ctx: AssistantToolContext): string | undefined {
  const domains = Array.from(
    new Set(ctx.catalog.map((c) => c.domaine).filter(Boolean))
  ).sort((a, b) => b.length - a.length);

  for (const dom of domains) {
    const cleanDom = normalizeSearchText(dom)
      .replace(/^domaine\s+/, '')
      .replace(/^champagne\s+/, '');
    if (cleanDom.length >= 4 && normQ.includes(cleanDom)) {
      return dom;
    }
  }
  return undefined;
}

function detectRegion(normQ: string): string | undefined {
  const regions = [
    'bourgogne',
    'chablis',
    'jura',
    'champagne',
    'alsace',
    'loire',
    'rhone',
    'beaujolais',
    'bordeaux',
    'languedoc',
    'savoie',
  ];
  const matched = regions.filter((r) => normQ.includes(r));
  if (matched.length === 0) return undefined;
  return matched.join(', ');
}

function detectColor(normQ: string): string | undefined {
  if (/\borange\b/.test(normQ)) return 'Orange';
  if (/\bblancs?\b/.test(normQ)) return 'Blanc';
  if (/\brouges?\b/.test(normQ)) return 'Rouge';
  if (/\broses?\b/.test(normQ)) return 'Rosé';
  if (/\b(effervescent|champagne|cremant|petillant)\b/.test(normQ)) {
    return 'Effervescent';
  }
  if (/\b(jaune|oxydatif)\b/.test(normQ)) return 'Jaune';
  if (/\b(doux|liquoreux|moelleux)\b/.test(normQ)) return 'Doux';
  return undefined;
}

async function runTool(
  name: AssistantToolName,
  ctx: AssistantToolContext,
  args: Record<string, unknown>
): Promise<{ safeOutput: Record<string, unknown>; cards: ResultCard[] }> {
  const tool = TOOLS[name];
  const raw = await tool.run(ctx, args);
  const cards = tool.toCards(raw, ctx);
  const safeOutput = sanitizeForPrivacy(raw, ctx.settings.anonymizeClients);
  return { safeOutput, cards };
}

/**
 * Routeur déterministe de secours (sans LLM) quand Gemini est indisponible ou hors-ligne.
 * S'appuie exclusivement sur les outils métier déterministes et respecte anonymizeClients.
 */
export async function runOfflineAssistantFallback(
  question: string,
  ctx: AssistantToolContext
): Promise<OfflineAssistantResult> {
  const q = question.trim();
  const normQ = normalizeSearchText(q);
  const domainHint = detectKnownDomain(normQ, ctx);
  const regionHint = detectRegion(normQ);
  const colorHint = detectColor(normQ);
  const periodHint = extractPeriodMonth(normQ);

  // 1. Préparation d'imports / factures
  if (/\bhelloasso\b/.test(normQ)) {
    const { cards } = await runTool('prepare_operation', ctx, {
      operation: 'import_helloasso',
    });
    return {
      answer: {
        text: "Voici l'accès direct à l'assistant d'import **HelloAsso** (aucune ligne n'est écrite avant votre validation).",
        citedIds: [],
        followUps: ['Qui a des bouteilles prêtes en cave à remettre ?'],
        usedTools: ['prepare_operation'],
      },
      cards,
    };
  }

  if (/\b(facture ia|scanner|scan|pdf de facture)\b/.test(normQ)) {
    const { cards } = await runTool('prepare_operation', ctx, {
      operation: 'invoice_ai',
    });
    return {
      answer: {
        text: "Voici le bouton pour ouvrir le scanner **Facture IA** (PDF, photo ou texte).",
        citedIds: [],
        followUps: ['Quels lots fournisseurs sont encore en attente ?'],
        usedTools: ['prepare_operation'],
      },
      cards,
    };
  }

  // 2. Alertes stock : déficits & achats en avance
  if (/\b(deficit|manquant|recommander|commander au domaine)\b/.test(normQ)) {
    const { safeOutput, cards } = await runTool('stock_alerts_and_advances', ctx, {
      kind: 'deficit',
      limit: 12,
    });
    const totals = (safeOutput.totals as Record<string, number>) ?? {};
    return {
      answer: {
        text: `**${totals.deficitCuveesCount ?? 0} cuvée(s)** en déficit (**${totals.totalDeficitBottles ?? 0} btl** manquantes à commander au domaine).`,
        citedIds: [],
        followUps: [
          'Quel est notre capital immobilisé en achats d’avance ?',
          'Voir les fournisseurs et bons de commande',
        ],
        usedTools: ['stock_alerts_and_advances'],
      },
      cards,
    };
  }

  if (/\b(avance|capital immobilise|immobilise|dormant)\b/.test(normQ)) {
    const { safeOutput, cards } = await runTool('stock_alerts_and_advances', ctx, {
      kind: 'advance_unsold',
      limit: 12,
    });
    const totals = (safeOutput.totals as Record<string, number>) ?? {};
    return {
      answer: {
        text: `Stock en avance libre : **${totals.totalAdvanceBottles ?? 0} btl** sur **${totals.advanceCuveesCount ?? 0} référence(s)** pour **${formatEUR(totals.totalCapitalAdvanceHT ?? 0)} HT** immobilisés.`,
        citedIds: [],
        followUps: ['Quelles cuvées dois-je recommander au domaine ?'],
        usedTools: ['stock_alerts_and_advances'],
      },
      cards,
    };
  }

  // 3. Domaines fournisseurs, dettes domaines & bons de commande
  if (
    /\b(bon de commande|bons de commande|\bpo\b|dette|dettes|franco|fournisseur|fournisseurs)\b/.test(
      normQ
    ) &&
    !/\b(lot|lots|reception|transit)\b/.test(normQ)
  ) {
    const { safeOutput, cards } = await runTool('domains_and_purchase_orders', ctx, {
      domaineQuery: domainHint,
      onlyUnpaidLots: /\b(dette|non paye|impaye|a payer)\b/.test(normQ),
      limit: 12,
    });
    const totals = (safeOutput.totals as Record<string, number>) ?? {};
    return {
      answer: {
        text: `**${totals.domainsCount ?? 0} domaine(s)** suivis · Dettes fournisseurs : **${formatEUR(totals.dettesDomainesHT ?? 0)} HT** (${totals.unpaidLotsCount ?? 0} lot(s)) · Bons de commande ouverts : **${totals.openPurchaseOrdersCount ?? 0}**.`,
        citedIds: [],
        followUps: ['Quels lots fournisseurs sont encore en attente ?'],
        usedTools: ['domains_and_purchase_orders'],
      },
      cards,
    };
  }

  // 4. Comptabilité & TVA
  if (/\b(tva|comptab|facture|facturer|avoir|avoirs)\b/.test(normQ)) {
    const { safeOutput, cards } = await runTool('accounting_and_vat', ctx, {
      periodMonth: periodHint ?? 'all',
      onlyUninvoiced: /\b(non facture|sans facture|a facturer|a emettre)\b/.test(
        normQ
      ),
      limit: 12,
    });
    const vat = (safeOutput.vat as Record<string, number>) ?? {};
    const counts = (safeOutput.counts as Record<string, number>) ?? {};
    return {
      answer: {
        text: `TVA collectée : **${formatEUR(vat.tvaCollectee ?? 0)}** · TVA déductible : **${formatEUR(vat.tvaDeductible ?? 0)}** · Solde net : **${formatEUR(vat.tvaNette ?? 0, true)}**. Commandes à facturer : **${counts.uninvoicedCount ?? 0}**.`,
        citedIds: [],
        followUps: ['Quels clients ont encore un reste à encaisser ?'],
        usedTools: ['accounting_and_vat'],
      },
      cards,
    };
  }

  // 5. Clients ciblés, meilleurs acheteurs, impayés, affinités & WhatsApp
  if (
    /\b(acheteur|acheteurs|whatsapp|impaye|impayes|encaisser|relance|meilleurs?\s+clients?|liste\s+(?:nos\s+|des\s+|les\s+)?clients?|clients?.*chiffre\s+d\s+affaires)\b/.test(
      normQ
    )
  ) {
    const { safeOutput, cards } = await runTool('customer_insights_and_recap', ctx, {
      affinityQuery: regionHint ?? domainHint,
      onlyReadyForPickup: /\b(pret|prete|pretes|cave|recuperer)\b/.test(normQ),
      onlyUnpaid: /\b(impaye|impayes|encaisser|du)\b/.test(normQ),
      includeWhatsAppDraft: /\bwhatsapp\b/.test(normQ),
      limit: 10,
    });
    return {
      answer: {
        text: `**${Number(safeOutput.totalClients ?? 0)} client(s)** correspondants · Reste à encaisser total : **${formatEUR(Number(safeOutput.totalUnpaidTTC ?? 0))} TTC**.`,
        citedIds: [],
        followUps: ['Qui a des bouteilles prêtes en cave à remettre ?'],
        usedTools: ['customer_insights_and_recap'],
      },
      cards,
    };
  }

  // 6. Logistique, remises clients, lots en attente, campagnes
  if (
    /\b(pret|prete|pretes|remettre|recuperer|livraison|livraisons|lot|lots|reception|transit|campagne|planning)\b/.test(
      normQ
    )
  ) {
    const focus = /\b(campagne|planning)\b/.test(normQ)
      ? 'campaigns'
      : /\b(lot|lots|transit)\b/.test(normQ)
        ? 'pending_lots'
        : /\b(attente domaine)\b/.test(normQ)
          ? 'awaiting_domain'
          : 'ready_pickup';

    const { safeOutput, cards } = await runTool('logistics_and_deliveries', ctx, {
      focus,
      domaine: domainHint,
      limit: 12,
    });
    const totals = (safeOutput.totals as Record<string, number>) ?? {};
    return {
      answer: {
        text: `Logistique : **${totals.readyTotalBottles ?? 0} btl** prêtes en cave (${totals.readyClientsCount ?? 0} client(s)), **${totals.awaitingTotalBottles ?? 0} btl** en attente domaine et **${totals.pendingLotBottles ?? 0} btl** en transit fournisseur.`,
        citedIds: [],
        followUps: ['Quelles cuvées sont en déficit à commander ?'],
        usedTools: ['logistics_and_deliveries'],
      },
      cards,
    };
  }

  // 7. Clients génériques (hors requêtes logistiques ci-dessus)
  if (/\b(client|clients)\b/.test(normQ)) {
    const { safeOutput, cards } = await runTool('customer_insights_and_recap', ctx, {
      affinityQuery: regionHint ?? domainHint,
      onlyReadyForPickup: false,
      onlyUnpaid: false,
      includeWhatsAppDraft: false,
      limit: 10,
    });
    return {
      answer: {
        text: `**${Number(safeOutput.totalClients ?? 0)} client(s)** correspondants · Reste à encaisser total : **${formatEUR(Number(safeOutput.totalUnpaidTTC ?? 0))} TTC**.`,
        citedIds: [],
        followUps: ['Qui a des bouteilles prêtes en cave à remettre ?'],
        usedTools: ['customer_insights_and_recap'],
      },
      cards,
    };
  }

  // 7. Rentabilité, marges & simulation prix
  if (
    /\b(marge|marges|rentab|benefice|pnl|bilan|chiffre d affaires|\bca\b|resultat|simule|simulation)\b/.test(
      normQ
    )
  ) {
    const priceMatch = q.match(/(\d+(?:[.,]\d+)?)\s*€/);
    const simPrice = priceMatch
      ? parseFloat(priceMatch[1].replace(',', '.'))
      : undefined;
    const { safeOutput, cards } = await runTool('profitability_and_pricing', ctx, {
      groupBy: /\bdomaine\b/.test(normQ) ? 'domaine' : 'campaign',
      domaine: domainHint,
      periodMonth: periodHint ?? 'all',
      simulateQuery: /\bsimule\b/.test(normQ) ? q : undefined,
      simulatePriceTTC: simPrice,
      limit: 12,
    });
    const summary = (safeOutput.summary as Record<string, number>) ?? {};
    return {
      answer: {
        text: `Bilan négoce : **${summary.totalBottles ?? 0} btl** vendues · CA TTC **${formatEUR(summary.caTTC ?? 0)}** · Marge commerciale **${formatEUR(summary.margeNette ?? 0, true)}** (**${formatPct(summary.margePct ?? 0)}**) · Résultat net d'exploitation **${formatEUR(summary.resultatNetExploitationHT ?? 0, true)} HT**.`,
        citedIds: [],
        followUps: ['Quelles cuvées ont une marge inférieure à 5 % ?'],
        usedTools: ['profitability_and_pricing'],
      },
      cards,
    };
  }

  // 8. Recherche catalogue & stock par défaut
  const benchMatch = normQ.match(/(\d+)\s*%/);
  const onlyHiddenPublic = /\b(masquee|masquees|cachee|cachees|pas sur la carte|hors vitrine)\b/.test(
    normQ
  );
  const onlyPublic =
    !onlyHiddenPublic && /\b(carte des vins|vitrine|publique)\b/.test(normQ);
  const stockState = /\b(dispo|disponible|disponibles|libre|libres|en cave|reste)\b/.test(
    normQ
  )
    ? 'dispo'
    : 'all';

  const { safeOutput, cards } = await runTool('search_catalog_and_stock', ctx, {
    domaine: domainHint,
    region: regionHint,
    color: colorHint,
    stockState,
    onlyPublic,
    onlyHiddenPublic,
    minDiscountVsBenchPct: benchMatch ? Number(benchMatch[1]) : undefined,
    query: !domainHint && !regionHint && !colorHint && !benchMatch ? q : undefined,
    limit: 12,
  });
  const agg = (safeOutput.aggregates as Record<string, number>) ?? {};

  return {
    answer: {
      text: `**${Number(safeOutput.totalMatches ?? 0)} cuvée(s)** trouvée(s) · **${agg.totalDispo ?? 0} btl** libres à la vente · **${agg.totalPhysique ?? 0} btl** en cave · Capital HT **${formatEUR(agg.totalCapitalHT ?? 0)}**.`,
      citedIds: [],
      followUps: [
        'Quelles cuvées dois-je recommander au domaine ?',
        'Qui a des bouteilles prêtes en cave à remettre ?',
      ],
      usedTools: ['search_catalog_and_stock'],
    },
    cards,
  };
}
