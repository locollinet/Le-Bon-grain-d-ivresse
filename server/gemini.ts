import {
  GoogleGenAI,
  ThinkingLevel,
  Type,
  type GenerateContentParameters,
  type GenerateContentResponse,
} from '@google/genai';

export interface AiClientLike {
  models: {
    generateContent: (
      params: GenerateContentParameters
    ) => Promise<GenerateContentResponse>;
  };
}

let customFactory: (() => AiClientLike) | null = null;

export function setAiClientFactory(factory: (() => AiClientLike) | null): void {
  customFactory = factory;
}

export function isAiConfigured(): boolean {
  if (customFactory) return true;
  if ((process.env.AI_BACKEND ?? 'gemini').toLowerCase() === 'vertex') {
    return Boolean(process.env.GOOGLE_CLOUD_PROJECT);
  }
  return Boolean(process.env.GEMINI_API_KEY);
}

export function getAiClient(): AiClientLike {
  if (customFactory) {
    return customFactory();
  }

  const backend = (process.env.AI_BACKEND ?? 'gemini').toLowerCase();
  if (backend === 'vertex') {
    const project = process.env.GOOGLE_CLOUD_PROJECT;
    const location = process.env.GOOGLE_CLOUD_LOCATION || 'europe-west1';
    if (!project) {
      throw new Error(
        'Configuration Vertex AI incomplète : GOOGLE_CLOUD_PROJECT manquant.'
      );
    }
    return new GoogleGenAI({
      vertexai: true,
      project,
      location,
    });
  }

  const apiKey = process.env.GEMINI_API_KEY;
  if (!apiKey) {
    throw new Error(
      "Clé API Gemini absente côté serveur. Veuillez configurer GEMINI_API_KEY dans les secrets de l'application."
    );
  }

  return new GoogleGenAI({
    apiKey,
    httpOptions: {
      headers: {
        'User-Agent': 'aistudio-build',
      },
    },
  });
}

export function isGemini3Or4Model(model: string): boolean {
  const lower = model.toLowerCase();
  return (
    lower.startsWith('gemini-3') ||
    lower.startsWith('gemini-4') ||
    lower === 'gemini-flash-latest'
  );
}

export function assistantModelList(): string[] {
  const raw = [
    process.env.GEMINI_ASSISTANT_MODEL,
    'gemini-4-hydrogen',
    'gemini-3.1-flash-lite',
  ].filter((m): m is string => Boolean(m && m.trim()));

  const deduped = Array.from(new Set(raw.map((m) => m.trim())));
  return deduped.slice(0, 2);
}

export function buildModelConfig(
  model: string,
  base: NonNullable<GenerateContentParameters['config']>
): NonNullable<GenerateContentParameters['config']> {
  const config: NonNullable<GenerateContentParameters['config']> = { ...base };
  if (isGemini3Or4Model(model)) {
    delete config.temperature;
    const lower = model.toLowerCase();
    config.thinkingConfig = {
      thinkingLevel: lower.includes('flash-lite')
        ? ThinkingLevel.MINIMAL
        : ThinkingLevel.LOW,
    };
  }
  return config;
}

export interface InvoiceCatalogHint {
  id: string;
  domaine: string;
  cuvee: string;
  tarifAchatHT: number;
  prixLbgTTC: number;
}

export interface StorageSiteHint {
  id: string;
  name: string;
  providerName?: string;
  deliveryAddress?: string;
}

export interface UnpaidDocumentHint {
  id: string;
  kind: 'lot' | 'invoice' | 'order' | 'expense';
  ref: string;
  counterparty: string;
  amountTTC: number;
  date: string;
}

export interface ParseInvoiceRequest {
  fileBase64?: string;
  mimeType?: string;
  textContent?: string;
  directionHint?: 'auto' | 'achat' | 'vente' | 'charge' | 'paiement';
  catalogHints?: InvoiceCatalogHint[];
  storageSiteHints?: StorageSiteHint[];
  unpaidHints?: UnpaidDocumentHint[];
}

export interface ParseTransferRequest {
  fileBase64?: string;
  mimeType?: string;
  textContent?: string;
  catalogHints?: InvoiceCatalogHint[];
  storageSiteHints?: StorageSiteHint[];
}

