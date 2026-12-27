export interface ParsedDataUrlImage {
  mimeType: string;
  base64Data: string;
}

export interface InkPrintPromptInputParams {
  extractedImage: ParsedDataUrlImage;
  originalImage?: ParsedDataUrlImage | null;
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
 * Keeps the subject person's exact papillary ridge geometry from Image 1 while matching the
 * authentic hand-stamped black stamp-pad ink look of the bundled style reference image.
 */
export function buildInkPrintInteractionInput(
  params: InkPrintPromptInputParams,
): InteractionContentBlock[] {
  const blocks: InteractionContentBlock[] = [
    {
      type: 'image',
      data: params.extractedImage.base64Data,
      mime_type: params.extractedImage.mimeType,
    },
  ];

  let refIndex = 2;
  const hasOriginal = Boolean(params.originalImage?.base64Data);
  if (params.originalImage?.base64Data) {
    blocks.push({
      type: 'image',
      data: params.originalImage.base64Data,
      mime_type: params.originalImage.mimeType,
    });
    refIndex = 3;
  }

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
    'Create a single ultra-authentic, high-contrast black hand-stamped ink-pad fingerprint impression on a pure solid flat white (#FFFFFF) neutral background.',
    '',
    'STRICT ANATOMICAL FIDELITY (MOST IMPORTANT):',
    '- Image 1 is the EXACT papillary ridge pattern of the real person. Preserve the EXACT ridge flow, whorl/loop/arch center, ridge spacing, bifurcations, orientation, and oval fingertip proportions from Image 1.',
    ...(hasOriginal
      ? [
          '- Image 2 is the original macro fingertip photograph for natural outer fingertip contour and skin contact reference only. Remove all skin color, flesh tones, and photo background completely.',
        ]
      : []),
    ...(hasStyleRef
      ? [
          `- Image ${refIndex} is the INK TEXTURE & STYLE REFERENCE ONLY. Match the EXACT visual printing look of Image ${refIndex} — DO NOT copy the fingerprint pattern or whorl shape from Image ${refIndex}.`,
        ]
      : []),
    '',
    'EXACT HAND-STAMPED INK STYLE TO MATCH:',
    '- Strictly monochromatic deep matte black stamp-pad ink (#050505 to #181818) stamped by hand onto pure solid crisp white (#FFFFFF).',
    '- Organic rough, slightly granular black ink edges along every ridge, with tiny natural irregular white sweat-pore dots and micro-breaks along the ink ridges, exactly as when a real human fingertip is pressed onto an ink pad and rolled onto bright white card stock.',
    '- Subtle natural hand-pressure variation: firm rich black ink in the center contact area, tapering naturally near the curved top, sides, and bottom rim into slightly thinner, drier ridges and crisp tiny black ink specks/stipples on pure white (never soft blurry gray fog).',
    '- Pure solid #FFFFFF white background everywhere outside the ink ridges — ZERO paper texture tint, ZERO beige/yellow cast, ZERO gray vignette, ZERO drop shadows, ZERO frames, ZERO borders, ZERO text, ZERO watermarks, and ZERO extra objects.',
    '- Centered vertical portrait composition with generous clean pure-white margin around the entire fingerprint impression.',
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
