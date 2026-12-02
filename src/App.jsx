import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { Chess } from 'chess.js';
import { Chessground } from '@lichess-org/chessground';
import '@lichess-org/chessground/assets/chessground.base.css';
import '@lichess-org/chessground/assets/chessground.brown.css';
import '@lichess-org/chessground/assets/chessground.cburnett.css';
import {
    ArrowDownToLine,
    ArrowLeft,
    ArrowUp,
    ChevronsUp,
    BookOpen,
    Check,
    ChevronLeft,
    ChevronRight,
    CircleHelp,
    Copy,
    Database,
    FileJson,
    FileText,
    Folder,
    GitBranch,
    Grip,
    Info,
    Layers3,
    Lightbulb,
    LogIn,
    LogOut,
    MoreHorizontal,
    Minus,
    PanelLeftClose,
    Play,
    Plus,
    RefreshCw,
    Settings,
    ShieldCheck,
    StickyNote,
    Sun,
    Moon,
    Target,
    Trash2,
    Upload,
    X,
    ZoomIn,
    ZoomOut
} from 'lucide-react';
import {
    START_FEN,
    addUciLine,
    cloneRepertoire,
    createRepertoire,
    exportPgn,
    getGraph,
    getLineFromRoot,
    getPathToNode,
    importPgnIntoRepertoire,
    positionKey,
    removePosition,
    uid
} from './chess-utils.js';
import { engineFilesAvailable, LocalEngine } from './engine.js';
import { beginLichessLogin, completeLichessLogin } from './lichess-auth.js';

const STORAGE_KEY = 'rooktree-workspace-v1';
const LICHESS_TOKEN_KEY = 'rooktree-lichess-token';

let sharedMoveAudioContext = null;
let sharedMoveNoiseBuffer = null;
let sharedMoveAudioResume = null;

function playBoardMoveSound(move, enabled = true) {
    if (!enabled || typeof window === 'undefined') return;
    const AudioContextClass = window.AudioContext || window.webkitAudioContext;
    if (!AudioContextClass) return;

    try {
        if (!sharedMoveAudioContext) sharedMoveAudioContext = new AudioContextClass();
        const context = sharedMoveAudioContext;

        const scheduleSound = () => {
            if (context.state !== 'running') return;
            if (!sharedMoveNoiseBuffer) {
                const length = Math.max(1, Math.floor(context.sampleRate * 0.065));
                sharedMoveNoiseBuffer = context.createBuffer(1, length, context.sampleRate);
                const channel = sharedMoveNoiseBuffer.getChannelData(0);
                for (let index = 0; index < length; index += 1) {
                    const fade = 1 - index / length;
                    channel[index] = (Math.random() * 2 - 1) * fade;
                }
            }

            const hit = (at, { tone = 260, cutoff = 2400, volume = 0.17, duration = 0.052 } = {}) => {
                const noise = context.createBufferSource();
                noise.buffer = sharedMoveNoiseBuffer;
                const filter = context.createBiquadFilter();
                filter.type = 'lowpass';
                filter.frequency.setValueAtTime(cutoff, at);
                const noiseGain = context.createGain();
                noiseGain.gain.setValueAtTime(0.0001, at);
                noiseGain.gain.exponentialRampToValueAtTime(volume, at + 0.002);
                noiseGain.gain.exponentialRampToValueAtTime(0.0001, at + duration);
                noise.connect(filter);
                filter.connect(noiseGain);
                noiseGain.connect(context.destination);
                noise.start(at);
                noise.stop(at + duration + 0.004);

                const oscillator = context.createOscillator();
                oscillator.type = 'sine';
                oscillator.frequency.setValueAtTime(tone, at);
                oscillator.frequency.exponentialRampToValueAtTime(Math.max(55, tone * 0.58), at + duration);
                const toneGain = context.createGain();
                toneGain.gain.setValueAtTime(0.0001, at);
                toneGain.gain.exponentialRampToValueAtTime(volume * 0.34, at + 0.002);
                toneGain.gain.exponentialRampToValueAtTime(0.0001, at + duration);
                oscillator.connect(toneGain);
                toneGain.connect(context.destination);
                oscillator.start(at);
                oscillator.stop(at + duration + 0.004);
            };

            const now = context.currentTime + 0.012;
            const san = String(move?.san || '');
            if (san.startsWith('O-O')) {
                hit(now, { tone: 330, cutoff: 2500, volume: 0.15, duration: 0.048 });
                hit(now + 0.075, { tone: 255, cutoff: 2200, volume: 0.14, duration: 0.052 });
            } else if (move?.captured) {
                hit(now, { tone: 175, cutoff: 1500, volume: 0.2, duration: 0.075 });
                hit(now + 0.012, { tone: 680, cutoff: 3600, volume: 0.065, duration: 0.035 });
            } else {
                hit(now, { tone: 275, cutoff: 2600, volume: 0.15, duration: 0.052 });
            }
        };

        if (context.state === 'running') {
            scheduleSound();
            return;
        }

        if (!sharedMoveAudioResume) {
            sharedMoveAudioResume = context.resume().finally(() => {
                sharedMoveAudioResume = null;
            });
        }
        void sharedMoveAudioResume.then(scheduleSound).catch(() => {
            sharedMoveAudioResume = null;
        });
    } catch (error) {
        // Audio is an enhancement; blocked or unsupported audio must never interrupt a move.
    }
}

function getSavedLichessToken() {
    try {
        const persistentToken = localStorage.getItem(LICHESS_TOKEN_KEY);
        if (persistentToken) return persistentToken;
    } catch {
        // Fall through to the legacy session token if persistent storage is unavailable.
    }
    try {
        const legacyToken = sessionStorage.getItem(LICHESS_TOKEN_KEY) || '';
        if (legacyToken) {
            try {
                localStorage.setItem(LICHESS_TOKEN_KEY, legacyToken);
                sessionStorage.removeItem(LICHESS_TOKEN_KEY);
            } catch {
                // Keep the session token when persistent storage is unavailable.
            }
        }
        return legacyToken;
    } catch {
        return '';
    }
}

function saveLichessToken(token) {
    try {
        localStorage.setItem(LICHESS_TOKEN_KEY, token);
        sessionStorage.removeItem(LICHESS_TOKEN_KEY);
        return true;
    } catch {
        return false;
    }
}

function removeSavedLichessToken() {
    try { localStorage.removeItem(LICHESS_TOKEN_KEY); } catch { /* local storage may be disabled */ }
    try { sessionStorage.removeItem(LICHESS_TOKEN_KEY); } catch { /* session storage may be disabled */ }
}

function initialWorkspace() {
    try {
        const saved = localStorage.getItem(STORAGE_KEY);
        if (saved) {
            const parsed = JSON.parse(saved);
            if (parsed?.repertoires?.length) {
                const repertoires = parsed.repertoires.map((repertoire, index) => {
                    if (index === 0 && ['White · 1. Nf3', 'White Nf3', 'White · Nf3'].includes(repertoire.name)) {
                        return { ...repertoire, name: 'Your repertoire' };
                    }
                    return repertoire;
                });
                return {
                    ...parsed,
                    repertoires,
                    settings: {
                        darkMode: false,
                        autoCapture: false,
                        moveSounds: true,
                        explorerSource: 'lichess',
                        ratings: 'all',
                        speeds: ['blitz', 'rapid', 'classical'],
                        boardTheme: 'blue',
                        analysisArrowColor: '#4678e8',
                        boardSize: 680,
                        engineDepth: 22,
                        engineVariations: 3,
                        analysisWidth: 520,
                        treeZoom: 1,
                        collapsedSidebar: false,
                        appMode: 'build',
                        ...(parsed.settings || {}),
                        boardTheme: parsed.settings?.boardTheme === 'brown' ? 'blue' : (parsed.settings?.boardTheme || 'blue'),
                        analysisArrowColor: parsed.settings?.analysisArrowColor === '#356b4b' ? '#4678e8' : (parsed.settings?.analysisArrowColor || '#4678e8'),
                        boardSize: Number(parsed.settings?.boardSize || 680)
                    }
                };
            }
        }
    } catch (error) {
        console.warn('Could not restore the saved Rooktree workspace.', error);
    }

    const starter = createRepertoire('Your repertoire');
    const starterWithNf3 = { ...addUciLine(starter, starter.rootId, ['g1f3']).repertoire, side: 'white' };
    return {
        repertoires: [starterWithNf3],
        activeRepId: starter.id,
        settings: {
            autoCapture: false,
            moveSounds: true,
            explorerSource: 'lichess',
            ratings: 'all',
            speeds: ['blitz', 'rapid', 'classical'],
            boardTheme: 'blue',
            analysisArrowColor: '#4678e8',
            engineDepth: 22,
            engineVariations: 3,
            darkMode: false,
            analysisWidth: 520,
            boardSize: 680,
            treeZoom: 1,
            collapsedSidebar: false,
            appMode: 'build'
        }
    };
}

function saveDownload(filename, content, mime = 'text/plain') {
    const blob = new Blob([content], { type: mime });
    const url = URL.createObjectURL(blob);
    const anchor = document.createElement('a');
    anchor.href = url;
    anchor.download = filename;
    anchor.click();
    URL.revokeObjectURL(url);
}

function shortFen(fen) {
    return fen.split(' ')[0];
}

function formatGameCount(value) {
    const count = Math.max(0, Number(value) || 0);
    if (count < 5000) return Math.round(count).toLocaleString();
    const thousands = Math.round(count / 1000);
    if (thousands < 1000) return `${thousands}k`;
    const millions = Math.round((count / 1000000) * 10) / 10;
    return `${Number.isInteger(millions) ? millions : millions.toFixed(1)}m`;
}

function moveToUci(move) {
    return `${move.from}${move.to}${move.promotion || ''}`;
}

function replayUciLine(baseFen, uciMoves) {
    const game = new Chess(baseFen || START_FEN);
    const moves = [];
    for (const uci of uciMoves) {
        const move = game.move({
            from: uci.slice(0, 2),
            to: uci.slice(2, 4),
            ...(uci.length > 4 ? { promotion: uci[4] } : {})
        });
        if (!move) break;
        moves.push({ ...move, before: move.before, after: move.after, uci: moveToUci(move) });
    }
    return { fen: game.fen(), moves };
}

function collectRepertoireLines(repertoire, maxLines = 500) {
    const lines = [];
    if (!repertoire?.rootId || !repertoire.nodes?.[repertoire.rootId]) return lines;

    const walk = (nodeId, path, visited) => {
        if (lines.length >= maxLines) return;
        const edges = (repertoire.nodes[nodeId]?.children || []).filter(edge => (
            repertoire.nodes[edge.to] && !visited.has(edge.to)
        ));
        if (!edges.length) {
            if (path.length) lines.push(path);
            return;
        }
        for (const edge of edges) {
            if (lines.length >= maxLines) break;
            const nextVisited = new Set(visited);
            nextVisited.add(edge.to);
            walk(edge.to, [...path, edge], nextVisited);
        }
    };

    walk(repertoire.rootId, [], new Set([repertoire.rootId]));
    return lines;
}

function uciToMove(uci) {
    return {
        from: uci.slice(0, 2),
        to: uci.slice(2, 4),
        ...(uci.length > 4 ? { promotion: uci[4] } : {})
    };
}

function MiniBoard({ fen, size = 56, className = '', boardTheme = 'blue' }) {
    const elementRef = useRef(null);
    const groundRef = useRef(null);
    const position = fen || START_FEN;

    useEffect(() => {
        if (!elementRef.current) return undefined;
        groundRef.current = Chessground(elementRef.current, {
            fen: position,
            orientation: 'white',
            coordinates: false,
            viewOnly: true,
            movable: { free: false, color: 'none' },
            draggable: { enabled: false },
            selectable: { enabled: false },
            drawable: { enabled: false, visible: false },
            animation: { enabled: false }
        });
        return () => {
            groundRef.current?.destroy?.();
            groundRef.current = null;
        };
    }, []);

    useEffect(() => {
        groundRef.current?.set({ fen: position });
    }, [position]);

    return (
        <div
            className={`mini-board-ground cg-wrap board-theme-${boardTheme} ${className}`}
            style={{ width: size, height: size, '--mini-board-size': `${size}px` }}
            ref={elementRef}
            aria-label="Chess position preview"
        />
    );
}

function Logo({ onClick, asButton = false }) {
    const content = (
        <>
            <div className="brand-mark" aria-hidden="true"><span /><span /><span /><span /></div>
            <span className="brand-name">rooktree</span>
        </>
    );
    return asButton
        ? <button className="brand-lockup brand-button" onClick={onClick} title="Expand sidebar" aria-label="Expand sidebar">{content}</button>
        : <div className="brand-lockup">{content}</div>;
}

function ChessBoard({ fen, orientation, lastMove, onMove, arrows = [], boardTheme = 'blue', arrowColor = '#4678e8', locked = false }) {
    const elementRef = useRef(null);
    const groundRef = useRef(null);
    const onMoveRef = useRef(onMove);
    onMoveRef.current = onMove;

    const makeConfig = useCallback((currentFen, currentOrientation, currentLastMove, currentArrows = [], currentLocked = false, currentArrowColor = '#4678e8') => {
        const game = new Chess(currentFen);
        const destinations = new Map();
        for (const move of game.moves({ verbose: true })) {
            if (!destinations.has(move.from)) destinations.set(move.from, []);
            destinations.get(move.from).push(move.to);
        }

        return {
            fen: currentFen,
            orientation: currentOrientation,
            turnColor: game.turn() === 'w' ? 'white' : 'black',
            coordinates: false,
            lastMove: currentLastMove || undefined,
            movable: {
                free: false,
                color: currentLocked ? 'none' : (game.turn() === 'w' ? 'white' : 'black'),
                dests: destinations,
                events: {
                    after: (from, to) => onMoveRef.current(from, to)
                }
            },
            premovable: { enabled: false },
            drawable: {
                enabled: true,
                visible: true,
                autoShapes: currentArrows,
                brushes: Object.fromEntries(Array.from({ length: 12 }, (_, index) => {
                    const width = index + 2;
                    return [`engineEval${width}`, { key: `eval${width}`, color: currentArrowColor, opacity: 0.92, lineWidth: width }];
                }))
            },
            highlight: { lastMove: true, check: true },
            animation: { enabled: true, duration: 160 }
        };
    }, []);

    useEffect(() => {
        if (!elementRef.current) return undefined;
        const element = elementRef.current;
        groundRef.current = Chessground(element, makeConfig(fen, orientation, lastMove, arrows, locked, arrowColor));

        const invalidateBounds = () => {
            // Chessground memoizes the board rect. Clear it when an ancestor moves,
            // even if the square board itself keeps exactly the same dimensions.
            groundRef.current?.state?.dom?.bounds?.clear?.();
        };
        const resizeObserver = typeof ResizeObserver !== 'undefined'
            ? new ResizeObserver(invalidateBounds)
            : null;
        resizeObserver?.observe(element);
        if (element.parentElement) resizeObserver?.observe(element.parentElement);
        const analysisPane = element.closest('.analysis-column');
        if (analysisPane) resizeObserver?.observe(analysisPane);
        element.addEventListener('pointerdown', invalidateBounds, true);
        window.addEventListener('resize', invalidateBounds, { passive: true });
        invalidateBounds();

        return () => {
            resizeObserver?.disconnect();
            element.removeEventListener('pointerdown', invalidateBounds, true);
            window.removeEventListener('resize', invalidateBounds);
            groundRef.current?.destroy?.();
            groundRef.current = null;
        };
    }, [makeConfig]);

    useEffect(() => {
        groundRef.current?.set(makeConfig(fen, orientation, lastMove, arrows, locked, arrowColor));
    }, [fen, orientation, lastMove, arrows, locked, arrowColor, makeConfig]);

    return <div className={`chessground-host cg-wrap board-theme-${boardTheme}`} ref={elementRef} />;
}

function MoveList({ moves, onJump, onDragLine, onCapture }) {
    if (!moves.length) {
        return (
            <div className="move-empty">
                <div className="move-empty-icon"><GitBranch size={16} /></div>
                <span>Play a move on the board to start a line.</span>
            </div>
        );
    }

    return (
        <div className="move-list-wrap">
            <div className="move-list">
                {moves.map((move, index) => (
                    <button
                        className="move-token"
                        key={`${move.before}-${move.san}-${index}`}
                        onClick={() => onJump(index)}
                        draggable
                        onDragStart={event => onDragLine(event, index)}
                        title={`Click to jump to ${move.san}; drag to add the line prefix`}
                    >
                        <span className="move-number">{move.color === 'w' ? `${Math.floor(index / 2) + 1}.` : ''}</span>
                        {move.san}
                    </button>
                ))}
            </div>
            <button className="line-drag-button" draggable onDragStart={event => onDragLine(event, moves.length - 1)}>
                <Grip size={14} /> Drag line to tree
            </button>
        </div>
    );
}

