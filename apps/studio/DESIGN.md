---
name: Social Autopilot Studio
description: Matte plum-slate Pressing Sheet workspace for independent music artists and small labels running short-form release promotion.
colors:
  plum-ground: "oklch(0.158 0.017 292)"
  obsidian-well: "oklch(0.118 0.015 292)"
  aubergine-rail: "oklch(0.188 0.028 293)"
  sheet-surface: "oklch(0.2 0.02 292)"
  popover-surface: "oklch(0.232 0.024 292)"
  royal-violet: "oklch(0.555 0.245 292.6)"
  porcelain-ink: "oklch(0.965 0.01 294)"
  lavender-ash: "oklch(0.755 0.028 294)"
  hairline-rule: "oklch(0.88 0.04 293 / 14%)"
  strong-rule: "oklch(0.88 0.05 293 / 22%)"
  signal-emerald: "#34d399"
  signal-amber: "#fbbf24"
  signal-rose: "#fb7185"
  signal-cyan: "#38bdf8"
typography:
  page-title:
    fontFamily: "\"Schibsted Grotesk\", -apple-system, BlinkMacSystemFont, \"Segoe UI\", sans-serif"
    fontSize: "1.25rem"
    fontWeight: 600
    lineHeight: 1.25
    letterSpacing: "-0.02em"
  section-heading:
    fontFamily: "\"Schibsted Grotesk\", -apple-system, BlinkMacSystemFont, \"Segoe UI\", sans-serif"
    fontSize: "1rem"
    fontWeight: 600
    lineHeight: 1.3
    letterSpacing: "-0.015em"
  body:
    fontFamily: "\"Schibsted Grotesk\", -apple-system, BlinkMacSystemFont, \"Segoe UI\", sans-serif"
    fontSize: "0.875rem"
    fontWeight: 400
    lineHeight: 1.5
    letterSpacing: "0em"
  ui-label:
    fontFamily: "\"Schibsted Grotesk\", -apple-system, BlinkMacSystemFont, \"Segoe UI\", sans-serif"
    fontSize: "0.8125rem"
    fontWeight: 500
    lineHeight: 1.35
    letterSpacing: "0em"
  mono-stamp:
    fontFamily: "\"JetBrains Mono\", ui-monospace, \"Cascadia Code\", Menlo, Consolas, monospace"
    fontSize: "0.6875rem"
    fontWeight: 500
    lineHeight: 1.2
    letterSpacing: "0.03em"
    fontFeature: "\"tnum\" 1"
  kpi-figure:
    fontFamily: "\"JetBrains Mono\", ui-monospace, \"Cascadia Code\", Menlo, Consolas, monospace"
    fontSize: "1.5rem"
    fontWeight: 600
    lineHeight: 1.15
    letterSpacing: "-0.02em"
    fontFeature: "\"tnum\" 1"
rounded:
  stamp: "3px"
  control: "4px"
  sheet: "6px"
  dialog: "8px"
spacing:
  xs: "4px"
  sm: "8px"
  md: "16px"
  lg: "24px"
  xl: "32px"
components:
  button-primary:
    backgroundColor: "{colors.royal-violet}"
    textColor: "{colors.porcelain-ink}"
    typography: "{typography.ui-label}"
    rounded: "{rounded.control}"
    padding: "8px 14px"
    height: "36px"
  button-outline:
    backgroundColor: "{colors.sheet-surface}"
    textColor: "{colors.porcelain-ink}"
    typography: "{typography.ui-label}"
    rounded: "{rounded.control}"
    padding: "8px 14px"
    height: "36px"
  input-well:
    backgroundColor: "{colors.obsidian-well}"
    textColor: "{colors.porcelain-ink}"
    typography: "{typography.body}"
    rounded: "{rounded.control}"
    padding: "8px 12px"
    height: "36px"
  studio-stamp:
    backgroundColor: "{colors.obsidian-well}"
    textColor: "{colors.lavender-ash}"
    typography: "{typography.mono-stamp}"
    rounded: "{rounded.stamp}"
    padding: "2px 6px"
  nav-item-active:
    backgroundColor: "oklch(0.555 0.245 292.6 / 16%)"
    textColor: "{colors.porcelain-ink}"
    typography: "{typography.ui-label}"
    rounded: "{rounded.control}"
    padding: "8px 10px"
  subnav-tab:
    backgroundColor: "transparent"
    textColor: "{colors.lavender-ash}"
    typography: "{typography.ui-label}"
    padding: "10px 12px"
