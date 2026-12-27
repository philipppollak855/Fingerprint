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

test('buildInkPrintInteractionInput includes extracted ridge image, optional original, style reference, and strict fidelity prompt', () => {
  const parts = buildInkPrintInteractionInput({
    extractedImage: { mimeType: 'image/png', base64Data: 'U1VCSkVDVA==' },
    originalImage: { mimeType: 'image/jpeg', base64Data: 'T1JJR0lOQUw=' },
    styleReferenceImage: { mimeType: 'image/jpeg', base64Data: 'UkVGRVJFTkNF' },
  });

  assert.equal(parts.length, 4);
  assert.equal(parts[0].type, 'image');
  if (parts[0].type === 'image') assert.equal(parts[0].data, 'U1VCSkVDVA==');
  assert.equal(parts[1].type, 'image');
  if (parts[1].type === 'image') assert.equal(parts[1].data, 'T1JJR0lOQUw=');
  assert.equal(parts[2].type, 'image');
  if (parts[2].type === 'image') assert.equal(parts[2].data, 'UkVGRVJFTkNF');
  assert.equal(parts[3].type, 'text');
  if (parts[3].type === 'text') {
    assert.match(parts[3].text, /Image 1/i);
    assert.match(parts[3].text, /pure solid/i);
    assert.match(parts[3].text, /DO NOT copy/i);
  }
});

test('buildInkPrintInteractionInput works without optional original photo', () => {
  const parts = buildInkPrintInteractionInput({
    extractedImage: { mimeType: 'image/png', base64Data: 'U1VCSkVDVA==' },
    styleReferenceImage: { mimeType: 'image/jpeg', base64Data: 'UkVGRVJFTkNF' },
  });

  assert.equal(parts.length, 3);
  assert.equal(parts[0].type, 'image');
  assert.equal(parts[1].type, 'image');
  assert.equal(parts[2].type, 'text');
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
