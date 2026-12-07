# Audit & Feuille de Route — Assistant IA de *Le Bon Grain d'Ivresse*

> Document de synthèse objectif destiné à recueillir un **avis technique neutre dans Google AI Studio** avant déploiement et généralisation éventuelle vers d'autres applications.

---

## 1. Contexte technique & contraintes d'hébergement AI Studio / Cloud Run

- **Application** : *Le Bon Grain d'Ivresse* (gestion de négoce en vin : catalogue, lots fournisseurs, achats en avance, commandes HelloAsso/directes, stock, facturation/TVA, bilans financiers, clients CRM et carte des vins).
- **Stack réelle** :
  - **Frontend** : React 19 + Vite 8 + Tailwind CSS v4 (`vite build` vers `dist/`).
  - **Backend** : Express (`server.ts`, démarré en prod via `"start": "node server.ts"` dans `package.json`, donc Node.js natif exigeant des imports `.ts` explicites et `import type`).
  - **SDK IA** : `@google/genai` (`^2.4.0`), clé `GEMINI_API_KEY` côté serveur (`metadata.json` déclare `"majorCapabilities": ["MAJOR_CAPABILITY_SERVER_SIDE_GEMINI_API"]`).
  - **Base de données & Auth** : Firebase Auth + Cloud Firestore côté client (`src/services/workspaceStore.ts`).
- **Contraintes d'environnement à respecter impérativement (Pull GitHub ➔ Preview AI Studio ➔ Publish Cloud Run)** :
  1. **Règles Firestore verrouillées (`firestore.rules`)** : modèle *default-deny* avec validation stricte `hasOnly(...)` par collection. Toute nouvelle collection (ou nouveau champ top-level) échoue en `PERMISSION_DENIED` si `firestore.rules` n'est pas redéployé. *(En revanche, `assistantThreads` sérialise les messages dans `messagesJson`, ce qui permet d'enrichir `ChatMessage` sans casser les règles.)*
  2. **Disque éphémère & limite HTTP sur Cloud Run** : aucun stockage durable sur le système de fichiers serveur (pas de SQLite ni de dossier `uploads/` persistant) ; les pièces multimodales doivent passer en mémoire (JSON base64 < 15–20 Mo ou `multer.memoryStorage()`), dans la limite HTTP de 32 Mo.
  3. **Preview AI Studio en iframe & reverse-proxy** :
     - Le microphone dans l'iframe de preview requiert `"requestFramePermissions": ["microphone"]` dans `metadata.json`.
     - Le streaming SSE (`text/event-stream`) peut être bufferisé ou coupé par le proxy de preview/Cloud Run selon les en-têtes ; les requêtes `POST` JSON classiques restent les plus fiables.
  4. **Autonomie par dépôt** : chaque application possède son propre repo GitHub tiré dans AI Studio ; aucun code partagé ne peut vivre hors du repo (pas de dépendance locale parente ni de module natif lourd type `better-sqlite3`).

---

## 2. Diagnostic comparatif initial (LBG vs *Tata-expertise* vs *Cabinet avocat Boyer*)

Comparaison basée sur le code audité des trois applications :