export async function parseInvoiceWithGemini(body: ParseInvoiceRequest): Promise<unknown> {
  const ai = getAiClient();
  const model = process.env.GEMINI_INVOICE_MODEL?.trim() || 'gemini-4-hydrogen';

  const catalogListText = (body.catalogHints ?? [])
    .slice(0, 500)
    .map(
      (c) =>
        `- ID="${c.id}" | Domaine="${c.domaine}" | Cuvée="${c.cuvee}" | EXW=${c.tarifAchatHT} | VenteTTC=${c.prixLbgTTC}`
    )
    .join('\n');

  const sitesText = (body.storageSiteHints ?? [])
    .map(
      (s) =>
        `- SiteID="${s.id}" | Nom="${s.name}"${s.providerName ? ` | Prestataire="${s.providerName}"` : ''}${s.deliveryAddress ? ` | Adresse="${s.deliveryAddress}"` : ''}`
    )
    .join('\n');

  const unpaidText = (body.unpaidHints ?? [])
    .slice(0, 80)
    .map(
      (u) =>
        `- ID="${u.id}" | Type=${u.kind} | Réf="${u.ref}" | Tiers="${u.counterparty}" | MontantTTC=${u.amountTTC.toFixed(2)} | Date=${u.date}`
    )
    .join('\n');

  const directionInstruction =
    body.directionHint === 'achat'
      ? "L'utilisateur indique qu'il s'agit d'un ACHAT fournisseur de vin (entrée de stock -> documentKind='achat', direction='achat')."
      : body.directionHint === 'vente'
        ? "L'utilisateur indique qu'il s'agit d'une VENTE client (sortie de stock -> documentKind='vente', direction='vente')."
        : body.directionHint === 'charge'
          ? "L'utilisateur indique qu'il s'agit d'une FACTURE DE CHARGE / PRESTATAIRE (stockage, transport, logistique, emballage -> documentKind='charge', direction='achat')."
          : body.directionHint === 'paiement'
            ? "L'utilisateur indique qu'il s'agit d'une PREUVE DE PAIEMENT / AVIS DE VIREMENT / FACTURE ACQUITTÉE pour solder une pièce existante (-> documentKind='paiement')."
            : "Détermine automatiquement le type exact (documentKind) : 'achat' (facture d'un domaine/vigneron adressée à Le Bon Grain de l'Ivresse / Romain Becker), 'vente' (facture/commande émise par Le Bon Grain de l'Ivresse pour un client), 'charge' (facture de prestataire logistique, stockage, transporteur, cartons ou frais généraux sans achat de bouteilles), ou 'paiement' (avis de virement, justificatif bancaire ou reçu de règlement sans nouvelles lignes de bouteilles à créer).";

  const systemInstruction = `Tu es un assistant comptable et expert en négoce de vin pour "Le Bon Grain de l'Ivresse" (Romain Becker).
Analyse le document fourni (facture, avis de virement, preuve de paiement, facture de stockage/logistique ou bon de commande) et extrais les données structurées en JSON strict.
Règles métier critiques :
1. ${directionInstruction}
2. Explique clairement en français dans "directionReason" la nature du document.
3. Détection de paiement ("paymentStatusDetected") :
   - Mets 'paye' si le document porte une mention explicite de règlement effectué ("Payé", "Acquitté", "Réglé", "Payé par virement/CB/HelloAsso", avis de virement exécuté, reçu de paiement).
   - Mets 'partiel' si un acompte partiel est mentionné (remplis "amountPaidTTC").
   - Mets 'non_paye' si la facture indique un solde à payer / échéance future / RIB de règlement sans mention d'acquittement.
   - Mets 'inconnu' sinon.
   Explique pourquoi dans "paymentReason" et extrais si présents : "paymentMethod" ('virement'|'cb'|'helloasso'|'especes'|'cheque'|'autre'|''), "paidAt" (YYYY-MM-DD), "paymentDueDate" (YYYY-MM-DD), "amountPaidTTC", "referencedDocumentNumber" (n° de facture/commande réglée si différent).
4. Rapprochement ("matchedUnpaidIds") : compare le document avec la liste des pièces impayées ci-dessous (n° facture/réf, tiers, montant TTC). Retourne les IDs correspondants si le document solde ou correspond à une pièce existante, sinon [].
5. Livraison & Site de stockage : extrais "deliveryAddress" si une adresse de livraison figure sur le document. Si l'adresse ou le prestataire correspond à un des sites de stockage ci-dessous, renseigne "matchedStorageSiteId", sinon "".
6. Si c'est une facture de charge ('charge'), remplis "expenseCategory" ('stockage'|'transport'|'emballage'|'commissions'|'degustation'|'autre') et "expenseLabel" (libellé court clair), et laisse "lines" vide [].
7. Pour chaque ligne de vin ('achat' ou 'vente'), fais correspondre "matchedCatalogId" avec l'ID exact du catalogue ci-dessous si la cuvée correspond. Sinon "".
8. Si prix unitaires uniquement HT, calcule unitPriceTTC avec la TVA détectée (souvent 20%). Si uniquement TTC, calcule unitPriceHT = unitPriceTTC / (1 + tvaRatePct/100).
9. Extrais les frais de port séparément dans "shippingTotalHT". Format de date strict YYYY-MM-DD.

Sites de stockage de Le Bon Grain de l'Ivresse :
${sitesText || '(Non renseignés)'}

Pièces actuellement impayées (pour rapprochement automatique) :
${unpaidText || '(Aucune)'}

Catalogue existant de Le Bon Grain de l'Ivresse :
${catalogListText || '(Catalogue vide)'}`;

  const parts: Array<
    { text: string } | { inlineData: { mimeType: string; data: string } }
  > = [];

  if (body.fileBase64 && body.mimeType) {
    parts.push({
      inlineData: {
        mimeType: body.mimeType,
        data: body.fileBase64,
      },
    });
  }

  if (body.textContent?.trim()) {
    parts.push({
      text: `Contenu texte du document à analyser :\n\n${body.textContent.trim()}`,
    });
  } else {
    parts.push({
      text: 'Analyse ce document (facture, justificatif de paiement ou relevé prestataire) et extrais toutes les informations structurées.',
    });
  }

  const response = await ai.models.generateContent({
    model,
    contents: { parts },
    config: buildModelConfig(model, {
      systemInstruction,
      responseMimeType: 'application/json',
      responseSchema: {
        type: Type.OBJECT,
        properties: {
          documentKind: {
            type: Type.STRING,
            description: "'achat', 'vente', 'charge', ou 'paiement'",
          },
          direction: {
            type: Type.STRING,
            description:
              "'achat' pour achat fournisseur / charge, 'vente' pour vente client",
          },
          directionReason: {
            type: Type.STRING,
            description:
              'Explication courte en français de la nature du document.',
          },
          counterpartyName: {
            type: Type.STRING,
            description:
              'Nom du domaine/fournisseur/prestataire ou du client.',
          },
          counterpartyEmail: {
            type: Type.STRING,
            description: 'Email si présent, sinon chaîne vide.',
          },
          invoiceNumber: {
            type: Type.STRING,
            description: 'Numéro de facture, avis de virement ou référence.',
          },
          referencedDocumentNumber: {
            type: Type.STRING,
            description: 'N° de facture ou commande soldée si preuve de paiement, sinon chaîne vide.',
          },
          invoiceDate: {
            type: Type.STRING,
            description: 'Date au format YYYY-MM-DD.',
          },
          paymentStatusDetected: {
            type: Type.STRING,
            description: "'paye', 'partiel', 'non_paye', ou 'inconnu'",
          },
          paymentReason: {
            type: Type.STRING,
            description: 'Indice textuel détecté sur le paiement (ex: Payé par virement).',
          },
          paymentMethod: {
            type: Type.STRING,
            description: "'virement', 'cb', 'helloasso', 'especes', 'cheque', 'autre', ou ''",
          },
          paidAt: {
            type: Type.STRING,
            description: 'Date de règlement YYYY-MM-DD si détectée, sinon chaîne vide.',
          },
          paymentDueDate: {
            type: Type.STRING,
            description: "Date d'échéance YYYY-MM-DD si détectée, sinon chaîne vide.",
          },
          amountPaidTTC: {
            type: Type.NUMBER,
            description: 'Montant TTC déjà réglé si détecté.',
          },
          matchedUnpaidIds: {
            type: Type.ARRAY,
            items: { type: Type.STRING },
            description: 'IDs des pièces impayées existantes qui correspondent à ce document.',
          },
          deliveryAddress: {
            type: Type.STRING,
            description: 'Adresse de livraison détectée sur le document, sinon chaîne vide.',
          },
          matchedStorageSiteId: {
            type: Type.STRING,
            description: 'ID du site de stockage correspondant si détecté, sinon chaîne vide.',
          },
          expenseCategory: {
            type: Type.STRING,
            description: "'stockage', 'transport', 'emballage', 'commissions', 'degustation', 'autre', ou ''",
          },
          expenseLabel: {
            type: Type.STRING,
            description: 'Libellé court de charge si documentKind=charge.',
          },
          tvaRatePct: {
            type: Type.NUMBER,
            description: 'Taux de TVA principal en pourcentage (ex: 20 ou 0).',
          },
          shippingTotalHT: {
            type: Type.NUMBER,
            description: 'Frais de transport / port HT totaux si facturés.',
          },
          totalHT: {
            type: Type.NUMBER,
            description: 'Total HT du document.',
          },
          totalTVA: {
            type: Type.NUMBER,
            description: 'Montant total de TVA.',
          },
          totalTTC: {
            type: Type.NUMBER,
            description: 'Total TTC du document.',
          },
          lines: {
            type: Type.ARRAY,
            items: {
              type: Type.OBJECT,
              properties: {
                matchedCatalogId: {
                  type: Type.STRING,
                  description:
                    'ID exact du catalogue correspondant si trouvé, sinon chaîne vide.',
                },
                domaine: {
                  type: Type.STRING,
                  description: 'Nom du domaine viticole.',
                },
                cuvee: {
                  type: Type.STRING,
                  description: 'Nom de la cuvée et millésime.',
                },
                quantity: {
                  type: Type.INTEGER,
                  description: 'Nombre de bouteilles.',
                },
                unitPriceHT: {
                  type: Type.NUMBER,
                  description: 'Prix unitaire HT en euros.',
                },
                unitPriceTTC: {
                  type: Type.NUMBER,
                  description: 'Prix unitaire TTC en euros.',
                },
              },
              required: [
                'domaine',
                'cuvee',
                'quantity',
                'unitPriceHT',
                'unitPriceTTC',
              ],
            },
          },
        },
        required: [
          'documentKind',
          'direction',
          'directionReason',
          'counterpartyName',
          'invoiceNumber',
          'invoiceDate',
          'paymentStatusDetected',
          'tvaRatePct',
          'totalHT',
          'totalTTC',
          'lines',
        ],
      },
    }),
  });

  const rawJson = (response.text ?? '{}')
    .trim()
    .replace(/^```(?:json)?\s*/i, '')
    .replace(/\s*```$/i, '');
  return JSON.parse(rawJson);
}

