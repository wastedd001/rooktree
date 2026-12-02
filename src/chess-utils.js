import { Chess } from 'chess.js';

export const START_FEN = 'rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1';

export function uid(prefix = 'id') {
    const value = globalThis.crypto?.randomUUID?.() || `${Date.now().toString(36)}-${Math.random().toString(36).slice(2)}`;
    return `${prefix}-${value}`;
}

export function positionKey(fen) {
    const parts = fen.trim().split(/\s+/).slice(0, 4);
    if (parts[3] && parts[3] !== '-') {
        try {
            const game = new Chess(fen);
            const hasLegalEnPassant = game.moves({ verbose: true }).some(move => move.isEnPassant());
            if (!hasLegalEnPassant) parts[3] = '-';
        } catch {
            parts[3] = '-';
        }
    }
    return parts.join(' ');
}

export function createRepertoire(name = 'New repertoire') {
    const game = new Chess();
    const rootId = positionKey(game.fen());

    return {
        id: uid('rep'),
        name,
        createdAt: Date.now(),
        updatedAt: Date.now(),
        rootId,
        rootFen: game.fen(),
        nodes: {
            [rootId]: {
                id: rootId,
                fen: game.fen(),
                children: []
            }
        }
    };
}

export function cloneRepertoire(repertoire) {
    return JSON.parse(JSON.stringify(repertoire));
}

function decodeUci(uci) {
    if (!/^[a-h][1-8][a-h][1-8][qrbn]?$/.test(uci)) {
        throw new Error(`Invalid UCI move: ${uci}`);
    }

    return {
        from: uci.slice(0, 2),
        to: uci.slice(2, 4),
        ...(uci.length > 4 ? { promotion: uci[4] } : {})
    };
}

export function addUciLine(repertoire, fromNodeId, uciMoves) {
    const next = cloneRepertoire(repertoire);
    const startNode = next.nodes[fromNodeId];

    if (!startNode) {
        throw new Error('The selected tree position no longer exists.');
    }

    const game = new Chess(startNode.fen);
    let currentId = fromNodeId;
    const added = [];

    for (const rawMove of uciMoves) {
        const move = game.move(decodeUci(rawMove));
        if (!move) {
            throw new Error(`Illegal move ${rawMove} from ${game.fen()}`);
        }

        const destinationId = positionKey(game.fen());
        if (!next.nodes[destinationId]) {
            next.nodes[destinationId] = {
                id: destinationId,
                fen: game.fen(),
                children: []
            };
        }

        const parent = next.nodes[currentId];
        const alreadyAdded = parent.children.some(edge => edge.uci === rawMove || edge.to === destinationId);
        if (!alreadyAdded) {
            parent.children.push({
                to: destinationId,
                uci: rawMove,
                san: move.san,
                color: move.color
            });
        }

        currentId = destinationId;
        added.push({ id: currentId, san: move.san, uci: rawMove, fen: game.fen() });
    }

    next.updatedAt = Date.now();
    return { repertoire: next, added, finalNodeId: currentId };
}

export function getPathToNode(repertoire, targetId) {
    if (!repertoire?.nodes?.[targetId]) return [];
    if (targetId === repertoire.rootId) return [];

    const queue = [{ id: repertoire.rootId, path: [] }];
    const visited = new Set([repertoire.rootId]);

    while (queue.length) {
        const current = queue.shift();
        const node = repertoire.nodes[current.id];
        if (!node) continue;

        for (const edge of node.children) {
            if (!repertoire.nodes[edge.to] || visited.has(edge.to)) continue;
            const path = [...current.path, edge];
            if (edge.to === targetId) return path;
            visited.add(edge.to);
            queue.push({ id: edge.to, path });
        }
    }

    return [];
}

export function removePosition(repertoire, nodeId) {
    if (nodeId === repertoire.rootId) return repertoire;

    const next = cloneRepertoire(repertoire);
    for (const node of Object.values(next.nodes)) {
        node.children = node.children.filter(edge => edge.to !== nodeId);
    }

    const reachable = new Set([next.rootId]);
    const queue = [next.rootId];
    while (queue.length) {
        const currentId = queue.shift();
        for (const edge of next.nodes[currentId]?.children || []) {
            if (!reachable.has(edge.to) && next.nodes[edge.to]) {
                reachable.add(edge.to);
                queue.push(edge.to);
            }
        }
    }

    for (const id of Object.keys(next.nodes)) {
        if (!reachable.has(id)) delete next.nodes[id];
    }

    next.updatedAt = Date.now();
    return next;
}