| Axe | *Le Bon Grain d'Ivresse* (état initial) | *Tata-expertise* (« Rocco ») | *Cabinet avocat Boyer* (« DBM Copilot ») |
| :--- | :--- | :--- | :--- |
| **Architecture IA** | Multi-tours client/serveur (`server/aiAssistant.ts`) avec function calling typé (`TOOL_DECLARATIONS`) + `thoughtSignature` préservée. | 2 routes (`/assistant/chat` contexte SQL injecté dans le prompt + `/assistant/ingest` multimodal/audio). | Multi-tours serveur (`/api/copilot`) avec 7 outils déterministes (`executeDeterministicTool`) + moteur local offline (`runOfflineCopilot`). |
| **Modèles & Thinking** | `gemini-4-hydrogen` → `gemini-3.1-flash-lite`, `ThinkingLevel.LOW` sur tous les modèles, **aucun timeout serveur**. | `gemini-4-hydrogen` → `gemini-3.1-flash-lite`, timeout `15 s` (chat) / `25–45 s` (ingest), `MINIMAL` sur Flash-Lite. | `gemini-3.5-flash-lite` (`ThinkingLevel.MINIMAL`) → `gemini-3.8-flash` (`ThinkingLevel.LOW`). |
| **Précision métier** | Formules `wineMath.ts` + garde `sanitizeForPrivacy`, mais **6 collections absentes de `ctx`** (`stockAdjustments`, `expenses`, `invoices`, `domains`, `purchaseOrders`, `customerProfiles`). | Très précis sur les pointages/totaux SQL + date du jour (`todayIso`), mais sans function calling structuré en chat. | Couvre tout le `CabinetState` (délais CPC, conflits RIN, CARPA, WIP). |
| **Actionnabilité** | `prepare_operation` calculait des `prefill` que `App.tsx` **n'injectait pas** dans les modales (et `AssistantPanel` à `z-50` restait au-dessus). | Cartes d'action éditables en lot + validation 1 clic, dictée vocale native (`MediaRecorder`) + dépôt photo/PDF. | Cartes de pointage éditables multi-dossiers + génération `.docx` + dictée vocale (`SpeechRecognition`). |
| **UX & Résilience** | Historique cloud Firestore (`assistantThreads`), votes 👍/👎, cartes visuelles, mais texte brut (sans Markdown), pas de micro, bloqué si hors-ligne. | Markdown structuré, audio natif, compression image client, sync Cloud. | Markdown structuré, dictée vocale, fallback déterministe immédiat si hors-ligne/sans clé API. |

### Principales faiblesses identifiées sur *Le Bon Grain d'Ivresse* avant correction
1. **Écarts de chiffres entre l'assistant et les vues** : l'assistant ignorait les ajustements de stock (`stockAdjustments`), les charges d'exploitation (`expenses`), les factures/avoirs émis (`invoices`), les profils CRM (`customerProfiles`), les domaines (`domains`) et les bons de commande (`purchaseOrders`).
2. **Rupture entre outil `prepare_operation` et UI** : `App.tsx` ouvrait les modales sans transmettre les `prefill` ni fermer `AssistantPanel` (`z-50`).
3. **Robustesse & latence** : aucun timeout serveur sur `generateContent`, fallback sur `gemini-3.1-flash-lite` en `LOW` au lieu de `gemini-3.5-flash-lite` en `MINIMAL`, aucun repli déterministe si hors-ligne ou sans clé API.
4. **Bugs mineurs mais bloquants** : pas de consigne de format JSON final dans `buildSystemPrompt` (risque de tomber dans le `catch` et de perdre `followUps`), pas de carte générée en mode Excel strict pour `awaiting_domain` quand `pendingLots` est vide, fuite potentielle d'e-mail via `c.key` dans `toCards` même lorsque `anonymizeClients` était actif.

---

## 3. Changements déjà appliqués en local (non poussés sur GitHub)

**Périmètre strict** : 12 fichiers modifiés + 1 fichier créé dans `/Users/loulou/Downloads/Le bon grain d'ivresse` (zéro modification sur les autres projets).