function PracticeMode({ repertoire, progress = {}, onRecord, onResetProgress, boardTheme = 'blue', moveSounds = true }) {
    const userColor = repertoire?.side === 'black' ? 'b' : 'w';
    const userSide = userColor === 'w' ? 'White' : 'Black';
    const isPositionMastered = useCallback(nodeId => (progress?.[nodeId]?.streak || 0) >= 3, [progress]);
    const lineHasPracticePosition = useCallback(line => line.some((edge, index) => {
        const sourceId = index === 0 ? repertoire?.rootId : line[index - 1]?.to;
        const sourceNode = repertoire?.nodes?.[sourceId];
        return sourceNode?.fen?.split(' ')[1] === userColor && !isPositionMastered(sourceId);
    }), [repertoire, userColor, isPositionMastered]);
    const lines = useMemo(() => collectRepertoireLines(repertoire).filter(line => lineHasPracticePosition(line)), [repertoire, lineHasPracticePosition]);
    const graph = useMemo(() => getGraph(repertoire), [repertoire]);
    const graphNodes = useMemo(() => new Map((graph?.nodes || []).map(node => [node.id, node])), [graph]);
    const positionChoices = useMemo(() => Object.values(repertoire?.nodes || {}).filter(node => (
        node.fen?.split(' ')[1] === userColor && node.children?.some(edge => repertoire.nodes[edge.to]) && !isPositionMastered(node.id)
    )), [repertoire, userColor, isPositionMastered]);
    const [practiceKind, setPracticeKind] = useState('lines');
    const [session, setSession] = useState(null);
    const [feedback, setFeedback] = useState('');
    const [boardKey, setBoardKey] = useState(0);

    const lineSignature = line => line.map(edge => `${edge.uci}:${edge.to}`).join('|');
    const commonPrefixLength = (first, second) => {
        let index = 0;
        while (index < first.length && index < second.length && first[index].uci === second[index].uci && first[index].to === second[index].to) index += 1;
        return index;
    };
    const createLineSession = (fullLine, remainingLines, startIndex = 0) => {
        const startNodeId = startIndex > 0 ? fullLine[startIndex - 1].to : repertoire.rootId;
        const startNode = repertoire.nodes[startNodeId];
        const line = fullLine.slice(startIndex);
        return {
            kind: 'lines',
            line,
            fullLine,
            remainingLines,
            startNodeId,
            startFen: startNode?.fen || repertoire.rootFen || START_FEN,
            nextIndex: 0,
            nodeId: startNodeId,
            fen: startNode?.fen || repertoire.rootFen || START_FEN,
            history: [],
            completed: line.length === 0,
            lastMove: null,
            boardKey: Date.now()
        };
    };

    const startRandomLine = useCallback((avoidLine = null) => {
        if (!lines.length) {
            setSession(null);
            const hasSavedLines = collectRepertoireLines(repertoire).length > 0;
            setFeedback(hasSavedLines
                ? 'You have mastered every position in these lines. Reset progress to practise them again.'
                : 'Add at least one complete line to this repertoire before practising.');
            return;
        }
        const avoidSignature = avoidLine ? lineSignature(avoidLine) : null;
        const available = avoidSignature ? lines.filter(line => lineSignature(line) !== avoidSignature) : lines;
        const pool = available.length ? available : lines;
        const selected = pool[Math.floor(Math.random() * pool.length)];
        const remaining = lines.filter(line => lineSignature(line) !== lineSignature(selected));
        setSession(createLineSession(selected, remaining));
        setFeedback('Play your repertoire moves. Opponent moves are automatic. After each line, the next branch starts at its split point.');
        setBoardKey(value => value + 1);
    }, [lines, repertoire]);

    const advanceLine = useCallback(previousSession => {
        const remaining = (previousSession.remainingLines || []).filter(line => lineHasPracticePosition(line));
        if (!remaining.length) {
            startRandomLine(previousSession.fullLine);
            return;
        }
        const ranked = remaining.map(line => ({ line, prefix: commonPrefixLength(previousSession.fullLine || [], line) }));
        const deepestSplit = Math.max(...ranked.map(item => item.prefix));
        const closestBranches = ranked.filter(item => item.prefix === deepestSplit);
        const next = closestBranches[Math.floor(Math.random() * closestBranches.length)];
        const nextRemaining = remaining.filter(line => lineSignature(line) !== lineSignature(next.line));
        setSession(createLineSession(next.line, nextRemaining, next.prefix));
        setFeedback('Next variation — continue from where this line diverges.');
        setBoardKey(value => value + 1);
    }, [startRandomLine, repertoire, lineHasPracticePosition]);

    const startRandomPosition = useCallback((avoidId = null) => {
        if (!positionChoices.length) {
            setSession(null);
            const hasSavedPositions = Object.values(repertoire?.nodes || {}).some(node => (
                node.fen?.split(' ')[1] === userColor && node.children?.some(edge => repertoire.nodes[edge.to])
            ));
            setFeedback(hasSavedPositions
                ? 'You have mastered every available position. Reset progress to practise them again.'
                : `No ${userSide.toLowerCase()}-to-move positions with saved continuations yet.`);
            return;
        }
        const choices = positionChoices.length > 1
            ? positionChoices.filter(node => node.id !== avoidId)
            : positionChoices;
        const node = choices[Math.floor(Math.random() * choices.length)];
        setSession({
            kind: 'positions',
            nodeId: node.id,
            fen: node.fen,
            expectedEdges: node.children.filter(edge => repertoire.nodes[edge.to]),
            completed: false,
            showLineAvailable: false,
            showingLine: false,
            revealLine: [],
            revealIndex: 0,
            lastMove: null,
            boardKey: Date.now()
        });
        setFeedback('Find a move that belongs to your repertoire from this position.');
        setBoardKey(value => value + 1);
    }, [positionChoices, repertoire, userSide, userColor]);

    useEffect(() => {
        setSession(null);
        setFeedback('');
    }, [repertoire.id]);

    useEffect(() => {
        if (session) return;
        if (practiceKind === 'lines') startRandomLine();
        else startRandomPosition();
    }, [session, practiceKind, lines.length, positionChoices.length, startRandomLine, startRandomPosition]);

    useEffect(() => {
        if (!session || session.kind !== 'lines' || session.completed) return undefined;
        if (session.nextIndex >= session.line.length) {
            setSession(current => current ? { ...current, completed: true } : current);
            return undefined;
        }
        const expected = session.line[session.nextIndex];
        if (session.fen.split(' ')[1] === userColor && !isPositionMastered(session.nodeId)) return undefined;
        const timer = window.setTimeout(() => {
            const game = new Chess(session.fen);
            const move = game.move(uciToMove(expected.uci));
            if (!move) {
                setSession(current => current?.boardKey === session.boardKey ? { ...current, completed: true } : current);
                setFeedback('This line contains an invalid move. Moving to the next variation.');
                return;
            }
            playBoardMoveSound(move, moveSounds);
            setSession(current => {
                if (!current || current.boardKey !== session.boardKey) return current;
                const nextIndex = current.nextIndex + 1;
                return {
                    ...current,
                    fen: game.fen(),
                    nodeId: expected.to,
                    nextIndex,
                    lastMove: [move.from, move.to],
                    history: [...current.history, { san: move.san, color: move.color }],
                    completed: nextIndex >= current.line.length
                };
            });
        }, 360);
        return () => window.clearTimeout(timer);
    }, [session, userColor, isPositionMastered, moveSounds]);

    useEffect(() => {
        if (!session || session.kind !== 'lines' || !session.completed) return undefined;
        const timer = window.setTimeout(() => advanceLine(session), 850);
        return () => window.clearTimeout(timer);
    }, [session, advanceLine]);

    useEffect(() => {
        if (!session || session.kind !== 'positions' || !session.showingLine || session.completed) return undefined;
        const expected = session.revealLine[session.revealIndex];
        if (!expected) {
            setSession(current => current?.boardKey === session.boardKey ? { ...current, completed: true } : current);
            return undefined;
        }
        const timer = window.setTimeout(() => {
            const game = new Chess(session.fen);
            const move = game.move(uciToMove(expected.uci));
            if (!move) {
                setSession(current => current?.boardKey === session.boardKey ? { ...current, completed: true } : current);
                setFeedback('Could not replay this continuation.');
                return;
            }
            playBoardMoveSound(move, moveSounds);
            setSession(current => {
                if (!current || current.boardKey !== session.boardKey) return current;
                const revealIndex = current.revealIndex + 1;
                return {
                    ...current,
                    fen: game.fen(),
                    nodeId: expected.to,
                    revealIndex,
                    lastMove: [move.from, move.to],
                    completed: revealIndex >= current.revealLine.length
                };
            });
            setFeedback(`Remember: ${move.san}`);
        }, 620);
        return () => window.clearTimeout(timer);
    }, [session, moveSounds]);

    useEffect(() => {
        if (!session || session.kind !== 'positions' || !session.completed) return undefined;
        const timer = window.setTimeout(() => startRandomPosition(session.nodeId), session.showingLine ? 1200 : 750);
        return () => window.clearTimeout(timer);
    }, [session, startRandomPosition]);

    const handlePracticeMove = (from, to) => {
        if (!session) return;
        if (session.completed || session.showingLine || session.fen.split(' ')[1] !== userColor || isPositionMastered(session.nodeId)) {
            setSession(current => current ? { ...current, boardKey: current.boardKey + 1 } : current);
            return;
        }
        const game = new Chess(session.fen);
        const move = game.move({ from, to, promotion: 'q' });
        if (!move) return;
        playBoardMoveSound(move, moveSounds);
        const uci = moveToUci(move);

        if (session.kind === 'lines') {
            const expected = session.line[session.nextIndex];
            if (!expected || expected.uci !== uci) {
                onRecord(session.nodeId, false);
                setFeedback('Not in this line. Try another move.');
                setSession(current => current ? { ...current, boardKey: current.boardKey + 1 } : current);
                return;
            }
            onRecord(session.nodeId, true);
            const nextIndex = session.nextIndex + 1;
            const completed = nextIndex >= session.line.length;
            setSession(current => current ? {
                ...current,
                fen: game.fen(),
                nodeId: expected.to,
                nextIndex,
                lastMove: [move.from, move.to],
                history: [...current.history, { san: move.san, color: move.color }],
                completed
            } : current);
            setFeedback(completed ? 'Line completed. Next variation starting…' : 'Correct move.');
            return;
        }

        const match = session.expectedEdges.find(edge => edge.uci === uci);
        if (!match) {
            onRecord(session.nodeId, false);
            setFeedback('That move is not in your repertoire. You can try again or reveal the line.');
            setSession(current => current ? { ...current, showLineAvailable: true, boardKey: current.boardKey + 1 } : current);
            return;
        }
        onRecord(session.nodeId, true);
        setSession(current => current ? {
            ...current,
            fen: game.fen(),
            completed: true,
            showLineAvailable: false,
            lastMove: [move.from, move.to]
        } : current);
        setFeedback(`Correct — ${move.san}. Next position coming up…`);
    };

    const showRandomLine = () => {
        if (!session || session.kind !== 'positions' || !session.expectedEdges.length) return;
        const revealLine = [];
        const visited = new Set([session.nodeId]);
        let edge = session.expectedEdges[0];
        while (edge && repertoire.nodes[edge.to] && !visited.has(edge.to) && revealLine.length < 80) {
            revealLine.push(edge);
            visited.add(edge.to);
            const nextNode = repertoire.nodes[edge.to];
            edge = (nextNode.children || []).find(candidate => repertoire.nodes[candidate.to] && !visited.has(candidate.to));
        }
        setSession(current => current ? {
            ...current,
            showingLine: true,
            showLineAvailable: false,
            revealLine,
            revealIndex: 0,
            completed: revealLine.length === 0,
            boardKey: current.boardKey + 1
        } : current);
        setFeedback('Here is a repertoire continuation to remember.');
    };

    const progressEntries = Object.entries(progress || {}).filter(([nodeId]) => repertoire.nodes[nodeId]);
    const totalAttempts = progressEntries.reduce((sum, [, stat]) => sum + (stat.attempts || 0), 0);
    const totalCorrect = progressEntries.reduce((sum, [, stat]) => sum + (stat.correct || 0), 0);
    const accuracy = totalAttempts ? Math.round(totalCorrect / totalAttempts * 100) : 0;
    const reviewPositions = [...progressEntries]
        .filter(([, stat]) => (stat.mistakes || 0) > 0 && (stat.streak || 0) < 3)
        .sort((a, b) => (b[1].mistakes || 0) - (a[1].mistakes || 0) || (a[1].correct || 0) - (b[1].correct || 0))
        .slice(0, 4);
    const correctPositions = progressEntries
        .filter(([, stat]) => (stat.correct || 0) > 0)
        .sort((a, b) => (b[1].lastAttemptAt || 0) - (a[1].lastAttemptAt || 0))
        .slice(0, 4);
    const masteredList = progressEntries
        .filter(([, stat]) => (stat.streak || 0) >= 3)
        .sort((a, b) => (b[1].streak || 0) - (a[1].streak || 0))
        .slice(0, 4);
    const masteredPositions = progressEntries.filter(([, stat]) => (stat.streak || 0) >= 3).length;
    const sessionProgress = session?.kind === 'lines'
        ? Math.min(100, Math.round((session.nextIndex / Math.max(1, session.line.length)) * 100))
        : session?.completed ? 100 : 0;
    const parentMoveLabel = nodeId => graphNodes.get(nodeId)?.incoming?.[0]?.san || 'Starting position';

    const changePracticeKind = kind => {
        setPracticeKind(kind);
        setSession(null);
        setFeedback('');
    };

    return (
        <div className="practice-page">
            <div className="practice-topbar">
                <div className="practice-title-row">
                    <h1>{repertoire?.name || 'Repertoire practice'}</h1>
                    <span className="practice-side-pill"><span className="status-dot green" /> {userSide}</span>
                </div>
            </div>

            <div className="practice-content-grid">
                <section className="practice-session-card">
                    <div className="practice-board-layout">
                        <div className="practice-board-column">
                            <div className="practice-board-stack">
                                <div className="practice-session-toolbar">
                                    <div className="practice-mode-tabs">
                                        <button className={practiceKind === 'lines' ? 'active' : ''} onClick={() => changePracticeKind('lines')}><GitBranch size={14} /> Lines</button>
                                        <button className={practiceKind === 'positions' ? 'active' : ''} onClick={() => changePracticeKind('positions')}><Target size={14} /> Random positions</button>
                                    </div>
                                </div>
                                <div className="practice-board-frame">
                                    {session ? (
                                        <ChessBoard
                                            key={`${session.boardKey}-${boardKey}`}
                                            fen={session.fen}
                                            orientation={repertoire?.side === 'black' ? 'black' : 'white'}
                                            lastMove={session.lastMove || undefined}
                                            onMove={handlePracticeMove}
                                            boardTheme={boardTheme}
                                            locked={session.completed || session.showingLine || session.fen.split(' ')[1] !== userColor}
                                        />
                                    ) : (
                                        <div className="practice-board-empty"><BookOpen size={23} /><strong>No positions yet</strong><span>{feedback || 'Add moves to this repertoire to start practising.'}</span></div>
                                    )}
                                </div>
                            </div>
                        </div>

                        <div className="practice-session-details">
                            {session ? (
                                <>
                                    <div className={`practice-feedback ${feedback.startsWith('Not') || feedback.startsWith('That') || feedback.startsWith('This') ? 'incorrect' : ''}`}>
                                        <span className="practice-feedback-dot" />
                                        {feedback || 'Your move'}
                                    </div>
                                    {session.kind === 'lines' ? (
                                        <>
                                            <div className="practice-progress-label"><span>Line</span><strong>{session.nextIndex} / {session.line.length}</strong></div>
                                            <div className="practice-progress-track"><span style={{ width: `${sessionProgress}%` }} /></div>
                                            <div className="practice-move-history">
                                                <div>{session.history.length ? session.history.slice(-14).map((move, index) => <span key={`${move.san}-${index}`} className={move.color === 'w' ? 'white-move' : 'black-move'}>{move.san}</span>) : <small>Moves from this branch appear here.</small>}</div>
                                            </div>
                                            <button className="practice-primary-button" onClick={() => advanceLine(session)} disabled={session.completed}><ChevronRight size={14} /> Skip branch</button>
                                            <button className="practice-subtle-button" onClick={() => {
                                                setSession({
                                                    ...session,
                                                    line: [...session.line],
                                                    nextIndex: 0,
                                                    nodeId: session.startNodeId,
                                                    fen: session.startFen,
                                                    history: [],
                                                    completed: false,
                                                    lastMove: null,
                                                    boardKey: Date.now()
                                                });
                                                setFeedback('Branch restarted.');
                                            }}><RefreshCw size={12} /> Restart branch</button>
                                        </>
                                    ) : (
                                        <>
                                            <div className="practice-position-context"><strong>{parentMoveLabel(session.nodeId)}</strong><small>{session.fen.split(' ')[1] === 'w' ? 'White' : 'Black'} to move · {session.expectedEdges.length} continuation{session.expectedEdges.length === 1 ? '' : 's'}</small></div>
                                            {session.showLineAvailable && (
                                                <button className="practice-show-line-button" onClick={showRandomLine}><Lightbulb size={15} /> Show line</button>
                                            )}
                                        </>
                                    )}
                                </>
                            ) : (
                                <div className="practice-empty-copy"><strong>{practiceKind === 'lines' ? 'No complete lines' : 'No positions available'}</strong><span>{feedback || 'Add a few moves in Build mode first.'}</span></div>
                            )}
                        </div>
                    </div>
                </section>

                <div className="practice-side-column">
                    <div className="practice-stats-row" aria-label="Training statistics">
                        <div><strong>{totalAttempts ? `${accuracy}%` : '—'}</strong><span>Accuracy</span></div>
                        <div><strong>{totalAttempts}</strong><span>Attempts</span></div>
                        <div><strong>{progressEntries.length}</strong><span>Positions</span></div>
                        <div><strong>{masteredPositions}</strong><span>Mastered</span></div>
                    </div>
                    <aside className="practice-progress-card">
                        <div className="practice-progress-heading">
                            <div><span className="eyebrow">TRAINING</span><h2>Progress</h2></div>
                            <button className="practice-reset-button" onClick={onResetProgress} disabled={!totalAttempts} title="Clear progress for this repertoire"><Trash2 size={13} /><span>Reset</span></button>
                        </div>
                        <div className="practice-progress-scroll">
                            <div className="practice-overall-progress"><div><span>Overall accuracy</span><strong>{totalAttempts ? `${accuracy}%` : 'Not started'}</strong></div><div className="practice-progress-track"><span style={{ width: `${accuracy}%` }} /></div></div>
                            <div className="practice-progress-section">
                                <div className="practice-section-title"><strong>Review</strong><span>{reviewPositions.length}</span></div>
                                {reviewPositions.length ? reviewPositions.map(([nodeId, stat]) => (
                                    <div className="practice-position-row" key={nodeId}>
                                        <MiniBoard fen={repertoire.nodes[nodeId].fen} size={51} boardTheme={boardTheme} />
                                        <div><strong>{parentMoveLabel(nodeId)}</strong><small>{stat.mistakes} missed · {stat.correct} correct</small></div>
                                        <span className="practice-position-rate">{Math.round((stat.correct || 0) / Math.max(1, stat.attempts || 0) * 100)}%</span>
                                    </div>
                                )) : <p className="practice-empty-note">Missed positions will show here.</p>}
                            </div>
                            <div className="practice-progress-section">
                                <div className="practice-section-title"><strong>Recalled</strong><span>{correctPositions.length}</span></div>
                                {correctPositions.length ? correctPositions.map(([nodeId, stat]) => (
                                    <div className="practice-position-row" key={nodeId}>
                                        <MiniBoard fen={repertoire.nodes[nodeId].fen} size={51} boardTheme={boardTheme} />
                                        <div><strong>{parentMoveLabel(nodeId)}</strong><small>{stat.correct} correct · {stat.streak} streak</small></div>
                                        <span className="practice-position-rate">{Math.round((stat.correct || 0) / Math.max(1, stat.attempts || 0) * 100)}%</span>
                                    </div>
                                )) : <p className="practice-empty-note">Correctly recalled positions will show here.</p>}
                            </div>
                            <div className="practice-progress-section mastered-section">
                                <div className="practice-section-title"><strong>Mastered</strong><span>{masteredPositions}</span></div>
                                {masteredList.length ? masteredList.map(([nodeId, stat]) => (
                                    <div className="practice-position-row" key={nodeId}>
                                        <MiniBoard fen={repertoire.nodes[nodeId].fen} size={51} boardTheme={boardTheme} />
                                        <div><strong>{parentMoveLabel(nodeId)}</strong><small>Best streak: {stat.bestStreak}</small></div>
                                        <span className="practice-position-rate">{stat.streak}×</span>
                                    </div>
                                )) : <p className="practice-empty-note">Three correct recalls in a row masters a position.</p>}
                            </div>
                        </div>
                    </aside>
                </div>
            </div>
        </div>
    );
}

