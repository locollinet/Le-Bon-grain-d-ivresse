import React, { useEffect, useRef, useState } from 'react';
import {
  Building2,
  Sliders,
  Users,
  Database,
  Save,
  UserPlus,
  Trash2,
  Download,
  Upload,
  RotateCcw,
  Sparkles,
  Check,
  Shield,
  AlertCircle,
  Warehouse,
  Plus,
  MapPin,
} from 'lucide-react';
import {
  AppSettings,
  StorageBillingModel,
  StorageSite,
  StorageSiteKind,
  WorkspaceInvite,
  WorkspaceMember,
} from '../types/wine';

interface SettingsViewProps {
  settings: AppSettings;
  storageSites: StorageSite[];
  members: WorkspaceMember[];
  invites: WorkspaceInvite[];
  currentMember: WorkspaceMember;
  isDemoActive: boolean;
  onSaveSettings: (next: AppSettings) => Promise<void>;
  onSaveStorageSite: (site: StorageSite) => Promise<void>;
  onDeleteStorageSite: (siteId: string) => Promise<void>;
  onCreateInvite: (email: string, role: 'admin' | 'operator') => Promise<void>;
  onDeleteInvite: (email: string) => Promise<void>;
  onUpdateMemberRole: (member: WorkspaceMember, role: 'admin' | 'operator') => Promise<void>;
  onRemoveMember: (uid: string) => Promise<void>;
  onExportBackup: () => void;
  onImportBackup: (file: File) => Promise<void>;
  onResetExcel: () => Promise<void>;
  onToggleDemo: () => Promise<void>;
}

const SITE_KIND_LABELS: Record<StorageSiteKind, string> = {
  pretee: 'Cave prêtée (gratuite)',
  prestataire: 'Prestataire logistique (facturé)',
  propre: 'Cave propre LBG',
};

const BILLING_MODEL_LABELS: Record<StorageBillingModel, string> = {
  gratuit: 'Gratuit (0 €)',
  forfait_mensuel: 'Forfait mensuel fixe (€ HT/mois)',
  par_bouteille_mois: 'Tarif par bouteille / mois (€ HT)',
  par_caisse_mois: 'Tarif par caisse de 6 / mois (€ HT)',
};

