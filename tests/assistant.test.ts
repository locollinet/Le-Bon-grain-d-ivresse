import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import type http from 'node:http';
import type { AddressInfo } from 'node:net';
import { ThinkingLevel } from '@google/genai';
import { createApp } from '../server.ts';
import { parseFinalAnswerJson } from '../server/aiAssistant.ts';
import {
  assistantModelList,
  buildModelConfig,
  setAiClientFactory,
  type AiClientLike,
} from '../server/gemini.ts';
import { MAX_CALLS_PER_QUESTION, resetGuardsForTest } from '../server/guard.ts';
import {
  DEFAULT_SETTINGS,
  DEFAULT_STORAGE_SITES,
  DEMO_ALL_LOTS,
  DEMO_EXTRA_LOTS,
  INITIAL_CAMPAIGNS,
  INITIAL_CATALOG,
  INITIAL_LOTS,
  INITIAL_ORDERS,
  SAMPLE_HELLOASSO_PASTE,
} from '../src/data/seedData.ts';
import {
  computeBottleEconomics,
  computeCustomerSummaries,
  computeOrderLineEconomics,
  computeRecommendedBasePriceTTC,
  computeStockSummaries,
  estimateSiteMonthlyStorageCostHT,
} from '../src/utils/wineMath.ts';
import {
  groupParsedRowsToOrderLines,
  parseHelloAssoText,
} from '../src/utils/helloAssoParser.ts';
import {
  availableTools,
  sanitizeForPrivacy,
  TOOLS,
  type AssistantToolContext,
} from '../src/modules/assistant/tools.ts';
import { ASSISTANT_TOOL_NAMES } from '../src/modules/assistant/types.ts';
import { trimHistorySafely } from '../src/modules/assistant/client.ts';
import { searchHelpArticles } from '../src/modules/assistant/helpContent.ts';
import { runOfflineAssistantFallback } from '../src/modules/assistant/offlineFallback.ts';
import {
  buildAssistantSnapshot,
  inferWineCountry,
  MAX_SNAPSHOT_CHARS,
} from '../src/modules/assistant/snapshot.ts';

function buildSeedContext(overrides?: Partial<AssistantToolContext>): AssistantToolContext {
  return {
    catalog: INITIAL_CATALOG,
    lots: INITIAL_LOTS,
    orders: INITIAL_ORDERS,
    campaigns: INITIAL_CAMPAIGNS,
    settings: { ...DEFAULT_SETTINGS },
    activeTab: 'dashboard',
    ...overrides,
  };
}

async function withTestServer(
  run: (baseUrl: string) => Promise<void>
): Promise<void> {
  resetGuardsForTest();
  const app = createApp();
  const server = await new Promise<http.Server>((resolve) => {
    const s = app.listen(0, '127.0.0.1', () => resolve(s));
  });
  try {
    const addr = server.address() as AddressInfo;
    await run(`http://127.0.0.1:${addr.port}`);
  } finally {
    setAiClientFactory(null);
    resetGuardsForTest();
    await new Promise<void>((resolve, reject) => {
      server.close((err) => (err ? reject(err) : resolve()));
    });
  }
}

test('Excel economics formulas match user spreadsheet', () => {
  assert.equal(INITIAL_CATALOG.length, 396);

  const tissotDd = INITIAL_CATALOG.find((c) => c.id === 'cat_tissot_dd');
  assert.ok(tissotDd, 'Tissot DD 2024 should exist in seed catalog');

  const ddEcon = computeBottleEconomics(tissotDd, DEFAULT_SETTINGS);
  assert.ok(Math.abs(ddEcon.coutTotalHT - 19.1) < 1e-6);
  assert.ok(Math.abs(ddEcon.margeEuro - 0.9) < 1e-6);
  assert.ok(Math.abs(ddEcon.margePct - 4.71204188) < 1e-3);

  // Pattes-Loup 2026 uses historical 3.00 € logistics override: 57 / 1.2 - 37 - 3 = 7.50 € (18.75%)
  const pattesBeauregard = INITIAL_CATALOG.find(
    (c) => c.id === 'cat_pattes_beauregard_22'
  );
  assert.ok(pattesBeauregard, 'Pattes-Loup Beauregard 2022 should exist');
  const plEcon = computeBottleEconomics(pattesBeauregard, DEFAULT_SETTINGS);
  assert.ok(Math.abs(plEcon.margeEuro - 7.5) < 1e-6);
  assert.ok(Math.abs(plEcon.margePct - 18.75) < 1e-6);

  const recommended = computeRecommendedBasePriceTTC(
    tissotDd.tarifAchatHT,
    DEFAULT_SETTINGS,
    tissotDd
  );
  assert.equal(recommended, 24.87);

  const vernayEncre = INITIAL_CATALOG.find((c) => c.id === 'cat_vernay_terres_encre');
  assert.ok(vernayEncre, 'Vernay Terres d encre should exist');
  const encreEcon = computeBottleEconomics(vernayEncre, DEFAULT_SETTINGS);
  assert.ok(Math.abs(encreEcon.margeEuro - -1 / 3) < 1e-6);

  // Perso tasting at 0 € must never distort commercial margin
  const persoEcon = computeOrderLineEconomics(
    {
      id: 'ord_test_perso',
      date: '2026-10-15',
      refCommande: 'TEST-PERSO-1',
      vente: 'Tissot Octobre 2026',
      nomClient: 'Becker',
      prenomClient: 'Romain',
      emailClient: '',
      catalogId: tissotDd.id,
      produitLabel: tissotDd.cuvee,
      prixUnitaireTTC: 0,
      qte: 2,
      statut: 'remis_client',
      source: 'perso',
    },
    tissotDd,
    DEFAULT_SETTINGS
  );
  assert.equal(persoEcon.isPerso, true);
  assert.equal(persoEcon.margeEuroTotal, 0);
  assert.equal(persoEcon.coutVinHT, 29.2);
});

