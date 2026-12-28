export type CaseStatus = 'neu' | 'in_bearbeitung' | 'bereit' | 'erledigt';

export type CaseFilterTab = 'alle' | 'neu' | 'in_bearbeitung' | 'erledigt' | 'archiv';

export type SortOrder = 'name' | 'date';

export type WorkflowStep = 1 | 2 | 3;

export type StyleTemplateId =
  | 'classic-white'
  | 'engraving-transparent'
  | 'ink-handprint'
  | 'memorial-card';

export type TeamRole = 'none' | 'leader' | 'member';

export interface UserProfile {
  uid: string;
  userCode: string; // e.g. AT-7K3M-92QX
  displayName: string;
  email: string;
  teamId: string; // empty string when solo
  teamRole: TeamRole;
  createdAt?: string;
  updatedAt?: string;
}

export interface UserDirectoryEntry {
  uid: string;
  userCode: string;
  displayName: string;
}

export interface TeamDirectoryEntry {
  teamId: string;
  teamCode: string;
  teamName: string;
  leaderUid: string;
}

export interface TeamInfo {
  id: string;
  name: string;
  teamCode?: string; // Shareable Team-ID e.g. TM-7K3M-92QX
  leaderUid: string;
  leaderCode: string;
  leaderName: string;
  createdAt?: string;
  updatedAt?: string;
}

export interface TeamMember {
  uid: string;
  userCode: string;
  displayName: string;
  role: 'leader' | 'member';
  joinedViaCode?: string;
  joinedAt?: string;
  updatedAt?: string;
}

export type TeamInviteStatus = 'pending' | 'accepted' | 'declined' | 'cancelled';

export interface TeamInvite {
  id: string;
  teamId: string;
  teamName: string;
  invitedByUid: string;
  invitedByName: string;
  invitedByCode: string;
  targetUid: string;
  targetCode: string;
  targetName: string;
  status: TeamInviteStatus;
  createdAt?: string;
  updatedAt?: string;
}

export type ViewerMode = 'split' | 'overlay' | 'result';

export type QualityRating = 'Sehr scharf' | 'Gut geeignet' | 'Prüfen empfohlen';

export interface FineTuneSettings {
  /** 0 to 100, default 50 (higher = stronger/darker lines) */
  contrast: number;
  /** 0 to 100, default 50 (higher = brighter/cleaner background) */
  brightness: number;
  /** 0 to 100, default 20 (soft edge vignette / feathering) */
  edgeSoftness: number;
}

export interface FingertipMaskRect {
  cx: number;
  cy: number;
  rx: number;
  ry: number;
  angleDeg: number;
}

export type MemorialCardPrintSource = 'auto' | 'ai-ink' | 'vector';
export type MemorialCardBackground = 'auto' | 'white' | 'ivory';

export interface MemorialCardText {
  /** Optional header line above the fingerprint (e.g. "In stiller Trauer") */
  topLine?: string;
  /** Main title / name (undefined = auto case full name; "" = explicitly hidden) */
  title?: string;
  /** Subtitle below the name (e.g. "* 14.03.1942  † 18.12.2026" or "In liebevoller Erinnerung") */
  subtitle?: string;
  /** Optional second subtitle / quote / dedication below subtitle (wraps cleanly up to 2 lines) */
  footerLine?: string;
  /** Fingerprint size on the memorial card in percent (60..180, default 100) */
  printScale?: number;
  /** Fingerprint rotation on the memorial card in degrees (-180..180, default 0) */
  printRotationDeg?: number;
  /** Which fingerprint artwork to place on the card (default 'auto': uses AI ink print whenever available) */
  printSource?: MemorialCardPrintSource;
  /** Card paper color (default 'auto': crisp pure white when AI ink print is active, warm ivory otherwise) */
  cardBackground?: MemorialCardBackground;
}

export interface FingerprintPhoto {
  id: string;
  label: string; // e.g. "Daumen rechts", "Zeigefinger rechts"
  capturedAt: string; // ISO date YYYY-MM-DD
  quality: QualityRating;
  originalDataUrl: string;
  selectedForProcessing: boolean;
  /** Optional normalized fingertip ellipse detected by AI Vision or auto-segmentation */
  fingertipMask?: FingertipMaskRect;
  /** Optional calm German analysis hint from automatic extraction */
  aiQualityNote?: string;
  /** Base output from AI or local extraction (before fine-tune sliders) */
  processedBaseDataUrl?: string;
  processedMode?: 'ai' | 'local';
  /** Active preview template */
  templateId?: StyleTemplateId;
  /** Multiple selected templates to render & export together (1..3) */
  selectedTemplates?: StyleTemplateId[];
  /** Optional custom text lines for the decorative memorial card */
  cardText?: MemorialCardText;
  fineTune: FineTuneSettings;
  /** Final rendered output (with fine-tune & template applied) */
  finalPreviewDataUrl?: string;
  /** Pure white JPG data URL for USB/Archive export */
  exportJpgDataUrl?: string;
  /** High-res transparent RGBA PNG data URL for engraving/jewelry */
  exportTransparentPngDataUrl?: string;
  /** High-res vector SVG data URL for laser engraving, goldsmiths & print */
  exportSvgDataUrl?: string;
  /** High-res realistic hand-taken ink-pad fingerprint JPG on neutral white ground */
  exportInkJpgDataUrl?: string;
  /** AI-generated hand-stamped black ink-pad impression modeled after the reference image */
  aiInkPrintDataUrl?: string;
  /** Memorial card PNG data URL (if memorial-card chosen) */
  exportCardPngDataUrl?: string;
  approvedForHandover?: boolean;
}

