import { mkdir, writeFile } from 'node:fs/promises';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const target = resolve(here, '../public/engine');
const version = '19.0.1';
const files = [
    'stockfish-19-lite-single.js',
    'stockfish-19-lite-single.wasm'
];
const base = `https://github.com/nmrugg/stockfish.js/releases/download/v${version}`;

await mkdir(target, { recursive: true });

for (const filename of files) {
    const url = `${base}/${filename}`;
    const response = await fetch(url);

    if (!response.ok) {
        throw new Error(`Could not download ${filename}: ${response.status} ${response.statusText}`);
    }

    const bytes = new Uint8Array(await response.arrayBuffer());
    await writeFile(resolve(target, filename), bytes);
    console.log(`Downloaded ${filename} (${(bytes.byteLength / 1024 / 1024).toFixed(2)} MB)`);
}

console.log('Stockfish is ready in public/engine. Restart the Vite server if it was already running.');