test('HelloAsso parser handles raw comma CSV, promos, cancellations and duplicate refs', () => {
  const rows = parseHelloAssoText(SAMPLE_HELLOASSO_PASTE, INITIAL_CATALOG);
  assert.equal(rows.length, 6);
  assert.equal(rows[0].cleanCuveeName, 'Marsannay rouge 2023');
  assert.equal(rows[0].mappedStatus, 'attente_reception');
  assert.equal(rows[5].mappedStatus, 'annule');

  // Group without skipping duplicates first, then verify duplicate ref exclusion
  const grouped = groupParsedRowsToOrderLines(rows, 'Vente Novembre 2026');
  // First command 196410220 has 2x Marsannay + 1x Sursis, 2nd has 1x Marsannay + 1x Quarts 37.5cl, 3rd Annulé
  const validated = grouped.filter((g) => g.statut !== 'annule');
  assert.equal(validated.length, 4);
  assert.equal(validated[0].qte, 2);

  // Promo code deduction test
  const promoCsv = [
    'Référence commande,Date de la commande,Statut de la commande,Nom payeur,Prénom payeur,Email payeur,Raison sociale,Moyen de paiement,Tarif,Montant tarif,Code Promo,Montant code promo',
    '199000001,2026-11-18 10:00:00,Validé,Martin,Luc,luc@example.com,,Carte bancaire,Carte Sursis 2022,41,AMI,-5',
  ].join('\n');
  const promoRows = parseHelloAssoText(promoCsv, INITIAL_CATALOG);
  assert.equal(promoRows.length, 1);
  assert.equal(promoRows[0].cleanCuveeName, 'Sursis 2022');
  assert.equal(promoRows[0].montantTTC, 36);
  assert.equal(promoRows[0].codePromo, 'AMI');
  assert.equal(promoRows[0].discountTTC, 5);
});

test('Customer merge resolves email-less direct orders into main email profile', () => {
  const stockRows = computeStockSummaries(INITIAL_CATALOG, INITIAL_LOTS, INITIAL_ORDERS);
  assert.ok(stockRows.length >= INITIAL_CATALOG.length);

  const syntheticOrders = [
    {
      id: 'o1',
      date: '2026-10-01',
      refCommande: 'HA-TEST-1',
      vente: 'Tissot Octobre 2026',
      nomClient: 'Pasquet',
      prenomClient: 'Romain',
      emailClient: 'romain.pasquet@test.fr',
      catalogId: 'cat_tissot_sursis',
      produitLabel: 'Sursis 2022',
      prixUnitaireTTC: 41,
      qte: 1,
      statut: 'recu_lbg' as const,
      source: 'helloasso' as const,
    },
    {
      id: 'o2',
      date: '2026-10-05',
      refCommande: 'DIR-TEST-2',
      vente: 'Tissot Octobre 2026',
      nomClient: 'Pasquet',
      prenomClient: 'Romain',
      emailClient: '',
      catalogId: 'cat_tissot_dd',
      produitLabel: 'DD 2024',
      prixUnitaireTTC: 24,
      qte: 2,
      statut: 'recu_lbg' as const,
      source: 'direct' as const,
    },
  ];

  const catalogMap = new Map(INITIAL_CATALOG.map((c) => [c.id, c]));
  const summaries = computeCustomerSummaries(
    syntheticOrders,
    catalogMap,
    DEFAULT_SETTINGS
  );
  assert.equal(summaries.length, 1);
  assert.equal(summaries[0].totalBouteilles, 3);
  assert.equal(summaries[0].bouteillesPretesLBG, 3);
});

test('sanitizeForPrivacy strips emails always and hides raw names when anonymizeClients is true', () => {
  const samplePayload = {
    nomClient: 'Piereschi',
    prenomClient: 'Didier',
    emailClient: 'didierpiereschi@yahoo.fr',
    displayName: 'Didier Piereschi',
    nested: {
      email: 'simon@example.com',
      clientDisplayName: 'Simon Milléquand',
    },
    prefill: {
      nomClient: 'Pasquet',
      prenomClient: 'Romain',
      emailClient: 'romain@example.com',
    },
  };

  // Even when anonymizeClients is false, raw email keys are stripped
  const publicSafe = sanitizeForPrivacy(samplePayload, false) as Record<string, any>;
  assert.equal('emailClient' in publicSafe, false);
  assert.equal('email' in publicSafe.nested, false);
  assert.equal(publicSafe.displayName, 'Didier Piereschi');

  // When anonymizeClients is true, customer names are masked too
  const anonSafe = sanitizeForPrivacy(samplePayload, true) as Record<string, any>;
  const serialized = JSON.stringify(anonSafe);
  assert.equal(serialized.includes('Piereschi'), false);
  assert.equal(serialized.includes('Milléquand'), false);
  assert.equal(serialized.includes('yahoo.fr'), false);
  assert.equal(serialized.includes('example.com'), false);
});

test('Strict Excel mode vs Demo lots behavior', () => {
  // Default lots contain zero fake demo entries
  assert.equal(INITIAL_LOTS.some((l) => l.origin === 'demo'), false);
  assert.equal(DEMO_EXTRA_LOTS.every((l) => l.origin === 'demo'), true);

  const strictRows = computeStockSummaries(INITIAL_CATALOG, INITIAL_LOTS, INITIAL_ORDERS);
  const byId = new Map(strictRows.map((r) => [r.catalog.id, r]));

  // Labet received in Excel Col K has 0 fake surplus & 0 false deficit
  const labetChalasse = byId.get('cat_labet_chalasse');
  assert.ok(labetChalasse);
  assert.equal(labetChalasse.disponibleVente, 0);
  assert.equal(labetChalasse.physiqueCave, 3);

  const labetChampsRouges = byId.get('cat_labet_champs_rouges');
  assert.ok(labetChampsRouges);
  assert.equal(labetChampsRouges.disponibleVente, 0);
  assert.equal(labetChampsRouges.physiqueCave, 5);

  // Pattes-Loup Dispos match Tarifs col S
  assert.equal(byId.get('cat_pattes_vent_dange_20')?.disponibleVente, 20);
  assert.equal(byId.get('cat_pattes_jouan_19')?.disponibleVente, 24);
  assert.equal(byId.get('cat_pattes_vent_dange')?.disponibleVente, 5);

  // Tissot awaiting reception shows real order deficit until invoiced or demo enabled
  assert.ok((byId.get('cat_tissot_sursis')?.disponibleVente ?? 0) < 0);

  // In Demo mode, Tissot orders are covered + Sursis advance + Pataille available
  const demoRows = computeStockSummaries(INITIAL_CATALOG, DEMO_ALL_LOTS, INITIAL_ORDERS);
  const demoById = new Map(demoRows.map((r) => [r.catalog.id, r]));
  assert.ok((demoById.get('cat_tissot_sursis')?.disponibleVente ?? 0) > 0);
  assert.equal(demoById.get('cat_pataille_marsannay')?.disponibleVente, 12);
});