### Fichiers modifiés / créés
1. `server/gemini.ts` : repli `assistantModelList()` passé à `['gemini-4-hydrogen', 'gemini-3.5-flash-lite']` ; `buildModelConfig()` applique `ThinkingLevel.MINIMAL` sur les modèles `flash-lite` et `ThinkingLevel.LOW` sur les autres modèles Gemini 3/4 (avec suppression de `temperature`).
2. `server/aiAssistant.ts` : ajout d'un timeout serveur (`GEMINI_ASSISTANT_TIMEOUT_MS`, défaut `20 000 ms`) déclenchant le repli au tour 0 ; injection de la date du jour ISO et des consignes de concision + format JSON final dans `buildSystemPrompt()` ; ajout de `defaultFollowUpsForTools()` pour garantir des relances même en cas de réponse libre.
3. `src/modules/assistant/types.ts` : ajout de `'domains_and_purchase_orders'` à `ASSISTANT_TOOL_NAMES` et de `mode?: 'gemini' | 'offline'` sur `ChatMessage`.
4. `src/modules/assistant/schema.ts` : ajout des paramètres `onlyHiddenPublic`, `certification`, `format`, `canal` (`search_catalog_and_stock`), `periodMonth`, `onlySold` (`profitability_and_pricing`), `onlyUnpaid`, `customerType` (`customer_insights_and_recap`), description enrichie pour `accounting_and_vat`, et déclaration du 8e outil `domains_and_purchase_orders`.
5. `src/modules/assistant/tools.ts` :
   - Extension optionnelle de `AssistantToolContext` avec `adjustments`, `customerProfiles`, `domains`, `purchaseOrders`, `expenses`, `invoices`.
   - Recherche assouplie (`normalizeLoose`, multi-domaines OR, `region: "Chablis"` via appellation/cuvée, `onlyHiddenPublic`, prise en compte des ajustements de stock).
   - Alignement des calculs de `accounting_and_vat` et `profitability_and_pricing` sur `AccountingView.tsx` et `FinanceView.tsx`.
   - Ajout de la carte `card_awaiting_domain` dans `logistics_and_deliveries` quand `pendingLots` est vide.
   - Masquage des clés e-mail (`id` / `clientKey`) dans `toCards` et des coordonnées société/téléphone dans `sanitizeForPrivacy` quand `anonymizeClients === true`.
   - Implémentation complète du 8e outil `domains_and_purchase_orders`.
6. `src/modules/assistant/offlineFallback.ts` *(nouveau)* : routeur déterministe local exécutant les 8 outils métier et respectant `anonymizeClients`.
7. `src/modules/assistant/client.ts` : timeout `AbortController` (`25 000 ms`), déduplication des cartes par `id`, et bascule automatique vers `runOfflineAssistantFallback` en cas d'erreur réseau/timeout/503 (hors 400/401/429).
8. `src/App.tsx`, `src/components/NewDirectOrderModal.tsx`, `src/components/NewSupplierLotModal.tsx`, `src/components/CatalogView.tsx` : passage des 6 collections manquantes dans `ctx`, branchement réel des `prefill` dans les modales et fermeture automatique de `AssistantPanel` à l'ouverture d'une action/modale.
9. `src/modules/assistant/AssistantPanel.tsx` : rendu Markdown React sûr (`**gras**`, `_italique_`, `` `code` ``, listes), dictée vocale `fr-FR` (`SpeechRecognition`), exécution hors-ligne via `runOfflineAssistantFallback`, et indicateur `Mode local déterministe`.
10. `tests/assistant.test.ts` : ajout de 5 nouveaux tests unitaires couvrant ces évolutions.

### Résultats de vérification en local (après la dernière édition)
- `npm run lint` (`tsc --noEmit`) : **0 erreur**
- `./node_modules/.bin/tsx --test tests/assistant.test.ts` : **14/14 tests réussis**
- `npm run build` (`vite build`) : **build production réussi**
- Chargement Node natif de `server.ts` (`node --input-type=module`) : **OK**
- *Non exécuté* : `tests/assistant/eval.ts` (nécessite une clé `GEMINI_API_KEY` active en local).
- *Point en attente* : `metadata.json` contient toujours `"requestFramePermissions": []` (le micro de la dictée vocale sera bloqué dans l'iframe de preview AI Studio tant que `"microphone"` n'est pas ajouté).

---

## 4. Pistes d'évolution (« meilleur des 3 mondes ») filtrées par les contraintes AI Studio