function SideNav({ repertoires, activeRepId, onSelect, onCreate, onRename, onDelete, collapsed, onToggle, mobileView, onMobileViewChange, appMode, onAppModeChange, onImport, onExportPgn, onExportJson, onSettings, onHelp, darkMode, onToggleTheme }) {
    const [openMenuId, setOpenMenuId] = useState(null);

    return (
        <aside className={`sidebar ${collapsed ? 'collapsed' : ''}`}>
            <div className="sidebar-top">
                {collapsed ? <Logo asButton onClick={onToggle} /> : <Logo />}
                {!collapsed && <button className="icon-button side-toggle" onClick={onToggle} title="Collapse sidebar"><PanelLeftClose size={17} /></button>}
            </div>
            <div className="sidebar-mode-switch" aria-label="Workspace mode">
                <button className={appMode === 'build' ? 'active' : ''} onClick={() => onAppModeChange('build')} title="Build repertoire"><Layers3 size={15} />{!collapsed && <span>Build</span>}</button>
                <button className={appMode === 'train' ? 'active' : ''} onClick={() => onAppModeChange('train')} title="Train repertoire"><Play size={15} />{!collapsed && <span>Train</span>}</button>
            </div>
            <div className="mobile-nav-controls">
                <div className="mobile-mode-switch" aria-label="Workspace mode">
                    <button className={appMode === 'build' ? 'active' : ''} onClick={() => onAppModeChange('build')}>Build</button>
                    <button className={appMode === 'train' ? 'active' : ''} onClick={() => onAppModeChange('train')}>Train</button>
                </div>
                <select className="mobile-repertoire-select" value={activeRepId} onChange={event => onSelect(event.target.value)} aria-label="Active repertoire">
                    {repertoires.map(repertoire => <option key={repertoire.id} value={repertoire.id}>{repertoire.name}</option>)}
                </select>
                <button className="icon-button" onClick={onCreate} title="New repertoire"><Plus size={17} /></button>
                {appMode === 'build' && <div className="mobile-view-switch">
                    <button className={mobileView === 'board' ? 'active' : ''} onClick={() => onMobileViewChange('board')}>Board</button>
                    <button className={mobileView === 'tree' ? 'active' : ''} onClick={() => onMobileViewChange('tree')}>Tree</button>
                </div>}
                <div className="mobile-nav-actions">
                    <button className="icon-button" onClick={onImport} title="Import"><Upload size={16} /></button>
                    <button className="icon-button" onClick={onExportPgn} title="Export PGN"><FileText size={16} /></button>
                    <button className="icon-button" onClick={onExportJson} title="Backup JSON"><FileJson size={16} /></button>
                    <button className="icon-button" onClick={onSettings} title="Settings"><Settings size={16} /></button>
                    <button className="icon-button" onClick={onToggleTheme} title={darkMode ? 'Light mode' : 'Dark mode'}>{darkMode ? <Sun size={16} /> : <Moon size={16} />}</button>
                </div>
            </div>
            <div className="nav-label-row">
                <span>MY REPERTOIRES</span>
                <button className="tiny-icon-button" onClick={onCreate} title="Create repertoire"><Plus size={15} /></button>
            </div>
            <div className="repertoire-list">
                {repertoires.map(repertoire => (
                    <div
                        className={`repertoire-item ${activeRepId === repertoire.id ? 'active' : ''}`}
                        key={repertoire.id}
                        onClick={() => onSelect(repertoire.id)}
                        onKeyDown={event => { if (event.key === 'Enter' || event.key === ' ') { event.preventDefault(); onSelect(repertoire.id); } }}
                        role="button"
                        tabIndex={0}
                        aria-current={activeRepId === repertoire.id ? 'page' : undefined}
                    >
                        <button className="repertoire-select" onClick={event => { event.stopPropagation(); onSelect(repertoire.id); }} title={repertoire.name}>
                            <Folder size={16} style={{ color: repertoire.color || undefined }} />
                            {!collapsed && <span>{repertoire.name}</span>}
                        </button>
                        {!collapsed && (
                            <div className="repertoire-menu-wrap" onClick={event => event.stopPropagation()}>
                                <button className="tiny-icon-button" onClick={() => setOpenMenuId(value => value === repertoire.id ? null : repertoire.id)} title="Repertoire options" aria-expanded={openMenuId === repertoire.id}>
                                    <MoreHorizontal size={16} />
                                </button>
                                {openMenuId === repertoire.id && (
                                    <>
                                        <button className="menu-dismiss" onClick={() => setOpenMenuId(null)} aria-label="Close menu" />
                                        <div className="repertoire-menu">
                                            <button onClick={() => { setOpenMenuId(null); onRename(repertoire); }}>Edit</button>
                                            {repertoires.length > 1 && <button className="danger-menu-item" onClick={() => { setOpenMenuId(null); onDelete(repertoire); }}>Delete</button>}
                                        </div>
                                    </>
                                )}
                            </div>
                        )}
                    </div>
                ))}
            </div>
            <div className="sidebar-spacer" />
            {!collapsed && (
                <div className="sidebar-card">
                    <div className="sidebar-card-icon"><Database size={16} /></div>
                    <div><strong>Local-first library</strong><p>Your repertoires stay in this browser.</p></div>
                </div>
            )}
            <button className={`sidebar-settings ${collapsed ? 'icon-only' : ''}`} onClick={onSettings} title="Settings">
                <Settings size={17} />{!collapsed && <span>Settings</span>}
            </button>
            {!collapsed && <div className="sidebar-footer"><span className="status-dot" /> Autosaved locally</div>}
        </aside>
    );
}

function Header({ activeRep, onImport, onExportPgn, onExportJson, onRename, onHelp, darkMode, onToggleTheme }) {
    return (
        <header className="topbar">
            <div className="breadcrumb">
                <span className="crumb-muted">Repertoires</span><ChevronRight size={14} />
                <strong>{activeRep?.name || 'Opening tree'}</strong>
                <button className="plain-icon-button" onClick={onRename} title="Edit repertoire"><MoreHorizontal size={16} /></button>
            </div>
            <div className="topbar-actions">
                <button className="toolbar-button" onClick={onImport}><Upload size={15} /> <span>Import</span></button>
                <button className="toolbar-button" onClick={onExportPgn}><FileText size={15} /> <span>Export PGN</span></button>
                <button className="toolbar-button primary-outline" onClick={onExportJson}><FileJson size={15} /> <span>Backup JSON</span></button>
                <button className="toolbar-icon theme-toggle" onClick={onToggleTheme} title={darkMode ? 'Switch to light mode' : 'Switch to dark mode'} aria-label={darkMode ? 'Switch to light mode' : 'Switch to dark mode'}>
                    {darkMode ? <Sun size={17} /> : <Moon size={17} />}
                </button>
                <button className="toolbar-icon" onClick={onHelp} title="About and help"><CircleHelp size={17} /></button>
            </div>
        </header>
    );
}

function ExplorerStats({ data }) {
    if (!data) return null;
    const total = Number(data.white || 0) + Number(data.draws || 0) + Number(data.black || 0);
    if (!total) return <span className="muted-small">No games in this position</span>;
    const moveRows = Array.isArray(data.moves) ? data.moves : [];
    const ratedRows = moveRows.filter(move => Number(move.averageRating) > 0);
    const weightedRatingTotal = ratedRows.reduce((sum, move) => sum + Number(move.averageRating) * (Number(move.white || 0) + Number(move.draws || 0) + Number(move.black || 0)), 0);
    const weightedGames = ratedRows.reduce((sum, move) => sum + Number(move.white || 0) + Number(move.draws || 0) + Number(move.black || 0), 0);
    const averageRating = Number(data.averageRating || 0) || (weightedGames ? weightedRatingTotal / weightedGames : 0);
    return (
        <div className="explorer-summary">
            <span className="explorer-total"><b>{formatGameCount(total)}</b><small>games</small></span>
            <span className="explorer-average"><b>{averageRating ? Math.round(averageRating).toLocaleString() : '—'}</b><small>avg Elo</small></span>
        </div>
    );
}