test('All 7 assistant tools run deterministically with cards and safety checks', async () => {
  const ctx = buildSeedContext();
  assert.deepEqual(availableTools(ctx), [...ASSISTANT_TOOL_NAMES]);

  // 1. search_catalog_and_stock (Bourgogne Dispos Pattes-Loup in strict Excel mode)
  const searchOut = await TOOLS.search_catalog_and_stock.run(ctx, {
    region: 'Bourgogne',
    stockState: 'dispo',
    limit: 5,
  });
  assert.ok(Array.isArray(searchOut.items) && searchOut.items.length > 0);
  assert.ok(TOOLS.search_catalog_and_stock.toCards(searchOut, ctx).length > 0);

  // 2. logistics_and_deliveries
  const logOut = await TOOLS.logistics_and_deliveries.run(ctx, {
    focus: 'ready_pickup',
    limit: 10,
  });
  assert.ok((logOut.totals as any).readyTotalBottles > 0);
  assert.ok(TOOLS.logistics_and_deliveries.toCards(logOut, ctx).length > 0);

  // 3. stock_alerts_and_advances
  const alertOut = await TOOLS.stock_alerts_and_advances.run(ctx, {
    kind: 'all',
    limit: 10,
  });
  assert.ok(typeof (alertOut.totals as any).totalCapitalAdvanceHT === 'number');
  assert.ok(TOOLS.stock_alerts_and_advances.toCards(alertOut, ctx).length > 0);

  // 4. profitability_and_pricing + simulation
  const simOut = await TOOLS.profitability_and_pricing.run(ctx, {
    simulateQuery: "Terres d'encre",
    simulatePriceTTC: 39,
  });
  const sim = simOut.simulation as any;
  assert.ok(sim, 'Simulation should find Vernay Terres d encre');
  assert.ok(sim.before.margeEuro < 0);
  assert.ok(sim.after.margeEuro > 2.5);
  assert.ok(TOOLS.profitability_and_pricing.toCards(simOut, ctx).length > 0);

  // 5. customer_insights_and_recap + anonymization + WhatsApp draft
  const custOut = await TOOLS.customer_insights_and_recap.run(
    buildSeedContext({ settings: { ...DEFAULT_SETTINGS, anonymizeClients: true } }),
    { clientQuery: 'Piereschi', includeWhatsAppDraft: true }
  );
  const safeCustOut = sanitizeForPrivacy(custOut, true);
  const serializedCust = JSON.stringify(safeCustOut);
  assert.equal(serializedCust.includes('Piereschi'), false);
  assert.equal(serializedCust.includes('Didier'), false);
  assert.equal(serializedCust.includes('yahoo.fr'), false);
  assert.equal(custOut.whatsappDraft, null);

  // 6. accounting_and_vat
  const vatOut = await TOOLS.accounting_and_vat.run(ctx, { periodMonth: 'all' });
  assert.ok((vatOut.vat as any).ventesTTC > 0);
  assert.ok(TOOLS.accounting_and_vat.toCards(vatOut, ctx).length > 0);

  // 7. prepare_operation duplicate detection + stock warning
  const dupOut = await TOOLS.prepare_operation.run(ctx, {
    operation: 'new_catalog_item',
    domaine: 'Champagne Geoffroy',
    cuveeQuery: 'Les Tiersaudes 2019',
  });
  assert.equal(dupOut.duplicateDetected, true);

  const oversizeOrderOut = await TOOLS.prepare_operation.run(ctx, {
    operation: 'direct_order',
    cuveeQuery: 'DD 2024',
    clientName: 'Romain Pasquet',
    quantity: 200,
  });
  assert.ok(
    typeof oversizeOrderOut.stockWarning === 'string' &&
      oversizeOrderOut.stockWarning.length > 0
  );
});

test('Help articles search and trimHistorySafely preserve tool-call boundaries', () => {
  const articles = searchHelpArticles('marge exw');
  assert.ok(articles.length > 0);

  const history = [
    { role: 'user' as const, parts: [{ text: 'Q1' }] },
    { role: 'model' as const, parts: [{ functionCall: { name: 'search_catalog_and_stock', args: {} } }] },
    { role: 'tool' as const, parts: [{ functionResponse: { name: 'search_catalog_and_stock', response: {} } }] },
    { role: 'model' as const, parts: [{ text: 'R1' }] },
    { role: 'user' as const, parts: [{ text: 'Q2' }] },
  ];
  const trimmed = trimHistorySafely(history, 3);
  assert.equal(trimmed[0].role, 'user');
});

test('golden.json contains valid scenarios across all expected tools', () => {
  const goldenPath = path.resolve(
    process.cwd(),
    'tests/assistant/golden.json'
  );
  const cases = JSON.parse(fs.readFileSync(goldenPath, 'utf8')) as Array<{
    id: string;
    prompt: string;
    expectedTools: string[];
  }>;
  assert.ok(cases.length >= 25);
  const validToolSet = new Set<string>(ASSISTANT_TOOL_NAMES);
  for (const item of cases) {
    assert.ok(item.id && item.prompt);
    for (const t of item.expectedTools) {
      assert.equal(validToolSet.has(t), true, `Unknown tool ${t} in ${item.id}`);
    }
  }
});

