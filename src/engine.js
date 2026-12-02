const ENGINE_JS = '/engine/stockfish-19-lite-single.js';
const ENGINE_WASM = '/engine/stockfish-19-lite-single.wasm';

export async function engineFilesAvailable() {
    try {
        const [js, wasm] = await Promise.all([
            fetch(ENGINE_JS, { method: 'HEAD', cache: 'no-store' }),
            fetch(ENGINE_WASM, { method: 'HEAD', cache: 'no-store' })
        ]);
        return js.ok && wasm.ok;
    } catch {
        return false;
    }
}

export class LocalEngine {
    constructor(onStatus = () => {}) {
        this.worker = null;
        this.onStatus = onStatus;
        this.ready = false;
        this.startPromise = null;
        this.pending = null;
        this.variationInfos = new Map();
        this.lastInfo = null;
    }

    async start() {
        if (this.ready) return true;
        if (this.startPromise) return this.startPromise;

        this.startPromise = this.initialize();
        try {
            return await this.startPromise;
        } finally {
            this.startPromise = null;
        }
    }

    async initialize() {
        const available = await engineFilesAvailable();
        if (!available) {
            throw new Error('Stockfish is not installed yet. Run `npm run engine:download` in the project folder, then restart the app.');
        }

        this.onStatus('Starting Stockfish…');
        this.worker = new Worker(ENGINE_JS);
        this.worker.onmessage = event => this.handleMessage(String(event.data || ''));
        this.worker.onerror = () => {
            this.onStatus('Engine failed to start');
            this.ready = false;
            const pending = this.pending;
            this.pending = null;
            if (pending) {
                pending.reject(new Error('Stockfish worker failed. Check that both engine files are present in public/engine.'));
                pending.done?.();
            }
        };

        await new Promise((resolve, reject) => {
            const timeout = setTimeout(() => {
                const pending = this.pending;
                this.pending = null;
                this.worker?.terminate();
                this.worker = null;
                this.ready = false;
                pending?.reject(new Error('Stockfish did not initialize in time.'));
                reject(new Error('Stockfish did not initialize in time.'));
            }, 12000);

            this.pending = {
                type: 'init',
                resolve: () => {
                    clearTimeout(timeout);
                    this.ready = true;
                    this.onStatus('Stockfish ready');
                    resolve();
                },
                reject: error => {
                    clearTimeout(timeout);
                    reject(error);
                }
            };
            this.worker.postMessage('uci');
        });

        return true;
    }

    handleMessage(line) {
        if (line === 'uciok') {
            this.worker?.postMessage('isready');
            return;
        }

        if (line === 'readyok') {
            if (this.pending?.type === 'init') {
                const pending = this.pending;
                this.pending = null;
                pending.resolve();
            }
            return;
        }

        if (line.startsWith('info ')) {
            const multiPv = Number(line.match(/\bmultipv (\d+)/)?.[1] || 1);
            const depth = Number(line.match(/\bdepth (\d+)/)?.[1] || 0);
            const cp = line.match(/\bscore cp (-?\d+)/);
            const mate = line.match(/\bscore mate (-?\d+)/);
            const pv = line.match(/\bpv (.+)$/)?.[1] || '';
            const previous = this.variationInfos.get(multiPv) || {};
            const info = {
                multiPv,
                depth: depth || previous.depth || 0,
                pv: pv || previous.pv || '',
                score: cp ? Number(cp[1]) / 100 : (mate ? null : previous.score ?? null),
                mate: mate ? Number(mate[1]) : (cp ? null : previous.mate ?? null)
            };
            this.variationInfos.set(multiPv, info);
            this.lastInfo = this.variationInfos.get(1) || info;

            if (this.pending?.type === 'search') {
                const variations = [...this.variationInfos.values()].sort((a, b) => a.multiPv - b.multiPv);
                this.pending.onInfo?.({ ...info, variations });
            }
            return;
        }

        if (line.startsWith('bestmove ')) {
            if (this.pending?.type === 'search') {
                const pending = this.pending;
                this.pending = null;
                const bestMove = line.split(/\s+/)[1] || null;
                const variations = [...this.variationInfos.values()]
                    .filter(item => item.pv)
                    .sort((a, b) => a.multiPv - b.multiPv);
                const primary = variations[0] || this.lastInfo || {};
                pending.resolve({
                    bestMove,
                    score: primary.score ?? null,
                    mate: primary.mate ?? null,
                    info: primary,
                    variations
                });
                pending.done?.();
            }
        }
    }

    async analyse(fen, depth = 14, onInfo = null, multiPv = 1) {
        await this.start();

        // A stopped UCI search still emits bestmove. Wait for it before sending
        // the next position so its result cannot be mistaken for the new one.
        if (this.pending?.type === 'search') {
            const previous = this.pending;
            this.worker.postMessage('stop');
            await previous.donePromise;
        }

        return new Promise((resolve, reject) => {
            let resolveDone;
            const donePromise = new Promise(done => { resolveDone = done; });
            this.variationInfos = new Map();
            this.lastInfo = null;
            this.pending = {
                type: 'search',
                resolve,
                reject,
                onInfo,
                donePromise,
                done: resolveDone
            };
            this.worker.postMessage(`setoption name MultiPV value ${Math.max(1, Math.min(4, Number(multiPv) || 1))}`);
            this.worker.postMessage(`position fen ${fen}`);
            this.worker.postMessage(`go depth ${depth}`);
        });
    }

    stop() {
        if (this.worker && this.pending?.type === 'search') {
            this.worker.postMessage('stop');
        }
    }

    terminate() {
        this.stop();
        this.worker?.terminate();
        this.worker = null;
        this.ready = false;
        this.pending?.done?.();
        this.pending = null;
        this.onStatus('Engine stopped');
    }
}