function App() {
    const [workspace, setWorkspace] = useState(initialWorkspace);
    const [selectedNodeId, setSelectedNodeId] = useState(null);
    const [analysisBaseNodeId, setAnalysisBaseNodeId] = useState(null);
    const [analysisFen, setAnalysisFen] = useState(START_FEN);
    const [analysisMoves, setAnalysisMoves] = useState([]);
    const [redoMoves, setRedoMoves] = useState([]);
    const [orientation, setOrientation] = useState(() => workspace.settings?.orientation || (workspace.repertoires.find(item => item.id === workspace.activeRepId)?.side === 'black' ? 'black' : 'white'));
    const [captureMoves, setCaptureMoves] = useState(() => Boolean(workspace.settings?.autoCapture));
    const [mobileView, setMobileView] = useState(() => workspace.settings?.mobileView === 'tree' ? 'tree' : 'board');
    const [appMode, setAppMode] = useState(() => workspace.settings?.appMode === 'train' ? 'train' : 'build');
    const [explorerSource, setExplorerSource] = useState(() => workspace.settings?.explorerSource || 'lichess');
    const [ratingFilter, setRatingFilter] = useState(() => workspace.settings?.ratings || 'all');
    const [speedFilter, setSpeedFilter] = useState(() => workspace.settings?.speeds || ['blitz', 'rapid', 'classical']);
    const [database, setDatabase] = useState(null);
    const [databaseFen, setDatabaseFen] = useState(null);
    const [databaseBusy, setDatabaseBusy] = useState(false);
    const [databaseError, setDatabaseError] = useState('');
    const [lichessToken, setLichessToken] = useState(getSavedLichessToken);
    const [lichessAuthBusy, setLichessAuthBusy] = useState(false);
    const [engineStatus, setEngineStatus] = useState('Not loaded');
    const [engineResult, setEngineResult] = useState(null);
    const [engineBusy, setEngineBusy] = useState(false);
    const [engineProgress, setEngineProgress] = useState(null);
    const [engineLiveVariations, setEngineLiveVariations] = useState([]);
    const [engineAvailable, setEngineAvailable] = useState(null);
    const [engineDepth, setEngineDepth] = useState(() => Number(workspace.settings?.engineDepth || 22));
    const [engineVariations, setEngineVariations] = useState(() => Number(workspace.settings?.engineVariations || 3));
    const [boardTheme, setBoardTheme] = useState(() => workspace.settings?.boardTheme || 'blue');
    const [analysisArrowColor, setAnalysisArrowColor] = useState(() => workspace.settings?.analysisArrowColor || '#4678e8');
    const [analysisWidth, setAnalysisWidth] = useState(() => Number(workspace.settings?.analysisWidth || 520));
    const [boardSize, setBoardSize] = useState(() => Number(workspace.settings?.boardSize || 680));
    const [workspaceResizing, setWorkspaceResizing] = useState(false);
    const [boardResizing, setBoardResizing] = useState(false);
    const [hoveredNode, setHoveredNode] = useState(null);
    const [zoom, setZoom] = useState(() => Number(workspace.settings?.treeZoom || 1));
    const [collapsedSidebar, setCollapsedSidebar] = useState(() => Boolean(workspace.settings?.collapsedSidebar));
    const [expandedNoteId, setExpandedNoteId] = useState(null);
    const [toast, setToast] = useState('');
    const [showHelp, setShowHelp] = useState(false);
    const [showSettings, setShowSettings] = useState(false);
    const [confirmDialog, setConfirmDialog] = useState(null);
    const [repertoireModal, setRepertoireModal] = useState(null);
    const [repertoireNameInput, setRepertoireNameInput] = useState('');
    const [repertoireColorInput, setRepertoireColorInput] = useState('#4778e8');
    const [repertoireSideInput, setRepertoireSideInput] = useState('white');
    const [repertoirePgnInput, setRepertoirePgnInput] = useState('');
    const [repertoirePgnFile, setRepertoirePgnFile] = useState(null);
    const [databaseEvaluations, setDatabaseEvaluations] = useState({});
    const [dragOverTree, setDragOverTree] = useState(false);
    const [treePanning, setTreePanning] = useState(false);
    const fileInputRef = useRef(null);
    const engineRef = useRef(null);
    const databaseAbortRef = useRef(null);
    const treeViewportRef = useRef(null);
    const treePanRef = useRef(null);
    const hoverPreviewAnchorRef = useRef(null);
    const hoverPreviewElementRef = useRef(null);
    const workspaceRef = useRef(null);
    const analysisColumnRef = useRef(null);
    const boardCardRef = useRef(null);
    const boardInnerRef = useRef(null);
    const splitterDragRef = useRef(null);
    const databaseEngineRef = useRef(null);
    const databaseEvalRunRef = useRef(0);
    const engineRunIdRef = useRef(0);
    const previousAnalysisFenRef = useRef(analysisFen);
    const activeRepSelectionInitializedRef = useRef(false);
    const darkMode = Boolean(workspace.settings?.darkMode);
    const moveSounds = workspace.settings?.moveSounds !== false;
    const activeRep = workspace.repertoires.find(item => item.id === workspace.activeRepId) || workspace.repertoires[0];
    const graph = useMemo(() => activeRep ? getGraph(activeRep) : null, [activeRep]);
    const selectedNode = activeRep?.nodes?.[selectedNodeId] || activeRep?.nodes?.[activeRep?.rootId];

    useEffect(() => {
        try {
            localStorage.setItem(STORAGE_KEY, JSON.stringify(workspace));
        } catch (error) {
            console.warn('Could not save Rooktree workspace.', error);
            setToast('Storage is full. Export a JSON backup and remove old data.');
        }
    }, [workspace]);

    useEffect(() => {
        setWorkspace(previous => {
            const current = previous.settings || {};
            const next = {
                ...current,
                analysisWidth,
                boardSize,
                treeZoom: zoom,
                collapsedSidebar,
                appMode,
                mobileView,
                orientation,
                explorerSource,
                ratings: ratingFilter,
                speeds: speedFilter
            };
            const unchanged = Object.keys(next).every(key => {
                if (Array.isArray(next[key])) return JSON.stringify(next[key]) === JSON.stringify(current[key]);
                return next[key] === current[key];
            });
            return unchanged ? previous : { ...previous, settings: next };
        });
    }, [analysisWidth, boardSize, zoom, collapsedSidebar, appMode, mobileView, orientation, explorerSource, ratingFilter, speedFilter]);

    useEffect(() => {
        const fitSplit = () => {
            if (appMode !== 'build') return;
            const element = workspaceRef.current;
            const bounds = element?.getBoundingClientRect();
            if (!element || !bounds) return;
            const style = window.getComputedStyle(element);
            const horizontalPadding = (parseFloat(style.paddingLeft) || 0) + (parseFloat(style.paddingRight) || 0);
            const max = Math.max(220, bounds.width - horizontalPadding - 420 - 20);
            setAnalysisWidth(value => Math.max(Math.min(320, max), Math.min(max, value)));
        };
        fitSplit();
        window.addEventListener('resize', fitSplit);
        return () => window.removeEventListener('resize', fitSplit);
    }, [appMode]);

    useEffect(() => {
        if (!activeRep) return;
        setSelectedNodeId(activeRep.rootId);
        setAnalysisBaseNodeId(activeRep.rootId);
        setAnalysisFen(activeRep.rootFen || START_FEN);
        if (activeRepSelectionInitializedRef.current) {
            setOrientation(activeRep.side === 'black' ? 'black' : 'white');
        } else {
            activeRepSelectionInitializedRef.current = true;
        }
        setAnalysisMoves([]);
        setRedoMoves([]);
        setEngineResult(null);
        setExpandedNoteId(null);
    }, [workspace.activeRepId]);

    useEffect(() => {
        if (!toast) return undefined;
        const id = window.setTimeout(() => setToast(''), 2800);
        return () => window.clearTimeout(id);
    }, [toast]);

    useEffect(() => {
        completeLichessLogin().then(token => {
            if (!token) return;
            const saved = saveLichessToken(token);
            setLichessToken(token);
            setLichessAuthBusy(false);
            setToast(saved ? 'Lichess connected' : 'Lichess connected, but this browser blocked persistent storage.');
        }).catch(error => {
            setLichessAuthBusy(false);
            setToast(error.message || 'Lichess sign-in failed.');
        });
    }, []);

    useEffect(() => () => {
        databaseAbortRef.current?.abort();
        engineRef.current?.terminate();
        databaseEvalRunRef.current += 1;
        databaseEngineRef.current?.terminate();
    }, []);

    useEffect(() => {
        if (appMode !== 'train') return;
        setHoveredNode(null);
        setExpandedNoteId(null);
        engineRunIdRef.current += 1;
        engineRef.current?.stop();
        databaseAbortRef.current?.abort();
        setDatabaseBusy(false);
        databaseEvalRunRef.current += 1;
        databaseEngineRef.current?.stop();
        setEngineBusy(false);
    }, [appMode]);

    const updateRepertoire = useCallback((updated) => {
        setWorkspace(previous => ({
            ...previous,
            repertoires: previous.repertoires.map(item => item.id === updated.id ? updated : item)
        }));
    }, []);

    const updateMoveNote = (nodeId, note) => {
        if (!activeRep?.nodes?.[nodeId]) return;
        const updated = cloneRepertoire(activeRep);
        updated.nodes[nodeId].note = note;
        updateRepertoire(updated);
    };

    const openMoveNote = nodeId => {
        if (!activeRep?.nodes?.[nodeId] || nodeId === activeRep.rootId) return;
        setExpandedNoteId(nodeId);
        setHoveredNode(null);
        if (window.innerWidth <= 760) setMobileView('tree');
    };

    const resetTrainingProgress = () => {
        if (!activeRep?.id) return;
        setConfirmDialog({
            kind: 'progress',
            title: 'Reset training progress?',
            message: `Clear all saved accuracy, streaks and review positions for “${activeRep.name}”? Your repertoire will not be changed.`,
            confirmLabel: 'Reset progress'
        });
    };

    const resetSettings = () => {
        const defaults = {
            darkMode: false,
            autoCapture: false,
            moveSounds: true,
            explorerSource: 'lichess',
            ratings: 'all',
            speeds: ['blitz', 'rapid', 'classical'],
            boardTheme: 'blue',
            analysisArrowColor: '#4678e8',
            engineDepth: 22,
            engineVariations: 3,
            analysisWidth: 520,
            boardSize: 680,
            treeZoom: 1,
            collapsedSidebar: false,
            appMode: 'build',
            mobileView: 'board',
            orientation: activeRep?.side === 'black' ? 'black' : 'white'
        };
        setWorkspace(previous => ({ ...previous, settings: { ...defaults } }));
        setCaptureMoves(defaults.autoCapture);
        setExplorerSource(defaults.explorerSource);
        setRatingFilter(defaults.ratings);
        setSpeedFilter(defaults.speeds);
        setBoardTheme(defaults.boardTheme);
        setAnalysisArrowColor(defaults.analysisArrowColor);
        setEngineDepth(defaults.engineDepth);
        setEngineVariations(defaults.engineVariations);
        setAnalysisWidth(defaults.analysisWidth);
        setBoardSize(defaults.boardSize);
        setZoom(defaults.treeZoom);
        setCollapsedSidebar(defaults.collapsedSidebar);
        setAppMode(defaults.appMode);
        setMobileView(defaults.mobileView);
        setOrientation(defaults.orientation);
        setConfirmDialog(null);
        setToast('Settings restored to defaults');
    };

    const completeConfirmation = () => {
        if (confirmDialog?.kind === 'progress' && activeRep?.id) {
            setWorkspace(previous => {
                const trainingProgress = { ...(previous.trainingProgress || {}) };
                delete trainingProgress[activeRep.id];
                return { ...previous, trainingProgress };
            });
            setToast('Training progress cleared');
        } else if (confirmDialog?.kind === 'settings') {
            resetSettings();
            return;
        }
        setConfirmDialog(null);
    };

    const recordTrainingAttempt = (nodeId, correct) => {
        if (!activeRep?.id || !nodeId) return;
        setWorkspace(previous => {
            const allProgress = previous.trainingProgress || {};
            const repertoireProgress = allProgress[activeRep.id] || {};
            const previousStat = repertoireProgress[nodeId] || { attempts: 0, correct: 0, mistakes: 0, streak: 0, bestStreak: 0 };
            const nextStreak = correct ? (previousStat.streak || 0) + 1 : 0;
            const nextStat = {
                attempts: (previousStat.attempts || 0) + 1,
                correct: (previousStat.correct || 0) + (correct ? 1 : 0),
                mistakes: (previousStat.mistakes || 0) + (correct ? 0 : 1),
                streak: nextStreak,
                bestStreak: Math.max(previousStat.bestStreak || 0, nextStreak),
                lastResult: correct ? 'correct' : 'incorrect',
                lastAttemptAt: Date.now()
            };
            return {
                ...previous,
                trainingProgress: {
                    ...allProgress,
                    [activeRep.id]: { ...repertoireProgress, [nodeId]: nextStat }
                }
            };
        });
    };

    const setSetting = (key, value) => {
        setWorkspace(previous => ({
            ...previous,
            settings: { ...(previous.settings || {}), [key]: value }
        }));
    };

    const toggleCaptureMoves = () => {
        const next = !captureMoves;
        setCaptureMoves(next);
        setSetting('autoCapture', next);
    };

    const changeSelectedPosition = (nodeId) => {
        if (!activeRep?.nodes?.[nodeId]) return;
        const node = activeRep.nodes[nodeId];
        const selectedMove = getMoveForTreeNode(nodeId);
        if (selectedMove) playBoardMoveSound(selectedMove, moveSounds);
        setSelectedNodeId(nodeId);
        setAnalysisBaseNodeId(nodeId);
        setAnalysisFen(node.fen);
        setAnalysisMoves([]);
        setRedoMoves([]);
        setEngineResult(null);
        setEngineLiveVariations([]);
    };

    const adjustMovePriority = (nodeId, mode) => {
        if (!activeRep?.nodes?.[nodeId] || nodeId === activeRep.rootId) return;
        const parentId = graph?.primaryParent.get(nodeId);
        if (!parentId || !activeRep.nodes[parentId]) return;
        const updated = cloneRepertoire(activeRep);
        updated.updatedAt = Date.now();
        const siblings = updated.nodes[parentId].children;
        const index = siblings.findIndex(edge => edge.to === nodeId);
        if (index < 0) return;
        if (mode === 'mainline') {
            let parentCursor = updated.rootId;
            let changed = false;
            for (const pathEdge of getPathToNode(updated, nodeId)) {
                const parent = updated.nodes[parentCursor];
                if (!parent) break;
                const edgeIndex = parent.children.findIndex(edge => edge.to === pathEdge.to);
                if (edgeIndex > 0) {
                    const [edge] = parent.children.splice(edgeIndex, 1);
                    parent.children.unshift(edge);
                    changed = true;
                }
                parentCursor = pathEdge.to;
            }
            if (!changed) {
                setToast('This line is already the mainline.');
                return;
            }
            updateRepertoire(updated);
            setToast('Line promoted to mainline');
            return;
        }
        if (index === 0) {
            setToast('This move is already at the top of its branch.');
            return;
        }
        const [edge] = siblings.splice(index, 1);
        siblings.splice(index - 1, 0, edge);
        updateRepertoire(updated);
        setToast('Move priority increased');
    };

    const addLineToTree = (baseNodeId, moves, selectFinal = true) => {
        if (!activeRep || !moves?.length) {
            setToast('Play a few moves first, then add the line.');
            return;
        }

        try {
            const result = addUciLine(activeRep, baseNodeId || activeRep.rootId, moves);
            updateRepertoire(result.repertoire);
            if (selectFinal) setSelectedNodeId(result.finalNodeId);
            setToast(`Line added · ${result.added.length} move${result.added.length === 1 ? '' : 's'}`);
        } catch (error) {
            setToast(error.message || 'That line does not fit this position.');
        }
    };

    const handleBoardMove = (from, to) => {
        try {
            const game = new Chess(analysisFen);
            const move = game.move({ from, to, promotion: 'q' });
            if (!move) return;
            playBoardMoveSound(move, moveSounds);
            const entry = {
                ...move,
                before: move.before,
                after: move.after,
                uci: moveToUci(move)
            };
            const nextMoves = [...analysisMoves, entry];
            setAnalysisFen(game.fen());
            setAnalysisMoves(nextMoves);
            setRedoMoves([]);
            setEngineResult(null);
            setEngineLiveVariations([]);
    
            if (captureMoves) {
                try {
                    const result = addUciLine(activeRep, analysisBaseNodeId || activeRep.rootId, nextMoves.map(item => item.uci));
                    updateRepertoire(result.repertoire);
                    setSelectedNodeId(result.finalNodeId);
                } catch (error) {
                    setToast(error.message || 'Move could not be captured.');
                }
            }
        } catch {
            // Chessground only offers legal destinations; this is a final guard for promotions or stale state.
        }
    };

    const analysisAnchorFen = activeRep?.nodes?.[analysisBaseNodeId]?.fen || activeRep?.rootFen || START_FEN;

    const getCurrentTreeNodeId = () => {
        let nodeId = analysisBaseNodeId || activeRep?.rootId;
        for (const move of analysisMoves) {
            const edge = activeRep?.nodes?.[nodeId]?.children?.find(child => child.uci === move.uci);
            if (!edge) return null;
            nodeId = edge.to;
        }
        return nodeId;
    };

    const getMoveForTreeNode = nodeId => {
        const path = getPathToNode(activeRep, nodeId);
        const edge = path.at(-1);
        if (!edge) return null;
        const parentId = path.length > 1 ? path.at(-2).to : activeRep?.rootId;
        const parentFen = activeRep?.nodes?.[parentId]?.fen || activeRep?.rootFen || START_FEN;
        try {
            const game = new Chess(parentFen);
            return game.move({
                from: edge.uci.slice(0, 2),
                to: edge.uci.slice(2, 4),
                ...(edge.uci.length > 4 ? { promotion: edge.uci[4] } : {})
            });
        } catch {
            return null;
        }
    };

    const undoAnalysisMove = () => {
        if (analysisMoves.length) {
            const last = analysisMoves.at(-1);
            playBoardMoveSound(last, moveSounds);
            const nextMoves = analysisMoves.slice(0, -1).map(move => move.uci);
            const replayed = replayUciLine(analysisAnchorFen, nextMoves);
            setAnalysisFen(replayed.fen);
            setAnalysisMoves(replayed.moves);
            setRedoMoves(previous => [last, ...previous]);
            setEngineResult(null);
            setEngineLiveVariations([]);
            return;
        }
        if (analysisBaseNodeId && analysisBaseNodeId !== activeRep?.rootId) {
            const path = getPathToNode(activeRep, analysisBaseNodeId);
            if (!path.length) return;
            const undoneMove = getMoveForTreeNode(analysisBaseNodeId);
            if (undoneMove) playBoardMoveSound(undoneMove, moveSounds);
            const parentPath = path.slice(0, -1);
            const replayed = replayUciLine(activeRep.rootFen || START_FEN, parentPath.map(edge => edge.uci));
            setAnalysisBaseNodeId(activeRep.rootId);
            setSelectedNodeId(activeRep.rootId);
            setAnalysisFen(replayed.fen);
            setAnalysisMoves(replayed.moves);
            setRedoMoves([]);
            setEngineResult(null);
            setEngineLiveVariations([]);
        }
    };

    const redoAnalysisMove = () => {
        if (redoMoves.length) {
            const nextUci = [...analysisMoves.map(move => move.uci), redoMoves[0].uci];
            const replayed = replayUciLine(analysisAnchorFen, nextUci);
            if (replayed.moves.length !== nextUci.length) return;
            playBoardMoveSound(replayed.moves.at(-1), moveSounds);
            setAnalysisFen(replayed.fen);
            setAnalysisMoves(replayed.moves);
            setRedoMoves(previous => previous.slice(1));
            setEngineResult(null);
            setEngineLiveVariations([]);
            if (captureMoves) {
                const result = addUciLine(activeRep, analysisBaseNodeId || activeRep.rootId, nextUci);
                updateRepertoire(result.repertoire);
                setSelectedNodeId(result.finalNodeId);
            }
            return;
        }
        const currentNodeId = getCurrentTreeNodeId();
        const nextEdge = activeRep?.nodes?.[currentNodeId]?.children?.[0];
        if (nextEdge) playUciMove(nextEdge.uci);
    };

    const jumpToMove = (index) => {
        const replayed = replayUciLine(analysisAnchorFen, analysisMoves.slice(0, index + 1).map(move => move.uci));
        const soundMove = index < analysisMoves.length - 1 ? analysisMoves.at(-1) : replayed.moves.at(-1);
        if (soundMove) playBoardMoveSound(soundMove, moveSounds);
        setAnalysisFen(replayed.fen);
        setAnalysisMoves(replayed.moves);
        setRedoMoves([]);
        setEngineResult(null);
        setEngineLiveVariations([]);
    };

    const jumpToLineStart = () => {
        const prefix = analysisBaseNodeId && activeRep?.rootId !== analysisBaseNodeId
            ? getPathToNode(activeRep, analysisBaseNodeId).map(edge => edge.uci)
            : [];
        const fullLine = [...prefix, ...analysisMoves.map(move => move.uci), ...redoMoves.map(move => move.uci)];
        if (!fullLine.length) return;
        const undoneMove = analysisMoves.at(-1) || (analysisBaseNodeId && analysisBaseNodeId !== activeRep?.rootId ? getMoveForTreeNode(analysisBaseNodeId) : null);
        if (undoneMove) playBoardMoveSound(undoneMove, moveSounds);
        const replayed = replayUciLine(activeRep?.rootFen || START_FEN, fullLine);
        setAnalysisBaseNodeId(activeRep?.rootId);
        setSelectedNodeId(activeRep?.rootId);
        setAnalysisFen(activeRep?.rootFen || START_FEN);
        setAnalysisMoves([]);
        setRedoMoves(replayed.moves);
        setEngineResult(null);
        setEngineLiveVariations([]);
    };

    const jumpToLineEnd = () => {
        const currentNodeId = getCurrentTreeNodeId();
        let nodeId = currentNodeId;
        const seen = new Set();
        const continuation = [];
        while (nodeId && !seen.has(nodeId)) {
            seen.add(nodeId);
            const edge = activeRep?.nodes?.[nodeId]?.children?.[0];
            if (!edge) break;
            continuation.push(edge.uci);
            nodeId = edge.to;
        }
        const allMoves = [...analysisMoves.map(move => move.uci), ...redoMoves.map(move => move.uci), ...(redoMoves.length ? [] : continuation)];
        if (!allMoves.length) return;
        const replayed = replayUciLine(analysisAnchorFen, allMoves);
        if (replayed.moves.length) playBoardMoveSound(replayed.moves.at(-1), moveSounds);
        setAnalysisFen(replayed.fen);
        setAnalysisMoves(replayed.moves);
        setRedoMoves([]);
        setEngineResult(null);
        setEngineLiveVariations([]);
    };

    useEffect(() => {
        if (appMode !== 'build') return undefined;
        const handleBoardNavigationKeys = event => {
            if (event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return;
            const target = event.target;
            if (target?.isContentEditable || target?.closest?.('input, textarea, select, [contenteditable="true"]')) return;

            switch (event.key) {
                case 'ArrowLeft':
                    if (analysisMoves.length || (analysisBaseNodeId && analysisBaseNodeId !== activeRep?.rootId)) {
                        event.preventDefault();
                        undoAnalysisMove();
                    }
                    break;
                case 'ArrowRight':
                    if (redoMoves.length || activeRep?.nodes?.[getCurrentTreeNodeId()]?.children?.length) {
                        event.preventDefault();
                        redoAnalysisMove();
                    }
                    break;
                case 'ArrowUp':
                    if (analysisMoves.length || redoMoves.length || (analysisBaseNodeId && analysisBaseNodeId !== activeRep?.rootId)) {
                        event.preventDefault();
                        jumpToLineStart();
                    }
                    break;
                case 'ArrowDown':
                    if (analysisMoves.length || redoMoves.length || activeRep?.nodes?.[getCurrentTreeNodeId()]?.children?.length) {
                        event.preventDefault();
                        jumpToLineEnd();
                    }
                    break;
                default:
                    break;
            }
        };

        window.addEventListener('keydown', handleBoardNavigationKeys, true);
        return () => window.removeEventListener('keydown', handleBoardNavigationKeys, true);
    }, [appMode, analysisMoves, redoMoves, analysisAnchorFen, captureMoves, activeRep, analysisBaseNodeId]);

    const dragMoveLine = (event, index) => {
        const moves = analysisMoves.slice(0, index + 1).map(move => move.uci);
        const payload = JSON.stringify({ fromNodeId: analysisBaseNodeId, moves });
        event.dataTransfer.setData('application/x-rooktree-line', payload);
        event.dataTransfer.setData('text/plain', moves.join(' '));
        event.dataTransfer.effectAllowed = 'copy';
    };

    const handleDrop = (event, targetNodeId = null) => {
        event.preventDefault();
        event.stopPropagation();
        setDragOverTree(false);
        const raw = event.dataTransfer.getData('application/x-rooktree-line');
        if (!raw) return;
        try {
            const payload = JSON.parse(raw);
            addLineToTree(targetNodeId || payload.fromNodeId || activeRep.rootId, payload.moves, true);
        } catch (error) {
            setToast(error.message || 'Could not add that line.');
        }
    };

    const createFolder = () => {
        setRepertoireNameInput('New repertoire');
        setRepertoireColorInput('#4778e8');
        setRepertoireSideInput('white');
        setRepertoirePgnInput('');
        setRepertoirePgnFile(null);
        setRepertoireModal({ mode: 'create' });
    };

    const renameFolder = (repertoire = activeRep) => {
        if (!repertoire) return;
        setRepertoireNameInput(repertoire.name);
        setRepertoireColorInput(repertoire.color || '#4778e8');
        setRepertoireSideInput(repertoire.side === 'black' ? 'black' : 'white');
        setRepertoirePgnInput('');
        setRepertoirePgnFile(null);
        setRepertoireModal({ mode: 'edit', repertoireId: repertoire.id });
    };

    const saveRepertoireModal = async () => {
        const name = repertoireNameInput.trim();
        if (!name) {
            setToast('Give your repertoire a name first.');
            return;
        }

        if (repertoireModal?.mode === 'edit') {
            const existing = workspace.repertoires.find(item => item.id === repertoireModal.repertoireId);
            if (!existing) return;
            updateRepertoire({ ...existing, name, color: repertoireColorInput, side: repertoireSideInput, updatedAt: Date.now() });
            if (existing.id === workspace.activeRepId) setOrientation(repertoireSideInput);
            setRepertoireModal(null);
            setToast('Repertoire updated');
            return;
        }

        try {
            let repertoire = createRepertoire(name);
            repertoire.color = repertoireColorInput;
            repertoire.side = repertoireSideInput;
            const pgn = repertoirePgnFile ? await repertoirePgnFile.text() : repertoirePgnInput.trim();
            if (pgn) {
                const result = importPgnIntoRepertoire(repertoire, pgn);
                if (result.imported === 0) throw new Error(result.errors[0] || 'No PGN games found in the supplied text.');
                repertoire = { ...result.repertoire, color: repertoireColorInput, side: repertoireSideInput };
            }
            setWorkspace(previous => ({ ...previous, repertoires: [...previous.repertoires, repertoire], activeRepId: repertoire.id }));
            setRepertoireModal(null);
            setToast(pgn ? 'Repertoire created and PGN imported' : 'Repertoire created');
        } catch (error) {
            setToast(error.message || 'Could not create repertoire.');
        }
    };

    const deleteFolder = (repertoire) => {
        if (workspace.repertoires.length < 2) return;
        const remaining = workspace.repertoires.filter(item => item.id !== repertoire.id);
        setWorkspace(previous => ({
            ...previous,
            repertoires: remaining,
            activeRepId: previous.activeRepId === repertoire.id ? remaining[0].id : previous.activeRepId
        }));
        setToast('Repertoire deleted');
    };

    const exportPgnFile = () => {
        if (!activeRep) return;
        saveDownload(`${activeRep.name.toLowerCase().replace(/[^a-z0-9]+/g, '-') || 'repertoire'}.pgn`, exportPgn(activeRep), 'application/x-chess-pgn');
        setToast('PGN exported');
    };

    const exportJsonFile = () => {
        const backup = {
            format: 'rooktree-workspace-v1',
            exportedAt: new Date().toISOString(),
            repertoires: workspace.repertoires,
            settings: workspace.settings || {},
            trainingProgress: workspace.trainingProgress || {}
        };
        saveDownload('rooktree-backup.json', JSON.stringify(backup, null, 2), 'application/json');
        setToast('Complete workspace backup exported');
    };

    const handleFileImport = async (event) => {
        const file = event.target.files?.[0];
        event.target.value = '';
        if (!file) return;
        const text = await file.text();

        try {
            if (file.name.toLowerCase().endsWith('.json')) {
                const backup = JSON.parse(text);
                const incoming = backup.repertoires || (backup.format === 'rooktree-repertoire-v1' && backup.repertoire ? [backup.repertoire] : null);
                if (!Array.isArray(incoming) || !incoming.every(item => item?.id && item?.rootId && item?.nodes)) {
                    throw new Error('This is not a valid Rooktree JSON backup.');
                }
                const copies = incoming.map(item => ({ ...item, id: uid('rep'), name: `${item.name || 'Imported repertoire'} · copy` }));
                const importedSettings = backup.settings || {};
                if (importedSettings.boardTheme) setBoardTheme(importedSettings.boardTheme);
                if (typeof importedSettings.analysisArrowColor === 'string') setAnalysisArrowColor(importedSettings.analysisArrowColor);
                if (Number(importedSettings.engineDepth)) setEngineDepth(Number(importedSettings.engineDepth));
                if (Number(importedSettings.engineVariations)) setEngineVariations(Number(importedSettings.engineVariations));
                if (typeof importedSettings.autoCapture === 'boolean') setCaptureMoves(importedSettings.autoCapture);
                if (importedSettings.explorerSource) setExplorerSource(importedSettings.explorerSource);
                if (importedSettings.ratings) setRatingFilter(importedSettings.ratings);
                if (Array.isArray(importedSettings.speeds)) setSpeedFilter(importedSettings.speeds);
                if (Number(importedSettings.analysisWidth)) setAnalysisWidth(Number(importedSettings.analysisWidth));
                if (Number(importedSettings.boardSize)) setBoardSize(Number(importedSettings.boardSize));
                if (Number(importedSettings.treeZoom)) setZoom(Number(importedSettings.treeZoom));
                if (typeof importedSettings.collapsedSidebar === 'boolean') setCollapsedSidebar(importedSettings.collapsedSidebar);
                if (importedSettings.appMode === 'build' || importedSettings.appMode === 'train') setAppMode(importedSettings.appMode);
                if (importedSettings.mobileView === 'board' || importedSettings.mobileView === 'tree') setMobileView(importedSettings.mobileView);
                if (importedSettings.orientation === 'white' || importedSettings.orientation === 'black') setOrientation(importedSettings.orientation);
                if (typeof importedSettings.darkMode === 'boolean') setSetting('darkMode', importedSettings.darkMode);
                setWorkspace(previous => {
                    const restoredProgress = { ...(previous.trainingProgress || {}) };
                    copies.forEach((copy, index) => {
                        const originalId = incoming[index].id;
                        if (backup.trainingProgress?.[originalId]) restoredProgress[copy.id] = backup.trainingProgress[originalId];
                    });
                    return {
                        ...previous,
                        repertoires: [...previous.repertoires, ...copies],
                        activeRepId: copies[0].id,
                        settings: { ...(previous.settings || {}), ...importedSettings },
                        trainingProgress: restoredProgress
                    };
                });
                setToast(`${copies.length} repertoire${copies.length === 1 ? '' : 's'} restored`);
            } else {
                const result = importPgnIntoRepertoire(activeRep, text);
                if (result.imported === 0) throw new Error(result.errors[0] || 'No PGN games found in the file.');
                updateRepertoire(result.repertoire);
                setSelectedNodeId(result.repertoire.rootId);
                setAnalysisBaseNodeId(result.repertoire.rootId);
                setAnalysisFen(result.repertoire.rootFen || START_FEN);
                setAnalysisMoves([]);
                setToast(`Imported ${result.imported} game${result.imported === 1 ? '' : 's'}${result.skipped ? ` · skipped ${result.skipped}` : ''}`);
            }
        } catch (error) {
            setToast(error.message || 'Could not import that file.');
        }
    };

    const loadExplorer = useCallback(async () => {
        if (!analysisFen) return;
        databaseAbortRef.current?.abort();
        if (!lichessToken.trim()) {
            setDatabase(null);
            setDatabaseFen(null);
            setDatabaseError('Sign in with Lichess to load the opening databases. Your account is only used to authorize these Explorer requests.');
            setDatabaseBusy(false);
            return;
        }
        const controller = new AbortController();
        databaseAbortRef.current = controller;
        setDatabaseFen(null);
        setDatabaseBusy(true);
        setDatabaseError('');
        const endpoint = explorerSource === 'masters' ? 'masters' : 'lichess';
        const params = new URLSearchParams({
            variant: 'standard',
            fen: analysisFen,
            moves: '16',
            topGames: '0',
            recentGames: '0'
        });
        if (explorerSource === 'lichess') {
            if (ratingFilter === '2000+') params.set('ratings', '2000,2200,2500');
            if (speedFilter.length) params.set('speeds', speedFilter.join(','));
        }

        try {
            const response = await fetch(`https://explorer.lichess.org/${endpoint}?${params.toString()}`, {
                signal: controller.signal,
                headers: { Authorization: `Bearer ${lichessToken.trim()}` }
            });
            if (!response.ok) throw new Error(`Lichess returned ${response.status}.`);
            const data = await response.json();
            setDatabase(data);
            setDatabaseFen(analysisFen);
        } catch (error) {
            if (error.name !== 'AbortError') {
                setDatabase(null);
                setDatabaseError(error.message || 'Could not load opening data.');
            }
        } finally {
            if (databaseAbortRef.current === controller) setDatabaseBusy(false);
        }
    }, [analysisFen, explorerSource, ratingFilter, speedFilter, lichessToken]);

    useEffect(() => {
        if (appMode !== 'build') return undefined;
        const timer = window.setTimeout(loadExplorer, 420);
        return () => window.clearTimeout(timer);
    }, [appMode, loadExplorer]);

    const getDbStats = (move) => {
        const white = Number(move.white || 0);
        const draws = Number(move.draws || 0);
        const black = Number(move.black || 0);
        const total = white + draws + black;
        const sideToMove = analysisFen.split(' ')[1] || 'w';
        const wins = sideToMove === 'w' ? white : black;
        const losses = sideToMove === 'w' ? black : white;
        return {
            total,
            winPct: total ? wins / total * 100 : 0,
            drawPct: total ? draws / total * 100 : 0,
            lossPct: total ? losses / total * 100 : 0,
            scorePct: total ? (wins + draws / 2) / total * 100 : 0,
            whitePct: total ? white / total * 100 : 0,
            drawPctAbsolute: total ? draws / total * 100 : 0,
            blackPct: total ? black / total * 100 : 0,
            averageRating: Number(move.averageRating || 0)
        };
    };

    const sortedDatabaseMoves = useMemo(() => {
        const rows = (database?.moves || []).map(move => ({ ...move, stats: getDbStats(move) }));
        return rows.sort((a, b) => b.stats.total - a.stats.total);
    }, [database, analysisFen]);

    useEffect(() => {
        if (appMode !== 'build' || !engineAvailable || !database || databaseFen !== analysisFen || !sortedDatabaseMoves.length) {
            setDatabaseEvaluations({});
            return undefined;
        }

        const runId = ++databaseEvalRunRef.current;
        let cancelled = false;
        setDatabaseEvaluations({});
        const timer = window.setTimeout(async () => {
            try {
                if (!databaseEngineRef.current) databaseEngineRef.current = new LocalEngine(() => {});
                const engine = databaseEngineRef.current;
                await engine.start();
                for (const candidate of sortedDatabaseMoves.slice(0, 8)) {
                    if (cancelled || runId !== databaseEvalRunRef.current) return;
                    const game = new Chess(analysisFen);
                    const move = game.move({
                        from: candidate.uci.slice(0, 2),
                        to: candidate.uci.slice(2, 4),
                        ...(candidate.uci.length > 4 ? { promotion: candidate.uci[4] } : {})
                    });
                    if (!move) continue;
                    const childFen = game.fen();
                    const result = await engine.analyse(childFen, engineDepth, null, 1);
                    if (cancelled || runId !== databaseEvalRunRef.current) return;
                    const whiteToMove = childFen.split(' ')[1] === 'w';
                    setDatabaseEvaluations(previous => ({
                        ...previous,
                        [candidate.uci]: {
                            score: result.score === null || result.score === undefined ? null : (whiteToMove ? result.score : -result.score),
                            mate: result.mate === null || result.mate === undefined ? null : (whiteToMove ? result.mate : -result.mate),
                            depth: result.info?.depth || engineDepth
                        }
                    }));
                }
            } catch (error) {
                if (!cancelled) console.warn('Could not evaluate database moves.', error);
            }
        }, 500);

        return () => {
            cancelled = true;
            window.clearTimeout(timer);
            databaseEvalRunRef.current += 1;
            databaseEngineRef.current?.stop();
        };
    }, [appMode, engineAvailable, database, databaseFen, analysisFen, engineDepth, sortedDatabaseMoves]);

    const ensureEngine = () => {
        if (!engineRef.current) engineRef.current = new LocalEngine(setEngineStatus);
        return engineRef.current;
    };

    const analyzeCurrentPosition = useCallback(async () => {
        const requestId = ++engineRunIdRef.current;
        setEngineBusy(true);
        setEngineProgress(null);
        setEngineResult(null);
        try {
            const reportProgress = info => {
                if (requestId === engineRunIdRef.current) {
                    setEngineProgress(info);
                    setEngineLiveVariations(info.variations || []);
                }
            };
            const result = await ensureEngine().analyse(analysisFen, engineDepth, reportProgress, engineVariations);
            if (requestId !== engineRunIdRef.current) return;
            setEngineResult(result);
            setEngineStatus('Stockfish ready');
        } catch (error) {
            if (requestId === engineRunIdRef.current) {
                setToast(error.message || 'Engine analysis failed.');
                setEngineStatus('Engine unavailable');
            }
        } finally {
            if (requestId === engineRunIdRef.current) setEngineBusy(false);
        }
    }, [analysisFen, engineDepth, engineVariations]);

    useEffect(() => {
        if (previousAnalysisFenRef.current === analysisFen) return;
        previousAnalysisFenRef.current = analysisFen;
        engineRunIdRef.current += 1;
        engineRef.current?.stop();
        setEngineResult(null);
        setEngineProgress(null);
        setEngineLiveVariations([]);
        setEngineBusy(false);
    }, [analysisFen]);

    useEffect(() => {
        let alive = true;
        engineFilesAvailable().then(available => {
            if (!alive) return;
            setEngineAvailable(available);
            setEngineStatus(available ? 'Stockfish ready' : 'Engine not installed');
        });
        return () => { alive = false; };
    }, []);

    useEffect(() => {
        if (appMode !== 'build' || !engineAvailable) return undefined;
        const timer = window.setTimeout(() => analyzeCurrentPosition(), 260);
        return () => window.clearTimeout(timer);
    }, [appMode, engineAvailable, analysisFen, engineDepth, engineVariations, analyzeCurrentPosition]);


    const playUciMove = (uci) => {
        try {
            const game = new Chess(analysisFen);
            const move = game.move({
                from: uci.slice(0, 2),
                to: uci.slice(2, 4),
                ...(uci.length > 4 ? { promotion: uci[4] } : {})
            });
            if (!move) return;
            playBoardMoveSound(move, moveSounds);
            const nextMoves = [...analysisMoves, { ...move, before: move.before, after: move.after, uci: moveToUci(move) }];
            setAnalysisFen(game.fen());
            setAnalysisMoves(nextMoves);
            setRedoMoves([]);
            if (captureMoves) {
                const result = addUciLine(activeRep, analysisBaseNodeId || activeRep.rootId, nextMoves.map(item => item.uci));
                updateRepertoire(result.repertoire);
                setSelectedNodeId(result.finalNodeId);
            }
        } catch {
            setToast('That database move is no longer legal in this position.');
        }
    };

    const loginWithLichess = async () => {
        try {
            setLichessAuthBusy(true);
            await beginLichessLogin();
        } catch (error) {
            setLichessAuthBusy(false);
            setToast(error.message || 'Could not start Lichess sign-in.');
        }
    };

    const logoutOfLichess = () => {
        const token = lichessToken;
        removeSavedLichessToken();
        setLichessToken('');
        setDatabase(null);
        setDatabaseError('Sign in with Lichess to load opening database results.');
        if (token) {
            fetch('https://lichess.org/api/token', {
                method: 'DELETE',
                headers: { Authorization: `Bearer ${token}` }
            }).catch(() => {});
        }
        setToast('Lichess disconnected');
    };

    const updateEngineDepth = value => {
        setEngineDepth(value);
        setSetting('engineDepth', value);
    };

    const updateEngineVariations = value => {
        setEngineVariations(value);
        setSetting('engineVariations', value);
    };

    const updateBoardTheme = value => {
        setBoardTheme(value);
        setSetting('boardTheme', value);
    };

    const updateAnalysisArrowColor = value => {
        setAnalysisArrowColor(value);
        setSetting('analysisArrowColor', value);
    };

    const updateAutoCapture = value => {
        setCaptureMoves(value);
        setSetting('autoCapture', value);
    };

    const toggleSpeed = (speed) => {
        setSpeedFilter(previous => previous.includes(speed) ? previous.filter(item => item !== speed) : [...previous, speed]);
    };

    const removeTreeNode = (nodeId) => {
        if (!activeRep || nodeId === activeRep.rootId) return;
        const updated = removePosition(activeRep, nodeId);
        updateRepertoire(updated);
        if (!updated.nodes[selectedNodeId]) {
            changeSelectedPosition(updated.rootId);
        }
        setToast('Position removed');
    };

    const copyFen = async () => {
        try {
            await navigator.clipboard.writeText(analysisFen);
            setToast('FEN copied');
        } catch {
            setToast('Clipboard access is unavailable in this browser.');
        }
    };

    const graphDropProps = {
        onDragOver: event => { event.preventDefault(); setDragOverTree(true); },
        onDragLeave: event => {
            if (event.currentTarget === event.target) setDragOverTree(false);
        },
        onDrop: event => handleDrop(event)
    };

    const handleResetAnalysis = () => {
        if (!analysisBaseNodeId || !activeRep?.nodes?.[analysisBaseNodeId]) return;
        const undoneMove = analysisMoves.at(-1) || (analysisBaseNodeId !== activeRep.rootId ? getMoveForTreeNode(analysisBaseNodeId) : null);
        if (undoneMove) playBoardMoveSound(undoneMove, moveSounds);
        setAnalysisFen(activeRep.nodes[analysisBaseNodeId].fen);
        setAnalysisMoves([]);
        setRedoMoves([]);
        setEngineResult(null);
        setEngineLiveVariations([]);
    };

    const getMoveNumber = () => {
        const game = new Chess(analysisFen);
        return `${game.moveNumber()}${game.turn() === 'w' ? '.' : '…'}`;
    };

    const getPvSan = (fen, pv) => {
        if (!pv) return '';
        const game = new Chess(fen);
        const sans = [];
        for (const uci of pv.split(' ').slice(0, 8)) {
            if (!/^[a-h][1-8][a-h][1-8][qrbn]?$/.test(uci)) break;
            try {
                const move = game.move({ from: uci.slice(0, 2), to: uci.slice(2, 4), ...(uci.length > 4 ? { promotion: uci[4] } : {}) });
                sans.push(move.san);
            } catch {
                break;
            }
        }
        return sans.join(' ');
    };

    const visibleEngineVariations = engineLiveVariations.length ? engineLiveVariations : (engineResult?.variations || []);
    const formatVariationScore = variation => {
        if (variation?.mate !== null && variation?.mate !== undefined) {
            const whiteMate = analysisFen.split(' ')[1] === 'w' ? variation.mate : -variation.mate;
            return `#${Math.abs(whiteMate)} ${whiteMate > 0 ? 'White' : 'Black'}`;
        }
        if (variation?.score === null || variation?.score === undefined) return '—';
        const score = analysisFen.split(' ')[1] === 'w' ? variation.score : -variation.score;
        return `${score >= 0 ? '+' : ''}${score.toFixed(2)}`;
    };

    const formatDatabaseEval = evaluation => {
        if (!evaluation) return engineAvailable ? '…' : '—';
        if (evaluation.mate !== null && evaluation.mate !== undefined) return `${evaluation.mate > 0 ? '+' : '−'}#${Math.abs(evaluation.mate)}`;
        if (evaluation.score === null || evaluation.score === undefined) return '—';
        return `${evaluation.score >= 0 ? '+' : ''}${evaluation.score.toFixed(1)}`;
    };

    const engineArrows = useMemo(() => {
        const variations = visibleEngineVariations.slice(0, engineVariations);
        // UCI scores are already expressed from the side-to-move's perspective.
        // Compare them directly so arrow strength is correct for both White and Black.
        const scoreForSizing = variation => {
            if (variation?.mate !== null && variation?.mate !== undefined) {
                const distance = Math.max(1, Math.abs(variation.mate));
                return variation.mate > 0 ? 10 + 1 / distance : -10 - 1 / distance;
            }
            return Number.isFinite(variation?.score) ? variation.score : -100;
        };
        const bestScore = variations.length ? Math.max(...variations.map(scoreForSizing)) : 0;
        return variations.flatMap(variation => {
            const firstMove = variation.pv?.trim().split(/\s+/)[0] || '';
            if (!/^[a-h][1-8][a-h][1-8][qrbn]?$/.test(firstMove)) return [];
            const scoreGap = Math.max(0, bestScore - scoreForSizing(variation));
            const lineWidth = Math.max(2, Math.min(13, 2 + 11 * Math.exp(-scoreGap / 0.55)));
            const brushWidth = Math.max(2, Math.min(13, Math.round(lineWidth)));
            return [{ orig: firstMove.slice(0, 2), dest: firstMove.slice(2, 4), brush: `engineEval${brushWidth}` }];
        });
    }, [visibleEngineVariations, engineVariations, analysisFen]);

    const boardTreeNodeId = analysisMoves.length ? getCurrentTreeNodeId() : selectedNodeId;
    const boardTreeNode = activeRep?.nodes?.[boardTreeNodeId];
    const boardPositionLabel = analysisMoves.length
        ? analysisMoves.at(-1).san
        : (boardTreeNodeId === activeRep?.rootId ? 'Starting position' : graph?.primaryEdge.get(boardTreeNodeId)?.san || 'Position');

    const resizeWorkspace = clientX => {
        const workspaceElement = workspaceRef.current;
        const bounds = workspaceElement?.getBoundingClientRect();
        if (!workspaceElement || !bounds) return;
        const style = window.getComputedStyle(workspaceElement);
        const leftPadding = parseFloat(style.paddingLeft) || 0;
        const rightPadding = parseFloat(style.paddingRight) || 0;
        const available = Math.max(220, bounds.width - leftPadding - rightPadding - 420 - 20);
        const proposed = clientX - bounds.left - leftPadding;
        const value = Math.max(Math.min(320, available), Math.min(available, proposed));
        workspaceElement.style.gridTemplateColumns = `${value}px 10px minmax(0, 1fr)`;
        if (splitterDragRef.current) splitterDragRef.current.value = value;
    };

    const resizeBoardPanel = clientY => {
        const column = analysisColumnRef.current;
        const card = boardCardRef.current;
        if (!column || !card) return;
        const columnBounds = column.getBoundingClientRect();
        const cardBounds = card.getBoundingClientRect();
        const chromeHeight = splitterDragRef.current?.chromeHeight ?? 110;
        const maxSize = Math.max(220, Math.min(680, columnBounds.width - 28, columnBounds.height - chromeHeight - 130));
        const proposed = clientY - cardBounds.top - chromeHeight;
        const value = Math.max(220, Math.min(maxSize, proposed));
        column.style.setProperty('--board-size', `${value}px`);
        if (splitterDragRef.current) splitterDragRef.current.value = value;
    };

    const finishSplitterDrag = pointerId => {
        const drag = splitterDragRef.current;
        if (!drag || (pointerId !== null && pointerId !== undefined && drag.pointerId !== pointerId)) return;
        window.removeEventListener('pointermove', drag.onMove);
        window.removeEventListener('pointerup', drag.onUp);
        window.removeEventListener('pointercancel', drag.onCancel);
        window.removeEventListener('blur', drag.onBlur);
        if (drag.kind === 'workspace') {
            setAnalysisWidth(drag.value);
            setWorkspaceResizing(false);
        } else {
            setBoardSize(drag.value);
            setBoardResizing(false);
        }
        splitterDragRef.current = null;
    };

    const startSplitterDrag = (event, kind) => {
        event.preventDefault();
        const handle = event.currentTarget;
        const pointerId = event.pointerId;
        if (splitterDragRef.current) finishSplitterDrag(null);
        try { handle.setPointerCapture(pointerId); } catch { /* Window listeners still handle the drag. */ }
        const cardBounds = boardCardRef.current?.getBoundingClientRect();
        const boardBounds = boardInnerRef.current?.getBoundingClientRect();
        const drag = {
            kind,
            pointerId,
            value: kind === 'workspace' ? analysisWidth : boardSize,
            chromeHeight: cardBounds && boardBounds ? cardBounds.height - boardBounds.height : 110,
            onMove: moveEvent => {
                if (moveEvent.pointerId !== pointerId) return;
                moveEvent.preventDefault();
                if (kind === 'workspace') resizeWorkspace(moveEvent.clientX);
                else resizeBoardPanel(moveEvent.clientY);
            },
            onUp: upEvent => finishSplitterDrag(upEvent.pointerId),
            onCancel: cancelEvent => finishSplitterDrag(cancelEvent.pointerId),
            onBlur: () => finishSplitterDrag(null)
        };
        splitterDragRef.current = drag;
        window.addEventListener('pointermove', drag.onMove, { passive: false });
        window.addEventListener('pointerup', drag.onUp);
        window.addEventListener('pointercancel', drag.onCancel);
        window.addEventListener('blur', drag.onBlur);
        if (kind === 'workspace') {
            setWorkspaceResizing(true);
            resizeWorkspace(event.clientX);
        } else {
            setBoardResizing(true);
            resizeBoardPanel(event.clientY);
        }
    };

    const startWorkspaceResize = event => startSplitterDrag(event, 'workspace');
    const startBoardResize = event => startSplitterDrag(event, 'board');

    const toggleTreeBranch = nodeId => {
        const node = activeRep?.nodes?.[nodeId];
        if (!node?.children?.length) return;
        const updated = cloneRepertoire(activeRep);
        updated.nodes[nodeId].collapsed = !updated.nodes[nodeId].collapsed;
        updated.updatedAt = Date.now();
        updateRepertoire(updated);
    };

    const stopEngineAnalysis = () => {
        engineRunIdRef.current += 1;
        engineRef.current?.stop();
        setEngineBusy(false);
        setEngineProgress(null);
        setEngineLiveVariations([]);
    };

    return (
        <div className={`app-shell ${darkMode ? 'theme-dark' : ''}`}>
            <SideNav
                repertoires={workspace.repertoires}
                activeRepId={workspace.activeRepId}
                onSelect={id => setWorkspace(previous => ({ ...previous, activeRepId: id }))}
                onCreate={createFolder}
                onRename={renameFolder}
                onDelete={deleteFolder}
                collapsed={collapsedSidebar}
                onToggle={() => setCollapsedSidebar(value => !value)}
                mobileView={mobileView}
                onMobileViewChange={setMobileView}
                appMode={appMode}
                onAppModeChange={setAppMode}
                onImport={() => fileInputRef.current?.click()}
                onExportPgn={exportPgnFile}
                onExportJson={exportJsonFile}
                onSettings={() => setShowSettings(true)}
                onHelp={() => setShowHelp(true)}
                darkMode={darkMode}
                onToggleTheme={() => setSetting('darkMode', !darkMode)}
            />

            <div className="main-shell">
                <Header
                    activeRep={activeRep}
                    onImport={() => fileInputRef.current?.click()}
                    onExportPgn={exportPgnFile}
                    onExportJson={exportJsonFile}
                    onRename={() => renameFolder(activeRep)}
                    onHelp={() => setShowHelp(true)}
                    darkMode={darkMode}
                    onToggleTheme={() => setSetting('darkMode', !darkMode)}
                />
                <input ref={fileInputRef} className="visually-hidden" type="file" accept=".pgn,.txt,.json,application/json,text/plain" onChange={handleFileImport} />

                <main className={`workspace ${appMode === 'train' ? 'practice-workspace' : `mobile-view-${mobileView}`} ${workspaceResizing ? 'workspace-resizing' : ''} ${boardResizing ? 'board-resizing' : ''}`} ref={workspaceRef} style={{ gridTemplateColumns: appMode === 'build' ? `${analysisWidth}px 10px minmax(0, 1fr)` : 'minmax(0, 1fr)' }}>
                    {appMode === 'build' ? <>
                    <section className="analysis-column" ref={analysisColumnRef} style={{ "--board-size": `${boardSize}px` }}>
                        <div className="board-card" ref={boardCardRef}>
                            <div className="board-card-top">
                                <div className="board-position-label">
                                    <span className="position-number">{getMoveNumber()}</span>
                                    <strong>{boardPositionLabel}</strong>
                                    <span className="position-muted">· {analysisFen.split(' ')[1] === 'w' ? 'White' : 'Black'} to move</span>
                                </div>
                                <div className="board-top-actions">
                                    {boardTreeNode && boardTreeNode.id !== activeRep?.rootId && (
                                        <>
                                            <button className="small-button board-note-action board-priority-action" onClick={() => adjustMovePriority(boardTreeNode.id, 'up')} title="Increase move priority one place" aria-label="Increase move priority one place"><ArrowUp size={13} /></button>
                                            <button className="small-button board-note-action board-priority-action" onClick={() => adjustMovePriority(boardTreeNode.id, 'mainline')} title="Make this move the mainline" aria-label="Make this move the mainline"><ChevronsUp size={14} /></button>
                                            <button className="small-button board-note-action" onClick={() => openMoveNote(boardTreeNode.id)}><StickyNote size={13} /> {boardTreeNode.note?.trim() ? 'Edit note' : 'Add note'}</button>
                                        </>
                                    )}
                                    <button className="plain-icon-button" onClick={copyFen} title="Copy current FEN"><Copy size={15} /></button>
                                </div>
                            </div>
                            <div className="board-stage">
                                <div className="board-inner" ref={boardInnerRef}>
                                    <ChessBoard
                                        fen={analysisFen}
                                        orientation={orientation}
                                        lastMove={analysisMoves.length ? [analysisMoves.at(-1).from, analysisMoves.at(-1).to] : undefined}
                                        onMove={handleBoardMove}
                                        arrows={engineArrows}
                                        boardTheme={boardTheme}
                                        arrowColor={analysisArrowColor}
                                    />
                                </div>
                            </div>
                            <div className="board-controls">
                                <div className="board-nav-buttons" title="Keyboard: ← previous · → next · ↑ start · ↓ end">
                                    <button className="square-button" onClick={handleResetAnalysis} title="Reset to selected tree position"><Layers3 size={15} /></button>
                                    <button className="square-button" onClick={undoAnalysisMove} disabled={!analysisMoves.length && (!analysisBaseNodeId || analysisBaseNodeId === activeRep?.rootId)} title="Previous move"><ChevronLeft size={17} /></button>
                                    <button className="square-button" onClick={redoAnalysisMove} disabled={!redoMoves.length && !(activeRep?.nodes?.[getCurrentTreeNodeId()]?.children?.length)} title="Next move"><ChevronRight size={17} /></button>
                                    <button className="square-button" onClick={() => setOrientation(value => value === 'white' ? 'black' : 'white')} title="Flip board"><RefreshCw size={15} /></button>
                                </div>
                                <div className="capture-control">
                                    <button className={`capture-toggle ${captureMoves ? 'enabled' : ''}`} onClick={toggleCaptureMoves}>
                                        <span className="toggle-track"><span /></span>
                                        Capture moves
                                    </button>
                                </div>
                            </div>
                            {!captureMoves && <div className="move-strip">
                                <div className="move-strip-head">
                                    <span>ANALYSIS LINE</span>
                                    <button className="text-button" onClick={() => addLineToTree(analysisBaseNodeId, analysisMoves.map(move => move.uci))} disabled={!analysisMoves.length}>
                                        <Plus size={13} /> Add line
                                    </button>
                                </div>
                                <MoveList moves={analysisMoves} onJump={jumpToMove} onDragLine={dragMoveLine} onCapture={() => addLineToTree(analysisBaseNodeId, analysisMoves.map(move => move.uci))} />
                            </div>}
                        </div>




                        <div
                            className={`board-data-splitter ${boardResizing ? 'resizing' : ''}`}
                            role="separator"
                            aria-label="Resize board and database panels"
                            aria-orientation="horizontal"
                            onPointerDown={startBoardResize}
                            title="Drag to resize the board and database area"
                        ><span /></div>

                        <div className="data-panel">
                            <div className="panel-content explorer-panel database-scroll-content">
                                    <div className="database-engine-section">
                                        <div className="database-engine-title">
                                            <div><span className="eyebrow">POSITION ANALYSIS</span><strong><span className="engine-status-dot" /> Stockfish</strong></div>
                                            <div className="database-engine-actions">
                                                <span>{engineBusy ? `Depth ${engineProgress?.depth || '…'}` : engineResult?.info?.depth ? `Depth ${engineResult.info.depth}` : engineStatus}</span>
                                                {engineBusy ? (
                                                    <button className="plain-icon-button" onClick={stopEngineAnalysis} title="Stop engine analysis"><X size={14} /></button>
                                                ) : (
                                                    <button className="plain-icon-button" onClick={analyzeCurrentPosition} disabled={!engineAvailable} title="Analyse current position"><RefreshCw size={14} /></button>
                                                )}
                                            </div>
                                        </div>
                                        <div className="engine-lines-card database-engine-card">
                                            {visibleEngineVariations.slice(0, engineVariations).map((variation, index) => {
                                                const firstMove = variation.pv?.trim().split(/\s+/)[0];
                                                return (
                                                    <button className="engine-line-row" key={`${variation.multiPv || index + 1}-${variation.pv}`} onClick={() => firstMove && playUciMove(firstMove)}>
                                                        <span className={`engine-line-dot level-${index + 1}`} />
                                                        <strong>{formatVariationScore(variation)}</strong>
                                                        <span>{getPvSan(analysisFen, variation.pv || '')}</span>
                                                        <ChevronRight size={14} />
                                                    </button>
                                                );
                                            })}
                                            {!visibleEngineVariations.length && (
                                                <div className="engine-empty-state">{engineAvailable ? 'Analyse this position to see the strongest continuations.' : 'Install Stockfish to enable local position analysis.'}</div>
                                            )}
                                        </div>
                                    </div>
                                    <div className="explorer-toolbar">
                                        <div className="segmented-tabs">
                                            <button className={explorerSource === 'lichess' ? 'active' : ''} onClick={() => setExplorerSource('lichess')}>Lichess</button>
                                            <button className={explorerSource === 'masters' ? 'active' : ''} onClick={() => setExplorerSource('masters')}>Masters</button>
                                        </div>
                                        <div className="explorer-filters">
                                            {explorerSource === 'lichess' && (
                                                <button className={`rating-filter-button ${ratingFilter === '2000+' ? 'active' : ''}`} onClick={() => setRatingFilter(value => value === '2000+' ? 'all' : '2000+')} title="Toggle games by players rated 2000 and above">
                                                    2000+
                                                </button>
                                            )}
                                            <button className="plain-icon-button" onClick={loadExplorer} title="Refresh database"><RefreshCw size={14} /></button>
                                            {lichessToken ? (
                                                <button className="token-button connected" onClick={logoutOfLichess} title="Disconnect Lichess"><LogOut size={13} /> Connected</button>
                                            ) : (
                                                <button className="token-button" onClick={loginWithLichess} disabled={lichessAuthBusy} title="Sign in with Lichess">{lichessAuthBusy ? <span className="spinner" /> : <LogIn size={13} />} {lichessAuthBusy ? 'Connecting…' : 'Sign in'}</button>
                                            )}
                                        </div>
                                    </div>
                                    {explorerSource === 'lichess' && (
                                        <div className="speed-filters">
                                            <span>Time controls</span>
                                            {['bullet', 'blitz', 'rapid', 'classical'].map(speed => (
                                                <label key={speed} className={speedFilter.includes(speed) ? 'speed-chip selected' : 'speed-chip'}>
                                                    <input type="checkbox" checked={speedFilter.includes(speed)} onChange={() => toggleSpeed(speed)} />
                                                    {speed}
                                                </label>
                                            ))}
                                        </div>
                                    )}
                                    <ExplorerStats data={database} />
                                    {databaseBusy ? (
                                        <div className="loading-row"><span className="spinner" /> Loading opening data…</div>
                                    ) : databaseError ? (
                                        <div className="empty-panel error-panel"><Info size={16} /><span>{databaseError}</span>{!lichessToken && <button className="inline-link-button" onClick={loginWithLichess}>Sign in</button>}</div>
                                    ) : sortedDatabaseMoves.length ? (
                                        <div className="database-moves">
                                            {sortedDatabaseMoves.slice(0, 8).map(move => (
                                                <div
                                                    className="database-move"
                                                    key={move.uci}
                                                    role="button"
                                                    tabIndex={0}
                                                    onClick={() => playUciMove(move.uci)}
                                                    onKeyDown={event => { if (event.key === 'Enter' || event.key === ' ') { event.preventDefault(); playUciMove(move.uci); } }}
                                                    title={`Play ${move.san} on the analysis board`}
                                                >
                                                    <button className="db-play" onClick={event => { event.stopPropagation(); playUciMove(move.uci); }} title={`Play ${move.san}`}><Play size={12} /></button>
                                                    <strong className="db-san">{move.san}</strong>
                                                    <div className="db-result-bar" title={`White ${move.stats.whitePct.toFixed(1)}% · Draw ${move.stats.drawPctAbsolute.toFixed(1)}% · Black ${move.stats.blackPct.toFixed(1)}%`}>
                                                        <span className="bar-win" style={{ width: `${move.stats.whitePct}%` }}>{move.stats.whitePct >= 12 && <b>{move.stats.whitePct.toFixed(0)}%</b>}</span>
                                                        <span className="bar-draw" style={{ width: `${move.stats.drawPctAbsolute}%` }}>{move.stats.drawPctAbsolute >= 12 && <b>{move.stats.drawPctAbsolute.toFixed(0)}%</b>}</span>
                                                        <span className="bar-loss" style={{ width: `${move.stats.blackPct}%` }}>{move.stats.blackPct >= 12 && <b>{move.stats.blackPct.toFixed(0)}%</b>}</span>
                                                    </div>
                                                    <div className="db-rating" title="Average player rating in this move's database games"><b>{move.stats.averageRating ? Math.round(move.stats.averageRating).toLocaleString() : '—'}</b><span>avg Elo</span></div>
                                                    <div className="db-eval" title={databaseEvaluations[move.uci] ? `Stockfish depth ${databaseEvaluations[move.uci].depth} after ${move.san}` : `Stockfish evaluation after ${move.san}`}><b>{formatDatabaseEval(databaseEvaluations[move.uci])}</b><span>eval</span></div>
                                                    <div className="db-games"><b>{formatGameCount(move.stats.total)}</b><span>games</span></div>
                                                </div>
                                            ))}
                                        </div>
                                    ) : (
                                        <div className="empty-panel"><Database size={17} /><span>No games found for this position and filter.</span></div>
                                    )}
                                    <div className="explorer-footer">
                                        <span><ShieldCheck size={13} /> {explorerSource === 'masters' ? 'Masters database · historical master games' : 'Lichess rated games · public opening explorer'}</span>
                                    </div>
                                </div>
                        </div>
                    </section>

                    <div
                        className="workspace-splitter"
                        role="separator"
                        aria-label="Resize analysis and repertoire panels"
                        aria-orientation="vertical"
                        onPointerDown={startWorkspaceResize}
                        onDoubleClick={() => setAnalysisWidth(520)}
                        title="Drag to resize · double-click to reset"
                    ><span /></div>

                    <section className={`tree-column ${dragOverTree ? 'drag-over' : ''}`} {...graphDropProps}>
                        <div className="tree-heading">
                            <div>
                                <span className="eyebrow">REPERTOIRE MAP</span>
                                <h1>Opening tree <span className="tree-count">{graph?.nodes.length || 0} positions</span></h1>
                                <p>One node per position · transpositions merge automatically. Scroll to zoom.</p>
                            </div>
                            <div className="tree-tools">
                                <button className="square-button" onClick={() => setZoom(value => Math.max(0.5, Math.round((value - 0.1) * 100) / 100))} title="Zoom out"><ZoomOut size={15} /></button>
                                <span className="zoom-value">{Math.round(zoom * 100)}%</span>
                                <button className="square-button" onClick={() => setZoom(value => Math.min(1.5, Math.round((value + 0.1) * 100) / 100))} title="Zoom in"><ZoomIn size={15} /></button>
                                <button className="square-button" onClick={() => {
                                    setZoom(1);
                                    if (treeViewportRef.current) treeViewportRef.current.scrollTo({ top: 0, left: 0, behavior: 'smooth' });
                                }} title="Fit view"><Layers3 size={15} /></button>
                            </div>
                        </div>

                        <div className="tree-legend">
                            <span><i className="legend-dot root" /> Root position</span>
                            <span><i className="legend-dot active" /> Selected</span>
                            <span><i className="legend-line transposition" /> Transposition link</span>
                            <span className="legend-hint"><Grip size={13} /> Drag background to pan · drop a line to add</span>
                        </div>

                        <div className={`tree-canvas-shell ${treePanning ? 'is-panning' : ''}`} ref={treeViewportRef}
                            onPointerDown={event => {
                                if (event.pointerType !== 'mouse' || event.button !== 0 || event.target.closest('.tree-node, button, textarea, input, a')) return;
                                const viewport = event.currentTarget;
                                treePanRef.current = { pointerId: event.pointerId, x: event.clientX, y: event.clientY, left: viewport.scrollLeft, top: viewport.scrollTop };
                                viewport.setPointerCapture(event.pointerId);
                                setTreePanning(true);
                                event.preventDefault();
                            }}
                            onPointerMove={event => {
                                const start = treePanRef.current;
                                if (!start || start.pointerId !== event.pointerId) return;
                                const viewport = event.currentTarget;
                                viewport.scrollLeft = start.left - (event.clientX - start.x);
                                viewport.scrollTop = start.top - (event.clientY - start.y);
                            }}
                            onPointerUp={event => {
                                if (treePanRef.current?.pointerId === event.pointerId) treePanRef.current = null;
                                setTreePanning(false);
                            }}
                            onPointerCancel={() => { treePanRef.current = null; setTreePanning(false); }}
                            onWheel={event => {
                                if (!event.deltaY) return;
                                event.preventDefault();
                                const delta = Math.min(0.1, Math.max(0.01, Math.abs(event.deltaY) / 1000));
                                setZoom(value => Math.max(0.5, Math.min(1.5, Math.round((value + (event.deltaY < 0 ? delta : -delta)) * 100) / 100)));
                            }}>
                            <div className="tree-canvas" style={{ width: graph?.width || 720, height: graph?.height || 520, zoom }}>
                                <svg className="tree-edges" width={graph?.width || 720} height={graph?.height || 520}>
                                    <defs>
                                        <marker id="tree-arrow" viewBox="0 0 8 8" markerWidth="8" markerHeight="8" refX="0" refY="4" orient="auto" markerUnits="userSpaceOnUse"><path d="M0 0 L8 4 L0 8 Z" fill="#c7cfdd" /></marker>
                                        <marker id="tree-arrow-trans" viewBox="0 0 8 8" markerWidth="8" markerHeight="8" refX="0" refY="4" orient="auto" markerUnits="userSpaceOnUse"><path d="M0 0 L8 4 L0 8 Z" fill="#aeb8c9" /></marker>
                                        <marker id="tree-arrow-back" viewBox="0 0 8 8" markerWidth="8" markerHeight="8" refX="0" refY="4" orient="auto" markerUnits="userSpaceOnUse"><path d="M0 0 L8 4 L0 8 Z" fill="#aeb8c9" /></marker>
                                    </defs>
                                    {(graph?.edges || []).map((edge, index) => {
                                        const from = graph.positions.get(edge.from);
                                        const to = graph.positions.get(edge.to);
                                        if (!from || !to) return null;
                                        const x1 = from.x + graph.nodeWidth;
                                        const y1 = from.y + graph.nodeHeight / 2;
                                        const x2 = to.x;
                                        const y2 = to.y + graph.nodeHeight / 2;
                                        const isPrimary = graph.primaryParent.get(edge.to) === edge.from;
                                        const isBack = x2 <= x1 + 8;
                                        let path;
                                        let marker = 'url(#tree-arrow)';

                                        if (isBack) {
                                            // A transposition returning to an earlier column approaches
                                            // the destination from its right edge, using a dotted outer arc.
                                            const targetRight = x2 + graph.nodeWidth;
                                            const routeX = Math.max(x1, targetRight) + 18;
                                            const routeY = Math.max(10, Math.min(from.y, to.y) - 14 - (index % 3) * 6);
                                            const arrowLength = 8;
                                            // The shaft stops at the marker base. The marker then extends
                                            // left and its tip meets the destination's right border.
                                            path = `M ${x1} ${y1} C ${x1 + 9} ${y1}, ${routeX} ${routeY}, ${routeX - 8} ${routeY} C ${targetRight + 18} ${routeY}, ${targetRight + 18} ${y2}, ${targetRight + arrowLength} ${y2}`;
                                            marker = 'url(#tree-arrow-back)';
                                        } else {
                                            const arrowLength = 8;
                                            // End the curve at the arrowhead base, not its tip. The 8px
                                            // marker extends from that base and touches the node border.
                                            const shaftEnd = x2 - arrowLength;
                                            const availableGap = Math.max(2, shaftEnd - x1);
                                            const dx = Math.min(9, Math.max(2, availableGap * 0.42));
                                            path = `M ${x1} ${y1} C ${x1 + dx} ${y1}, ${shaftEnd - dx} ${y2}, ${shaftEnd} ${y2}`;
                                            if (!isPrimary) marker = 'url(#tree-arrow-trans)';
                                        }
                                        const isTranspose = !isPrimary;
                                        return <path key={`${edge.from}-${edge.uci}-${index}`} d={path} className={isTranspose ? 'tree-edge transpose' : 'tree-edge'} markerEnd={marker} />;
                                    })}
                                </svg>
                                {(graph?.nodes || []).map(node => {
                                    const firstParent = node.incoming[0];
                                    const isRoot = node.id === activeRep.rootId;
                                    const isSelected = node.id === selectedNodeId;
                                    const isHovered = hoveredNode?.id === node.id;
                                    const incomingCount = node.incoming.length;
                                    const parentLabel = isRoot ? 'Start' : firstParent?.san || 'Position';
                                    const fen = node.fen;
                                    const showHoverPreview = event => {
                                        if (window.matchMedia('(hover: none)').matches) return;
                                        if (event.target?.closest?.('.tree-note-editor')) return;
                                        hoverPreviewAnchorRef.current = event.currentTarget;
                                        if (hoveredNode?.id === node.id) return;
                                        const rect = event.currentTarget.getBoundingClientRect();
                                        const width = 340;
                                        const height = 220;
                                        const showBelow = rect.bottom + height <= window.innerHeight;
                                        setHoveredNode({
                                            id: node.id,
                                            fen,
                                            note: node.note || '',
                                            label: isRoot ? 'Starting position' : parentLabel,
                                            replies: node.children.length,
                                            incomingCount,
                                            left: Math.max(12, Math.min(window.innerWidth - width - 12, rect.left + rect.width / 2 - width / 2)),
                                            // Touch the move node so there is no invisible gap to cross.
                                            top: showBelow ? rect.bottom - 1 : Math.max(12, rect.top - height + 1)
                                        });
                                    };
                                    const leaveNodePreview = event => {
                                        const previewRect = hoverPreviewElementRef.current?.getBoundingClientRect();
                                        const x = event.clientX;
                                        const y = event.clientY;
                                        const pointerOverPreview = previewRect && x >= previewRect.left && x <= previewRect.right && y >= previewRect.top && y <= previewRect.bottom;
                                        if (!pointerOverPreview) setHoveredNode(null);
                                    };
                                    return (
                                        <div
                                            className={`tree-node ${isSelected ? 'selected' : ''} ${isRoot ? 'root-node' : ''} ${isHovered ? 'hovered' : ''}`}
                                            key={node.id}
                                            style={{ left: node.x, top: node.y, width: graph.nodeWidth, height: graph.nodeHeight, zIndex: expandedNoteId === node.id ? 3000 : undefined }}
                                            onMouseEnter={showHoverPreview}
                                            onMouseMove={showHoverPreview}
                                            onMouseLeave={leaveNodePreview}
                                            data-node-id={node.id}
                                            onDragOver={event => event.preventDefault()}
                                            onDrop={event => handleDrop(event, node.id)}
                                        >
                                            <button className="tree-node-main" onClick={() => { changeSelectedPosition(node.id); setMobileView('board'); }} title="Load this position on the analysis board">
                                                <span className="node-copy">
                                                    <span className="node-label">{parentLabel}</span>
                                                    {incomingCount > 1 && <span className="node-transposition">{incomingCount} transpositions</span>}
                                                </span>
                                            </button>
                                            {!isRoot && <button className="node-delete" onClick={event => { event.stopPropagation(); removeTreeNode(node.id); }} title="Remove this position" aria-label={`Delete ${parentLabel}`}><X className="node-delete-x" size={11} strokeWidth={2.8} /></button>}
                                            {node.children?.length > 0 && (
                                                <button
                                                    className={`node-collapse ${node.collapsed ? 'is-collapsed' : ''}`}
                                                    onClick={event => { event.stopPropagation(); toggleTreeBranch(node.id); }}
                                                    title={node.collapsed ? 'Expand following moves' : 'Collapse following moves'}
                                                    aria-label={node.collapsed ? 'Expand following moves' : 'Collapse following moves'}
                                                    aria-expanded={!node.collapsed}
                                                >{node.collapsed ? <Plus size={10} strokeWidth={2.8} /> : <Minus size={10} strokeWidth={2.8} />}</button>
                                            )}
                                            {!isRoot && node.note?.trim() && (
                                                <button
                                                    className="tree-note-toggle has-note"
                                                    onClick={event => { event.stopPropagation(); setExpandedNoteId(value => value === node.id ? null : node.id); }}
                                                    title="Expand move note"
                                                    aria-label="Expand move note"
                                                />
                                            )}
                                            {!isRoot && expandedNoteId === node.id && (
                                                <div className="tree-note-editor" onClick={event => event.stopPropagation()}>
                                                    <button className="tree-note-close" onClick={() => setExpandedNoteId(null)} title="Collapse note" aria-label="Collapse note"><X size={13} /></button>
                                                    <textarea
                                                        value={node.note || ''}
                                                        onChange={event => updateMoveNote(node.id, event.target.value)}
                                                        placeholder="Write a note…"
                                                        rows={4}
                                                        aria-label="Move note"
                                                    />
                                                </div>
                                            )}
                                        </div>
                                    );
                                })}
                            </div>
                            {(!graph || (graph.nodes.length === 1 && !(activeRep.nodes?.[activeRep.rootId]?.children?.length))) && (
                                <div className="tree-empty-hint"><div className="empty-graphic"><GitBranch size={24} /></div><strong>Your repertoire starts here</strong><span>Play moves on the left, capture them automatically, or drag an analysis line into this space.</span></div>
                            )}
                            {dragOverTree && <div className="tree-drop-overlay"><ArrowDownToLine size={22} /> Drop line to add to repertoire</div>}
                        </div>

                        <div className="tree-footer">
                            <div className="tree-footer-left"><span className="status-dot green" /> Autosaved <span className="footer-separator">·</span>{Object.keys(activeRep.nodes).length.toLocaleString()} stored positions</div>
                            <button className="text-button" onClick={() => changeSelectedPosition(activeRep.rootId)}><ArrowLeft size={13} /> Return to root</button>
                        </div>
                    </section>
                    </> : (
                        <PracticeMode
                            key={activeRep?.id}
                            repertoire={activeRep}
                            progress={workspace.trainingProgress?.[activeRep?.id] || {}}
                            onRecord={recordTrainingAttempt}
                            onResetProgress={resetTrainingProgress}
                            boardTheme={boardTheme}
                            moveSounds={moveSounds}
                        />
                    )}
                </main>
            </div>

            {appMode === 'build' && hoveredNode && createPortal(
                <div
                    className={`node-preview floating-preview ${darkMode ? 'theme-dark' : ''}`}
                    style={{ left: hoveredNode.left, top: hoveredNode.top }}
                    ref={hoverPreviewElementRef}
                    onMouseLeave={event => {
                        const anchorRect = hoverPreviewAnchorRef.current?.getBoundingClientRect();
                        const x = event.clientX;
                        const y = event.clientY;
                        const pointerOverAnchor = anchorRect && x >= anchorRect.left && x <= anchorRect.right && y >= anchorRect.top && y <= anchorRect.bottom;
                        if (!pointerOverAnchor) setHoveredNode(null);
                    }}
                >
                    <MiniBoard fen={hoveredNode.fen} size={184} boardTheme={boardTheme} />
                    <div className="preview-copy">
                        <strong>{hoveredNode.label}</strong>
                        <span>{hoveredNode.replies} continuation{hoveredNode.replies === 1 ? '' : 's'}</span>
                        {hoveredNode.incomingCount > 1 && <span className="preview-transposition">Transposed via {hoveredNode.incomingCount} paths</span>}
                        {hoveredNode.note?.trim() && <span className="preview-note-text">{hoveredNode.note}</span>}
                        <div className="preview-actions">
                            {hoveredNode.id !== activeRep?.rootId && <>
                                <button className="preview-priority-action" onClick={() => { adjustMovePriority(hoveredNode.id, 'up'); setHoveredNode(null); }} title="Increase move priority one place"><ArrowUp size={12} /> Raise</button>
                                <button className="preview-priority-action" onClick={() => { adjustMovePriority(hoveredNode.id, 'mainline'); setHoveredNode(null); }} title="Make this move the mainline"><ChevronsUp size={13} /> Mainline</button>
                                <button className="preview-note-action" onClick={() => openMoveNote(hoveredNode.id)}><StickyNote size={12} /> {hoveredNode.note?.trim() ? 'Edit note' : 'Add note'}</button>
                            </>}
                        </div>
                    </div>
                </div>,
                document.body
            )}

            {repertoireModal && (
                <div className="modal-backdrop" onClick={() => setRepertoireModal(null)}>
                    <div className="settings-modal repertoire-modal" onClick={event => event.stopPropagation()}>
                        <div className="modal-title">
                            <div><span className="eyebrow">YOUR LIBRARY</span><h2>{repertoireModal.mode === 'create' ? 'New repertoire' : 'Edit repertoire'}</h2></div>
                            <button className="plain-icon-button" onClick={() => setRepertoireModal(null)}><X size={18} /></button>
                        </div>
                        <div className="settings-section">
                            <h3>Repertoire details</h3>
                            <label className="repertoire-name-field"><span>Name</span><input autoFocus value={repertoireNameInput} onChange={event => setRepertoireNameInput(event.target.value)} placeholder="e.g. Your repertoire" maxLength={60} /></label>
                            <label className="settings-row repertoire-side-field"><span><strong>Repertoire side</strong><small>Which color are you building this repertoire for?</small></span><select className="compact-select settings-select" value={repertoireSideInput} onChange={event => setRepertoireSideInput(event.target.value)}><option value="white">White</option><option value="black">Black</option></select></label>
                            <div className="repertoire-color-field">
                                <div><strong>Folder color</strong><small>Choose a color to recognize this repertoire</small></div>
                                <div className="color-swatches">
                                    {['#4778e8', '#2f9b78', '#d08a42', '#9369cb', '#d15f76', '#5b7d91'].map(color => (
                                        <button key={color} className={repertoireColorInput === color ? 'selected' : ''} style={{ '--swatch': color }} onClick={() => setRepertoireColorInput(color)} aria-label={`Set folder color ${color}`} />
                                    ))}
                                </div>
                            </div>
                        </div>
                        {repertoireModal.mode === 'create' && (
                            <div className="settings-section import-repertoire-section">
                                <h3>Start with a PGN (optional)</h3>
                                <label className="pgn-file-picker"><Upload size={15} /><span>{repertoirePgnFile ? repertoirePgnFile.name : 'Choose a PGN file'}</span><input type="file" accept=".pgn,.txt,text/plain" onChange={event => setRepertoirePgnFile(event.target.files?.[0] || null)} /></label>
                                <div className="pgn-or">or paste PGN</div>
                                <textarea value={repertoirePgnInput} onChange={event => setRepertoirePgnInput(event.target.value)} placeholder={`[Event \"My repertoire\"]\n\n1. Nf3 d5 2. g3 Nf6 *`} rows={6} />
                            </div>
                        )}
                        <div className="modal-actions">
                            <button className="secondary-button" onClick={() => setRepertoireModal(null)}>Cancel</button>
                            <button className="primary-button" onClick={saveRepertoireModal}>{repertoireModal.mode === 'create' ? 'Create repertoire' : 'Save changes'}</button>
                        </div>
                    </div>
                </div>
            )}

            {showSettings && (
                <div className="modal-backdrop" onClick={() => setShowSettings(false)}>
                    <div className="settings-modal" onClick={event => event.stopPropagation()}>
                        <div className="modal-title">
                            <div><span className="eyebrow">PREFERENCES</span><h2>Settings</h2></div>
                            <button className="plain-icon-button" onClick={() => setShowSettings(false)}><X size={18} /></button>
                        </div>
                        <div className="settings-section">
                            <h3>Board appearance</h3>
                            <label className="settings-row"><span><strong>Board color</strong><small>Choose the square colors</small></span>
                                <select className="compact-select settings-select" value={boardTheme} onChange={event => updateBoardTheme(event.target.value)}>
                                    <option value="brown">Wood</option><option value="green">Green</option><option value="blue">Blue</option><option value="gray">Gray</option>
                                </select>
                            </label>
                            <label className="settings-row"><span><strong>Analysis arrow color</strong><small>Color used for Stockfish move arrows</small></span>
                                <input className="analysis-arrow-color-input" type="color" value={analysisArrowColor} onChange={event => updateAnalysisArrowColor(event.target.value)} aria-label="Analysis arrow color" />
                            </label>
                        </div>
                        <div className="settings-section">
                            <h3>Study behaviour</h3>
                            <label className="settings-row"><span><strong>Capture moves automatically</strong><small>Save each board move into the active repertoire</small></span>
                                <input type="checkbox" checked={captureMoves} onChange={event => updateAutoCapture(event.target.checked)} />
                            </label>
                            <label className="settings-row"><span><strong>Move sounds</strong><small>Play a sound for moves, captures and castling</small></span>
                                <input type="checkbox" checked={moveSounds} onChange={event => setSetting('moveSounds', event.target.checked)} />
                            </label>
                        </div>
                        <div className="settings-section">
                            <h3>Training data</h3>
                            <div className="settings-row training-reset-row">
                                <span><strong>Training progress</strong><small>Clear saved accuracy, streaks and review positions for this repertoire.</small></span>
                                <button className="secondary-button danger-outline-button" onClick={resetTrainingProgress}><Trash2 size={13} /> Clear</button>
                            </div>
                        </div>
                        <div className="settings-section settings-reset-section">
                            <h3>Preferences</h3>
                            <div className="settings-row training-reset-row">
                                <span><strong>Reset settings</strong><small>Restore board, appearance, layout and analysis preferences to their defaults. Repertoires and training progress stay untouched.</small></span>
                                <button className="secondary-button danger-outline-button" onClick={() => setConfirmDialog({ kind: 'settings', title: 'Reset settings?', message: 'Restore all Rooktree settings to their defaults? Your repertoires and training progress will be kept.', confirmLabel: 'Reset settings' })}><RefreshCw size={13} /> Reset</button>
                            </div>
                        </div>
                        <div className="settings-section">
                            <h3>Stockfish analysis</h3>
                            <label className="settings-row"><span><strong>Maximum search depth</strong><small>Every visited position is analysed automatically</small></span>
                                <select className="compact-select settings-select" value={engineDepth} onChange={event => updateEngineDepth(Number(event.target.value))}>
                                    {[16, 18, 20, 22, 24, 26, 28, 30].map(value => <option key={value} value={value}>{value}</option>)}
                                </select>
                            </label>
                            <label className="settings-row"><span><strong>Principal variations</strong><small>Number of candidate lines and board arrows</small></span>
                                <select className="compact-select settings-select" value={engineVariations} onChange={event => updateEngineVariations(Number(event.target.value))}>
                                    {[1, 2, 3, 4].map(value => <option key={value} value={value}>{value}</option>)}
                                </select>
                            </label>
                            {!engineAvailable && <p className="settings-note">Stockfish is not installed. Run <code>npm run engine:download</code> in the Rooktree folder, then restart the app. Engine analysis will start automatically once the files are available.</p>}
                        </div>
                        <button className="primary-button full-width" onClick={() => setShowSettings(false)}>Done</button>
                    </div>
                </div>
            )}

            {confirmDialog && (
                <div className="modal-backdrop confirm-backdrop" onClick={() => setConfirmDialog(null)}>
                    <div className="confirm-modal" role="dialog" aria-modal="true" aria-labelledby="confirm-dialog-title" onClick={event => event.stopPropagation()}>
                        <div className="confirm-modal-icon"><Trash2 size={19} /></div>
                        <div className="confirm-modal-copy">
                            <h2 id="confirm-dialog-title">{confirmDialog.title}</h2>
                            <p>{confirmDialog.message}</p>
                        </div>
                        <div className="modal-actions">
                            <button className="secondary-button" onClick={() => setConfirmDialog(null)}>Cancel</button>
                            <button className="primary-button confirm-danger-button" onClick={completeConfirmation}>{confirmDialog.confirmLabel}</button>
                        </div>
                    </div>
                </div>
            )}

            {showHelp && (
                <div className="modal-backdrop" onClick={() => setShowHelp(false)}>
                    <div className="help-modal" onClick={event => event.stopPropagation()}>
                        <div className="modal-title"><div><span className="eyebrow">ROOKTREE</span><h2>Build your repertoire, your way.</h2></div><button className="plain-icon-button" onClick={() => setShowHelp(false)}><X size={18} /></button></div>
                        <div className="help-grid">
                            <div><BookOpen size={18} /><strong>Capture a line</strong><p>Turn on Capture moves to save every legal board move, or press Add line when you are ready.</p></div>
                            <div><Grip size={18} /><strong>Drag variations</strong><p>Drag any move token or the Drag line handle onto a tree node to add that line from the drop position.</p></div>
                            <div><GitBranch size={18} /><strong>Transpositions</strong><p>Every node is keyed by its position, so different move orders converge on the same board position.</p></div>
                            <div><Database size={18} /><strong>Explore & compare</strong><p>Switch between Lichess and Masters, filter to games by players rated 2000+ and browse the most-played moves first.</p></div>
                            <div><FileJson size={18} /><strong>Back up your work</strong><p>JSON backups preserve every node and transposition. PGN exports one game per terminal line.</p></div>
                        </div>
                        <div className="help-bottom"><Info size={15} /> Data is stored locally in this browser. Lichess explorer requires an internet connection; Stockfish runs locally after installation.</div>
                        <button className="primary-button full-width" onClick={() => setShowHelp(false)}>Got it</button>
                    </div>
                </div>
            )}

            {toast && <div className="toast"><Check size={15} /> {toast}</div>}
        </div>
    );
}

export default App;