test('Express /api/ai/assistant preserves thoughtSignature, validates allowedTools, enforces turn quota and exempts feedback', async () => {
  await withTestServer(async (baseUrl) => {
    let callCount = 0;
    const seenPayloads: Array<{ contents: unknown; config: Record<string, unknown> }> = [];

    const mockClient: AiClientLike = {
      models: {
        async generateContent(params) {
          callCount++;
          seenPayloads.push({
            contents: params.contents,
            config: (params.config ?? {}) as Record<string, unknown>,
          });

          if (callCount === 1) {
            return {
              candidates: [
                {
                  content: {
                    role: 'model',
                    parts: [
                      {
                        thoughtSignature: 'sig-abc-123',
                        functionCall: {
                          id: 'call_1',
                          name: 'stock_alerts_and_advances',
                          args: { kind: 'deficit' },
                        },
                      },
                    ],
                  },
                },
              ],
            } as any;
          }

          return {
            text: JSON.stringify({
              text: 'Les déficits prioritaires ont été identifiés.',
              citedIds: ['cat_test'],
              followUps: ['Voir les achats fournisseurs'],
            }),
            candidates: [
              {
                content: {
                  role: 'model',
                  parts: [{ text: '{}' }],
                },
              },
            ],
          } as any;
        },
      },
    };

    setAiClientFactory(() => mockClient);

    // 1. Invalid tool must return 400
    const badRes = await fetch(`${baseUrl}/api/ai/assistant`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        questionId: 'q-bad-tool',
        history: [{ role: 'user', parts: [{ text: 'Bonjour' }] }],
        allowedTools: ['drop_database'],
        scope: { activeTab: 'dashboard', anonymizeClients: false, userLabel: 'Test' },
      }),
    });
    assert.equal(badRes.status, 400);

    // 2. Multi-turn flow preserving modelContent + thoughtSignature
    const qid = 'q-valid-loop';
    const turn1Res = await fetch(`${baseUrl}/api/ai/assistant`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'x-question-id': qid },
      body: JSON.stringify({
        questionId: qid,
        history: [{ role: 'user', parts: [{ text: 'Quels déficits avons-nous ?' }] }],
        allowedTools: [...ASSISTANT_TOOL_NAMES],
        scope: { activeTab: 'stock', anonymizeClients: false, userLabel: 'Romain' },
        toolRound: 0,
      }),
    });
    assert.equal(turn1Res.status, 200);
    const turn1 = (await turn1Res.json()) as any;
    assert.equal(turn1.kind, 'tool_calls');
    assert.equal(turn1.modelContent.parts[0].thoughtSignature, 'sig-abc-123');
    // Gemini 3/4 config check: temperature must be omitted when thinkingConfig is active
    assert.equal('temperature' in seenPayloads[0].config, false);

    const turn2Res = await fetch(`${baseUrl}/api/ai/assistant`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'x-question-id': qid },
      body: JSON.stringify({
        questionId: qid,
        lockedModel: turn1.model,
        toolRound: 1,
        allowedTools: [...ASSISTANT_TOOL_NAMES],
        scope: { activeTab: 'stock', anonymizeClients: false, userLabel: 'Romain' },
        history: [
          { role: 'user', parts: [{ text: 'Quels déficits avons-nous ?' }] },
          turn1.modelContent,
          {
            role: 'user',
            parts: [
              {
                functionResponse: {
                  id: 'call_1',
                  name: 'stock_alerts_and_advances',
                  response: { deficits: [] },
                },
              },
            ],
          },
        ],
      }),
    });
    assert.equal(turn2Res.status, 200);
    const turn2 = (await turn2Res.json()) as any;
    assert.equal(turn2.kind, 'answer');
    assert.deepEqual(turn2.answer.usedTools, ['stock_alerts_and_advances']);

    const sentHistory = seenPayloads[1].contents as Array<{ parts: Array<Record<string, unknown>> }>;
    assert.equal(sentHistory[1].parts[0].thoughtSignature, 'sig-abc-123');

    // 3. Turn quota: MAX_CALLS_PER_QUESTION = 5, 6th call with same questionId -> 429
    const quotaQid = 'q-quota-test';
    for (let i = 0; i < MAX_CALLS_PER_QUESTION; i++) {
      const r = await fetch(`${baseUrl}/api/ai/assistant`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          questionId: quotaQid,
          history: [{ role: 'user', parts: [{ text: 'Test quota' }] }],
          allowedTools: [],
          scope: { activeTab: 'dashboard', anonymizeClients: false, userLabel: 'Test' },
        }),
      });
      assert.equal(r.status, 200);
    }
    const sixth = await fetch(`${baseUrl}/api/ai/assistant`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        questionId: quotaQid,
        history: [{ role: 'user', parts: [{ text: 'Test quota 6' }] }],
        allowedTools: [],
        scope: { activeTab: 'dashboard', anonymizeClients: false, userLabel: 'Test' },
      }),
    });
    assert.equal(sixth.status, 429);

    // 4. Feedback endpoint remains allowed even after questionId quota is exhausted
    const fbRes = await fetch(`${baseUrl}/api/ai/assistant/feedback`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        questionId: quotaQid,
        vote: 'up',
        usedTools: ['stock_alerts_and_advances'],
      }),
    });
    assert.equal(fbRes.status, 200);
  });
});

test('Enriched search supports Chablis region, multi-domaine OR, onlyHiddenPublic and stock adjustments', async () => {
  // Region "Chablis" resolves Pattes-Loup wines via appellation/cuvee even if region is "Bourgogne"
  const chablisOut = await TOOLS.search_catalog_and_stock.run(buildSeedContext(), {
    region: 'Chablis',
    stockState: 'dispo',
  });
  const chablisItems = chablisOut.items as Array<Record<string, unknown>>;
  assert.ok(chablisItems.length > 0);
  assert.ok(chablisItems.some((i) => String(i.domaine).includes('Pattes-Loup')));

  // Multi-domaine OR
  const multiDomOut = await TOOLS.search_catalog_and_stock.run(buildSeedContext(), {
    domaine: 'Pattes-Loup et Pataille',
    limit: 20,
  });
  const doms = new Set(
    (multiDomOut.items as Array<Record<string, unknown>>).map((i) =>
      String(i.domaine)
    )
  );
  assert.ok(doms.size >= 2);

  // Stock adjustments reduce disponibleVente accurately
  const beforeOut = await TOOLS.search_catalog_and_stock.run(buildSeedContext(), {
    query: 'Vent d Ange 2020',
  });
  const beforeItem = (beforeOut.items as Array<Record<string, unknown>>)[0];
  assert.ok(beforeItem);

  const adjCtx = buildSeedContext({
    adjustments: [
      {
        id: 'adj_1',
        catalogId: String(beforeItem.id),
        date: '2026-10-20',
        reason: 'casse',
        qtyDelta: -2,
        unitCostHT: 15,
        createdByUid: 'u1',
        createdAt: '2026-10-20T10:00:00Z',
      },
    ],
  });
  const afterOut = await TOOLS.search_catalog_and_stock.run(adjCtx, {
    query: 'Vent d Ange 2020',
  });
  const afterItem = (afterOut.items as Array<Record<string, unknown>>)[0];
  assert.equal(
    Number(afterItem.disponibleVente),
    Number(beforeItem.disponibleVente) - 2
  );

  // onlyHiddenPublic catches available wines with dispoPublic === false
  const hiddenCatalog = INITIAL_CATALOG.map((c) =>
    c.id === String(beforeItem.id) ? { ...c, dispoPublic: false } : c
  );
  const hiddenOut = await TOOLS.search_catalog_and_stock.run(
    buildSeedContext({ catalog: hiddenCatalog }),
    { onlyHiddenPublic: true }
  );
  const hiddenIds = (hiddenOut.items as Array<Record<string, unknown>>).map(
    (i) => i.id
  );
  assert.ok(hiddenIds.includes(beforeItem.id));
});