export interface CaseItem {
  id: string;
  caseNumber: string; // e.g. FA-2026-001
  firstName: string;
  lastName: string;
  capturedAt: string; // ISO date YYYY-MM-DD
  status: CaseStatus;
  photos: FingerprintPhoto[];
  handoverCompletedAt?: string;
  usbSaved?: boolean;
  archiveSaved?: boolean;
  archived?: boolean;
  notes?: string;
  /** Cloud ownership & optional team sharing metadata */
  ownerId?: string;
  ownerCode?: string;
  ownerName?: string;
  teamId?: string;
}

export interface StandardAttachment {
  id: string;
  name: string; // Display & filename e.g. "Dankesschreiben.pdf"
  description: string;
  enabledByDefault: boolean;
  mimeType: string;
  /** Data URL (e.g. data:application/pdf;base64,...) */
  dataUrl: string;
  sizeBytes: number;
}

export interface TemplateConfig {
  id: StyleTemplateId;
  title: string;
  subtitle: string;
  outputHint: string;
  instruction: string;
}

export interface AdminSettings {
  archiveBasePath?: string; // Global company archive root folder e.g. "Z:\\Firmenarchiv\\Fingerabdruecke"
  archivePathSyntax: string; // e.g. "{JAHR}/{NACHNAME}_{VORNAME}_{DATUM}"
  usbFolderPrefix: string; // Legacy prefix retained for compatibility
  standardAttachments: StandardAttachment[];
  templateInstructions: Record<StyleTemplateId, string>;
}

export const DEFAULT_FINE_TUNE: FineTuneSettings = {
  contrast: 55,
  brightness: 52,
  edgeSoftness: 18,
};

export const STATUS_LABELS: Record<CaseStatus, string> = {
  neu: 'Neu',
  in_bearbeitung: 'In Bearbeitung',
  bereit: 'Bereit zur Übergabe',
  erledigt: 'Erledigt',
};

export const STYLE_TEMPLATES: TemplateConfig[] = [
  {
    id: 'classic-white',
    title: 'Klassisch Reinweiß',
    subtitle: 'Tiefschwarze, klare Linien auf reinweißem Hintergrund',
    outputHint: 'Speichert als Bild (JPG) und freigestellte Datei (PNG)',
    instruction:
      'Extrahiere den Fingerabdruck aus diesem Foto auf einen absolut reinweißen Hintergrund (#FFFFFF) mit tiefschwarzen, gestochen scharfen Linien. Bewahre die exakte Anatomie, jeden Wirbel, jede Gabelung und den exakten Verlauf aller Papillarlinien zu 100 % unverändert. Entferne ausschließlich Hintergrund, Hautrötungen, Schatten und grobe Verunreinigungen. Erfinde keine neuen Linien.',
  },
  {
    id: 'engraving-transparent',
    title: 'Gravur & Schmuck (Transparent)',
    subtitle: 'Hochkontrast-Linien sauber freigestellt ohne Hintergrund',
    outputHint: 'Ideal für Goldschmiede, Anhänger und Lasergravur',
    instruction:
      'Stelle die Papillarlinien dieses Fingerabdrucks als hochkontrastige, tiefschwarze Linien vollständig ohne Hintergrund frei (für Schmuck- und Lasergravur). Bewahre die exakte Anatomie, jeden Wirbel, jede Gabelung und den exakten Verlauf aller Papillarlinien zu 100 % unverändert. Entferne ausschließlich Hintergrund, Hauttöne, Schatten und Verunreinigungen. Erfinde keine neuen Linien.',
  },
  {
    id: 'ink-handprint',
    title: 'Tintenabdruck',
    subtitle: 'KI-Stempelabdruck nach Vorbild auf reinweißem Grund',
    outputHint: 'KI-gestalteter Handabdruck mit feiner Körnung – Bilddatei (JPG/PNG)',
    instruction:
      'Erstelle per KI einen realistischen, tiefschwarzen Stempelabdruck wie per Hand nach dem hinterlegten Vorbild auf reinweißem neutralem Grund (#FFFFFF). Bewahre die exakte Anatomie, jeden Wirbel, jede Gabelung und den exakten Verlauf aller Papillarlinien des Originals unverändert.',
  },
  {
    id: 'memorial-card',
    title: 'Edle Erinnerungskarte',
    subtitle: 'Sanfter warmer Hintergrund mit feinem Rahmen und Namenszug',
    outputHint: 'Druckfertige Karte inkl. klassischer Einzeldateien',
    instruction:
      'Bereite den Fingerabdruck aus diesem Foto als tiefschwarze, klare Linien auf reinweißem Hintergrund für eine edle Erinnerungskarte auf. Bewahre die exakte Anatomie, jeden Wirbel, jede Gabelung und den exakten Verlauf aller Papillarlinien zu 100 % unverändert. Entferne ausschließlich Hintergrund, Hautrötungen, Schatten und Verunreinigungen. Erfinde keine neuen Linien.',
  },
];

export const DEFAULT_ARCHIVE_SYNTAX = '{JAHR}/{NACHNAME}_{VORNAME}_{DATUM}_{FALLNR}';
