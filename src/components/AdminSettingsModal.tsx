import { useEffect, useRef, useState } from 'react';
import {
  Download,
  FileText,
  FolderCog,
  Plus,
  RotateCcw,
  ShieldCheck,
  SlidersHorizontal,
  Trash2,
  X,
} from 'lucide-react';
import type { AdminSettings, StandardAttachment, StyleTemplateId } from '../types';
import { DEFAULT_ARCHIVE_SYNTAX, STYLE_TEMPLATES } from '../types';
import { buildUsbFolderName, formatArchivePreviewPath } from '../utils/caseLogic';
import type { UseAppUpdaterResult } from '../hooks/useAppUpdater';
import { AppUpdateSettingsCard } from './AppUpdateBanner';

interface AdminSettingsModalProps {
  isOpen: boolean;
  settings: AdminSettings;
  updater?: UseAppUpdaterResult;
  onSave: (nextSettings: AdminSettings) => void;
  onClose: () => void;
}

type SettingsTab = 'files' | 'folders' | 'templates' | 'updates';

const PLACEHOLDERS = [
  { token: '{JAHR}', label: 'Jahr (z. B. 2026)' },
  { token: '{NACHNAME}', label: 'Nachname' },
  { token: '{VORNAME}', label: 'Vorname' },
  { token: '{DATUM}', label: 'Datum (JJJJ-MM-TT)' },
  { token: '{FALLNR}', label: 'Eindeutige Fallnummer (z. B. FA-2026-001)' },
];

function readFileAsDataUrl(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result || ''));
    reader.onerror = () => reject(new Error('Datei konnte nicht gelesen werden.'));
    reader.readAsDataURL(file);
  });
}

