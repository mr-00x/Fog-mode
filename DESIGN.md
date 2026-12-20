# Fog Mode design system

## Purpose and direction
A calm transfer monitor for travellers making decisions on a cold platform. Put the connection state first, then how recent the reports are, then the next trains. Borrow from railway departure boards and timetables: exact times, explicit train numbers, plain status words, thin rules between rows. Keep "Simulated feed" and "Sample timetable" visible. Estimates are not guarantees.

It should look like a tool someone built for this job, not a template. In practice that means:

- A looping pixel-art train video (`apps/web/public/media/train-bg.mp4`) fills the background. Every panel is transparent icy-blue "liquid glass" over it (see below).
- Ink text; colour otherwise only for status (safe, watch, risk, missed) and the two trains in the chart.
- One typeface (Inter) plus system monospace for numbers. No display serif.
- Rounded glass panels (18px cards, 10px controls). No gradients except the glass sheen and the uncertainty bands.
- Data as rows with column headers, not cards inside cards or pill badges.
- No icons in front of headings, no icon-in-a-tinted-square, no slogans. Copy says what the thing does in plain words.

## Semantic colour tokens
Source of truth: `apps/web/src/index.css`. Values are HSL channels used as `hsl(var(--token))`.

| Token | Light | Dark | Role |
| --- | --- | --- | --- |
| bg | 40 14% 96% | 220 10% 7% | Page canvas (warm paper / near-black) |
| surface | 0 0% 100% | 220 9% 10% | Cards |
| text | 220 18% 10% | 40 12% 91% | Main text |
| muted | 220 8% 36% | 220 5% 64% | Secondary text |
| accent | 220 18% 12% | 40 12% 91% | Primary button, slider, focus ring (ink) |
| accent-foreground | 40 14% 97% | 220 10% 8% | Text on primary button |
| train-b | 205 85% 36% | 199 80% 68% | Train 2 in the chart (Train 1 uses the status colour) |
| safe | 161 94% 24% | 158 64% 52% | Safe / connected / fresh |
| watch | 32 95% 37% | 43 96% 56% | Watch / stale |
| risk | 17 88% 40% | 27 96% 61% | At risk / blind |
| missed | 0 74% 42% | 0 91% 71% | Missed / broken / error / no data |
| border | 40 8% 84% | 220 6% 19% | Row rules and card edges |
| control-border | 220 6% 50% | 220 5% 46% | Input and secondary-button edges, diagram boxes |

Glass tokens (also in `index.css`):

| Token | Light | Dark | Role |
| --- | --- | --- | --- |
| glass-tint | 200 85% 94% | 212 60% 13% | Icy blue tint, a gradient from glass-a1 to glass-a2 |
| glass-a1 / glass-a2 | 0.26 / 0.12 | 0.24 / 0.12 | Tint opacity, top-left to bottom-right |
| glass-filter | blur 16px, saturate 170%, brightness 1.3 | blur 16px, saturate 160%, brightness 0.6 | Backdrop filter; brightening/darkening is what keeps text readable |
| glass-rim | 195 100% 97% | 195 90% 85% | Edge, top highlight and sheen colour |
| scrim / scrim-a | warm white at 0.15 | near-black at 0.3 | Wash over the video |

Text over glass: muted is 220 12% 24% (light) and 220 8% 74% (dark); dark glass adds a faint text shadow. Browsers without `backdrop-filter` get a solid surface instead.

Dark is the default; the user's choice is saved in `localStorage.fog_theme`. Status is never colour-only: every status shows a word, and the main status also has a Lucide icon. Normal text targets 4.5:1 contrast; control edges and focus rings target 3:1.

## Typography
- Inter Variable (self-hosted via `@fontsource-variable/inter`) for everything. `font-display` maps to Inter too, so any leftover usage stays consistent.
- `font-mono` (ui-monospace, Cascadia Mono, SF Mono, Menlo, Consolas) for times, train numbers, percentages, slack and durations. The `.font-mono` rule turns on tabular and slashed-zero numerals.
- Sizes: page h1 30-36px semibold, tight leading; section headings 14-16px semibold; body 14-16px; metadata 12px minimum. Nothing under 12px outside the SVG chart.
- Sentence case everywhere. Form inputs use 16px text on phones to avoid zoom.

