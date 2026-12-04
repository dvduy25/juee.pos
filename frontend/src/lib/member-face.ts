import type { Human } from '@vladmandic/human';

type FaceComparison = 'match' | 'mismatch' | 'invalid-reference' | 'no-face' | 'multiple-faces';
type FaceDescriptor = { embedding: number[]; length: number };
export type FaceIdentification<T> = { status: 'match' | 'review'; profile: T } |
  { status: 'no-face' | 'multiple-faces' | 'unmatched' | 'ambiguous' };
export const faceFrameMessages = {
  'no-face': 'Chưa thấy rõ khuôn mặt. Hãy nhìn thẳng vào camera và thử ở nơi đủ sáng.',
  'multiple-faces': 'Có nhiều khuôn mặt trong khung. Hãy để một người đứng trước camera.',
} as const;
const minimumSimilarity = 0.6;
let engine: Promise<Human> | undefined;

export function loadFaceEngine() {
  const moduleUrl = '/face-models/human.mjs';
  const browserModule: () => Promise<typeof import('@vladmandic/human')> = () => import(/* webpackIgnore: true */ moduleUrl);
  engine ??= browserModule().then(async ({ Human }) => {
    const detector = new Human({
      backend: typeof WebAssembly === 'undefined' ? 'cpu' : 'wasm',
      wasmPath: '/face-models/wasm/',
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
    if (detector.config.backend === 'wasm') {
      try {
        await detector.init();
        if (detector.tf.getBackend() !== 'wasm') throw new Error('WebAssembly unavailable');
      } catch {
        detector.config.backend = 'cpu';
        await detector.init();
      }
    }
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
  const length = embedding?.length ? Math.hypot(...embedding) : 0;
  return embedding?.length && Number.isFinite(length) && length > 0 ? { status: 'valid', descriptor: { embedding, length } } as const :
    { status: 'no-face' } as const;
}

export function scanMemberFace(frame: HTMLCanvasElement) {
  return scanFaces(async detector => (await describeFace(detector, frame)).status);
}

export function memberFaceTemplate(frame: HTMLCanvasElement) {
  return scanFaces(async detector => {
    const face = await describeFace(detector, frame);
    return face.status === 'valid' ? face.descriptor : undefined;
  });
}

function cosineSimilarity(first: FaceDescriptor, second: FaceDescriptor) {
  if (first.embedding.length !== second.embedding.length) return 0;
  let product = 0;
  for (let index = 0; index < first.embedding.length; index++) product += first.embedding[index] * second.embedding[index];
  return product / (first.length * second.length);
}

export function identifyMemberFace<T extends { descriptor: FaceDescriptor }>(frame: HTMLCanvasElement,
  profiles: readonly T[]): Promise<FaceIdentification<T>> {
  return scanFaces(async detector => {
    const face = await describeFace(detector, frame);
    if (face.status !== 'valid') return { status: face.status };
    let best: T | undefined;
    let top = 0;
    let runnerUp = 0;
    for (const profile of profiles) {
      const similarity = cosineSimilarity(face.descriptor, profile.descriptor);
      if (similarity > top) {
        best = profile;
        runnerUp = top;
        top = similarity;
      } else if (similarity > runnerUp) runnerUp = similarity;
    }
    if (!best || top < 0.5) return { status: 'unmatched' };
    const gap = top - runnerUp;
    if (gap < 0.05) return { status: 'ambiguous' };
    const original = detector.match.similarity(face.descriptor.embedding, best.descriptor.embedding);
    // Compare direction as well as distance so differences in lighting and framing do not dominate the match.
    if (top >= 0.6 && gap >= 0.1 && (original >= 0.5 || (top >= 0.65 && gap >= 0.17))) return { status: 'match', profile: best };
    if (top < 0.55 && original < 0.45) return { status: 'unmatched' };
    return { status: 'review', profile: best };
  });
}

export function compareMemberFace(reference: HTMLCanvasElement, frame: HTMLCanvasElement): Promise<FaceComparison> {
  return scanFaces(async detector => {
    const enrolled = await describeFace(detector, reference);
    if (enrolled.status !== 'valid') return 'invalid-reference';
    const captured = await describeFace(detector, frame);
    if (captured.status !== 'valid') return captured.status;
    const similarity = detector.match.similarity(enrolled.descriptor.embedding, captured.descriptor.embedding);
    const sameFace = similarity >= minimumSimilarity ||
      (similarity >= 0.5 && cosineSimilarity(enrolled.descriptor, captured.descriptor) >= 0.6);
    return sameFace ? 'match' : 'mismatch';
  });
}
