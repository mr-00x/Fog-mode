# Fog Mode design system

## Purpose and direction
A calm transfer monitor for travellers making decisions on a cold platform. Prioritize the connection state, report freshness, and next available services. Use railway information hierarchy: clear times, explicit train numbers, legible status words, and restrained separators. Keep “Simulated feed” and “Sample timetable” visible. Estimates are not guarantees.

## Semantic colour tokens
Source of truth: apps/web/src/index.css. Values are HSL channels consumed through hsl(var(--token)); opacity is applied only to supporting surfaces.

| Token | Light | Dark | Role |
| --- | --- | --- | --- |
| bg | 214 44% 97% | 220 49% 8% | Page canvas |
| surface | 0 0% 100% | 220 43% 12% | Primary content |
| text | 216 48% 11% | 216 45% 94% | Main text |
| muted | 218 20% 40% | 217 21% 65% | Secondary text |
| accent | 201 96% 32% | 199 95% 74% | Actions and focus |
| accent-foreground | 0 0% 100% | 213 67% 7% | Primary button text |
| safe | 161 94% 24% | 158 64% 52% | Safe / connected |
| watch | 32 95% 37% | 43 96% 56% | Watch |
| risk | 17 88% 40% | 27 96% 61% | At risk |
| missed | 0 74% 42% | 0 91% 71% | Missed / broken / error |
| border | 215 25% 82% | 218 30% 26% | Decorative separators |
| control-border | 218 20% 52% | 217 21% 54% | Input boundaries |

Dark is the default. Persist the user's theme preference. Native controls use the matching colour scheme. Status always includes text; key status summaries also include a Lucide icon. Normal text targets 4.5:1 contrast; control boundaries and focus indicators target 3:1. Validate composed tinted surfaces independently.

## Typography
Self-hosted Inter Variable for controls, copy, and data; Fraunces for the brand and principal headings. No external font requests. Hero: 36px mobile / 48px desktop, tight leading. Page titles: 24–36px; section titles: 14–18px semibold; body: 14–16px; supporting metadata: 12px. Use tabular numerals for times, delays, and percentages. Keep paragraphs below 70 characters where possible. Form controls use 16px text on phones to avoid input zoom. Use sentence case and balanced headings.

## Spacing and layout
Base rhythm: 4, 8, 12, 16, 24, 32, 48px. Content width is capped at 1120px with 16px mobile and 24px larger gutters. Home uses one column below 1024px and an introduction/form split above it. Form fields become paired columns at 640px. Navigation wraps naturally. Avoid fixed heights for text.

## Components and composition
- Keep React 18, TypeScript, Vite, Tailwind, existing Radix primitives, Lucide, Motion, and TanStack Query.
- Shared Card is an opaque surface with a 16px radius, without blur or shadow. Use it for primary grouping, not every text fragment.
- Reasons and event history use separators; alternatives are full-width rows so departure, wait and probability fit.
- Buttons have explicit primary, secondary, ghost and danger variants, 12px corners and a minimum 44px height. Primary foreground is theme-aware.
- Compose through children and existing domain components; avoid new boolean switches or unnecessary context providers.
- Inputs have visible labels and distinct borders. Presets expose pressed state. Slider names are passed to the interactive Radix thumb.
- Preserve custom SVG uncertainty charts and all engine calculations. Gradient bands convey distribution uncertainty; decorative gradients are removed.
- Maintain lazy-loaded routes and query caching. Do not introduce chart libraries or unused dependencies.

## Feedback and accessibility
Provide a skip link, semantic navigation/main landmarks and visible keyboard focus. Maintain logical reading order. Loading uses skeletons; creation errors persist inline. Failed background requests retain the last trip result with an explanatory status message. Preserve offline, empty, not-found, closed and retry states. Times display in IST.

Motion is limited to existing short status entry transitions and activity feedback. Disable CSS animations and transitions under reduced motion. Do not use continuous decorative fog animation.

## Validation record (20 December 2026)
Context7 documentation was checked for Radix Slider thumb naming and keyboard stepping. Playwright MCP connected successfully after the session permission change.

### Browser coverage
Captured and reviewed Home, Trip, Lab and How it works at 390, 768 and 1440 CSS pixels in both themes (24 combinations). No page-level horizontal overflow was measured. Captures are in the ignored .playwright-mcp directory; review-sheet.png contains the comparison sheet. Final captures use reduced motion so theme transitions do not distort contrast inspection.

Successful interactions: demo creation, visible status, manual refresh, stop and closed confirmation; Lab keyboard increment (data age 2 to 3), blind preset (45), fresh preset (2); missing-trip state; simulated offline/online banner; metadata failure and Retry, inline creation failure, and trip-load failure.

These are local mock checks, not AWS integration checks. Successful trips used the existing in-browser simulator fallback on port 5173. Error checks used a second Vite instance with a process-only localhost API URL and Playwright-intercepted JSON 503 responses. No production environment files were changed. The offline test dispatched browser events; it did not test a physical network outage.

### Defects and limitations
Mobile SVG labels were too small when scaled to the viewport. The timeline now retains a 560px minimum width in a focusable horizontal scroll region, with a visible mobile hint. Verified the region scrolls to the second train. The apparent low-contrast secondary buttons in initial screenshots were captured during theme transitions; settled and reduced-motion screenshots resolve correctly.

Browser checks do not constitute a full WCAG certification or Lighthouse performance audit. The architecture diagram is supplemented by readable service descriptions. Existing local-runtime badges describe SAM/LocalStack even in the browser mock; these captures do not establish AWS service availability.

### Build checks
106 tests passed; all workspace typechecks passed; production build passed with temporary VITE_API_URL=http://localhost:8787. Initial JavaScript totals approximately 146.8 KB gzip. git diff --check passed. Reviewed the frontend diff; engine, backend and API implementation files remain unchanged.
