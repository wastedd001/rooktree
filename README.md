# Rooktree — Opening Workbench

## 1.8.9

- Renamed the default starter repertoire to “Your repertoire”. Existing starter workspaces are migrated from the former “White · 1. Nf3” name.
- Changed the default board palette to blue, including existing workspaces that still had the previous default wood palette.
- Added a settings reset action that restores preferences without deleting repertoires or training progress.
- Replaced the browser confirmation for training-progress resets with a Rooktree confirmation dialog.


A local-first chess opening repertoire builder. It uses the official Lichess Chessground board, a transposition-aware position graph, Lichess opening explorer data, and an optional Stockfish 19 WASM engine.

## Run it

Requirements: Node.js 20.19+ and npm.

**macOS:** double-click `start-mac.command`. It installs dependencies the first time, downloads the optional local Stockfish engine, starts Rooktree, and opens it in your browser.

**Any platform:** run these commands from the project folder:

```bash
npm install
npm run engine:download
npm run dev
```

Open the local URL printed by Vite (normally http://127.0.0.1:5173).

The Stockfish download is optional. The board, repertoire tree, local storage, PGN tools, and Lichess database explorer work without it. To enable local engine analysis and candidate-move evaluations, run `npm run engine:download`. This downloads the single-threaded Lite WASM build (about 1.8 MB) into `public/engine`. It runs locally in your browser and does not send positions to a chess-engine service.

## What is included

- Split workspace: Lichess Chessground analysis board on the left and a navigable move graph on the right.
- Repertoire folders: create, edit, delete, switch, and keep multiple independent repertoires. Each repertoire records whether it is for White or Black and uses that side for the default board orientation. The in-app dialog supports folder colors plus PGN file import or pasted PGN when creating a repertoire.
- Automatic or manual move capture. With capture enabled, legal board moves are written to the selected repertoire position as you play them.
- Drag a complete analysis line or a move-prefix from the move list onto the graph. Drop a line on a node to add it from that position.
- Transposition-aware graph. Positions are canonicalized by their first four FEN fields, so the same position is represented by one node and multiple move paths converge on it.
- Hover previews, selected-position navigation, graph zoom, and removal of positions/branches. The tree is more compact, with smaller move boxes and shorter connector spacing.
- PGN import/export, plus JSON backup/restore for preserving the complete graph exactly.
- Lichess and Masters opening explorers. Database moves are always ordered by most-played first; the Lichess rating pool can be toggled between all ratings and 2000+. No alternative sorting menu is shown.
- White-win, draw, and Black-win percentages displayed inside blue/neutral/black result bars, with each move’s average Elo, database game count, and Stockfish evaluation of the resulting position. The database summary also displays average Elo. Candidate evaluations run in a separate local engine worker at the configured maximum depth.
- Stockfish Lite single-threaded WASM analysis in a local Web Worker.
- Browser localStorage persistence, light/dark themes, and board-square color settings. No Rooktree account or application backend is required; sign in with Lichess only when you want to use its opening databases.

## Lichess and engine notes

The opening explorer uses `https://explorer.lichess.org/lichess` and `/masters`. Lichess now requires authentication for Opening Explorer requests. Use **Sign in** in the Database panel to authorize Rooktree through Lichess OAuth 2.0 Authorization Code + PKCE. No personal token needs to be copied or pasted, and Rooktree requests no additional account scopes. The access token is kept in the current browser session, is excluded from JSON backups, and is revoked when you disconnect. The sign-in flow requires the app to be opened from its local `127.0.0.1` address or another secure origin. See the [official Lichess API authentication docs](https://github.com/lichess-org/api#authentication).

Stockfish Lite is the smaller neural-network build. It is convenient and quick to download, but is weaker than the approximately 94 MB full Stockfish WASM build. The current download script intentionally selects the Lite single-threaded build because it works without cross-origin isolation headers. You can replace it with a full single-threaded Stockfish build by placing the matching `.js` and `.wasm` files in `public/engine` and updating `src/engine.js`.

Stockfish starts automatically for the currently selected position and searches to the configured depth. Change maximum depth and the number of principal variations (1–4) in **Settings**; every position you visit is then analysed with those settings. Variations appear above the board and their first moves are drawn in medium-dark green. Arrow thickness scales with the evaluation gap to the best line, so similarly evaluated moves receive similarly sized arrows and clearly inferior moves receive thin arrows. The database also evaluates the resulting positions for its eight most-played candidate moves using a separate local worker.

## Data and backups

Repertoires are saved in this browser's localStorage. Clearing browser data or switching browsers will not carry them over. Use **Export JSON** regularly for a complete backup. A JSON backup includes folders, position nodes, and transposition edges. PGN export creates one game per terminal line; this is convenient for chess software but does not preserve the graph's shared-node structure. Use JSON for lossless round-tripping.

## Notes on PGN

PGN import reads each game's mainline and inserts it into the current repertoire from its root. Variations in third-party PGNs are not parsed. Export includes each terminal path as a separate PGN game; shared positions are retained internally and can be restored exactly from JSON.

## License

Rooktree is distributed under GPL-3.0-or-later because it incorporates Lichess Chessground, which is GPL-3.0-or-later. See `LICENSE`. Stockfish.js is also GPL-3.0-or-later; its source and release information are available from the Stockfish.js project.

## Workspace and device controls

On desktop, drag the divider between the analysis workspace and the repertoire map to resize the two columns; double-click it to reset. The analysis and tree areas scroll independently. The board expands within the resizable analysis pane up to 680px, remains square, and uses equal left/right gutters. Use the keyboard arrow keys while the app is focused: Left/Right step backward/forward one move, Up returns to the start of the current analysis line, and Down jumps to its final position. The tree uses compact move-only nodes, with a full Chessground position preview when you hover a node. Scroll over the tree to zoom; the plus/minus controls change zoom in 10% steps between 50% and 150%. Tree arrows are neutral gray, their arrow tips meet the target move boxes, and transposition links are dotted.

On phones and narrow screens, the sidebar becomes a compact top bar. Switch between **Board** and **Tree** views rather than trying to fit both beside each other. The board remains square, scales to the available screen width, and displays no coordinates. Settings (the gear at the bottom of the desktop sidebar) let you change board-square colors, automatic move capture, Stockfish depth, and the number of variations. The top-right sun/moon control switches between light and dark appearance; the theme is saved with the local workspace.



## Version 1.4.6

- Reduced horizontal board gutters and centered the square board with matching left/right space, including a balanced gutter for the evaluation rail.
- Reworked the repertoire map as an insertion-ordered spanning tree. The first move added stays at the top; each parent’s children appear together in the order they were added.
- Vertical spacing is based on each branch’s full descendant size, so a branch with many continuations gets more room than a short branch and sibling groups do not interleave.
- Positions reached by more than one line still appear only once. The first route controls the tree position; additional routes are shown as dotted transposition arrows.
- Tree arrow bodies now approach the node horizontally, with the arrow tip aligned exactly to the destination node edge. Backward transposition links route to the destination’s right edge.

## Current layout

The Stockfish variation panel sits above the board window, while the database remains below the board. The position label is integrated into the board window header. On desktop, the board grows to the available width (up to 680px) and stays square; the evaluation rail and a matching spacer keep the board centered with equal side gutters.


## Version 1.4.7

- Compressed the opening tree nodes to 94 × 32px with 28px horizontal and 6px vertical gaps, preserving insertion order and branch grouping.
- Shortened primary and transposition connectors and reduced arrowhead sizes.
- Integrated Stockfish variations inside the board card under the position header.
- Removed the evaluation bar and centered the square board with subtle rounded corners.
- Centered the collapsed desktop logo and added mobile safe-area padding to prevent top clipping.


## Version 1.4.8

- Reduced only the move-card width to 52px while keeping the 32px height.
- Tightened horizontal column spacing to 22px, reducing the width of deep trees.
- Stockfish panel remains mounted when no evaluation is available; empty variation rows reserve its space and prevent the board from jumping.


## Version 1.4.9

- Mobile sidebar displays only the compact 2×2 logo mark; the wordmark is hidden.
- Enlarged the repertoire-node delete button and explicitly styled its X glyph for visibility.
- Removed the workspace/analysis heading block so the board starts at the top of the analysis pane.
- Removed the capture status sentence from below the board controls.
- Reworked SVG tree arrow markers: the shaft ends at the arrowhead base and the arrowhead extends to the move container edge.


## Version 1.5.0

- Hide the Analysis Line panel while automatic Capture moves is enabled.
- Correct mobile sidebar safe-area and logo vertical alignment.
- Make the full repertoire row clickable and keyboard accessible; option menus do not trigger repertoire switching.


## Version 1.6.0

- Added expandable yellow notes to move nodes in the repertoire tree. Notes are saved with their position and remain attached to that move.
- Added a Build / Train workspace switch. Training offers complete-line rehearsal (with opponent moves played automatically) and random positions where the configured repertoire side is to move.
- Added local training progress by position, including accuracy, missed moves, review positions, and positions with a three-correct streak.
- Persisted workspace preferences such as light/dark mode, board theme, analysis-pane width, tree zoom, sidebar collapse state, explorer filters, and current workspace mode.
- JSON backups now include workspace settings and per-repertoire training progress as well as the repertoire trees.


## Version 1.7.0

- Rebuilt Training as a compact, board-first workspace. The board scales to the available desktop height so the full board stays in view without page scrolling; mobile uses a square board in a clean stacked layout.
- Removed redundant training descriptions and oversized statistic cards in favor of a compact title/stat strip and a focused side progress panel.
- Added a progress reset for the active repertoire in both Training and Settings.
- Move notes are now opt-in: empty moves have no note marker. Notes can be created from the board's selected-move toolbar or the tree position preview, and saved notes show the expandable yellow marker.
- Simplified the note editor with a focused text area and a single close control.


## Version 1.8.0

- Added move-priority controls: raise a move one place or promote it to the mainline. The saved sibling order is updated, and the opening tree is recalculated from that order. Controls are available in the board header and position preview.
- Added mouse panning on the repertoire map by dragging its background.
- Ensured expanded move notes stack above other move nodes.
- Added a saved Stockfish analysis-arrow color preference in Settings.
- Corrected the board position label so it shows the latest move; “Starting position” is reserved for the repertoire root.
- Reorganized the training board and its Lines / Random positions switch into one centered column so the switch matches the board width. The desktop board uses the available vertical space with consistent padding.


## v1.8.1
- Expanded the practice board to use the full available board column instead of limiting its size based on viewport height. Mobile sizing remains capped for a comfortable fit.

## v1.8.4
- Fixed practice board sizing by measuring the actual board column rather than subtracting a fixed amount from the viewport height. The board and Lines / Random positions switch now expand together to the maximum square size that fits the available width and height.
- Kept the practice board square, fully inside its card, and responsive on mobile.


## Version 1.8.5

- Restored move hover previews while a note editor is open by refreshing the preview on pointer movement as well as pointer entry.
- Increased practice progress position thumbnails to 1.5× their previous displayed size.
- Restyled the four training summary metrics as compact, individually bordered stat tiles.
- Added safe right-side padding to the mobile navigation bar so the theme toggle does not touch the screen edge.
- Added tablet-specific workspace and training layouts that adapt panel widths and allow vertical scrolling when needed rather than clipping content.


## Version 1.8.6

- Grouped Accuracy, Attempts, Positions, and Mastered into one statistics panel whose width matches the Progress panel below it.
- Changed full-line practice to move through repertoire variations recursively: after completing a line, the next closest unpractised branch starts at its divergence point, without replaying the shared opening prefix. Branches advance automatically.
- Random-position practice now advances automatically after a correct move. After an incorrect move, a lightbulb **Show line** action reveals and replays a repertoire continuation before moving to the next position.


## 1.8.7
- Removed the practice board's outer frame and padding.
- Added softly rounded corners directly to the board viewport.


## 1.8.8
- Updated the browser tab title to `Rooktree` and added the Rooktree brand mark as the favicon.


## Version 1.9.0

- Persisted the Lichess OAuth access token in local storage so the connection survives closing and reopening the browser tab. Existing session-only tokens are migrated on startup; the PKCE verifier remains in session storage.
- Reorganized Build mode into a square board workspace above a horizontal resize divider and an independently scrollable database area. The central column divider continues to resize the board and database together against the tree.
- Moved Stockfish analysis and its principal variations into the database area, alongside opening explorer results and move evaluations.
- Added per-node branch collapse and expand controls. Collapsing hides downstream nodes without deleting or modifying repertoire moves; collapsed state is saved with each repertoire.
- Changed the root tree label to “Start” and the default analysis-arrow color to the darker Rooktree logo blue.


## 1.9.1

- Reworked both workspace splitters to use window-level pointer tracking, immediate layout updates, and reliable release on pointer-up, cancellation, or window blur.
- Centered the vertical workspace divider by balancing the spacing on both sides.
- Added dark-mode styling for the board/database divider.
- Excluded mastered positions (three consecutive correct recalls) from random-position practice and automatically played through mastered turns in full-line practice.


## 1.9.2

- Fixed intermittent chessboard click and drag coordinate offsets after resizing or moving the analysis pane.
- Recalculates Chessground board bounds when the board or its container changes size, on window resize, and immediately before each pointer interaction.


## 1.9.3

- Reduced the board tab's surrounding chrome and spacing so more of the analysis workspace is available to the chessboard.
- Added distinct local move, capture, and castling sound effects, enabled by default with a saved on/off preference in Settings. Sounds are generated locally with Web Audio and do not require network requests or downloaded audio files.
- Removed hover-preview hide delays. The preview now touches its move node and stays visible only while the pointer is over that node or the preview window itself.


## 1.9.4

- Removed the horizontal line below the analysis board while retaining the centered board/database resize handle.
- Lifted the board corner controls and added breathing room above the card's lower edge.
- Improved move-sound scheduling so repeated sounds are queued until the shared Web Audio context is running.
- Added sounds for analysis undo, redo, line navigation, and reset actions, including the sound type of the move being undone. Practice moves, automatic replies, and revealed continuations continue to use the same move/capture/castling sounds.
