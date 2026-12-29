export interface ParsedDataUrlImage {
  mimeType: string;
  base64Data: string;
}

export interface InkPrintPromptInputParams {
  /** Clean black-on-white rasterized SVG vector ridge lines of the person's fingerprint (Image 1) */
  svgLinesImage: ParsedDataUrlImage;
  /** User's hand-stamped ink reference photo (Image 2 — ink texture & style reference ONLY) */
  styleReferenceImage?: ParsedDataUrlImage | null;
  customInstruction?: string;
}

export type InteractionContentBlock =
  | {
      type: 'image';
      data: string;
      mime_type: string;
    }
  | {
      type: 'text';
      text: string;
    };

export interface InteractionOutputLike {
  output_image?: {
    data?: string;
    mime_type?: string;
  };
  outputs?: Array<{
    type?: string;
    data?: string;
    mime_type?: string;
  }>;
  steps?: Array<{
    type?: string;
    content?: Array<{
      type?: string;
      data?: string;
      mime_type?: string;
    }>;
  }>;
}

export function parseBase64ImageDataUrl(raw: unknown): ParsedDataUrlImage | null {
  if (typeof raw !== 'string') return null;
  const trimmed = raw.trim();
  const match = /^data:(image\/(?:png|jpeg|jpg|webp));base64,([A-Za-z0-9+/=\s]+)$/i.exec(trimmed);
  if (!match) return null;
  const rawMime = match[1].toLowerCase();
  const mimeType = rawMime === 'image/jpg' ? 'image/jpeg' : rawMime;
  const base64Data = match[2].replace(/\s+/g, '');
  if (!base64Data) return null;
  return { mimeType, base64Data };
}

/**
 * Builds the multimodal input array for `gemini-nano-banana-3` via `ai.interactions.create`.
 * Sends ONLY:
 *  - Image 1: Clean black-on-white SVG vector ridge lines of the actual person's fingerprint
 *  - Image 2: The user's authentic hand-stamped ink-pad reference image (texture/style ONLY)
 * Never includes the raw skin photograph so the output strictly follows the SVG vector geometry
 * while matching the user's exact hand-stamped black stamp-pad ink aesthetic.
 */
export function buildInkPrintInteractionInput(
  params: InkPrintPromptInputParams,
): InteractionContentBlock[] {
  const blocks: InteractionContentBlock[] = [
    {
      type: 'image',
      data: params.svgLinesImage.base64Data,
      mime_type: params.svgLinesImage.mimeType,
    },
  ];

  const hasStyleRef = Boolean(params.styleReferenceImage?.base64Data);
  if (params.styleReferenceImage?.base64Data) {
    blocks.push({
      type: 'image',
      data: params.styleReferenceImage.base64Data,
      mime_type: params.styleReferenceImage.mimeType,
    });
  }

  const extraNote = (params.customInstruction || '').trim().slice(0, 600);

  const promptLines = [
    'Transform the clean black vector SVG fingerprint lines in Image 1 into a single ultra-authentic, high-contrast black hand-stamped ink-pad fingerprint impression on a pure solid flat white (#FFFFFF) background.',
    '',
    'ROLE OF EACH INPUT IMAGE (STRICT — DO NOT VIOLATE):',
    '- Image 1 is the EXACT SVG vector line blueprint of the real person\'s fingerprint. You MUST trace and preserve EVERY ridge path, whorl/loop/arch core, ridge spacing, bifurcation, curve direction, and outer oval fingertip silhouette from Image 1 with 1:1 anatomical fidelity. Do NOT invent a new pattern and do NOT alter the fingerprint shape.',
    '- STRICT AUTHENTICITY FOR WEAK OR FADED ZONES: Wherever Image 1 has blank white gaps, worn/faded areas, or natural crease interruptions with no black lines, keep those spots naturally light or blank (like real uneven hand-stamping pressure). NEVER invent, hallucinate, or draw synthetic fingerprint ridges into blank areas.',
    ...(hasStyleRef
      ? [
          '- Image 2 is the INK MATERIAL & STAMPING TEXTURE REFERENCE ONLY. Match the exact visual ink-pad printing texture, black ink roughness, sweat-pore micro-dots, and dry edge stippling of Image 2 — NEVER copy the fingerprint pattern, whorl, or outline from Image 2.',
        ]
      : []),
    '',
    'EXACT HAND-STAMPED INK STYLE TO APPLY TO ALL OF IMAGE 1\'S SVG LINES (CENTER TO EDGE):',
    '- Do NOT leave smooth, crisp, or digitally uniform black vector edges anywhere — not even in the center! Transform EVERY SINGLE ridge line across the entire fingerprint (center whorl/loop, middle zone, and outer rim) from smooth vector strokes into heavily textured, tactile hand-stamped black stamp-pad ink (#050505 to #181818) matching Image 2.',
    '- Add pronounced rough, jagged, organic ink-pad grain along BOTH edges of every black ridge line, plus abundant tiny irregular white sweat-pore pinholes, microscopic white breaks, and uneven ink pooling INSIDE every dark ridge band (just like Image 2, where every ridge is visibly mottled with tiny white pores and granular ink texture).',
    '- Apply authentic hand-stamped pressure variation across the whole print: rich saturated granular black ink with distinct white sweat pores through the main contact area, slightly lighter dry-ink stippling in micro-patches across the interior, and crisp dry-ink stippled breakup along the outer oval rim onto pure white (never blurry gray airbrush or soft fog).',
    '- 100% pure solid flat #FFFFFF white background everywhere outside the black ink marks — ZERO paper tint, ZERO beige/yellow color cast, ZERO gray vignette, ZERO drop shadows, ZERO borders, ZERO text, ZERO watermarks, and ZERO extra elements.',
    '- Keep the fingerprint centered in vertical 3:4 portrait framing with generous clean pure-white margin around all sides.',
    ...(extraNote ? ['', `Additional user preference: ${extraNote}`] : []),
  ];

  blocks.push({
    type: 'text',
    text: promptLines.join('\n'),
  });

  return blocks;
}

export function extractGeneratedImageFromInteraction(
  interaction: InteractionOutputLike | null | undefined,
): string | null {
  if (!interaction) return null;
  const direct = interaction.output_image;
  if (direct?.data) {
    const mime = direct.mime_type || 'image/png';
    return `data:${mime};base64,${direct.data}`;
  }
  for (const out of interaction.outputs ?? []) {
    if (out?.type === 'image' && out.data) {
      const mime = out.mime_type || 'image/png';
      return `data:${mime};base64,${out.data}`;
    }
  }
  for (const step of interaction.steps ?? []) {
    if (step?.type === 'model_output') {
      for (const block of step.content ?? []) {
        if (block?.type === 'image' && block.data) {
          const mime = block.mime_type || 'image/png';
          return `data:${mime};base64,${block.data}`;
        }
      }
    }
  }
  return null;
}