export function getGraph(repertoire) {
    // Build a stable spanning tree with breadth-first discovery. The first
    // parent that reaches a position owns its visible tree placement; all
    // later arrivals are rendered as transposition links.
    const rootId = repertoire.rootId;
    const levels = new Map([[rootId, 0]]);
    const primaryParent = new Map();
    const primaryEdge = new Map();
    const primaryChildren = new Map([[rootId, []]]);
    const order = [rootId];
    const queue = [rootId];

    while (queue.length) {
        const from = queue.shift();
        const depth = levels.get(from) || 0;
        const fromNode = repertoire.nodes[from];
        const children = fromNode?.collapsed ? [] : (fromNode?.children || []);

        // The repertoire's child array is insertion ordered. Never sort it:
        // the first line added should stay first in the visible tree.
        for (const edge of children) {
            if (!repertoire.nodes[edge.to] || levels.has(edge.to)) continue;
            levels.set(edge.to, depth + 1);
            primaryParent.set(edge.to, from);
            primaryEdge.set(edge.to, { from, ...edge });
            if (!primaryChildren.has(from)) primaryChildren.set(from, []);
            primaryChildren.get(from).push(edge.to);
            primaryChildren.set(edge.to, []);
            order.push(edge.to);
            queue.push(edge.to);
        }
    }

    const incoming = new Map();
    const edges = [];
    for (const from of order) {
        const parentNode = repertoire.nodes[from];
        if (parentNode?.collapsed) continue;
        for (const edge of parentNode?.children || []) {
            if (!levels.has(edge.to)) continue;
            const fullEdge = { from, ...edge };
            if (!incoming.has(edge.to)) incoming.set(edge.to, []);
            incoming.get(edge.to).push(fullEdge);
            edges.push(fullEdge);
        }
    }

    // Give each terminal branch one vertical slot. Internal nodes are then
    // centered over the full contiguous span occupied by their descendants.
    // This is what keeps every parent's children grouped together, even when
    // one sibling branch is much larger than another.
    // Compact geometry: a 16-ply line now needs about 600px of vertical
    // space instead of more than 1,000px, while sibling branches stay grouped.
    // Narrow portrait-like move cards save horizontal room for deep repertoires.
    // Keep the 32px height; only reduce width (about 2:3 height-to-width).
    const nodeWidth = 52;
    const nodeHeight = 32;
    const columnGap = 22;
    const rowGap = 6;
    const rowStep = nodeHeight + rowGap;
    const left = 20;
    const top = 18;
    const subtreeSlots = new Map();
    const measuring = new Set();

    const measure = id => {
        if (subtreeSlots.has(id)) return subtreeSlots.get(id);
        // primaryChildren is a tree, but keep a defensive cycle guard.
        if (measuring.has(id)) return 1;
        measuring.add(id);
        const children = primaryChildren.get(id) || [];
        const span = children.length
            ? children.reduce((total, childId) => total + measure(childId), 0)
            : 1;
        measuring.delete(id);
        subtreeSlots.set(id, Math.max(1, span));
        return Math.max(1, span);
    };
    measure(rootId);

    const positions = new Map();
    const siblingIndex = new Map();
    const place = (id, firstSlot) => {
        const children = primaryChildren.get(id) || [];
        const depth = levels.get(id) || 0;
        let center;

        if (!children.length) {
            center = top + (firstSlot + 0.5) * rowStep;
        } else {
            let cursor = firstSlot;
            children.forEach((childId, index) => {
                siblingIndex.set(childId, index);
                place(childId, cursor);
                cursor += subtreeSlots.get(childId) || 1;
            });
            center = top + (firstSlot + (subtreeSlots.get(id) || 1) / 2) * rowStep;
        }

        positions.set(id, {
            x: left + depth * (nodeWidth + columnGap),
            y: center - nodeHeight / 2,
            depth,
            index: siblingIndex.get(id) || 0,
            branchSlots: subtreeSlots.get(id) || 1
        });
        return center;
    };
    place(rootId, 0);

    const maxX = Math.max(0, ...[...positions.values()].map(point => point.x + nodeWidth));
    const maxY = Math.max(0, ...[...positions.values()].map(point => point.y + nodeHeight));

    return {
        nodes: order.map(id => ({
            ...repertoire.nodes[id],
            ...positions.get(id),
            incoming: incoming.get(id) || []
        })),
        edges,
        incomingCounts: new Map([...incoming.entries()].map(([id, parents]) => [id, parents.length])),
        positions,
        primaryParent,
        primaryEdge,
        primaryChildren,
        nodeWidth,
        nodeHeight,
        width: maxX + 36,
        height: maxY + 36
    };
}

