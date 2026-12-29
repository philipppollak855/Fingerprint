import test from 'node:test';
import assert from 'node:assert/strict';
import {
  buildInkPrintInteractionInput,
  extractGeneratedImageFromInteraction,
  parseBase64ImageDataUrl,
} from './inkPrintPrompt';

test('parseBase64ImageDataUrl parses valid PNG and JPEG data URLs and rejects invalid input', () => {
  const png = parseBase64ImageDataUrl('data:image/png;base64,iVBORw0KGgo=');
  assert.deepEqual(png, { mimeType: 'image/png', base64Data: 'iVBORw0KGgo=' });

  const jpg = parseBase64ImageDataUrl('data:image/jpg;base64,/9j/4AAQ=');
  assert.deepEqual(jpg, { mimeType: 'image/jpeg', base64Data: '/9j/4AAQ=' });

  assert.equal(parseBase64ImageDataUrl('https://example.com/a.png'), null);
  assert.equal(parseBase64ImageDataUrl('data:text/plain;base64,SGVsbG8='), null);
  assert.equal(parseBase64ImageDataUrl(''), null);
});

test('buildInkPrintInteractionInput sends ONLY Image 1 (SVG vector lines) + Image 2 (style reference) and strict SVG fidelity prompt', () => {
  const parts = buildInkPrintInteractionInput({
    svgLinesImage: { mimeType: 'image/png', base64Data: 'U1ZHTElORVM=' },
    styleReferenceImage: { mimeType: 'image/jpeg', base64Data: 'UkVGRVJFTkNF' },
  });

  assert.equal(parts.length, 3);
  assert.equal(parts[0].type, 'image');
  if (parts[0].type === 'image') assert.equal(parts[0].data, 'U1ZHTElORVM=');
  assert.equal(parts[1].type, 'image');
  if (parts[1].type === 'image') assert.equal(parts[1].data, 'UkVGRVJFTkNF');
  assert.equal(parts[2].type, 'text');
  if (parts[2].type === 'text') {
    assert.match(parts[2].text, /Image 1/i);
    assert.match(parts[2].text, /SVG/i);
    assert.match(parts[2].text, /pure solid/i);
    assert.match(parts[2].text, /NEVER copy/i);
    assert.match(parts[2].text, /NEVER invent, hallucinate/i);
  }
});

test('buildInkPrintInteractionInput works when optional style reference is absent', () => {
  const parts = buildInkPrintInteractionInput({
    svgLinesImage: { mimeType: 'image/png', base64Data: 'U1ZHTElORVM=' },
    styleReferenceImage: null,
    customInstruction: 'etwas trockenere Tinte am Rand',
  });

  assert.equal(parts.length, 2);
  assert.equal(parts[0].type, 'image');
  assert.equal(parts[1].type, 'text');
  if (parts[1].type === 'text') {
    assert.match(parts[1].text, /trockenere Tinte/);
  }
});

test('extractGeneratedImageFromInteraction extracts image from output_image, outputs, and steps', () => {
  assert.equal(
    extractGeneratedImageFromInteraction({
      output_image: { data: 'QUJDREVGRw==', mime_type: 'image/png' },
    }),
    'data:image/png;base64,QUJDREVGRw==',
  );

  assert.equal(
    extractGeneratedImageFromInteraction({
      outputs: [{ type: 'image', data: 'WFlZMTIz', mime_type: 'image/jpeg' }],
    }),
    'data:image/jpeg;base64,WFlZMTIz',
  );

  assert.equal(
    extractGeneratedImageFromInteraction({
      steps: [
        {
          type: 'model_output',
          content: [{ type: 'image', data: 'U1RFUElNRw==', mime_type: 'image/png' }],
        },
      ],
    }),
    'data:image/png;base64,U1RFUElNRw==',
  );

  assert.equal(extractGeneratedImageFromInteraction({ outputs: [] }), null);
});