export const SettingsView: React.FC<SettingsViewProps> = ({
  settings,
  storageSites,
  members,
  invites,
  currentMember,
  isDemoActive,
  onSaveSettings,
  onSaveStorageSite,
  onDeleteStorageSite,
  onCreateInvite,
  onDeleteInvite,
  onUpdateMemberRole,
  onRemoveMember,
  onExportBackup,
  onImportBackup,
  onResetExcel,
  onToggleDemo,
}) => {
  const [form, setForm] = useState<AppSettings>({ ...settings });
  const [formDirty, setFormDirty] = useState(false);
  const [saving, setSaving] = useState(false);
  const [savedToast, setSavedToast] = useState(false);

  // Storage sites editing state
  const [siteDrafts, setSiteDrafts] = useState<StorageSite[]>(storageSites);
  const [dirtySiteIds, setDirtySiteIds] = useState<Set<string>>(() => new Set());
  const [savingSiteId, setSavingSiteId] = useState<string | null>(null);
  const [savedSiteId, setSavedSiteId] = useState<string | null>(null);

  useEffect(() => {
    if (!formDirty) {
      setForm({ ...settings });
    }
  }, [settings, formDirty]);

  useEffect(() => {
    setSiteDrafts((prev) => {
      const prevById = new Map(prev.map((s) => [s.id, s]));
      return storageSites.map((s) =>
        dirtySiteIds.has(s.id) ? (prevById.get(s.id) ?? s) : s
      );
    });
  }, [storageSites, dirtySiteIds]);

  const updateForm = (patch: Partial<AppSettings>) => {
    setFormDirty(true);
    setForm((prev) => ({ ...prev, ...patch }));
  };

  const updateSiteDraft = (id: string, patch: Partial<StorageSite>) => {
    setDirtySiteIds((prev) => {
      const next = new Set(prev);
      next.add(id);
      return next;
    });
    setSiteDrafts((prev) =>
      prev.map((s) => (s.id === id ? { ...s, ...patch } : s))
    );
  };

  const handleSaveSite = async (site: StorageSite) => {
    setSavingSiteId(site.id);
    try {
      await onSaveStorageSite(site);
      // If marked default, ensure other sites are unmarked in Firestore
      if (site.isDefault) {
        for (const other of siteDrafts) {
          if (other.id !== site.id && other.isDefault) {
            await onSaveStorageSite({ ...other, isDefault: false });
          }
        }
      }
      setDirtySiteIds((prev) => {
        const next = new Set(prev);
        next.delete(site.id);
        return next;
      });
      setSavedSiteId(site.id);
      setTimeout(() => setSavedSiteId(null), 2500);
    } finally {
      setSavingSiteId(null);
    }
  };

  const handleAddSite = async () => {
    const newSite: StorageSite = {
      id: `site_${Date.now()}`,
      name: 'Nouveau lieu de stockage',
      kind: 'propre',
      isBilled: false,
      providerName: '',
      deliveryAddress: '',
      billingModel: 'gratuit',
      monthlyFeeHT: 0,
      unitMonthlyRateHT: 0,
      isDefault: false,
      active: true,
    };
    await onSaveStorageSite(newSite);
  };

  // Team invite form
  const [inviteEmail, setInviteEmail] = useState('');
  const [inviteRole, setInviteRole] = useState<'admin' | 'operator'>('operator');
  const [inviteError, setInviteError] = useState<string | null>(null);
  const [inviteBusy, setInviteBusy] = useState(false);

  // Backup / Reset
  const fileInputRef = useRef<HTMLInputElement>(null);
  const [backupMessage, setBackupMessage] = useState<string | null>(null);
  const [confirmReset, setConfirmReset] = useState(false);

  const isAdmin = currentMember.role === 'admin';

  const handleSave = async (e: React.FormEvent) => {
    e.preventDefault();
    setSaving(true);
    try {
      const next: AppSettings = {
        ...form,
        fraisLogistiqueParBouteille: Number(
          ((form.fraisLogistiqueAmont || 0) + (form.fraisLogistiqueAval || 0)).toFixed(2)
        ),
      };
      await onSaveSettings(next);
      setFormDirty(false);
      setSavedToast(true);
      setTimeout(() => setSavedToast(false), 2500);
    } finally {
      setSaving(false);
    }
  };

  const handleInviteSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setInviteError(null);
    const cleaned = inviteEmail.trim().toLowerCase();
    if (!cleaned || !cleaned.includes('@')) {
      setInviteError('Veuillez saisir une adresse email Google valide.');
      return;
    }
    setInviteBusy(true);
    try {
      await onCreateInvite(cleaned, inviteRole);
      setInviteEmail('');
    } catch (err) {
      setInviteError(
        err instanceof Error ? err.message : "Impossible d'envoyer l'invitation."
      );
    } finally {
      setInviteBusy(false);
    }
  };

  const handleFileChange = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    setBackupMessage('Importation de la sauvegarde JSON en cours…');
    try {
      await onImportBackup(file);
      setBackupMessage('Sauvegarde importée et synchronisée sur Firestore.');
    } catch (err) {
      setBackupMessage(
        err instanceof Error ? `Erreur : ${err.message}` : "Erreur lors de l'import."
      );
    } finally {
      if (fileInputRef.current) fileInputRef.current.value = '';
    }
  };

  return (
    <div className="space-y-6 max-w-5xl">
      <div>
        <h1 className="font-serif text-3xl font-semibold text-[#18181B]">
          Paramètres &amp; Administration
        </h1>
        <p className="text-sm text-[#6B6A65] mt-1">
          Mentions légales de facturation, paramètres tarifaires, accès équipe Firebase et sauvegardes.
        </p>
      </div>

      <form onSubmit={handleSave} className="space-y-6">
        {/* 1. Legal & Company info */}
        <section className="bg-white border border-[#E5E4DF] rounded-xl p-6 space-y-4">
          <div className="flex items-center gap-2 pb-3 border-b border-[#E5E4DF]">
            <Building2 className="w-5 h-5 text-[#721C24]" />
            <h2 className="font-serif text-xl font-semibold">
              Identité légale &amp; Facturation
            </h2>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-4 text-sm">
            <div>
              <label className="block text-xs font-medium text-[#6B6A65] mb-1">
                Raison sociale
              </label>
              <input
                value={form.companyName ?? ''}
                onChange={(e) => updateForm({ companyName: e.target.value })}
                className="w-full px-3 py-2 border border-[#E5E4DF] rounded-lg"
              />
            </div>
            <div>
              <label className="block text-xs font-medium text-[#6B6A65] mb-1">
                Forme juridique
              </label>
              <input
                value={form.companyLegalForm ?? ''}
                onChange={(e) =>
                  updateForm({ companyLegalForm: e.target.value })
                }
                placeholder="SAS, SARL, EI…"
                className="w-full px-3 py-2 border border-[#E5E4DF] rounded-lg"
              />
            </div>
            <div>
              <label className="block text-xs font-medium text-[#6B6A65] mb-1">
                Capital social
              </label>
              <input
                value={form.companyCapital ?? ''}
                onChange={(e) =>
                  updateForm({ companyCapital: e.target.value })
                }
                placeholder="10 000 €"
                className="w-full px-3 py-2 border border-[#E5E4DF] rounded-lg"
              />
            </div>

            <div>
              <label className="block text-xs font-medium text-[#6B6A65] mb-1">
                SIRET
              </label>
              <input
                value={form.companySiret ?? ''}
                onChange={(e) => updateForm({ companySiret: e.target.value })}
                placeholder="XXX XXX XXX XXXXX"
                className="w-full px-3 py-2 border border-[#E5E4DF] rounded-lg font-mono text-xs"
              />
            </div>
            <div>
              <label className="block text-xs font-medium text-[#6B6A65] mb-1">
                RCS / Ville d’immatriculation
              </label>
              <input
                value={form.companyRcs ?? ''}
                onChange={(e) => updateForm({ companyRcs: e.target.value })}
                placeholder="RCS Paris B 123 456 789"
                className="w-full px-3 py-2 border border-[#E5E4DF] rounded-lg"
              />
            </div>
            <div>
              <label className="block text-xs font-medium text-[#6B6A65] mb-1">
                N° TVA Intracommunautaire
              </label>
              <input
                value={form.companyVatNumber ?? ''}
                onChange={(e) =>
                  updateForm({ companyVatNumber: e.target.value })
                }
                placeholder="FR XX XXXXXXXXX"
                className="w-full px-3 py-2 border border-[#E5E4DF] rounded-lg font-mono text-xs"
              />
            </div>

            <div className="sm:col-span-2 lg:col-span-3">
              <label className="block text-xs font-medium text-[#6B6A65] mb-1">
                Adresse du siège social (facturation)
              </label>
              <input
                value={form.companyAddress ?? ''}
                onChange={(e) => updateForm({ companyAddress: e.target.value })}
                className="w-full px-3 py-2 border border-[#E5E4DF] rounded-lg"
              />
            </div>

            <div className="sm:col-span-2 lg:col-span-3">
              <label className="block text-xs font-medium text-[#6B6A65] mb-1">
                Adresse de livraison par défaut (utilisée sur vos bons de commande domaines)
              </label>
              <input
                value={form.defaultDeliveryAddress ?? ''}
                onChange={(e) =>
                  updateForm({ defaultDeliveryAddress: e.target.value })
                }
                placeholder="Ex : Entrepôt / Cave principale, rue, code postal, ville…"
                className="w-full px-3 py-2 border border-[#E5E4DF] rounded-lg"
              />
            </div>

            <div className="sm:col-span-2">
              <label className="block text-xs font-medium text-[#6B6A65] mb-1">
                IBAN (affiché sur factures en attente de virement)
              </label>
              <input
                value={form.companyIban ?? ''}
                onChange={(e) => updateForm({ companyIban: e.target.value })}
                placeholder="FR76 XXXX XXXX XXXX XXXX XXXX XXX"
                className="w-full px-3 py-2 border border-[#E5E4DF] rounded-lg font-mono text-xs"
              />
            </div>
            <div>
              <label className="block text-xs font-medium text-[#6B6A65] mb-1">
                BIC
              </label>
              <input
                value={form.companyBic ?? ''}
                onChange={(e) => updateForm({ companyBic: e.target.value })}
                className="w-full px-3 py-2 border border-[#E5E4DF] rounded-lg font-mono text-xs"
              />
            </div>

            <div>
              <label className="block text-xs font-medium text-[#6B6A65] mb-1">
                Email de contact
              </label>
              <input
                type="email"
                value={form.companyEmail ?? ''}
                onChange={(e) => updateForm({ companyEmail: e.target.value })}
                className="w-full px-3 py-2 border border-[#E5E4DF] rounded-lg"
              />
            </div>
            <div>
              <label className="block text-xs font-medium text-[#6B6A65] mb-1">
                Téléphone / WhatsApp
              </label>
              <input
                value={form.companyPhone ?? ''}
                onChange={(e) => updateForm({ companyPhone: e.target.value })}
                placeholder="+33 6 …"
                className="w-full px-3 py-2 border border-[#E5E4DF] rounded-lg"
              />
            </div>
            <div>
              <label className="block text-xs font-medium text-[#6B6A65] mb-1">
                Site web
              </label>
              <input
                value={form.companyWebsite ?? ''}
                onChange={(e) =>
                  updateForm({ companyWebsite: e.target.value })
                }
                className="w-full px-3 py-2 border border-[#E5E4DF] rounded-lg"
              />
            </div>

            <div className="sm:col-span-2 lg:col-span-3">
              <label className="block text-xs font-medium text-[#6B6A65] mb-1">
                Mentions légales de pied de facture (alcool, pénalités de retard, recouvrement)
              </label>
              <textarea
                rows={2}
                value={form.companyLegalLine ?? ''}
                onChange={(e) =>
                  updateForm({ companyLegalLine: e.target.value })
                }
                className="w-full px-3 py-2 border border-[#E5E4DF] rounded-lg text-xs"
              />
            </div>
          </div>
        </section>

        {/* 2. Pricing & Showcase defaults */}
        <section className="bg-white border border-[#E5E4DF] rounded-xl p-6 space-y-4">
          <div className="flex items-center gap-2 pb-3 border-b border-[#E5E4DF]">
            <Sliders className="w-5 h-5 text-[#721C24]" />
            <h2 className="font-serif text-xl font-semibold">
              Tarification, Logistique &amp; Carte des vins
            </h2>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4 text-sm">
            <div>
              <label className="block text-xs font-medium text-[#6B6A65] mb-1">
                TVA standard (%)
              </label>
              <input
                type="number"
                step="0.5"
                min="0"
                max="30"
                value={Number((form.tvaRate * 100).toFixed(2))}
                onChange={(e) =>
                  updateForm({ tvaRate: (Number(e.target.value) || 0) / 100 })
                }
                className="w-full px-3 py-2 border border-[#E5E4DF] rounded-lg font-mono"
              />
            </div>
            <div>
              <label className="block text-xs font-medium text-[#6B6A65] mb-1">
                Logistique amont (€ HT/btl)
              </label>
              <input
                type="number"
                step="0.1"
                min="0"
                value={form.fraisLogistiqueAmont}
                onChange={(e) =>
                  updateForm({
                    fraisLogistiqueAmont: Math.max(0, Number(e.target.value) || 0),
                  })
                }
                className="w-full px-3 py-2 border border-[#E5E4DF] rounded-lg font-mono"
              />
            </div>
            <div>
              <label className="block text-xs font-medium text-[#6B6A65] mb-1">
                Logistique aval (€ HT/btl)
              </label>
              <input
                type="number"
                step="0.1"
                min="0"
                value={form.fraisLogistiqueAval}
                onChange={(e) =>
                  updateForm({
                    fraisLogistiqueAval: Math.max(0, Number(e.target.value) || 0),
                  })
                }
                className="w-full px-3 py-2 border border-[#E5E4DF] rounded-lg font-mono"
              />
            </div>
            <div>
              <label className="block text-xs font-medium text-[#6B6A65] mb-1">
                Taux de marque cible EXW (%)
              </label>
              <input
                type="number"
                step="1"
                min="0"
                max="75"
                value={Number((form.tauxMarqueCibleExw * 100).toFixed(1))}
                onChange={(e) =>
                  updateForm({
                    tauxMarqueCibleExw: (Number(e.target.value) || 0) / 100,
                  })
                }
                className="w-full px-3 py-2 border border-[#E5E4DF] rounded-lg font-mono"
              />
            </div>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-4 text-sm pt-2">
            <div>
              <label className="block text-xs font-medium text-[#6B6A65] mb-1">
                Titre de la Carte des vins
              </label>
              <input
                value={form.showcaseTitle ?? ''}
                onChange={(e) =>
                  updateForm({ showcaseTitle: e.target.value })
                }
                className="w-full px-3 py-2 border border-[#E5E4DF] rounded-lg"
              />
            </div>
            <div>
              <label className="block text-xs font-medium text-[#6B6A65] mb-1">
                Sous-titre de la Carte des vins
              </label>
              <input
                value={form.showcaseSubtitle ?? ''}
                onChange={(e) =>
                  updateForm({ showcaseSubtitle: e.target.value })
                }
                className="w-full px-3 py-2 border border-[#E5E4DF] rounded-lg"
              />
            </div>
          </div>

          <div className="flex flex-wrap gap-6 pt-2 text-xs">
            <label className="flex items-center gap-2 cursor-pointer">
              <input
                type="checkbox"
                checked={form.anonymizeClients}
                onChange={(e) =>
                  updateForm({ anonymizeClients: e.target.checked })
                }
                className="accent-[#721C24]"
              />
              Anonymiser les noms/emails clients à l’écran (mode démonstration RGPD)
            </label>
          </div>
        </section>

        <div className="flex items-center justify-end gap-3">
          {savedToast && (
            <span className="text-xs text-[#15803D] font-medium flex items-center gap-1">
              <Check className="w-4 h-4" />
              Paramètres enregistrés et synchronisés
            </span>
          )}
          <button
            type="submit"
            disabled={saving}
            className="px-5 py-2.5 rounded-lg bg-[#721C24] hover:bg-[#5E161D] disabled:opacity-60 text-white text-sm font-medium flex items-center gap-2 cursor-pointer"
          >
            <Save className="w-4 h-4" />
            {saving ? 'Enregistrement…' : 'Enregistrer les paramètres'}
          </button>
        </div>
      </form>

      {/* 2 bis. Lieux de stockage (Caves & Prestataire logistique) */}
      <section className="bg-white border border-[#E5E4DF] rounded-xl p-6 space-y-4">
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 pb-3 border-b border-[#E5E4DF]">
          <div className="flex items-center gap-2">
            <Warehouse className="w-5 h-5 text-[#721C24]" />
            <div>
              <h2 className="font-serif text-xl font-semibold">
                Lieux de stockage (Caves &amp; Prestataire logistique)
              </h2>
              <p className="text-xs text-[#6B6A65]">
                Personnalisez vos 2 lieux (cave prêtée, entrepôt prestataire facturé…), leurs adresses de livraison et leurs tarifs de garde.
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={() => void handleAddSite()}
            className="px-3 py-1.5 rounded-lg border border-[#E5E4DF] hover:bg-[#FAF9F6] text-xs font-medium flex items-center gap-1.5 self-start sm:self-auto cursor-pointer"
          >
            <Plus className="w-3.5 h-3.5 text-[#721C24]" />
            Ajouter un lieu
          </button>
        </div>

        <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
          {siteDrafts.map((site) => (
            <div
              key={site.id}
              className="p-4 rounded-xl border border-[#E5E4DF] bg-[#FAF9F6] space-y-3 text-sm"
            >
              <div className="flex items-start justify-between gap-2">
                <div className="flex items-center gap-2">
                  <MapPin className="w-4 h-4 text-[#721C24] shrink-0" />
                  <span className="font-semibold text-[#18181B]">
                    {site.name || 'Site sans nom'}
                  </span>
                  {site.isDefault && (
                    <span className="px-2 py-0.5 rounded-full text-[10px] font-medium bg-[#721C24]/10 text-[#721C24]">
                      Par défaut
                    </span>
                  )}
                </div>
                <span
                  className={`px-2 py-0.5 rounded-full text-[10px] font-medium ${
                    site.isBilled
                      ? 'bg-[#FEF3C7] text-[#92400E]'
                      : 'bg-[#F0FDF4] text-[#15803D]'
                  }`}
                >
                  {site.isBilled ? 'Facturé' : 'Gratuit / Prêté'}
                </span>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5 text-xs">
                <div>
                  <label className="block font-medium text-[#6B6A65] mb-1">
                    Nom du lieu *
                  </label>
                  <input
                    value={site.name}
                    onChange={(e) =>
                      updateSiteDraft(site.id, { name: e.target.value })
                    }
                    className="w-full px-2.5 py-1.5 bg-white border border-[#E5E4DF] rounded-lg"
                  />
                </div>
                <div>
                  <label className="block font-medium text-[#6B6A65] mb-1">
                    Type de stockage
                  </label>
                  <select
                    value={site.kind}
                    onChange={(e) => {
                      const nextKind = e.target.value as StorageSiteKind;
                      updateSiteDraft(site.id, {
                        kind: nextKind,
                        isBilled: nextKind === 'prestataire',
                        billingModel:
                          nextKind === 'prestataire'
                            ? site.billingModel === 'gratuit'
                              ? 'par_bouteille_mois'
                              : site.billingModel
                            : 'gratuit',
                      });
                    }}
                    className="w-full px-2.5 py-1.5 bg-white border border-[#E5E4DF] rounded-lg"
                  >
                    {Object.entries(SITE_KIND_LABELS).map(([k, l]) => (
                      <option key={k} value={k}>
                        {l}
                      </option>
                    ))}
                  </select>
                </div>

                {site.kind === 'prestataire' && (
                  <div className="sm:col-span-2">
                    <label className="block font-medium text-[#6B6A65] mb-1">
                      Nom du prestataire logistique
                    </label>
                    <input
                      value={site.providerName ?? ''}
                      onChange={(e) =>
                        updateSiteDraft(site.id, {
                          providerName: e.target.value,
                        })
                      }
                      placeholder="Ex : Hillebrand, LogiVin, Caveau…"
                      className="w-full px-2.5 py-1.5 bg-white border border-[#E5E4DF] rounded-lg"
                    />
                  </div>
                )}

                <div className="sm:col-span-2">
                  <label className="block font-medium text-[#6B6A65] mb-1">
                    Adresse de livraison complète
                  </label>
                  <input
                    value={site.deliveryAddress ?? ''}
                    onChange={(e) =>
                      updateSiteDraft(site.id, {
                        deliveryAddress: e.target.value,
                      })
                    }
                    placeholder="Rue, Code postal, Ville, horaires quai / contact…"
                    className="w-full px-2.5 py-1.5 bg-white border border-[#E5E4DF] rounded-lg"
                  />
                </div>

                <div>
                  <label className="block font-medium text-[#6B6A65] mb-1">
                    Contact / Téléphone sur place
                  </label>
                  <input
                    value={site.contactPhone ?? ''}
                    onChange={(e) =>
                      updateSiteDraft(site.id, {
                        contactPhone: e.target.value,
                      })
                    }
                    placeholder="06…"
                    className="w-full px-2.5 py-1.5 bg-white border border-[#E5E4DF] rounded-lg"
                  />
                </div>

                <div>
                  <label className="block font-medium text-[#6B6A65] mb-1">
                    Modèle de coût stockage
                  </label>
                  <select
                    value={site.billingModel}
                    onChange={(e) => {
                      const bm = e.target.value as StorageBillingModel;
                      updateSiteDraft(site.id, {
                        billingModel: bm,
                        isBilled: bm !== 'gratuit',
                      });
                    }}
                    className="w-full px-2.5 py-1.5 bg-white border border-[#E5E4DF] rounded-lg"
                  >
                    {Object.entries(BILLING_MODEL_LABELS).map(([k, l]) => (
                      <option key={k} value={k}>
                        {l}
                      </option>
                    ))}
                  </select>
                </div>

                {site.billingModel !== 'gratuit' && (
                  <>
                    <div>
                      <label className="block font-medium text-[#6B6A65] mb-1">
                        Forfait fixe mensuel (€ HT)
                      </label>
                      <input
                        type="number"
                        min="0"
                        step="1"
                        value={site.monthlyFeeHT ?? 0}
                        onChange={(e) =>
                          updateSiteDraft(site.id, {
                            monthlyFeeHT: Math.max(0, Number(e.target.value) || 0),
                          })
                        }
                        className="w-full px-2.5 py-1.5 bg-white border border-[#E5E4DF] rounded-lg font-mono"
                      />
                    </div>
                    {site.billingModel !== 'forfait_mensuel' && (
                      <div>
                        <label className="block font-medium text-[#6B6A65] mb-1">
                          {site.billingModel === 'par_caisse_mois'
                            ? 'Tarif / caisse de 6 / mois (€ HT)'
                            : 'Tarif / bouteille / mois (€ HT)'}
                        </label>
                        <input
                          type="number"
                          min="0"
                          step="0.01"
                          value={site.unitMonthlyRateHT ?? 0}
                          onChange={(e) =>
                            updateSiteDraft(site.id, {
                              unitMonthlyRateHT: Math.max(
                                0,
                                Number(e.target.value) || 0
                              ),
                            })
                          }
                          className="w-full px-2.5 py-1.5 bg-white border border-[#E5E4DF] rounded-lg font-mono"
                        />
                      </div>
                    )}
                  </>
                )}

                <div className="sm:col-span-2 flex items-center justify-between pt-1">
                  <label className="flex items-center gap-2 cursor-pointer text-xs text-[#18181B]">
                    <input
                      type="checkbox"
                      checked={site.isDefault}
                      onChange={(e) =>
                        updateSiteDraft(site.id, { isDefault: e.target.checked })
                      }
                      className="accent-[#721C24]"
                    />
                    Site de réception par défaut
                  </label>

                  <div className="flex items-center gap-2">
                    {siteDrafts.length > 1 && !site.isDefault && (
                      <button
                        type="button"
                        onClick={() => void onDeleteStorageSite(site.id)}
                        className="p-1.5 text-[#6B6A65] hover:text-[#B91C1C] cursor-pointer"
                        title="Supprimer ce site"
                      >
                        <Trash2 className="w-3.5 h-3.5" />
                      </button>
                    )}
                    <button
                      type="button"
                      disabled={savingSiteId === site.id}
                      onClick={() => void handleSaveSite(site)}
                      className="px-3 py-1.5 rounded-lg bg-[#18181B] hover:bg-[#3F3F46] disabled:opacity-50 text-white text-xs font-medium flex items-center gap-1.5 cursor-pointer"
                    >
                      {savedSiteId === site.id ? (
                        <>
                          <Check className="w-3.5 h-3.5 text-[#4ADE80]" />
                          Enregistré
                        </>
                      ) : (
                        <>
                          <Save className="w-3.5 h-3.5" />
                          {savingSiteId === site.id ? 'En cours…' : 'Enregistrer ce lieu'}
                        </>
                      )}
                    </button>
                  </div>
                </div>
              </div>
            </div>
          ))}
        </div>
      </section>

      {/* 3. Team & Firebase Access */}
      <section className="bg-white border border-[#E5E4DF] rounded-xl p-6 space-y-4">
        <div className="flex items-center justify-between pb-3 border-b border-[#E5E4DF]">
          <div className="flex items-center gap-2">
            <Users className="w-5 h-5 text-[#721C24]" />
            <h2 className="font-serif text-xl font-semibold">
              Équipe &amp; Accès Firebase
            </h2>
          </div>
          <span className="text-xs text-[#6B6A65] font-mono">
            {members.length} membre{members.length > 1 ? 's' : ''} actif{members.length > 1 ? 's' : ''}
          </span>
        </div>

        <div className="divide-y divide-[#E5E4DF] border border-[#E5E4DF] rounded-lg">
          {members.map((m) => (
            <div
              key={m.uid}
              className="p-3.5 flex flex-col sm:flex-row sm:items-center justify-between gap-2 text-sm"
            >
              <div>
                <div className="font-medium text-[#18181B] flex items-center gap-2">
                  {m.displayName}
                  {m.uid === currentMember.uid && (
                    <span className="text-xs text-[#6B6A65]">(Vous)</span>
                  )}
                </div>
                <div className="text-xs font-mono text-[#6B6A65]">{m.email}</div>
              </div>

              <div className="flex items-center gap-2">
                {isAdmin && m.uid !== currentMember.uid ? (
                  <>
                    <select
                      value={m.role}
                      onChange={(e) =>
                        onUpdateMemberRole(m, e.target.value as 'admin' | 'operator')
                      }
                      className="text-xs border border-[#E5E4DF] rounded-lg px-2.5 py-1.5"
                    >
                      <option value="operator">Opérateur</option>
                      <option value="admin">Administrateur</option>
                    </select>
                    <button
                      onClick={() => onRemoveMember(m.uid)}
                      title="Révoquer l'accès"
                      className="p-1.5 text-[#6B6A65] hover:text-[#B91C1C] cursor-pointer"
                    >
                      <Trash2 className="w-4 h-4" />
                    </button>
                  </>
                ) : (
                  <span className="text-xs font-medium text-[#721C24] flex items-center gap-1">
                    <Shield className="w-3.5 h-3.5" />
                    {m.role === 'admin' ? 'Administrateur' : 'Opérateur'}
                  </span>
                )}
              </div>
            </div>
          ))}
        </div>

        {isAdmin && (
          <div className="pt-2 space-y-3">
            <form
              onSubmit={handleInviteSubmit}
              className="flex flex-col sm:flex-row gap-2"
            >
              <input
                type="email"
                value={inviteEmail}
                onChange={(e) => setInviteEmail(e.target.value)}
                placeholder="Email Google du collaborateur à inviter (ex: romain@...)"
                className="flex-1 px-3 py-2 text-sm border border-[#E5E4DF] rounded-lg"
              />
              <select
                value={inviteRole}
                onChange={(e) =>
                  setInviteRole(e.target.value as 'admin' | 'operator')
                }
                className="px-3 py-2 text-sm border border-[#E5E4DF] rounded-lg bg-white"
              >
                <option value="operator">Opérateur</option>
                <option value="admin">Administrateur</option>
              </select>
              <button
                type="submit"
                disabled={inviteBusy}
                className="px-4 py-2 rounded-lg bg-[#18181B] hover:bg-[#3F3F46] text-white text-sm font-medium flex items-center justify-center gap-2 cursor-pointer"
              >
                <UserPlus className="w-4 h-4" />
                Inviter
              </button>
            </form>

            {inviteError && (
              <div className="text-xs text-[#B91C1C] flex items-center gap-1.5">
                <AlertCircle className="w-3.5 h-3.5" />
                {inviteError}
              </div>
            )}

            {invites.length > 0 && (
              <div className="space-y-1.5 pt-2">
                <div className="text-xs font-medium text-[#6B6A65] uppercase tracking-wider">
                  Invitations en attente de première connexion
                </div>
                <div className="divide-y divide-[#E5E4DF] border border-[#E5E4DF] rounded-lg">
                  {invites.map((inv) => (
                    <div
                      key={inv.email}
                      className="px-3.5 py-2.5 flex items-center justify-between text-xs"
                    >
                      <div>
                        <span className="font-mono text-[#18181B]">{inv.email}</span>
                        <span className="text-[#6B6A65] ml-2">
                          · Rôle : {inv.role === 'admin' ? 'Administrateur' : 'Opérateur'}
                        </span>
                      </div>
                      <button
                        onClick={() => onDeleteInvite(inv.email)}
                        className="text-[#B91C1C] hover:underline cursor-pointer"
                      >
                        Annuler
                      </button>
                    </div>
                  ))}
                </div>
              </div>
            )}
          </div>
        )}
      </section>

      {/* 4. Backup & Data Maintenance */}
      <section className="bg-white border border-[#E5E4DF] rounded-xl p-6 space-y-4">
        <div className="flex items-center gap-2 pb-3 border-b border-[#E5E4DF]">
          <Database className="w-5 h-5 text-[#721C24]" />
          <h2 className="font-serif text-xl font-semibold">
            Sauvegardes &amp; Données de référence
          </h2>
        </div>

        <div className="flex flex-wrap gap-3">
          <button
            type="button"
            onClick={onExportBackup}
            className="px-4 py-2 rounded-lg border border-[#E5E4DF] hover:bg-[#F6F6F4] text-sm font-medium flex items-center gap-2 cursor-pointer"
          >
            <Download className="w-4 h-4" />
            Exporter sauvegarde JSON
          </button>

          <button
            type="button"
            onClick={() => fileInputRef.current?.click()}
            className="px-4 py-2 rounded-lg border border-[#E5E4DF] hover:bg-[#F6F6F4] text-sm font-medium flex items-center gap-2 cursor-pointer"
          >
            <Upload className="w-4 h-4" />
            Importer sauvegarde JSON
          </button>
          <input
            ref={fileInputRef}
            type="file"
            accept="application/json,.json"
            onChange={handleFileChange}
            className="hidden"
          />

          <button
            type="button"
            onClick={onToggleDemo}
            className={`px-4 py-2 rounded-lg border text-sm font-medium flex items-center gap-2 cursor-pointer ${
              isDemoActive
                ? 'border-[#721C24] bg-[#FDF8F8] text-[#721C24]'
                : 'border-[#E5E4DF] hover:bg-[#F6F6F4] text-[#18181B]'
            }`}
          >
            <Sparkles className="w-4 h-4" />
            {isDemoActive ? 'Retirer les lots Démo' : 'Ajouter scénario Démo Tissot'}
          </button>

          {!confirmReset ? (
            <button
              type="button"
              onClick={() => setConfirmReset(true)}
              className="px-4 py-2 rounded-lg border border-[#FECACA] text-[#B91C1C] hover:bg-[#FEF2F2] text-sm font-medium flex items-center gap-2 cursor-pointer"
            >
              <RotateCcw className="w-4 h-4" />
              Réinitialiser sur Excel LBG
            </button>
          ) : (
            <div className="flex items-center gap-2 p-2 rounded-lg bg-[#FEF2F2] border border-[#FECACA] text-xs">
              <span className="text-[#B91C1C] font-medium">
                Confirmer la réinitialisation ? (Les factures émises restent intactes)
              </span>
              <button
                type="button"
                onClick={async () => {
                  setConfirmReset(false);
                  await onResetExcel();
                  setBackupMessage('Référentiel Excel LBG rechargé dans Firestore.');
                }}
                className="px-2.5 py-1 rounded bg-[#B91C1C] text-white font-medium cursor-pointer"
              >
                Oui, réinitialiser
              </button>
              <button
                type="button"
                onClick={() => setConfirmReset(false)}
                className="px-2.5 py-1 rounded bg-white border border-[#E5E4DF] cursor-pointer"
              >
                Annuler
              </button>
            </div>
          )}
        </div>

        {backupMessage && (
          <div className="text-xs text-[#6B6A65] pt-1">{backupMessage}</div>
        )}
      </section>
    </div>
  );
};
