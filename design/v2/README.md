# Fledge v2 design

Two surfaces, one type family and one palette. The workspace is a dark instrument for the candidate; the report is a printed document for the hiring manager. Tokens live in `fledge.css`.

## Colour

| Token | Hex | Use |
| --- | --- | --- |
| `bg-0` | `#0e0e0e` | Editor, terminal, report desk |
| `bg-1` | `#151515` | Sidebar, bars, feed |
| `bg-2` | `#1d1d1d` | Latest feed row, hover |
| `bg-3` | `#262626` | Selected row, chosen option |
| `line` / `line-2` | `#2a2a2a` / `#3a3a3a` | Hairlines / splitter grips, button borders |
| `text` / `text-2` / `text-3` | `#ecebe8` / `#a8a7a2` / `#85847f` | Primary / secondary / quiet (all at least 4.5:1 on `bg-1`) |
| `rec` | `#e5484d` | Recording dot only |
| `pass` / `warn` / `fail` | `#4fbf87` / `#e0a43a` / `#ec6a5e` | Test pass, waiting on the candidate, test fail |
| `agent` | `#a594e0` | Anything an agent changed |
| `human` | `#5fb0c8` | Anything the candidate changed or typed |
| `paper` / `ink` / `ink-2` / `ink-3` | `#f7f4ee` / `#1b1a17` / `#57534b` / `#6c675d` | Report sheet and text |
| `rule` | `#d9d3c5` | Report table rules |
| `strength` / `concern` | `#2d6a4a` / `#a3401c` | Report markers only |

## Type

- IBM Plex Sans 400/500/600 for interface text. Plex Mono 400/500 for code, terminal, times, counts, hashes, the status bar. Plex Serif 400/400 italic/500 for the report headline, headings and prose. Files are in `fonts/`, from `@fontsource/*` in `apps/web`.
- Workspace: 13/20 base, 12.5/20 code, 12.5/19 terminal, 12 for meta, 11.5 status bar, 15 wordmark. Weight carries hierarchy (600 section heads, 500 active items).
- Report: 32/40 serif headline, 72 sans score, 20/28 serif section heads, 15/24 serif quotes, 14/21 serif evidence, 12.5/20 mono actions.
- Tabular figures wherever numbers line up. No uppercase letter-spaced labels anywhere.

## Spacing and shape

- 4px grid. Horizontal padding is 16px in every pane; rows are 24px (tree), 22px (feed), 36px (tabs, section heads), 28px (sub-bars).
- Bars: top 40px, status 24px. Sidebar 240px, agent pane 580px, editor takes the rest.
- Radius: 4px on buttons and inputs, 2px on checkboxes, 0 on everything else. No shadows, gradients or cards.

## Rules for rebuilding the app

1. Panes meet edge to edge, divided by a 1px `line`. Each resizable boundary shows a 3x24px `line-2` grip at its midpoint.
2. Authorship is always one of two colours, `agent` or `human`, and appears the same way everywhere: dots in the file tree, a 2px bar in the editor gutter, dots in the session feed, the left rule on a prompt in the terminal.
3. Status colours mean status. `pass`, `warn`, `fail` and `rec` never decorate chrome. Amber means "waiting on you".
4. One primary button per screen (light fill, dark text). Everything else is a quiet outlined button or plain text.
5. Tabs are flat with a 2px `text` underline on the active one; no pills.
6. The report is a document: rules, not boxes; prose in serif; numbers in mono. Strength is a circle, concern a square, so the markers survive greyscale print.
7. No helper text under labels. If a surface needs a sentence to explain itself, change the surface.