test('accounting_and_vat and profitability_and_pricing align with expenses, invoices and credit notes', async () => {
  const ctx = buildSeedContext({
    expenses: [
      {
        id: 'exp_1',
        date: '2026-10-12',
        category: 'stockage',
        label: 'Entrepôt octobre',
        amountHT: 100,
        tvaRatePct: 20,
        createdByUid: 'u1',
        createdAt: '2026-10-12T10:00:00Z',
        updatedAt: '2026-10-12T10:00:00Z',
      },
    ],
    invoices: [
      {
        id: 'inv_1',
        docType: 'facture',
        invoiceNumber: 'FA-2026-0001',
        refCommande: 'REF-1',
        date: '2026-10-10',
        vente: 'Tissot Octobre 2026',
        customerSnapshot: {
          customerType: 'particulier',
          nom: 'Test',
          prenom: 'Jean',
          email: 'jean@test.fr',
        },
        companySnapshot: { companyName: "Le Bon Grain d'Ivresse" },
        lines: [],
        totalHT: 100,
        totalTVA: 20,
        totalTTC: 120,
        paymentStatus: 'en_attente',
        createdByUid: 'u1',
        createdAt: '2026-10-10T10:00:00Z',
      },
      {
        id: 'av_1',
        docType: 'avoir',
        invoiceNumber: 'AV-2026-0001',
        relatedInvoiceId: 'inv_1',
        refCommande: 'REF-1',
        date: '2026-10-15',
        vente: 'Tissot Octobre 2026',
        customerSnapshot: {
          customerType: 'particulier',
          nom: 'Test',
          prenom: 'Jean',
          email: 'jean@test.fr',
        },
        companySnapshot: { companyName: "Le Bon Grain d'Ivresse" },
        lines: [],
        totalHT: -50,
        totalTVA: -10,
        totalTTC: -60,
        createdByUid: 'u1',
        createdAt: '2026-10-15T10:00:00Z',
      },
    ],
  });

  const vatBase = await TOOLS.accounting_and_vat.run(buildSeedContext(), {
    periodMonth: '2026-10',
  });
  const vatFull = await TOOLS.accounting_and_vat.run(ctx, {
    periodMonth: '2026-10',
  });
  assert.equal(
    Number(((vatFull.vat as any).tvaDeductibleCharges).toFixed(2)),
    20
  );
  assert.equal(
    Number(
      ((vatFull.vat as any).tvaCollectee - (vatBase.vat as any).tvaCollectee).toFixed(2)
    ),
    10
  );
  assert.equal((vatFull.counts as any).creditNotesCount, 1);

  const pnlBase = await TOOLS.profitability_and_pricing.run(buildSeedContext(), {
    periodMonth: '2026-10',
  });
  const pnlFull = await TOOLS.profitability_and_pricing.run(ctx, {
    periodMonth: '2026-10',
    onlySold: true,
  });
  assert.equal((pnlFull.summary as any).totalExpensesHT, 100);
  assert.equal(
    Number(
      (
        (pnlBase.summary as any).resultatNetExploitationHT -
        (pnlFull.summary as any).resultatNetExploitationHT
      ).toFixed(2)
    ),
    100
  );
});

test('domains_and_purchase_orders tracks unpaid lots, franco and open POs', async () => {
  const ctx = buildSeedContext({
    lots: [
      ...INITIAL_LOTS,
      {
        id: 'lot_unpaid_1',
        catalogId: 'cat_tissot_dd',
        dateAchat: '2026-10-15',
        typeAchat: 'allocation',
        qteCommandee: 12,
        qteRecue: 0,
        coutUnitaireHT: 14.6,
        shippingHT: 10,
        statutLot: 'commande_payee',
        referenceFacture: 'FAC-TISSOT-99',
        paymentStatus: 'non_paye',
      },
    ],
    purchaseOrders: [
      {
        id: 'po_1',
        poNumber: 'PO-2026-0001',
        domaineName: 'Domaine Tissot',
        date: '2026-10-18',
        statut: 'envoye',
        lines: [],
        totalBottles: 24,
        totalHT: 420,
        createdByUid: 'u1',
        createdAt: '2026-10-18T10:00:00Z',
        updatedAt: '2026-10-18T10:00:00Z',
      },
    ],
  });

  const out = await TOOLS.domains_and_purchase_orders.run(ctx, {
    domaineQuery: 'Tissot',
    onlyUnpaidLots: true,
  });
  assert.equal((out.totals as any).unpaidLotsCount, 1);
  assert.equal((out.totals as any).openPurchaseOrdersCount, 1);
  assert.ok((out.totals as any).dettesDomainesHT > 180);
  assert.ok(TOOLS.domains_and_purchase_orders.toCards(out, ctx).length >= 2);
});

test('runOfflineAssistantFallback routes queries accurately and enforces privacy', async () => {
  const defRes = await runOfflineAssistantFallback(
    'Quelles cuvées dois-je recommander au domaine ?',
    buildSeedContext()
  );
  assert.deepEqual(defRes.answer.usedTools, ['stock_alerts_and_advances']);
  assert.ok(defRes.cards.length > 0);

  const anonRes = await runOfflineAssistantFallback(
    'Liste nos clients ayant des bouteilles prêtes en cave',
    buildSeedContext({ settings: { ...DEFAULT_SETTINGS, anonymizeClients: true } })
  );
  assert.deepEqual(anonRes.answer.usedTools, ['customer_insights_and_recap']);
  const serialized = JSON.stringify(anonRes);
  assert.equal(serialized.includes('Piereschi'), false);
  assert.equal(serialized.includes('yahoo.fr'), false);
});