export function AdminSettingsModal({
  isOpen,
  settings,
  updater,
  onSave,
  onClose,
}: AdminSettingsModalProps) {
  const [activeTab, setActiveTab] = useState<SettingsTab>('files');
  const [draft, setDraft] = useState<AdminSettings>(settings);
  const fileInputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    if (isOpen) {
      setDraft(settings);
    }
  }, [isOpen, settings]);

  useEffect(() => {
    if (!isOpen) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [isOpen, onClose]);

  if (!isOpen) return null;

  const sampleCase = {
    firstName: 'Max',
    lastName: 'Mustermann',
    capturedAt: '2026-12-23',
    caseNumber: 'FA-2026-001',
  };

  async function handleUploadAttachment(files: FileList | null) {
    if (!files || files.length === 0) return;
    const added: StandardAttachment[] = [];
    for (let i = 0; i < files.length; i++) {
      const file = files[i];
      const dataUrl = await readFileAsDataUrl(file);
      added.push({
        id: `att-${Date.now()}-${i}`,
        name: file.name,
        description: 'Eigenes Begleitdokument für USB-Übergabe',
        enabledByDefault: true,
        mimeType: file.type || 'application/octet-stream',
        dataUrl,
        sizeBytes: file.size,
      });
    }
    setDraft((prev) => ({
      ...prev,
      standardAttachments: [...prev.standardAttachments, ...added],
    }));
    if (fileInputRef.current) fileInputRef.current.value = '';
  }

  function handleUpdateAttachment(
    id: string,
    patch: Partial<Pick<StandardAttachment, 'name' | 'description' | 'enabledByDefault'>>,
  ) {
    setDraft((prev) => ({
      ...prev,
      standardAttachments: prev.standardAttachments.map((att) =>
        att.id === id ? { ...att, ...patch } : att,
      ),
    }));
  }

  function handleDeleteAttachment(id: string) {
    setDraft((prev) => ({
      ...prev,
      standardAttachments: prev.standardAttachments.filter((att) => att.id !== id),
    }));
  }

  function handleInsertPlaceholder(token: string) {
    setDraft((prev) => ({
      ...prev,
      archivePathSyntax: prev.archivePathSyntax
        ? `${prev.archivePathSyntax}_${token}`
        : token,
    }));
  }

  function handleTemplateInstructionChange(id: StyleTemplateId, text: string) {
    setDraft((prev) => ({
      ...prev,
      templateInstructions: {
        ...prev.templateInstructions,
        [id]: text,
      },
    }));
  }

  function handleResetInstructions() {
    setDraft((prev) => ({
      ...prev,
      templateInstructions: {
        'classic-white': STYLE_TEMPLATES[0].instruction,
        'engraving-transparent': STYLE_TEMPLATES[1].instruction,
        'memorial-card': STYLE_TEMPLATES[2].instruction,
      },
    }));
  }

  function handleSaveAndClose() {
    onSave(draft);
    onClose();
  }

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-labelledby="admin-settings-title"
      className="fixed inset-0 z-50 flex items-center justify-center bg-[#23221F]/40 p-4 backdrop-blur-[2px]"
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div className="flex max-h-[90vh] w-full max-w-3xl flex-col overflow-hidden rounded-2xl border border-[#E5E0D5] bg-white shadow-xl">
        {/* Header */}
        <div className="flex items-start justify-between border-b border-[#EFEBE2] px-6 py-4">
          <div className="space-y-1">
            <div className="flex items-center gap-2">
              <h2 id="admin-settings-title" className="text-lg font-semibold text-[#23221F]">
                Einstellungen (Admin)
              </h2>
              <span className="inline-flex items-center gap-1 rounded-md border border-[#E4D9C4] bg-[#F7F2E7] px-2 py-0.5 text-[11px] font-medium text-[#7A5D2E]">
                <ShieldCheck className="h-3 w-3" aria-hidden="true" />
                Nur für Administratoren
              </span>
            </div>
            <p className="text-xs text-[#78746B]">
              Verwalten Sie Standard-Dateien für die USB-Übergabe, die Archiv-Ordnerstruktur und
              die hinterlegten Stil-Vorlagen.
            </p>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Einstellungen schließen"
            className="rounded-lg p-1.5 text-[#78746B] hover:bg-[#F3EFE7] hover:text-[#23221F]"
          >
            <X className="h-5 w-5" aria-hidden="true" />
          </button>
        </div>

        {/* Navigation tabs */}
        <div className="border-b border-[#EFEBE2] bg-[#FAF8F4] px-6 pt-3">
          <div role="tablist" aria-label="Einstellungsbereiche" className="flex gap-2">
            <button
              type="button"
              role="tab"
              aria-selected={activeTab === 'files'}
              onClick={() => setActiveTab('files')}
              className={`inline-flex items-center gap-2 border-b-2 px-3 pb-3 text-sm font-medium transition-colors whitespace-nowrap ${
                activeTab === 'files'
                  ? 'border-[#4A6B5D] text-[#23221F]'
                  : 'border-transparent text-[#6E6A61] hover:text-[#23221F]'
              }`}
            >
              <FileText className="h-4 w-4" aria-hidden="true" />
              <span>Standard-Dateien (USB)</span>
            </button>

            <button
              type="button"
              role="tab"
              aria-selected={activeTab === 'folders'}
              onClick={() => setActiveTab('folders')}
              className={`inline-flex items-center gap-2 border-b-2 px-3 pb-3 text-sm font-medium transition-colors whitespace-nowrap ${
                activeTab === 'folders'
                  ? 'border-[#4A6B5D] text-[#23221F]'
                  : 'border-transparent text-[#6E6A61] hover:text-[#23221F]'
              }`}
            >
              <FolderCog className="h-4 w-4" aria-hidden="true" />
              <span>Ordner-Syntax</span>
            </button>

            <button
              type="button"
              role="tab"
              aria-selected={activeTab === 'templates'}
              onClick={() => setActiveTab('templates')}
              className={`inline-flex items-center gap-2 border-b-2 px-3 pb-3 text-sm font-medium transition-colors whitespace-nowrap ${
                activeTab === 'templates'
                  ? 'border-[#4A6B5D] text-[#23221F]'
                  : 'border-transparent text-[#6E6A61] hover:text-[#23221F]'
              }`}
            >
              <SlidersHorizontal className="h-4 w-4" aria-hidden="true" />
              <span>Stil-Vorlagen anpassen</span>
            </button>

            {updater && (
              <button
                type="button"
                role="tab"
                aria-selected={activeTab === 'updates'}
                onClick={() => setActiveTab('updates')}
                className={`inline-flex items-center gap-2 border-b-2 px-3 pb-3 text-sm font-medium transition-colors whitespace-nowrap ${
                  activeTab === 'updates'
                    ? 'border-[#4A6B5D] text-[#23221F]'
                    : 'border-transparent text-[#6E6A61] hover:text-[#23221F]'
                }`}
              >
                <Download className="h-4 w-4" aria-hidden="true" />
                <span>Updates</span>
              </button>
            )}
          </div>
        </div>

        {/* Tab content */}
        <div className="flex-1 overflow-y-auto p-6">
          {/* TAB 1: STANDARD ATTACHMENTS */}
          {activeTab === 'files' && (
            <div className="space-y-4">
              <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
                <div>
                  <h3 className="text-sm font-semibold text-[#23221F]">
                    Begleitdokumente für jeden Kunden-USB-Stick
                  </h3>
                  <p className="text-xs text-[#78746B]">
                    Hochgeladene Dateien werden dauerhaft auf diesem Rechner gespeichert.
                  </p>
                </div>

                <input
                  ref={fileInputRef}
                  type="file"
                  multiple
                  accept=".pdf,.txt,.jpg,.jpeg,.png,.doc,.docx"
                  onChange={(e) => handleUploadAttachment(e.target.files)}
                  className="sr-only"
                />
                <button
                  type="button"
                  onClick={() => fileInputRef.current?.click()}
                  className="inline-flex items-center gap-1.5 rounded-xl border border-[#4A6B5D]/35 bg-[#EDF3F0] px-3.5 py-2 text-xs font-medium text-[#2B493C] hover:bg-[#E1ECE6] whitespace-nowrap"
                >
                  <Plus className="h-3.5 w-3.5" aria-hidden="true" />
                  <span>Datei hinzufügen</span>
                </button>
              </div>

              {draft.standardAttachments.length === 0 ? (
                <div className="rounded-xl border border-dashed border-[#DFD9CC] bg-[#FAF8F4] py-8 text-center text-sm text-[#78746B]">
                  Noch keine Standard-Dateien hinterlegt.
                </div>
              ) : (
                <div className="space-y-3">
                  {draft.standardAttachments.map((att) => (
                    <div
                      key={att.id}
                      className="rounded-xl border border-[#E5E0D5] bg-[#FCFBF9] p-4 space-y-3"
                    >
                      <div className="flex flex-col gap-3 sm:flex-row sm:items-center">
                        <div className="flex-1 space-y-2">
                          <label className="block">
                            <span className="text-[11px] font-medium text-[#78746B]">
                              Dateiname auf dem USB-Stick
                            </span>
                            <input
                              type="text"
                              value={att.name}
                              onChange={(e) =>
                                handleUpdateAttachment(att.id, { name: e.target.value })
                              }
                              className="mt-0.5 w-full rounded-lg border border-[#DDD7CA] bg-white px-3 py-1.5 font-mono text-xs text-[#23221F] focus:border-[#4A6B5D] focus:outline-none"
                            />
                          </label>
                          <label className="block">
                            <span className="text-[11px] font-medium text-[#78746B]">
                              Kurzbeschreibung für das Büroteam
                            </span>
                            <input
                              type="text"
                              value={att.description}
                              onChange={(e) =>
                                handleUpdateAttachment(att.id, { description: e.target.value })
                              }
                              className="mt-0.5 w-full rounded-lg border border-[#DDD7CA] bg-white px-3 py-1.5 text-xs text-[#23221F] focus:border-[#4A6B5D] focus:outline-none"
                            />
                          </label>
                        </div>

                        <div className="flex items-center justify-between gap-4 sm:flex-col sm:items-end">
                          <label className="inline-flex cursor-pointer items-center gap-2 text-xs font-medium text-[#23221F]">
                            <input
                              type="checkbox"
                              checked={att.enabledByDefault}
                              onChange={(e) =>
                                handleUpdateAttachment(att.id, {
                                  enabledByDefault: e.target.checked,
                                })
                              }
                              className="h-4 w-4 rounded accent-[#4A6B5D]"
                            />
                            <span>Standardmäßig aktiv</span>
                          </label>

                          <button
                            type="button"
                            onClick={() => handleDeleteAttachment(att.id)}
                            aria-label={`${att.name} löschen`}
                            className="inline-flex items-center gap-1 rounded-lg px-2.5 py-1.5 text-xs text-[#9B2C2C] hover:bg-[#FDF2F2]"
                          >
                            <Trash2 className="h-3.5 w-3.5" aria-hidden="true" />
                            <span>Entfernen</span>
                          </button>
                        </div>
                      </div>
                    </div>
                  ))}
                </div>
              )}
            </div>
          )}

          {/* TAB 2: FOLDER SYNTAX */}
          {activeTab === 'folders' && (
            <div className="space-y-5">
              <div className="space-y-2">
                <label
                  htmlFor="archive-syntax-input"
                  className="block text-sm font-semibold text-[#23221F]"
                >
                  Ordner-Syntax für das Firmenarchiv
                </label>
                <input
                  id="archive-syntax-input"
                  type="text"
                  value={draft.archivePathSyntax}
                  onChange={(e) =>
                    setDraft((prev) => ({ ...prev, archivePathSyntax: e.target.value }))
                  }
                  className="w-full rounded-xl border border-[#DFD9CC] bg-white px-3.5 py-2.5 font-mono text-sm text-[#23221F] focus:border-[#4A6B5D] focus:outline-none"
                />

                <div className="flex flex-wrap items-center gap-2 pt-1">
                  <span className="text-xs text-[#78746B]">Platzhalter einfügen:</span>
                  {PLACEHOLDERS.map((p) => (
                    <button
                      key={p.token}
                      type="button"
                      onClick={() => handleInsertPlaceholder(p.token)}
                      className="rounded-lg border border-[#DCD6C9] bg-[#FAF8F4] px-2.5 py-1 font-mono text-xs text-[#3A3833] hover:bg-[#EFEBE2]"
                      title={p.label}
                    >
                      + {p.token}
                    </button>
                  ))}
                  <button
                    type="button"
                    onClick={() =>
                      setDraft((prev) => ({
                        ...prev,
                        archivePathSyntax: DEFAULT_ARCHIVE_SYNTAX,
                      }))
                    }
                    className="ml-auto inline-flex items-center gap-1 text-xs font-medium text-[#5F5C55] hover:text-[#23221F]"
                  >
                    <RotateCcw className="h-3.5 w-3.5" aria-hidden="true" />
                    <span>Standard</span>
                  </button>
                </div>
              </div>

              <div className="space-y-2">
                <label
                  htmlFor="usb-prefix-input"
                  className="block text-sm font-semibold text-[#23221F]"
                >
                  Ordner-Präfix auf dem Kunden-USB-Stick
                </label>
                <input
                  id="usb-prefix-input"
                  type="text"
                  value={draft.usbFolderPrefix}
                  onChange={(e) =>
                    setDraft((prev) => ({ ...prev, usbFolderPrefix: e.target.value }))
                  }
                  className="w-full max-w-sm rounded-xl border border-[#DFD9CC] bg-white px-3.5 py-2 font-mono text-sm text-[#23221F] focus:border-[#4A6B5D] focus:outline-none"
                />
              </div>

              {/* Live preview */}
              <div className="rounded-xl border border-[#E5E0D5] bg-[#FAF8F4] p-4 space-y-3">
                <h4 className="text-xs font-semibold text-[#5F5C55]">
                  Live-Vorschau (Beispiel: Max Mustermann, 23.12.2026)
                </h4>
                <div>
                  <p className="text-[11px] text-[#78746B]">Firmenarchiv:</p>
                  <p className="mt-0.5 break-all font-mono text-xs font-medium text-[#23221F]">
                    {formatArchivePreviewPath(draft.archivePathSyntax, sampleCase, '2026-12-23')}
                    <span className="text-[#6E6A61]"> (mit 01_Original & 02_Fertig)</span>
                  </p>
                </div>
                <div>
                  <p className="text-[11px] text-[#78746B]">Kunden-USB-Stick:</p>
                  <p className="mt-0.5 break-all font-mono text-xs font-medium text-[#23221F]">
                    USB-Stick / {buildUsbFolderName(sampleCase, draft.usbFolderPrefix)} /
                  </p>
                </div>
                <p className="border-t border-[#EAE4D8] pt-2.5 text-[11px] leading-relaxed text-[#5F5C55]">
                  <strong className="font-semibold text-[#233E33]">Schutz bei Namensgleichheit:</strong>{' '}
                  Jeder Fall erhält automatisch seine eindeutige Fallnummer im Ordnernamen. Existiert
                  auf dem Laufwerk bereits ein gleichnamiger Ordner eines anderen Falls, wird
                  automatisch ein eigener Ordner (<span className="font-mono">_2</span>,{' '}
                  <span className="font-mono">_3</span>, …) angelegt – es wird niemals zusammengefasst
                  oder überschrieben.
                </p>
              </div>
            </div>
          )}

          {/* TAB 3: TEMPLATE INSTRUCTIONS */}
          {activeTab === 'templates' && (
            <div className="space-y-5">
              <div className="flex flex-col gap-2 sm:flex-row sm:items-center sm:justify-between">
                <div>
                  <h3 className="text-sm font-semibold text-[#23221F]">
                    Hinterlegte Freistellungs-Anweisungen der 3 Stil-Vorlagen
                  </h3>
                  <p className="text-xs text-[#78746B]">
                    Für das Büroteam bleiben diese Anweisungen unsichtbar – es wählt nur die
                    Kacheln aus.
                  </p>
                </div>
                <button
                  type="button"
                  onClick={handleResetInstructions}
                  className="inline-flex items-center gap-1.5 self-start rounded-lg border border-[#DCD6C9] bg-white px-3 py-1.5 text-xs font-medium text-[#46443F] hover:bg-[#F3EFE7] whitespace-nowrap"
                >
                  <RotateCcw className="h-3.5 w-3.5" aria-hidden="true" />
                  <span>Standard wiederherstellen</span>
                </button>
              </div>

              <div className="space-y-4">
                {STYLE_TEMPLATES.map((tpl) => (
                  <div
                    key={tpl.id}
                    className="rounded-xl border border-[#E5E0D5] bg-[#FCFBF9] p-4 space-y-2"
                  >
                    <label
                      htmlFor={`tpl-inst-${tpl.id}`}
                      className="block text-sm font-semibold text-[#23221F]"
                    >
                      {tpl.title}
                    </label>
                    <textarea
                      id={`tpl-inst-${tpl.id}`}
                      rows={3}
                      value={draft.templateInstructions[tpl.id]}
                      onChange={(e) => handleTemplateInstructionChange(tpl.id, e.target.value)}
                      className="w-full rounded-lg border border-[#DDD7CA] bg-white p-3 text-xs leading-relaxed text-[#23221F] focus:border-[#4A6B5D] focus:outline-none"
                    />
                  </div>
                ))}
              </div>
            </div>
          )}

          {/* TAB 4: APP UPDATES */}
          {activeTab === 'updates' && updater && (
            <div className="space-y-4">
              <AppUpdateSettingsCard updater={updater} />
            </div>
          )}
        </div>

        {/* Footer */}
        <div className="flex items-center justify-end gap-3 border-t border-[#EFEBE2] bg-[#FAF8F4] px-6 py-4">
          <button
            type="button"
            onClick={onClose}
            className="rounded-xl border border-[#DFD9CC] bg-white px-4 py-2 text-sm font-medium text-[#46443F] hover:bg-[#F3EFE7]"
          >
            Abbrechen
          </button>
          <button
            type="button"
            onClick={handleSaveAndClose}
            className="rounded-xl bg-[#4A6B5D] px-5 py-2 text-sm font-medium text-white shadow-xs transition-colors hover:bg-[#3B574B]"
          >
            Einstellungen speichern
          </button>
        </div>
      </div>
    </div>
  );
}