---

# Design System: Social Autopilot Studio

## Overview

**Creative North Star: "Pressing Sheet"**

Social Autopilot Studio is built like a vinyl pressing-plant mastering and cut sheet translated for daily multi-channel release operations. Rather than wrapping every control in generic dark-mode SaaS cards with glowing gradients and frosted glass, the workspace relies on a matte plum-slate ground, a committed deep-aubergine navigation rail, recessed darkroom proof wells for 9:16 video footage, and razor-sharp warm-violet hairline rules that separate workflows without visual clutter.

Every surface in `apps/studio`—from `/login` and the `/socials/*` workspace routes to the no-login `/review/$token` client approval room—shares one disciplined grammar. Primary LIL SBD royal violet is reserved strictly for active focus and the single next real action, while tabular monospace stamps communicate lifecycle status, SMPTE timecodes, BPM, and render quotas at a glance.

**Key Characteristics:**
- Committed matte plum-slate elevation hierarchy with zero decorative radial background blobs or glass blur on static panels.
- Borderless hairline-ruled ledgers and split workbenches replacing nested card-in-card grids.
- Unobstructed 9:16 vertical proof stages on darkroom obsidian wells across Capture, Review Inbox, and `/review/$token`.
- Self-hosted variable Schibsted Grotesk paired with tabular JetBrains Mono strictly for timestamps, BPM, quotas, and status stamps.
- Unified underline sub-navigation (`StudioSubNav`) and horizontal hairline KPI strips (`StudioMetricStrip`) across every route.

## Colors

The palette preserves LIL SBD's dark-purple brand commitment inside `apps/studio` (leaving `apps/web` and `packages/ui/src/styles.css` identity tokens untouched) while pairing deep aubergine architecture with crisp semantic signal colors.

### Primary
- **Royal Violet** (`oklch(0.555 0.245 292.6)`): Reserved strictly for primary actions, active navigation and tab underlines, focus rings, and live selection states.

### Neutral
- **Plum Ground** (`oklch(0.158 0.017 292)`): Primary matte studio canvas across all routes.
- **Obsidian Well** (`oklch(0.118 0.015 292)`): Recessed surface for 9:16 video stages, drop zones, form inputs, and data tables.
- **Aubergine Rail** (`oklch(0.188 0.028 293)`): Committed tinted navigation sidebar, mobile bottom tab bar, `/login` architectural ledger, and `/review/$token` top bar.
- **Sheet Surface** (`oklch(0.2 0.02 292)`): Matte content panels and focused review cards.
- **Popover Surface** (`oklch(0.232 0.024 292)`): Floating dialogs, dropdown menus, command palette, and slide-over sheets.
- **Porcelain Ink** (`oklch(0.965 0.01 294)`): Primary readable foreground text.
- **Lavender Ash** (`oklch(0.755 0.028 294)`): Secondary metadata and helper text tinted warm lavender to maintain >=5.2:1 WCAG AA contrast without muddy neutral grays.
- **Hairline Rule** (`oklch(0.88 0.04 293 / 14%)`) and **Strong Rule** (`oklch(0.88 0.05 293 / 22%)`): Subtle warm-violet dividers separating sections, table rows, and ledger columns.

### Semantic Signals
- **Signal Emerald** (`#34d399`): Live published state, healthy OAuth tokens, approved cuts, and SSE connected indicator.
- **Signal Amber** (`#fbbf24`): Exclusively reserved for attention, pending review, expiring tokens, and unsaved changes—never neutral timestamps.
- **Signal Rose** (`#fb7185`): Failed renders, failed platform deliveries, expired OAuth tokens, and destructive actions.
- **Signal Cyan** (`#38bdf8`): Creator Brand mode indicators and TikTok delivery states.