test('buildModelConfig sets MINIMAL on flash-lite, metadata declares microphone, and server timeout triggers fallback', async () => {
  const models = assistantModelList();
  assert.deepEqual(models, ['gemini-4-hydrogen', 'gemini-3.1-flash-lite']);

  const metadata = JSON.parse(
    fs.readFileSync(path.resolve(process.cwd(), 'metadata.json'), 'utf8')
  ) as { requestFramePermissions?: string[] };
  assert.ok(metadata.requestFramePermissions?.includes('microphone'));

  const liteCfg = buildModelConfig('gemini-3.1-flash-lite', { temperature: 0.2 });
  assert.equal('temperature' in liteCfg, false);
  assert.equal(liteCfg.thinkingConfig?.thinkingLevel, ThinkingLevel.MINIMAL);

  const hydroCfg = buildModelConfig('gemini-4-hydrogen', { temperature: 0.2 });
  assert.equal('temperature' in hydroCfg, false);
  assert.equal(hydroCfg.thinkingConfig?.thinkingLevel, ThinkingLevel.LOW);

  const parsedFallback = parseFinalAnswerJson(
    'Voici les **3 cuvées** disponibles en cave.',
    ['search_catalog_and_stock']
  );
  assert.ok(parsedFallback.followUps.length >= 2);
  const directOutOfScope = parseFinalAnswerJson('Hors domaine.', []);
  assert.deepEqual(directOutOfScope.followUps, []);

  // Server timeout on round 0 falls back cleanly to secondary model
  const prevTimeout = process.env.GEMINI_ASSISTANT_TIMEOUT_MS;
  process.env.GEMINI_ASSISTANT_TIMEOUT_MS = '500';
  try {
    await withTestServer(async (baseUrl) => {
      const seenModels: string[] = [];
      setAiClientFactory(() => ({
        models: {
          async generateContent(params) {
            seenModels.push(params.model);
            if (seenModels.length === 1) {
              return new Promise(() => {
                // Never resolves -> triggers 500ms timeout
              });
            }
            return {
              text: 'Réponse directe en **Markdown** via repli rapide.',
            } as any;
          },
        },
      }));

      const res = await fetch(`${baseUrl}/api/ai/assistant`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          questionId: 'q-timeout-fallback',
          history: [{ role: 'user', parts: [{ text: 'Bonjour' }] }],
          allowedTools: [],
          scope: { activeTab: 'dashboard', anonymizeClients: false, userLabel: 'Test' },
        }),
      });
      assert.equal(res.status, 200);
      const data = (await res.json()) as any;
      assert.equal(seenModels.length, 2);
      assert.equal(data.model, 'gemini-3.1-flash-lite');
      assert.equal(
        data.answer.text,
        'Réponse directe en **Markdown** via repli rapide.'
      );
    });
  } finally {
    if (prevTimeout === undefined) {
      delete process.env.GEMINI_ASSISTANT_TIMEOUT_MS;
    } else {
      process.env.GEMINI_ASSISTANT_TIMEOUT_MS = prevTimeout;
    }
  }
});

test('buildAssistantSnapshot includes foreign countries, precomputed P&L/TVA/cash and enforces strict privacy', () => {
  assert.equal(inferWineCountry('Italie / Piémont'), 'Italie');
  assert.equal(inferWineCountry('Espagne / Sierra de Gredos'), 'Espagne');
  assert.equal(inferWineCountry('Bourgogne / Chablis'), 'France');

  const fullSnap = buildAssistantSnapshot(buildSeedContext());
  assert.ok(fullSnap.length < 50_000, `Unexpectedly large seed snapshot: ${fullSnap.length}`);
  assert.ok(fullSnap.includes('Italie'));
  assert.ok(fullSnap.includes('Espagne'));
  assert.ok(fullSnap.includes('PNL PAR PAYS / REGION'));
  assert.ok(fullSnap.includes('cash_net_estime='));
  assert.ok(fullSnap.includes('joursInactif'));
  // Raw emails must NEVER appear in snapshot even when anonymizeClients is false
  assert.equal(fullSnap.includes('@yahoo.fr'), false);
  assert.equal(fullSnap.includes('@gmail.com'), false);

  const anonSnap = buildAssistantSnapshot(
    buildSeedContext({
      settings: { ...DEFAULT_SETTINGS, anonymizeClients: true },
      domains: [
        {
          id: 'dom_test',
          nom: 'Domaine Test',
          region: 'Jura',
          iban: 'FR761234567890',
        },
      ],
      customerProfiles: [
        {
          id: 'cust_1',
          customerType: 'pro',
          nom: 'Piereschi',
          prenom: 'Didier',
          companyName: 'Maison Piereschi SARL',
          siret: '12345678900012',
          phone: '0611223344',
          email: 'didierpiereschi@yahoo.fr',
        },
      ],
    })
  );
  assert.equal(anonSnap.includes('Piereschi'), false);
  assert.equal(anonSnap.includes('Pasquet'), false);
  assert.equal(anonSnap.includes('FR761234567890'), false);
  assert.equal(anonSnap.includes('12345678900012'), false);
  assert.equal(anonSnap.includes('0611223344'), false);
  assert.equal(anonSnap.includes('@'), false);
});

test('buildAssistantSnapshot stays under MAX_SNAPSHOT_CHARS even with 2000 synthetic orders', () => {
  const manyOrders = Array.from({ length: 2000 }, (_, i) => ({
    ...INITIAL_ORDERS[0],
    id: `ord_stress_${i}`,
    refCommande: `REF-STRESS-${i}`,
    date: `2026-${String((i % 12) + 1).padStart(2, '0')}-${String((i % 28) + 1).padStart(2, '0')}`,
    nomClient: `Client${i}`,
    prenomClient: 'Test',
    emailClient: `client${i}@example.com`,
  }));

  const snap = buildAssistantSnapshot(buildSeedContext({ orders: manyOrders }));
  assert.ok(snap.length <= MAX_SNAPSHOT_CHARS);
  assert.ok(snap.includes('COMMANDES DETAILLEES'));
  assert.ok(snap.includes('bilans & fiches clients 100% complets'));
});

test('prepare_operation supports whatsapp_recap and price_simulation', async () => {
  const ctx = buildSeedContext();
  const waOut = await TOOLS.prepare_operation.run(ctx, {
    operation: 'whatsapp_recap',
    clientName: 'Didier Piereschi',
  });
  assert.ok((waOut.whatsappDraft as any)?.text.includes('Didier'));
  const waCards = TOOLS.prepare_operation.toCards(waOut, ctx);
  assert.equal(waCards[0]?.action?.type, 'copy_text');

  // Privacy guard blocks nominative WhatsApp draft when anonymized
  const anonWa = await TOOLS.prepare_operation.run(
    buildSeedContext({ settings: { ...DEFAULT_SETTINGS, anonymizeClients: true } }),
    { operation: 'whatsapp_recap', clientName: 'Didier Piereschi' }
  );
  assert.equal(anonWa.whatsappDraft, null);

  const simOut = await TOOLS.prepare_operation.run(ctx, {
    operation: 'price_simulation',
    cuveeQuery: "Terres d'encre",
    unitPriceTTC: 39,
  });
  assert.ok((simOut.simulation as any)?.after.margeEuro > 2.5);
  const simCards = TOOLS.prepare_operation.toCards(simOut, ctx);
  assert.equal(simCards[0]?.id, 'card_price_simulation');
});