export function getLineFromRoot(repertoire, targetId) {
    const path = getPathToNode(repertoire, targetId);
    const game = new Chess(repertoire.rootFen || START_FEN);
    const moves = [];

    for (const edge of path) {
        const move = game.move(decodeUci(edge.uci));
        if (!move) break;
        moves.push(move);
    }

    return { path, moves, fen: game.fen() };
}

export function splitPgnGames(pgn) {
    const cleaned = pgn.replace(/^\s+/, '').trim();
    if (!cleaned) return [];
    const starts = [...cleaned.matchAll(/^\[Event\s/gm)].map(match => match.index);
    if (!starts.length) return [cleaned];

    const chunks = [];
    if (starts[0] > 0) chunks.push(cleaned.slice(0, starts[0]).trim());
    starts.forEach((start, index) => {
        const end = starts[index + 1] ?? cleaned.length;
        const chunk = cleaned.slice(start, end).trim();
        if (chunk) chunks.push(chunk);
    });
    return chunks;
}

export function importPgnIntoRepertoire(repertoire, pgn) {
    let next = cloneRepertoire(repertoire);
    let imported = 0;
    let skipped = 0;
    const errors = [];

    for (const chunk of splitPgnGames(pgn)) {
        try {
            const game = new Chess();
            game.loadPgn(chunk);
            const moves = game.history({ verbose: true }).map(move => `${move.from}${move.to}${move.promotion || ''}`);
            if (!moves.length) {
                skipped += 1;
                continue;
            }
            const result = addUciLine(next, next.rootId, moves);
            next = result.repertoire;
            imported += 1;
        } catch (error) {
            skipped += 1;
            errors.push(error.message);
        }
    }

    return { repertoire: next, imported, skipped, errors };
}

export function exportPgn(repertoire) {
    const paths = [];
    const walk = (nodeId, path, ancestors) => {
        const node = repertoire.nodes[nodeId];
        if (!node) return;

        const nextAncestors = new Set(ancestors);
        nextAncestors.add(nodeId);
        const usable = node.children.filter(edge => repertoire.nodes[edge.to]);
        const forward = usable.filter(edge => !nextAncestors.has(edge.to));

        if (!forward.length) {
            paths.push(path);
            return;
        }

        for (const edge of forward) {
            walk(edge.to, [...path, edge.uci], nextAncestors);
        }
    };

    walk(repertoire.rootId, [], new Set());
    if (!paths.length) paths.push([]);

    return paths.map((path, index) => {
        const game = new Chess(repertoire.rootFen || START_FEN);
        const notation = [];
        for (const uci of path) {
            const moveNumber = game.moveNumber();
            const color = game.turn();
            const move = game.move(decodeUci(uci));
            if (!move) break;
            notation.push(color === 'w' ? `${moveNumber}. ${move.san}` : (notation.length === 0 ? `${moveNumber}... ${move.san}` : move.san));
        }

        const headers = [
            '[Event "Rooktree repertoire line"]',
            `[Site "Rooktree"]`,
            `[Round "${index + 1}"]`,
            '[White "Repertoire"]',
            '[Black "Variation"]',
            '[Result "*"]'
        ];
        return `${headers.join('\n')}\n\n${notation.join(' ')} *`;
    }).join('\n\n\n');
}