**The Single-Action Violet Rule.** Only one primary Royal Violet button leads a toolbar or empty state; if a prerequisite is unmet (such as 0 Vault clips before Fill Next 2 Weeks), demote the blocked action to outline and promote the real next step.

**The Semantic Amber Rule.** Amber tint and ink belong strictly to review queues, expiring tokens, and warnings; neutral metadata such as timezone stamps always use neutral muted monochrome.

## Typography

**UI Sans & Data Mono Fonts:** Self-hosted variable **Schibsted Grotesk** (`/fonts/schibsted-grotesk-latin*.woff2`, fallback `-apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif`) carries all headings, navigation, prose, and controls; self-hosted variable **JetBrains Mono** (`/fonts/jetbrains-mono-latin*.woff2`, fallback `ui-monospace, monospace`) is used strictly with `tabular-nums` for SMPTE timecodes, BPM, byte sizes, render quotas, keyboard chords, and lifecycle stamps—never as decorative prose.

### Hierarchy
- **Page Title** (600 weight, 20px / 1.25rem, 1.25 line-height, -0.02em tracking): Route and entry titles.
- **Section Heading** (600 weight, 16px / 1rem, 1.3 line-height, -0.015em tracking): Hairline-ruled sheet section titles.
- **Body** (400 weight, 14px / 0.875rem, 1.5 line-height, 65–75ch max measure): Operational descriptions, captions, and review thread notes.
- **UI Label** (500 weight, 13px / 0.8125rem, 1.35 line-height): Navigation links, sub-nav tabs, buttons, and table headers.
- **Mono Stamp** (500 weight, 11px / 0.6875rem, 1.2 line-height, +0.03em tracking, tabular numerals): Lifecycle status stamps, channel counts, and timecode pills.
- **KPI Figure** (600 weight, 24px / 1.5rem, 1.15 line-height, -0.02em tracking, tabular numerals): Ledger metrics in Queue and Analytics strips.

## Layout

- **Application Shell:** Sticky collapsible 240px (64px collapsed) Aubergine Rail on desktop (`lg:` >= 1024px) paired with a 56px sticky top utility header and a centered `1360px` max-width workspace canvas (`px-4 py-5` mobile, `px-6 py-6` tablet, `px-8` desktop).
- **Mobile PWA:** Collapses the left rail into a fixed 5-column Aubergine bottom navigation bar (`min-h-[56px]` + safe-area inset) with workspace switching via a left slide-over sheet and Settings/Account in the top right dropdown.
- **Split Workbenches:** Create & Review pairs the Capture/Inbox column with a dedicated 268px right-hand 9:16 Proof Stage rail at `xl:` (>= 1280px); `/login` splits into a 460px Aubergine capability ledger + authentication sheet at `lg:`; `/review/$token` pairs a 400px sticky 9:16 proof player with a hairline-ruled feedback sheet at `lg:`.
- **Spacing Rhythm:** Base 4px grid (`4px`, `8px`, `16px`, `24px`, `32px`), always using more breathing room above a section heading than below it.

## Elevation & Depth

Studio is primarily flat and tonally layered rather than shadow-heavy: separation between regions comes from surface value steps (`Obsidian Well` -> `Plum Ground` -> `Aubergine Rail` -> `Sheet Surface` -> `Popover Surface`) and `1px` warm-violet hairline rules.

**Shadow Vocabulary:**
- **Floating Overlay Elevation** (`0 18px 40px -14px oklch(0.04 0.02 292 / 78%)`, class `.studio-elevated`): Applied exclusively to true floating layers—dialogs, popovers, dropdown menus, command palette, floating bulk action bars, and the background upload tray. Never applied to static page sections.