test('Express /api/ai/assistant injects contextSnapshot in systemInstruction without polluting contents', async () => {
  await withTestServer(async (baseUrl) => {
    let seenSystemInstruction = '';
    let seenContents: unknown[] = [];

    setAiClientFactory(() => ({
      models: {
        async generateContent(params) {
          seenSystemInstruction = String(
            (params.config as { systemInstruction?: string })?.systemInstruction ?? ''
          );
          seenContents = params.contents as unknown[];
          return {
            text: '| Cuvée | Marge |\n| --- | --- |\n| Barolo 2021 | -1,20 € |',
            usageMetadata: {
              promptTokenCount: 18500,
              cachedContentTokenCount: 12000,
              candidatesTokenCount: 42,
            },
          } as any;
        },
      },
    }));

    const snap = buildAssistantSnapshot(buildSeedContext());
    const res = await fetch(`${baseUrl}/api/ai/assistant`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        questionId: 'q-snapshot-test',
        history: [
          {
            role: 'user',
            parts: [{ text: 'Quels vins hors France rapportent le moins ?' }],
          },
        ],
        allowedTools: ['prepare_operation'],
        contextSnapshot: snap,
        scope: { activeTab: 'catalog', anonymizeClients: false, userLabel: 'Romain' },
      }),
    });

    assert.equal(res.status, 200);
    const data = (await res.json()) as any;
    assert.equal(data.kind, 'answer');
    assert.ok(seenSystemInstruction.includes('BASE MÉTIER TEMPS RÉEL'));
    assert.ok(seenSystemInstruction.includes('Italie'));
    assert.equal(JSON.stringify(seenContents).includes('BASE MÉTIER TEMPS RÉEL'), false);
    assert.ok(Array.isArray(data.answer.followUps) && data.answer.followUps.length >= 2);
  });
});

test('Express /api/ai/assistant returns HTTP 200 error envelope on 503/429 without multi-pass burst and falls back cleanly', async () => {
  const prevTimeout = process.env.GEMINI_ASSISTANT_TIMEOUT_MS;
  process.env.GEMINI_ASSISTANT_TIMEOUT_MS = '1500';
  try {
    // 1. Both models fail with 503 -> HTTP 200 { kind: 'error', status: 503, retryable: true }, strictly 2 attempts max
    await withTestServer(async (baseUrl) => {
      const seenModels: string[] = [];
      setAiClientFactory(() => ({
        models: {
          async generateContent(params) {
            seenModels.push(params.model);
            const err = new Error(
              '{"error":{"code":503,"message":"This model is currently experiencing high demand.","status":"UNAVAILABLE"}}'
            ) as Error & { status?: number };
            err.status = 503;
            throw err;
          },
        },
      }));

      const res = await fetch(`${baseUrl}/api/ai/assistant`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          questionId: 'q-503-envelope',
          history: [{ role: 'user', parts: [{ text: 'Tu sais qui je suis ?' }] }],
          allowedTools: ['prepare_operation'],
          scope: { activeTab: 'dashboard', anonymizeClients: false, userLabel: 'Romain' },
        }),
      });

      assert.equal(res.status, 200);
      const data = (await res.json()) as any;
      assert.equal(data.kind, 'error');
      assert.equal(data.status, 503);
      assert.equal(data.retryable, true);
      assert.ok(data.error.includes('temporairement très sollicité'));
      assert.deepEqual(seenModels, ['gemini-4-hydrogen', 'gemini-3.1-flash-lite']);
    });

    // 2. Primary model hits 429/503 -> immediate single fallback to gemini-3.1-flash-lite succeeds
    await withTestServer(async (baseUrl) => {
      const seenModels: string[] = [];
      setAiClientFactory(() => ({
        models: {
          async generateContent(params) {
            seenModels.push(params.model);
            if (seenModels.length === 1) {
              const err = new Error(
                '{"error":{"code":429,"message":"Quota exceeded for input_token_count per minute.","status":"RESOURCE_EXHAUSTED"}}'
              ) as Error & { status?: number };
              err.status = 429;
              throw err;
            }
            return {
              text: 'Oui, vous êtes **Romain Becker** de *Le Bon Grain d’Ivresse*.',
            } as any;
          },
        },
      }));

      const res = await fetch(`${baseUrl}/api/ai/assistant`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          questionId: 'q-429-fallback',
          history: [{ role: 'user', parts: [{ text: 'Tu sais qui je suis ?' }] }],
          allowedTools: ['prepare_operation'],
          scope: { activeTab: 'dashboard', anonymizeClients: false, userLabel: 'Romain' },
        }),
      });

      assert.equal(res.status, 200);
      const data = (await res.json()) as any;
      assert.equal(data.kind, 'answer');
      assert.equal(data.model, 'gemini-3.1-flash-lite');
      assert.ok(data.answer.text.includes('Romain Becker'));
      assert.deepEqual(seenModels, ['gemini-4-hydrogen', 'gemini-3.1-flash-lite']);
    });

    // 3. Both models return 429 RESOURCE_EXHAUSTED with retry delay -> HTTP 200 error envelope surfaces exact delay & quota type
    await withTestServer(async (baseUrl) => {
      const seenModels: string[] = [];
      setAiClientFactory(() => ({
        models: {
          async generateContent(params) {
            seenModels.push(params.model);
            const err = new Error(
              '{"error":{"code":429,"message":"Quota exceeded for quota metric input_token_count (TPM). Please retry in 35s.","status":"RESOURCE_EXHAUSTED"}}'
            ) as Error & { status?: number };
            err.status = 429;
            throw err;
          },
        },
      }));

      const res = await fetch(`${baseUrl}/api/ai/assistant`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          questionId: 'q-429-delay',
          history: [{ role: 'user', parts: [{ text: 'Tu sais qui je suis ?' }] }],
          allowedTools: ['prepare_operation'],
          scope: { activeTab: 'dashboard', anonymizeClients: false, userLabel: 'Romain' },
        }),
      });

      assert.equal(res.status, 200);
      const data = (await res.json()) as any;
      assert.equal(data.kind, 'error');
      assert.equal(data.status, 429);
      assert.equal(data.retryable, true);
      assert.ok(data.error.includes('tokens/minute'));
      assert.ok(data.error.includes('35 s'));
      assert.deepEqual(seenModels, ['gemini-4-hydrogen', 'gemini-3.1-flash-lite']);
    });
  } finally {
    if (prevTimeout === undefined) {
      delete process.env.GEMINI_ASSISTANT_TIMEOUT_MS;
    } else {
      process.env.GEMINI_ASSISTANT_TIMEOUT_MS = prevTimeout;
    }
  }
});

