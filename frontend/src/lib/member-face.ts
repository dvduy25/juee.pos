import type { Human } from '@vladmandic/human';

type FaceComparison = 'match' | 'mismatch' | 'invalid-reference' | 'no-face' | 'multiple-faces';
const minimumSimilarity = 0.6;
let engine: Promise<Human> | undefined;

function loadFaceEngine() {
  const moduleUrl = '/face-models/human.mjs';
  const browserModule: () => Promise<typeof import('@vladmandic/human')> = () => import(/* webpackIgnore: true */ moduleUrl);
  engine ??= browserModule().then(async ({ Human }) => {
    const detector = new Human({
      backend: 'cpu',
      modelBasePath: new URL('/face-models/models/', window.location.origin).href,
      cacheModels: false,
      cacheSensitivity: 0,
      filter: { enabled: false, return: false },
      face: {
        enabled: true,
        detector: { maxDetected: 2, rotation: true, minConfidence: 0.5 },
        mesh: { enabled: true, keepInvalid: true },
        description: { enabled: true },
        iris: { enabled: false },
        emotion: { enabled: false },
      },
      body: { enabled: false },
      hand: { enabled: false },
      gesture: { enabled: false },
    });
    await detector.load();
    if (detector.models.stats().numLoadedModels !== 3) throw new Error('Unable to load face check-in models');
    return detector;
  }).catch(error => { engine = undefined; throw error; });
  return engine;
}

export function captureMemberFace(source: HTMLImageElement | HTMLVideoElement) {
  const width = source instanceof HTMLVideoElement ? source.videoWidth : source.naturalWidth;
  const height = source instanceof HTMLVideoElement ? source.videoHeight : source.naturalHeight;
  if (!width || !height) return;
  const frame = document.createElement('canvas');
  const scale = Math.min(1, 640 / Math.max(width, height));
  frame.width = Math.max(1, Math.round(width * scale));
  frame.height = Math.max(1, Math.round(height * scale));
  const context = frame.getContext('2d');
  if (!context) return;
  context.drawImage(source, 0, 0, frame.width, frame.height);
  return frame;
}

let previousScan: Promise<unknown> = Promise.resolve();
export function compareMemberFace(reference: HTMLCanvasElement, frame: HTMLCanvasElement): Promise<FaceComparison> {
  const compare = previousScan.then(async () => {
    const detector = await loadFaceEngine();
    try {
      const enrolled = await detector.detect(reference);
      if (enrolled.error) throw new Error(enrolled.error);
      const embedding = enrolled.face[0]?.embedding;
      if (enrolled.face.length !== 1 || !embedding?.length) return 'invalid-reference';
      const captured = await detector.detect(frame);
      if (captured.error) throw new Error(captured.error);
      if (captured.face.length > 1) return 'multiple-faces';
      const scanned = captured.face[0]?.embedding;
      if (!scanned?.length) return 'no-face';
      return detector.match.similarity(embedding, scanned) >= minimumSimilarity ? 'match' : 'mismatch';
    } finally {
      detector.result.face.length = 0;
    }
  });
  previousScan = compare.catch(() => undefined);
  return compare;
}
