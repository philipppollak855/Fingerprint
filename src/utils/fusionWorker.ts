import { fuseFingerprintSeries, type FuseSeriesOptions, type FusionInputFrame } from './multiViewFusion';
import type { FusionWorkerMessage } from './fusionClient';

const send = (message: FusionWorkerMessage) => self.postMessage(message);

self.onmessage = ({
  data,
}: MessageEvent<{ frames: FusionInputFrame[]; options: FuseSeriesOptions }>) => {
  try {
    const result = fuseFingerprintSeries(data.frames, {
      ...data.options,
      onProgress: (progress) => send({ type: 'progress', progress }),
    });
    send({ type: 'done', result });
  } catch (error) {
    send({ type: 'error', message: error instanceof Error ? error.message : String(error) });
  }
};