test('Multi-site stock computation, inter-site transfers and storage cost estimation', () => {
  const tissot = INITIAL_CATALOG.find((c) => c.id === 'cat_tissot_dd')!;
  assert.ok(tissot);

  const sites = DEFAULT_STORAGE_SITES.map((s) =>
    s.id === 'site_prestataire'
      ? {
          ...s,
          billingModel: 'par_bouteille_mois' as const,
          monthlyFeeHT: 35,
          unitMonthlyRateHT: 0.45,
        }
      : s
  );

  const lots = [
    {
      id: 'lot_site_1',
      catalogId: tissot.id,
      storageSiteId: 'site_cave_pretee',
      dateAchat: '2026-10-01',
      typeAchat: 'avance' as const,
      qteCommandee: 24,
      qteRecue: 24,
      coutUnitaireHT: 14.6,
      statutLot: 'recu_cave' as const,
      referenceFacture: 'FA-TEST-1',
    },
  ];
  const transfers = [
    {
      id: 'tr_1',
      date: '2026-10-05',
      fromSiteId: 'site_cave_pretee',
      toSiteId: 'site_prestataire',
      referenceDoc: 'BL-TR-1',
      lines: [
        {
          catalogId: tissot.id,
          domaine: tissot.domaine,
          cuvee: tissot.cuvee,
          qty: 10,
        },
      ],
      totalBottles: 10,
      source: 'pdf_ia' as const,
      createdByUid: 'u1',
      createdAt: '2026-10-05T10:00:00Z',
    },
  ];
  const adjustments = [
    {
      id: 'adj_site_1',
      catalogId: tissot.id,
      storageSiteId: 'site_cave_pretee',
      date: '2026-10-06',
      reason: 'degustation' as const,
      qtyDelta: -2,
      unitCostHT: 14.6,
      createdByUid: 'u1',
      createdAt: '2026-10-06T10:00:00Z',
    },
  ];
  const orders = [
    {
      id: 'ord_site_1',
      date: '2026-10-07',
      refCommande: 'CMD-SITE-1',
      vente: 'Vente Directe',
      nomClient: 'Dupont',
      prenomClient: 'Jean',
      emailClient: 'jean@example.com',
      catalogId: tissot.id,
      produitLabel: tissot.cuvee,
      prixUnitaireTTC: 24,
      qte: 4,
      qteRemise: 4,
      statut: 'remis_client' as const,
      source: 'direct' as const,
      storageSiteId: 'site_prestataire',
    },
  ];

  const rows = computeStockSummaries(
    [tissot],
    lots,
    orders,
    adjustments,
    transfers,
    sites
  );
  assert.equal(rows.length, 1);
  // 24 received - 2 deg = 22 total - 4 delivered = 18 physical
  assert.equal(rows[0].physiqueCave, 18);
  // Cave pretee: 24 - 10 transfer - 2 adj = 12
  assert.equal(rows[0].physiqueBySite['site_cave_pretee'], 12);
  // Prestataire: +10 transfer - 4 delivered = 6
  assert.equal(rows[0].physiqueBySite['site_prestataire'], 6);

  assert.equal(estimateSiteMonthlyStorageCostHT(sites[0], 12), 0);
  // 35 fixed + 6 * 0.45 = 37.70 HT
  assert.ok(Math.abs(estimateSiteMonthlyStorageCostHT(sites[1], 6) - 37.7) < 1e-6);
});

test('HelloAsso parser extracts optional deliveryAddress when header column is present', () => {
  const tsv = [
    'Référence commande\tDate de la commande\tStatut de la commande\tNom payeur\tPrénom payeur\tEmail payeur\tTarif\tMontant tarif\tAdresse de livraison\tCode postal\tVille',
    'HA-ADDR-1\t15/11/2026\tValidé\tMartin\tClaire\tclaire@example.com\tCarte Sursis 2022\t41,00 €\t12 rue du Vin\t21200\tBeaune',
  ].join('\n');

  const rows = parseHelloAssoText(tsv, INITIAL_CATALOG);
  assert.equal(rows.length, 1);
  assert.equal(rows[0].deliveryAddress, '12 rue du Vin 21200 Beaune');

  const orders = groupParsedRowsToOrderLines(rows, 'Tissot Nov');
  assert.equal(orders.length, 1);
  assert.equal(orders[0].deliveryAddress, '12 rue du Vin 21200 Beaune');
  assert.equal(orders[0].deliveryMode, 'expedition');
});

test('Express /api/parse-transfer and /api/parse-invoice support transfer PDF, charge and payment proof', async () => {
  await withTestServer(async (baseUrl) => {
    let callCount = 0;
    setAiClientFactory(() => ({
      models: {
        async generateContent() {
          callCount += 1;
          if (callCount === 1) {
            return {
              text: JSON.stringify({
                fromSiteId: 'site_cave_pretee',
                toSiteId: 'site_prestataire',
                directionReason: 'Transfert vers entrepôt prestataire',
                transferDate: '2026-11-18',
                referenceDoc: 'BL-PREST-09',
                transportCostHT: 45,
                notes: 'Navette palette',
                lines: [
                  {
                    matchedCatalogId: 'cat_tissot_dd',
                    domaine: 'Domaine Tissot',
                    cuvee: 'DD 2024',
                    quantity: 12,
                  },
                ],
              }),
            } as any;
          }
          return {
            text: JSON.stringify({
              documentKind: 'paiement',
              direction: 'achat',
              directionReason: 'Avis de virement bancaire',
              counterpartyName: 'Domaine Pataille',
              invoiceNumber: 'VIR-991',
              referencedDocumentNumber: 'FA-2026-0842',
              invoiceDate: '2026-11-20',
              paymentStatusDetected: 'paye',
              paymentReason: 'Virement exécuté',
              paymentMethod: 'virement',
              paidAt: '2026-11-20',
              matchedUnpaidIds: ['lot:lot_1'],
              tvaRatePct: 20,
              totalHT: 399.2,
              totalTTC: 479.04,
              lines: [],
            }),
          } as any;
        },
      },
    }));

    const trRes = await fetch(`${baseUrl}/api/parse-transfer`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        textContent: 'Bon de sortie BL-PREST-09 : 2 cartons de 6 Tissot DD 2024',
      }),
    });
    assert.equal(trRes.status, 200);
    const trData = (await trRes.json()) as any;
    assert.equal(trData.fromSiteId, 'site_cave_pretee');
    assert.equal(trData.toSiteId, 'site_prestataire');
    assert.equal(trData.lines[0].quantity, 12);

    const invRes = await fetch(`${baseUrl}/api/parse-invoice`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        textContent: 'Avis de virement exécuté 479,04 EUR pour FA-2026-0842',
      }),
    });
    assert.equal(invRes.status, 200);
    const invData = (await invRes.json()) as any;
    assert.equal(invData.documentKind, 'paiement');
    assert.equal(invData.paymentStatusDetected, 'paye');
    assert.deepEqual(invData.matchedUnpaidIds, ['lot:lot_1']);
  });
});