## Spacing and layout
Base rhythm: 4, 8, 12, 16, 24, 32, 48px. Content width capped at 1120px, 16px gutters on mobile and 24px above. Home is one column below 1024px and an intro/form split above it. Form fields pair up at 640px. Avoid fixed heights for text.

## Components
- **Card**: the `.glass` class (tint, backdrop blur, icy rim, top-left sheen, soft drop shadow) with an 18px radius. Any text that would otherwise sit straight on the video goes in a Card: the home intro, the Lab and How headers, the trip action bar and its meta line.
- **Background video**: `BackgroundVideo` in `AppShell`. It is fixed, `object-fit: cover`, muted, looped, inline and `aria-hidden`. Under `prefers-reduced-motion` it is paused on a still frame. The file is 11 MB at 1080p; re-encode it smaller before production.
- **Button**: primary is solid ink; secondary is transparent with a `control-border` edge; ghost has no edge; danger is an outline in the missed colour. 10px radius, minimum 44px tall.
- **Badge**: 3px radius, tight padding. Use it only where a label must stand apart (for example "Monitoring closed"). Quality labels in tables are coloured words (`QUALITY_META[q].textClass`), not pills.
- **Status hero**: left status bar, a mono strip with the trains, station and sim clock, the state word with its icon, and a definition list for "Chance it holds" and "Slack".
- **Alternatives / live alternatives / freshness**: divided rows. On desktop there is a header row (Train, Departs, Wait, Report, Chance); on phones each row wraps to two lines.
- **Slider**: 4px track, 12x20px ink thumb with an invisible 44x44px hit area; the root is 44px tall.
- **Header**: a floating glass bar, sticky from 640px up and not sticky on phones because it wraps to three lines there. It holds the CloudFog icon, the "Fog Mode" wordmark, one muted line naming the feed, timetable, engine and runtime, and the nav, whose active item is underlined. The footer is a glass strip.
- **Charts**: custom SVG only. Train 1 uses the status colour, Train 2 uses `train-b`. Shaded bands are ±1σ. The architecture diagram uses neutral 1px boxes with 4px corners.
- Keep React 18, TypeScript, Vite, Tailwind, Radix, Lucide, Motion and TanStack Query. No chart libraries. Keep lazy routes and query caching.

## Feedback and accessibility
Skip link, nav/main landmarks, visible keyboard focus, logical reading order. Skeletons while loading; creation errors stay inline. Failed background refreshes keep the last result and explain why. Keep the offline, empty, not-found, closed and retry states. Times are shown in IST.

Motion is limited to short status entry transitions. No pulsing dots or decorative fog animation. CSS animations and transitions are off under reduced motion.

## Validation record

### 20 December 2026: liquid glass + video background
- `/`, `/lab`, `/how` and a demo trip at 390, 768 and 1440px: no overflow, no text under 12px, all controls at least 44px, video playing.
- Checked home and trip in both themes at reduced glass opacity. Tests 132 passed, 2 skipped; typecheck clean; build OK (video copied to `dist/media`).

### 20 December 2026: plain restyle (branch ui-refactor)
- Checked `/`, `/lab`, `/how` and a demo trip at 390, 768 and 1440px with same-origin iframes: no horizontal overflow, no text under 12px, every button, link and input at least 44px tall.
- Looked at home, trip and lab in dark, and trip and how-it-works in light.
- 132 tests passed, 2 skipped (raw fixtures not committed); typecheck clean; web build OK (index JS 269 kB, 84 kB gzip). Fraunces was removed from the dependencies and the bundle.

### 20 December 2026: first refactor (Codex)
The first pass checked Home, Trip, Lab and How it works at 390, 768 and 1440px in both themes using Playwright, plus demo creation, refresh, stop, Lab presets and keyboard stepping, missing-trip, offline banner and the error states. These were local mock checks against the in-browser simulator, not AWS integration checks. That pass made the timeline keep a 560px minimum width inside a focusable horizontal scroll region on phones, which is still the case.
