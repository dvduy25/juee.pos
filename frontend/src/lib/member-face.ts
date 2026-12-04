import type { Human } from '@vladmandic/human';

type FaceComparison = 'match' | 'mismatch' | 'invalid-reference' | 'no-face' | 'multiple-faces';
export const faceFrameMessages = {
  'no-face': 'Chưa thấy rõ khuôn mặt. Hãy nhìn thẳng vào camera và thử ở nơi đủ sáng.',
  'multiple-faces': 'Có nhiều khuôn mặt trong khung. Hãy để một người đứng trước camera.',
} as const;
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
function scanFaces<T>(run: (detector: Human) => Promise<T>): Promise<T> {
  const scan = previousScan.then(async () => {
    const detector = await loadFaceEngine();
    try {
      return await run(detector);
    } finally {
      detector.result.face.length = 0;
    }
  });
  previousScan = scan.catch(() => undefined);
  return scan;
}

async function describeFace(detector: Human, frame: HTMLCanvasElement) {
  const { face, error } = await detector.detect(frame);
  if (error) throw new Error(error);
  if (face.length > 1) return { status: 'multiple-faces' } as const;
  const embedding = face[0]?.embedding;
  return embedding?.length ? { status: 'valid', embedding } as const : { status: 'no-face' } as const;
}

export function scanMemberFace(frame: HTMLCanvasElement) {
  return scanFaces(async detector => (await describeFace(detector, frame)).status);
}

export function memberFaceTemplate(frame: HTMLCanvasElement) {
  return scanFaces(async detector => {
    const face = await describeFace(detector, frame);
    return face.status === 'valid' ? face.embedding : undefined;
  });
}

export function identifyMemberFace<T extends { embedding: number[] }>(frame: HTMLCanvasElement, profiles: readonly T[]) {
  return scanFaces(async detector => {
    const face = await describeFace(detector, frame);
    if (face.status !== 'valid') return;
    let best: T | undefined;
    let top = 0;
    let runnerUp = 0;
    for (const profile of profiles) {
      const similarity = detector.match.similarity(face.embedding, profile.embedding);
      if (similarity > top) {
        best = profile;
        runnerUp = top;
        top = similarity;
      } else if (similarity > runnerUp) runnerUp = similarity;
    }
    // Unattended check-in requires a strong match separated from the next candidate.
    if (top >= 0.74 && top - runnerUp >= 0.07) return best;
  });
}

export function compareMemberFace(reference: HTMLCanvasElement, frame: HTMLCanvasElement): Promise<FaceComparison> {
  return scanFaces(async detector => {
    const enrolled = await describeFace(detector, reference);
    if (enrolled.status !== 'valid') return 'invalid-reference';
    const captured = await describeFace(detector, frame);
    if (captured.status !== 'valid') return captured.status;
    return detector.match.similarity(enrolled.embedding, captured.embedding) >= minimumSimilarity ? 'match' : 'mismatch';
  });
}