| Piste envisagée | Statut vis-à-vis d'AI Studio / Cloud Run | Recommandation réaliste |
| :--- | :--- | :--- |
| **Routage 2 vitesses** (`gemini-3.5-flash-lite` `MINIMAL` pour questions simples vs `gemini-4-hydrogen` `LOW` pour cas complexes/multimodaux) | **100 % compatible** (pattern officiel Gemini, aucun changement d'infra) | **À garder** : réduit la latence sur les requêtes courantes sans perte sur les cas complexes. |
| **Chat multimodal unifié** (coller un texte WhatsApp, parler au micro `MediaRecorder`, glisser une photo/PDF de facture) avec cartes éditables + Annuler 10 s | **Compatible sous condition** : traitement 100 % en mémoire (JSON base64 < 15 Mo comme `/api/parse-invoice`), **zéro écriture disque**, écriture uniquement dans les collections Firestore existantes, et `"microphone"` dans `metadata.json` | **À garder** : fort gain UX quotidien sans toucher `firestore.rules` ni au stockage serveur. |
| **Bouton « Point du jour »** (résumé des urgences à l'ouverture) | **100 % compatible** (calculé côté client sur les données déjà chargées + éventuelle synthèse courte) | **À garder** : zéro cron, zéro coût caché. |
| **Renforcement de `eval.ts` + suivi des votes 👎** | **Compatible sous condition** : ne pas créer une nouvelle collection `assistantFeedback` sans redéployer `firestore.rules` ; stocker plutôt la trace dans `messagesJson` du thread existant (`assistantThreads`) ou dans les logs structurés Cloud Run | **À garder** : asserter `expectedToolArgs` + contrôle anti-hallucination numérique dans `tests/assistant/eval.ts`. |
| **Streaming SSE (`generateContentStream`)** | **Risqué** derrière le reverse-proxy de preview AI Studio et la bufferisation HTTP | **À éviter en priorité 1** : un `POST` JSON + affichage rapide via routage 2 vitesses est plus fiable en preview/prod. |
| **Package / dossier partagé entre plusieurs apps** | **Incompatible** avec le workflow GitHub ➔ Pull AI Studio | **À éviter** : chaque app doit rester autonome dans son propre repo. |

---

## 5. Questions pour obtenir un avis neutre de Google AI Studio

Si vous soumettez ce document à AI Studio, voici les 5 questions précises à lui poser :

1. **Compatibilité Pull & Publish** : au vu de la Section 3 et de `package.json` (`"start": "node server.ts"`), voyez-vous un point de friction lors du build, du démarrage Cloud Run ou de la preview iframe (notamment concernant `metadata.json` et `requestFramePermissions`) ?
2. **Modèles & latence** : pour du function calling multi-tours en français avec schéma JSON final (`responseSchema`), la paire `gemini-4-hydrogen` (`ThinkingLevel.LOW`) + fallback `gemini-3.5-flash-lite` (`ThinkingLevel.MINIMAL`) — ou un routage 2 vitesses entre les deux — vous semble-t-elle optimale en latence/fiabilité dans l'environnement AI Studio ?
3. **JSON final vs Tool Calling** : dans `server/aiAssistant.ts`, le tour 0..N-1 envoie `tools` (sans `responseSchema`) et le tour final (ou `toolRound >= MAX_TOOL_ROUNDS`) force `responseMimeType: 'application/json'` + `responseSchema`. Y a-t-il un cas où Gemini répond en texte libre dès le tour 0 au lieu de JSON, et recommandez-vous d'imposer `responseSchema` uniquement sur un tour de synthèse dédié ?
4. **Multimodal inline dans le chat vs modales dédiées** : vaut-il mieux unifier la saisie (WhatsApp brut + micro `MediaRecorder` + photo/PDF en mémoire base64) directement dans `AssistantPanel` avec cartes validables, ou garder l'assistant focalisé sur le pilotage/la préparation en laissant `InvoiceAIModal` et `ImportHelloAssoModal` séparées ?
5. **Streaming SSE vs `POST` JSON** : confirmez-vous que sur la preview AI Studio + Cloud Run, le `POST` JSON + `flash-lite` reste préférable au SSE pour éviter les problèmes de buffering/proxy ?