**The Flat-Sheet Rule.** Never nest a bordered card inside another bordered card; subdivide any panel using `1px` horizontal or vertical hairline rules (`divide-y`, `divide-x`, `border-t`) and recessed `Obsidian Well` frames.

## Shapes

Architectural, tight radii reinforce the Pressing Sheet feel and eliminate bubbly boilerplate bloat:
- **Status Stamps & Badges:** `3px` corners (`rounded-[3px]`) with `1px` tinted semantic borders.
- **Interactive Controls, Inputs & Nav Items:** `4px` corners (`rounded-[4px]`).
- **Workspace Sheets & Proof Frames:** `6px` corners (`--radius: 0.375rem` / `rounded-md`).
- **Floating Dialogs & Modals:** `8px` corners (`rounded-lg`).

## Components

### Primary & Outline Buttons
Crisp rectangular controls (`4px` radius, `36px` standard height / `32px` compact, `Schibsted Grotesk` 500 weight). Primary uses Royal Violet fill with Porcelain Ink; outline uses Sheet Surface with Hairline Rule border and Strong Rule hover. Focus displays a `3px` violet ring (`--ring`). Disabled state drops to 50% opacity with `cursor-not-allowed`.

### StudioStamp
Rectangular tabular status badge (`3px` radius, `JetBrains Mono` 11px, `2px 6px` padding, optional 6px semantic indicator dot with pulse for active renders). Replaces mismatched pill badges across every route.

### StudioSubNav
Horizontal underline tab strip anchored to a `1px` bottom Hairline Rule. Active tab draws a `2px` Royal Violet bottom border overlapping the rule (`-mb-px`) with Porcelain Ink text and tabular mono counter chip; inactive tabs stay quiet in Lavender Ash.

### StudioMetricStrip
Horizontal hairline-divided KPI ledger (`border-y border-border`, `divide-x divide-border` on desktop) displaying concise labels above `24px` tabular JetBrains Mono figures and single-line supporting metadata.

### Input & StudioSelect Wells
Recessed `Obsidian Well` fields (`4px` radius, `36px` height, `1px` input hairline border) with high-contrast placeholder tint, custom violet caret, and `3px` focus ring.

### Navigation Rail & Proof Stage
Left Aubergine Rail uses full-border + 16% Royal Violet wash on active items (never a one-sided accent bar on a rounded box). Right-hand 9:16 Proof Stage frames vertical footage (`aspect-[9/16]`) inside an `Obsidian Well` with Safe-Zone toggles (`Off / IG / TT / YT`) and tabular output metadata directly underneath.

## Do's and Don'ts

### Do:
- **Do** keep all Studio visual overrides scoped strictly to `apps/studio/src/styles.css` so `apps/web` and `packages/ui/src/styles.css` remain untouched.
- **Do** use hairline rules (`border-border`, `divide-y`, `divide-x`) and tonal surface tiers (`bg-well`, `bg-background`, `bg-sidebar`, `bg-card`, `bg-popover`) to structure dense screens.
- **Do** use `Schibsted Grotesk` for all UI text and reserve `JetBrains Mono` + `tabular-nums` strictly for timestamps, BPM, quotas, byte sizes, keyboard chords, and `StudioStamp` badges.
- **Do** show honest, actionable `Empty` states whenever zero posts, metrics, or clips exist instead of rendering fabricated 50/50 split bars or placeholder numbers.
- **Do** maintain >=4.5:1 text contrast on calendar numerals, table headers, and muted labels across dark plum surfaces.

### Don't:
- **Don't** stack bordered cards inside bordered cards or wrap static sections in decorative `backdrop-blur` glass or radial background glow blobs.
- **Don't** place uppercase kicker/eyebrow labels above headings or add decorative `01 / 02 / 03` numerals to non-sequential feature lists.
- **Don't** put a one-sided accent stripe or inset left border on rounded navigation items or cards.
- **Don't** use Signal Amber on neutral metadata (like timezone indicators) or hardcode single-tenant brand copy into multi-tenant workspace reminders.
- **Don't** mention, promote, or reference the inactive free production course anywhere in Studio UI or copy.
