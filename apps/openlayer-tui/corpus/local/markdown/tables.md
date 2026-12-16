# Tables

## Narrow

| A | B |
|---|---|
| 1 | 2 |

## Alignment

| Left | Center | Right |
|:-----|:------:|------:|
| l | c | r |
| longer left cell | centered text | 1,234,567.89 |

## Wide table (14 columns)

| ID | Service | Region | Owner | State | Priority | Created | Updated | SLA (h) | Breach | Tags | Notes | Cost | Score |
|----|---------|--------|-------|-------|----------|---------|---------|---------|--------|------|-------|-----:|------:|
| 1 | Alpha installation | North | Team A | open | high | 2026-01-01 | 2026-01-02 | 24 | no | install, fiber | Needs a ladder and two technicians on site | 120.00 | 0.91 |
| 2 | Beta maintenance | South | Team B | closed | low | 2026-01-03 | 2026-01-09 | 72 | yes | maint | Short | 15.50 | 0.40 |
| 3 | Gamma survey | East | Team C | waiting | medium | 2026-01-04 | 2026-01-04 | 48 | no | survey, site, roof, permit | A very long note that keeps going so the cell must wrap or truncate in a narrow terminal without breaking the grid | 9999.99 | 0.05 |

## Inline content in cells

| Markup | Example |
|--------|---------|
| code | `let x = a \| b;` |
| link | [example](https://example.com/path?q=1) |
| emphasis | **bold** *italic* ~~strike~~ |
| CJK | 漢字かなカナ 한국어 |
| empty | |

## Ragged rows (fewer and more cells than the header)

| One | Two | Three |
|-----|-----|-------|
| only one |
| a | b | c | extra |
