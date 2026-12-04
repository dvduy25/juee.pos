import { copyFile, mkdir, readFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';

const require = createRequire(import.meta.url);
const human = dirname(dirname(require.resolve('@vladmandic/human')));
const models = join(human, 'models');
const output = new URL('../public/face-models/models/', import.meta.url);
await mkdir(output, { recursive: true });
await Promise.all(['blazeface', 'facemesh', 'faceres'].map(async model => {
  const manifest = `${model}.json`;
  const { weightsManifest } = JSON.parse(await readFile(join(models, manifest), 'utf8'));
  const files = [manifest, ...new Set(weightsManifest.flatMap(group => group.paths))];
  await Promise.all(files.map(file => copyFile(join(models, file), new URL(file, output))));
}));
await copyFile(join(human, 'LICENSE'), new URL('LICENSE.txt', output));
await copyFile(new URL('./face-model-licenses.txt', import.meta.url), new URL('MODEL-LICENSES.txt', output));
await copyFile(join(human, 'dist', 'human.esm.js'), new URL('../human.mjs', output));

const wasm = dirname(require.resolve('@tensorflow/tfjs-backend-wasm'));
const wasmOutput = new URL('../wasm/', output);
await mkdir(wasmOutput, { recursive: true });
await Promise.all(['', '-simd', '-threaded-simd'].map(suffix => {
  const file = `tfjs-backend-wasm${suffix}.wasm`;
  return copyFile(join(wasm, file), new URL(file, wasmOutput));
}));