export async function parseStockTransferWithGemini(
  body: ParseTransferRequest
): Promise<unknown> {
  const ai = getAiClient();
  const model = process.env.GEMINI_INVOICE_MODEL?.trim() || 'gemini-4-hydrogen';

  const catalogListText = (body.catalogHints ?? [])
    .slice(0, 500)
    .map(
      (c) =>
        `- ID="${c.id}" | Domaine="${c.domaine}" | Cuvée="${c.cuvee}"`
    )
    .join('\n');

  const sitesText = (body.storageSiteHints ?? [])
    .map(
      (s) =>
        `- SiteID="${s.id}" | Nom="${s.name}"${s.providerName ? ` | Prestataire="${s.providerName}"` : ''}${s.deliveryAddress ? ` | Adresse="${s.deliveryAddress}"` : ''}`
    )
    .join('\n');

  const systemInstruction = `Tu es l'assistant logistique de "Le Bon Grain de l'Ivresse" (Romain Becker).
Analyse le bon de transfert, bon de sortie prestataire, bon de livraison interne ou bordereau fourni pour enregistrer un mouvement de stock entre 2 sites de stockage.
Règles métier critiques :
1. Identifie le site de départ ("fromSiteId") et le site d'arrivée ("toSiteId") parmi la liste des sites ci-dessous. Explique ton choix dans "directionReason". Si un seul des deux sites est identifiable, choisis l'autre site disponible comme complémentaire.
2. Date du transfert au format strict YYYY-MM-DD ("transferDate").
3. Extrais le numéro de bon/BL dans "referenceDoc", et d'éventuels frais de manutention/transport HT dans "transportCostHT" (0 si absent).
4. Pour chaque ligne de vin :
   - Fais correspondre "matchedCatalogId" avec l'ID exact du catalogue ci-dessous si la cuvée correspond (sinon "").
   - IMPORTANT : convertis toujours les quantités en NOMBRE TOTAL DE BOUTEILLES ("quantity"). Exemple : "2 cartons de 6" ou "2 ct × 6" = 12 bouteilles ; "1 caisse 12" = 12 bouteilles.

Sites de stockage disponibles :
${sitesText || '(Cave prêtée / Prestataire logistique)'}

Catalogue existant de Le Bon Grain de l'Ivresse :
${catalogListText || '(Catalogue vide)'}`;

  const parts: Array<
    { text: string } | { inlineData: { mimeType: string; data: string } }
  > = [];

  if (body.fileBase64 && body.mimeType) {
    parts.push({
      inlineData: {
        mimeType: body.mimeType,
        data: body.fileBase64,
      },
    });
  }

  if (body.textContent?.trim()) {
    parts.push({
      text: `Contenu texte du bon de transfert :\n\n${body.textContent.trim()}`,
    });
  } else {
    parts.push({
      text: 'Analyse ce document de mouvement/transfert de stock entre sites et extrais les cuvées et quantités en bouteilles.',
    });
  }

  const response = await ai.models.generateContent({
    model,
    contents: { parts },
    config: buildModelConfig(model, {
      systemInstruction,
      responseMimeType: 'application/json',
      responseSchema: {
        type: Type.OBJECT,
        properties: {
          fromSiteId: {
            type: Type.STRING,
            description: 'ID du site de départ parmi les sites fournis.',
          },
          toSiteId: {
            type: Type.STRING,
            description: "ID du site d'arrivée parmi les sites fournis.",
          },
          directionReason: {
            type: Type.STRING,
            description: 'Explication courte en français du sens du transfert détecté.',
          },
          transferDate: {
            type: Type.STRING,
            description: 'Date au format YYYY-MM-DD.',
          },
          referenceDoc: {
            type: Type.STRING,
            description: 'Référence du bon de transfert / sortie / BL.',
          },
          transportCostHT: {
            type: Type.NUMBER,
            description: 'Frais de manutention / transport HT si facturés sur ce bon (0 sinon).',
          },
          notes: {
            type: Type.STRING,
            description: 'Transporteur ou remarques utiles.',
          },
          lines: {
            type: Type.ARRAY,
            items: {
              type: Type.OBJECT,
              properties: {
                matchedCatalogId: {
                  type: Type.STRING,
                  description: 'ID exact du catalogue correspondant si trouvé, sinon "".',
                },
                domaine: {
                  type: Type.STRING,
                  description: 'Nom du domaine viticole.',
                },
                cuvee: {
                  type: Type.STRING,
                  description: 'Nom de la cuvée et millésime.',
                },
                quantity: {
                  type: Type.INTEGER,
                  description: 'Nombre total de bouteilles transférées.',
                },
              },
              required: ['domaine', 'cuvee', 'quantity'],
            },
          },
        },
        required: [
          'fromSiteId',
          'toSiteId',
          'directionReason',
          'transferDate',
          'referenceDoc',
          'lines',
        ],
      },
    }),
  });

  const rawJson = (response.text ?? '{}')
    .trim()
    .replace(/^```(?:json)?\s*/i, '')
    .replace(/\s*```$/i, '');
  return JSON.parse(rawJson);
}
